#!/usr/bin/env node
// Times what the panel waits for, through the worker's own handlers, against this machine's
// real transcripts. Uses a temp cache file, so the real plugin cache is never touched.
//   open (cold):      first usage.report with no cache file (first install)
//   open (restart):   first usage.report after a worker restart (cache loaded from disk)
//   switch range:     usage.report for 30d / 90d / all on a warm worker
//   reopen:           the same request again inside the 5 s reuse window
//   refresh button:   usage.refresh
//   report size:      JSON bytes sent to the panel per range
//   session:          restore the most recent session after a worker restart
//   peak RSS:         the most memory the process (threads included) used during the run
// Usage: node scripts/bench-worker.mjs [runs] [--codex <extra Codex folder>]
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createScanner } from '../src/node/scan.mjs';
import { startWorker } from '../src/worker.mjs';
import { asTable } from '../src/core/table.mjs';

const RUNS = Number(process.argv[2]) || 5;
const codexAt = process.argv.indexOf('--codex');
const settings = { extraCodexFolders: codexAt > 0 ? process.argv[codexAt + 1] : '' };
const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'usage-bench-worker-'));
const cacheFile = path.join(dir, 'scan-cache-v4.json');

let offset = 0; // moves the clock past the 5 s reuse window without sleeping
const clock = () => Date.now() + offset;

function boot() {
  const handlers = new Map();
  let workspaces = [];
  const orca = {
    panels: { handle: (name, fn) => handlers.set(name, fn), post() {} },
    host: {
      call: async (method) => {
        if (method === 'settings.get') return { settings };
        if (method === 'workspace.list') return { workspaces };
        return undefined;
      },
    },
    log() {},
  };
  const scanner = createScanner({ home: os.homedir(), cacheFile, now: clock });
  const worker = startWorker(orca, scanner, { pollMs: 3_600_000, sshCacheDir: dir, priceDir: dir });
  return { worker, scanner, call: (name, input) => handlers.get(name)(input, {}), setWorkspaces: (rows) => { workspaces = rows; } };
}

async function time(fn) {
  const t = performance.now();
  const out = await fn();
  return [performance.now() - t, out];
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const fmt = (ms) => `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`.padStart(9);
const rows = [];
const row = (name, ms, note = '') => rows.push(`${name.padEnd(28)}${fmt(ms)}  ${note}`);

try {
  // Cold: no cache file. The status bar poll starts the first scan; the panel request joins it.
  let w = boot();
  const [cold, r7] = await time(() => w.call('usage.report', { range: '7d' }));
  row('open (cold, no cache)', cold, `${r7.totals.turns.toLocaleString()} turns in 7d`);
  await w.worker.stop();

  const restarts = [];
  for (let i = 0; i < RUNS; i++) {
    w = boot();
    const [ms] = await time(() => w.call('usage.report', { range: '7d' }));
    restarts.push(ms);
    await w.worker.stop();
  }
  row('open (worker restart)', median(restarts), `median of ${RUNS}`);

  w = boot();
  await w.call('usage.report', { range: '7d' });
  for (const range of ['30d', '90d', 'all']) {
    const xs = [];
    for (let i = 0; i < RUNS; i++) {
      offset += 6_000;
      const [ms] = await time(() => w.call('usage.report', { range }));
      xs.push(ms);
    }
    row(`switch range → ${range}`, median(xs), 'rescan (stat only) + build');
  }
  const again = [];
  for (let i = 0; i < RUNS; i++) again.push((await time(() => w.call('usage.report', { range: 'all' })))[0]);
  row('reopen (within 5 s)', median(again), 'served from memory');

  const refresh = [];
  for (let i = 0; i < Math.min(RUNS, 3); i++) {
    offset += 6_000;
    refresh.push((await time(() => w.call('usage.refresh', {})))[0]);
  }
  row('refresh button', median(refresh), `median of ${refresh.length}`);

  const sizes = [];
  for (const range of ['7d', '30d', '90d', 'all']) {
    const r = await w.call('usage.report', { range });
    sizes.push(`${range} ${(JSON.stringify(r).length / 1024).toFixed(1)} KB`);
  }
  // One workspace per recorded working directory, grouped into projects by name: enough to time
  // the attribution pass on real data.
  const scanned = await w.scanner.scan({ force: false });
  const cwds = new Map();
  const table = asTable(scanned.records);
  for (let i = 0; i < table.length; i++) {
    const cwd = table.nameAt('cwd', i);
    if (cwd) cwds.set(cwd, table.nameAt('project', i) ?? null);
  }
  w.setWorkspaces([...cwds].map(([cwd, project], i) => ({
    id: `w-${i}`, kind: 'folder', name: project || cwd, path: cwd, branch: null,
    project: project || null, projectId: project ? `p-${project}` : `p-${i}`, hostId: 'local',
  })));
  const [projectMs, projectReport] = await time(() => w.call('usage.projects', { range: '7d' }));
  row('project page', projectMs, `${projectReport.projectCount} projects, ${projectReport.workspaceCount} workspaces, ${(JSON.stringify(projectReport).length / 1024).toFixed(1)} KB`);
  const [pickerMs, picker] = await time(() => w.call('usage.sessions', { query: '' }));
  row('session picker', pickerMs, 'first page with titles');
  await w.worker.stop();
  const selected = picker.choices[0]?.key;
  if (selected) {
    w = boot();
    const [restore] = await time(() => w.call('usage.sessions', { selected }));
    row('session (worker restart)', restore, 'including context and timing');
    const [repeat] = await time(() => w.call('usage.sessions', { selected }));
    row('session (warm)', repeat);
    await w.worker.stop();
  }

  console.log(`machine: ${os.cpus()[0]?.model ?? 'cpu'} ×${os.cpus().length}, load ${os.loadavg()[0].toFixed(1)}, node ${process.version}`);
  console.log(rows.join('\n'));
  console.log(`report size: ${sizes.join(' · ')} (limit 1 MiB)`);
  console.log(`peak RSS: ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
} finally {
  await fsp.rm(dir, { recursive: true, force: true });
}
