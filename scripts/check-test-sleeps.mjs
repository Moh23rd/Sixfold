#!/usr/bin/env node
/* Fails when a spec starts to sleep for time instead of waiting for a state.

   A fixed sleep is a race written down as a number. The state it sleeps
   through can be over before the sleep ends (a 160 ms press, a 240 ms stagger,
   a 320 ms leave), and a loaded CI runner can be slower than the number
   believes (a boot, a decode, a font swap). Both directions have produced real
   failures here: a poll that started after the press ended, and a press that
   landed on a cover still tilting.

   So the sleeps that remain are a known list, counted per file in
   scripts/test-sleeps-baseline.json. The guard fails on a new one, and on a
   count that no longer matches, so the baseline cannot keep room for a sleep
   somebody removed. Waiting for the state instead means recording it where it
   is created (recordTransient in tests/helpers.js) or asserting it with
   expect/expect.poll — the same fixes the race audit landed.

     node scripts/check-test-sleeps.mjs                            # tests/
     node scripts/check-test-sleeps.mjs dir baseline.json          # fixtures
*/

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const [dirArg, baselineArg] = process.argv.slice(2);
const TARGET = dirArg || 'tests';
const BASELINE = baselineArg || 'scripts/test-sleeps-baseline.json';

function jsFiles(target) {
  const full = path.resolve(ROOT, target);
  if (!fs.existsSync(full)) {
    console.error(`::error::${target} does not exist`);
    process.exit(1);
  }
  if (fs.statSync(full).isFile()) return full.endsWith('.js') ? [full] : [];
  return fs
    .readdirSync(full, { withFileTypes: true })
    .flatMap((entry) => {
      const child = path.join(full, entry.name);
      if (entry.isDirectory()) return jsFiles(path.relative(ROOT, child));
      return entry.isFile() && entry.name.endsWith('.js') ? [child] : [];
    })
    .sort();
}

/* The line numbers of every `waitForTimeout(` the file actually calls. A sleep
   named in a comment is documentation, so the comments come out first. */
function sleepLines(file) {
  const source = fs.readFileSync(file, 'utf8');
  const lines = [];
  source.split('\n').forEach((line, index) => {
    const code = line.replace(/\/\/.*$/, '').replace(/\/\*.*?\*\//g, '');
    if (/\.waitForTimeout\s*\(/.test(code)) lines.push(index + 1);
  });
  return lines;
}

const baselinePath = path.resolve(ROOT, BASELINE);
if (!fs.existsSync(baselinePath)) {
  console.error(`::error::${BASELINE} does not exist`);
  process.exit(1);
}
const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')).files || {};

const files = jsFiles(TARGET);
if (!files.length) {
  console.error(`::error::no JavaScript files to check in ${TARGET}`);
  process.exit(1);
}

const NEW_SLEEP =
  'a fixed sleep races the state it waits through and the runner it runs on. Wait for the state instead:' +
  ' record it where it is created (recordTransient in tests/helpers.js) or assert it with expect/expect.poll.';

const problems = [];
const seen = new Set();
let total = 0;

for (const file of files) {
  const relative = path.relative(ROOT, file).split(path.sep).join('/');
  const lines = sleepLines(file);
  const allowed = Object.prototype.hasOwnProperty.call(baseline, relative) ? baseline[relative] : 0;
  seen.add(relative);
  total += lines.length;

  if (lines.length > allowed) {
    const extra = lines.slice(allowed);
    problems.push({
      file: relative,
      line: extra[0],
      message:
        `${lines.length} waitForTimeout call(s) but the baseline allows ${allowed}` +
        (extra.length ? `; the new one(s) are at line(s) ${extra.join(', ')}` : '') +
        `. ${NEW_SLEEP}`
    });
  } else if (lines.length < allowed) {
    problems.push({
      file: relative,
      line: lines[0] || 1,
      message:
        `the baseline lists ${allowed} waitForTimeout call(s) but the file has ${lines.length}. ` +
        `Lower the entry in ${BASELINE} so the removed sleep cannot come back unnoticed.`
    });
  }
}

for (const [name, allowed] of Object.entries(baseline)) {
  if (allowed > 0 && !seen.has(name)) {
    problems.push({
      file: name,
      message: `the baseline lists ${allowed} waitForTimeout call(s) but the file is gone. Remove the entry from ${BASELINE}.`
    });
  }
}

for (const problem of problems) {
  const location = problem.line ? `file=${problem.file},line=${problem.line}` : `file=${problem.file}`;
  console.error(`::error ${location}::${problem.file}${problem.line ? ':' + problem.line : ''}: ${problem.message}`);
}
if (problems.length) {
  console.error(`test sleeps: ${problems.length} file(s) disagree with ${BASELINE}`);
  process.exit(1);
}
console.log(`test sleeps: ${total} known sleep(s) across ${files.length} file(s), all in ${BASELINE}`);
