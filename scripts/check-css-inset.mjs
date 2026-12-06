#!/usr/bin/env node
/* Fails when a stylesheet or an inline style writes the `inset` shorthand.

   Chromium 83 — the API 30 emulator image's WebView — does not know the
   shorthand, which arrived in Chromium 87. The rule does not fail there: the box
   keeps its `position` and drops all four offsets, so it is auto-positioned and
   sized by its content. That is how the hub laid itself out 1215 px wide inside
   a 320 px window, with its controls off-screen. `top`, `right`, `bottom` and
   `left` say the same thing on a current engine and are placed correctly on
   both, so the shell spells them out and this guard keeps it that way.

   The logical properties (`inset-inline-start` and the rest) shipped in the same
   release, so they are refused too. Every declaration the shell can carry is
   read: the shipped stylesheets, and the `<style>` blocks and `style` attributes
   of index.html. Box-shadow's `inset` keyword is a value, not a property name,
   so it is not a match.

   Run `npm run test:css-inset`. */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SHIPPED_HTML = 'index.html';
const PROPERTY = String.raw`(?<![\w-])(inset(?:-[a-z]+){0,2})[ \t]*:`;

/* Blanks a match without moving anything, so a reported line is the file's own. */
function blank(text, pattern) {
  return text.replace(pattern, (match) => match.replace(/[^\n]/g, ' '));
}

/* Comments and strings cannot hold a declaration, and a screenshot URL or a
   quoted example in a comment should not read as one. */
function declarationsOnly(text) {
  return blank(blank(text, /\/\*[\s\S]*?\*\//g), /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g);
}

function lineAt(text, index) {
  let line = 1;
  for (let at = 0; at < index; at += 1) if (text.charCodeAt(at) === 10) line += 1;
  return line;
}

function findIn(fileText, file, region, regionStart) {
  const clean = declarationsOnly(region);
  const pattern = new RegExp(PROPERTY, 'g');
  const found = [];
  let match;
  while ((match = pattern.exec(clean)) !== null) {
    found.push({ file, line: lineAt(fileText, regionStart + match.index), property: match[1] });
  }
  return found;
}

/* The inline styles of the one shipped page: every <style> block and every
   style attribute, each with where it starts so a line number stays true. */
function inlineRegions(html) {
  const regions = [];
  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    regions.push({ text: match[1], start: match.index + match[0].indexOf(match[1]) });
  }
  for (const match of html.matchAll(/\bstyle\s*=\s*("([^"]*)"|'([^']*)')/gi)) {
    const value = match[2] !== undefined ? match[2] : match[3];
    regions.push({ text: value, start: match.index + match[0].indexOf(value) });
  }
  return regions;
}

const stylesheets = fs
  .readdirSync(path.join(ROOT, 'css'))
  .filter((name) => name.endsWith('.css'))
  .sort()
  .map((name) => 'css/' + name);

const problems = [];
for (const file of stylesheets) {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  problems.push(...findIn(text, file, text, 0));
}

const html = fs.readFileSync(path.join(ROOT, SHIPPED_HTML), 'utf8');
const regions = inlineRegions(html);
for (const region of regions) {
  problems.push(...findIn(html, SHIPPED_HTML, region.text, region.start));
}

if (problems.length > 0) {
  for (const problem of problems) {
    console.log(
      '::error title=CSS inset::' +
        problem.file +
        ':' +
        problem.line +
        ': `' +
        problem.property +
        '` needs Chromium 87; the API 30 WebView drops it and leaves the box' +
        ' auto-positioned. Write top/right/bottom/left longhand.'
    );
  }
  console.log('[css inset] ' + problems.length + ' inset declaration(s); the shell spells offsets longhand.');
  process.exitCode = 1;
} else {
  console.log(
    '[css inset] ' +
      stylesheets.length +
      ' stylesheets and ' +
      regions.length +
      ' inline style region(s) in ' +
      SHIPPED_HTML +
      ' are free of the shorthand.'
  );
}
