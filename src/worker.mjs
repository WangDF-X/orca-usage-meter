// Composition root: wires the scanners, the SSH sources and buildReport to Orca's panel, status bar,
// settings and workspace hooks. This is the only file that knows Orca and the core together.
// Every hook is best-effort: failures go to orca.log and never take the worker down.
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import { dirname, join } from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import { compact } from './core/format.mjs';
import { buildReport, todayUsage } from './core/report.mjs';
import { buildWorkspaceReport, usableWorkspacePath } from './core/workspaces.mjs';

import { normalizeQuery } from './core/query.mjs';
import { createRecordStore } from './core/record-store.mjs';
import {
  createSessionIndex,
  searchSessionChoices,
  sessionChoices,
  sessionGroupChoices,
  sessionKey,
  sessionMachines,
  sessionProjects,
} from './core/sessions.mjs';
import { asTable, distinctNames } from './core/table.mjs';
import { zstdAvailable } from './node/zstd.mjs';
import { cacheDir, homeDir, pathFor } from './node/paths.mjs';
import { createPriceBook } from './node/price-book.mjs';
import { discoverOrcaHosts } from './node/orca-targets.mjs';
import { createRemoteWorkspaceDiscovery } from './node/orca-remote-workspaces.mjs';
import { createScanner } from './node/scan.mjs';
import { createSessionDetails } from './node/session-details.mjs';
import { createSshSource } from './node/ssh-source.mjs';

const SCOPES = new Set(['all', 'worktrees']);
const CACHE_FILE = 'scan-cache-v6.json';
const LEGACY_CACHE_FILES = ['scan-cache-v5.json', 'scan-cache-v4.json'];
const POLL_MS = 60_000;
// The panel waits this long at most for SSH hosts. A host still running then is reported as loading.
const SSH_WAIT_MS = 1_500;
const WORKSPACE_TTL_MS = 30_000;
const WORKSPACE_HISTORY_MAX = 500;
const METADATA_FIELDS = ['id', 'kind', 'name', 'project', 'projectId', 'branch', 'hostId', 'hostLabel', 'instanceId', 'remoteId', 'identityId'];
const STATUS_ID = 'today';
// A full GC follows SETTLE_MS after a pass this long.
const HEAVY_MS = 1_000;
const SETTLE_MS = 3_000;

// activate, replaceWorker and deactivate run one at a time, so a new worker always starts after
// the previous one has stopped.
let running = null;
let queue = Promise.resolve();

export default function activate(orca) {
  const home = homeDir();
  const dir = cacheDir({ home });
  orca.log(`Usage Meter: Node ${process.version}, zstd ${zstdAvailable() ? 'available' : 'unavailable'}, cache ${dir}`);
  return replaceWorker(orca, () => createScanner({ home, cacheFile: join(dir, CACHE_FILE), legacyCacheFile: LEGACY_CACHE_FILES.map((file) => join(dir, file)) }), {
    home,
    sshCacheDir: dir,
    priceDir: dir,
    workspaceFile: join(dir, 'workspaces-v1.json'),
    discoverHosts: discoverOrcaHosts,
    discoverRemoteWorkspaces: createRemoteWorkspaceDiscovery(),
  });
}

// Stops the running worker, then starts one over makeScanner(options). Exported for tests.
export function replaceWorker(orca, makeScanner, options = {}) {
  return enqueue(async () => {
    await stopRunning();
    running = startWorker(orca, makeScanner(), options);
  });
}

export function deactivate() {
  return enqueue(stopRunning);
}

function enqueue(job) {
  const next = queue.then(job);
  queue = next.catch(() => {});
  return next;
}

async function stopRunning() {
  const worker = running;
  running = null;
  await worker?.stop();
}

// Registers the panel handlers and starts the status bar poll. `ready` settles after the first
// poll. It never rejects, because poll errors go to orca.log.
export function startWorker(orca, scanner, {
  now = () => new Date(),
  pollMs = POLL_MS,
  home = homeDir(),
  platform = process.platform,
  sshCacheDir,
  makeSshSource = createSshSource,
  discoverHosts = null,
  discoverRemoteWorkspaces = null,
  sshWaitMs = SSH_WAIT_MS,
  statusBar = true,
  // After an agent finishes, wait this long (transcripts are written just after) and rescan.
  agentSettleMs = 2_500,
  build = buildReport,
  priceDir,
  workspaceFile = null,
  priceBook = createPriceBook({
    dir: priceDir,
    fetch: globalThis.fetch,
    log: (message) => orca.log(`Usage Meter: ${message}`),
  }),
} = {}) {
  const paths = pathFor(platform);
  let cache = { records: null, day: null, reports: new Map() };
  let lastPollDay = localDayKey(now());
  let store = null; // local files and SSH files together, once an SSH host has records
  let workspaceCache = null; // { at, rows, truncated, error } from workspace.list plus the saved history
  let workspaceRefresh = null; // in-flight workspace.list read
  let workspaceHistory = null; // Promise of the saved rows, loaded once
  let workspaceSave = Promise.resolve();
  let sessionFiles = null; // enabled local source tables, before global dedupe
  let sessionFolders = [];
  let sessionIndex;
  let nativeTitles = null;
  const sessionDetails = createSessionDetails(platform);
  let openSessions = null;
  let settingsFailing = false;
  let lastSettings = {};
  const warned = new Set();
  const sources = new Map(); // host -> { source, records, run }
  const closing = new Set();
  let stopped = false;
  let timer = null;
  let pending = null;
  const inFlight = new Set();

  let pollScan = null;
  let gcTimer = null;

  // Handler scans are tracked so stop() can wait for them before it flushes the cache.
  function track(run) {
    const job = run().finally(() => inFlight.delete(job));
    inFlight.add(job);
    return job;
  }

  orca.panels.handle('usage.report', (input) => track(async () => answer(parseReportInput(input, now()), { force: false })));

  // Refresh rescans every source now. Each keeps its per-file cache, so only changed files are read.
  orca.panels.handle('usage.refresh', (input) => track(async () => answer(parseReportInput(input, now()), { force: true })));
  orca.panels.handle('usage.sessions', (input) => track(async () => selectedSessions(parseSessionsInput(input))));
  orca.panels.handle('usage.projects', (input) => track(async () => projectAnswer(parseProjectInput(input, now()))));

  orca.panels.handle('sources.toggle', (input) => track(async () => toggleSource(parseToggleInput(input))));

  // Sync may wait on the network. Only its scan needs to finish before stop().
  orca.panels.handle('prices.status', () => track(async () => priceBook.status()));
  orca.panels.handle('prices.sync', () => syncPrices());
  orca.panels.handle('prices.apply', (input) => track(async () => {
    const { diffId, keys } = parsePricesInput(input);
    return changePrices(() => priceBook.apply(diffId, keys));
  }));
  orca.panels.handle('prices.undo', () => track(async () => changePrices(() => priceBook.undo())));
  orca.panels.handle('prices.reset', () => track(async () => changePrices(() => priceBook.reset())));

  // `impact` is the 30-day cost now and with the pre-ticked rows applied.
  async function syncPrices() {
    const gathered = await track(() => gather({ force: false, detach: false }));
    const inUse = distinctNames(gathered.records, 'model');
    const result = await priceBook.sync(inUse);
    const preTicked = result.rows.filter((row) => row.ticked).map((row) => row.key);
    const before = await priceBook.catalog();
    const after = await priceBook.preview(result.diffId, preTicked);
    const beforeUsd = build(gathered.records, { range: '30d', now: now(), catalog: before }).totals.costUsd;
    const afterUsd = build(gathered.records, { range: '30d', now: now(), catalog: after }).totals.costUsd;
    return { ...result, impact: { beforeUsd, afterUsd } };
  }

  async function changePrices(change) {
    const result = await change();
    notify('usage.changed', { generatedAt: now().toISOString(), pricesChanged: true });
    await poll();
    return result;
  }

  // One panel request: settings and every source first, then the report for the request's options.
  async function answer(options, { force }) {
    const [gathered, scope, catalog] = await Promise.all([
      gather({ force, detach: false }),
      scopeFor(options.scope),
      priceBook.catalog(),
    ]);
    const report = reportFor(gathered.records, {
      range: options.range,
      startDate: options.startDate,
      endDate: options.endDate,
      models: options.models,
      includeCache: options.includeCache,
      providers: options.providers,
      hosts: options.hosts,
      scope: scope.scope,
      catalog,
    });
    // Sources are attached per request, not cached with the report, because their state changes.
    return { ...report, sources: gathered.statuses, ...(scope.scopeError ? { scopeError: scope.scopeError } : {}) };
  }

  async function selectedSessions({ query, offset, host, project, selected, refresh }) {
    // Reuse the startup scan without waiting for the status bar or a global report.
    if (refresh) await gather({ force: true, detach: false });
    else if (sessionFiles === null) await (pollScan ?? gather({ force: false, detach: false }));
    const hosted = host !== undefined;
    if (query === undefined && !hosted && !selected) return { selected: null };
    const localFiles = sessionFiles;
    const folders = sessionFolders;
    const listing = query !== undefined || hosted;
    const reload = refresh || (query === '' && !hosted && offset === 0);
    const annotations = openSessionTitles(reload);
    const catalog = selected ? await priceBook.catalog() : null;
    sessionIndex ??= createSessionIndex();
    const tables = localFiles.map(({ table }) => table);
    for (const entry of sources.values()) for (const { table } of entry.files) tables.push(table);
    sessionIndex.update(tables);
    const summary = selected ? sessionIndex.summarize(selected, catalog) : null;
    const parts = summary ? sessionIndex.parts(selected) : [];
    const tablesInSession = new Set(parts.map(({ table }) => table));
    const selectedFiles = summary ? localFiles.filter(({ table }) => tablesInSession.has(table)) : [];
    const files = new Map(selectedFiles.map((file) => [file.table, file]));
    let remoteDetail = Promise.resolve(null);
    if (summary && summary.host !== 'local') {
      const sourceEntry = [...sources.values()].find((entry) => entry.source.id === summary.host);
      const paths = sourceEntry ? sourceEntry.files.filter(({ table }) => tablesInSession.has(table)).map(({ id }) => id) : [];
      if (sourceEntry && paths.length && typeof sourceEntry.source.detail === 'function') {
        remoteDetail = sourceEntry.source.detail({ provider: summary.provider, id: summary.id, paths }).catch((error) => {
          warnOnce(`Session details from ${summary.host} were not available: ${shortMessage(error)}`);
          return null;
        });
      }
    }
    const at = now().getTime();
    const reuseTitles = !reload && nativeTitles?.files === localFiles && at - nativeTitles.at < 10_000;
    if (listing && !reuseTitles) {
      nativeTitles = { files: localFiles, at, titles: sessionDetails.titles(localFiles, folders) };
    }
    // Restoring a selection must not open every unrelated Claude transcript for its title.
    const localLabels = listing || reuseTitles ? nativeTitles.titles
      : summary?.host === 'local' ? sessionDetails.titles(selectedFiles, summary.provider === 'codex' ? folders : [], { selectedId: summary.id }) : Promise.resolve(new Map());
    const labels = Promise.resolve(localLabels).then((local) => {
      const remote = remoteSessionTitles();
      if (!remote.size) return local ?? new Map();
      return new Map([...remote, ...(local ?? [])]);
    });
    const recent = listing ? sessionIndex.recent() : null;
    const detailWork = summary
      ? summary.host === 'local'
        ? Promise.all([
          sessionDetails.performance(summary, parts, files),
          sessionDetails.context(summary, parts, files, catalog),
          sessionDetails.models(summary, parts, files, catalog),
        ])
        : remoteDetail.then((remote) => Promise.all([
          sessionDetails.performance(summary, parts, files, remote),
          sessionDetails.context(summary, parts, files, catalog, remote),
          sessionDetails.models(summary, parts, files, catalog, remote),
        ]))
      : Promise.resolve([null, null, null]);
    const [open, titles, [performance, context, byModel]] = await Promise.all([annotations, labels, detailWork]);
    const missingTitles = new Map();
    const noteMissingTitle = (meta) => {
      if (!meta?.key || meta.host === 'local') return;
      if (titles.get(meta.key) || open.get(meta.key)?.title) return;
      if (!missingTitles.has(meta.key)) {
        missingTitles.set(meta.key, { key: meta.key, host: meta.host, provider: meta.provider, id: meta.id });
      }
    };
    if (listing) {
      // Only search or a project's session list displays titles; machine/project counts do not,
      // so opening the picker on its first level stays fast and resolves titles lazily.
      if (query !== undefined && query.trim()) {
        for (const meta of recent) noteMissingTitle(meta);
      } else if (host !== undefined && project !== undefined) {
        const wantedProject = project || '';
        for (const meta of recent) {
          if (meta.host === host && (meta.project || '') === wantedProject) noteMissingTitle(meta);
        }
      }
    }
    if (summary) noteMissingTitle(summary);
    if (missingTitles.size) await hydrateRemoteTitles([...missingTitles.values()], titles, refresh);
    let picker = {};
    if (listing) {
      if (query !== undefined && query.trim()) {
        picker = searchSessionChoices(recent, open, query, offset, titles);
      } else {
        const choices = sessionChoices(recent, open, titles);
        if (!hosted) {
          picker = { machines: sessionMachines(choices), total: choices.length };
        } else if (project === undefined) {
          picker = { host, projects: sessionProjects(choices, host), total: choices.length };
        } else {
          picker = { host, project, choices: sessionGroupChoices(choices, host, project), previousOffset: null, nextOffset: null };
        }
      }
    }
    return {
      ...picker,
      selected: summary ? { ...summary, ...(byModel ? { byModel } : {}), title: titles.get(summary.key) || open.get(summary.key)?.title || '', performance, context } : null,
    };
  }

  // One request for the project page: the same scan, settings and filters as a report, plus the
  // workspaces Orca lists (and the ones it listed before, so deleted worktrees keep their history).
  async function projectAnswer({ refresh, ...query }) {
    const [gathered, catalog, listing] = await Promise.all([
      gather({ force: Boolean(refresh), detach: false }),
      priceBook.catalog(),
      workspaceTable({ allowStale: true }),
    ]);
    // The project page only reports projects; unmatched usage is not part of the reply.
    const { unattributed: _unmatched, ...report } = buildWorkspaceReport(gathered.records, {
      ...query,
      now: now(),
      catalog,
      workspaces: listing.rows,
      caseInsensitive: platform === 'win32',
    });
    const focused = await focusedWorkspace(listing.rows);
    return {
      ...report,
      sources: gathered.statuses,
      workspaceError: listing.error,
      workspacesTruncated: listing.truncated,
      focused,
    };
  }

  // The focused Orca workspace, mapped to the workspace.list row it belongs to. `workspaceId` is the
  // same id workspace.list uses, so the id match is authoritative; branch and display name are only a
  // fallback for older Orca versions.
  async function focusedWorkspace(rows) {
    let context = null;
    try {
      context = await withTimeout(orca.host.call('workspace.readContext'), 1_500, 'workspace.readContext');
    } catch {
      context = null;
    }
    const candidates = [];
    if (lastFocusContext) candidates.push(lastFocusContext);
    if (context && context !== lastFocusContext) candidates.push(context);
    const describe = (candidate, row) => ({
      workspaceId: candidate.workspaceId ?? row.id,
      branch: candidate.branch ?? row.branch ?? null,
      displayName: candidate.displayName ?? row.name ?? null,
      projectId: row.projectId ?? null,
      path: row.path,
    });
    // Strong identity first across every candidate, then the branch/name fallback for older contexts
    // that carry no usable workspace id.
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue;
      const id = typeof candidate.workspaceId === 'string' ? candidate.workspaceId : null;
      if (!id) continue;
      const row = rows.find((workspace) => workspaceIdentityMatches(workspace, candidate));
      if (row) return describe(candidate, row);
    }
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue;
      const row = rows.find((workspace) => workspaceMatchesContext(workspace, candidate));
      if (row) return describe(candidate, row);
    }
    const primary = candidates.find((candidate) => candidate && typeof candidate === 'object');
    if (!primary) return null;
    return {
      workspaceId: typeof primary.workspaceId === 'string' ? primary.workspaceId : null,
      branch: typeof primary.branch === 'string' ? primary.branch : null,
      displayName: typeof primary.displayName === 'string' ? primary.displayName : null,
      projectId: null,
      path: null,
    };
  }

  // Resolves titles missing from the regular SSH scan (Codex state_*.sqlite threads and Claude
  // transcript previews) for the listed/selected remote sessions only.
  async function hydrateRemoteTitles(missing, titles, refresh = false) {
    const sourceByHost = new Map([...sources.values()].map((entry) => [entry.source.id, entry]));
    const groups = new Map(); // source -> { entry, sessions }
    for (const meta of missing) {
      const entry = sourceByHost.get(meta.host);
      if (!entry || typeof entry.source.resolveTitles !== 'function') continue;
      let group = groups.get(entry.source);
      if (!group) {
        group = { entry, sessions: [] };
        groups.set(entry.source, group);
      }
      group.sessions.push({ key: meta.key, provider: meta.provider, id: meta.id });
    }
    await Promise.all([...groups.entries()].map(async ([source, { entry, sessions }]) => {
      try {
        const resolved = await source.resolveTitles({ sessions, refresh });
        if (!(resolved instanceof Map)) return;
        for (const [key, title] of resolved) {
          if (!title) continue;
          if (!titles.get(key)) titles.set(key, title);
          if (entry.titles instanceof Map && !entry.titles.get(key)) entry.titles.set(key, title);
        }
      } catch (error) {
        warnOnce(`Session titles from ${source.id} were not available: ${shortMessage(error)}`);
      }
    }));
  }

  // Titles collected by SSH sources (currently Codex's session_index/threads tables). Keys are the
  // same provider/host/session keys the session index and picker use.
  function remoteSessionTitles() {
    const labels = new Map();
    for (const entry of sources.values()) {
      if (!(entry.titles instanceof Map)) continue;
      for (const [key, title] of entry.titles) if (!labels.has(key)) labels.set(key, title);
    }
    return labels;
  }

  // Orca can name open agents in the focused workspace. Historical records stay searchable by
  // metadata from the source tables, even on hosts where the agent roster is unavailable.
  function openSessionTitles(refresh) {
    const at = now().getTime();
    if (!refresh && openSessions && at - openSessions.at < 10_000) return openSessions.titles;
    const titles = Promise.resolve().then(() => orca.host.call('agents.list')).then((reply) => {
      const labels = new Map();
      for (const row of Array.isArray(reply?.agents) ? reply.agents : []) {
        if (typeof row?.agent !== 'string' || typeof row.sessionId !== 'string' || !row.sessionId) continue;
        const provider = row.agent === 'agy' ? 'antigravity' : row.agent;
        labels.set(sessionKey(provider, 'local', row.sessionId), {
          title: typeof row.title === 'string' ? row.title.trim().slice(0, 200) : '',
        });
      }
      return labels;
    }).catch(() => new Map());
    openSessions = { at, titles };
    return titles;
  }

  // Reports are kept per request shape for as long as the records they came from are current and the
  // local day is the same (ranges, the calendar and today's total move at midnight). The merged records
  // array is reused while its inputs are, so an unchanged request is a cache hit.
  function reportFor(records, { range, startDate, endDate, models, includeCache = true, providers, hosts, scope, catalog }) {
    const at = now();
    const day = localDayKey(at);
    if (cache.records !== records || cache.day !== day) cache = { records, day, reports: new Map() };
    const key = JSON.stringify([range, startDate ?? null, endDate ?? null, models ?? null, includeCache, providers ?? null, hosts ?? null, scope ?? null, catalog.version]);
    let report = cache.reports.get(key);
    if (!report) {
      const options = { range, now: at, catalog, includeCache };
      if (startDate !== undefined) options.startDate = startDate;
      if (endDate !== undefined) options.endDate = endDate;
      if (models !== undefined) options.models = models;
      if (providers !== undefined) options.providers = providers;
      if (hosts !== undefined) options.hosts = hosts;
      if (scope !== undefined) options.scope = scope;
      report = build(records, options);
      cache.reports.set(key, report);
    }
    return report;
  }

  // 'worktrees' keeps the records whose cwd is under a worktree Orca lists (or listed before).
  // When that list can't be read, the report is built unscoped and says why.
  async function scopeFor(scope) {
    if (scope !== 'worktrees') return {};
    const table = await workspaceTable();
    if (table.error) return { scopeError: `Worktree scope unavailable: ${table.error}` };
    return {
      scope: {
        roots: table.rows.filter((workspace) => workspace.kind === 'worktree').map((workspace) => workspace.path),
        caseInsensitive: platform === 'win32',
      },
    };
  }

  // The workspace list changes rarely. A stale copy answers the project page immediately while it is
  // refreshed in the background; the scope filter waits for the fresh list. On failure the last saved
  // list still answers, and the caller shows that it may be out of date.
  async function workspaceTable({ allowStale = false } = {}) {
    const at = now().getTime();
    if (workspaceCache && at - workspaceCache.at < WORKSPACE_TTL_MS) return workspaceCache;
    if (allowStale && workspaceCache) {
      refreshWorkspaceTable().catch(() => {});
      return workspaceCache;
    }
    if (workspaceRefresh) return workspaceRefresh;
    return refreshWorkspaceTable();
  }

  function refreshWorkspaceTable() {
    if (!workspaceRefresh) workspaceRefresh = readWorkspaceTable().finally(() => { workspaceRefresh = null; });
    return workspaceRefresh;
  }

  async function readWorkspaceTable() {
    const at = now().getTime();
    let rows = [];
    let truncated = false;
    let error = null;
    const remotePromise = discoverRemoteWorkspaces
      ? Promise.resolve().then(() => discoverRemoteWorkspaces()).catch(() => [])
      : Promise.resolve([]);
    try {
      const reply = await withTimeout(orca.host.call('workspace.list'), 2_000, 'workspace.list');
      rows = workspaceRowsOf(reply, platform);
      truncated = reply?.truncated === true;
    } catch (failure) {
      error = shortMessage(failure);
    }
    const remoteRows = await remotePromise;
    rows = mergeWorkspaceRows(rows, remoteRows, platform);
    const saved = await savedWorkspaces();
    if (error) {
      if (workspaceCache) {
        workspaceCache = { ...workspaceCache, at, error };
        return workspaceCache;
      }
      workspaceCache = { at, rows: mergeWorkspaceRows(saved, remoteRows, platform), truncated: false, error };
      return workspaceCache;
    }
    const current = new Set(rows.map((row) => workspacePathKey(row.path, platform)));
    const archived = saved
      .filter((row) => !current.has(workspacePathKey(row.path, platform)))
      .map((row) => ({ ...row, archived: true }));
    workspaceCache = { at, rows: [...rows, ...archived], truncated, error: null };
    rememberWorkspaces(rows, saved);
    return workspaceCache;
  }

  // The saved list is a plain path -> workspace map. A path seen before keeps its last name, branch
  // and project, so removing the worktree in Orca does not move its old usage into Unattributed.
  async function savedWorkspaces() {
    if (!workspaceFile) return [];
    workspaceHistory ??= fsp.readFile(workspaceFile, 'utf8')
      .then((text) => {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed?.workspaces)) return [];
        return parsed.workspaces.filter(validSavedWorkspace).map((row) => ({
          id: row.id,
          path: row.path,
          kind: row.kind === 'folder' ? 'folder' : 'worktree',
          name: typeof row.name === 'string' ? row.name : lastPathSegment(row.path),
          project: typeof row.project === 'string' ? row.project : null,
          projectId: typeof row.projectId === 'string' ? row.projectId : null,
          branch: typeof row.branch === 'string' ? row.branch : null,
          hostId: typeof row.hostId === 'string' ? row.hostId : null,
          hostLabel: typeof row.hostLabel === 'string' ? row.hostLabel : null,
          instanceId: typeof row.instanceId === 'string' ? row.instanceId : null,
          remoteId: typeof row.remoteId === 'string' ? row.remoteId : null,
          identityId: typeof row.identityId === 'string' ? row.identityId : null,
          seenAt: Number.isFinite(row.seenAt) ? row.seenAt : 0,
        }));
      })
      .catch(() => []);
    return workspaceHistory;
  }

  function rememberWorkspaces(rows, saved) {
    if (!workspaceFile) return;
    const merged = new Map(saved.map((row) => [workspacePathKey(row.path, platform), row]));
    let changed = false;
    const seenAt = now().getTime();
    for (const row of rows) {
      const key = workspacePathKey(row.path, platform);
      const previous = merged.get(key);
      if (!previous || METADATA_FIELDS.some((field) => previous[field] !== row[field])) changed = true;
      merged.set(key, { ...row, seenAt });
    }
    if (!changed) return;
    const list = [...merged.values()]
      .sort((a, b) => (b.seenAt ?? 0) - (a.seenAt ?? 0))
      .slice(0, WORKSPACE_HISTORY_MAX);
    workspaceHistory = Promise.resolve(list);
    workspaceSave = workspaceSave
      .then(async () => {
        await fsp.mkdir(dirname(workspaceFile), { recursive: true });
        const temp = `${workspaceFile}.tmp`;
        await fsp.writeFile(temp, JSON.stringify({ v: 1, workspaces: list }));
        await fsp.rename(temp, workspaceFile);
      })
      .catch((failure) => warnOnce(`workspace history was not saved: ${shortMessage(failure)}`));
  }

  // Reads the settings. A failed read logs once and keeps the last settings that were read, so a
  // transient failure doesn't close every SSH host and drop extra folders.
  async function readConfig() {
    let settings = lastSettings;
    try {
      settings = (await orca.host.call('settings.get'))?.settings ?? {};
      lastSettings = settings;
      settingsFailing = false;
    } catch (error) {
      if (!settingsFailing) orca.log(`Usage Meter: could not read settings, keeping the last ones: ${shortMessage(error)}`);
      settingsFailing = true;
    }
    return {
      claude: folderList(settings?.extraClaudeFolders, 'Extra Claude Code folder'),
      codex: folderList(settings?.extraCodexFolders, 'Extra Codex folder'),
      hosts: sshEntries(settingLines(settings?.sshHosts)),
      disabled: [...new Set(settingLines(settings?.disabledFolders).map((line) => expandHome(line, { platform, home })))],
    };
  }

  // Turns one transcript folder (a root or an extra folder, by the path its status shows) off or on. The
  // list lives in the disabledFolders setting, so it lasts across restarts and can be edited in Settings.
  async function toggleSource({ path, enabled }) {
    const settings = (await orca.host.call('settings.get'))?.settings ?? {};
    const lines = settingLines(settings.disabledFolders);
    const key = (value) => (platform === 'win32' ? value.toLowerCase() : value);
    const kept = lines.filter((line) => key(expandHome(line, { platform, home })) !== key(path));
    const next = enabled ? kept : [...kept, path];
    if (next.length !== lines.length || next.some((line, i) => line !== lines[i])) {
      await orca.host.call('settings.set', { key: 'disabledFolders', value: next.join('\n') });
    }
    return { disabled: next };
  }

  // '~' expands to home. Only absolute paths are kept, because the scanner reads them as given.
  function folderList(lines, label) {
    const out = [];
    for (const line of settingLines(lines)) {
      const folder = expandHome(line, { platform, home });
      if (!paths.isAbsolute(folder)) {
        warnOnce(`${label} "${line}" is not an absolute path, so it is skipped`);
        continue;
      }
      out.push(folder);
    }
    return [...new Set(out)];
  }

  // An SSH line is `host` or `name = host`. The name is what the panel shows (so a long or private
  // address never appears); it defaults to the host. Names must be unique.
  function sshEntries(lines) {
    const out = [];
    const names = new Set();
    for (const line of lines) {
      const m = /^(.+?)\s*=\s*(\S+)$/.exec(line);
      const host = m ? m[2] : line;
      const name = m ? m[1].trim() : line;
      if (names.has(name)) {
        warnOnce(`SSH name "${name}" is used twice; only the first line is kept`);
        continue;
      }
      names.add(name);
      out.push({ name, host, key: `${name}=${host}` });
    }
    return out;
  }

  // A bad settings line is logged once, not on every scan.
  function warnOnce(message) {
    if (warned.has(message)) return;
    warned.add(message);
    orca.log(`Usage Meter: ${message}`);
  }

  // One SSH source per listed host. A new host gets a source with its own cache file. A removed host
  // is closed and drops out of the report.
  function reconcile(hosts) {
    const wanted = new Set(hosts.map((h) => h.key));
    for (const [key, entry] of [...sources]) {
      if (wanted.has(key)) continue;
      sources.delete(key);
      closeSource(entry.name, entry.source);
    }
    for (const { name, host, key, port } of hosts) {
      if (sources.has(key)) continue;
      try {
        // Readable prefix plus a hash, so 'a@b' and 'a_b' never share a cache file.
        const hash = createHash('sha256').update(host).digest('hex').slice(0, 10);
        const cacheFile = sshCacheDir ? join(sshCacheDir, `ssh-v3-${host.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 40)}-${hash}.json`) : undefined;
        const options = { host, name, cacheFile, ...(port !== undefined ? { port } : {}) };
        sources.set(key, { name, source: makeSshSource(options), records: [], files: [], titles: new Map(), run: null });
      } catch (error) {
        warnOnce(`SSH host "${name}" was skipped: ${shortMessage(error)}`);
      }
    }
  }

  function closeSource(host, source) {
    const job = Promise.resolve()
      .then(() => source.close())
      .catch((error) => orca.log(`Usage Meter: closing ${host} failed: ${shortMessage(error)}`))
      .finally(() => closing.delete(job));
    closing.add(job);
    return job;
  }

  // Starts a scan of one SSH source, or joins the one already running. A run its caller stopped
  // waiting for is detached: if it finishes with new data, it posts usage.changed.
  function startSsh(host, entry, { force, detached }) {
    if (entry.run) {
      if (detached) entry.run.detached = true;
      return entry.run;
    }
    const run = { detached, finished: false, done: null };
    run.done = Promise.resolve()
      .then(() => entry.source.scan({ force }))
      .then(
        (result) => {
          // A reused result keeps its records array, so only a new array counts as new data.
          const fresh = result.records !== entry.records;
          entry.records = result.records;
          entry.files = filesOf(result);
          entry.titles = result.titles instanceof Map ? result.titles : new Map();
          return fresh && result.changed === true;
        },
        (error) => {
          orca.log(`Usage Meter: ${host}: ${shortMessage(error)}`);
          return false;
        },
      )
      .then((changed) => {
        run.finished = true;
        if (entry.run === run) entry.run = null;
        // A detached run was reported to the panel as still loading, so its result (new data, no
        // change, or an error) is always worth a redraw.
        if (run.detached) notify('usage.changed', { generatedAt: now().toISOString() });
      });
    entry.run = run;
    return run;
  }

  // Settings hosts come first; Orca's own remote projects and SSH-tunneled environments are added
  // automatically. The same machine is never scanned twice, and duplicate display names get a suffix.
  function hostsForScan(manual, auto) {
    const list = [...manual];
    const identity = (host, port) => `${String(host).toLowerCase()}\u0000${port === undefined || port === 22 ? '' : port}`;
    const seen = new Set(list.map((entry) => identity(entry.host, entry.port)));
    const names = new Set(list.map((entry) => entry.name));
    for (const entry of auto ?? []) {
      if (!entry || typeof entry.host !== 'string' || entry.host === '') continue;
      const id = identity(entry.host, entry.port);
      if (seen.has(id)) continue;
      seen.add(id);
      const base = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.host;
      let name = base;
      if (names.has(name)) {
        let n = 2;
        while (names.has(`${base} (${n})`)) n++;
        name = `${base} (${n})`;
      }
      names.add(name);
      list.push({ name, host: entry.host, ...(entry.port !== undefined ? { port: entry.port } : {}), key: entry.key ?? `${name}=${entry.host}` });
    }
    return list;
  }

  // Reads the settings, syncs the folders and hosts, and scans every source. The local scan is
  // awaited. SSH hosts get at most sshWaitMs; a host still running then is reported as loading. The
  // status bar poll (detach) never waits for SSH.
  async function gather({ force, detach, forceLocal = force }) {
    const config = await readConfig();
    let autoHosts = [];
    if (discoverHosts) {
      try {
        const listing = await workspaceTable({ allowStale: true });
        autoHosts = await discoverHosts({
          workspaceRows: listing.rows.filter((row) => !row.archived),
          platform,
          home,
        });
      } catch (error) {
        warnOnce(`Orca SSH hosts were not discovered: ${shortMessage(error)}`);
      }
    }
    scanner.setExtraRoots({ claude: config.claude, codex: config.codex, disabled: config.disabled });
    reconcile(hostsForScan(config.hosts, autoHosts));
    const hosts = [...sources];
    const runs = hosts.map(([host, entry]) => startSsh(host, entry, { force, detached: detach }));
    const sshWait = detach ? Promise.resolve() : waitUpTo(runs.map((run) => run.done), sshWaitMs);
    let local;
    try {
      local = await scanLocal(forceLocal);
      await sshWait;
    } finally {
      for (const run of runs) if (!run.finished) run.detached = true;
    }
    return {
      records: mergedRecords(local, hosts),
      statuses: [...local.statuses, ...hosts.map(([, entry]) => ({
        ...entry.source.status(),
        agents: distinctNames(asTable(entry.records), 'provider').filter(Boolean),
      }))],
      localChanged: local.changed,
    };
  }

  // The local scan, with the status entries for This machine and for each extra folder.
  async function scanLocal(force) {
    const started = now();
    const result = await scanner.scan({ force });
    sessionFiles = filesOf(result);
    sessionFolders = result.folders ?? [];
    const finished = now();
    if (finished - started >= HEAVY_MS) settleSoon();
    const stamp = { lastScanAt: finished.toISOString(), ms: finished - started };
    const local = {
      id: 'local',
      kind: 'local',
      label: 'This machine',
      state: 'ok',
      files: result.files,
      records: result.records.length,
      agents: [...new Set([
        ...(result.folders ?? [])
          .filter((folder) => ['ok', 'off'].includes(folder.state) || folder.files > 0 || folder.records > 0 || folder.latestRecordAt)
          .map((folder) => folder.kind),
        ...distinctNames(asTable(result.records), 'provider'),
      ].filter(Boolean))],
      ...stamp,
    };
    const notes = [];
    if (result.errors > 0) {
      notes.push(`${result.errors === 1 ? '1 transcript file' : `${result.errors} transcript files`} could not be read`);
    }
    const zstd = result.skipped?.zstd ?? 0;
    const tooLarge = result.skipped?.tooLarge ?? 0;
    if (zstd > 0) notes.push(`${zstd} compressed Codex ${zstd === 1 ? 'file' : 'files'} skipped: zstd unavailable`);
    if (tooLarge > 0) notes.push(`${tooLarge} compressed Codex ${tooLarge === 1 ? 'file' : 'files'} skipped: too large`);
    if (notes.length > 0) Object.assign(local, { state: 'warning', message: notes.join('; ') });
    // Every transcript root: the defaults, environment and Orca account homes, and the extra folders.
    const folders = (result.folders ?? []).map((folder) => ({
      id: `folder:${folder.path}`,
      kind: 'folder',
      host: 'local',
      label: folder.path,
      path: folder.path,
      provider: folder.kind,
      source: folder.source ?? 'extra',
      latestRecordAt: folder.latestRecordAt ?? null,
      state: folder.state,
      files: folder.files,
      records: folder.records,
      ...stamp,
      ...(folder.message ? { message: folder.message } : {}),
    }));
    return { records: result.records, files: sessionFiles, names: result.names, changed: result.changed === true, statuses: [local, ...folders] };
  }

  // Every local and SSH file goes to one store, which merges only what changed and returns the same table
  // when nothing did, so repeat requests keep their Report.
  function mergedRecords(local, hosts) {
    if (!hosts.some(([, entry]) => entry.records.length > 0)) {
      store = null; // no SSH usage any more: drop the merged copy and the remote tables it holds
      return asTable(local.records);
    }
    if (!store || (local.names && store.names !== local.names)) store = createRecordStore(local.names ? { names: local.names } : {});
    const list = [...local.files];
    for (const [host, entry] of hosts) for (const { id, table } of entry.files) list.push({ id: `${host}\u0000${id}`, table });
    return store.update(list);
  }

  // A failing panel post is logged and never blocks the status bar update that follows it.
  function notify(name, payload) {
    try {
      const sent = orca.panels.post(name, payload);
      if (typeof sent?.catch === 'function') {
        sent.catch((error) => orca.log(`Usage Meter: post ${name} failed: ${error?.message ?? error}`));
      }
    } catch (error) {
      orca.log(`Usage Meter: post ${name} failed: ${error?.message ?? error}`);
    }
  }

  async function poll({ forceLocal = false } = {}) {
    try {
      pollScan = gather({ force: false, detach: true, forceLocal });
      const gathered = await pollScan;
      // A new local day moves Today and every range, so the panel redraws even with no new usage.
      const at = now();
      const day = localDayKey(at);
      if (gathered.localChanged || day !== lastPollDay) notify('usage.changed', { generatedAt: at.toISOString() });
      lastPollDay = day;
      if (!statusBar) return;
      const catalog = await priceBook.catalog();
      if (cache.records !== gathered.records || cache.day !== day) cache = { records: gathered.records, day, reports: new Map() };
      if (cache.statusVersion !== catalog.version || !cache.status) {
        cache.status = statusText({ today: todayUsage(gathered.records, at, catalog) });
        cache.statusVersion = catalog.version;
      }
      await orca.host.call('statusBar.update', { id: STATUS_ID, ...cache.status });
    } catch (error) {
      orca.log(`Usage Meter: ${error?.message ?? error}`);
    } finally {
      pollScan = null;
    }
  }

  // An agent finishing a turn has just written to its transcript, so rescan this machine a moment
  // later. Bursts (several agents, or done followed by working) collapse into one rescan.
  let agentTimer = null;
  let agentRun = null;
  let agentAgain = false;
  function onAgentStatus(event) {
    openSessions = null;
    const done = event?.state === 'done' || event?.mainAgent?.state === 'done';
    if (!done || stopped) return;
    clearTimeout(agentTimer);
    agentTimer = setTimeout(runAgentRescan, agentSettleMs);
    agentTimer.unref?.();
  }
  async function runAgentRescan() {
    agentTimer = null;
    if (stopped) return;
    if (agentRun) {
      agentAgain = true;
      return;
    }
    agentRun = poll({ forceLocal: true });
    await agentRun;
    agentRun = null;
    if (agentAgain && !stopped) {
      agentAgain = false;
      runAgentRescan();
    }
  }
  let agentSubscription = null;
  try {
    agentSubscription = orca.events?.on?.('agent.status.changed', onAgentStatus) ?? null;
  } catch (error) {
    orca.log(`Usage Meter: agent events unavailable: ${error?.message ?? error}`);
  }

  // Switching workspaces in Orca changes which project the Projects page should follow. Terminal
  // churn inside the same workspace is ignored, and the panel decides whether it is following.
  let focusedWorkspaceId = null;
  let lastFocusContext = null;
  let focusSubscription = null;
  try {
    focusSubscription = orca.events?.on?.('workspace.changed', (event) => {
      const context = event?.context ?? null
      lastFocusContext = context && typeof context === 'object' ? context : null
      const id = typeof context?.workspaceId === 'string'
        ? context.workspaceId
        : context ? `${context.branch ?? ''}\u0000${context.displayName ?? ''}` : null
      if (id === focusedWorkspaceId) return
      focusedWorkspaceId = id
      // Only a workspace the cached list does not know needs a fresh read; ordinary focus changes
      // must not cost another workspace.list round trip.
      if (!workspaceCache?.rows.some((workspace) => workspaceIdentityMatches(workspace, context) || (!context?.workspaceId && workspaceMatchesContext(workspace, context)))) workspaceCache = null
      notify('usage.focus', { workspaceId: id, generatedAt: now().toISOString() })
    }) ?? null
  } catch (error) {
    orca.log(`Usage Meter: workspace focus events unavailable: ${error?.message ?? error}`);
  }

  // The next poll is scheduled only after this one settles, so polls never overlap each other.
  async function tick() {
    pending = poll();
    await pending;
    pending = null;
    if (!stopped) {
      timer = setTimeout(tick, pollMs);
      timer.unref?.();
    }
  }

  // An idle worker never collects a big scan's garbage; one full GC hands it back to the OS.
  function settleSoon() {
    if (stopped || gcTimer) return;
    gcTimer = setTimeout(() => {
      gcTimer = null;
      fullGc()?.();
    }, SETTLE_MS);
    gcTimer.unref?.();
  }

  return {
    ready: tick(),
    // Never rejects. Waits for the running poll and handler scans, flushes the local cache, then
    // closes the SSH sources (each flushes its own cache). A failed flush is logged.
    async stop() {
      stopped = true;
      clearTimeout(agentTimer);
      clearTimeout(gcTimer);
      agentSubscription?.dispose?.();
      focusSubscription?.dispose?.();
      await agentRun;
      clearTimeout(timer);
      timer = null;
      while (pending || inFlight.size > 0) {
        await Promise.allSettled([pending, ...inFlight]);
      }
      try {
        await scanner.flush();
      } catch (error) {
        orca.log(`Usage Meter: cache flush failed: ${error?.message ?? error}`);
      }
      await workspaceSave;
      for (const [host, entry] of [...sources]) closeSource(host, entry.source);
      sources.clear();
      await Promise.allSettled([...closing]);
      await Promise.resolve(scanner.close?.()).catch(() => {});
    },
  };
}

// Node exposes gc only behind --expose-gc; setting the flag at runtime makes a new context carry it.
let gcFn;
function fullGc() {
  if (gcFn !== undefined) return gcFn;
  gcFn = null;
  try {
    if (typeof globalThis.gc === 'function') gcFn = globalThis.gc;
    else {
      v8.setFlagsFromString('--expose-gc');
      const gc = vm.runInNewContext('gc');
      v8.setFlagsFromString('--no-expose-gc');
      if (typeof gc === 'function') gcFn = gc;
    }
  } catch {
    gcFn = null;
  }
  return gcFn;
}

// Resolves when every promise has settled, or after ms, whichever comes first.
function waitUpTo(promises, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    Promise.all(promises).then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// A host call that never answers must not hold a panel request open. The timer is unref'd so an
// idle worker can still exit.
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Rows of a workspace.list reply, which is { workspaces: [{ id, kind, path, name, project, ... }] }.
function workspaceRowsOf(reply, platform) {
  if (!Array.isArray(reply?.workspaces)) throw new Error('unexpected workspace.list reply');
  const byPath = new Map();
  for (const row of reply.workspaces) {
    if (!row || typeof row.path !== 'string' || !usableWorkspacePath(row.path)) continue;
    const key = workspacePathKey(row.path, platform);
    if (byPath.has(key)) continue;
    const id = typeof row.id === 'string' && row.id ? row.id : row.path;
    byPath.set(key, {
      id,
      path: row.path,
      kind: row.kind === 'folder' ? 'folder' : 'worktree',
      name: typeof row.name === 'string' && row.name.trim() ? row.name : lastPathSegment(row.path),
      project: typeof row.project === 'string' && row.project.trim() ? row.project : null,
      projectId: typeof row.projectId === 'string' && row.projectId ? row.projectId : null,
      branch: typeof row.branch === 'string' && row.branch ? row.branch : null,
      hostId: typeof row.hostId === 'string' && row.hostId ? row.hostId : null,
      hostLabel: typeof row.hostLabel === 'string' && row.hostLabel ? row.hostLabel : null,
      instanceId: instanceIdFromId(id),
      remoteId: null,
      identityId: null,
    });
  }
  return [...byPath.values()];
}

// Adds paired Orca server workspaces to the local workspace.list rows without replacing a local row
// for the same path. Remote rows carry instanceId so focus events can match them even when their
// host-qualified workspace id differs from the remote server's own identity key.
function mergeWorkspaceRows(base, extra, platform) {
  const byPath = new Map(base.map((row) => [workspacePathKey(row.path, platform), row]));
  for (const row of Array.isArray(extra) ? extra : []) {
    if (!row || typeof row.path !== 'string' || !usableWorkspacePath(row.path)) continue;
    const key = workspacePathKey(row.path, platform);
    if (byPath.has(key)) continue;
    byPath.set(key, {
      id: typeof row.id === 'string' && row.id ? row.id : row.path,
      instanceId: typeof row.instanceId === 'string' && row.instanceId ? row.instanceId : instanceIdFromId(row.id),
      remoteId: typeof row.remoteId === 'string' && row.remoteId ? row.remoteId : null,
      identityId: typeof row.identityId === 'string' && row.identityId ? row.identityId : null,
      path: row.path,
      kind: row.kind === 'folder' ? 'folder' : 'worktree',
      name: typeof row.name === 'string' && row.name.trim() ? row.name : lastPathSegment(row.path),
      project: typeof row.project === 'string' && row.project.trim() ? row.project : null,
      projectId: typeof row.projectId === 'string' && row.projectId ? row.projectId : null,
      branch: typeof row.branch === 'string' && row.branch ? row.branch : null,
      hostId: typeof row.hostId === 'string' && row.hostId ? row.hostId : null,
      hostLabel: typeof row.hostLabel === 'string' && row.hostLabel ? row.hostLabel : null,
    });
  }
  return [...byPath.values()];
}

function instanceIdFromId(id) {
  if (typeof id !== 'string') return null;
  const match = /(?:^|:)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(id);
  return match ? match[1] : null;
}

function workspaceIdentityMatches(row, context) {
  const id = typeof context?.workspaceId === 'string' ? context.workspaceId : null;
  if (!row || !id) return false;
  if (row.id === id || row.remoteId === id || row.identityId === id) return true;
  return Boolean(typeof row.instanceId === 'string' && row.instanceId && id.includes(row.instanceId));
}

function workspaceMatchesContext(row, context) {
  if (!row || !context || typeof context !== 'object') return false;
  if (workspaceIdentityMatches(row, context)) return true;
  const branch = typeof context.branch === 'string' ? context.branch : null;
  const displayName = typeof context.displayName === 'string' ? context.displayName : null;
  if (branch && row.branch && row.branch === branch) {
    if (!displayName || row.name === displayName || lastPathSegment(row.path) === displayName) return true;
  }
  return false;
}

function validSavedWorkspace(row) {
  return Boolean(
    row
    && typeof row === 'object'
    && typeof row.id === 'string'
    && row.id !== ''
    && typeof row.path === 'string'
    && usableWorkspacePath(row.path),
  );
}

function lastPathSegment(path) {
  return String(path).split(/[\\/]/).filter(Boolean).at(-1) ?? String(path);
}

// Windows folds case; elsewhere a case-only difference is a different folder.
function workspacePathKey(path, platform) {
  const slashed = String(path ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
  return platform === 'win32' ? slashed.toLowerCase() : slashed;
}

// Expands a leading '~' (alone, or before a separator) to the home dir. Other values pass through.
function expandHome(value, { platform, home }) {
  const paths = pathFor(platform);
  const tilde = value === '~' || value.startsWith(`~${paths.sep}`) || (platform === 'win32' && value.startsWith('~/'));
  return tilde ? paths.join(home, value.slice(1)) : value;
}

// Non-blank, non-comment lines of a multiline setting, trimmed.
function settingLines(value) {
  if (typeof value !== 'string') return [];
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

// Input from the panel: { range?, startDate?, endDate?, models?, includeCache?, providers?, scope?, hosts? }
// (query fields as in query.mjs). Anything malformed is rejected with code invalid_params.
function parseReportInput(input, at = new Date()) {
  const body = input === undefined ? {} : input;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw invalidParams('usage.report input must be an object');
  }
  let query;
  try {
    query = normalizeQuery(body, at);
  } catch (error) {
    throw invalidParams(error.message);
  }
  const scope = body.scope === undefined ? 'all' : body.scope;
  if (!SCOPES.has(scope)) throw invalidParams('scope must be one of all, worktrees');
  const out = { ...query, scope };
  if (body.providers !== undefined) {
    if (!Array.isArray(body.providers) || !body.providers.every((p) => typeof p === 'string')) {
      throw invalidParams('providers must be an array of strings');
    }
    out.providers = body.providers;
  }
  if (body.hosts !== undefined) {
    if (!Array.isArray(body.hosts) || !body.hosts.every((host) => typeof host === 'string' && host !== '')) {
      throw invalidParams('hosts must be an array of non-empty strings');
    }
    out.hosts = body.hosts;
  }
  return out;
}

function parseProjectInput(input, at = new Date()) {
  const body = input === undefined ? {} : input;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw invalidParams('usage.projects input must be an object');
  }
  let query;
  try {
    query = normalizeQuery(body, at);
  } catch (error) {
    throw invalidParams(error.message);
  }
  const out = { ...query };
  if (body.providers !== undefined) {
    if (!Array.isArray(body.providers) || !body.providers.every((p) => typeof p === 'string')) {
      throw invalidParams('providers must be an array of strings');
    }
    out.providers = body.providers;
  }
  if (body.hosts !== undefined) {
    if (!Array.isArray(body.hosts) || !body.hosts.every((host) => typeof host === 'string' && host !== '')) {
      throw invalidParams('hosts must be an array of non-empty strings');
    }
    out.hosts = body.hosts;
  }
  if (body.refresh !== undefined) {
    if (typeof body.refresh !== 'boolean') throw invalidParams('refresh must be a boolean');
    out.refresh = body.refresh;
  }
  return out;
}

function parseToggleInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw invalidParams('sources.toggle input must be an object');
  if (typeof input.path !== 'string' || input.path.trim() === '' || /[\r\n]/.test(input.path)) throw invalidParams('path must be a folder path');
  if (typeof input.enabled !== 'boolean') throw invalidParams('enabled must be a boolean');
  return { path: input.path, enabled: input.enabled };
}

function parseSessionsInput(input) {
  const body = input === undefined ? {} : input;
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw invalidParams('usage.sessions input must be an object');
  const { query, offset = 0, host, project, selected, refresh = false } = body;
  if (typeof refresh !== 'boolean') throw invalidParams('refresh must be a boolean');
  if (query !== undefined && (typeof query !== 'string' || query.length > 300)) throw invalidParams('query must be a string of at most 300 characters');
  if (!Number.isSafeInteger(offset) || offset < 0) throw invalidParams('offset must be a non-negative integer');
  if (host !== undefined && (typeof host !== 'string' || host === '' || host.length > 512)) throw invalidParams('host must be a non-empty string of at most 512 characters');
  if (project !== undefined && (typeof project !== 'string' || project.length > 2048)) throw invalidParams('project must be a string of at most 2048 characters');
  if (project !== undefined && host === undefined) throw invalidParams('project requires host');
  if (selected !== undefined && (typeof selected !== 'string' || !selected || selected.length > 1500)) {
    throw invalidParams('selected must be a non-empty session key of at most 1500 characters');
  }
  return { query, offset, host, project, selected, refresh };
}

function parsePricesInput(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw invalidParams('prices.apply input must be an object');
  }
  if (typeof input.diffId !== 'string' || input.diffId === '') throw invalidParams('diffId must be a non-empty string');
  if (!Array.isArray(input.keys) || !input.keys.every((key) => typeof key === 'string')) {
    throw invalidParams('keys must be an array of strings');
  }
  return { diffId: input.diffId, keys: input.keys };
}

function localDayKey(at) {
  return `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
}

function invalidParams(message) {
  const error = new Error(message);
  error.code = 'invalid_params';
  return error;
}

// First line of an error, cut so it fits a status line or a report note.
function shortMessage(error) {
  const text = String(error?.message ?? error ?? '').split('\n')[0].trim() || 'unknown error';
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

export { compact };

// Status bar text and tooltip: today's tokens, cost and cache hit rate.
export function statusText(report) {
  const today = report?.today ?? { total: 0, costUsd: 0 };
  const last = report?.daily?.[report.daily.length - 1] ?? today;
  const read = last?.cacheRead ?? 0;
  const denom = read + (last?.input ?? 0) + (last?.cacheWrite ?? 0);
  const hit = denom > 0 ? `${Math.min(99.9, Math.round((read / denom) * 1000) / 10).toFixed(1)}% cache hits` : 'no cache use yet';
  return {
    text: `${compact(today.total)} today`,
    tooltip: `Today: ${compact(today.total)} tokens · $${(today.costUsd ?? 0).toFixed(2)} est. · ${hit}. Click to show or hide the sidebar.`,
  };
}

function filesOf(result) {
  return result.sources ?? [{ id: '', table: asTable(result.records) }];
}
