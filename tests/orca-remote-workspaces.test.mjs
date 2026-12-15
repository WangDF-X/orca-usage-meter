import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRemoteWorkspaceDiscovery } from '../src/node/orca-remote-workspaces.mjs';

async function fixture(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'orca-remote-ws-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeEnvironment(dataDir) {
  await fsp.writeFile(path.join(dataDir, 'orca-environments.json'), JSON.stringify({
    version: 1,
    environments: [
      { id: 'env-h20', name: 'H20', connectionDependency: 'ssh-tunnel' },
      { id: 'env-unused', name: 'Unused', connectionDependency: 'ssh-tunnel' },
    ],
  }));
  await fsp.writeFile(path.join(dataDir, 'orca-environment-sidecar.json'), JSON.stringify({
    version: 1,
    entries: { 'env-h20': { orcadDeployment: { sshTargetId: 'ssh-h20' } } },
  }));
}

test('paired Orca server workspaces are turned into runtime rows and cached', async (t) => {
  const dataDir = await fixture(t);
  await writeEnvironment(dataDir);
  const calls = [];
  let clock = 1000;
  const runCli = async (_command, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'worktree') {
      return {
        worktrees: [
          {
            id: 'repo-1::/home/lusong/program/PddAvatar/webavatar',
            repoId: 'repo-1',
            path: '/home/lusong/program/PddAvatar/webavatar',
            displayName: 'main',
            branch: 'refs/heads/main',
            identity: { key: 'wt2:local:ff01ba67-1ede-4412-8863-7521e84f9c0f', instanceId: 'ff01ba67-1ede-4412-8863-7521e84f9c0f' },
            isArchived: false,
          },
          { id: 'repo-1::/old', repoId: 'repo-1', path: '/old', displayName: 'old', branch: 'refs/heads/old', isArchived: true },
        ],
      };
    }
    return {
      setups: [
        { id: 'repo-1', projectId: 'github:1231234zhan/webavatar', repoId: 'repo-1', path: '/home/lusong/program/PddAvatar/webavatar', displayName: 'webavatar', kind: 'git' },
        { id: 'folder-1', projectId: 'folder:notes', path: '/home/lusong/notes', displayName: 'Notes', kind: 'folder' },
      ],
    };
  };
  const discover = createRemoteWorkspaceDiscovery({ dataDir, runCli, ttlMs: 10_000, now: () => clock });
  const rows = await discover();
  assert.deepEqual(rows, [
    {
      id: 'runtime:env-h20|repo-1::/home/lusong/program/PddAvatar/webavatar',
      remoteId: 'repo-1::/home/lusong/program/PddAvatar/webavatar',
      identityId: 'identity:wt2:local:ff01ba67-1ede-4412-8863-7521e84f9c0f',
      instanceId: 'ff01ba67-1ede-4412-8863-7521e84f9c0f',
      path: '/home/lusong/program/PddAvatar/webavatar',
      kind: 'worktree',
      name: 'main',
      project: 'webavatar',
      projectId: 'github:1231234zhan/webavatar',
      branch: 'main',
      hostId: 'runtime:env-h20',
      hostLabel: 'H20',
    },
    {
      id: 'runtime:env-h20|folder:folder-1',
      remoteId: 'folder:folder-1',
      identityId: null,
      instanceId: null,
      path: '/home/lusong/notes',
      kind: 'folder',
      name: 'Notes',
      project: 'Notes',
      projectId: 'folder:notes',
      branch: null,
      hostId: 'runtime:env-h20',
      hostLabel: 'H20',
    },
  ]);
  assert.deepEqual(calls.sort(), [
    'project setups --environment env-h20 --json',
    'worktree list --environment env-h20 --json',
  ]);
  clock += 5_000;
  await discover();
  assert.equal(calls.length, 2, 'cached discovery does not spawn the CLI again');
  clock += 10_000;
  await discover();
  assert.equal(calls.length, 4, 'cache expires after the TTL');
  await discover({ force: true });
  assert.equal(calls.length, 6, 'force refreshes immediately');
});

test('environments without a used session or deployment are not queried', async (t) => {
  const dataDir = await fixture(t);
  await writeEnvironment(dataDir);
  await fsp.writeFile(path.join(dataDir, 'orca-environment-sidecar.json'), JSON.stringify({ version: 1, entries: {} }));
  let called = 0;
  const discover = createRemoteWorkspaceDiscovery({ dataDir, runCli: async () => { called++; return {}; } });
  assert.deepEqual(await discover(), []);
  assert.equal(called, 0);
});

test('a failed CLI call leaves local usage alone and returns no remote rows', async (t) => {
  const dataDir = await fixture(t);
  await writeEnvironment(dataDir);
  const discover = createRemoteWorkspaceDiscovery({
    dataDir,
    runCli: async () => { throw new Error('orca CLI unavailable'); },
  });
  assert.deepEqual(await discover(), []);
});
