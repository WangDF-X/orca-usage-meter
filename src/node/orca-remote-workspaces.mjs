// Remote Orca server environments keep their project list on the paired server, not in the local
// workspace.list reply. Read the paired environments that have been used on this profile and ask the
// Orca CLI for their worktrees/project setups, then expose them as normal workspace rows. Results are
// cached because spawning the CLI is noticeably slower than the local host call.
import fsp from 'node:fs/promises';
import { existsSync as defaultExistsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homeDir, pathFor } from './paths.mjs';

const execFileAsync = promisify(execFile);
const DEFAULT_TTL_MS = 60_000;
const DEFAULT_CLI_TIMEOUT_MS = 4_000;
const ENVIRONMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function nonEmpty(value) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function validEnvironmentId(value) {
  return typeof value === 'string' && ENVIRONMENT_ID_PATTERN.test(value);
}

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

async function readProfileState(dataDir, profile, fs, sqlite) {
  const dbFile = path.join(dataDir, 'profiles', profile, 'profile-state.db');
  let DatabaseSync = sqlite?.DatabaseSync;
  if (!DatabaseSync) {
    try {
      ({ DatabaseSync } = await import('node:sqlite'));
    } catch {
      return new Map();
    }
  }
  let db;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 500');
    const out = new Map();
    for (const domain of ['workspaceSessionsByHostId', 'remoteLayoutSnapshots']) {
      const row = db.prepare('SELECT payload FROM profile_state_documents WHERE domain = ?').get(domain);
      if (!row || typeof row.payload !== 'string') continue;
      try {
        const parsed = JSON.parse(row.payload);
        if (parsed && typeof parsed === 'object') out.set(domain, parsed);
      } catch {}
    }
    return out;
  } catch {
    return new Map();
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

function environmentIdFromHostKey(key) {
  if (typeof key !== 'string' || !key.startsWith('runtime:')) return null;
  const value = key.slice('runtime:'.length);
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// Windows is resolved to a real orca.exe and always runs through execFile with an argument array.
// `.cmd` shims are deliberately not invoked through cmd.exe, and no environment id reaches a shell.
function cliCommand({ platform, env, existsSync }) {
  if (platform !== 'win32') return 'orca';
  const p = pathFor(platform);
  const candidates = [];
  if (nonEmpty(env.LOCALAPPDATA)) {
    candidates.push(p.join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'));
  }
  const pathEnv = nonEmpty(env.PATH) ?? nonEmpty(env.Path) ?? '';
  for (const dir of pathEnv.split(p.delimiter)) {
    if (dir) candidates.push(p.join(dir, 'orca.exe'));
  }
  for (const candidate of candidates) if (existsSync?.(candidate)) return candidate;
  return null;
}

export async function defaultRunCli(command, args, { timeoutMs = DEFAULT_CLI_TIMEOUT_MS, env = process.env } = {}) {
  if (typeof command !== 'string' || command === '' || !Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) {
    throw new Error('Invalid Orca CLI invocation');
  }
  const options = {
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 4 << 20,
    encoding: 'utf8',
    env,
  };
  const { stdout } = await execFileAsync(command, args, options);
  const parsed = JSON.parse(stdout);
  if (parsed?.ok === false) throw new Error(parsed?.error?.message ?? 'Orca CLI request failed');
  return parsed?.result ?? parsed;
}

function remoteRowsFor(environment, worktrees, setups) {
  const hostId = `runtime:${environment.id}`;
  const hostLabel = nonEmpty(environment.name) ?? hostId;
  const setupByRepo = new Map();
  const setupByPath = new Map();
  for (const setup of Array.isArray(setups) ? setups : []) {
    if (!setup || typeof setup !== 'object') continue;
    if (typeof setup.repoId === 'string' && !setupByRepo.has(setup.repoId)) setupByRepo.set(setup.repoId, setup);
    if (typeof setup.path === 'string' && !setupByPath.has(setup.path)) setupByPath.set(setup.path, setup);
  }
  const rows = [];
  const seen = new Set();
  for (const worktree of Array.isArray(worktrees) ? worktrees : []) {
    if (!worktree || typeof worktree !== 'object' || typeof worktree.path !== 'string' || !worktree.path) continue;
    if (worktree.isArchived === true) continue;
    const setup = setupByRepo.get(worktree.repoId) ?? setupByPath.get(worktree.path) ?? null;
    const identityKey = nonEmpty(worktree.identity?.key);
    const instanceId = nonEmpty(worktree.identity?.instanceId);
    const remoteId = nonEmpty(worktree.id);
    const identityId = identityKey ? `identity:${identityKey}` : null;
    const branch = typeof worktree.branch === 'string' && worktree.branch
      ? worktree.branch.replace(/^refs\/heads\//, '')
      : null;
    // Host-qualify the row id so two paired servers with the same repo/path cannot collide. The
    // remote server's worktree id and identity key are kept as focus aliases below.
    const id = `${hostId}|${remoteId ?? identityId ?? worktree.path}`;
    const name = nonEmpty(worktree.displayName) ?? branch ?? path.posix.basename(worktree.path) ?? worktree.path;
    rows.push({
      id,
      remoteId,
      identityId,
      instanceId,
      path: worktree.path,
      kind: 'worktree',
      name,
      project: nonEmpty(setup?.displayName) ?? null,
      projectId: nonEmpty(setup?.projectId) ?? null,
      branch,
      hostId,
      hostLabel,
    });
    seen.add(worktree.path);
  }
  for (const setup of Array.isArray(setups) ? setups : []) {
    if (!setup || typeof setup !== 'object' || setup.kind !== 'folder' || typeof setup.path !== 'string' || !setup.path) continue;
    if (seen.has(setup.path)) continue;
    rows.push({
      id: `${hostId}|${nonEmpty(setup.id) ? `folder:${setup.id}` : setup.path}`,
      remoteId: nonEmpty(setup.id) ? `folder:${setup.id}` : setup.path,
      identityId: null,
      instanceId: null,
      path: setup.path,
      kind: 'folder',
      name: nonEmpty(setup.displayName) ?? path.posix.basename(setup.path) ?? setup.path,
      project: nonEmpty(setup.displayName) ?? null,
      projectId: nonEmpty(setup.projectId) ?? null,
      branch: null,
      hostId,
      hostLabel,
    });
  }
  return rows;
}

// `discover()` returns workspace rows for used paired Orca servers. `runCli` is injectable for tests.
export function createRemoteWorkspaceDiscovery({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
  fs = fsp,
  dataDir,
  sqlite,
  runCli = defaultRunCli,
  existsSync = defaultExistsSync,
  now = () => Date.now(),
  ttlMs = DEFAULT_TTL_MS,
  cliTimeoutMs = DEFAULT_CLI_TIMEOUT_MS,
} = {}) {
  let cached = null;
  let pending = null;
  const command = cliCommand({ platform, env, existsSync });

  async function load() {
    if (!command) return [];
    const root = dataDir ?? orcaUserDataDir({ platform, env, home });
    const catalog = await readJson(path.join(root, 'orca-environments.json'), fs);
    const environments = Array.isArray(catalog?.environments)
      ? catalog.environments.filter((e) => validEnvironmentId(nonEmpty(e?.id)))
      : [];
    if (!environments.length) return [];
    const sidecar = await readJson(path.join(root, 'orca-environment-sidecar.json'), fs);
    const used = new Set();
    if (sidecar?.entries && typeof sidecar.entries === 'object') {
      for (const id of Object.keys(sidecar.entries)) if (validEnvironmentId(id)) used.add(id);
    }
    const index = await readJson(path.join(root, 'orca-profile-index.json'), fs);
    const profile = nonEmpty(index?.activeProfileId) ?? 'local-default';
    // Local, read-only state read; no SSH is opened here. The Orca CLI performs any server access.
    const state = await readProfileState(root, profile, fs, sqlite);
    for (const domain of ['workspaceSessionsByHostId', 'remoteLayoutSnapshots']) {
      for (const key of Object.keys(state.get(domain) ?? {})) {
        const id = environmentIdFromHostKey(key);
        if (id && validEnvironmentId(id)) used.add(id);
      }
    }
    const selected = environments.filter((environment) => used.has(environment.id));
    const groups = await Promise.all(selected.map(async (environment) => {
      const id = environment.id;
      const [worktrees, setups] = await Promise.all([
        runCli(command, ['worktree', 'list', '--environment', id, '--json'], { timeoutMs: cliTimeoutMs, env, platform })
          .then((result) => result?.worktrees ?? [])
          .catch(() => []),
        runCli(command, ['project', 'setups', '--environment', id, '--json'], { timeoutMs: cliTimeoutMs, env, platform })
          .then((result) => result?.setups ?? [])
          .catch(() => []),
      ]);
      return remoteRowsFor(environment, worktrees, setups);
    }));
    return groups.flat();
  }

  return async function discover({ force = false } = {}) {
    if (!force && cached && now() - cached.at < ttlMs) return cached.rows;
    if (!pending) {
      pending = load()
        .then((rows) => {
          cached = { at: now(), rows };
          return rows;
        })
        .finally(() => {
          pending = null;
        });
    }
    try {
      return await pending;
    } catch {
      return cached?.rows ?? [];
    }
  };
}
