import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { discoverOrcaHosts, orcaUserDataDir } from '../src/node/orca-targets.mjs';

async function fixture(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'orca-targets-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeProfileDb(dataDir, profile, sshTargets) {
  const profileDir = path.join(dataDir, 'profiles', profile);
  await fsp.mkdir(profileDir, { recursive: true });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(profileDir, 'profile-state.db'));
  try {
    db.exec('CREATE TABLE profile_state_documents (domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)');
    db.prepare('INSERT INTO profile_state_documents (domain, payload) VALUES (?, ?)').run('sshTargets', JSON.stringify(sshTargets));
  } finally {
    db.close();
  }
  return profileDir;
}

test('orcaUserDataDir uses the platform config folder and ORCA_USER_DATA_PATH override', () => {
  assert.equal(orcaUserDataDir({ platform: 'win32', env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, home: 'C:\\Users\\me' }), path.win32.join('C:\\Users\\me\\AppData\\Roaming', 'orca'));
  assert.equal(orcaUserDataDir({ platform: 'darwin', env: {}, home: '/Users/me' }), path.posix.join('/Users/me', 'Library', 'Application Support', 'orca'));
  assert.equal(orcaUserDataDir({ platform: 'linux', env: { XDG_CONFIG_HOME: '/cfg' }, home: '/home/me' }), path.posix.join('/cfg', 'orca'));
  assert.equal(orcaUserDataDir({ platform: 'linux', env: {}, home: '/home/me' }), path.posix.join('/home/me', '.config', 'orca'));
  assert.equal(orcaUserDataDir({ platform: 'linux', env: { ORCA_USER_DATA_PATH: '/custom/orca' }, home: '/home/me' }), '/custom/orca');
});

test('Orca SSH targets are discovered from remote workspaces and SSH-tunneled environments', async (t) => {
  const dataDir = await fixture(t);
  await fsp.writeFile(path.join(dataDir, 'orca-profile-index.json'), JSON.stringify({ activeProfileId: 'work' }));
  await writeProfileDb(dataDir, 'work', [
    { id: 'ssh-h20', label: 'H20', configHost: 'H20', host: '172.18.20.44', port: 30056, username: 'lusong', orcadFence: { environmentId: 'env-1' } },
    { id: 'ssh-manual', label: 'GPU box', host: '10.0.0.5', port: 2222, username: 'root' },
    { id: 'ssh-unused', label: 'unused', configHost: 'unused', host: '10.0.0.9', port: 22 },
  ]);
  await fsp.writeFile(path.join(dataDir, 'orca-environments.json'), JSON.stringify({ version: 1, environments: [{ id: 'env-1', name: 'H20 server' }] }));
  await fsp.writeFile(path.join(dataDir, 'orca-environment-sidecar.json'), JSON.stringify({
    version: 1,
    entries: { 'env-1': { orcadDeployment: { sshTargetId: 'ssh-h20', localPort: 7661 } } },
  }));

  const hosts = await discoverOrcaHosts({
    dataDir,
    workspaceRows: [{ hostId: 'ssh:ssh-manual', path: '/srv/app' }, { hostId: 'local', path: 'E:/app' }],
  });
  assert.deepEqual(hosts.map(({ key, name, host, port }) => ({ key, name, host, port })), [
    { key: 'auto:ssh-manual', name: 'GPU box', host: 'root@10.0.0.5', port: 2222 },
    { key: 'auto:ssh-h20', name: 'H20 server', host: 'H20', port: undefined },
  ]);
});

test('runtime host ids resolve to the SSH target behind a paired Orca server', async (t) => {
  const dataDir = await fixture(t);
  await writeProfileDb(dataDir, 'local-default', [
    { id: 'ssh-h20', label: 'H20', configHost: 'H20', host: '172.18.20.44', port: 30056, username: 'lusong' },
  ]);
  await fsp.writeFile(path.join(dataDir, 'orca-environment-sidecar.json'), JSON.stringify({
    version: 1,
    entries: { 'env id': { orcadDeployment: { sshTargetId: 'ssh-h20' } } },
  }));
  const hosts = await discoverOrcaHosts({
    dataDir,
    workspaceRows: [{ hostId: 'runtime:env%20id', path: '/home/lusong/app' }],
  });
  assert.deepEqual(hosts.map(({ name, host, port }) => ({ name, host, port })), [{ name: 'H20', host: 'H20', port: undefined }]);
});

test('older orca-data.json profiles are read when there is no profile-state database', async (t) => {
  const dataDir = await fixture(t);
  await fsp.mkdir(path.join(dataDir, 'profiles', 'local-default'), { recursive: true });
  await fsp.writeFile(path.join(dataDir, 'profiles', 'local-default', 'orca-data.json'), JSON.stringify({
    sshTargets: [{ id: 'ssh-box', label: 'box', host: 'box.example.com', port: 22, username: 'me' }],
  }));
  const hosts = await discoverOrcaHosts({ dataDir, workspaceRows: [{ hostId: 'ssh:ssh-box' }] });
  assert.deepEqual(hosts.map(({ name, host, port }) => ({ name, host, port })), [{ name: 'box', host: 'me@box.example.com', port: undefined }]);
});

test('missing Orca files and invalid targets are ignored', async (t) => {
  const dataDir = await fixture(t);
  assert.deepEqual(await discoverOrcaHosts({ dataDir }), []);
  await writeProfileDb(dataDir, 'local-default', [{ id: 'bad' }, { label: 'no id', host: 'x' }]);
  assert.deepEqual(await discoverOrcaHosts({ dataDir, workspaceRows: [{ hostId: 'ssh:missing' }] }), []);
});
