/* The report reader behind both channels a red row uses, proved on the shapes
   Playwright actually writes: a wrapper suite without a file, a spec that only
   inherits its suite's file, a timeout, a test marked unexpected with no result
   of its own, and an error message with colour escapes, newlines and a pipe.

   It is shared by the job summary and the flake issue, so a change here moves
   what a reviewer reads on both. Without this the reader could keep printing a
   table while quietly dropping the row somebody needed to see. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { failureRows, failureTable, renderFailureMarkdown } from './playwright-failures.mjs';

function report() {
  return {
    config: { rootDir: '/home/runner/work/sixfold/sixfold/tests' },
    errors: [],
    suites: [
      {
        // A wrapper suite: no file of its own, the specs are one level down.
        suites: [
          {
            file: 'appearance.spec.js',
            specs: [
              {
                file: 'appearance.spec.js',
                line: 42,
                title: 'the sheet leaves | once',
                status: 'unexpected',
                tests: [
                  {
                    results: [
                      { status: 'failed', error: { message: '\u001b[31mexpected 0.98 to be 1\u001b[0m\ntrailing detail' } }
                    ]
                  }
                ]
              },
              {
                file: 'appearance.spec.js',
                line: 50,
                title: 'a spec that passed',
                status: 'expected',
                tests: [{ results: [{ status: 'passed' }] }]
              },
              {
                // Unexpected with no result of its own: the row still has to
                // appear, because the run was red because of it.
                file: 'appearance.spec.js',
                line: 60,
                title: 'a spec with no result recorded',
                status: 'unexpected',
                tests: [{ status: 'unexpected', results: [] }]
              }
            ]
          }
        ]
      },
      {
        // No spec file here: the row has to take the suite's.
        file: 'stretch.spec.js',
        specs: [
          {
            line: 7,
            title: 'the stretch settles',
            status: 'unexpected',
            tests: [{ results: [{ status: 'timedOut', error: { message: 'Test timeout of 30000ms exceeded.\n\nmore' } }] }]
          }
        ]
      }
    ]
  };
}

test('every failing test is a row, with the path a person would open', () => {
  const rows = failureRows(report());
  assert.deepEqual(
    rows.map((row) => [row.file, row.line, row.title, row.error]),
    [
      ['tests/appearance.spec.js', 42, 'the sheet leaves | once', 'expected 0.98 to be 1'],
      ['tests/appearance.spec.js', 60, 'a spec with no result recorded', ''],
      ['tests/stretch.spec.js', 7, 'the stretch settles', 'Test timeout of 30000ms exceeded.']
    ]
  );
});

test('a table cell cannot break the table', () => {
  const [header, rule, ...rows] = failureTable(failureRows(report()));
  assert.equal(header, '| Spec | Test | Failure |');
  assert.equal(rule, '| --- | --- | --- |');
  // The pipe in the title is escaped, and a row with no error says so.
  assert.equal(rows[0], '| `tests/appearance.spec.js:42` | the sheet leaves \\| once | expected 0.98 to be 1 |');
  assert.equal(rows[1], '| `tests/appearance.spec.js:60` | a spec with no result recorded | no error recorded |');
});

test('no failing test still names the run-level errors', () => {
  const empty = { config: { rootDir: '/repo/tests' }, suites: [], errors: [{ message: 'browserType.launch: Executable doesn’t exist' }] };
  assert.deepEqual(failureTable(failureRows(empty)), []);
  assert.deepEqual(renderFailureMarkdown(empty), [
    '## Playwright failures',
    '',
    'Playwright reported a failed run, but no individual spec failed.',
    '',
    'The run reported these errors:',
    '',
    '- browserType.launch: Executable doesn’t exist'
  ]);
});

test('the report artifact is named by the caller', () => {
  const summary = renderFailureMarkdown(report());
  assert.equal(summary[2], '**3 failing tests**');
  assert.match(summary.at(-1), /`playwright-report-\*` artifact\.$/);
  assert.match(renderFailureMarkdown(report(), { artifact: 'flake-report-*' }).at(-1), /`flake-report-\*` artifact\.$/);
});
