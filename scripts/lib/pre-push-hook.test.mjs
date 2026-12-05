/* The pre-push hook, proved against a throwaway repository.

   The hook is all that stands between a local push and the guards CI runs, and
   it used to exit 0 with a notice when node was off PATH: the pushed commits
   then went out with nothing checked at all. A shell script cannot be asserted
   on by reading it, so the fixture runs the real `.githooks/pre-push` with stub
   guards and stub node binaries that record which script each was asked to run.
   That is what the tests read: which node answered, whether every guard ran,
   and whether a push that could not be checked was refused.

   The guard list is no longer written in the hook: it is read out of
   `scripts.preflight`. The fixture therefore writes its own package.json, and
   the stub node hands `-e` to the real node so the reading is the code under
   test — a guard the fixture adds to preflight reaches the hook without an
   edit here, which is the property the tests are about. */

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
const PACKAGE = fileURLToPath(new URL('../../package.json', import.meta.url));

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

// The project's own guard list, which the default fixture hands the hook. A
// changed preflight therefore changes what these tests expect, on purpose.
const GUARDS = JSON.parse(readFileSync(PACKAGE, 'utf8'))
  .scripts.preflight.split('&&')
  .map((step) => step.trim())
  .filter(Boolean)
  .map((step) => step.replace(/^node\s+/, ''));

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

// A node stand-in: `-e` is the hook reading package.json, which is handed to the
// real node so the reading itself is exercised; a guard run is only logged, and
// fails like a red guard when the fixture names the guard it should refuse.
const stubNode = (label) =>
  [
    '#!/bin/sh',
    `if [ "$1" = "-e" ]; then exec '${process.execPath}' "$@"; fi`,
    `printf '%s %s\\n' '${label}' "$*" >> "$HOOK_LOG"`,
    'if [ -n "${FAIL_SCRIPT:-}" ] && [ "$1" = "$FAIL_SCRIPT" ]; then',
    "  echo 'the stub guard is red' >&2",
    '  exit 1',
    'fi',
    'exit 0',
    ''
  ].join('\n');

function fixture(t, { preflight = GUARDS.map((guard) => `node ${guard}`) } = {}) {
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
  // The hook reads its guards from here, so the fixture owns the list a push is
  // checked against.
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'sixfold-fixture', scripts: { preflight: preflight.join(' && ') } }, null, 2) + '\n'
  );
  for (const command of preflight) {
    const script = /^node\s+(\S+)/.exec(command);
    if (script) writeFileSync(join(dir, script[1]), '// a stub guard; a stub node never runs it\n');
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

const callsFrom = (label, guards = GUARDS) => guards.map((guard) => `${label} ${guard}`);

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

  const failing = GUARDS[4];
  const result = run({ PATH: onPath(), FAIL_SCRIPT: failing.split(' ')[0] });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  // Everything up to and including the red guard ran; nothing after it did.
  const stoppedAt = GUARDS.findIndex((guard) => guard === failing);
  assert.deepEqual(result.calls, callsFrom('node-on-path').slice(0, stoppedAt + 1));
  assert.match(result.stderr, /the stub guard is red/);
});

test('a guard added to preflight is checked by the hook without editing it', (t) => {
  const guards = [...GUARDS, 'scripts/check-new-guard.mjs'];
  const { bin, node, run, onPath } = fixture(t, { preflight: guards.map((guard) => `node ${guard}`) });
  node(join(bin, 'node'), 'node-on-path');

  const result = run({ PATH: onPath() });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.calls, callsFrom('node-on-path', guards));
});

test('a preflight step that is not a node command refuses the push', (t) => {
  const { bin, node, run, onPath } = fixture(t, { preflight: ['npm run test:i18n'] });
  node(join(bin, 'node'), 'node-on-path');

  const result = run({ PATH: onPath() });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /this preflight step is not a node command: npm run test:i18n/);
  assert.deepEqual(result.calls, []);
});

test('a preflight that names no guards refuses the push', (t) => {
  const { bin, node, run, onPath } = fixture(t, { preflight: [' '] });
  node(join(bin, 'node'), 'node-on-path');

  const result = run({ PATH: onPath() });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /scripts.preflight names no guards, so this push is refused/);
  assert.deepEqual(result.calls, []);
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
