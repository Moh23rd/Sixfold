#!/usr/bin/env node
// Render the launcher layers from the checked-in icon artwork.
//
// The art is `assets/icon-source.svg`: one flat `#211d18` plate holding the
// merge tiles, a gold tile and a sparkle. No ring, sheen or vignette, so a
// launcher mask crops a single colour. One drawing feeds five layers, because a
// launcher mask sees a different part of it at every shape:
//
//   assets/icon.png                     the art as drawn, rounded plate included
//   assets/icon-maskable.png            full-bleed plate field, mark inside the
//                                       maskable safe circle
//   assets/icon-adaptive-background.png flat plate colour (`#211d18`)
//   assets/icon-adaptive-foreground.png art fitted inside the 66dp safe zone
//   assets/icon-adaptive-monochrome.png the bright shapes alone, for Android's
//                                       themed icons
//
// The maskable and adaptive layers keep the plate past the mask and draw the
// mark over the flat field, so the launcher never sees a second plate edge.
// The mark is centred from its measured ink box (cream tile and sparkle
// included), not from the drawing's canvas, so no corner sits under the mask.
//
// The SVG draws a black square behind its plate. That square is dropped here:
// a launcher masks the icon to its own squircle or circle, and a square left
// under the mask reads as a second frame inside the plate. Only the plate's own
// corner is transparent, so iOS, Android and a browser tab all show one shape.
//
//   node scripts/build-app-icon.mjs
//   python3 scripts/build-static-icons.py --write
//
// The master PNGs are checked in, so CI verifies every launcher size without
// running Chromium or Pillow.

import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SOURCE = path.join(ROOT, 'assets/icon-source.svg');
const SIZE = 2048;
// Sampled from the plate itself, so the generated field and the art's own
// surface are the same colour. `values/ic_launcher_background.xml` carries it
// too, and the adaptive-icon guard checks all three agree.
const PLATE = '#211d18';
// Themed icons are tinted by the launcher, so the silhouette is one ink; the
// alpha channel is the shape.
const MONO_INK = '#f7efe3';
// Android's adaptive mask shows the inner 72dp of 108dp (radius 0.333) and its
// safe zone is 66dp (0.306). The drawing is not centred on its plate and the
// far tile reaches 0.404 of the art's width, so one fixed art scale cannot keep
// the mark inside the mask: at 0.94 the sixth tile landed 0.380 from the centre
// and a circular launcher cut its corner. The layers that sit under a launcher
// mask are placed by the mark itself instead — measured from the drawn art, its
// bounding box centred on the layer, its far corner on that layer's safe circle.
// The plate still runs past the mask in every direction, so the launcher crops
// plate colour and the rim stays out of sight.
//
// It used to be a fixed 0.6, chosen to keep the plate's rim inside the mask.
// That put the whole plate inside the field as well, so a launcher drew a
// floating disc of plate colour — its sheen a pale circle off the tiles —
// inside a flat background of the same colour. The rim only read as a broken
// ring, which is what the icon looked like at launcher size. Full-bleed removes
// the disc edge from the picture: the plate is the background, and the mask
// crops it.
// The maskable square (Android's installed web app, iOS's touch icon) is
// cropped to a shape of the launcher's choosing, so it cannot be the rounded
// plate: at 0.78 the art's rim and its sheen read as a second plate floating
// inside the launcher's mask. It is the plate colour edge to edge, and the
// mark alone is drawn over it, so the installed web app and the APK carry the
// same picture.
const MARK_SAFE = 0.306; // 66dp of 108dp
const MARKABLE_SAFE = 0.4; // the maskable square's safe circle
const LAYERS = [
  { file: 'assets/icon.png', art: 1 },
  {
    file: 'assets/icon-maskable.png',
    art: 0.94,
    background: PLATE,
    markOnly: true,
    centre: true,
    limit: MARKABLE_SAFE
  },
  { file: 'assets/icon-adaptive-background.png', art: 0, background: PLATE },
  { file: 'assets/icon-adaptive-foreground.png', mark: MARK_SAFE, limit: MARK_SAFE },
  { file: 'assets/icon-adaptive-monochrome.png', mark: MARK_SAFE, monochrome: true }
];

const svg = fs.readFileSync(SOURCE).toString('base64');

async function render(page, { art, left, top, background, monochrome, markOnly, file }) {
  const dataUrl = await page.evaluate(
    ({ svg, art, left, top, background, monochrome, markOnly, size, ink }) => {
      const canvas = document.getElementById('icon');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, size, size);
      // A mark-only layer cuts its own plate away with the luminance pass, so
      // its field is painted after the mark, not under it: filling first would
      // have that field cut to nothing along with the art's plate.
      const fieldLast = Boolean(background) && Boolean(markOnly);
      if (background && !fieldLast) {
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, size, size);
      }
      if (art > 0) {
        const image = document.getElementById('art');
        const side = size * art;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, left * size, top * size, side, side);
        // Drop the source's black backing. The plate never reaches black
        // (its darkest surface is #211d18), so only the square outside the
        // plate is cut; the ramp keeps the plate's antialiased corner soft
        // instead of leaving a dark fringe.
        const plate = ctx.getImageData(0, 0, size, size);
        const bytes = plate.data;
        for (let i = 0; i < bytes.length; i += 4) {
          const peak = Math.max(bytes[i], bytes[i + 1], bytes[i + 2]);
          if (peak >= 16) continue;
          const keep = peak <= 6 ? 0 : (peak - 6) / 10;
          bytes[i + 3] = Math.round(bytes[i + 3] * keep);
        }
        ctx.putImageData(plate, 0, 0);
      }
      if (!monochrome && !markOnly) return canvas.toDataURL('image/png');

      // One ink (monochrome) or the drawing's own colours (markOnly), shaped
      // by the drawing's brightness: the plate is dark and the tiles and
      // sparkle are not, so a luminance cut keeps the mark and drops the plate
      // surface it was drawn on. The soft edge keeps the mark from stepping at
      // small sizes.
      const pixels = ctx.getImageData(0, 0, size, size);
      const data = pixels.data;
      const inkRgb = [1, 3, 5].map((at) => parseInt(ink.slice(at, at + 2), 16));
      for (let i = 0; i < data.length; i += 4) {
        const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const lit = Math.min(1, Math.max(0, (luma - 70) / 30));
        if (monochrome) {
          data[i] = inkRgb[0];
          data[i + 1] = inkRgb[1];
          data[i + 2] = inkRgb[2];
        }
        data[i + 3] = Math.round(data[i + 3] * lit);
      }
      ctx.putImageData(pixels, 0, 0);
      if (fieldLast) {
        ctx.globalCompositeOperation = 'destination-over';
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, size, size);
        ctx.globalCompositeOperation = 'source-over';
      }
      return canvas.toDataURL('image/png');
    },
    { svg, art, left, top, background, monochrome, markOnly, size: SIZE, ink: MONO_INK }
  );
  fs.writeFileSync(path.join(ROOT, file), Buffer.from(dataUrl.split(',')[1], 'base64'));
  console.log('[app icon] ' + file);
}

/* The six tiles and the sparkle are the mark a launcher must keep visible: the
   saturated colours plus the cream ones. The same measurement places the mask
   layers and then checks the written PNGs, so a change to the artwork cannot
   quietly put a tile back under the mask edge. */
async function markBox(page, dataUrl, size) {
  return page.evaluate(
    async ({ dataUrl, size }) => {
      const image = new Image();
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('the icon artwork did not decode'));
        image.src = dataUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image, 0, 0, size, size);
      const data = ctx.getImageData(0, 0, size, size).data;
      let minX = size;
      let minY = size;
      let maxX = -1;
      let maxY = -1;
      let far = 0;
      const mid = size / 2;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const at = (y * size + x) * 4;
          if (data[at + 3] < 8) continue;
          const peak = Math.max(data[at], data[at + 1], data[at + 2]);
          const low = Math.min(data[at], data[at + 1], data[at + 2]);
          // Saturated tiles and the cream ones are both the mark. A saturation
          // cut alone dropped the cream tile and the sparkle, so the measured
          // box was the coloured tiles only and centring it pushed the cream
          // corner toward the mask. Light pixels are mark; the plate is dark.
          if (peak - low < 40 && peak < 120) continue;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          const radius = Math.hypot(x - mid, y - mid) / size;
          if (radius > far) far = radius;
        }
      }
      // The bounding box's half-diagonal bounds every pixel in it, so a mark
      // placed by this radius cannot reach past its safe circle.
      return {
        cx: (minX + maxX) / 2 / size,
        cy: (minY + maxY) / 2 / size,
        half: Math.hypot(maxX - minX, maxY - minY) / 2 / size
      };
    },
    { dataUrl, size }
  );
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: SIZE, height: SIZE }, deviceScaleFactor: 1 });
  await page.setContent(
    `<!doctype html>
<meta charset="utf-8">
<style>html,body{margin:0;background:transparent}canvas{display:block}</style>
<canvas id="icon" width="${SIZE}" height="${SIZE}"></canvas>
<img id="art" alt="" src="data:image/svg+xml;base64,${svg}">`,
    { waitUntil: 'load' }
  );
  await page.evaluate(() => {
    const image = document.getElementById('art');
    return image.complete && image.naturalWidth
      ? null
      : new Promise((resolve, reject) => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', () => reject(new Error('the icon artwork did not load')), {
            once: true
          });
        });
  });

  const artUrl = 'data:image/svg+xml;base64,' + svg;
  const mark = await markBox(page, artUrl, 1024);
  console.log(
    `[app icon] the mark's box is ${(mark.half * 2).toFixed(4)} of the art across, centred at` +
      ` (${mark.cx.toFixed(4)}, ${mark.cy.toFixed(4)})`
  );

  /* Centre the mark's box on the layer and, for a layer that fits the safe
     circle, scale the drawing so the box's half-diagonal lands on it. A layer
     that only needs centring keeps its art scale. */
  function placement(layer) {
    const art = layer.mark ? layer.mark / mark.half : layer.art;
    const centred = layer.mark || layer.centre;
    return {
      art,
      left: centred ? 0.5 - mark.cx * art : (1 - art) / 2,
      top: centred ? 0.5 - mark.cy * art : (1 - art) / 2
    };
  }

  const monochromeOnly = process.argv.includes('--monochrome-only');
  for (const layer of LAYERS) {
    if (monochromeOnly && !layer.monochrome) continue;
    await render(page, { ...layer, ...placement(layer) });
  }

  for (const layer of LAYERS) {
    if (!layer.limit || layer.monochrome) continue;
    const written = 'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, layer.file)).toString('base64');
    const measured = await markBox(page, written, 512);
    if (measured.half > layer.limit + 0.002) {
      throw new Error(
        `${layer.file}: the mark reaches ${measured.half.toFixed(3)} of the layer,` +
          ` past the ${layer.limit} safe circle`
      );
    }
    if (Math.abs(measured.cx - 0.5) > 0.02 || Math.abs(measured.cy - 0.5) > 0.02) {
      throw new Error(
        `${layer.file}: the mark is not centred (${measured.cx.toFixed(3)}, ${measured.cy.toFixed(3)})`
      );
    }
    console.log(
      `[app icon] ${layer.file}: the mark reaches ${measured.half.toFixed(3)} of the layer` +
        ` (safe ${layer.limit}), centred at (${measured.cx.toFixed(3)}, ${measured.cy.toFixed(3)})`
    );
  }
} finally {
  await browser.close();
}
