/* The three places a push's guards are named are kept honest against each
   other.

   They used to be three lists: the pre-push hook wrote its own, `npm run
   preflight` wrote another, and .github/workflows/test.yml wrote a third. That
   is how markup-i18n, the unload bridge and then the cache budgets each went
   missing from a push while CI still caught them — the same guard was added to
   one list and forgotten in the others, and nothing failed until a full matrix
   run. The hook now reads `scripts.preflight` instead of copying it, and CI now
   runs that same list once in its own `guards` job instead of repeating each
   guard in all five Playwright shards, so hook, preflight and CI are one list;
   these tests cover what the hook cannot prove on its own:

   - a guard preflight runs that CI does not is only checked on a workstation,
     so its first red run is a person's push instead of a job;
   - a guard CI runs that preflight does not is only checked after the push,
     which is the failure this whole arrangement exists to prevent.

   A guard that genuinely cannot run in preflight needs a line in CI_ONLY with
   the reason, so adding one is a decision someone writes down rather than an
   omission. The comment on each entry is the reason. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(join(ROOT, file), 'utf8');

const pkg = JSON.parse(read('package.json'));
const HOOK = read('.githooks/pre-push');
const WORKFLOW = read('.github/workflows/test.yml');

// The guards that must stay out of a push because they need something a push
// does not have. Each reason is checked for being a reason, not a placeholder.
const CI_ONLY = new Map([
  [
    'scripts/check-cache-footprint-drift.mjs',
    "it compares this run's Cache Storage footprint with the previous run's artifact"
  ]
]);

const PREFLIGHT = pkg.scripts.preflight
  .split('&&')
  .map((step) => step.trim())
  .filter(Boolean);

function nodeScriptOf(command) {
  const match = /^node\s+(\S+\.mjs)\b/.exec(command);
  return match ? match[1] : null;
}

// An npm script's own steps, so `npm run native:check` counts as the guard it
// resolves to rather than as an opaque CI step.
function npmSteps(name) {
  const script = pkg.scripts[name];
  assert.ok(script, `CI runs "npm run ${name}", which package.json does not define`);
  return script
    .split('&&')
    .map((step) => step.trim())
    .filter(Boolean);
}

// One job of the workflow, from its `  name:` line to the next job. A test
// asks what a job runs without reading the whole file.
function jobBlock(name) {
  const header = new RegExp(`^  ${name}:\\n`, 'm').exec(WORKFLOW);
  assert.ok(header, `the workflow has no ${name} job`);
  const rest = WORKFLOW.slice(header.index + header[0].length);
  const nextJob = /^  [a-z][\w-]*:\n/m.exec(rest);
  return nextJob ? rest.slice(0, nextJob.index) : rest;
}

const GUARDS_JOB = jobBlock('guards');

// `npm run preflight` is the guards job's one guard step, so it covers the whole
// list — but only while that job actually runs it and the check gate waits on
// that job, which the test below asserts.
const GUARDS_RUN_PREFLIGHT = /^\s+run: npm run preflight$/m.test(GUARDS_JOB);

// Every guard script this workflow can run: named by a step, by the script a
// step resolves to, or by a spec the matrix runs.
function ciScripts() {
  const scripts = new Set();

  for (const [, name] of WORKFLOW.matchAll(/npm run ([a-z0-9:_.-]+)/g)) {
    if (name === 'preflight') {
      // The guards job's step is the list itself, so its guards count as run.
      // Expanded for every occurrence on purpose: the workflow names preflight
      // once, in that job.
      if (GUARDS_RUN_PREFLIGHT) for (const script of PREFLIGHT.map(nodeScriptOf)) scripts.add(script);
      continue;
    }
    for (const step of npmSteps(name)) {
      const script = nodeScriptOf(step);
      if (script) scripts.add(script);
    }
  }

  for (const [, script] of WORKFLOW.matchAll(/node (scripts\/[\w./-]+\.mjs)/g)) {
    scripts.add(script);
  }

  // A spec the matrix runs is a CI step too: the asset budgets fail from
  // tests/cache-budget.spec.js, which is the row the stylesheet overrun
  // surfaced in.
  const specs = readdirSync(join(ROOT, 'tests')).filter((name) => name.endsWith('.spec.js'));
  for (const spec of specs) {
    for (const [script] of read(join('tests', spec)).matchAll(/scripts\/[\w./-]+\.mjs/g)) {
      scripts.add(script);
    }
  }

  return scripts;
}

test('the hook derives its guards from preflight instead of copying them', () => {
  assert.match(HOOK, /scripts\.preflight/, 'the hook no longer reads scripts.preflight');
  assert.doesNotMatch(
    HOOK,
    /scripts\/check-[\w-]+\.mjs/,
    'the hook still names a guard of its own; read scripts.preflight instead'
  );
});

test('every preflight step is a plain node command the hook can run', () => {
  for (const command of PREFLIGHT) {
    assert.match(
      command,
      /^node \S+\.mjs(?:\s+--\S+)*$/,
      `${command} is not a node command; the hook refuses a push it cannot run`
    );
  }
});

test('one guards job runs preflight once and the check gate waits on it', () => {
  assert.ok(
    GUARDS_RUN_PREFLIGHT,
    'the guards job does not run `npm run preflight`, so a guard added to preflight is only checked on a workstation'
  );
  assert.match(
    jobBlock('check'),
    /^\s+needs: \[[^\]]*\bguards\b/m,
    'the check gate does not wait on the guards job, so a red guard would not fail the run'
  );
});

test('the Playwright shards do not repeat a guard the guards job already runs', () => {
  const shards = jobBlock('test');
  const guards = new Set(PREFLIGHT.map(nodeScriptOf));

  for (const [, name] of shards.matchAll(/npm run ([a-z0-9:_.-]+)/g)) {
    for (const step of npmSteps(name)) {
      const script = nodeScriptOf(step);
      assert.ok(
        !guards.has(script),
        `the shards run \"npm run ${name}\" (${script}); the guards job runs it once for the whole run`
      );
    }
  }
});

test('every guard preflight runs is repeated in CI', () => {
  const ci = ciScripts();
  const preflight = new Set(PREFLIGHT.map(nodeScriptOf));
  const localOnly = [...preflight].filter((script) => !ci.has(script));

  assert.deepEqual(localOnly, [], 'these guards run in preflight but no CI step or spec runs them: ' + localOnly.join(', '));
});

test('every source guard CI runs is also checked before a push', () => {
  const family = /^scripts\/check-[\w-]+\.mjs$/;
  const covered = new Set([...PREFLIGHT.map(nodeScriptOf), ...CI_ONLY.keys()]);
  const pushBlind = [...ciScripts()].filter((script) => family.test(script) && !covered.has(script));

  assert.deepEqual(pushBlind, [], 'CI runs these guards but a push does not: ' + pushBlind.join(', '));
});

test('a CI-only guard is named with a reason and is still run by CI', () => {
  const ci = ciScripts();
  for (const [script, reason] of CI_ONLY) {
    assert.ok(ci.has(script), `${script} is listed as CI-only but CI no longer runs it`);
    assert.ok(reason.length > 20, `${script} needs a real reason, not "${reason}"`);
    assert.ok(!PREFLIGHT.map(nodeScriptOf).includes(script), `${script} is in preflight; drop its CI_ONLY entry`);
  }
});
