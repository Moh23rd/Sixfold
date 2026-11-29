#!/usr/bin/env node
// Writes the body and the per-run comment for the flake hunt's tracker issue.
//
// A red flake run is a spec that failed while it was repeated, and the place a
// person looks is the issue tracker, not a scheduled run's page. The workflow
// reads this script's two files and updates one open issue with them: the body
// is always the newest failure, the comment is the run that caused it.
//
// Usage: node scripts/flake-issue.mjs --body BODY.md [--comment COMMENT.md] [path...]
//
// Each path is a report file or a directory searched for
// `playwright-report.json`. A path that does not exist, or a report that does
// not parse, is described in the body rather than thrown: the run that opened
// the issue is often the one that timed out before writing a report, and that
// case has to be reported too.
//
// Run metadata comes from the Actions environment (`GITHUB_REPOSITORY`,
// `GITHUB_RUN_ID`, `GITHUB_RUN_ATTEMPT`, `GITHUB_SERVER_URL`) and `REPEAT`.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { failureRows, failureTable } from './lib/playwright-failures.mjs';

const REPORT_NAME = 'playwright-report.json';

function usage(message) {
  if (message) console.error(`flake-issue: ${message}`);
  console.error('usage: node scripts/flake-issue.mjs --body BODY.md [--comment COMMENT.md] [path...]');
  process.exit(2);
}

function parseArgs(argv) {
  const options = { body: '', comment: '', paths: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--body' || arg === '--comment') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) usage(`${arg} needs a path`);
      options[arg.slice(2)] = value;
      index += 1;
    } else if (arg.startsWith('--')) {
      usage(`unknown option ${arg}`);
    } else {
      options.paths.push(arg);
    }
  }
  if (!options.body) usage('--body is required');
  return options;
}

function reportsUnder(path) {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  // The artifact download nests each row's report a few levels down, and which
  // levels depends on the artifact's own layout, so the search finds the file
  // by name instead of guessing the path.
  return readdirSync(path, { recursive: true })
    .map(String)
    .filter((name) => name.split(sep).pop() === REPORT_NAME)
    .map((name) => join(path, name))
    .sort();
}

function write(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function runUrl() {
  const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
  const repo = process.env.GITHUB_REPOSITORY || '';
  const run = process.env.GITHUB_RUN_ID || '';
  const attempt = process.env.GITHUB_RUN_ATTEMPT || '';
  if (!repo || !run) return '';
  const base = `${server}/${repo}/actions/runs/${run}`;
  return attempt && attempt !== '1' ? `${base}/attempts/${attempt}` : base;
}

const options = parseArgs(process.argv.slice(2));
const repeat = (process.env.REPEAT || '').trim();

const found = [...new Set(options.paths.flatMap(reportsUnder))];
const rows = [];
const unreadable = [];
for (const file of found) {
  try {
    rows.push(...failureRows(JSON.parse(readFileSync(file, 'utf8'))));
  } catch {
    unreadable.push(file);
  }
}

// One failing spec file is one thing to fix, however many of its tests the
// repeat caught.
const specs = [...new Set(rows.map((row) => row.file))].sort();
const url = runUrl();

const lines = ['## Flake hunt failed', ''];

if (!found.length) {
  lines.push(
    'No Playwright report survived this run, so the failing specs cannot be named here.',
    '',
    'The row stopped before Playwright wrote its report — the 45-minute job timeout, `npm ci`, or the browser install. The run page names the step that stopped it.'
  );
} else if (!rows.length) {
  lines.push('Playwright reported a failed run, but no individual spec failed.');
} else {
  lines.push(`**Failing specs:** ${specs.map((spec) => `\`${spec}\``).join(', ')}`);
  lines.push('');
  lines.push(...failureTable(rows));
}

if (unreadable.length) {
  lines.push('');
  lines.push(`These reports could not be read: ${unreadable.map((file) => `\`${file}\``).join(', ')}.`);
}

lines.push('');
lines.push(`- Run: ${url || 'unknown run'}${repeat ? `, ×${repeat} per test` : ''}`);
lines.push(`- Reports read: ${found.length}`);
lines.push('- Artifacts: `flake-report-*` on that run, kept 7 days.');
lines.push('');
lines.push('This issue is updated in place by the nightly `Flake hunt` workflow; each red run adds a comment below.');

const comment = [
  url || 'flake hunt run',
  repeat ? `×${repeat}` : '',
  specs.length
    ? `failing: ${specs.map((spec) => `\`${spec}\``).join(', ')}`
    : found.length
      ? 'no individual spec failed'
      : 'no Playwright report in the run'
].filter(Boolean).join(' · ');

write(options.body, `${lines.join('\n')}\n`);
if (options.comment) write(options.comment, `${comment}\n`);

console.error(
  `flake-issue: ${rows.length} failing test(s) in ${specs.length} spec(s) ` +
    `from ${found.length} report(s)${unreadable.length ? `, ${unreadable.length} unreadable` : ''}.`
);
