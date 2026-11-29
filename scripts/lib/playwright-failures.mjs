/* The part of a red Playwright row a person has to act on: which spec, at
   which line, with which first error line.

   Two readers consume this: the job-summary step every CI row runs, and the
   flake hunt's tracker issue. They must not disagree about what failed, so the
   parsing and the table live here and the two scripts only choose where the
   text goes. Why either channel exists: docs/ANDROID.md, "CI verification".

   Diagnostics only: a report that is missing or unreadable is the caller's
   problem to describe, never an exception from here. */

import { basename } from 'node:path';

const stripAnsi = (value) => value.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

// One table cell: no markdown pipes, no line breaks, no colour escapes.
export function cell(value) {
  return stripAnsi(String(value)).replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
}

export function firstLine(error) {
  if (!error) return '';
  const message = typeof error === 'string' ? error : error.message || '';
  return cell(message.split('\n').find((line) => line.trim()) || '');
}

function failuresOf(spec, file) {
  const failures = [];
  for (const test of spec.tests || []) {
    const results = test.results || [];
    const failed = results.filter((result) => result.status === 'failed' || result.status === 'timedOut');
    if (!failed.length && !test.status?.startsWith('unexpected') && test.status !== 'failed') continue;
    const last = failed[failed.length - 1] || results[results.length - 1] || {};
    failures.push({
      file: spec.file || file,
      line: spec.line,
      title: spec.title,
      error: firstLine(last.error)
    });
  }
  return failures;
}

function collect(suites, file, out) {
  for (const suite of suites || []) {
    const owner = suite.file || file;
    for (const spec of suite.specs || []) out.push(...failuresOf(spec, owner));
    collect(suite.suites, owner, out);
  }
  return out;
}

/* Every failing test in a report, as `{ file, line, title, error }`. */
export function failureRows(report) {
  const rows = collect(report?.suites, report?.config?.rootDir, []);
  // The report's file fields are relative to testDir (`hub-hero.spec.js`), not
  // the repository root; both readers show the path a person would open.
  const testDir = report?.config?.rootDir ? basename(report.config.rootDir) : '';
  for (const row of rows) {
    if (testDir && row.file && !row.file.includes('/')) row.file = `${testDir}/${row.file}`;
  }
  return rows;
}

/* The markdown table on its own, so an issue body can put its own preamble
   above it. Empty when nothing failed. */
export function failureTable(rows) {
  if (!rows.length) return [];
  const lines = ['| Spec | Test | Failure |', '| --- | --- | --- |'];
  for (const row of rows) {
    const location = row.line ? `${row.file}:${row.line}` : row.file;
    lines.push(`| \`${cell(location)}\` | ${cell(row.title)} | ${row.error || 'no error recorded'} |`);
  }
  return lines;
}

/* The whole job-summary section, ending with where the raw report went. */
export function renderFailureMarkdown(report, { artifact = 'playwright-report-*' } = {}) {
  const rows = failureRows(report);
  const lines = ['## Playwright failures', ''];

  if (!rows.length) {
    lines.push('Playwright reported a failed run, but no individual spec failed.');
    const errors = (report?.errors || []).map((error) => firstLine(error)).filter(Boolean);
    if (errors.length) {
      lines.push('', 'The run reported these errors:');
      lines.push('');
      for (const error of errors) lines.push(`- ${error}`);
    }
    return lines;
  }

  lines.push(`**${rows.length} failing test${rows.length === 1 ? '' : 's'}**`);
  lines.push('');
  lines.push(...failureTable(rows));
  lines.push('');
  lines.push(`The full report is in this job’s \`${artifact}\` artifact.`);
  return lines;
}
