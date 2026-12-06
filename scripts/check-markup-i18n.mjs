#!/usr/bin/env node
/*
 * Markup translation audit.
 *
 * The interface is translated by walking the parsed page: every text node and
 * every aria-label, title, placeholder and alt is looked up in the catalog and,
 * when the exact English string is absent, silently left in English. A missing
 * catalogue key is therefore invisible in every locale, and a copy edit that
 * forgets its key entry only shows up as untranslated text months later.
 *
 * This check reads the English key table out of i18n/i18n.js (the same source
 * check-i18n.mjs compares every catalog against), reads the dynamic-pattern
 * regexes out of i18n/i18n-patterns.js, then scans each page for copy the
 * runtime would translate and reports any string that matches neither.
 *
 * Deliberately not checked here, because they are translated outside the tree
 * walk and have their own catalogue entries:
 *   - <head>: <title> and the description/og:description metas are written by
 *     translateHead() from catalog.meta, and the legal page keeps its own head
 *     on purpose.
 *   - script, style, code, pre and textarea content, and anything marked
 *     data-i18n-skip, which the walk itself ignores. Native names, file names
 *     and third-party project names carry that marker in the markup.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(join(root, file), 'utf8');

const RAW_TAGS = new Set(['script', 'style', 'pre', 'textarea', 'code']);
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);
const ATTRIBUTES = ['aria-label', 'title', 'placeholder', 'alt'];
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', times: '\u00d7'
};

function decode(text) {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, body) ? ENTITIES[body] : whole;
  });
}

// translateValue() trims and collapses whitespace before the lookup, so the
// audit must compare the same normalised string the runtime searches for.
function normalise(text) {
  return decode(text).replace(/\s+/g, ' ').trim();
}

function lineIndex(html) {
  const starts = [0];
  for (let i = 0; i < html.length; i += 1) {
    if (html[i] === '\n') starts.push(i + 1);
  }
  return (position) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= position) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

function describe(tag) {
  const raw = tag.lower.slice(1, tag.selfClosing ? -2 : -1);
  const name = /^[a-z][\w-]*/.exec(raw)[0];
  const id = /\bid\s*=\s*(["'])(.*?)\1/i.exec(raw);
  const classes = /\bclass\s*=\s*(["'])(.*?)\1/i.exec(raw);
  let label = name;
  if (id) label += '#' + id[2];
  if (classes) {
    const list = classes[2].split(/\s+/).filter(Boolean).slice(0, 2);
    if (list.length) label += '.' + list.join('.');
  }
  return label;
}

function tagAt(html, start) {
  const end = html.indexOf('>', start);
  if (end === -1) return null;
  const lower = html.slice(start, end + 1);
  const nameMatch = /^<\/?([a-zA-Z][\w-]*)/.exec(lower);
  if (!nameMatch) return null;
  return {
    lower,
    end: end + 1,
    name: nameMatch[1].toLowerCase(),
    closing: lower[1] === '/',
    selfClosing: /\/>$/.test(lower) || VOID_TAGS.has(nameMatch[1].toLowerCase())
  };
}

function scan(html) {
  const findings = [];
  const lineOf = lineIndex(html);
  const stack = [];
  const bodyStart = html.search(/<body\b/i);
  let i = bodyStart === -1 ? 0 : bodyStart;

  const inSkip = () => stack.some((entry) => entry.skip);
  const record = (kind, context, value, position) => {
    findings.push({ kind, context, value, line: lineOf(position) });
  };

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      if (!inSkip()) record('text', describe(stack[stack.length - 1] || { lower: '<body>' }), normalise(html.slice(i)), i);
      break;
    }
    if (lt > i && !inSkip()) {
      record('text', describe(stack[stack.length - 1] || { lower: '<body>' }), normalise(html.slice(i, lt)), i);
    }
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt);
      i = end === -1 ? html.length : end + 1;
      continue;
    }

    const tag = tagAt(html, lt);
    if (!tag) {
      i = lt + 1;
      continue;
    }

    if (tag.closing) {
      const index = stack.map((entry) => entry.name).lastIndexOf(tag.name);
      if (index !== -1) stack.length = index;
      i = tag.end;
      continue;
    }

    const hasSkipMarker = /(?:^|\s)data-i18n-skip(?:\s|=|\/?>)/.test(tag.lower);
    const elementSkip = hasSkipMarker || RAW_TAGS.has(tag.name) || inSkip();

    if (!elementSkip && !tag.selfClosing) {
      for (const attribute of ATTRIBUTES) {
        const match = new RegExp('(?:^|\\s)' + attribute + '\\s*=\\s*("([^"]*)"|\'([^\']*)\')', 'i').exec(tag.lower);
        if (!match) continue;
        record('attr:' + attribute, describe(tag), normalise(match[2] !== undefined ? match[2] : match[3]), lt);
      }
    }

    if (RAW_TAGS.has(tag.name) && elementSkip) {
      const closing = html.toLowerCase().indexOf('</' + tag.name, tag.end);
      i = closing === -1 ? html.length : closing;
      continue;
    }

    if (!tag.selfClosing) stack.push({ name: tag.name, skip: elementSkip, lower: tag.lower });
    i = tag.end;
  }

  return findings;
}

function englishKeys() {
  const source = read('i18n/i18n.js');
  const match = source.match(/  var ES = (\{[\s\S]*?\n  \});\n\n  var PATTERNS/);
  if (!match) throw new Error('could not locate the English key table in i18n/i18n.js');
  return new Set(Object.keys(vm.runInNewContext('(' + match[1] + ')')));
}

function templateMatchers() {
  const sandbox = {};
  vm.runInNewContext(read('i18n/i18n-patterns.js'), { window: sandbox });
  const patterns = sandbox.SixfoldPatterns;
  if (!patterns) throw new Error('i18n/i18n-patterns.js does not expose SixfoldPatterns');
  // The regex table is English and locale-independent; only the words the
  // patterns interpolate need a catalog, and none are used for matching.
  return patterns.build({ messages: {}, templates: {}, terms: {} })
    .map((spec) => spec[0]);
}

const keys = englishKeys();
const matchers = templateMatchers();
const isProse = (value) => /[A-Za-z]{2}/.test(value);
const isCovered = (value) => keys.has(value) || matchers.some((matcher) => {
  matcher.lastIndex = 0;
  return matcher.test(value);
});

const files = readdirSync(root).filter((file) => file.endsWith('.html')).sort();
const failures = [];
let checked = 0;

for (const file of files) {
  for (const finding of scan(read(file))) {
    if (!finding.value || !isProse(finding.value)) continue;
    checked += 1;
    if (isCovered(finding.value)) continue;
    failures.push({ file, ...finding });
  }
}

if (failures.length) {
  console.error('\nMarkup translation audit failed: ' + failures.length + ' string(s) have no catalogue key.\n');
  for (const failure of failures) {
    console.error('  ' + failure.file + ':' + failure.line + '  ' + failure.kind + ' on ' + failure.context);
    console.error('      ' + JSON.stringify(failure.value));
  }
  console.error(
    '\nAdd the English string to the key table in i18n/i18n.js and translate it in every catalog\n' +
    '(npm run test:i18n names any catalog still missing it), or mark a name or file name that is\n' +
    'intentionally not translated with data-i18n-skip.\n'
  );
  process.exitCode = 1;
} else {
  console.log(
    '\nMarkup translation audit passed: ' + checked + ' strings across ' + files.length +
    ' pages all match a catalogue key or a dynamic pattern.\n'
  );
}
