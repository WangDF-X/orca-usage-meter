import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createScanner } from '../src/node/scan.mjs';
import { readConversationBlobs } from '../src/node/antigravity-source.mjs';
import { NameDict } from '../src/core/table.mjs';
import { buildCatalog } from '../src/core/catalog.mjs';
import { buildReport } from '../src/core/report.mjs';
import { createSessionIndex, sessionKey } from '../src/core/sessions.mjs';
import { createSessionDetails } from '../src/node/session-details.mjs';

const sqlite = await import('node:sqlite').catch(() => null);

async function conversation(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-agy-'));
  const dir = path.join(home, '.gemini', 'antigravity-cli', 'conversations');
  await fs.mkdir(dir, { recursive: true });
  const id = 'e9d4881f-16c2-45cf-a930-d7b709acd99d';
  const file = path.join(dir, `${id}.db`);
  const db = new sqlite.DatabaseSync(file);
  t.after(async () => {
    db.close();
    await fs.rm(home, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY, data BLOB);
    CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
  `);
  const scanner = createScanner({ home, env: process.platform === 'win32' ? { USERPROFILE: home } : {}, threads: 0 });
  return { home, dir, id, file, db, scanner };
}

test('shared side-question history counts once globally and remains in each session', { skip: !sqlite }, async (t) => {
  const { dir, id, file, db, scanner } = await conversation(t);
  const at = 1800000000;
  function generation(response, time = at, input = 100, model = 'gemini') {
    const usage = wire([2, input], [3, 20], [9, 5], [10, 15], [11, response]);
    return wire([1, wire([4, usage], [19, model], ...(time ? [[9, wire([4, wire([1, time])])]] : []))]);
  }
  const insert = 'INSERT INTO gen_metadata VALUES (?, ?)';
  db.prepare(insert).run(1, generation('shared'));
  const childId = '00000000-0000-4000-8000-000000000002';
  const childFile = path.join(dir, childId + '.db');
  await fs.copyFile(file, childFile);
  const child = new sqlite.DatabaseSync(childFile);
  try {
    child.prepare(insert).run(2, generation('new'));
  } finally { child.close(); }

  const result = await scanner.scan();
  assert.equal(result.records.length, 2);
  const index = createSessionIndex();
  index.update(result.sources.map(s => s.table));
  assert.equal(index.summarize(sessionKey('antigravity', 'local', id)).total, 120);
  assert.equal(index.summarize(sessionKey('antigravity', 'local', childId)).total, 240);

  const add = db.prepare(insert);
  add.run(2, generation('shared', at + 1));
  add.run(3, generation('shared', at, 101));
  add.run(4, generation('shared', at, 100, 'other'));
  add.run(5, generation('', at));
  add.run(6, generation('estimated', null));
  const sibling = path.join(dir, '00000000-0000-4000-8000-000000000003.db');
  await fs.copyFile(file, sibling);
  assert.equal((await scanner.scan({ force: true })).records.length, 9);
  await fs.unlink(sibling);
  assert.equal((await scanner.scan({ force: true })).records.length, 7);
});

test('Antigravity CLI reads usage metadata, skips invalid counts, and updates a changed conversation', { skip: !sqlite }, async (t) => {
  const { home, dir, id, file, db, scanner } = await conversation(t);
  const first = new Date(2026, 9, 1, 10).getTime();
  const next = new Date(2026, 9, 2, 11).getTime();
  const stamp = (ms) => wire([1, ms / 1000]);
  const cwd = path.join(home, 'example-project');
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', wire([1, wire([1, pathToFileURL(cwd).href])], [2, stamp(first)]));
  const usage = (id, output = 20) => wire([2, 100], [3, output], [4, 7], [5, 50], [9, 5], [10, 15], [11, id]);
  const generation = (usage, { id = 'gemini-4-hydrogen', at, window } = {}) => wire([1, wire(
    [4, usage],
    [19, id],
    ...(at ? [[9, wire([4, stamp(at)])], [11, wire([1, 5])], [12, wire([1, 1])]] : []),
    ...(window ? [[9, wire([10, window])]] : []),
  )]);
  const insert = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
  insert.run(1, generation(usage('one'), { at: first }));
  insert.run(2, generation(usage('bad', 99), { at: first }));

  const firstScan = await scanner.scan();
  assert.equal(firstScan.records.length, 1);
  assert.match(firstScan.folders.find(({ kind }) => kind === 'antigravity').message, /1 unsupported usage record/);
  assert.deepEqual(firstScan.records.recordAt(0), {
    key: JSON.stringify(['antigravity', 'response', 'one', first, 'gemini-4-hydrogen', 100, 20, 5, 50, 7]), provider: 'antigravity', ts: new Date(first).toISOString(), model: 'gemini-4-hydrogen',
    project: 'example-project', sessionId: id, input: 100, output: 20, cacheRead: 50, cacheWrite: 7, cacheWrite1h: 0, cwd, host: 'local',
  });

  const category = (name, tokens) => wire([1, name], [4, tokens]);
  const mix = wire(
    [1, category('System Prompt', 50)],
    [1, category('Skills', 12)],
    [1, category('Subagents', 8)],
    [1, category('Chat Messages', 100)],
    [1, category('Tools', 20)],
    [2, 190],
  );
  insert.run(3, generation(usage('two'), { id: 'gemini-4-neon', window: wire([1, 190], [3, mix], [4, 512_000]) }));
  const step = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?, ?)');
  step.run(0, 14, 3, null, null);
  step.run(1, 15, 3, wire([1, stamp(first)], [9, usage('one')]), null);
  step.run(2, 23, 3, null, null);
  step.run(3, 14, 3, null, null);
  step.run(4, 15, 3, wire([1, stamp(next)], [6, stamp(next + 2_000)], [7, stamp(next + 4_000)], [9, usage('two')]), Buffer.from('not read'));
  step.run(5, 23, 6, null, null);
  await fs.utimes(file, new Date(), new Date(Date.now() + 1000));
  const refreshed = await scanner.scan({ force: true });
  assert.equal(refreshed.records.length, 2);
  const index = createSessionIndex();
  index.update(refreshed.sources.map(({ table }) => table));
  const summary = index.summarize(sessionKey('antigravity', 'local', id));
  assert.equal(summary.latestAt, next, 'step timestamp is joined by response ID');
  assert.equal(summary.total, 340);
  assert.equal(summary.records, 2);
  assert.equal(summary.activity.unit, 'day');
  assert.deepEqual(summary.activity.buckets.map(({ total }) => total), [170, 170]);
  assert.deepEqual(summary.byModel.map(({ model }) => model), ['gemini-4-hydrogen', 'gemini-4-neon']);
  const details = createSessionDetails();
  const samples = await details.performance(summary, index.parts(summary.key), new Map(refreshed.sources.map((file) => [file.table, file])));
  assert.deepEqual(samples.first, { value: 1_500, samples: 2 });
  assert.deepEqual(samples.duration, { value: 4_500, samples: 2 });
  assert.equal(samples.speed.value, 40 / 6);
  const context = await details.context(summary, index.parts(summary.key), new Map(refreshed.sources.map((file) => [file.table, file])));
  assert.deepEqual(context.latest, { at: next, tokens: 190, limit: 1_000_000, estimated: true });
  assert.deepEqual(context.composition, { injected: 70, history: 100, tooling: 20 });
  assert.equal(context.compactions, 1);
  assert.deepEqual(context.turns, [
    { number: 1, first: 157, peak: 157, compactions: 1 },
    { number: 2, first: 190, firstEstimated: true, peak: 190, peakEstimated: true, compactions: 0 },
  ]);

  scanner.setExtraRoots({ disabled: [dir] });
  const disabled = await scanner.scan();
  assert.equal(disabled.records.length, 0);
});

test('Antigravity groups by raw ID across shared and changing display names, including pricing and context', { skip: !sqlite }, async (t) => {
  const { id, db, scanner } = await conversation(t);
  const now = new Date(2026, 9, 3, 12);
  const insert = db.prepare('INSERT INTO gen_metadata VALUES (?, ?)');
  const add = (idx, input, raw, display) => insert.run(idx, wire([1, wire(
    [4, wire([2, input], [11, `response-${idx}`])],
    [9, wire([4, wire([1, now.getTime() / 1000])])],
    ...(raw == null ? [] : [[19, raw]]),
    [21, display],
  )]));
  const label = 'Gemini 4 Neon (Medium)';
  add(1, 10, 'gemini-4-neon', label);
  add(2, 20, 'gemini-4-neon', 'Another Label');
  add(3, 40, 'ag/gemini-4-neon', '');
  add(4, 50, null, 'Legacy Model (Low)');
  add(5, 60, 'invalid id', 'Legacy Model (High)');
  add(6, 70, '', '');
  add(7, 80, 'ag/Neon:preview', label);
  add(8, 1_000_000, 'google/gemini-4-neon-es', label);

  const { records, sources } = await scanner.scan();
  const catalog = buildCatalog([], null, { models: {
    'google/gemini-4-neon-es': { input: 2, output: 3, cacheRead: 1, contextWindow: 1_500_000 },
  } });
  const report = buildReport(records, { now, catalog });
  const expected = {
    'gemini-4-neon': 30, 'ag/gemini-4-neon': 40, 'google/gemini-4-neon-es': 1_000_000,
    'legacy-model': 110, antigravity: 70, 'ag/Neon:preview': 80,
  };
  const totals = (rows) => Object.fromEntries(rows.map(({ model, total }) => [model, total]));
  assert.deepEqual(totals(report.byModel), expected);
  assert.deepEqual(totals(report.byDayModel), expected);
  assert.deepEqual(report.models, Object.keys(expected).sort());
  assert.equal(report.totals.costUsd, 2);
  const filtered = buildReport(records, { now, catalog, models: ['gemini-4-neon'] });
  assert.equal(filtered.totals.total, 30);
  assert.equal(filtered.byModel[0].costUsd, null);

  const index = createSessionIndex();
  index.update(sources.map(({ table }) => table));
  const summary = index.summarize(sessionKey('antigravity', 'local', id), catalog);
  assert.deepEqual(totals(summary.byModel), expected);
  const files = new Map(sources.map((source) => [source.table, source]));
  const context = await createSessionDetails().context(summary, index.parts(summary.key), files, catalog);
  assert.equal(context.latest.limit, 1_500_000);
});

function varint(value) {
  let n = value;
  const bytes = [];
  while (n >= 128) {
    bytes.push((n % 128) + 128);
    n = Math.floor(n / 128);
  }
  return Buffer.from([...bytes, n]);
}

function wire(...fields) {
  return Buffer.concat(fields.flatMap(([id, value]) => {
    if (typeof value === 'number') return [varint(id * 8), varint(value)];
    const bytes = Buffer.from(value);
    return [varint(id * 8 + 2), varint(bytes.length), bytes];
  }));
}

test('macOS discovers isolated Orca conversations, deduplicates copies and honors the root toggle',
  { skip: !sqlite }, async (t) => {
    const { home, file, db } = await conversation(t);
    const scanner = createScanner({ home, env: {}, platform: 'darwin', threads: 0 });
    const root = path.posix.join(home, 'Library', 'Application Support', 'orca', 'agy-sessions');
    const dir = path.join(root, 'managed', 'conversations');
    const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response']);
    db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, wire([1, wire([4, usage], [19, 'gemini'])]));
    assert.equal((await scanner.scan({ force: true })).records.length, 1);
    await fs.mkdir(dir, { recursive: true });
    await fs.copyFile(file, path.join(dir, path.basename(file)));
    await fs.copyFile(file, path.join(dir, '00000000-0000-4000-8000-000000000001.db'));
    const result = await scanner.scan({ force: true });
    assert.equal(result.folders.find((f) => f.path === root)?.files, 2);
    assert.equal(result.records.length, 2);
    scanner.setExtraRoots({ disabled: [root] });
    assert.equal((await scanner.scan({ force: true })).records.length, 1);
    scanner.setExtraRoots({ disabled: [] });
    assert.equal((await scanner.scan({ force: true })).records.length, 2);
    await fs.rm(dir, { recursive: true });
    assert.equal((await scanner.scan({ force: true })).records.length, 1);
  });

test('macOS keeps scanning Orca sessions after a permission error', { skip: !sqlite }, async (t) => {
  const { home, file, db } = await conversation(t);
  const root = path.posix.join(home, 'Library', 'Application Support', 'orca', 'agy-sessions');
  const dir = path.posix.join(root, 'valid', 'conversations');
  await fs.mkdir(dir, { recursive: true });
  const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response']);
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, wire([1, wire([4, usage], [19, 'gemini'])]));
  await fs.copyFile(file, path.posix.join(dir, path.basename(file)));

  const sessionFs = {
    ...fs,
    async readdir(folder, options) {
      const entries = await fs.readdir(folder, options);
      if (folder === root) entries.unshift({ name: 'blocked', isDirectory: () => true });
      return entries;
    },
    async lstat(folder) {
      if (folder === path.posix.join(root, 'blocked', 'conversations')) {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      }
      return fs.lstat(folder);
    },
  };
  const scanner = createScanner({ home, env: {}, platform: 'darwin', fs: sessionFs, threads: 0 });
  scanner.setExtraRoots({ disabled: [path.posix.join(home, '.gemini', 'antigravity-cli', 'conversations')] });
  const result = await scanner.scan({ force: true });
  const managed = result.folders.find((f) => f.path === root);
  assert.equal(managed?.state, 'warning');
  assert.equal(managed.records, 1);
  assert.equal(result.records.length, 1);
  assert.match(managed.message, /Cannot inspect some Orca sessions/);
});

test('macOS honors ORCA_USER_DATA_PATH when discovering Orca Antigravity sessions', { skip: !sqlite }, async (t) => {
  const { home, file, db } = await conversation(t);
  const userData = path.posix.join(home, 'custom-orca');
  const root = path.posix.join(userData, 'agy-sessions');
  const dir = path.posix.join(root, 'managed', 'conversations');
  await fs.mkdir(dir, { recursive: true });
  const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response']);
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, wire([1, wire([4, usage], [19, 'gemini'], [9, wire([4, wire([1, 1800000000])])])]));
  await fs.copyFile(file, path.posix.join(dir, path.basename(file)));
  const scanner = createScanner({ home, env: { ORCA_USER_DATA_PATH: userData }, platform: 'darwin', threads: 0 });
  scanner.setExtraRoots({ disabled: [path.posix.join(home, '.gemini', 'antigravity-cli', 'conversations')] });
  const result = await scanner.scan({ force: true });
  const managed = result.folders.find((f) => f.path === root);
  assert.equal(managed?.state, 'ok');
  assert.equal(managed.records, 1);
  assert.equal(result.records.length, 1);
});

test('Windows and Linux discover isolated Orca conversations, deduplicate copies and handle edge errors',
  { skip: !sqlite }, async (t) => {
    const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response']);
    const gen = wire([1, wire([4, usage], [19, 'gemini'], [9, wire([4, wire([1, 1800000000])])])]);
    for (const { platform, envFor, rootFor } of [
      ...(process.platform === 'win32' ? [{
        platform: 'win32',
        envFor: (home) => ({ USERPROFILE: home, APPDATA: path.win32.join(home, 'AppData', 'Roaming') }),
        rootFor: (home) => path.win32.join(home, 'AppData', 'Roaming', 'orca', 'agy-sessions'),
      }] : []),
      {
        platform: 'linux',
        envFor: (home) => ({ HOME: home, XDG_CONFIG_HOME: path.posix.join(home, '.config') }),
        rootFor: (home) => path.posix.join(home, '.config', 'orca', 'agy-sessions'),
      },
    ]) {
      const { home, file, db } = await conversation(t);
      db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, gen);
      const p = platform === 'win32' ? path.win32 : path.posix;
      const root = rootFor(home);
      const dir = p.join(root, 'managed', 'conversations');
      await fs.mkdir(dir, { recursive: true });
      const managedFile = p.join(dir, '00000000-0000-4000-8000-000000000001.db');
      await fs.copyFile(file, p.join(dir, path.basename(file)));
      await fs.copyFile(file, managedFile);
      const child = new sqlite.DatabaseSync(managedFile);
      try {
        const extra = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'orca-only']);
        child.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(2, wire([1, wire([4, extra], [19, 'gemini'], [9, wire([4, wire([1, 1800000001])])])]));
      } finally {
        child.close();
      }
      // Non-directory entry under root and a file named "conversations" must not break scanning.
      await fs.writeFile(p.join(root, 'stray-file'), '');
      await fs.mkdir(p.join(root, 'not-a-dir'), { recursive: true });
      await fs.writeFile(p.join(root, 'not-a-dir', 'conversations'), '');

      const scanner = createScanner({ home, env: envFor(home), platform, threads: 0 });
      const first = await scanner.scan({ force: true });
      const managed = first.folders.find((f) => f.path === root);
      assert.equal(managed?.state, 'ok', `${platform}: unexpected state ${managed?.state} (${managed?.message})`);
      assert.equal(managed.files, 2, platform);
      assert.equal(first.records.length, 2, `${platform}: shared response deduplicates while Orca-only response is counted`);

      scanner.setExtraRoots({ disabled: [root] });
      const off = await scanner.scan({ force: true });
      assert.equal(off.folders.find((f) => f.path === root)?.state, 'off', platform);
      assert.equal(off.records.length, 1, platform);

      // Permission error on one session dir must not drop valid sibling sessions or throw.
      const sessionFs = {
        ...fs,
        async readdir(folder, options) {
          const entries = await fs.readdir(folder, options);
          if (folder === root) entries.unshift({ name: 'blocked', isDirectory: () => true });
          return entries;
        },
        async lstat(folder) {
          if (folder === p.join(root, 'blocked', 'conversations')) {
            throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
          }
          if (folder === p.join(root, 'not-a-dir', 'conversations')) {
            throw Object.assign(new Error('Not a directory'), { code: 'ENOTDIR' });
          }
          return fs.lstat(folder);
        },
      };
      const tolerant = createScanner({ home, env: envFor(home), platform, fs: sessionFs, threads: 0 });
      tolerant.setExtraRoots({ disabled: [p.join(home, '.gemini', 'antigravity-cli', 'conversations')] });
      const partial = await tolerant.scan({ force: true });
      const partialManaged = partial.folders.find((f) => f.path === root);
      assert.equal(partialManaged?.state, 'warning', platform);
      assert.equal(partialManaged.records, 3, platform);
      assert.equal(partial.records.length, 2, platform);
      assert.match(partialManaged.message, /Cannot inspect some Orca sessions/);
    }
  });

test('Orca agy-sessions ignores a missing or non-directory root without warnings', { skip: !sqlite }, async (t) => {
  const { home, db } = await conversation(t);
  const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response']);
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, wire([1, wire([4, usage], [19, 'gemini'], [9, wire([4, wire([1, 1800000000])])])]));
  const userData = path.join(home, 'orca-file-root');
  await fs.mkdir(userData, { recursive: true });
  const root = path.join(userData, 'agy-sessions');
  await fs.writeFile(root, 'not a dir');
  const scanner = createScanner({ home, env: { ORCA_USER_DATA_PATH: userData }, threads: 0 });
  const result = await scanner.scan({ force: true });
  assert.equal(result.folders.find((f) => f.path === root), undefined);
  assert.equal(result.records.length, 1);
});

test('Orca agy-sessions reports a warning when listing the root itself fails', { skip: !sqlite }, async (t) => {
  const { home, db } = await conversation(t);
  const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'response']);
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, wire([1, wire([4, usage], [19, 'gemini'], [9, wire([4, wire([1, 1800000000])])])]));
  const userData = path.join(home, 'orca-unreadable');
  const root = path.join(userData, 'agy-sessions');
  const sessionFs = {
    ...fs,
    async readdir(folder, options) {
      if (folder === root) throw Object.assign(new Error('Access denied'), { code: 'EACCES' });
      return fs.readdir(folder, options);
    },
  };
  const scanner = createScanner({ home, env: { ORCA_USER_DATA_PATH: userData }, fs: sessionFs, threads: 0 });
  const result = await scanner.scan({ force: true });
  const managed = result.folders.find((f) => f.path === root);
  assert.equal(managed?.state, 'warning');
  assert.match(managed.message, /Cannot list Orca sessions/);
  assert.equal(result.records.length, 1);
});

test('Antigravity attributes multi-workspace Orca chat sessions to the project workspace instead of chat-scratch', { skip: !sqlite }, async (t) => {
  const { home, file, db } = await conversation(t);
  const customUserData = path.join(home, 'custom-data');
  const projectDir = path.join(home, 'repo', 'orca-usage-meter');
  const customScratchPath = path.join(customUserData, 'chat-scratch', 'session-2');
  const projectUri = pathToFileURL(projectDir).href;
  const customScratchUri = pathToFileURL(customScratchPath).href;
  const defaultScratchUri = 'file:///C:/Users/me/AppData/Roaming/orca/chat-scratch/session-1';
  const defaultScratchPath = process.platform === 'win32'
    ? 'C:\\Users\\me\\AppData\\Roaming\\orca\\chat-scratch\\session-1'
    : '/home/me/.config/orca/chat-scratch/session-1';
  const defaultScratchCaseUri = process.platform === 'win32'
    ? defaultScratchUri
    : 'file:///home/me/.config/orca/chat-scratch/session-1';
  const usage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, 'r1']);
  const gen = wire([1, wire([4, usage], [19, 'gemini'], [9, wire([4, wire([1, 1800000000])])])]);
  const writeMeta = (targetDb, ...uris) => {
    targetDb.prepare('DELETE FROM trajectory_metadata_blob').run();
    const meta = wire(...uris.map((uri) => [1, wire([1, uri])]), [2, wire([1, 1800000000])]);
    targetDb.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', meta);
  };
  db.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, gen);

  const root = path.join(customUserData, 'agy-sessions');
  const dir = path.join(root, 'chat', 'conversations');
  await fs.mkdir(dir, { recursive: true });
  const cases = [
    ['00000000-0000-4000-8000-000000000011.db', [projectUri, defaultScratchCaseUri], projectDir, 'orca-usage-meter'],
    ['00000000-0000-4000-8000-000000000012.db', [defaultScratchCaseUri, projectUri], projectDir, 'orca-usage-meter'],
    ['00000000-0000-4000-8000-000000000013.db', [customScratchUri, projectUri], projectDir, 'orca-usage-meter'],
    ['00000000-0000-4000-8000-000000000014.db', [defaultScratchCaseUri], defaultScratchPath, 'session-1'],
  ];
  for (const [name, uris] of cases) {
    const dest = path.join(dir, name);
    await fs.copyFile(file, dest);
    const copy = new sqlite.DatabaseSync(dest);
    try {
      copy.prepare('DELETE FROM gen_metadata').run();
      const rowUsage = wire([2, 100], [3, 20], [4, 7], [5, 50], [9, 5], [10, 15], [11, name]);
      copy.prepare('INSERT INTO gen_metadata VALUES (?, ?)').run(1, wire([1, wire([4, rowUsage], [19, 'gemini'], [9, wire([4, wire([1, 1800000000])])])]));
      writeMeta(copy, ...uris);
    } finally {
      copy.close();
    }
  }
  const scanner = createScanner({ home, env: { ORCA_USER_DATA_PATH: customUserData }, threads: 0 });
  scanner.setExtraRoots({ disabled: [path.join(home, '.gemini', 'antigravity-cli', 'conversations')] });
  const result = await scanner.scan({ force: true });
  for (const [name, , expectedCwd, expectedProject] of cases) {
    const sessionId = name.slice(0, -3);
    const row = result.records.toRecords().find((r) => r.sessionId === sessionId);
    assert.ok(row, `missing record for ${sessionId}`);
    assert.equal(row.cwd, expectedCwd, sessionId);
    assert.equal(row.project, expectedProject, sessionId);
  }

  // Also verify pure URI parsing across win32 and linux regardless of host OS.
  for (const [targetPlatform, uris, expectedCwd] of [
    ['win32', ['file:///E:/OpenContributor/orca-usage-meter', defaultScratchUri], 'E:\\OpenContributor\\orca-usage-meter'],
    ['linux', ['file:///home/me/.config/orca/chat-scratch/session-1', 'file:///home/me/app'], '/home/me/app'],
  ]) {
    const metadata = wire(...uris.map((uri) => [1, wire([1, uri])]), [2, wire([1, 1800000000])]);
    const parsed = readConversationBlobs({ metadata, gens: [{ idx: 1, data: gen }] }, {
      names: new NameDict(), platform: targetPlatform, host: 'local', sessionId: 's',
    });
    assert.equal(parsed.table.recordAt(0).cwd, expectedCwd, targetPlatform);
  }
});
