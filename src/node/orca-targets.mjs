// Finds the SSH machines Orca itself is configured to reach, so usage from remote projects can be
// read without maintaining a second host list. Orca stores its host catalog in the active profile's
// state database (`sshTargets`) and keeps the SSH tunnel used by a remote Orca server in
// `orca-environment-sidecar.json`. Nothing here opens a connection; it only reads those local files.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { homeDir, pathFor } from './paths.mjs';

const DEFAULT_PROFILE = 'local-default';

function nonEmpty(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

// Same location the scanner uses for Orca's account containers (and ORCA_USER_DATA_PATH override).
export function orcaUserDataDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const p = pathFor(platform);
  const base = homeDir({ platform, env, home });
  const explicit = nonEmpty(env.ORCA_USER_DATA_PATH);
  if (explicit) return explicit;
  if (platform === 'darwin') return p.join(base, 'Library', 'Application Support', 'orca');
  if (platform === 'win32') return p.join(nonEmpty(env.APPDATA) ?? p.join(base, 'AppData', 'Roaming'), 'orca');
  return p.join(nonEmpty(env.XDG_CONFIG_HOME) ?? p.join(base, '.config'), 'orca');
}

async function readJson(file, fs) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function activeProfileId(dataDir, fs) {
  const index = await readJson(path.join(dataDir, 'orca-profile-index.json'), fs);
  return nonEmpty(index?.activeProfileId) ?? DEFAULT_PROFILE;
}

function normalizeTarget(row) {
  if (!row || typeof row !== 'object') return null;
  const id = nonEmpty(row.id);
  const host = nonEmpty(row.host);
  const configHost = nonEmpty(row.configHost);
  if (!id || (!host && !configHost)) return null;
  const port = Number.isInteger(row.port) && row.port >= 1 && row.port <= 65535 ? row.port : undefined;
  const environmentId = nonEmpty(row.orcadFence?.environmentId) ?? nonEmpty(row.orcadProvisioning?.requestId);
  return {
    id,
    label: nonEmpty(row.label) ?? configHost ?? host,
    configHost,
    host,
    port,
    username: nonEmpty(row.username),
    environmentId,
  };
}

async function sshTargetsFromSqlite(dbFile, fs, sqlite) {
  let stat;
  try {
    stat = await fs.stat(dbFile);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  let DatabaseSync = sqlite?.DatabaseSync;
  if (!DatabaseSync) {
    try {
      ({ DatabaseSync } = await import('node:sqlite'));
    } catch {
      return null;
    }
  }
  let db;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 500');
    const row = db.prepare('SELECT payload FROM profile_state_documents WHERE domain = ?').get('sshTargets');
    if (!row || typeof row.payload !== 'string') return [];
    const parsed = JSON.parse(row.payload);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

async function readSshTargets(dataDir, profile, fs, sqlite) {
  const profileDir = path.join(dataDir, 'profiles', profile);
  const dbFile = path.join(profileDir, 'profile-state.db');
  const fromDb = await sshTargetsFromSqlite(dbFile, fs, sqlite);
  if (Array.isArray(fromDb)) return fromDb;
  // Older Orca builds kept the same catalog in orca-data.json.
  for (const file of [path.join(profileDir, 'orca-data.json'), path.join(dataDir, 'orca-data.json')]) {
    const legacy = await readJson(file, fs);
    if (Array.isArray(legacy?.sshTargets)) return legacy.sshTargets;
  }
  return [];
}

async function readEnvironmentTargets(dataDir, fs) {
  const sidecar = await readJson(path.join(dataDir, 'orca-environment-sidecar.json'), fs);
  const catalog = await readJson(path.join(dataDir, 'orca-environments.json'), fs);
  const names = new Map();
  if (Array.isArray(catalog?.environments)) {
    for (const environment of catalog.environments) {
      const id = nonEmpty(environment?.id);
      if (id) names.set(id, nonEmpty(environment?.name));
    }
  }
  const byEnvironment = new Map();
  const entries = sidecar?.entries && typeof sidecar.entries === 'object' ? sidecar.entries : {};
  for (const [environmentId, entry] of Object.entries(entries)) {
    const sshTargetId = nonEmpty(entry?.orcadDeployment?.sshTargetId);
    if (!sshTargetId) continue;
    byEnvironment.set(environmentId, { sshTargetId, name: names.get(environmentId) });
  }
  return byEnvironment;
}

function sshHostFor(target) {
  // Prefer the ~/.ssh/config alias: it preserves IdentityFile, ProxyJump, Port and User settings.
  if (target.configHost) return { host: target.configHost, port: undefined };
  let destination = target.host;
  if (destination.includes(':') && !destination.startsWith('[')) destination = `[${destination}]`;
  if (target.username) destination = `${target.username}@${destination}`;
  return { host: destination, port: target.port === 22 ? undefined : target.port };
}

function runtimeEnvironmentId(hostId) {
  const suffix = hostId.slice('runtime:'.length);
  try {
    return decodeURIComponent(suffix);
  } catch {
    return suffix;
  }
}

// Turns Orca's SSH targets and connected remote-server environments into source entries for the
// worker. `workspaceRows` are the current workspace.list rows: a remote workspace names its host as
// `ssh:<targetId>` or `runtime:<environmentId>`. Remote Orca servers reached through an SSH tunnel
// are listed in orca-environment-sidecar.json, so they are included even when their workspaces live
// on the remote server rather than in this profile.
export async function discoverOrcaHosts({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  dataDir,
  fs = fsp,
  workspaceRows = [],
  sqlite,
} = {}) {
  const root = dataDir ?? orcaUserDataDir({ platform, env, home });
  const profile = await activeProfileId(root, fs);
  const targets = (await readSshTargets(root, profile, fs, sqlite))
    .map(normalizeTarget)
    .filter(Boolean);
  const environments = await readEnvironmentTargets(root, fs);
  const targetById = new Map(targets.map((target) => [target.id, target]));
  const targetByEnvironment = new Map();
  for (const target of targets) if (target.environmentId) targetByEnvironment.set(target.environmentId, target);

  const ids = new Set();
  for (const row of Array.isArray(workspaceRows) ? workspaceRows : []) {
    const hostId = nonEmpty(row?.hostId);
    if (!hostId) continue;
    if (hostId.startsWith('ssh:')) {
      const targetId = hostId.slice(4);
      if (targetById.has(targetId)) ids.add(targetId);
    } else if (hostId.startsWith('runtime:')) {
      const environmentId = runtimeEnvironmentId(hostId);
      const targetId = environments.get(environmentId)?.sshTargetId ?? targetByEnvironment.get(environmentId)?.id;
      if (targetId && targetById.has(targetId)) ids.add(targetId);
    }
  }
  for (const [environmentId, entry] of environments) {
    const targetId = entry.sshTargetId ?? targetByEnvironment.get(environmentId)?.id;
    if (targetId && targetById.has(targetId)) ids.add(targetId);
  }
  for (const target of targets) {
    if (target.environmentId && environments.has(target.environmentId)) ids.add(target.id);
  }

  const out = [];
  for (const id of ids) {
    const target = targetById.get(id);
    if (!target) continue;
    const environment = target.environmentId ? environments.get(target.environmentId) : null;
    const { host, port } = sshHostFor(target);
    out.push({
      key: `auto:${target.id}`,
      id: target.id,
      name: environment?.name ?? target.label,
      host,
      ...(port !== undefined ? { port } : {}),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.host.localeCompare(b.host));
}
