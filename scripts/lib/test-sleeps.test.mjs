import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const checker = path.join(root, 'scripts/check-test-sleeps.mjs');

function run(files, baseline) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixfold-sleeps-'));
  try {
    const tests = path.join(dir, 'tests');
    fs.mkdirSync(tests);
    for (const [name, source] of Object.entries(files)) {
      fs.writeFileSync(path.join(tests, name), source);
    }
    const baselinePath = path.join(dir, 'baseline.json');
    fs.writeFileSync(baselinePath, JSON.stringify({ files: baseline }, null, 2) + '\n');
    const result = spawnSync(process.execPath, [checker, 'tests', baselinePath], {
      cwd: dir,
      encoding: 'utf8'
    });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a new sleep fails the guard and names its line', () => {
  const result = run(
    { 'stretch.spec.js': 'await page.waitForTimeout(50);\nawait page.waitForTimeout(60);\n' },
    { 'tests/stretch.spec.js': 1 }
  );
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /file=tests\/stretch\.spec\.js,line=2/);
  assert.match(result.stderr, /2 waitForTimeout call\(s\) but the baseline allows 1/);
  assert.match(result.stderr, /record it where it is created/);
});

test('a sleep in a file the baseline does not list fails', () => {
  const result = run({ 'new.spec.js': 'await page.waitForTimeout(10);\n' }, {});
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /but the baseline allows 0/);
});

test('the recorded sleeps pass', () => {
  const result = run(
    { 'stretch.spec.js': 'act();\nawait page.waitForTimeout(10);\n' },
    { 'tests/stretch.spec.js': 1 }
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /1 known sleep\(s\) across 1 file\(s\)/);
});

test('removing a sleep asks for the baseline to be lowered', () => {
  const result = run({ 'stretch.spec.js': 'act();\n' }, { 'tests/stretch.spec.js': 2 });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Lower the entry/);
});

test('a sleep named in a comment is documentation, not a call', () => {
  const result = run(
    { 'stretch.spec.js': '// await page.waitForTimeout(10) used to be here.\nawait page.waitForTimeout(10);\n' },
    { 'tests/stretch.spec.js': 1 }
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('a baseline entry whose file is gone fails', () => {
  const result = run({ 'kept.spec.js': 'act();\n' }, { 'tests/gone.spec.js': 3 });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /the file is gone/);
});
