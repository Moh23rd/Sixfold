#!/usr/bin/env node
// Names the specs behind a red Playwright row in the job summary.
//
// Reads the JSON report the CI reporter set writes and appends a table of spec
// file, line, title and first error line to $GITHUB_STEP_SUMMARY (or prints it
// when unset). Why the summary exists: docs/ANDROID.md, "CI verification".
//
// Usage: node scripts/playwright-failure-summary.mjs [report.json]
//
// This is diagnostics, never a gate: a report that is missing (the job timed
// out, or Playwright never started) is reported in the summary and exits 0, so
// the step cannot replace the real failure with its own.

import { appendFileSync, readFileSync } from 'node:fs';
import { cell, renderFailureMarkdown } from './lib/playwright-failures.mjs';

const reportPath = process.argv[2] || 'test-results/playwright-report.json';
const summaryPath = process.env.GITHUB_STEP_SUMMARY;

let markdown;
try {
  markdown = renderFailureMarkdown(JSON.parse(readFileSync(reportPath, 'utf8')));
} catch (error) {
  markdown = [
    '## Playwright failures',
    '',
    `No Playwright JSON report was available at \`${reportPath}\`, so the failing specs cannot be listed here.`,
    '',
    `Reading it failed with: ${cell(error.message)}`
  ];
}

const text = `${markdown.join('\n')}\n`;
if (summaryPath) appendFileSync(summaryPath, text);
else process.stdout.write(text);
