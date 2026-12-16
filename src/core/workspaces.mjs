// Pure: usage records -> per-Orca-project and per-workspace reports. A record belongs to the deepest
// workspace whose path contains its working directory at a segment boundary; anything else is
// unattributed. Workspaces that Orca no longer lists can still be passed in (marked archived), so a
// deleted worktree keeps the history it accumulated.
import { selectRecords } from './filters.mjs';
import { DEFAULT_CATALOG, tableCosts } from './pricing.mjs';
import { dayKey, normalizeQuery } from './query.mjs';

const TOP_MODELS = 8;
const TOP_UNATTRIBUTED = 20;

// Slashes are unified and a trailing separator dropped. Windows paths fold case for matching.
export function normalizeWorkspacePath(value, fold = false) {
  const slashed = String(value ?? '').replaceAll('\\', '/').replace(/\/+$/, '');
  return fold ? slashed.toLowerCase() : slashed;
}

// '/' (or a bare drive) would contain every session, so it never acts as a workspace root.
export function usableWorkspacePath(value) {
  const path = normalizeWorkspacePath(value);
  return path !== '' && !/^[a-z]:$/i.test(path);
}

// Longest root first, so a worktree nested inside another workspace wins. `cwd` may be a subfolder.
export function createWorkspaceMatcher(workspaces, { caseInsensitive = false } = {}) {
  const roots = [];
  workspaces.forEach((workspace, index) => {
    const path = normalizeWorkspacePath(workspace?.path, caseInsensitive);
    if (usableWorkspacePath(path)) roots.push({ index, path });
  });
  roots.sort((a, b) => b.path.length - a.path.length);
  const memo = new Map();
  return (cwd) => {
    const key = typeof cwd === 'string' ? cwd : '';
    if (memo.has(key)) return memo.get(key);
    const path = normalizeWorkspacePath(key, caseInsensitive);
    let found = null;
    if (path) {
      for (const root of roots) {
        if (path === root.path || path.startsWith(`${root.path}/`)) {
          found = workspaces[root.index];
          break;
        }
      }
    }
    memo.set(key, found);
    return found;
  };
}

export function buildWorkspaceReport(records, options = {}) {
  const now = options.now ?? new Date();
  const catalog = options.catalog ?? DEFAULT_CATALOG;
  const workspaces = Array.isArray(options.workspaces) ? options.workspaces.filter((w) => w && typeof w === 'object') : [];
  const { range, startDate, endDate, models, includeCache } = normalizeQuery(options, now);
  const selected = selectRecords(records, {
    range,
    startDate,
    endDate,
    models,
    now,
    providers: options.providers,
    hosts: options.hosts,
  });
  const { table, rows, count, days, startDay, endDay } = selected;
  // Today (and any custom range covering a single local day) also carries 24 local-hour buckets
  // for the page's intraday distribution chart.
  const singleDay = startDay === endDay;
  const { costs } = tableCosts(table, catalog);
  const names = table.names;
  const nameOf = (id) => (id < 0 ? undefined : names[id]);
  const match = createWorkspaceMatcher(workspaces, { caseInsensitive: options.caseInsensitive });
  const workspaceIndex = new Map(workspaces.map((workspace, index) => [workspace, index]));

  const all = newBucket();
  const matched = newBucket();
  const workspaceBuckets = new Map(); // workspace index -> bucket
  const projectBuckets = new Map();
  const unattributed = new Map();

  const byCwd = new Map(); // cwd name id -> workspace index, or -1
  const workspaceOf = (cwdId) => {
    if (byCwd.has(cwdId)) return byCwd.get(cwdId);
    const found = match(nameOf(cwdId) ?? '');
    const index = found ? workspaceIndex.get(found) : -1;
    byCwd.set(cwdId, index);
    return index;
  };

  // Every current workspace belongs on the page, showing 0 when it has no usage in this range.
  // Archived ones are added only when a record still points at them.
  for (const workspace of workspaces) if (!workspace.archived) projectBucket(workspace);

  for (let k = 0; k < count; k++) {
    const day = days[k];
    if (day < startDay || day > endDay) continue;
    const i = rows[k];
    const cost = Number.isNaN(costs[i]) ? null : costs[i];
    addTurn(all, i, cost, day);
    const index = workspaceOf(table.cwd[i]);
    const workspace = index >= 0 ? workspaces[index] : null;
    if (!workspace) {
      // Group unmatched usage by full working directory, with one key for separators and case, so
      // C:\repo and C:/repo land together while the display keeps the first spelling.
      const cwd = nameOf(table.cwd[i]);
      const display = cwd ? normalizeWorkspacePath(cwd) : nameOf(table.project[i]) || '—';
      const key = options.caseInsensitive ? display.toLowerCase() : display;
      const other = getOrSet(unattributed, key, () => Object.assign(newBucket(), { name: display }));
      addTurn(other, i, cost, day);
      continue;
    }
    addTurn(matched, i, cost, day);
    addTurn(workspaceBucket(index, workspace), i, cost, day);
    addTurn(projectBucket(workspace), i, cost, day);
  }

  const projectRows = [...projectBuckets.values()]
    .map(projectSummary)
    .filter((project) => project.turns > 0 || project.workspaces.some((workspace) => !workspace.archived))
    .sort((a, b) => b.total - a.total || compareText(a.name, b.name));
  const unattributedRows = [...unattributed.values()]
    .map(projectSummary)
    .sort((a, b) => b.total - a.total || compareText(a.name, b.name));
  const shownUnattributed = unattributedRows.slice(0, TOP_UNATTRIBUTED);
  const unattributedTotals = newBucket();
  for (const entry of unattributed.values()) mergeBucket(unattributedTotals, entry);

  return {
    generatedAt: now.toISOString(),
    range,
    startDate: dayKey(startDay),
    endDate: dayKey(endDay),
    includeCache,
    models: [...selected.allModels].sort(),
    providers: [...selected.allProviders].sort(),
    hosts: sortHosts(selected.allHosts),
    totals: totalFields(all),
    attributed: totalFields(matched),
    projects: projectRows,
    projectCount: projectRows.length,
    workspaceCount: projectRows.reduce((sum, project) => sum + project.workspaceCount, 0),
    archivedWorkspaceCount: projectRows.reduce((sum, project) => sum + project.archivedWorkspaceCount, 0),
    unattributed: {
      totals: totalFields(unattributedTotals),
      projects: shownUnattributed,
      more: Math.max(0, unattributedRows.length - shownUnattributed.length),
    },
  };

  function workspaceBucket(index, workspace) {
    let bucket = workspaceBuckets.get(index);
    if (!bucket) {
      bucket = Object.assign(newBucket(), {
        meta: workspace,
        id: workspace.id ?? workspace.path,
        name: workspace.name || lastSegment(workspace.path),
        kind: workspace.kind === 'folder' ? 'folder' : 'worktree',
        branch: typeof workspace.branch === 'string' ? workspace.branch : null,
        path: workspace.path,
        hostId: typeof workspace.hostId === 'string' ? workspace.hostId : null,
        hostLabel: typeof workspace.hostLabel === 'string' && workspace.hostLabel ? workspace.hostLabel : null,
        archived: Boolean(workspace.archived),
      });
      workspaceBuckets.set(index, bucket);
    }
    return bucket;
  }

  function projectBucket(workspace) {
    const projectId = workspace.projectId ?? null;
    const name = workspace.project || workspace.name || lastSegment(workspace.path);
    const key = `${workspace.hostId ?? 'local'}\u0000${projectId ?? `path:${workspace.path}`}`;
    let bucket = projectBuckets.get(key);
    if (!bucket) {
      bucket = Object.assign(newBucket(), {
        key,
        id: projectId ?? `${workspace.hostId ?? 'local'}|${workspace.path}`,
        name,
        kind: workspace.kind === 'folder' && !projectId ? 'folder' : 'git',
        hostId: typeof workspace.hostId === 'string' ? workspace.hostId : null,
        hostLabel: typeof workspace.hostLabel === 'string' && workspace.hostLabel ? workspace.hostLabel : null,
        archived: true,
        workspaces: [],
      });
      projectBuckets.set(key, bucket);
    }
    bucket.archived = bucket.archived && Boolean(workspace.archived);
    if (!bucket.workspaces.some((entry) => entry.meta === workspace)) {
      bucket.workspaces.push({ meta: workspace, bucket: workspaceBucket(workspaceIndex.get(workspace), workspace) });
    }
    return bucket;
  }

  function addTurn(bucket, i, cost, day) {
    const input = table.input[i];
    const output = table.output[i];
    const cacheRead = table.cacheRead[i];
    const cacheWrite = table.cacheWrite[i];
    const total = input + output + (includeCache ? cacheRead + cacheWrite : 0);
    addTokens(bucket, input, output, cacheRead, cacheWrite, cost, includeCache);
    bucket.sessions.add(`${table.provider[i]}:${table.sessionId[i]}`);
    bucket.turns += 1;
    if (table.ms[i] > bucket.lastAt) bucket.lastAt = table.ms[i];
    if (singleDay) {
      const hourly = bucket.hourly ??= new Array(24).fill(0);
      hourly[new Date(table.ms[i]).getHours()] += total;
    }
    const dayEntry = getOrSet(bucket.days, day, () => ({ total: 0, costUsd: 0, priced: 0, unpriced: 0 }));
    dayEntry.total += total;
    if (cost === null) dayEntry.unpriced += 1;
    else {
      dayEntry.priced += 1;
      dayEntry.costUsd += cost;
    }
    const modelEntry = getOrSet(bucket.models, table.model[i], () => ({ id: table.model[i], totals: newBucket(), providers: new Map() }));
    addTokens(modelEntry.totals, input, output, cacheRead, cacheWrite, cost, includeCache);
    const providerName = nameOf(table.provider[i]) ?? 'unknown';
    modelEntry.providers.set(providerName, (modelEntry.providers.get(providerName) ?? 0) + total);
    addTokens(getOrSet(bucket.agents, providerName, newBucket), input, output, cacheRead, cacheWrite, cost, includeCache);
  }

  function projectSummary(bucket) {
    const totals = totalFields(bucket);
    const share = (value) => (totals.total > 0 ? value / totals.total : 0);
    const workspaces = (bucket.workspaces ?? [])
      .map(({ bucket: entry }) => {
        const entryTotals = totalFields(entry);
        const entryShare = (value) => (entryTotals.total > 0 ? value / entryTotals.total : 0);
        return {
          id: entry.id,
          name: entry.name,
          kind: entry.kind,
          branch: entry.branch,
          path: entry.path,
          hostId: entry.hostId,
          hostLabel: entry.hostLabel ?? null,
          archived: entry.archived,
          ...entryTotals,
          lastAt: Number.isFinite(entry.lastAt) ? new Date(entry.lastAt).toISOString() : null,
          daily: dailyRows(entry),
          ...(singleDay ? { hourly: hourlyRows(entry) } : {}),
          models: modelRows(entry, entryShare).slice(0, TOP_MODELS),
        };
      })
      .filter((entry) => entry.turns > 0 || !entry.archived)
      .sort((a, b) => b.total - a.total || compareText(a.name, b.name));
    return {
      id: bucket.id ?? bucket.name,
      name: bucket.name,
      kind: bucket.kind ?? null,
      hostId: bucket.hostId ?? null,
      hostLabel: bucket.hostLabel ?? null,
      archived: Boolean(bucket.archived),
      path: bucket.path ?? null,
      ...totals,
      lastAt: Number.isFinite(bucket.lastAt) ? new Date(bucket.lastAt).toISOString() : null,
      models: modelRows(bucket, share).slice(0, TOP_MODELS),
      agents: agentRows(bucket, totals),
      daily: dailyRows(bucket),
      ...(singleDay ? { hourly: hourlyRows(bucket) } : {}),
      workspaces,
      workspaceCount: workspaces.length,
      archivedWorkspaceCount: workspaces.filter((entry) => entry.archived).length,
    };
  }

  function modelRows(bucket, share) {
    return [...bucket.models.values()]
      .map((entry) => ({
        model: nameOf(entry.id) ?? null,
        provider: topProvider(entry.providers),
        ...totalFields(entry.totals),
        share: share(entry.totals.total),
      }))
      .sort((a, b) => b.total - a.total);
  }

  function agentRows(bucket, totals) {
    return [...bucket.agents]
      .map(([provider, entry]) => ({ provider, ...totalFields(entry), share: totals.total > 0 ? entry.total / totals.total : 0 }))
      .sort((a, b) => b.total - a.total);
  }

  function dailyRows(bucket) {
    const out = [];
    for (let day = startDay; day <= endDay; day++) {
      const entry = bucket.days.get(day);
      out.push({ day: dayKey(day), total: entry?.total ?? 0, costUsd: entry && entry.priced > 0 ? entry.costUsd : 0 });
    }
    return out;
  }

  function hourlyRows(bucket) {
    return bucket.hourly ? bucket.hourly.slice() : new Array(24).fill(0);
  }

  function totalFields(bucket) {
    return {
      input: bucket.input,
      output: bucket.output,
      cacheRead: bucket.cacheRead,
      cacheWrite: bucket.cacheWrite,
      total: bucket.total,
      costUsd: bucket.pricedTurns === 0 ? 0 : bucket.costUsd,
      hasUnpriced: bucket.unpricedTurns > 0,
      sessions: bucket.sessions.size,
      turns: bucket.turns,
    };
  }
}

function newBucket() {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
    costUsd: 0,
    pricedTurns: 0,
    unpricedTurns: 0,
    turns: 0,
    sessions: new Set(),
    models: new Map(),
    agents: new Map(),
    days: new Map(),
    lastAt: -Infinity,
  };
}

function mergeBucket(into, from) {
  into.input += from.input;
  into.output += from.output;
  into.cacheRead += from.cacheRead;
  into.cacheWrite += from.cacheWrite;
  into.total += from.total;
  into.costUsd += from.costUsd;
  into.pricedTurns += from.pricedTurns;
  into.unpricedTurns += from.unpricedTurns;
  into.turns += from.turns;
  for (const key of from.sessions) into.sessions.add(key);
  if (from.lastAt > into.lastAt) into.lastAt = from.lastAt;
  return into;
}

function addTokens(bucket, input, output, cacheRead, cacheWrite, cost, includeCache) {
  bucket.input += input;
  bucket.output += output;
  bucket.cacheRead += cacheRead;
  bucket.cacheWrite += cacheWrite;
  bucket.total += input + output + (includeCache ? cacheRead + cacheWrite : 0);
  if (cost === null) bucket.unpricedTurns += 1;
  else {
    bucket.pricedTurns += 1;
    bucket.costUsd += cost;
  }
}

function getOrSet(map, key, make) {
  let value = map.get(key);
  if (value === undefined) map.set(key, (value = make()));
  return value;
}

function lastSegment(path) {
  const parts = String(path ?? '').split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? String(path ?? '');
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// 'local' first, the other hosts sorted, as the global report does.
function sortHosts(hosts) {
  return [...hosts].sort().sort((a, b) => (b === 'local') - (a === 'local'));
}

function topProvider(providers) {
  let best = null;
  let bestTotal = -1;
  for (const [provider, total] of providers) {
    if (total > bestTotal) {
      best = provider;
      bestTotal = total;
    }
  }
  return best;
}
