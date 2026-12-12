import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, chmod, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = resolve(import.meta.dirname, '..');
const deploy = join(repo, 'ops/caddy/deploy-caddy.sh');

async function fixture(t, extraEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dc-caddy-route-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'state'));
  await mkdir(join(root, 'routes'));
  await mkdir(join(root, 'bin'));
  for (const file of ['Caddyfile.production', 'docker-compose.caddy.yml', 'verify-production-routes.sh']) {
    await copyFile(join(repo, 'ops/caddy', file), join(root, file));
  }
  for (const file of ['site.caddy', 'guild.caddy']) {
    await copyFile(join(repo, 'ops/caddy/routes', file), join(root, 'routes', file));
  }
  await writeFile(join(root, 'state/site.caddy'), 'reverse_proxy site-v2:4321\n');
  await writeFile(join(root, 'state/guild.caddy'), 'reverse_proxy guild-v2:4321\n');
  const docker = join(root, 'bin/docker');
  await writeFile(docker, `#!/usr/bin/env bash
if [[ "$1" == inspect ]]; then
  case "$*" in
    *State.Running*) echo true;;
    *State.Health.Status*) if [[ -n "\${MOCK_UNHEALTHY_CONTAINER:-}" && "$*" == *"$MOCK_UNHEALTHY_CONTAINER"* ]]; then echo unhealthy; else echo healthy; fi;;
    *) echo running;;
  esac
  exit 0
fi
if [[ "$1" == exec ]]; then
  if [[ "\${MOCK_FAIL_RELOAD:-}" == 1 && "$*" == *" caddy reload "* ]]; then exit 1; fi
  exit 0
fi
if [[ "$1" == compose ]]; then exit 0; fi
exit 0
`);
  await chmod(docker, 0o755);
  return {
    root,
    env: { ...process.env, ...extraEnv, PATH: `${join(root, 'bin')}:${process.env.PATH}`, ADMIN_API_CADDY_RUNTIME_DIR: root },
    run: (...args) => spawnSync('bash', [deploy, ...args], { env: { ...process.env, ...extraEnv, PATH: `${join(root, 'bin')}:${process.env.PATH}`, ADMIN_API_CADDY_RUNTIME_DIR: root }, encoding: 'utf8' }),
  };
}

test('Site/Guild promotion targets the same app slot, then rollback restores distinct old runtimes', async t => {
  const f = await fixture(t);
  let result = f.run('--switch-site-guild', 'blue');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(f.root, 'state/site.caddy'), 'utf8'), 'reverse_proxy site-v2-blue:4321\n');
  assert.equal(await readFile(join(f.root, 'state/guild.caddy'), 'utf8'), 'reverse_proxy site-v2-blue:4321\n');

  result = f.run('--switch-routes', 'legacy', 'legacy');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(f.root, 'state/site.caddy'), 'utf8'), 'reverse_proxy site-v2:4321\n');
  assert.equal(await readFile(join(f.root, 'state/guild.caddy'), 'utf8'), 'reverse_proxy guild-v2:4321\n');
});

test('unhealthy rollback target is rejected before either route changes', async t => {
  const f = await fixture(t, { MOCK_UNHEALTHY_CONTAINER: 'dragaocareca-guild-v2-1' });
  const result = f.run('--switch-routes', 'legacy', 'legacy');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /is not healthy/);
  assert.equal(await readFile(join(f.root, 'state/site.caddy'), 'utf8'), 'reverse_proxy site-v2:4321\n');
  assert.equal(await readFile(join(f.root, 'state/guild.caddy'), 'utf8'), 'reverse_proxy guild-v2:4321\n');
});

test('Caddy reload failure restores both previous upstream files', async t => {
  const f = await fixture(t, { MOCK_FAIL_RELOAD: '1' });
  const result = f.run('--switch-site-guild', 'green');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /previous Site and Guild upstreams restored/);
  assert.equal(await readFile(join(f.root, 'state/site.caddy'), 'utf8'), 'reverse_proxy site-v2:4321\n');
  assert.equal(await readFile(join(f.root, 'state/guild.caddy'), 'utf8'), 'reverse_proxy guild-v2:4321\n');
});
