import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const repo = resolve(import.meta.dirname, '..');
const script = join(repo, 'ops/ensure-private-network.sh');

async function fixture(t, initialState = 'absent', extraEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dc-private-network-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  await mkdir(bin);
  const state = join(root, 'state');
  const calls = join(root, 'calls');
  const docker = join(bin, 'docker');
  await writeFile(state, `${initialState}\n`);
  await writeFile(calls, '');
  await writeFile(docker, `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$MOCK_DOCKER_CALLS"
case "$1" in
  info) [[ "\${MOCK_DOCKER_DOWN:-0}" != 1 ]] ;;
  network)
    case "$2" in
      inspect)
        current=$(cat "$MOCK_NETWORK_STATE")
        [[ "$current" == bridge || "$current" == overlay ]] || exit 1
        if [[ "\${3:-}" == --format ]]; then
          [[ "$current" == bridge ]] && printf 'bridge\\n' || printf 'overlay\\n'
        fi
        ;;
      ls)
        current=$(cat "$MOCK_NETWORK_STATE")
        [[ "$current" == uninspectable ]] && printf 'dragaocareca_private\\n'
        exit 0
        ;;
      create)
        [[ "$3" == --driver && "$4" == bridge && "$5" == dragaocareca_private ]] || exit 64
        printf 'bridge\\n' > "$MOCK_NETWORK_STATE"
        printf 'network-id\\n'
        ;;
      *) exit 64 ;;
    esac
    ;;
  *) exit 64 ;;
esac
`);
  await chmod(docker, 0o755);
  return {
    root,
    run: () => spawnSync('bash', [script], {
      env: {
        ...process.env,
        ...extraEnv,
        PATH: `${bin}:${process.env.PATH}`,
        DOCKER_BIN: docker,
        MOCK_NETWORK_STATE: state,
        MOCK_DOCKER_CALLS: calls,
      },
      encoding: 'utf8',
    }),
    state: () => readFile(state, 'utf8'),
    calls: () => readFile(calls, 'utf8'),
  };
}

test('keeps an existing bridge network and does not recreate it', async t => {
  const f = await fixture(t, 'bridge');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(await f.calls(), /network inspect dragaocareca_private/);
  assert.doesNotMatch(await f.calls(), /network create/);
});

test('creates the named bridge only when it is absent', async t => {
  const f = await fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal((await f.state()).trim(), 'bridge');
  assert.match(await f.calls(), /network create --driver bridge dragaocareca_private/);
});

test('refuses an unexpected driver without changing the network', async t => {
  const f = await fixture(t, 'overlay');
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /unexpected driver 'overlay'/);
  assert.equal((await f.state()).trim(), 'overlay');
  assert.doesNotMatch(await f.calls(), /network create/);
});

test('fails closed when the daemon is unavailable or the existing network cannot be inspected', async t => {
  const down = await fixture(t, 'absent', { MOCK_DOCKER_DOWN: '1' });
  assert.notEqual(down.run().status, 0);
  assert.match(await down.calls(), /^info\n$/);

  const ambiguous = await fixture(t, 'uninspectable');
  const result = ambiguous.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /exists but cannot be inspected/);
  assert.doesNotMatch(await ambiguous.calls(), /network create/);
});
