/* The pre-push hook, proved against a throwaway repository.

   The hook is all that stands between a local push and the guards CI runs, and
   it used to exit 0 with a notice when node was off PATH: the pushed commits
   then went out with nothing checked at all. A shell script cannot be asserted
   on by reading it, so the fixture runs the real `.githooks/pre-push` with stub
   guards and stub node binaries that record which script each was asked to run.
   That is what the tests read: which node answered, whether every guard ran,
   and whether a push that could not be checked was refused. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../.githooks/pre-push', import.meta.url));

// The hook's last fallback is the system packages list, which it probes by
// absolute path. A fixture cannot remove /usr/bin/node from the machine it runs
// on, so that one line is pointed at an empty fixture directory before the copy
// runs: the "no node anywhere" case is then identical on every machine. The
// exact committed line is asserted before it is swapped, so a changed fallback
// fails here instead of leaving a test that quietly covers something else.
const SYSTEM_FALLBACK = 'for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do';

// `sh` is named by absolute path because the hook runs with a PATH the fixture
// owns; the hook's own sort, tail and cat calls go through wrappers that forward
// to the real programs. Every executable the hook can reach is then something
// this fixture put there — including node, which is absent on purpose.
const SH = '/bin/sh';

function realCommand(name) {
  for (const dir of String(process.env.PATH || '').split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function commandWrapper(name) {
  const real = realCommand(name);
  if (!real) throw new Error(`the fixture needs a system ${name} to forward to`);
  return ['#!/bin/sh', `exec '${real}' "$@"`, ''].join('\n');
}

// The six scripts the hook runs, in the order it runs them, with the arguments
// each one gets. A change here is a change to what a push is checked against,
// so the fixture has to be told about it deliberately.
const GUARDS = [
  'scripts/check-i18n.mjs',
  'scripts/check-webview-floor.mjs',
  'scripts/check-css-inset.mjs',
  'scripts/asset-manifest.mjs --check',
  'scripts/check-shell-pins.mjs',
  'scripts/check-native-pins.mjs'
];

// A node stand-in: it appends the label and its arguments to the call log, and
// fails like a red guard when the fixture names the guard it should refuse.
const stubNode = (label) =>
  [
    '#!/bin/sh',
    `printf '%s %s\\n' '${label}' "$*" >> "$HOOK_LOG"`,
    'if [ -n "${FAIL_SCRIPT:-}" ] && [ "$1" = "$FAIL_SCRIPT" ]; then',
    "  echo 'the stub guard is red' >&2",
    '  exit 1',
    'fi',
    'exit 0',
    ''
  ].join('\n');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'sixfold-pre-push-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '.githooks'));
  mkdirSync(join(dir, 'scripts'));
  mkdirSync(join(dir, 'home'));
  // The committed hook, run against stub guards: the copy under test is the
  // file a push actually executes, so drift between the two cannot hide. Its
  // system-install fallback is the one probe a fixture cannot control, so that
  // line alone is redirected, and the redirect is asserted to have matched.
  const hook = readFileSync(HOOK, 'utf8');
  assert.equal(hook.split(SYSTEM_FALLBACK).length, 2, 'the hook has exactly one system fallback list');
  const noSystemNode = join(dir, 'no-system-install');
  mkdirSync(noSystemNode);
  writeFileSync(
    join(dir, '.githooks/pre-push'),
    hook.replace(SYSTEM_FALLBACK, `for candidate in ${noSystemNode}/node; do`)
  );
  for (const guard of GUARDS) {
    writeFileSync(join(dir, guard.split(' ')[0]), '// a stub guard; a stub node never runs it\n');
  }

  const log = join(dir, 'calls.log');
  const node = (path, label) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, stubNode(label));
    chmodSync(path, 0o755);
    return path;
  };
  const bin = join(dir, 'bin');
  const home = join(dir, 'home');
  const tools = join(dir, 'tools');
  mkdirSync(tools);
  for (const name of ['sort', 'tail', 'cat']) {
    const path = join(tools, name);
    writeFileSync(path, commandWrapper(name));
    chmodSync(path, 0o755);
  }

  // PATH holds only the fixture's tools, and HOME is the fixture's, so every
  // executable the hook can find is one this test put there.
  const run = (extra = {}) => {
    const result = spawnSync(SH, ['.githooks/pre-push'], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: tools, HOME: home, HOOK_LOG: log, ...extra }
    });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return { ...result, calls };
  };

  return { bin, dir, home, node, run, onPath: () => `${bin}:${tools}` };
}

const callsFrom = (label) => GUARDS.map((guard) => `${label} ${guard}`);

test('a push with node on PATH runs every guard', (t) => {
  const { bin, node, run, onPath } = fixture(t);
  node(join(bin, 'node'), 'node-on-path');

  const result = run({ PATH: onPath() });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.calls, callsFrom('node-on-path'));
});

test('a red guard stops the push before the guards after it', (t) => {
  const { bin, node, run, onPath } = fixture(t);
  node(join(bin, 'node'), 'node-on-path');

  const failing = 'scripts/check-shell-pins.mjs';
  const result = run({ PATH: onPath(), FAIL_SCRIPT: failing });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  // Everything up to and including the red guard ran; nothing after it did.
  const stoppedAt = GUARDS.findIndex((guard) => guard.startsWith(failing));
  assert.deepEqual(result.calls, callsFrom('node-on-path').slice(0, stoppedAt + 1));
  assert.match(result.stderr, /the stub guard is red/);
});

test('node off PATH is named for one push with SIXFOLD_NODE', (t) => {
  const { dir, node, run } = fixture(t);
  const named = node(join(dir, 'toolchain/node'), 'node-named');

  const result = run({ SIXFOLD_NODE: named });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.calls, callsFrom('node-named'));
});

test('a SIXFOLD_NODE that is not a program refuses the push', (t) => {
  const { dir, run } = fixture(t);

  const result = run({ SIXFOLD_NODE: join(dir, 'missing/node') });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /SIXFOLD_NODE=.* is not an executable file/);
  assert.deepEqual(result.calls, []);
});

test("a shell without node on PATH uses the version manager's newest node", (t) => {
  const { home, node, run } = fixture(t);
  node(join(home, '.nvm/versions/node/v18.19.0/bin/node'), 'node-18');
  node(join(home, '.nvm/versions/node/v22.14.0/bin/node'), 'node-22');

  const result = run();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.calls, callsFrom('node-22'));
});

test('a push the hook cannot check is refused, never passed unchecked', (t) => {
  const { run } = fixture(t);

  const result = run();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /no Node found, so the preflight cannot run and this push is refused/);
  assert.deepEqual(result.calls, []);
});
