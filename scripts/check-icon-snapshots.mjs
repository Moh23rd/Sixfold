#!/usr/bin/env node
// The icon pipeline uses Pillow for generation; CI can verify the checked-in
// bytes without installing Pillow. This guard makes the snapshot file the
// contract: every output must still match its recorded hash, and the source
// master must be the one that produced it.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';

const ROOT = process.cwd();
const SNAPSHOTS = path.join(ROOT, 'assets/icon-snapshots.json');
const SOURCE = path.join(ROOT, 'assets/icon.png');

/* A launcher shows only the inner 72dp of an adaptive layer and keeps the inner
   66dp clear of its mask edge; Android's maskable square keeps 40% of its half.
   A layer whose tiles reach past that circle loses a corner, which is how the
   sixth tile was cut. The check measures the text tiles in the generated PNGs
   here as well as in the generator, from the bytes under version control, so a
   layer replaced or regenerated elsewhere still has to fit its mask. */
const MASK_LAYERS = new Map([
  ['assets/icon-adaptive-foreground.png', 0.306],
  ['assets/icon-maskable.png', 0.4]
]);
const MONOCHROME_LAYER = 'assets/icon-adaptive-monochrome.png';
const SAFE_TOLERANCE = 0.002;
const ALIGN_TOLERANCE = 0.005;

function digest(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/* A PNG reader for the one thing this guard needs: 8-bit pixels. Pillow writes
   truecolour with alpha here, and the palette path covers a re-export. */
function decodePng(file) {
  const bytes = fs.readFileSync(file);
  if (bytes.length < 8 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
    throw new Error('not a PNG');
  }
  let at = 8;
  let header = null;
  let palette = null;
  let transparency = null;
  const chunks = [];
  while (at + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('ascii', at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        colorType: body[9],
        interlace: body[12]
      };
    } else if (type === 'PLTE') {
      palette = body;
    } else if (type === 'tRNS') {
      transparency = body;
    } else if (type === 'IDAT') {
      chunks.push(body);
    } else if (type === 'IEND') {
      break;
    }
    at += length + 12;
  }
  if (!header) throw new Error('no IHDR');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[header.colorType];
  if (header.depth !== 8 || !channels) {
    throw new Error('unsupported PNG (depth ' + header.depth + ', colour type ' + header.colorType + ')');
  }
  if (header.interlace) throw new Error('interlaced PNGs are not supported');
  const { width, height } = header;
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  const data = Buffer.alloc(stride * height);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = data.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const toLeft = Math.abs(estimate - left);
        const toUp = Math.abs(estimate - up);
        const toUpLeft = Math.abs(estimate - upLeft);
        value += toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
      } else if (filter !== 0) {
        throw new Error('unknown PNG filter ' + filter);
      }
      row[x] = value & 0xff;
    }
    previous = row;
  }
  return { width, height, channels, data, palette, transparency };
}

/* The six tiles are the only saturated colours in the drawing, so their box is
   the part of the mark a mask must keep; the plate, the cream tile and the
   sparkle are not counted. */
function tileBox(png) {
  const { width, height, channels, data, palette, transparency } = png;
  const stride = width * channels;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const base = y * stride;
    for (let x = 0; x < width; x += 1) {
      const at = base + x * channels;
      let r = data[at];
      let g = r;
      let b = r;
      let a = 255;
      if (channels === 4) {
        g = data[at + 1];
        b = data[at + 2];
        a = data[at + 3];
      } else if (channels === 3) {
        g = data[at + 1];
        b = data[at + 2];
      } else if (channels === 2) {
        a = data[at + 1];
      } else if (palette) {
        const index = r;
        r = palette[index * 3];
        g = palette[index * 3 + 1];
        b = palette[index * 3 + 2];
        if (transparency && index < transparency.length) a = transparency[index];
      }
      if (a < 8) continue;
      const peak = r > g ? (r > b ? r : b) : g > b ? g : b;
      const low = r < g ? (r < b ? r : b) : g < b ? g : b;
      if (peak - low < 40) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return {
    cx: (minX + maxX) / 2 / width,
    cy: (minY + maxY) / 2 / height,
    half: Math.hypot(maxX - minX, maxY - minY) / 2 / width
  };
}

/* The mark's bright core as one box. Two layers that share a placement share
   this box, whatever ink they are painted in: the foreground keeps its own
   colours (so the box is its bright pixels), and the themed layer is one flat
   ink whose alpha carries the same shape (so the box is its full-strength ink). */
function brightBox(png, minLuma, minAlpha) {
  const { width, height, channels, data } = png;
  const stride = width * channels;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const base = y * stride;
    for (let x = 0; x < width; x += 1) {
      const at = base + x * channels;
      const r = data[at];
      const g = channels >= 3 ? data[at + 1] : r;
      const b = channels >= 3 ? data[at + 2] : r;
      const a = channels === 4 ? data[at + 3] : 255;
      if (a < minAlpha) continue;
      if (0.299 * r + 0.587 * g + 0.114 * b <= minLuma) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  return { x0: minX / width, y0: minY / height, x1: (maxX + 1) / width, y1: (maxY + 1) / height };
}

const decoded = new Map();
function pixels(relative) {
  if (!decoded.has(relative)) decoded.set(relative, decodePng(path.join(ROOT, relative)));
  return decoded.get(relative);
}

if (!fs.existsSync(SNAPSHOTS)) {
  console.log('::error title=Icon snapshots::assets/icon-snapshots.json is missing; run npm run assets:icons');
  process.exitCode = 1;
} else {
  const snapshots = JSON.parse(fs.readFileSync(SNAPSHOTS, 'utf8'));
  const problems = [];
  if (snapshots.source !== 'assets/icon.png') {
    problems.push('the snapshot source is not assets/icon.png');
  }
  if (!fs.existsSync(SOURCE) || snapshots.sourceSha256 !== digest(SOURCE)) {
    problems.push('assets/icon.png does not match the snapshot source hash');
  }

  // Five layers feed the launcher now: the rounded icon, the maskable square,
  // the adaptive background, the adaptive foreground and the themed monochrome
  // foreground. Verify each one so a change to a layer cannot silently leave
  // the generated sizes stale.
  const sources = snapshots.sources && typeof snapshots.sources === 'object' ? snapshots.sources : {};
  const sourcePaths = Object.keys(sources);
  if (sourcePaths.length !== 5) {
    problems.push('the snapshot must record all five icon sources');
  }
  for (const relative of sourcePaths) {
    if (!relative.startsWith('assets/')) {
      problems.push(relative + ' is not an asset source');
      continue;
    }
    const file = path.join(ROOT, relative);
    if (!fs.existsSync(file)) {
      problems.push(relative + ' is missing');
    } else if (!/^[0-9a-f]{64}$/.test(sources[relative]) || digest(file) !== sources[relative]) {
      problems.push(relative + ' does not match its snapshot');
    }
  }
  if (sources['assets/icon.png'] && sources['assets/icon.png'] !== snapshots.sourceSha256) {
    problems.push('the rounded source and sourceSha256 disagree');
  }

  const files = Array.isArray(snapshots.files) ? snapshots.files : [];
  const seen = new Set();
  for (const entry of files) {
    if (!entry || typeof entry.path !== 'string' || !entry.path.startsWith('icons/') &&
        !entry.path.startsWith('android/app/src/main/res/')) {
      problems.push('the snapshot contains an invalid output path');
      continue;
    }
    if (seen.has(entry.path)) problems.push(entry.path + ' appears twice in the snapshots');
    seen.add(entry.path);
    const file = path.join(ROOT, entry.path);
    if (!fs.existsSync(file)) {
      problems.push(entry.path + ' is missing'); 
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(entry.sha256) || digest(file) !== entry.sha256) {
      problems.push(entry.path + ' does not match its snapshot');
    }
    if (fs.statSync(file).size !== entry.bytes) {
      problems.push(entry.path + ' has a stale byte size');
    }
    if (entry.path.includes('-ar') || entry.path.includes('-hi') || entry.path.includes('-kn') || entry.path.includes('-han')) {
      problems.push(entry.path + ' is a localized icon; the launcher is static');
    }
  }

  /* The tiles in every mask layer must fit the circle its mask keeps. */
  const measured = [];
  for (const [relative, limit] of MASK_LAYERS) {
    if (!fs.existsSync(path.join(ROOT, relative))) continue;
    let box = null;
    try {
      box = tileBox(pixels(relative));
    } catch (error) {
      problems.push(relative + ' could not be measured: ' + error.message);
      continue;
    }
    if (!box) {
      problems.push(relative + ' has no tiles to measure');
      continue;
    }
    if (box.half > limit + SAFE_TOLERANCE) {
      problems.push(
        relative +
          ': the tiles reach ' +
          box.half.toFixed(3) +
          ' of the layer, past the ' +
          limit +
          ' safe circle'
      );
      continue;
    }
    measured.push(
      relative.replace('assets/icon-', '') +
        ' ' +
        box.half.toFixed(3) +
        ' (safe ' +
        limit +
        ', centred ' +
        box.cx.toFixed(3) +
        ', ' +
        box.cy.toFixed(3) +
        ')'
    );
  }

  /* The themed layer is one ink, so its tiles cannot be told from the sparkle
     and the rim; it is drawn by the same placement as the adaptive foreground,
     and that shared silhouette is what this compares. */
  const foreground = 'assets/icon-adaptive-foreground.png';
  if (fs.existsSync(path.join(ROOT, foreground)) && fs.existsSync(path.join(ROOT, MONOCHROME_LAYER))) {
    try {
      const art = brightBox(pixels(foreground), 120, 8);
      const themed = brightBox(pixels(MONOCHROME_LAYER), 0, 128);
      if (!art || !themed) {
        problems.push(MONOCHROME_LAYER + ' has no mark to measure');
      } else if (
        Math.abs(art.x0 - themed.x0) > ALIGN_TOLERANCE ||
        Math.abs(art.y0 - themed.y0) > ALIGN_TOLERANCE ||
        Math.abs(art.x1 - themed.x1) > ALIGN_TOLERANCE ||
        Math.abs(art.y1 - themed.y1) > ALIGN_TOLERANCE
      ) {
        problems.push(
          MONOCHROME_LAYER +
            ' is not drawn where the adaptive foreground is, so its tiles are not on that safe circle'
        );
      } else {
        measured.push('monochrome on the foreground placement');
      }
    } catch (error) {
      problems.push(MONOCHROME_LAYER + ' could not be measured: ' + error.message);
    }
  }

  if (files.length === 0) problems.push('the snapshot contains no outputs');
  if (problems.length > 0) {
    for (const problem of problems) console.log('::error title=Icon snapshots::' + problem);
    console.log('[static icons] ' + problems.length + ' snapshot problem(s); run npm run assets:icons.');
    process.exitCode = 1;
  } else {
    console.log('[static icons] ' + files.length + ' static icon files match assets/icon.png snapshots.');
    if (measured.length > 0) {
      console.log('[static icons] the tiles fit their masks: ' + measured.join('; ') + '.');
    }
  }
}
