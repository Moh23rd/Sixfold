#!/usr/bin/env node
/* Proves the debug APK actually starts, not just that it compiles.

   The APK job builds, signs and inspects the artifact, but nothing in it opens
   the app: a plugin that throws at registration or a WebView that never gets
   past the launch layer would still ship green. This script runs on a booted
   emulator (the workflow boots it), installs the APK, launches it, and then
   talks to the app's own WebView over the DevTools protocol — which Capacitor
   enables for debug builds — to assert what a player would actually get:

     1. the WebView reached `home-ready`, i.e. the hub built behind the one
        launch screen, with the page holding a flat cover (no second
        composition) while the OS splash exits;
     2. the hub rendered;
     3. a card opens its game, which proves the game screens mount and lay out;
     4. the Haptics plugin is present in the bridge's plugin map;
     5. calling it settles instead of failing as unimplemented;
     6. the page fills the window and the bar heights reach it as
        --safe-area-inset-*, i.e. it is edge to edge instead of sitting inside
        a padded content view, which is what read as blank borders;
     7. the band behind the status bar carries the page colour in the light
        and the dark appearance, and follows a palette tap — the strip read as
        black borders on a phone when it kept the launch resource. Scrolled,
        its ramp, veil and painted fallback are read from slices of the band
        itself: the frost end loses most of its detail while the content edge
        keeps its own, the veil pulls the frost end toward the page without
        reaching the content edge, and the fallback covers the rows under the
        system bar in the page colour before the band returns to its three
        passes;
     8. the page surface itself repaints on that tap — the composited scroller
        used to keep the previous appearance's raster;
     9. leaving the legal page for the hub, through the page's own link and
        through Android's system back, lands settled: no launch layer is built
        again and no hub entrance replays over the screen the reader left. The
        system-back way also proves the press was delivered, and that proof can
        be made to fail on purpose (scripts/test-back-press-selftest.sh);
    10. Arabic mirrors the what's new tick, the tile behind it and the how-to
        step badge onto the right edge, and the card's gutter stays 12/12 on
        both sides — the same guard tests/rtl-offsets.spec.js makes, on the
        WebView whose engine is the reason those offsets are physical.

   Run it with an emulator attached and the debug APK already built. */

import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';

import { anrTraceLines, describeDeath, parseDeathReport } from './lib/death-report.mjs';
import {
  attachToLiveLaunch,
  BRIDGE_PROBE_BUDGET,
  BRIDGE_REPROBE_BUDGET,
  chooseLivePage,
  chooseUnprovenPage
} from './lib/reattach.mjs';
import { classifyRemoval } from './lib/app-removal.mjs';

// The smoke can point this at a wrapper (scripts/test-emulator-retry.sh does)
// so the assertion and its adb calls are the same code in a self-test as in CI.
const ADB = process.env.SMOKE_ADB || 'adb';
const PACKAGE = 'io.github.moh23rd.sixfold';
const ACTIVITY = `${PACKAGE}/.MainActivity`;
const APK = 'android/app/build/outputs/apk/debug/app-debug.apk';
const PORT = 9222;
/* The full pass asserts the modern layout, so a launch-only row can only be
   promoted once its WebView supports every stylesheet feature the shell uses
   directly. `color-mix()` (Chromium 111) is the newest of those and is also
   the one that fails quietly below that version (109 parses it, then computes
   it to transparent), so it sets the floor. `dvh` (108), `aspect-ratio` (88),
   `inset` (87), `:focus-visible` (86), flex `gap` (84) and
   `min()`/`max()`/`clamp()` (79) all arrive earlier, and `backdrop-filter` and
   `:has()` sit behind `@supports`. */
const CSS_FLOOR = 111;

/* The WebView the app is running on, read after the first paint. The strip
   measurement uses it to tell an engine limit from a regression. */
let webViewEngine = '';

/* The Android 10 and 11 system images ship the AOSP Chromium 83 WebView. It
   parses backdrop-filter, reports CSS.supports() as true and paints nothing for
   a masked layer: the API 30 row measured a 0.0000 drop on both appearances,
   and promoting the layer with translateZ(0) changed nothing. That is the
   engine, not this app's band, so the row records the limit and carries on to
   the checks that do not depend on it — in particular the appearance switch it
   exists to prove. A device on Android 10 or 11 with an updated WebView is
   still measured like any other. */
const BAND_BLIND_ENGINE = 83;

function bandEngineBlind() {
  const major = Number.parseInt(webViewEngine, 10);
  return Number.isFinite(major) && major <= BAND_BLIND_ENGINE;
}

/* The back-press proof is only worth what it catches: a step that cannot fail
   proves nothing. This makes the legal page's system-back step run with an adb
   wrapper that accepts KEYCODE_BACK and sends nothing, so the row must fail
   with the input-path message instead of standing another input in for the
   press. scripts/test-back-press-selftest.sh runs the smoke this way and
   requires that failure; nothing else sets it. */
const BACK_SELFTEST = process.env.SMOKE_BACK_SELFTEST === '1';
const BACK_SELFTEST_MARK = 'back-press self-test';

function log(message) {
  console.log(`[emulator] ${message}`);
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

/* A pixel sample is only evidence when the guest itself answers. A wedged
   emulator keeps its adb transport and answers `get-state` with "device", and
   `screencap` keeps returning the last frame the compositor produced. That
   frame can predate the app's repair after a rotation, so a dead emulator looks
   exactly like a stale strip. The shell script restarts the emulator on this
   exit code; nothing here should report an app defect for it. */
const EMULATOR_GONE = 3;
class EmulatorLost extends Error {}

/* The platform took the app off the screen: it killed the process (a provider
   the app depends on died, or the low-memory killer) and removed its task, so
   the launcher is what the compositor is showing. Pixels of another window say
   nothing about the app's paint, and reporting that as a stale page surface
   sends a reader after a UI bug that is not there. The smoke repeats the
   assertion once for this; a crash or an ANR is never retried. */
const APP_REMOVED = 4;
class AppRemoved extends Error {
  constructor(message, evidence = {}) {
    super(message);
    this.evidence = evidence;
  }
}

function answerShell(timeout = 8000) {
  try {
    execFileSync(ADB, ['shell', 'echo', 'ok'], { encoding: 'utf8', stdio: 'pipe', timeout });
    return true;
  } catch (error) {
    return false;
  }
}

async function deviceLive(attempts = 3) {
  for (let i = 0; i < attempts; i += 1) {
    if (adbState() === 'device' && answerShell()) return true;
    await wait(700);
  }
  return false;
}

function adb(args, timeout = 120000) {
  try {
    // Bounded: a wedged adb server otherwise hangs the job with no output.
    // The whole events ring is larger than exec's 1 MB default, and an ENOBUFS
    // would hide the records a death report is looking for.
    return execFileSync(ADB, args, { encoding: 'utf8', stdio: 'pipe', timeout, maxBuffer: 16 * 1024 * 1024 }).trim();
  } catch (error) {
    const detail = (error.stderr || error.message || '').toString().trim();
    throw new Error(`adb ${args.join(' ')} failed: ${detail}`);
  }
}

function adbBuffer(args, timeout = 120000) {
  try {
    // A screenshot is a megabyte or two, well past the default 1 MB buffer.
    return execFileSync(ADB, args, { stdio: 'pipe', timeout, maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    const detail = (error.stderr || error.message || '').toString().trim();
    throw new Error(`adb ${args.join(' ')} failed: ${detail}`);
  }
}

/* adb drops its transport while Android applies a rotation or a UI-mode
   change. The WebView socket usually survives that, but the next shell call
   fails with "device offline", which used to end the smoke. Wait for the
   device before touching it again, and retry the calls that trigger the
   change. */
const TRANSIENT_ADB = /device offline|no devices\/emulators found|device not found|connection reset|protocol fault|closed/i;

function adbState() {
  try {
    return execFileSync(ADB, ['get-state'], { encoding: 'utf8', stdio: 'pipe', timeout: 10000 }).trim();
  } catch (error) {
    return ((error.stdout || '') + ' ' + (error.stderr || '')).trim();
  }
}

async function settleDevice(what, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  let state = '';
  while (Date.now() < deadline) {
    state = adbState();
    if (state === 'device') return true;
    await wait(500);
  }
  log(`adb has not returned after ${what} (last state: ${state || 'nothing'})`);
  return false;
}

async function adbRetry(args, what, attempts = 6, fatal = true) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return adb(args);
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !TRANSIENT_ADB.test(error.message)) break;
      log(`${what}: adb failed (${error.message}); waiting for the device (${attempt}/${attempts})`);
      await settleDevice(what);
    }
  }
  if (fatal && !(await deviceLive())) throw new EmulatorLost(`${what}: the emulator stopped answering`);
  throw lastError;
}

/* Reads the PNG `screencap -p` returns. The smoke runs on a bare runner with no
   image library, and the package tree has no PNG dependency of its own, so the
   decoder is the few lines this job actually needs: 8-bit RGB/RGBA, no
   interlacing. */
function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('screencap did not return a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let depth = 0;
  let type = 0;
  const idat = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const name = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (name === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      type = data[9];
      if (data[12] !== 0) throw new Error('the screenshot is interlaced');
    } else if (name === 'IDAT') {
      idat.push(data);
    } else if (name === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (depth !== 8 || (type !== 6 && type !== 2)) {
    throw new Error(`unexpected screenshot format (bit depth ${depth}, colour type ${type})`);
  }

  const bpp = type === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const previous = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = previous ? previous[x] : 0;
      const upLeft = previous && x >= bpp ? previous[x - bpp] : 0;
      let predictor;
      if (filter === 0) predictor = 0;
      else if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const toLeft = Math.abs(estimate - left);
        const toUp = Math.abs(estimate - up);
        const toUpLeft = Math.abs(estimate - upLeft);
        predictor = toLeft <= toUp && toLeft <= toUpLeft ? left : toUp <= toUpLeft ? up : upLeft;
      } else throw new Error(`unknown PNG filter ${filter}`);
      row[x] = (line[x] + predictor) & 0xff;
    }
  }
  return { width, height, bpp, pixels };
}

/* The dominant colour of the band behind the system bars. The page paints
   those rows itself now, so this is page background where the layout has any
   (the status bar sits above the hub's header), and page content anywhere the
   scroller runs under a bar. Icons and the clock sit in those rows too, so take
   the mode rather than one pixel, and skip pure black (a rounded corner, a
   simulated cutout or a letterboxed row).

   Stay inside the bar itself. A status bar is about 24dp, a gesture bar 24dp
   and a 3-button bar 48dp; on a 640dp-tall screen that is 1.5-7.5% of the
   height. A wider window ran past the bar on a tall screen and sampled page
   content, which is not the band this assertion is about. */
function stripColour(png, edge) {
  const from = edge === 'top' ? Math.round(png.height * 0.006) : Math.round(png.height * 0.975);
  const to = edge === 'top' ? Math.round(png.height * 0.038) : Math.round(png.height * 0.994);
  const counts = new Map();
  for (let y = from; y < to; y += 2) {
    for (let x = 0; x < png.width; x += 8) {
      const at = y * png.width * png.bpp + x * png.bpp;
      const r = png.pixels[at];
      const g = png.pixels[at + 1];
      const b = png.pixels[at + 2];
      if (r === 0 && g === 0 && b === 0) continue;
      const key = (r << 16) | (g << 8) | b;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let best = null;
  let seen = 0;
  for (const [key, count] of counts) {
    if (count > seen) {
      best = key;
      seen = count;
    }
  }
  return best === null ? null : `#${best.toString(16).padStart(6, '0')}`;
}

async function readStrip() {
  if (!(await deviceLive())) throw new EmulatorLost('reading the window strip: the emulator stopped answering');
  await requireAppOnScreen('reading the window strip');
  const quiet = await evaluate(QUIET_BAND, true);
  if (quiet) throw new Error(quiet);
  try {
    const started = Date.now();
    const png = decodePng(adbBuffer(['exec-out', 'screencap', '-p']));
    const took = Date.now() - started;
    if (!(await deviceLive())) throw new EmulatorLost('reading the window strip: the emulator stopped answering');
    // A screencap that takes tens of seconds is the compositor stalling; the
    // frame it returned is not a fresh paint, so it must not count as evidence.
    if (took > 12000) throw new Error(`the screenshot took ${Math.round(took / 1000)}s, so it is stale`);
    return { top: stripColour(png, 'top'), bottom: stripColour(png, 'bottom') };
  } finally {
    try { await evaluate(RESTORE_BAND, true); } catch (error) { /* the page went away; the next attach re-reads it */ }
  }
}

/* The page surface the WebView actually paints, read from the device. The
   hub's left margin is page background only — no card, tile or scrim reaches
   it — so the dominant colour down that column is what the compositor has on
   screen for `--page`. A stale layer keeps this on the previous appearance's
   colour while every control already shows the new one. */
async function readPageSurface() {
  if (!(await deviceLive())) throw new EmulatorLost('reading the page surface: the emulator stopped answering');
  await requireAppOnScreen('reading the page surface');
  const started = Date.now();
  const png = decodePng(adbBuffer(['exec-out', 'screencap', '-p']));
  const took = Date.now() - started;
  if (!(await deviceLive())) throw new EmulatorLost('reading the page surface: the emulator stopped answering');
  if (took > 12000) throw new Error(`the screenshot took ${Math.round(took / 1000)}s, so it is stale`);
  const from = Math.round(png.width * 0.004);
  const to = Math.round(png.width * 0.018);
  const top = Math.round(png.height * 0.2);
  const bottom = Math.round(png.height * 0.95);
  const counts = new Map();
  for (let y = top; y < bottom; y++) {
    for (let x = from; x < to; x++) {
      const at = y * png.width * png.bpp + x * png.bpp;
      const key = (png.pixels[at] << 16) | (png.pixels[at + 1] << 8) | png.pixels[at + 2];
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  let best = null;
  let seen = 0;
  for (const [key, count] of counts) {
    if (count > seen) {
      best = key;
      seen = count;
    }
  }
  return best === null ? null : `#${best.toString(16).padStart(6, '0')}`;
}

/* The display size in CSS pixels: `wm size` reports device pixels and `wm
   density` the density, so a page that fills the window reports size ÷
   (density / 160). Both answers can carry an override line, which is the one in
   force, so take the last value in each. */
function screenCssSize() {
  const sizeText = adbSafe(['shell', 'wm', 'size']) || '';
  const densityText = adbSafe(['shell', 'wm', 'density']) || '';
  const sizes = [...sizeText.matchAll(/(\d+)x(\d+)/g)];
  const densities = [...densityText.matchAll(/(\d+)/g)];
  if (!sizes.length || !densities.length) return null;
  const size = sizes[sizes.length - 1];
  const scale = Number(densities[densities.length - 1][1]) / 160;
  if (!(scale > 0)) return null;
  return {
    width: Math.round(Number(size[1]) / scale),
    height: Math.round(Number(size[2]) / scale)
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Waits for the status-bar band to show the page colour. A configuration change
   makes Android rewrite the drawable from the theme's resource, and the shell
   reports the page colour back over the bridge, so this waits rather than
   sleeps. Only the top edge is judged: the page paints under the navigation bar
   as well, so its bottom rows are whatever the scroller has there, and the
   geometry check is what proves the page reaches that edge. A stale band never
   matches and reports what it kept showing. The colour comparison is exact
   because the sample is taken with the decorative band lifted; see QUIET_BAND. */
function stripOnPage(seen, expected) {
  return Boolean(seen) && seen.top === expected;
}

/* The band is decoration, so it is lifted for the reading. The strip is the
   native bar sitting on the page: what this check is about is that colour, not
   the blur over it, and a ramp can only ever make the reading a step or two
   less exact. The hub also goes back to the top for the sample, so the page —
   not a card that has scrolled under the bar — is what the bar is painted on.
   Both are restored straight after, two frames into the paint each way. */
const QUIET_BAND = "(() => {"
  + " const id = 'blur-probe-quiet';"
  + " if (!document.getElementById(id)) {"
  + "   const style = document.createElement('style');"
  + "   style.id = id;"
  + "   style.textContent = '.edge-glass{display:none!important}';"
  + "   document.head.appendChild(style);"
  + " }"
  + " const hub = document.getElementById('hub');"
  + " if (hub) { window.__blurProbeScroll = hub.scrollTop; hub.scrollTop = 0; }"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";
const RESTORE_BAND = "(() => {"
  + " const style = document.getElementById('blur-probe-quiet');"
  + " if (style) style.remove();"
  + " const hub = document.getElementById('hub');"
  + " if (hub && typeof window.__blurProbeScroll === 'number') hub.scrollTop = window.__blurProbeScroll;"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";

/* Same band lifted, same scroll position: the pair used to compare what the
   band does to the content under the bar. */
const HIDE_BAND = "(() => {"
  + " const id = 'blur-probe-quiet';"
  + " if (!document.getElementById(id)) {"
  + "   const style = document.createElement('style');"
  + "   style.id = id;"
  + "   style.textContent = '.edge-glass{display:none!important}';"
  + "   document.head.appendChild(style);"
  + " }"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";
const SHOW_BAND = "(() => {"
  + " const style = document.getElementById('blur-probe-quiet');"
  + " if (style) style.remove();"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";

/* The veil is lifted on its own, leaving the three blur passes in place. Both
   take detail away, and the veil's own job is a colour one, so the ramp is
   measured with the veil out of the frame and the veil by the colour it adds.
   The band comes back at the same time: in two evaluations, a compositor that
   is behind can present the band with its veil first — a state the probe never
   measures — and the settle below would lock onto it. */
const SHOW_BLUR_BAND = "(() => {"
  + " const quiet = document.getElementById('blur-probe-quiet');"
  + " if (quiet) quiet.remove();"
  + " const id = 'blur-probe-noveil';"
  + " if (!document.getElementById(id)) {"
  + "   const style = document.createElement('style');"
  + "   style.id = id;"
  + "   style.textContent = '.edge-glass::after{display:none!important}';"
  + "   document.head.appendChild(style);"
  + " }"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";
const SHOW_VEIL = "(() => {"
  + " const style = document.getElementById('blur-probe-noveil');"
  + " if (style) style.remove();"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";

/* The painted path, switched on through the same class the shell's own lite
   mode sets. It is a class and not a media emulation on purpose: a phone
   without backdrop-filter takes exactly these declarations, and this is the
   only way to make a WebView that has the filter paint the fallback. */
const LITE_BAND = "(() => {"
  + " document.documentElement.classList.add('perf-lite');"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";
const UNLITE_BAND = "(() => {"
  + " document.documentElement.classList.remove('perf-lite');"
  + " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(''))));"
  + "})()";

/* One call that puts the page back the way the probe found it, whatever state
   the measurement stopped in: both probe stylesheets removed, the lite class
   off, the hub where it was scrolled to. A failure here is the page going away,
   and the next attach re-reads it. */
const RESTORE_PROBE = "(() => {"
  + " for (const id of ['blur-probe-quiet', 'blur-probe-noveil']) {"
  + "   const style = document.getElementById(id);"
  + "   if (style) style.remove();"
  + " }"
  + " document.documentElement.classList.remove('perf-lite');"
  + " const hub = document.getElementById('hub');"
  + " if (hub && typeof window.__bandProbeScroll === 'number') hub.scrollTop = window.__bandProbeScroll;"
  + " return ''; })()";

/* How much detail the strip carries: the share of neighbouring samples whose
   brightness jumps. Blurred content has soft transitions, so the share drops;
   a band that paints nothing leaves it untouched, and one that paints a flat
   fill takes it to zero. */
function stripDetail(png) {
  // Neighbouring pixels, not sampled ones: a working band smears the fine edges
  // the bar sits over, and a pixel step wide enough to look "reasonable" is
  // wide enough for a blurred frame to still match its neighbour. The window is
  // the rows the bar itself covers, so the sharp rows just below it cannot
  // dilute the comparison.
  const from = Math.round(png.height * 0.006);
  const to = Math.round(png.height * 0.026);
  let edges = 0;
  let pairs = 0;
  let total = 0;
  let samples = 0;
  for (let y = from; y < to; y += 1) {
    let previous = null;
    for (let x = 0; x < png.width; x += 1) {
      const at = y * png.width * png.bpp + x * png.bpp;
      const lum = png.pixels[at] * 0.299 + png.pixels[at + 1] * 0.587 + png.pixels[at + 2] * 0.114;
      total += lum;
      samples += 1;
      if (previous !== null) {
        pairs += 1;
        if (Math.abs(lum - previous) > 8) edges += 1;
      }
      previous = lum;
    }
  }
  return { detail: pairs ? edges / pairs : 0, mean: samples ? total / samples : 0 };
}

/* How much of the strip's own detail a working band has to take away. The
   comparison is against the dead band measured in the same frame, so this is a
   share of what is actually there, not a number fitted to one run: a band that
   paints nothing reads identically to the lifted control and scores 0. */
const BAND_DETAIL_SHARE = 0.25;
/* Below this the strip is plain page rather than content, so there is nothing
   to blur and the sample walks to the next scroll position instead. */
const BAND_MIN_CONTENT = 0.01;
const BAND_SAMPLES = 3;

/* The ramp is judged on its two ends rather than on a mid-band grey scale: the
   frost end has to lose most of its detail, and the content end may lose only a
   quarter of what the frost end lost. */
const BAND_RAMP_SHARE = 0.4;
const BAND_RAMP_CONTENT_SHARE = 0.25;
/* Below this a slice is plain page: there is no ramp to read across it and no
   veil colour to shift, so the sample walks on to the next scroll position. */
const BAND_MIN_EDGE_CONTENT = 0.05;
/* How far from the page colour the content under the system bar has to be, in
   0-255 levels per channel, for the scrim to have something to cover and the
   veil something to pull. Below it the sample is page on page, and a surface
   painted over page is indistinguishable from no surface at all. */
const BAND_MIN_BAR_CONTENT = 40;
const BAND_MIN_VEIL_CONTENT = 20;
/* The veil has to pull the frost end at least this share of the way to the page
   (never less than `BAND_VEIL_FLOOR` levels), and must leave the content end
   alone: more than `BAND_VEIL_EDGE_SHARE` of that pull arriving there would mean
   the veil is a flat wash instead of a falloff. */
const BAND_VEIL_SHARE = 0.08;
const BAND_VEIL_FLOOR = 2.5;
const BAND_VEIL_EDGE_SHARE = 0.35;
/* Under the bar the scrim is opaque, so those rows may keep at most
   `BAND_SCRIM_COVER` of the distance the content behind them had from the page
   (`BAND_MIN_BAR_CONTENT` guarantees that distance is worth measuring). */
const BAND_SCRIM_COVER = 0.3;
/* A state switch is judged on the paint it produces, not on the frame a
   screencap happens to land in: a class change updates computed style at once,
   but the compositor can present it several frames later, and a slow boot
   stretches that lag past a batch of screencaps. One batch read the glass
   band's veil as the painted fallback: 32.2 levels from the page under the bar,
   with the fill already reported as the lite page colour. Consecutive reads
   count as the same paint within these tolerances, and a switch has landed when
   a slice moves by more than `BAND_SETTLE_CHANGE` levels from the state it
   replaced. Three reads, not two: the stale batch this replaces was stale in
   every shot it took, so one agreeing pair would not have ruled it out. They
   decide when a state is sampled, never how it is judged: every threshold above
   stays as it was. */
const BAND_SETTLE_READS = 3;
const BAND_SETTLE_MS = 30000;
const BAND_SETTLE_COLOUR = 3;
const BAND_SETTLE_DETAIL = 0.02;
const BAND_SETTLE_CHANGE = 2;

/* One slice of the band, read from the middle half of its width. The clock and
   the battery are constant edges in the outer columns, and a constant is not
   content: it would dilute a detail reading and a colour one alike, while
   sitting in every configuration the comparisons use. */
function sliceStats(png, from, to) {
  const left = Math.round(png.width * 0.25);
  const right = Math.round(png.width * 0.75);
  let edges = 0;
  let pairs = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  let samples = 0;
  for (let y = from; y < to; y += 1) {
    let previous = null;
    for (let x = left; x < right; x += 1) {
      const at = y * png.width * png.bpp + x * png.bpp;
      const r = png.pixels[at];
      const g = png.pixels[at + 1];
      const b = png.pixels[at + 2];
      red += r;
      green += g;
      blue += b;
      samples += 1;
      const lum = r * 0.299 + g * 0.587 + b * 0.114;
      if (previous !== null) {
        pairs += 1;
        if (Math.abs(lum - previous) > 8) edges += 1;
      }
      previous = lum;
    }
  }
  return {
    detail: pairs ? edges / pairs : 0,
    rgb: [red / samples, green / samples, blue / samples]
  };
}

/* Three windows on the band's own box, in the screenshot's pixels:

     rim     the outer 6% — the rows the system bar's own height sits on, where
             the deepest pass is fully opaque and the scrim is at its strongest;
     outer   the outer 35% — the frost end of the ramp;
     inner   the inner 30% — the content edge, where the ramp has landed.

The screenshot covers the whole display and the page fills the window, so the
scale between the band's CSS box and its pixels is the screenshot's height over
the viewport's. */
function bandSlices(png, band) {
  const scale = png.height / band.viewport;
  const top = Math.round(band.top * scale);
  const height = Math.max(1, Math.round(band.height * scale));
  const at = (from, to) => {
    const start = top + Math.round(height * from);
    const end = top + Math.round(height * to);
    return sliceStats(png, start, Math.max(start + 1, end));
  };
  return { rim: at(0, 0.06), outer: at(0, 0.35), inner: at(0.7, 1) };
}

/* `--page` as channels, from either the hex token the app ships or the rgb()
   form a computed style answers with. */
function colourOf(text) {
  const value = String(text || '').trim().toLowerCase();
  const rgb = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    return parts.length >= 3 ? parts.slice(0, 3) : null;
  }
  const hex = value.replace('#', '');
  const full = hex.length === 3 ? hex.split('').map((digit) => digit + digit).join('') : hex;
  if (!/^[0-9a-f]{6}$/.test(full)) return null;
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16));
}

const colourDistance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

async function captureStrip() {
  if (!(await deviceLive())) throw new EmulatorLost('reading the window strip: the emulator stopped answering');
  await requireAppOnScreen('reading the window strip');
  const started = Date.now();
  const png = decodePng(adbBuffer(['exec-out', 'screencap', '-p']));
  if (!(await deviceLive())) throw new EmulatorLost('reading the window strip: the emulator stopped answering');
  if (Date.now() - started > 12000) throw new Error('the screenshot took too long, so it is stale');
  return png;
}

const summarizeStrip = (rows) => {
  const detail = rows.reduce((sum, row) => sum + row.detail, 0) / rows.length;
  const mean = rows.reduce((sum, row) => sum + row.mean, 0) / rows.length;
  const detailSpread = Math.max(...rows.map((row) => row.detail)) - Math.min(...rows.map((row) => row.detail));
  const meanSpread = Math.max(...rows.map((row) => row.mean)) - Math.min(...rows.map((row) => row.mean));
  return { detail, mean, detailSpread, meanSpread };
};

/* At rest the band sits on the page, and a blur of the page looks like the page.
   Scrolled is where it has to work: content pushed under the bar has to arrive
   softened. The strip is read twice at the same scroll position — with the band
   lifted, which is exactly what a dead band would show, and with it in place —
   and the detail the band takes away is set against the detail the dead band
   keeps.

   So the gate is the dead band's own reading: `BAND_DETAIL_SHARE` of it, or four
   times the spread between repeated readings of the same frame when that is
   larger, and never less than a hundredth of the strip's neighbouring pixels. A dead band scores 0 whatever the share is, so no value of the share
   can let one through; the number is a sensitivity setting, not a fit.

   What this deliberately does not compare is brightness. The sample is a slice
   of the band, and a blur whose kernel reaches past the slice legitimately moves
   the slice's mean — 24 levels on the API 34 read, when the slice sat over a
   card edge. A flat fill is excluded by the path check instead: a band painting
   a surface is on the painted path, which is skipped and reported. */
const bandProblems = [];

async function bandSoftens(theme) {
  /* Which surface the band is running. `backdrop` is the blur; `painted` is the
     page-colour surface this app draws on a phone without backdrop-filter, with
     perf-lite or with reduced transparency, and a painted band is meant to have
     no detail of its own — measuring "softening" there would either pass a fill
     or fail a deliberate path. Anything else is reported, not assumed. */
  const path = await evaluate(
    "(() => { const band = document.querySelector('.edge-glass--top');" +
      " if (!band) return 'missing';" +
      " const background = getComputedStyle(band).backgroundColor;" +
      " const painted = background && background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent';" +
      " if (painted) return 'painted';" +
      " const spans = Array.from(band.querySelectorAll('span'));" +
      " const filtered = spans.filter((span) => {" +
      "   const style = getComputedStyle(span);" +
      "   const blur = style.webkitBackdropFilter || style.backdropFilter;" +
      "   return blur && blur !== 'none';" +
      " });" +
      " if (filtered.length) return 'backdrop';" +
      " const shown = spans.filter((span) => getComputedStyle(span).display !== 'none').length;" +
      " return shown ? 'unknown' : 'hidden'; })()"
  );
  /* This row exists to prove the band is the blur on a phone, so the device's
     own choice is what gets measured — nothing is switched on its behalf. The
     painted surface is what save-data or `?perf=lite` asks for, and it has no
     detail of its own to soften; the memory and core counts no longer take the
     band away, so landing there by default is a regression to report, not a
     path to work around. */
  const why = await evaluate(
    "(() => { const perf = window.MergePerf || {};" +
      " const conn = navigator.connection || {};" +
      " const supported = (window.CSS && CSS.supports && CSS.supports('backdrop-filter', 'blur(1px)')) ||" +
      "   (window.CSS && CSS.supports && CSS.supports('-webkit-backdrop-filter', 'blur(1px)'));" +
      " return 'why ' + (perf.why || 'absent') + ', deviceMemory ' + navigator.deviceMemory +" +
      " ', cores ' + navigator.hardwareConcurrency + ', saveData ' + (conn.saveData === true) +" +
      " ', backdrop-filter ' + Boolean(supported); })()"
  );
  if (path !== 'backdrop') {
    bandProblems.push(`the ${theme} band is on its ${path} path by default (${why})`);
    log(`the ${theme} band is on its ${path} path by default (${why}), so its softening is not measured`);
    console.log(
      `::notice title=Band measurements (${theme})::the band is on its ${path} path by default (${why}), ` +
        `so softening is not measured`
    );
    return;
  }
  if (bandEngineBlind()) {
    log(
      `the ${theme} band is not measured on Chromium ${webViewEngine}: this engine` +
        ' reports a masked backdrop-filter and paints none of it (engine limit, not a regression)'
    );
    console.log(
      `::notice title=Band measurements (${theme})::skipped on Chromium ${webViewEngine}:` +
        ' its masked backdrop-filter paints nothing, so the band cannot be measured on this engine'
    );
    return;
  }

  /* The band's box and the page colour it is measured against, read together so
     a slice can be placed on the screenshot without guessing at the bar
     heights, and so a palette that moved between the strip check and this one is
     caught rather than baked in. */
  const band = await evaluate(
    "(() => { const band = document.querySelector('.edge-glass--top');" +
      " if (!band) return 'the hub has no top band';" +
      " const rect = band.getBoundingClientRect();" +
      " return { top: rect.top, height: rect.height, viewport: innerHeight," +
      "   page: getComputedStyle(document.documentElement).getPropertyValue('--page').trim() }; })()"
  );
  if (typeof band === 'string') fail(band);
  const page = colourOf(band.page);
  if (!page) fail(`the ${theme} page colour '${band.page}' is not one the band's slices can be measured against`);
  if (!(band.height >= 8)) fail(`the ${theme} band has no height (${band.height}px), so its ramp cannot be read`);

  const saved = await evaluate(
    "(() => { const hub = document.getElementById('hub');" +
      " if (!hub) return 'the hub is not on screen';" +
      " window.__bandProbeScroll = hub.scrollTop;" +
      " return ''; })()"
  );
  if (saved) fail(saved);

  const scrollTo = async (fraction) => {
    const moved = await evaluate(
      "(() => { const hub = document.getElementById('hub');" +
        ` hub.scrollTop = Math.round(hub.clientHeight * ${fraction});` +
        " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done('')))); })()",
      true
    );
    if (moved) fail(moved);
    await wait(400);
  };

  const shot = async () => {
    const png = await captureStrip();
    return { strip: stripDetail(png), slices: bandSlices(png, band) };
  };
  const meanOf = (samples, pick) => samples.reduce((sum, sample) => sum + pick(sample), 0) / samples.length;
  const pull = (samples, slice) => meanOf(samples, (sample) => colourDistance(sample.slices[slice].rgb, page));
  const slices = ['rim', 'outer', 'inner'];
  const samePaint = (a, b) =>
    slices.every(
      (slice) =>
        colourDistance(a.slices[slice].rgb, b.slices[slice].rgb) <= BAND_SETTLE_COLOUR &&
        Math.abs(a.slices[slice].detail - b.slices[slice].detail) <= BAND_SETTLE_DETAIL
    );
  const repainted = (before, after) =>
    slices.some((slice) => colourDistance(before.slices[slice].rgb, after.slices[slice].rgb) > BAND_SETTLE_CHANGE);

  try {
    /* Walk the hub for a position where every reading has something to read. A
       ramp cannot be measured over plain page, and a scrim that covers nothing
       proves nothing, so the position needs content under the system bar itself
       as well as at both ends of the band. The strip's own content check still
       applies, so a position that satisfied the softening gate before is still
       the first one tried. */
    const scan = [];
    for (const fraction of [0.35, 0.55, 0.75, 1.15]) {
      await scrollTo(fraction);
      const hidden = await evaluate(HIDE_BAND, true);
      if (hidden) fail(hidden);
      const dead = await shot();
      scan.push({
        fraction,
        ...dead,
        barPull: colourDistance(dead.slices.rim.rgb, page),
        outerPull: colourDistance(dead.slices.outer.rgb, page)
      });
    }

    const ready = scan.find(
      (position) =>
        position.strip.detail >= BAND_MIN_CONTENT &&
        position.barPull >= BAND_MIN_BAR_CONTENT &&
        position.outerPull >= BAND_MIN_VEIL_CONTENT &&
        position.slices.outer.detail >= BAND_MIN_EDGE_CONTENT &&
        position.slices.inner.detail >= BAND_MIN_EDGE_CONTENT
    );
    if (!ready) {
      const fullest = scan.reduce((best, position) => (position.strip.detail > best.strip.detail ? position : best), scan[0]);
      fail(
        `no scroll position put content across the ${theme} band to measure its ramp, veil and fallback:` +
          ` the fullest was ${fullest.fraction} of the hub, with strip detail ${fullest.strip.detail.toFixed(4)},` +
          ` ${Math.round(fullest.barPull)} levels from the page under the bar,` +
          ` ${Math.round(fullest.outerPull)} at the frost end, and detail` +
          ` ${fullest.slices.outer.detail.toFixed(4)} there against ${fullest.slices.inner.detail.toFixed(4)} at the content edge`
      );
    }
    const { fraction } = ready;
    await scrollTo(fraction);

    /* Four readings at one scroll position, so they differ only in what the
       band is doing:

         dead    the band lifted — what a band that painted nothing would leave;
         blur    the band without its veil, so the ramp is judged on the blur
                 alone (the veil takes detail away too, which is its own gate);
         glass   the band as it ships;
         scrim   the painted fallback — the block a phone without
                 backdrop-filter, lite mode and Reduce Transparency all get. */
    const rounds = {};

    /* Read a state only once its own paint is on screen. The `before` reading is
       the settled state the switch replaced, so a frame that still shows it is
       rejected rather than counted: waiting can never turn a band that paints
       nothing into a pass, and the thresholds below still decide the result. */
    const settle = async (name, before) => {
      const started = Date.now();
      const reads = [];
      while (Date.now() - started < BAND_SETTLE_MS) {
        reads.push(await shot());
        if (reads.length >= BAND_SETTLE_READS) {
          const recent = reads.slice(-BAND_SETTLE_READS);
          const steady = recent.every((read) => samePaint(recent[0], read));
          if (steady && (!before || repainted(before, recent[0]))) {
            if (reads.length > BAND_SETTLE_READS) {
              console.log(
                `::notice title=Band settle (${theme})::the ${name} paint reached the screen after` +
                  ` ${reads.length} reads over ${Date.now() - started}ms; the earlier reads had not settled on it`
              );
            }
            return recent[recent.length - 1];
          }
        }
        await wait(250);
      }
      const last = reads[reads.length - 1];
      const prior = reads[reads.length - 2] || last;
      fail(
        `the ${theme} band's ${name} paint did not reach the screen within ${BAND_SETTLE_MS / 1000}s:` +
          ` the last reads were ${colourDistance(prior.slices.rim.rgb, page).toFixed(1)} and` +
          ` ${colourDistance(last.slices.rim.rgb, page).toFixed(1)} levels from the page under the bar,` +
          ` so the band may still be showing the state the switch replaced`
      );
    };
    const run = async (name, before) => {
      const samples = [await settle(name, before)];
      for (let sample = 1; sample < BAND_SAMPLES; sample += 1) samples.push(await shot());
      rounds[name] = samples;
    };

    // The scan left the band lifted, so this is the same frame a dead band shows.
    await run('dead');
    let step = await evaluate(SHOW_BLUR_BAND, true);
    if (step) fail(step);
    await run('blur', rounds.dead[rounds.dead.length - 1]);
    step = await evaluate(SHOW_VEIL, true);
    if (step) fail(step);
    await run('glass', rounds.blur[rounds.blur.length - 1]);
    step = await evaluate(LITE_BAND, true);
    if (step) fail(step);
    await run('scrim', rounds.glass[rounds.glass.length - 1]);

    /* What the painted path is made of while it is on, then what the band goes
       back to when it is off. The fallback is a switch, not a one-way state: a
       band that stays painted after lite mode ends would keep a phone's glass
       off for the rest of the session. */
    const painted = await evaluate(
      "(() => { const band = document.querySelector('.edge-glass--top');" +
        " const visible = Array.from(band.querySelectorAll('span')).filter((span) => getComputedStyle(span).display !== 'none');" +
        " return { background: getComputedStyle(band).backgroundColor, spans: visible.length }; })()"
    );
    step = await evaluate(UNLITE_BAND, true);
    if (step) fail(step);
    const restored = await evaluate(
      "(() => Array.from(document.querySelectorAll('.edge-glass--top span')).filter((span) => {" +
        "   const style = getComputedStyle(span);" +
        "   const blur = style.webkitBackdropFilter || style.backdropFilter;" +
        "   return style.display !== 'none' && blur && blur !== 'none'; }).length)()"
    );

    const deadBand = summarizeStrip(rounds.dead.map((sample) => sample.strip));
    const workingBand = summarizeStrip(rounds.glass.map((sample) => sample.strip));
    const noise = Math.max(deadBand.detailSpread, workingBand.detailSpread);
    const drop = deadBand.detail - workingBand.detail;
    // The absolute floor is what makes the share a sensitivity setting rather
    // than a loophole: with 0.01 in the maximum, no value of the share — not even
    // zero — can turn a dead band's zero drop into a pass.
    const need = Math.max(4 * noise, BAND_DETAIL_SHARE * deadBand.detail, 0.01);
    const meanShift = workingBand.mean - deadBand.mean;

    console.log(
      `::notice title=Band measurements (${theme})::` +
        `band path ${path} on the device's own choice (${why}); ` +
        `working band: detail ${workingBand.detail.toFixed(4)} at mean ${workingBand.mean.toFixed(1)}; ` +
        `dead band: detail ${deadBand.detail.toFixed(4)} at mean ${deadBand.mean.toFixed(1)}; ` +
        `drop ${drop.toFixed(4)} against a margin of ${need.toFixed(4)}` +
        ` (share ${(BAND_DETAIL_SHARE * deadBand.detail).toFixed(4)}, noise ${noise.toFixed(4)}), ` +
        `mean ${meanShift >= 0 ? '+' : ''}${meanShift.toFixed(1)}`
    );

    if (drop < need) {
      bandProblems.push(
        `the ${theme} band did not soften the content under the bar at ${fraction} of the hub:` +
          ` detail ${workingBand.detail.toFixed(4)} against the dead band's ${deadBand.detail.toFixed(4)}` +
          ` (a drop of ${drop.toFixed(4)}, needing ${need.toFixed(4)})`
      );
    }

    /* The ramp, on the blur alone: the frost end of the band has to lose most of
       its detail, and the content edge has to keep nearly all of its own. A
       single constant-radius pass would take detail away evenly and leave both
       ends alike; a ramp that fades out too early leaves the frost end sharp;
       one that never fades keeps the content edge soft. */
    const deadFrost = meanOf(rounds.dead, (sample) => sample.slices.outer.detail);
    const deadEdge = meanOf(rounds.dead, (sample) => sample.slices.inner.detail);
    const blurFrost = meanOf(rounds.blur, (sample) => sample.slices.outer.detail);
    const blurEdge = meanOf(rounds.blur, (sample) => sample.slices.inner.detail);
    const frostDrop = deadFrost - blurFrost;
    const edgeDrop = deadEdge - blurEdge;
    const frostNeed = BAND_RAMP_SHARE * deadFrost;
    const edgeAllowed = BAND_RAMP_CONTENT_SHARE * frostDrop;
    log(
      `the ${theme} blur ramp at ${fraction} of the hub: frost end ${blurFrost.toFixed(4)} against` +
        ` ${deadFrost.toFixed(4)} sharp (drop ${frostDrop.toFixed(4)}, needing ${frostNeed.toFixed(4)}),` +
        ` content edge ${blurEdge.toFixed(4)} against ${deadEdge.toFixed(4)}` +
        ` (drop ${edgeDrop.toFixed(4)}, allowed ${edgeAllowed.toFixed(4)})`
    );
    if (frostDrop < frostNeed) {
      bandProblems.push(
        `the ${theme} band's frost end did not soften at ${fraction} of the hub: detail ${blurFrost.toFixed(4)}` +
          ` against ${deadFrost.toFixed(4)} without the band (a drop of ${frostDrop.toFixed(4)}, needing ${frostNeed.toFixed(4)})`
      );
    }
    if (edgeDrop > edgeAllowed) {
      bandProblems.push(
        `the ${theme} band's ramp did not reach the content edge at ${fraction} of the hub:` +
          ` the edge lost ${edgeDrop.toFixed(4)} of detail (${blurEdge.toFixed(4)} against ${deadEdge.toFixed(4)}),` +
          ` more than ${edgeAllowed.toFixed(4)} of the frost end's ${frostDrop.toFixed(4)} drop`
      );
    }

    /* The veil, by the colour it adds: with the same blur behind it, the frost
       end has to move toward the page colour and the content edge has to stay
       where it is. A veil that paints nothing leaves both ends unmoved; one that
       is a flat wash moves both. */
    const veilOff = pull(rounds.blur, 'outer');
    const veilOn = pull(rounds.glass, 'outer');
    const veilEdgeOff = pull(rounds.blur, 'inner');
    const veilEdgeOn = pull(rounds.glass, 'inner');
    const veilGain = veilOff - veilOn;
    const veilNeed = Math.max(BAND_VEIL_FLOOR, BAND_VEIL_SHARE * veilOff);
    const veilEdgeGain = Math.abs(veilEdgeOn - veilEdgeOff);
    log(
      `the ${theme} veil at ${fraction} of the hub: frost end ${veilOn.toFixed(1)} levels from the page` +
        ` against ${veilOff.toFixed(1)} without it (a gain of ${veilGain.toFixed(1)}, needing ${veilNeed.toFixed(1)}),` +
        ` content edge moved ${veilEdgeGain.toFixed(1)}`
    );
    if (veilGain < veilNeed) {
      bandProblems.push(
        `the ${theme} band's veil did not pull the content under the bar toward the page at ${fraction} of the hub:` +
          ` ${veilOn.toFixed(1)} levels from it against ${veilOff.toFixed(1)} with the veil lifted` +
          ` (a gain of ${veilGain.toFixed(1)}, needing ${veilNeed.toFixed(1)})`
      );
    }
    if (veilEdgeGain > BAND_VEIL_EDGE_SHARE * Math.max(veilGain, 0)) {
      bandProblems.push(
        `the ${theme} band's veil is a flat wash rather than a falloff: the content edge at ${fraction} of the hub` +
          ` moved ${veilEdgeGain.toFixed(1)} levels, more than ${(BAND_VEIL_EDGE_SHARE * 100).toFixed(0)}% of the` +
          ` ${veilGain.toFixed(1)} the frost end moved`
      );
    }

    /* The painted fallback: the rows the system bar sits on have to read as the
       page colour and carry none of the content behind them, while the same rows
       with the band lifted show that content. */
    const scrimBar = pull(rounds.scrim, 'rim');
    const deadBar = pull(rounds.dead, 'rim');
    const scrimDetail = meanOf(rounds.scrim, (sample) => sample.slices.rim.detail);
    const deadDetail = meanOf(rounds.dead, (sample) => sample.slices.rim.detail);
    const paintedFill = colourOf(painted.background);
    log(
      `the ${theme} painted fallback at ${fraction} of the hub: ${scrimBar.toFixed(1)} levels from the page` +
        ` against ${deadBar.toFixed(1)} behind a lifted band, detail ${scrimDetail.toFixed(4)} against` +
        ` ${deadDetail.toFixed(4)}; fill ${painted.background}, ${painted.spans} visible span(s); after it ${restored} blur pass(es)`
    );
    if (!paintedFill || colourDistance(paintedFill, page) > 8) {
      bandProblems.push(
        `the ${theme} band's painted fallback is not the page colour: background ${painted.background}` +
          ` against --page ${band.page}`
      );
    }
    if (painted.spans !== 0) {
      bandProblems.push(
        `the ${theme} band's painted fallback left ${painted.spans} blur span(s) visible, so it is still compositing them`
      );
    }
    if (scrimBar > BAND_SCRIM_COVER * deadBar) {
      bandProblems.push(
        `the ${theme} band's painted fallback did not cover the content under the system bar at ${fraction} of the hub:` +
          ` ${scrimBar.toFixed(1)} levels from the page against ${deadBar.toFixed(1)} behind a lifted band`
      );
    }
    if (scrimDetail > 0.5 * deadDetail) {
      bandProblems.push(
        `the ${theme} band's painted fallback left ${scrimDetail.toFixed(4)} detail under the system bar, against` +
          ` ${deadDetail.toFixed(4)} with the band lifted`
      );
    }
    if (restored !== 3) {
      bandProblems.push(
        `the ${theme} band came back with ${restored} backdrop pass(es) after the painted fallback, not the ramp's three`
      );
    }

    console.log(
      `::notice title=Band ramp, veil and fallback (${theme})::` +
        `at ${fraction} of the hub: frost end ${blurFrost.toFixed(4)} against ${deadFrost.toFixed(4)} sharp,` +
        ` content edge ${blurEdge.toFixed(4)} against ${deadEdge.toFixed(4)};` +
        ` veil ${veilOn.toFixed(1)} levels from the page against ${veilOff.toFixed(1)} without it;` +
        ` painted fallback ${scrimBar.toFixed(1)} against ${deadBar.toFixed(1)} behind a lifted band,` +
        ` and ${restored} blur pass(es) back once it is off`
    );
  } finally {
    try {
      await evaluate(RESTORE_PROBE, true);
    } catch (error) {
      /* the next attach re-reads the page */
    }
  }
}


async function awaitStrip(expected, what, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let seen = null;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      seen = await readStrip();
      lastError = null;
    } catch (error) {
      lastError = error;
      // The app is not on screen: no frame below can be evidence about it, and
      // waiting out the deadline would only report the launcher's pixels.
      if (error instanceof AppRemoved) throw error;
      if (error instanceof EmulatorLost) {
        // Give a genuine adb reconnect a chance, then stop: without a guest
        // there is no paint to sample, and the last frame it produced is not
        // the app's fault.
        if (!(await settleDevice(what, 15000)) || !(await deviceLive())) throw error;
        continue;
      }
      // A screencap can land in the gap while adb reconnects after a rotation
      // or a UI-mode switch. Wait for the device and sample again; the strip
      // deadline still bounds the whole check.
      await settleDevice(what, 15000);
      continue;
    }
    if (stripOnPage(seen, expected)) return seen;
    await wait(600);
  }
  // Before calling a mismatch an app defect, take one more sample: the frame
  // the loop kept seeing may be the last one a dying emulator composed. This
  // read either shows the repair, or raises EmulatorLost, or confirms a live
  // device still painting the wrong colour.
  try {
    const final = await readStrip();
    if (stripOnPage(final, expected)) return final;
    seen = final;
    lastError = null;
  } catch (error) {
    if (error instanceof AppRemoved) throw error;
    lastError = error;
    if (error instanceof EmulatorLost) throw error;
  }
  fail(
    `${what}: expected the status-bar band on ${expected},` +
      ` got top ${seen && seen.top} bottom ${seen && seen.bottom}` +
      (lastError ? ` (the last read failed: ${lastError.message})` : '')
  );
}

/* Like `until`, but answers null instead of exiting when the deadline passes,
   so the launch can report a death with its recorded reason before giving up. */
async function waitFor(what, probe, timeoutMs = 60000, everyMs = 400) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return { value };
    } catch (error) {
      // A dead emulator is not a slow page: report it as such instead of
      // timing out as if the WebView never came up. A lost transport or a
      // refused devtools socket only counts as loss if the guest itself has
      // stopped answering, so a slow WebView still fails as a timeout.
      if (error instanceof EmulatorLost) throw error;
      // A removal is a decision with evidence attached, not a slow page: do not
      // sit out the rest of the window before reporting it.
      if (error instanceof AppRemoved) throw error;
      if (/device offline|no devices\/emulators found|device not found|connection reset|protocol fault|closed|fetch failed|ECONNREFUSED|ETIMEDOUT/i.test(error.message)) {
        if (!(await deviceLive())) throw new EmulatorLost(`${what}: the emulator stopped answering`);
      }
      last = error;
    }
    await wait(everyMs);
  }
  return { value: null, error: last };
}

async function until(what, probe, timeoutMs = 60000, everyMs = 400) {
  const { value, error } = await waitFor(what, probe, timeoutMs, everyMs);
  if (value) return value;
  fail(`timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${what}${error ? `: ${error.message}` : ''}`);
}

/* What the page says it is showing. A strip stuck on the previous page colour
   is not the only way the palette check fails: a palette that reverted to the
   one before it leaves the strip correctly on the old colour, which reads
   exactly like a stale strip. Run #163 failed that way, and the artifact had to
   be read by hand to find that the app had gone back to "Warm" while the check
   blamed the window strip. Ask the page for its palette and resolved page
   colour, so a failure of either kind names itself. */
function appearanceState() {
  return evaluate(
    "(() => { const root = document.documentElement;" +
      " const page = getComputedStyle(root).getPropertyValue('--page').trim().toLowerCase();" +
      " return { palette: window.MergeTheme && window.MergeTheme.palette ? window.MergeTheme.palette() : null," +
      " page, theme: root.dataset.theme || '' }; })()"
  );
}

function describeAppearance(state) {
  if (!state) return 'the app state was not readable';
  return (
    `the app is on ${state.palette || 'no palette'} with --page ${state.page || 'unset'}` +
    ` and the ${state.theme || 'unknown'} theme`
  );
}

/* The appearance after the phone's day/night setting moved, from the two layers
   that decide it: the page's own resolved theme (with the preference it asked
   the shell for) and the WebView's prefers-color-scheme, which WebView derives
   from the activity theme's isLightTheme. A Light appearance holds in both, and
   each one failing says something different — the page followed the system, or
   the shell's theme did not. Android delivers the switch on its own schedule, so
   a single sample at a fixed delay cannot tell a page still repainting from an
   app that followed the system: poll, and only a state still dark at the
   deadline fails. */
function heldAppearance() {
  return evaluate(
    "(() => { const root = document.documentElement; let preference = '';" +
      " try { preference = localStorage.getItem('merge2048.theme') || ''; } catch (err) {}" +
      " return { scheme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'," +
      " theme: root.dataset.theme || '', preference: preference," +
      " page: getComputedStyle(root).getPropertyValue('--page').trim().toLowerCase() }; })()"
  );
}

async function untilHeldLight() {
  const deadline = Date.now() + 15000;
  let seen = await heldAppearance();
  while ((seen.theme !== 'light' || seen.scheme === 'dark') && Date.now() < deadline) {
    await wait(500);
    seen = await heldAppearance();
  }
  const stored = `, and the page's stored preference is ${seen.preference || 'unset'}`;
  if (seen.theme !== 'light') {
    fail(
      `the app followed the system into dark while its own appearance was Light: the page is on the` +
        ` ${seen.theme || 'unknown'} theme with --page ${seen.page || 'unset'} after 15s${stored}`
    );
  }
  if (seen.scheme === 'dark') {
    fail(
      "the WebView's prefers-color-scheme followed the system into dark while the app stayed on the" +
        ` light page (--page ${seen.page || 'unset'} after 15s${stored}): WebView reads that scheme` +
        " from the activity theme, so the shell's own theme did not hold"
    );
  }
  return seen;
}

function attach(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url.replace('://localhost', '://127.0.0.1'));
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) {
        try { socket.close(); } catch (ignored) {}
        reject(error);
      } else {
        resolve(socket);
      }
    };
    socket.addEventListener('open', () => finish(null), { once: true });
    socket.addEventListener(
      'error',
      () => finish(new Error('could not attach to the WebView devtools socket')),
      { once: true }
    );
    // A target replaced while the page is starting can close its socket without
    // ever firing `error`. Left unhandled, that promise never settles: Node then
    // empties its event loop with a top-level await outstanding and exits 13
    // with no reason attached. Treat the close as a failed attach so the retry
    // and host-loss paths above can see it.
    socket.addEventListener(
      'close',
      () => finish(new Error('the WebView devtools socket closed before it attached')),
      { once: true }
    );
  });
}

function session(socket) {
  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch (error) {
      return;
    }
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error.message));
    else entry.resolve(message.result);
  });

  // A cold-starting WebView can be torn down and recreated while the script is
  // waiting on it. Without this, a pending evaluate never settles and Node
  // empties the event loop with a top-level await outstanding (exit 13).
  socket.addEventListener('close', () => {
    for (const entry of pending.values()) entry.reject(new Error('the WebView devtools socket closed'));
    pending.clear();
  });

  // A WebView whose renderer has stopped answering (a startup ANR) never
  // settles a pending evaluate, which used to stall the whole job. Bound every
  // call so the launch's home-ready wait fails with a reason instead.
  const evaluate = async (expression, awaitPromise = false, timeoutMs = 20000) => {
    const id = nextId++;
    const answer = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`the WebView did not answer within ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); }
      });
    });
    socket.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true, awaitPromise }
    }));
    const result = await answer;
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
      throw new Error(description || result.exceptionDetails.text || 'the expression threw');
    }
    return result.result.value;
  };

  return { evaluate };
}

let currentSession = null;

function appPid() {
  try {
    return adb(['shell', 'pidof', PACKAGE], 15000);
  } catch (error) {
    return '';
  }
}

function adbSafe(args) {
  try {
    return adb(args, 20000);
  } catch (error) {
    return '';
  }
}

/* Whether the app's own window is what the screen shows. Read from the
   platform, not the WebView: after the process is killed its devtools socket is
   gone, while a pixel sample would carry on reading the launcher underneath. */
function appOnScreen() {
  const pid = appPid();
  if (!pid) return { on: false, why: 'its process is gone' };
  const activities = adbSafe(['shell', 'dumpsys', 'activity', 'activities']);
  if (!/(?:mResumedActivity|topResumedActivity)[^\n]*io\.github\.moh23rd\.sixfold/.test(activities)) {
    return { on: false, why: 'it is not the resumed activity' };
  }
  return { on: true, pid };
}

/* The platform's account of why the app is no longer on screen. The reading of
   those buffers lives in scripts/lib/app-removal.mjs so its fixtures can hold
   the retry decision to the records a real removal left behind; only a platform
   kill (a dying provider, memory pressure) may be repeated, never a crash. */
function removalEvidence() {
  return classifyRemoval({
    crashText: adbSafe(['logcat', '-d', '-b', 'crash'], 30000),
    eventsText: adbSafe(['logcat', '-d', '-b', 'events'], 30000),
    mainText: adbSafe(['logcat', '-d', '-t', '4000']),
    packageName: PACKAGE
  });
}

let appConfirmed = false;

/* A pixel sample is evidence only while the app is the window on screen. The
   launch samples nothing before home-ready, so the guard starts there. */
async function requireAppOnScreen(what) {
  if (!appConfirmed) return;
  const state = appOnScreen();
  if (!state.on) throw new AppRemoved(`the app left the screen while ${what} (${state.why})`, removalEvidence());
}

/* Why the process disappeared. A launch that dies before it paints leaves
   nothing behind but a missing pid, so the log used to say only that the app
   was gone while the emulator was fine — enough to relaunch, not enough to know
   what happened. Android keeps crashes in a buffer of their own, and the events
   buffer names the reason the platform killed a process ("bg anr", "low
   memory", ...). Read both and report them where the death is noticed. */
async function processDeathReport(pid = '') {
  // Read the whole events ring and the crash buffer, not a tail of either; the
  // text side of the report lives in scripts/lib/death-report.mjs so its
  // fixtures can hold it to what a real dying launch left behind.
  return parseDeathReport({
    crashText: adbSafe(['logcat', '-d', '-b', 'crash']),
    eventsText: adbSafe(['logcat', '-d', '-b', 'events'], 30000),
    packageName: PACKAGE,
    pid
  });
}

/* The platform's own account of a stalled launch: the ANR dump of the app's
   threads. The events buffer records only that input timed out; the dump names
   the thread that stopped answering and what it was waiting on. Android keeps
   the dumps in /data/anr, which a release adbd cannot read, so ask adbd for
   root first and say when the build refuses. The smoke's system images are
   userdebug, so CI gets the dump. */
async function anrTraceReport() {
  const root = adbSafe(['root'], 20000);
  if (/cannot run as root/i.test(root)) return ['anr: adbd cannot run as root, so no trace was readable'];
  // Switching adbd to root restarts it; the device is briefly away.
  await settleDevice('reading the last ANR trace', 15000);

  const newest = adbSafe(['shell', 'ls', '-t', '/data/anr'], 20000)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^ls:/.test(line))[0];
  if (!newest) return ['anr: no trace was readable from /data/anr'];

  const text = adbSafe(['exec-out', 'cat', `/data/anr/${newest}`], 30000);
  if (!text) return [`anr: /data/anr/${newest} could not be read`];

  return anrTraceLines(text, newest, PACKAGE);
}

/* Starts the activity and points the devtools port at its WebView. A cold
   boot can start the process and then lose the WebView before it exposes the
   socket (adbd keeps refusing `webview_devtools_remote_<pid>` and the launcher
   is left on screen), so the launch has to be repeatable. */
/* The launcher's long-press shortcuts start the activity with an extra, not a
   URL. `am start` with the same action and extra is the launch the launcher
   performs, so the smoke drives the real path instead of calling the plugin. */
function startActivity(action = '') {
  const args = ['shell', 'am', 'start', '-n', ACTIVITY];
  if (action) args.push('-a', 'android.intent.action.VIEW', '-e', 'sixfold.action', action);
  const started = adb(args);
  if (/^Error/im.test(started) || /does not exist/i.test(started)) {
    fail(`the activity did not start${action ? ` for the ${action} shortcut` : ''}: ${started}`);
  }
  return started;
}

/* A fresh install is not finished when `adb install` returns: the platform still
   has to tell the app about the package change. A process that starts inside
   that window is handed an updated ApplicationInfo, ActivityThread answers by
   bumping Configuration.assetsSeq, and the platform relaunches the activity for
   it (am_relaunch_resume_activity). That difference is CONFIG_ASSETS_PATHS,
   which AOSP keeps hidden because an app cannot declare it in
   android:configChanges — no manifest or theme choice prevents that recreate, so
   the launch has to stop racing the installer. Wait until the package's own
   broadcast traffic has gone quiet; the launch under test then behaves like the
   one a returning player makes. */
async function settleInstall() {
  const QUIET_MS = 3000;
  const LIMIT_MS = 30000;
  const started = Date.now();
  const ownPackage = PACKAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const traffic = new RegExp(`PACKAGE_(ADDED|CHANGED|REPLACED)[^\\n]*${ownPackage}`);
  /* The newest matching timestamp, not a count: the ring keeps rotating while
     the boot is still busy, so lines leave the tail and a count would read as
     traffic forever. Only a newer broadcast means the install is still being
     delivered. */
  const newestTraffic = () => {
    const dump = adbSafe(['shell', 'logcat', '-d', '-v', 'epoch', '-t', '3000'], 20000);
    let newest = 0;
    for (const line of dump.split('\n')) {
      if (!traffic.test(line)) continue;
      const stamp = Number(line.slice(0, line.indexOf(' ')));
      if (Number.isFinite(stamp) && stamp > newest) newest = stamp;
    }
    return newest;
  };
  let newest = newestTraffic();
  let quietSince = Date.now();
  while (Date.now() - started < LIMIT_MS) {
    await wait(500);
    const current = newestTraffic();
    if (current > newest) {
      newest = current;
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= QUIET_MS) {
      log(`the install's package broadcasts settled after ${Date.now() - started}ms`);
      return;
    }
  }
  log('the install was still broadcasting after 30s; launching anyway');
}

async function launchApp(action = '') {
  adb(['shell', 'am', 'force-stop', PACKAGE]);
  startActivity(action);
  // A launch can die before `pidof` ever sees it. That is still a death, so
  // report what the platform recorded instead of only the timeout.
  const launched = await waitFor('the app process', appPid, 45000, 300);
  if (!launched.value) {
    const report = await processDeathReport();
    for (const line of report) log(line);
    const trace = await anrTraceReport();
    for (const line of trace) log(line);
    // A process killed by a dying provider can be gone before the first pidof:
    // report that as the platform's removal, not as a launch that never started.
    if (!appPid()) {
      const evidence = removalEvidence();
      if (evidence.external && !evidence.crashed) {
        throw new AppRemoved('the app was removed before its process could be seen', evidence);
      }
    }
    fail(`the app process did not start: ${describeDeath(report, trace)}`);
  }
  const pid = launched.value;
  log(`running as pid ${pid}`);
  if (forwarded) {
    try {
      adb(['forward', '--remove', `tcp:${PORT}`]);
    } catch (error) {
      // A forward that is already gone is the state we want.
    }
  }
  adb(['forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`]);
  forwarded = true;
  return pid;
}

async function processIsGone() {
  if (appPid()) return false;
  // One empty pidof can be an adb hiccup; two 300ms apart on a live device is
  // the process being gone.
  await wait(300);
  return !appPid();
}

/* A page is only the launched app while its own native bridge still answers.
   A cold start on the API 26 image can create the activity twice: the first
   instance is destroyed about a second after it resumes, while its page keeps
   answering devtools evaluations and every plugin call it makes is dropped by
   the plugin thread that went away with that bridge. Attaching to it turned a
   healthy launch into a sixty-second wait for a paint callback the page could
   never request (the two failed API 26 attempts of run #261 did exactly that).
   The App plugin's own getInfo() is the probe: only a live bridge runs the
   method and answers with the app's id, and it changes no app state. The probe
   asks until the bridge answers instead of asking once: the devtools target
   appears while the page is still booting its bridge, and the plugin object
   exists a moment before the native side answers it, so a single call at the
   wrong instant made every cold start spend a reattach on a page that would
   have answered a moment later.

   Silence is not proof of death, though. A page that is still booting on a
   loaded guest answers nothing for as long as its renderer is busy: on the API
   33 row's shortcut launch the page stayed quiet through the whole ten-second
   budget and then ran the app's own plugin call, so treating silence as a dead
   bridge failed a healthy launch. Only a refusal is a dead bridge; a silent page
   is attached to anyway (see chooseUnprovenPage) and the paint proof decides. */
/* One call per evaluation, and the waiting happens in the harness. A page-side
   retry loop cannot do it: the first calls land before the page has finished
   booting its bridge, the promise they return never settles, and a pending
   evaluation on this WebView never runs its own timers — so the loop sat until
   the evaluation timed out and every cold start looked like a dead page. Each
   attempt here is a fresh evaluation, and the first one that comes back wins. */
const BRIDGE_PROBE =
  "(() => { const cap = window.Capacitor;" +
  " const app = cap && cap.Plugins && cap.Plugins.App;" +
  " if (!app || typeof app.getInfo !== 'function') return 'no-plugin';" +
  ' try {' +
  '   const call = app.getInfo();' +
  "   if (!call || typeof call.then !== 'function') return 'no-promise';" +
  '   return call.then(function (info) {' +
  "     return info && typeof info === 'object' && (info.id || info.name || info.build) ? 'ok' : 'empty';" +
  "   }, function () { return 'refused'; });" +
  " } catch (error) { return 'refused'; } })()";

const BRIDGE_PROBE_TIMEOUT = 3000;
/* Target id -> when its probe first went unanswered. A page that has already
   spent its budget is asked again briefly, so a reattach does not start from
   zero on a page the harness has been waiting on. */
const silentPages = new Map();

async function bridgeAnswers(bound) {
  const id = String(bound.target.id || bound.target.url || 'page');
  const budget = silentPages.has(id) ? BRIDGE_REPROBE_BUDGET : BRIDGE_PROBE_BUDGET;
  const deadline = Date.now() + budget;
  let sawPlugin = false;
  for (;;) {
    let answer = null;
    try {
      answer = await bound.evaluate(BRIDGE_PROBE, true, BRIDGE_PROBE_TIMEOUT);
    } catch (error) {
      // A dead emulator is not a dead page: let the host-loss path see it. Any
      // other failure is a call that never came back, which on a starved guest
      // is a renderer still booting its page.
      if (error instanceof EmulatorLost) throw error;
    }
    // Any answer means the native side ran a plugin method.
    if (answer === 'ok' || answer === 'empty') {
      silentPages.delete(id);
      return 'alive';
    }
    // A refusal is the page's bridge saying no: that bridge is gone.
    if (answer === 'refused') {
      silentPages.delete(id);
      return 'gone';
    }
    if (answer === 'no-plugin' || answer === 'no-promise') sawPlugin = true;
    if (Date.now() >= deadline) {
      if (!sawPlugin && !silentPages.has(id)) silentPages.set(id, Date.now());
      return sawPlugin ? 'starting' : 'unanswered';
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

async function connectToWebView() {
  // Report this attempt's first listing even when it matches the previous one,
  // so a retry always says what it saw instead of only logging changes.
  lastListing = '';
  // The reattach path is called from a probe that must be able to time out, so
  // a missing target throws instead of ending the process.
  const found = await waitFor(
    'the WebView devtools target',
    async () => {
      // Asked before the listing: once the process is gone the forward's socket
      // is gone too, and the listing throws instead of returning nothing. A
      // killed launch never produces a target, and waiting out the rest of the
      // 45 seconds pushes the platform's kill record out of the log tail the
      // failure is classified from (the API 33 row did exactly that). Stop as
      // soon as the process is gone, while the record is still fresh.
      if (await processIsGone()) {
        throw new AppRemoved('the app process went away while the WebView was attaching', removalEvidence());
      }
      return devtoolsTargets();
    },
    45000
  );
  if (!found.value) {
    const live = await deviceLive();
    throw new Error(
      `the WebView devtools target did not appear (app pid ${appPid() || 'gone'},` +
        ` emulator ${live ? 'alive' : 'not answering'})` +
        (found.error ? `: ${found.error.message}` : '')
    );
  }
  // A replaced activity can leave its old WebView exposed for a moment. Both
  // pages answer evaluations, so choose by what the player can actually see
  // rather than by whichever socket answered first. Prefer the newest visible,
  // focused page, and wait if the only target is the hidden page.
  const opened = [];
  let lastError = null;
  for (const target of found.value.slice().reverse()) {
    let socket;
    try {
      socket = await attach(target.webSocketDebuggerUrl);
      const bound = { socket, target, closed: false, evaluate: session(socket).evaluate };
      socket.addEventListener('close', () => { bound.closed = true; });
      const state = await bound.evaluate(
        "(() => ({ visible: document.visibilityState, focused: document.hasFocus()," +
          " origin: performance.timeOrigin || 0 }))()",
        false,
        20000
      );
      const seen = state || {};
      bound.visible = seen.visible;
      bound.focused = Boolean(seen.focused);
      bound.origin = seen.origin || 0;
      bound.bridge = await bridgeAnswers(bound);
      opened.push(bound);
    } catch (error) {
      lastError = error;
      if (socket) socket.close();
    }
  }
  if (!opened.length) {
    throw lastError || new Error('could not attach to the WebView devtools socket');
  }
  for (const bound of opened) {
    if (bound.bridge !== 'alive') {
      log(`the WebView page at ${bound.target.url} has not answered its native bridge (${bound.bridge})`);
    }
  }
  // A page that answered goes first. A silent one is not a proven-dead one, so
  // it is attached to rather than failed: the paint proof is the assertion, and
  // a probe that could not get an answer in time must not decide the launch.
  const chosen = chooseLivePage(opened) || chooseUnprovenPage(opened);
  if (!chosen) {
    for (const bound of opened) bound.socket.close();
    if (opened.every((bound) => bound.bridge === 'gone')) {
      // Every page refused the probe: these are the leftovers of activity
      // instances that were replaced mid-launch, and none can report a paint.
      throw new Error(
        `no WebView page can reach a native bridge (${opened.length}` +
          ` page${opened.length === 1 ? '' : 's'}: ${opened.map((bound) => bound.bridge).join(', ')})`
      );
    }
    // The current page can outlive its window for a moment. Wait for it rather
    // than asserting against a page the player cannot see.
    throw new Error('the WebView page is not visible yet');
  }
  if (chosen.bridge !== 'alive') {
    log(
      `attaching to a page whose native bridge has not answered (${chosen.bridge});` +
        ' the paint hand-off still has to arrive'
    );
  }
  for (const bound of opened) {
    if (bound !== chosen) bound.socket.close();
  }
  currentSession = chosen;
  log(`attached to ${chosen.target.url}`);
  return chosen;
}

/* The launch layer's own marker: documentElement gets `home-ready` once the
   launch layer finished and the hub built, which is the first evidence that a
   cold start painted rather than only connected. A socket that appeared and
   then died with its process is what a failed first launch looks like, so the
   socket alone does not prove a start. */
async function homeReady() {
  try {
    // A page torn down mid-launch has no documentElement; that is "not ready",
    // not a probe failure that would hide the death recorded for the process.
    return await evaluate(
      "Boolean(document.documentElement && document.documentElement.classList.contains('home-ready'))"
    );
  } catch (error) {
    // A dead emulator is not a slow page. Propagate it so the shell sees exit
    // status 3 and reboots instead of reporting the app as failing to launch.
    if (error instanceof EmulatorLost) throw error;
    // A dead or replaced WebView is a launch failure to report; anything else
    // is a real error.
    if (/devtools target|devtools socket|did not answer/i.test(error.message)) {
      log(`the WebView is not ready: ${error.message}`);
      return false;
    }
    throw error;
  }
}

/* The actual Android paint hand-off. MainActivity sets these two values only
   from WebView.VisualStateCallback.onComplete; native.js stamps the hide it
   performs after seeing the painted flag. The APK smoke therefore proves the
   real callback ran and that the OS splash did not hide before it, rather than
   trusting a browser test to set a flag at home-ready. It also proves the
   shell launched on one screen: native.js reports whether the page's own
   launch cover was up when the OS splash went, and whether the page drew the
   launch composition a second time — that pair is the double splash this row
   exists to catch. */
async function launchPaint() {
  try {
    const state = await evaluate(
      "(() => ({ painted: window.__sixfoldPainted === true," +
        " requestedAt: window.__sixfoldPaintRequestedAt," +
        " paintAt: window.__sixfoldPaintAt, hiddenAt: window.__sixfoldSplashHiddenAt," +
        " bootAtHide: window.__sixfoldBootAtHide === true," +
        " compositionAtHide: window.__sixfoldBootCompositionAtHide === true }))()"
    );
    if (!state || state.painted !== true) return null;
    if (!Number.isFinite(state.requestedAt)) return null;
    if (!Number.isFinite(state.paintAt) || !Number.isFinite(state.hiddenAt)) return null;
    return state;
  } catch (error) {
    if (error instanceof EmulatorLost) throw error;
    if (/devtools target|devtools socket|did not answer/i.test(error.message)) {
      log(`the WebView paint state is not ready: ${error.message}`);
      return null;
    }
    throw error;
  }
}

/* What the page says about the launch at the moment the paint proof gives up.
   The timeout used to be all a reader got, which said nothing about whether the
   page had ever asked for the callback, hidden its splash or finished parsing —
   so a dead page and a slow one read the same. Reported, never judged: the
   assertion itself is still the callback's own timestamps. */
async function launchState() {
  try {
    return await evaluate(
      "(() => ({ painted: window.__sixfoldPainted === true," +
        " requestedAt: window.__sixfoldPaintRequestedAt," +
        " paintAt: window.__sixfoldPaintAt, hiddenAt: window.__sixfoldSplashHiddenAt," +
        " bootAtHide: window.__sixfoldBootAtHide === true," +
        " compositionAtHide: window.__sixfoldBootCompositionAtHide === true," +
        " homeReady: Boolean(document.documentElement && document.documentElement.classList.contains('home-ready'))," +
        " ready: document.readyState, splash: Boolean(document.getElementById('boot-splash'))," +
        " visibility: document.visibilityState }))()"
    );
  } catch (error) {
    return { error: error.message };
  }
}

/* The engine behind the launch-only rows. `ro.build.version.sdk` names the
   Android image, not the WebView that renders the page: the API 26 CI image
   stays on a Chromium 60-era WebView, while a real API 26 phone may have a
   current one. Read the WebView's own user agent after the first paint, so the
   log for a launch-only row carries the evidence for its exception and a later
   image update shows up instead of being assumed away. */
async function reportWebViewEngine() {
  let ua = '';
  try {
    ua = await evaluate('navigator.userAgent');
  } catch (error) {
    log(`the WebView engine could not be read: ${error.message}`);
    return '';
  }
  const match = /(?:Chrome|Chromium)\/(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(ua || '');
  if (!match) {
    log(`WebView engine: unidentified (${ua || 'no user agent'})`);
    return '';
  }
  const version = match.slice(1).filter(Boolean).join('.');
  log(`WebView engine: Chromium ${version} (${ua})`);
  webViewEngine = version;
  return version;
}

/* Starts the app and proves it painted. This launch is the one the checks run
   on: the start a player gets is the one asserted, not a second, warmer start.
   The smoke used to spend a cold launch and then restart the app to assert the
   fresh process, but that restart was not free. In run #142 the second start
   (pid 4057) attached to the WebView's devtools socket at 04:35:42 and never
   reported home-ready; at 04:35:49 the platform recorded `Input dispatching
   timed out ... Waited 5004ms for FocusEvent(hasFocus=true)`, and at 04:35:54
   it killed the process (`am_kill ... user request after error`). With error
   dialogs hidden, ActivityManager has no dialog to show for an ANR and ends
   the app instead; the relaunch that followed then turned a dead launch into a
   green run. One launch removes the restart, and a death on it fails the smoke
   with the crash or kill the platform recorded.
   Only the emulator going away stays recoverable (exit status 3), because that
   is not the app's failure. */
async function startAndProveLaunch(action = '') {
  log(action ? `starting the app from the ${action} shortcut` : 'starting the app');
  let pid = '';
  let problem = null;
  try {
    pid = await launchApp(action);
    await attachToLiveLaunch({
      pid,
      connect: connectToWebView,
      livePid: appPid,
      deathReport: processDeathReport,
      isHostLost: (error) => error instanceof EmulatorLost,
      wait,
      log
    });
    const ready = await waitFor(
      'the Android paint callback and splash hand-off',
      launchPaint,
      60000,
      300
    );
    if (!ready.value) {
      const state = await launchState();
      log(`the page at the paint deadline: ${JSON.stringify(state)}`);
      problem = ready.error ? ready.error.message : 'the native paint hand-off never completed';
    } else {
      if (ready.value.paintAt < ready.value.requestedAt) {
        problem = 'the Android paint callback arrived before the page asked for it';
      } else if (ready.value.paintAt > ready.value.hiddenAt) {
        problem = 'the OS splash hid before the Android paint callback';
      } else if (!ready.value.bootAtHide) {
        problem = 'the page launch cover was gone when the OS splash hid';
      } else if (ready.value.compositionAtHide) {
        problem = 'the page drew the launch composition a second time under the OS splash';
      }
    }
  } catch (error) {
    if (error instanceof EmulatorLost) throw error;
    problem = error.message;
  }
  if (problem) {
    // Put the cause in the log and in the failing annotation: a missing pid on
    // its own is what made an earlier dead launch look like a slow one.
    const report = await processDeathReport(pid);
    for (const line of report) log(line);
    const trace = await anrTraceReport();
    for (const line of trace) log(line);
    // The platform can end the launch the same way it ends a later sample: on
    // the API 34 image the GMS fonts provider died under the app while it was
    // still booting, so its devtools target never appeared. Classify that as a
    // removal so the smoke repeats the assertion, and never for a crash, an ANR
    // or an app that is still alive but slow.
    if (!appPid()) {
      const evidence = removalEvidence();
      if (evidence.external && !evidence.crashed) {
        throw new AppRemoved(`the app was removed while starting (pid ${pid || 'unknown'})`, evidence);
      }
    }
    fail(
      `the launch failed (app pid ${pid || 'unknown'}):` +
        ` ${describeDeath(report, trace)} [${problem}]`
    );
  }
  log('the Android paint callback reached the page before the splash hid, and no page launch layer was drawn');
}

/* Leaves whatever game or sheet is open for the hub through the page's own
   back button, which is also what a player uses. */
async function backToHub(what) {
  const screen = await evaluate('document.body.dataset.screen');
  if (screen === 'hub') return;
  // The merge screen's own back button sits in the shared play header rather
  // than inside its section, so fall back to any back control on the page:
  // they all call the page's single back-to-hub routine.
  const clicked = await evaluate(
    '(() => { const view = document.getElementById(' + JSON.stringify(screen) + ');' +
      " const back = (view && view.querySelector('[data-back]')) || document.querySelector('[data-back]');" +
      ' if (!back) return "the ' + screen + ' screen has no back button";' +
      " back.click(); return ''; })()"
  );
  if (clicked) fail(clicked);
  await until('the hub to return', () => evaluate("document.body.dataset.screen === 'hub'"), 20000, 200);
  log(`returned to the hub from ${screen}${what ? ` (${what})` : ''}`);
}

/* The native side clears a shortcut on read. Asking the page again is what a
   return from Recents does; it must not reopen the shortcut's screen. */
async function assertNoReplay(where) {
  await evaluate('window.SixfoldLaunchAction && window.SixfoldLaunchAction()');
  await wait(700);
  const screen = await evaluate('document.body.dataset.screen');
  if (screen !== 'hub') fail(`a consumed shortcut replayed ${where}: the app moved to ${screen}`);
  log(`the consumed shortcut did not replay ${where}`);
}

/* The legal page is a document of its own, so every way back to the hub loads
   index.html again. Without the return marker that load replays the launch
   layer, the boot walker and the hub's entrances over a collection the player
   has already seen — and the hub itself looks right afterwards, so nothing else
   in this smoke would notice. Both ways back are asserted: the page's own link,
   and Android's system back, which the shell forwards to the page as a history
   step rather than leaving the app from a page that was only opened to read. */
async function legalPageOpen() {
  return evaluate(
    "(() => { const back = document.querySelector('header.bar a[href=\"./\"]');" +
      // The URL changes before the document's scripts run, and js/native.js
      // registers the shell's back listener near the end of the document. A
      // press sent before that finds no listener in the bridge, and the platform
      // drops it: the row then reports a press the app never got, on a page that
      // was fine. The page sets __sixfoldBackWired itself, so this waits for the
      // app to be listening rather than for a proxy that only looks ready.
      " return Boolean(back) && /licenses\\.html$/.test(location.pathname) &&" +
      "   document.readyState === 'complete' && window.__sixfoldBackWired === true; })()"
  );
}

async function openAboutForLegal() {
  const opened = await evaluate(
    "(() => { const sheet = document.getElementById('about');" +
      " const button = document.getElementById('hub-about');" +
      " if (!button) return 'the hub has no about button';" +
      " if (!sheet || sheet.hidden) button.click(); return ''; })()"
  );
  if (opened) fail(opened);
  await until(
    "the About sheet's legal link",
    async () => {
      const laidOut = await evaluate(
        "(() => { const link = document.querySelector('#about a[href=\"licenses.html\"]');" +
          ' if (!link) return null;' +
          ' return link.getBoundingClientRect().width > 0 ? true : null; })()'
      );
      return laidOut || null;
    },
    20000,
    200
  );
}

/* What the page says about itself after a return: whether a launch layer was
   visible, whether the hub came back settled, and whether any hub entrance is
   still running. The selector list is the one the page-level launch-cover test
   watches, so the two surfaces judge the same animations. */
function returnState(timeoutMs = 20000) {
  return evaluate(
    '(() => { const root = document.documentElement;' +
      // Chromium 83 (the AOSP Android 10/11 WebView) has no Element.getAnimations.
      // It is reported as "not measured" rather than as "nothing running", so the
      // caller can skip the entrance check on that engine instead of passing it
      // on an empty list it could not fill.
      ' const canList = typeof Element.prototype.getAnimations === "function";' +
      ' const running = canList ? [] : null;' +
      " [].slice.call(document.querySelectorAll('.home-six-piece, .home-grid .home-game')).forEach(function (el) {" +
      '   if (!canList) return;' +
      '   el.getAnimations().forEach(function (animation) {' +
      "     if (animation.playState === 'running') running.push(animation.animationName);" +
      '   });' +
      ' });' +
      ' return { path: location.pathname,' +
      // The marker is written by the shell's own back handler, so a failure can
      // say whether that handler ran at all or ran and the step went nowhere.
      "   returnMark: (function () { try { return sessionStorage.getItem('sixfold.returning') === '1'; } catch (err) { return null; } })()," +
      '   historyEntries: window.history.length,' +
      '   returning: window.__sixfoldReturning === true,' +
      "   splash: (function () { const el = document.getElementById('boot-splash');" +
      "     return Boolean(el) && getComputedStyle(el).display !== 'none'; })()," +
      "   ready: root.classList.contains('home-ready')," +
      "   settled: root.classList.contains('hub-settled')," +
      "   screen: document.body ? document.body.dataset.screen : ''," +
      "   hub: Boolean(document.getElementById('hub'))," +
      '   running: running }; })()',
    false,
    timeoutMs
  );
}

/* What the platform had focused when a back press did not reach the app, and
   what its input dispatcher was doing with the key. A press delivered to another
   window and a press dispatched nowhere read the same from the page: both leave
   it sitting there with no marker. The dumps are the difference, so a red row
   carries them next to the logcat instead of leaving the next reader to guess. */
function writeBackPressInputState() {
  const read = (command) => {
    try {
      return adb(['shell', command], 20000).trim();
    } catch (error) {
      return `(the read failed: ${error.message})`;
    }
  };
  // `|| true` keeps a grep with no match from turning into a failed adb call.
  const focus = read(
    "dumpsys window | grep -aE 'mCurrentFocus|mFocusedApp|mFocusedWindow|mInputMethodTarget' || true"
  );
  /* With the entries, not only the headers: the queue says whether the key was
     ever accepted, and the focus section says which window it was accepted for.
     `-A` keeps the indented lines under each heading, and `head` bounds a dump
     that is otherwise megabytes. */
  const dispatcher = read(
    "dumpsys input | grep -aE -A 12 'FocusedApplications|FocusedWindows|RecentQueue|PendingEvent|InboundQueue|Dropped' " +
      '| head -n 220 || true'
  );
  const text =
    `--- focused window, after the back press went unheard ---\n${focus || '(no focused-window line)'}\n\n` +
    `--- input dispatcher (FocusedWindows and RecentQueue entries included) ---\n` +
    `${dispatcher || '(no dispatcher line)'}\n`;
  log('the platform at the missed back press:');
  for (const line of focus.split('\n')) if (line.trim()) log(`  ${line}`);
  const dir = process.env.SMOKE_FAILURE_DIR;
  if (dir) {
    try {
      writeFileSync(join(dir, 'back-press-input.txt'), text);
    } catch (error) {
      console.error(`::warning::could not write the back-press input state to ${dir}: ${error.message}`);
    }
  }
  /* The failure message says what this capture shows instead of guessing at the
     input path: whether the key reached the dispatcher's queue at all, and
     whether the window it was dispatched for was this app's own. */
  const readable = !/^\(the read failed/.test(dispatcher) && !/^\(the read failed/.test(focus);
  const focusMatch = /mFocusedWindow=([^\n]*)/.exec(focus) || /mCurrentFocus=([^\n]*)/.exec(focus);
  const focused = focusMatch ? focusMatch[1].trim() : '';
  return {
    readable,
    // Both halves of a real press, not a stray cancel.
    backQueued: /action=DOWN[^\n]*keyCode=BACK\(4\)/.test(dispatcher) && /action=UP[^\n]*keyCode=BACK\(4\)/.test(dispatcher),
    focused,
    onApp: focused.includes(`${PACKAGE}/`),
  };
}

async function assertLegalReturn(kind) {
  const via = kind === 'back' ? 'system back' : 'the page link';
  await openAboutForLegal();
  const clicked = await evaluate(
    "(() => { const link = document.querySelector('#about a[href=\"licenses.html\"]');" +
      " if (!link) return 'the About sheet has no legal link'; link.click(); return ''; })()"
  );
  if (clicked) fail(clicked);
  // Same reason as the return below: stay off the page while the document is
  // being replaced. WebView 109 crashed the app when a devtools evaluate landed
  // in that window.
  await wait(1500);
  await until('the legal page to load', async () => ((await legalPageOpen()) ? true : null), 30000, 300);
  log(`opened the legal page from About (${via})`);
  // The page marks itself wired when it calls addListener; the bridge registers
  // that listener on the native side a beat later, and a key sent in between
  // finds no listener and is dropped by the platform. A short settle is the
  // difference between a press the app can hear and one it never gets.
  await wait(700);

  // Whether the app acted on the press, proved below. Held in the function's
  // scope so a failed return can say whether the press ever arrived.
  let backHeard = false;

  if (kind === 'back') {
    /* The system button, not a script: the shell's back listener is the path a
       player on a phone actually takes. Whether that press got as far as the app
       is proved from the app's own evidence, with nothing of ours added to the
       event: the shell's handler writes the return marker synchronously, before
       it navigates, and nothing else writes it while this step runs. A listener
       of our own used to count deliveries here, but this build's plugin keeps one
       back-button call per event, so registering beside the shell replaced its
       handler and the step then measured the harness instead of the app. A
       keyevent the activity never dispatched fails the row and says so; clicking
       the page's link instead would pass a return no back press asked for. A
       proof that cannot fail is not a proof, so the step can also be made to fail
       on purpose: SMOKE_BACK_SELFTEST=1 runs it against an adb wrapper that
       swallows KEYCODE_BACK, and scripts/test-back-press-selftest.sh requires
       the red. */
    const armed = await evaluate(
      // The activity calls the page's own handler for system back; the App
      // plugin's event is not the path any more (its listener registry is wiped
      // on every page start), so this is what has to be there to hear the press.
      "(() => { if (typeof window.SixfoldBack !== 'function') return 'the legal page has no back handler to hear the press';" +
        // A marker left by the link return above would read as this press being
        // heard, so clear it before the key goes out.
        " try { sessionStorage.removeItem('sixfold.returning'); } catch (err) {}" +
        " return ''; })()",
      true
    );
    if (armed) fail(armed);
    /* The self-test withholds the press where presses are actually lost: its adb
       wrapper accepts this exact command and sends nothing, so the key is the
       row's own and only the delivery is missing. Swapping in another key would
       exercise the listener, not the input path that has dropped presses here. */
    await adbRetry(['shell', 'input', 'keyevent', 'KEYCODE_BACK'], 'pressing the system back button');
    if (BACK_SELFTEST) {
      log(`the ${BACK_SELFTEST_MARK} runs with an adb wrapper that swallows KEYCODE_BACK; the row must fail here`);
    }
    const heard = await waitFor(
      'the app to hear the system back press',
      async () => {
        const seen = await evaluate(
          "(() => { let mark = false; try { mark = sessionStorage.getItem('sixfold.returning') === '1'; } catch (err) {}" +
            " return { path: location.pathname, mark: mark }; })()",
          false
        ).catch(() => null);
        if (!seen) return null;
        // The marker is the handler's own proof; a legal page that already left
        // for the hub is the same proof, after the navigation this step asked
        // for (the hub's head script clears the marker as it reads it).
        return seen.mark || !/licenses\.html$/.test(seen.path) ? seen : null;
      },
      15000,
      100
    );
    if (!heard.value) {
      const state = writeBackPressInputState();
      let where;
      if (!state.readable) {
        where = 'the capture could not be read, and back-press-input.txt records why';
      } else if (state.backQueued && state.onApp) {
        where =
          `the input dispatcher accepted the BACK down/up and dispatched it to this app's own window (${state.focused}), ` +
          "which drained it: the key reached the app, and the app's back path swallowed it before the shell's handler ran. " +
          "The logcat's SixfoldBack lines record the key's arrival and what the activity's handoff to the page answered — " +
          "'handled' when the page's own handler ran, 'missing' when this document never exported one";
      } else if (state.backQueued) {
        where =
          `the input dispatcher accepted the BACK down/up but its focused window was ${state.focused || 'unknown'}, ` +
          'not this app, so the key went to another window';
      } else {
        where =
          "the input dispatcher's recent queue holds no BACK down/up, so the key never reached the app's window " +
          `(focused window: ${state.focused || 'unknown'}): the press was dropped before it was dispatched`;
      }
      const opening = BACK_SELFTEST
        ? `The ${BACK_SELFTEST_MARK}'s adb wrapper accepted KEYCODE_BACK and sent nothing, so no press could arrive`
        : "KEYCODE_BACK was sent and the shell's back handler never ran (no return marker was written and the legal " +
          'page never left)';
      const tail = BACK_SELFTEST
        ? 'The row fails here rather than passing without one'
        : "The row stops here rather than pressing the page's link in its place";
      fail(`the system back press never reached the app: ${opening}; ${where}. ${tail}`);
    }
    if (BACK_SELFTEST) {
      fail(
        `the ${BACK_SELFTEST_MARK} failed: the shell's back handler ran (it wrote the return marker) although no KEYCODE_BACK ` +
          'was sent, so the proof would pass without a delivered press'
      );
    }
    backHeard = true;
    log('the app heard the system back press; its handler wrote the return marker');
  } else {
    const back = await evaluate(
      "(() => { const link = document.querySelector('header.bar a[href=\"./\"]');" +
        " if (!link) return 'the legal page has no back link'; link.click(); return ''; })()"
    );
    if (back) fail(back);
  }

  // Let the document swap finish before touching the page again. An evaluate
  // that lands while a page is being replaced crashed the whole app process on
  // the API 33 row's WebView 109 (SIGSEGV inside the WebView's own UI-thread
  // task), which is a harness hazard, not something a player can trigger: no
  // debugger is attached to a released build. The wait removes it and is far
  // shorter than any failure this check is looking for.
  await wait(1500);

  /* One probe may not spend the whole window. Each evaluate carries a 20 s
     timeout of its own, so a renderer that stalled twice would exhaust this
     40 s poll and report a wedged page as a slow return. The poll asks every
     300 ms, so a short bound costs nothing: a probe that does not come back is
     retried, not waited out. */
  const LEGAL_RETURN_PROBE_TIMEOUT = 3000;
  const returnStarted = Date.now();
  let stuckProbes = 0;
  // What the page said the last time it answered. A timeout here used to name
  // only the wait, which cannot tell a back that never navigated from a hub
  // that came back and never settled.
  let lastSeen = null;
  let lastProbeError = null;
  const { value: state, error: returnError } = await waitFor(
    `the hub to return from the legal page (${via})`,
    async () => {
      let seen;
      try {
        seen = await returnState(LEGAL_RETURN_PROBE_TIMEOUT);
      } catch (error) {
        // Counted, not swallowed: a return that needed many attempts has to say
        // whether it was the document or the renderer that was slow.
        if (/did not answer within/.test(error.message)) stuckProbes += 1;
        lastProbeError = error.message;
        throw error;
      }
      lastSeen = seen;
      const home = seen.path === '/' || /(^|\/)index\.html$/.test(seen.path);
      return home && seen.hub && seen.ready ? seen : null;
    },
    40000,
    300
  );
  if (!state) {
    fail(
      `timed out after 40s waiting for the hub to return from the legal page (${via}); ` +
        `the page last reported ${lastSeen ? JSON.stringify(lastSeen) : 'nothing'}` +
        (backHeard ? ', after the app heard the back press' : '') +
        (lastProbeError ? `, the last probe failed: ${lastProbeError}` : '') +
        (returnError ? `, the poll ended with: ${returnError.message}` : '') +
        (stuckProbes ? `, after ${stuckProbes} probe(s) went unanswered` : '')
    );
  }
  // How much of the window the return actually used. The API 34 row timed out
  // here on the repeat after the platform removed the app, and without this
  // number a loaded runner and a genuinely slow return read the same.
  log(
    `the hub came back from the legal page in ${Date.now() - returnStarted}ms (${via})` +
      (stuckProbes ? `, after ${stuckProbes} probe(s) went unanswered` : '')
  );

  // The head script sets __sixfoldReturning as it reads the marker, before the
  // body parses, so this is the race-free evidence that the load was treated as
  // a return at all. The splash is removed later in the parse, so whether the
  // element is still in the DOM at this instant says nothing.
  if (state.returning !== true) {
    fail(`the legal page return was loaded as a launch (${via}); the return marker was not honoured`);
  }
  if (!state.settled) {
    fail(`the hub came back from the legal page without hub-settled (${via}); the return replayed the launch`);
  }
  if (state.screen !== 'hub') fail(`the return from the legal page landed on ${state.screen}, not the hub (${via})`);

  // The layer has to be cleared as well, not only skipped: a return that sets
  // the marker and still shows a launch layer would sit over the hub. Inside
  // the shell the layer is display:none, so this reads visibility and passes
  // at once; a browser return removes the element, which passes too.
  const cleared = await waitFor(
    'the launch layer to be cleared on the return',
    async () => ((await returnState(LEGAL_RETURN_PROBE_TIMEOUT)).splash ? null : true),
    10000,
    200
  );
  if (!cleared.value) fail(`the launch layer was rebuilt on the return from the legal page (${via})`);

  if (state.running === null) {
    console.log(
      `::notice title=Entrance replay::not checked on Chromium ${webViewEngine || 'this engine'}:` +
        ' Element.getAnimations needs Chromium 84, and this WebView reports no animations at all'
    );
  } else if (state.running.length) {
    fail(`the launch entrances replayed on the return from the legal page (${via}): ${state.running.join(', ')}`);
  }
  log(
    `the return from the legal page landed settled (${via}), with no launch layer` +
      (state.running === null ? ' (the entrance replay is not measurable on this engine)' : ' and no entrance running')
  );
}

/* What the hub looks like at the current system text size: the heading's
   rendered size, any horizontal page overflow, and any hub control or text
   block that has run outside the viewport.

   A failure carries the numbers that tell the two ways this can happen apart:
   a layout wider than the window, or a page the WebView has zoomed and panned
   (the visual viewport no longer covers the layout viewport). The hub's own
   scroll position and transform are in there too, because a scroller that was
   moved under a focused control shifts every child the same way. */
async function readTextLayout() {
  return evaluate(
    "(() => { const root = document.documentElement;" +
      " const title = document.getElementById('hub-title');" +
      " const hub = document.getElementById('hub');" +
      " const boxes = [].slice.call(document.querySelectorAll('#hub-title, #hub .home-sub, #hub button, #hub a'));" +
      ' function rect(el) { const box = el.getBoundingClientRect();' +
      '   return { left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width) }; }' +
      ' const edges = boxes.map(function (el) {' +
      "   const name = el.id || el.getAttribute('class') || el.tagName;" +
      '   const box = rect(el);' +
      '   return { name: name, left: box.left, right: box.right, width: box.width };' +
      ' });' +
      ' const wide = edges.filter(function (el) {' +
      '   return el.width > 0 && (el.right > innerWidth + 1 || el.left < -1);' +
      ' }).map(function (el) { return el.name; });' +
      " const shifted = edges.filter(function (el) { return el.left < -1; }).length;" +
      " const beyond = edges.filter(function (el) { return el.width > 0 && el.right > innerWidth + 1; }).length;" +
      ' const byLeft = edges.slice().sort(function (a, b) { return a.left - b.left; });' +
      ' const byRight = edges.slice().sort(function (a, b) { return a.right - b.right; });' +
      ' const vv = window.visualViewport;' +
      ' const hubStyle = hub ? getComputedStyle(hub) : null;' +
      ' const active = document.activeElement;' +
      ' return {' +
      '   size: title ? parseFloat(getComputedStyle(title).fontSize) : 0,' +
      '   overflow: Math.max(0, root.scrollWidth - innerWidth),' +
      '   wide: wide,' +
      '   shifted: shifted,' +
      '   beyond: beyond,' +
      '   inner: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },' +
      '   root: { clientWidth: root.clientWidth, scrollWidth: root.scrollWidth, scrollLeft: Math.round(root.scrollLeft) },' +
      '   hub: hub ? {' +
      '     clientWidth: hub.clientWidth, scrollWidth: hub.scrollWidth,' +
      '     scrollLeft: Math.round(hub.scrollLeft), scrollTop: Math.round(hub.scrollTop),' +
      '     overflowX: hubStyle.overflowX, transform: hubStyle.transform,' +
      "     style: (hub.getAttribute('style') || '').slice(0, 160)" +
      '   } : null,' +
      '   windowScroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },' +
      '   visual: vv ? { scale: vv.scale, width: vv.width, left: vv.offsetLeft, top: vv.offsetTop } : null,' +
      "   focus: active ? (active.id || active.getAttribute('class') || active.tagName) : ''," +
      '   leftmost: byLeft.slice(0, 3),' +
      '   rightmost: byRight.slice(-3)' +
      ' }; })()'
  );
}

/* The one-line form of a text-layout reading, for the log. */
function describeTextLayout(state) {
  const hub = state.hub || {};
  const visual = state.visual
    ? `visual ${state.visual.scale}x ${state.visual.width}px at ${state.visual.left}`
    : 'no visual viewport';
  return (
    `inner ${state.inner.width}x${state.inner.height}, root ${state.root.clientWidth}/${state.root.scrollWidth}` +
    `, hub scrollLeft ${hub.scrollLeft || 0} of ${hub.scrollWidth || 0} in ${hub.clientWidth || 0}` +
    `, hub transform ${hub.transform || 'none'}, ${visual}` +
    `, focus ${state.focus || 'none'}`
  );
}

/* Android's font-size setting. A shell that keeps the activity (the manifest
   declares fontScale) applies it in place; one that restarts it gets a new
   process, and the devtools forward has to follow before the page is read. */
async function setFontScale(value) {
  const before = appPid();
  adb(['shell', 'settings', 'put', 'system', 'font_scale', value]);
  await wait(900);
  const after = appPid();
  if (after && after !== before) {
    try {
      adb(['forward', '--remove', `tcp:${PORT}`]);
    } catch (error) {
      // A forward that is already gone is the state we want.
    }
    adb(['forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${after}`]);
    forwarded = true;
    currentSession = null;
    await until('the WebView to come back after the font change', homeReady, 60000, 300);
    await backToHub('after the font change');
  }
}

/* ---------- the Arabic mirror ---------- */

/* The what's new tick, the tile behind it and the how-to step badge are placed
   with physical `left`/`right` offsets, because the API 30 WebView drops the
   logical properties; each decoration is therefore a base rule plus a
   `[dir="rtl"]` override, and the two halves can drift apart with nothing
   visible in English. The card's gutter is the same shape of pair: a stale
   `[dir="rtl"]` padding written for an earlier, asymmetric card kept winning
   on specificity and left the Arabic gutters at 0/8 while the refreshed card
   pads 12/12 on every side.

   Every read is resolved geometry, never stylesheet text: `getComputedStyle`
   reports used pixels for the anchoring side and the derived inset for the
   other, so a rule that is shadowed, or that never applies, cannot pass. The
   list and the how-to sheet are opened for the reads because a collapsed list
   has no boxes to place the decorations against. */
const MIRROR_MAX_INSET = 8; // px: further in than this no longer reads as the edge
const CARD_GUTTER = 12; // `.whats-new { padding: 10px 12px }`

const WHATS_NEW_MIRROR =
  "(() => {" +
  " const card = document.getElementById('whats-new');" +
  " if (!card) return { problem: 'the hub has no what’s new card' };" +
  " if (card.hidden) return { problem: 'the what’s new card is not showing, so its gutter and decorations cannot be measured' };" +
  " const details = card.querySelector('.whats-new-details');" +
  " if (details) details.open = true;" +
  " const list = card.querySelector('.whats-new-list');" +
  " const items = list ? Array.prototype.slice.call(list.querySelectorAll('li')) : [];" +
  " if (!items.length) return { problem: 'the what’s new list has no items' };" +
  " const read = function (pseudo) {" +
  "   return items.map(function (item) {" +
  "     const style = getComputedStyle(item, pseudo);" +
  "     return { left: parseFloat(style.left), right: parseFloat(style.right) };" +
  "   });" +
  " };" +
  " const style = getComputedStyle(card);" +
  " return { gutter: { left: parseFloat(style.paddingLeft), right: parseFloat(style.paddingRight) }," +
  "   ticks: read('::after'), tiles: read('::before') }; })()";

/* `.steps li::before` is the numbered badge: `left: 0` in the base rule and
   `left: auto; right: 0` under `[dir="rtl"]`. */
const STEP_BADGES =
  "(() => { const list = document.getElementById('help-steps');" +
  " if (!list) return { problem: 'the game has no how-to steps' };" +
  " const steps = Array.prototype.slice.call(list.querySelectorAll('li'));" +
  " if (!steps.length) return { problem: 'the how-to sheet has no steps' };" +
  " return steps.map(function (step) { const style = getComputedStyle(step, '::before');" +
  "   return { left: parseFloat(style.left), right: parseFloat(style.right) }; }); })()";

/* The Arabic decoration hugs the right edge, at the inset English gives its
   left. The right-edge bound is what keeps the comparison a mirror rather
   than two decorations agreeing somewhere in the middle of the item. */
function mirrorProblems(arabic, english, label) {
  if (arabic.length !== english.length) {
    return [`${label}: Arabic has ${arabic.length} item(s) and English ${english.length}`];
  }
  const problems = [];
  arabic.forEach((decoration, index) => {
    const mirror = english[index];
    const where = `${label} item ${index + 1}`;
    if (!(decoration.right >= 0) || decoration.right > MIRROR_MAX_INSET) {
      problems.push(
        `${where} sits ${decoration.right}px from the right edge, not within ${MIRROR_MAX_INSET}px`
      );
    }
    if (!(Math.abs(decoration.right - mirror.left) <= 0.1)) {
      problems.push(
        `${where}: the Arabic right inset ${decoration.right}px does not mirror the English left ${mirror.left}px`
      );
    }
  });
  return problems;
}

/* Puts the app on a locale the way the picker does: the stored choice, marked
   explicit, then a reload — the one path that keeps the catalog, the document
   direction, the script face and the icon in step. The reload is started off
   the evaluation's own turn, because navigating inside the expression takes
   the context away before its answer is delivered, and the wait proves the
   new document by its own time origin rather than by sleeping a fixed time. */
async function bootLocale(locale) {
  const before = await evaluate('performance.timeOrigin');
  const started = await evaluate(
    "(() => { try {" +
      " localStorage.setItem('sixfold.locale.v1', " + JSON.stringify(locale) + ");" +
      " localStorage.setItem('sixfold.locale.explicit.v1', '1');" +
      // A dismissal from an earlier run would hide the card this reads.
      " localStorage.removeItem('sixfold.whats-new.dismissed');" +
      // The reload has to land on the hub, not in the game the read left open.
      " history.replaceState(history.state, '', location.pathname + location.search);" +
      " } catch (err) { return String(err); }" +
      " setTimeout(function () { location.reload(); }, 50); return ''; })()"
  );
  if (started) fail(`the app could not store the ${locale} locale: ${started}`);
  const seen = await until(
    `the app to come back on ${locale}`,
    async () => {
      let now;
      try {
        now = await evaluate(
          "(() => ({ origin: performance.timeOrigin, lang: document.documentElement.lang || ''," +
            " dir: document.documentElement.dir || ''," +
            " home: document.documentElement.classList.contains('home-ready') }))()"
        );
      } catch (error) {
        if (error instanceof EmulatorLost) throw error;
        return null;
      }
      if (!now || now.origin === before || !now.home || now.lang !== locale) return null;
      return now;
    },
    30000,
    300
  );
  const direction = locale === 'ar' ? 'rtl' : 'ltr';
  if (seen.dir !== direction) {
    fail(`the app came back on ${locale} with dir ${seen.dir || 'unset'}, not ${direction}`);
  }
  log(`the app reloaded on ${locale} (${seen.dir})`);
}

/* Reads the card and the how-to badge in the locale the page is on now. The
   list is opened for the read and left open: the locale reload that follows
   takes the merge screen and the sheet with it. */
async function measureMirrors(label) {
  const card = await evaluate(WHATS_NEW_MIRROR);
  if (card.problem) fail(`${label}: ${card.problem}`);

  const opened = await evaluate(
    "(() => { const merge = document.querySelector('.home-game[data-game=\"merge\"]');" +
      " if (!merge) return 'the hub has no merge card'; merge.click(); return ''; })()"
  );
  if (opened) fail(opened);
  await until(
    'the merge screen and its how-to button',
    () =>
      evaluate(
        "(() => { if (document.body.dataset.screen !== 'merge') return null;" +
          " const button = document.getElementById('how-to');" +
          " return button && button.getBoundingClientRect().width > 0 ? true : null; })()"
      ),
    30000,
    250
  );
  const help = await evaluate(
    "(() => { const button = document.getElementById('how-to');" +
      " if (!button) return 'the merge screen has no how-to button'; button.click(); return ''; })()"
  );
  if (help) fail(help);
  await until(
    'the how-to sheet with its steps',
    () =>
      evaluate(
        "(() => { const sheet = document.getElementById('help');" +
          " if (!sheet || sheet.hidden) return null;" +
          " return sheet.querySelectorAll('#help-steps li').length ? true : null; })()"
      ),
    20000,
    250
  );
  const badges = await evaluate(STEP_BADGES);
  if (badges.problem) fail(`${label}: ${badges.problem}`);
  return { card, badges };
}

/* English is measured first, on the page the launch produced; Arabic after the
   reload the language picker itself performs. The reload back to English is
   the teardown as well: it leaves the merge screen and the sheet behind and
   brings the run to the hub every later check reads. */
async function assertRtlMirrors() {
  const english = await measureMirrors('English');
  await bootLocale('ar');
  const arabic = await measureMirrors('Arabic');
  await bootLocale('en');

  const problems = [];
  for (const [label, seen] of [['English', english.card], ['Arabic', arabic.card]]) {
    if (Math.abs(seen.gutter.left - CARD_GUTTER) > 0.1 || Math.abs(seen.gutter.right - CARD_GUTTER) > 0.1) {
      problems.push(
        `the ${label} what’s new card pads ${seen.gutter.left}/${seen.gutter.right}, not ${CARD_GUTTER}/${CARD_GUTTER}`
      );
    }
  }
  problems.push(
    ...mirrorProblems(arabic.card.ticks, english.card.ticks, "the what’s new tick"),
    ...mirrorProblems(arabic.card.tiles, english.card.tiles, "the what’s new tile"),
    ...mirrorProblems(arabic.badges, english.badges, 'the how-to step badge')
  );
  if (problems.length) fail(`the Arabic mirror is not held: ${problems.join('; ')}`);
  log(
    "the Arabic what’s new tick, tile and how-to step badge mirror onto the right edge" +
      ` (tick ${arabic.card.ticks[0].right}px, tile ${arabic.card.tiles[0].right}px,` +
      ` how-to ${arabic.badges[0].right}px), and the card gutter stays` +
      ` ${arabic.card.gutter.left}/${arabic.card.gutter.right}`
  );
}

// Reattach on a dropped socket, then repeat the expression: the first target
// can be replaced while Capacitor loads the page, which used to end the run.
async function evaluate(expression, awaitPromise = false) {
  if (!currentSession || currentSession.closed) await connectToWebView();
  try {
    return await currentSession.evaluate(expression, awaitPromise);
  } catch (error) {
    if (!/devtools socket closed/i.test(error.message)) throw error;
    log('the WebView devtools socket closed; reattaching');
    await connectToWebView();
    return currentSession.evaluate(expression, awaitPromise);
  }
}

/* Every attach attempt reports the devtools listing it saw, and any change to
   that listing while the attempt is still waiting. A launch that leaves a page
   behind has to show in the artifact whether the replacement page ever appeared:
   run #261 recorded only the single target the smoke attached to, which left the
   question open. The id prefix is what separates two pages with the same URL. */
let lastListing = '';
/* Every distinct listing this launch produced, in order. The job log carries
   them too, but a failed run is judged from its artifact, and the question a
   leftover page raises is exactly whether the replacement page ever appeared. */
const listingHistory = [];

function describeTarget(target) {
  return `${target.type || 'unknown'} ${target.url || '(no url)'} [${String(target.id || '').slice(0, 8)}]`;
}

function reportTargets(targets) {
  const listing = targets.map((target) => `${target.type}:${target.id}:${target.url}`).join('|');
  if (listing === lastListing) return;
  lastListing = listing;
  const text =
    `the devtools listing holds ${targets.length} target${targets.length === 1 ? '' : 's'}: ` +
    (targets.map(describeTarget).join('; ') || 'none');
  log(text);
  listingHistory.push({ at: new Date().toISOString(), text });
}

/* scripts/android-emulator-smoke.sh points this at the directory it uploads
   when a row fails, so the listings sit next to the logcat. A workstation run
   without the variable writes nothing and only logs. */
function writeDevtoolsHistory() {
  const dir = process.env.SMOKE_FAILURE_DIR;
  if (!dir) return;
  const text = listingHistory.length
    ? listingHistory.map((entry) => `${entry.at}  ${entry.text}`).join('\n') + '\n'
    : 'no devtools listing was read before this failure\n';
  try {
    writeFileSync(join(dir, 'devtools-listings.txt'), text);
  } catch (error) {
    console.error(`::warning::could not write the devtools listings to ${dir}: ${error.message}`);
  }
}

/* Many checks report through `fail`, which exits from inside the check, so the
   exit path is the only place every failure goes through. */
process.on('exit', (code) => {
  if (code) writeDevtoolsHistory();
});

async function devtoolsTargets() {
  const response = await fetch(`http://127.0.0.1:${PORT}/json/list`);
  if (!response.ok) throw new Error(`devtools listing returned ${response.status}`);
  const targets = await response.json();
  reportTargets(targets);
  // Android can briefly expose the WebView from the activity it is replacing
  // as well as the one the player is looking at. Return both; connectToWebView
  // asks each page whether it is visible instead of trusting list order.
  const pages = targets.filter((target) => target.type === 'page' && /localhost|index\.html/.test(target.url));
  return pages.length ? pages : null;
}

/* Node's exit status 13 is "the event loop drained with a top-level await still
   pending". It carries no reason, and to the shell it is indistinguishable from
   a harness crash. Every wait above is bounded and every app assertion exits 1
   with a named reason, so reaching this handler means a promise that can never
   settle: the devtools socket of a WebView whose renderer or emulator went
   away. Report it as the host loss the shell already reboots on, so a dead
   socket is retried instead of failing a row that never reached an assertion.
   `asserted` is set when the checks have actually finished, which leaves a
   normal exit alone. */
let asserted = false;
process.on('beforeExit', () => {
  if (asserted) return;
  console.error(
    '::error::the smoke ran out of work with a wait still outstanding;' +
      ' the emulator or its WebView went away'
  );
  process.exit(EMULATOR_GONE);
});

let forwarded = false;
let rotationSetting = null;
let nightSetting = null;
let fontScaleSetting = null;
try {
  await until('the device to finish booting', () => adb(['shell', 'getprop', 'sys.boot_completed']) === '1', 180000, 1000);

  log(`installing ${APK}`);
  adb(['install', '-r', '-t', APK]);
  await settleInstall();

  // Not `am start -W`: the hub animates from the first frame, so the activity
  // never goes idle and the wait reports a timeout even though it launched.
  // The process and the WebView target are the real evidence, and both are
  // asserted before any check runs.
  await startAndProveLaunch();
  // From here a pixel is only evidence about the app while its window is the
  // one on screen; every later sample asks the platform first.
  appConfirmed = true;
  const engineVersion = await reportWebViewEngine();

  // The API 24 and 26 system images ship a Chromium 69 WebView, older than the
  // shell's structural CSS (inset, flex gap, min()/max()/clamp(), aspect-ratio,
  // dvh, color-mix()). The install and first paint above are the meaningful
  // checks on those levels; driving the page further would report the degraded
  // layout as an app defect. The workflow sets this only for those two matrix
  // entries.
  if (process.env.SMOKE_LAUNCH_ONLY === '1') {
    // The exception is only valid while the engine really is old. Say so when
    // the image starts shipping a newer WebView, instead of leaving a row
    // launch-only after its reason has gone.
    const api = process.env.API_LEVEL || 'this API level';
    const major = Number.parseInt(engineVersion, 10);
    if (!engineVersion) {
      console.log(
        `::warning title=Launch-only engine unknown::API ${api} is launch-only,` +
          " but the smoke could not read the WebView's Chromium version, so the engine gap behind that exception is unconfirmed."
      );
    } else if (Number.isFinite(major) && major >= CSS_FLOOR) {
      console.log(
        `::warning title=Launch-only premise stale::API ${api} reports Chromium ${major},` +
          ` which meets the stylesheets' Chromium ${CSS_FLOOR} floor;` +
          ' the full WebView assertions can be enabled for this row.'
      );
    }
    log('the APK installed and the activity reached its first paint; skipping the WebView assertions on this API');
    if (forwarded) {
      try {
        adb(['forward', '--remove', `tcp:${PORT}`]);
      } catch (error) {
        // Best effort: the job's exit status is what matters.
      }
    }
    process.exit(0);
  }

  // A fresh install opens the one-time welcome sheet. It is part of the app,
  // but its card covers the page surface along the left edge, so the palette
  // sample would read the sheet instead of the page. Dismiss it before
  // asserting the settled hub a returning player sees. The sheet is delayed
  // until after home-ready, so wait for that beat before deciding it is absent.
  await wait(700);
  const welcomeOpen = await evaluate(
    "(() => { const sheet = document.getElementById('welcome');" +
      " return Boolean(sheet && !sheet.hidden && !sheet.classList.contains('is-closing')); })()"
  );
  if (welcomeOpen) {
    const started = await evaluate(
      "(() => { const start = document.getElementById('welcome-start');" +
        " if (!start) return 'the first-run welcome has no start button';" +
        " start.click(); return ''; })()"
    );
    if (started) fail(started);
    await until(
      'the first-run welcome to close',
      () => evaluate("Boolean(document.getElementById('welcome') && document.getElementById('welcome').hidden)"),
      30000,
      250
    );
    log('the first-run welcome is closed');
  }

  const hub = await evaluate("Boolean(document.getElementById('hub'))");
  if (!hub) fail('the hub did not render after home-ready');

  // The About sheet is the first page the blur fix was reported against. Its
  // scrim must carry the backdrop filter in the first frame, not after the
  // card has already started moving. The page-level test covers Chromium; this
  // is the only check that sees the Android WebView compositor paint it.
  const aboutOpened = await evaluate(
    "(() => { const button = document.getElementById('hub-about');" +
      " if (!button) return 'the hub has no about button'; button.click(); return ''; })()"
  );
  if (aboutOpened) fail(aboutOpened);
  const aboutPaint = await until(
    'the About sheet first paint trace',
    () => evaluate(
      "window.__sixfoldSheetPaint && window.__sixfoldSheetPaint.sheet === 'about'" +
        " ? window.__sixfoldSheetPaint : null"
    ),
    30000,
    200
  );
  if (!Number.isFinite(aboutPaint.ms)) {
    fail('the About sheet did not report a first-frame time');
  }
  const supportsBackdropFilter = await evaluate(
    "Boolean(window.CSS && CSS.supports && (CSS.supports('backdrop-filter', 'blur(3px)') ||" +
      " CSS.supports('-webkit-backdrop-filter', 'blur(3px)'))) "
  );
  if (!aboutPaint.lite && supportsBackdropFilter && !/blur\(3px\)/.test(aboutPaint.filter || '')) {
    fail(`the About sheet scrim painted without its blur: ${aboutPaint.filter}`);
  }
  if (aboutPaint.lite && (!aboutPaint.background || aboutPaint.background === 'rgba(0, 0, 0, 0)')) {
    fail(`the About sheet lite scrim has no readable background: ${aboutPaint.background}`);
  }
  log(
    `the About sheet scrim painted on its first frame` +
      (aboutPaint.lite ? ' (lite fallback)' : ' with blur')
  );
  const aboutClosed = await evaluate(
    "(() => { const done = document.querySelector('#about .sheet-done');" +
      " if (!done) return 'the About sheet has no done button'; done.click(); return ''; })()"
  );
  if (aboutClosed) fail(aboutClosed);
  await until(
    'the About sheet to close',
    () => evaluate("Boolean(document.getElementById('about') && document.getElementById('about').hidden)"),
    30000,
    250
  );

  /* Edge to edge. The activity content is not padded inside the system bars, so
     the page fills the window and is told the bar heights through
     --safe-area-inset-*; its own gutters then keep controls clear of the bars
     while the hub still runs under them. A padded content view is exactly the
     flat band above and below the page that read as blank borders, and a page
     that never received the heights would tuck its header under the clock. */
  /* The display size is measured once, not on every poll. `wm size` and
     `wm density` are two adb round trips, and each was allowed 20s of its own:
     on a loaded runner one slow shell call could eat the geometry window while
     the page was fine — the API 36 row timed out that way on run #201 and passed
     on the rerun with the same APK. The wait below is about the page reporting,
     so it polls only the page and names what it saw when it gives up. */
  const metrics = await until('the display size', async () => screenCssSize(), 20000, 500);
  /* The probe waits for the page's viewport, not only for the inset heights.
     On the API 36 row (run #209) the page answered every poll with
     `innerHeight 0` for the whole 30s window: the document was alive but had no
     layout viewport yet, so a page-only wait could never pass and the row
     failed while the app was still laying out. Wait the viewport out, and while
     it is zero ask the devtools socket for the newest visible target again — a
     socket left on the page an activity replaced also reports no viewport. The
     insets are still the verdict: a page with a viewport and no bar heights
     fails, because that is the padded-content-view defect. */
  let lastGeometry = null;
  let reattachedAt = 0;
  let loggedViewport = false;
  const geometryWait = await waitFor(
    'the page to report its edge-to-edge geometry',
    async () => {
      const seen = await evaluate(
        "(() => { const style = getComputedStyle(document.documentElement);" +
          " return { height: innerHeight, width: innerWidth," +
          " top: parseFloat(style.getPropertyValue('--safe-area-inset-top')) || 0," +
          " bottom: parseFloat(style.getPropertyValue('--safe-area-inset-bottom')) || 0," +
          " ready: document.readyState, state: document.visibilityState," +
          " focused: document.hasFocus() }; })()"
      );
      lastGeometry = seen;
      if (seen.height > 0) {
        loggedViewport = false;
        return seen.top > 0 ? { metrics, seen } : null;
      }
      if (!loggedViewport) {
        loggedViewport = true;
        log(
          `the page has no layout viewport yet (innerHeight ${seen.height}, ${seen.ready},` +
            ` ${seen.state}${seen.focused ? ', focused' : ', not focused'}); waiting for it`
        );
      }
      if (Date.now() - reattachedAt > 5000) {
        reattachedAt = Date.now();
        try {
          await connectToWebView();
        } catch (error) {
          if (error instanceof EmulatorLost) throw error;
          log(`could not reattach while the page had no viewport: ${error.message}`);
        }
      }
      return null;
    },
    60000,
    400
  );
  if (!geometryWait.value) {
    const saw = lastGeometry
      ? `last seen: innerHeight ${lastGeometry.height}, screen ${metrics.height} CSS px,` +
        ` --safe-area-inset-top ${lastGeometry.top}, --safe-area-inset-bottom ${lastGeometry.bottom},` +
        ` ${lastGeometry.ready}, ${lastGeometry.state}${lastGeometry.focused ? ', focused' : ', not focused'}`
      : 'the page never answered';
    fail(
      'timed out after 60s waiting for the page to report its edge-to-edge geometry' +
        ` (${saw}${geometryWait.error ? `; ${geometryWait.error.message}` : ''})`
    );
  }
  const geometry = geometryWait.value;
  if (Math.abs(geometry.seen.height - geometry.metrics.height) > 4) {
    fail(
      `the page does not fill the window: innerHeight ${geometry.seen.height},` +
        ` screen ${geometry.metrics.height} CSS px — the content view is padded inside the system bars`
    );
  }
  log(
    `the page fills the ${geometry.metrics.height}px window and the bars reach it:` +
      ` --safe-area-inset-top ${geometry.seen.top}, --safe-area-inset-bottom ${geometry.seen.bottom}`
  );

  // The Playwright guard for these offsets runs on Chromium; this is the
  // WebView a phone runs, and the engine its physical offsets exist for. The
  // check reloads the app to read Arabic through the locale picker's own path
  // and leaves it back on English.
  await assertRtlMirrors();

  /* The status-bar band is the page's own colour in both appearances, not only
     whichever one this run started in. Light and dark cross the bridge as
     different colours, so a surface left on the launch resource matches one and
     fails the other — which is how a phone read as black strips while the
     emulator showed the app colour. */
  async function stripsFollow(theme) {
    const opener = await evaluate(
      "(() => { const button = document.getElementById('appearance');" +
        " if (!button) return 'the hub has no appearance button'; button.click(); return ''; })()"
    );
    if (opener) fail(opener);
    const picked = await evaluate(
      `(() => { const option = document.querySelector('#sheet [data-theme-opt="${theme}"]');` +
        ` if (!option) return 'the appearance sheet has no ${theme} option'; option.click(); return ''; })()`
    );
    if (picked) fail(picked);
    const done = await evaluate(
      "(() => { const button = document.getElementById('sheet-done');" +
        " if (!button) return 'the appearance sheet has no done button'; button.click(); return ''; })()"
    );
    if (done) fail(done);
    // Wait out the sheet's 320ms leave and its fade before sampling: while it is
    // open its card covers the navigation-bar band.
    await wait(900);
    const state = await appearanceState();
    if (state.theme !== theme) {
      fail(`the appearance sheet did not switch to ${theme}: ${describeAppearance(state)}`);
    }
    const seen = await awaitStrip(state.page, `the status-bar band in the ${theme} appearance`);
    log(`the status-bar band is the ${theme} page colour: ${seen.top}`);
    return state.page;
  }

  const lightStrips = await stripsFollow('light');
  await bandSoftens('light');
  const darkStrips = await stripsFollow('dark');
  await bandSoftens('dark');
  // Both appearances have been measured and recorded by now, so a failure names
  // what each one read instead of ending the run at the first.
  if (bandProblems.length) fail(bandProblems.join('; '));

  /* What the always-on work costs. The band, the ticker, the About sheet's
     scrim and the theme crossfade used to be skipped on a phone reporting
     little memory or few cores; on this image they all run. Frame gaps from
     the page's own rAF clock are the cheapest honest read of it: a compositor
     that cannot keep up shows up here whatever painted the frame. Reported as
     numbers, not gated: an absolute frame budget on a software-rasterised
     two-core emulator would measure the emulator, and the band's own gate is
     the softening measurement above. */
  /* The gate that goes with those numbers is the cause, not the clock. This
     device is a two-core software rasteriser: its frame times measure
     SwiftShader, and the band-lifted baseline sits exactly on the 60Hz cap, so
     any ratio against it would read a scheduler, not the app. What is
     device-independent is how many backdrop-filter layers the hub keeps
     compositing — three per edge, six with both bands. The six-layer ramp this
     replaced kept twelve, and a fourth slice per band would show up here
     without anyone having to read a frame time. */
  const layerBudget = await evaluate(
    "(() => { const counts = [];" +
      " for (const band of document.querySelectorAll('.edge-glass')) {" +
      "   if (getComputedStyle(band).display === 'none') continue;" +
      "   let live = 0;" +
      "   for (const span of band.querySelectorAll('span')) {" +
      "     const style = getComputedStyle(span);" +
      "     if (style.display === 'none') continue;" +
      "     const blur = style.webkitBackdropFilter || style.backdropFilter;" +
      "     if (blur && blur !== 'none') live += 1;" +
      "   }" +
      "   counts.push(live);" +
      " }" +
      " return { counts: counts, total: counts.reduce((sum, n) => sum + n, 0) }; })()"
  );
  const strayBand = layerBudget.counts.find((layers) => layers !== 3);
  if (strayBand !== undefined) {
    fail(`a visible blur band composites ${strayBand} backdrop-filter layers, not the ramp's three`);
  }
  if (layerBudget.total > 6) {
    fail(`the hub composites ${layerBudget.total} backdrop-filter layers (${layerBudget.counts.join('+')}); the budget is six`);
  }
  log(`the hub composites ${layerBudget.total} backdrop-filter layers (${layerBudget.counts.join(' + ')})`);

  const frameSample = (ms) =>
    evaluate(
      "new Promise((done) => { const gaps = []; let last = performance.now();" +
        ` const end = last + ${ms};` +
        " const step = (now) => { gaps.push(now - last); last = now;" +
        "   if (now < end) requestAnimationFrame(step); else done(gaps); };" +
        " requestAnimationFrame(step); })",
      true
    );
  const frameStats = (gaps) => {
    const sorted = gaps.slice().sort((a, b) => a - b);
    const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
    return {
      frames: gaps.length,
      p50: at(0.5),
      p95: at(0.95),
      max: sorted[sorted.length - 1],
      slow: gaps.filter((gap) => gap > 25).length / gaps.length
    };
  };
  const describeCost = (name, stats) =>
    `${name}: p50 ${stats.p50.toFixed(1)}ms, p95 ${stats.p95.toFixed(1)}ms, ` +
    `max ${stats.max.toFixed(1)}ms, ${Math.round(stats.slow * 100)}% over 25ms (${stats.frames} frames)`;

  await evaluate(
    "(() => { const hub = document.getElementById('hub');" +
      " if (!hub) return 'the hub is not on screen'; hub.scrollTop = Math.round(hub.clientHeight * 0.55);" +
      " return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done('')))); })()",
    true
  );
  await wait(300);
  const costLive = frameStats(await frameSample(1200));
  const hiddenForCost = await evaluate(HIDE_BAND, true);
  if (hiddenForCost) fail(hiddenForCost);
  const costLifted = frameStats(await frameSample(1200));
  const shownForCost = await evaluate(SHOW_BAND, true);
  if (shownForCost) fail(shownForCost);

  const costSheetOpened = await evaluate(
    "(() => { const button = document.getElementById('hub-about');" +
      " if (!button) return 'the hub has no about button'; button.click(); return ''; })()"
  );
  if (costSheetOpened) fail(costSheetOpened);
  await wait(700);
  const costSheet = frameStats(await frameSample(1200));
  const costSheetClosed = await evaluate(
    "(() => { const done = document.querySelector('#about .sheet-done');" +
      " if (!done) return 'the About sheet has no done button'; done.click(); return ''; })()"
  );
  if (costSheetClosed) fail(costSheetClosed);
  await wait(700);

  const costTheme = await evaluate("document.documentElement.dataset.theme");
  const toggled = await evaluate("(() => { window.MergeTheme.toggle(); return ''; })()");
  if (toggled) fail(toggled);
  const costCrossfade = frameStats(await frameSample(700));
  if ((await evaluate("document.documentElement.dataset.theme")) === costTheme) {
    fail('the theme did not change, so the crossfade cost was not measured');
  }
  await evaluate("(() => { window.MergeTheme.toggle(); return ''; })()");
  await wait(700);
  if ((await evaluate("document.documentElement.dataset.theme")) !== costTheme) {
    fail('the theme crossfade did not put the appearance back');
  }

  const costText =
    `${layerBudget.total} backdrop layers (${layerBudget.counts.join('+')}) | ` +
    describeCost('hub with band', costLive) +
    ' | ' +
    describeCost('band lifted', costLifted) +
    ' | ' +
    describeCost('About sheet open', costSheet) +
    ' | ' +
    describeCost('theme crossfade', costCrossfade);
  log(`frame cost on this device — ${costText}`);
  console.log(`::notice title=Frame cost (always-on work)::${costText}`);
  if (lightStrips === darkStrips) {
    fail(`light and dark resolved to the same page colour ${lightStrips}; the appearance did not change`);
  }
  // Leave the app on light: the palette check below measures its own before and
  // after colours, and the rest of the run expects the light appearance.
  await stripsFollow('light');

  // The band has to agree with the page before a palette tap, and it has to
  // follow the tap: this is the exact regression where the bar restyle rewrote
  // the drawable after the report and the band sat on the colour the app opened
  // with until a restart.
  const before = (
    await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--page').trim()")
  ).toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(before)) fail(`the page colour is not a hex value: ${before}`);

  await awaitStrip(before, 'the status-bar band before the palette tap');
  log(`the status-bar band is on the page colour: ${before}`);

  const currentPalette = await evaluate(
    "window.MergeTheme && window.MergeTheme.palette ? window.MergeTheme.palette() : null"
  );
  const targetPalette = ['ocean', 'forest', 'berry'].find((id) => id !== currentPalette) || 'ocean';
  const opener = await evaluate(
    "(() => { const button = document.getElementById('appearance');" +
      " if (!button) return 'the hub has no appearance button'; button.click(); return ''; })()"
  );
  if (opener) fail(opener);

  const swatch = await evaluate(
    '(() => { const option = document.querySelector(' +
      JSON.stringify(`#palettes [data-palette-opt="${targetPalette}"]`) +
      "); if (!option) return 'the appearance sheet has no " + targetPalette + " swatch';" +
      " option.click(); return ''; })()"
  );
  if (swatch) fail(swatch);

  const after = (
    await until(
      `the ${targetPalette} palette to apply`,
      async () => {
        const colour = await evaluate(
          "getComputedStyle(document.documentElement).getPropertyValue('--page').trim()"
        );
        return colour.toLowerCase() !== before ? colour.toLowerCase() : null;
      },
      15000,
      250
    )
  ).toLowerCase();

  // Close the sheet before reading pixels: while it is open its card covers
  // the navigation-bar band, so the bottom sample would be the card's colour
  // rather than the window drawable behind the bars.
  const closed = await evaluate(
    "(() => { const done = document.getElementById('sheet-done');" +
      " if (!done) return 'the appearance sheet has no done button'; done.click(); return ''; })()"
  );
  if (closed) fail(closed);
  // Wait out the sheet's 320ms leave and the fade before sampling.
  await wait(900);

  // The tap must still be in effect once the sheet has gone. A palette that
  // reverted is the app dropping the appearance it just applied, which is a
  // different defect from a strip that kept the previous raster; fail on the
  // app's own state first, so it can never be reported as a stale strip.
  let settled = null;
  try {
    settled = await appearanceState();
  } catch (error) {
    // A dead emulator is not an unreadable page: let the retry path see it
    // rather than spending the strip deadline on a device that is gone.
    if (error instanceof EmulatorLost) throw error;
  }
  if (settled && (settled.palette !== targetPalette || settled.page !== after)) {
    fail(
      `the ${targetPalette} palette did not stick: ${describeAppearance(settled)},` +
        ` expected ${targetPalette} with --page ${after}`
    );
  }
  if (settled) log(`the ${targetPalette} palette is still applied: ${after}`);

  // Poll rather than sleep: the colour crosses the bridge asynchronously, and a
  // slow runner should still pass. A stale strip never matches and reports what
  // it actually showed.
  const deadline = Date.now() + 30000;
  let seenStrip = null;
  while (Date.now() < deadline) {
    seenStrip = await readStrip();
    if (stripOnPage(seenStrip, after)) break;
    await wait(600);
  }
  if (!stripOnPage(seenStrip, after)) {
    // The palette can also go while the strip is sampled; report what the page
    // says it shows with the pixels, so the two causes stay distinguishable.
    let now = null;
    try {
      now = await appearanceState();
    } catch (error) {
      if (error instanceof EmulatorLost) throw error;
    }
    fail(
      `the status-bar band did not follow the ${targetPalette} palette: expected ${after},` +
        ` got top ${seenStrip && seenStrip.top} bottom ${seenStrip && seenStrip.bottom}` +
        (now ? `; ${describeAppearance(now)}` : '')
    );
  }
  log(`the status-bar band followed the ${targetPalette} palette: ${after}`);

  // The page surface itself, not only the strip: the WebView's composited
  // scrollers used to keep the previous appearance's raster, so the hub stayed
  // on the old page colour while every control took the new one.
  // Poll rather than sample once: a screencap is slow enough on a loaded
  // emulator to return a stale frame. A stale surface never matches, and the
  // failure reports what it kept showing.
  const surfaceDeadline = Date.now() + 30000;
  let paletteSurface = null;
  while (Date.now() < surfaceDeadline) {
    try {
      paletteSurface = await readPageSurface();
    } catch (error) {
      // Same reconnect gap as the strip read: retry until the deadline.
      await settleDevice('reading the page surface', 15000);
      continue;
    }
    if (paletteSurface === after) break;
    await wait(600);
  }
  if (paletteSurface !== after) {
    if (!(await deviceLive())) throw new EmulatorLost('reading the page surface: the emulator stopped answering');
    let now = null;
    try {
      now = await appearanceState();
    } catch (error) {
      if (error instanceof EmulatorLost) throw error;
    }
    fail(
      `the page surface did not repaint on the ${targetPalette} palette:` +
        ` expected ${after}, got ${paletteSurface}` +
        (now ? `; ${describeAppearance(now)}` : '')
    );
  }
  log(`the page surface is on the ${targetPalette} palette: ${paletteSurface}`);

  // A configuration change is the other path that rewrites the window: Android
  // re-applies the SystemBars style on a rotation or a day/night switch, and
  // that writes the theme's windowBackground over the page colour. No appearance
  // event fires with it, so the shell has to report the page colour again.
  // Put the page on light first, so a system switch to dark has something to
  // disagree with: the decor resource turns dark while the page must stay light.
  rotationSetting = adb(['shell', 'settings', 'get', 'system', 'accelerometer_rotation']);
  // `cmd uimode` is only present on Android 10 and later. The matrix includes
  // API 24 and 26, where the command is unknown; the rotation below still
  // exercises the configuration-change path there.
  const nightQuery = adbSafe(['shell', 'cmd', 'uimode', 'night']);
  const nightSupported = /Night mode:\s*\w+/i.test(nightQuery);
  nightSetting = nightSupported
    ? (nightQuery.match(/Night mode:\s*(\w+)/i) || [])[1] || 'no'
    : null;
  const reopen = await evaluate(
    "(() => { const button = document.getElementById('appearance');" +
      " if (!button) return 'the hub has no appearance button'; button.click(); return ''; })()"
  );
  if (reopen) fail(reopen);
  const light = await evaluate(
    "(() => { const option = document.querySelector('#sheet [data-theme-opt=\"light\"]');" +
      " if (!option) return 'the appearance sheet has no light option'; option.click(); return ''; })()"
  );
  if (light) fail(light);
  const lightDone = await evaluate(
    "(() => { const done = document.getElementById('sheet-done');" +
      " if (!done) return 'the appearance sheet has no done button'; done.click(); return ''; })()"
  );
  if (lightDone) fail(lightDone);
  await wait(900);
  const lightPage = (
    await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--page').trim()")
  ).toLowerCase();
  await awaitStrip(lightPage, 'the status-bar band before the configuration changes');

  if (nightSupported) {
    log('switching the system to dark while the app stays light');
    await settleDevice('switching the system to dark');
    await adbRetry(['shell', 'cmd', 'uimode', 'night', 'yes'], 'switching the system to dark');
    await settleDevice('switching the system to dark');
    // Android 12+ takes an explicit appearance as the app's own night mode, and
    // the activity theme is pinned to it, so Light keeps the page and the
    // WebView light even when the phone turns dark — the same mode that resolves
    // the launch splash before the page runs. Prove all three layers held their
    // appearance instead of following the system, and name the one that did not.
    const held = await untilHeldLight();
    await awaitStrip(lightPage, 'the status-bar band after the system turned dark');
    log(
      `the system turned dark and the app kept its own light appearance: --page ${lightPage},` +
        ` page theme ${held.theme}, WebView scheme ${held.scheme}`
    );
  } else {
    log('system night mode is not available on this API; skipping that configuration');
  }

  // The hub only proves the cover built. Opening a card is what proves the
  // game screens mount and lay out, so tap Merge and wait for its view: the
  // screen's own marker, a laid-out container, and its title.
  const tapped = await evaluate(
    "(() => { const card = document.querySelector('.home-game[data-game=\"merge\"]');" +
      " if (!card) return 'the hub has no merge card'; card.click(); return ''; })()"
  );
  if (tapped) fail(tapped);

  const mergeScreen =
    "(() => { if (document.body.dataset.screen !== 'merge') return null;" +
    " const view = document.querySelector('main.app'); if (!view) return null;" +
    " const heading = view.querySelector('h1');" +
    " const title = heading ? heading.textContent.trim() : '';" +
    " const height = view.getBoundingClientRect().height;" +
    " return height > 100 && /Merge/.test(title)" +
    " ? { title, height: Math.round(height) } : null; })()";

  const game = await until('the merge screen to render', () => evaluate(mergeScreen), 30000, 250);
  log(`opened Merge from the hub: \"${game.title}\" rendered at ${game.height}px`);

  const haptics = await evaluate(
    "(() => { const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Haptics;" +
      ' return { present: Boolean(plugin), vibrate: Boolean(plugin && typeof plugin.vibrate === "function") }; })()'
  );
  if (!haptics || !haptics.present || !haptics.vibrate) {
    fail('the Haptics plugin is not registered in the WebView bridge');
  }
  log('the Haptics plugin is registered');

  // A JS-only shim could fake the proxy, so the native call has to settle. On a
  // device without a motor it rejects, which still proves the bridge handled
  // it; "not implemented" is the failure this is looking for.
  const call = await evaluate(
    '(async () => { try { await window.Capacitor.Plugins.Haptics.vibrate({ pattern: [12] });' +
      ' return { ok: true }; } catch (error) {' +
      ' return { ok: false, message: String((error && error.message) || error) }; } })()',
    true
  );
  if (!call.ok && /not implemented/i.test(call.message || '')) {
    fail(`the Haptics plugin rejected as unimplemented: ${call.message}`);
  }
  log(`the Haptics call settled: ${call.ok ? 'resolved' : `rejected (${call.message})`}`);

  // System text size. Android renders WebView text at a fixed scale unless the
  // shell asks for the reader's setting, and the shell follows it up to a cap
  // so fixed game chrome keeps its labels. Prove the setting is followed, that
  // the cap holds at the two largest accessibility sizes, and that neither the
  // heading nor a hub control runs off the screen at either one. The expected
  // ratio is derived from what 2.0 resolves to, so a cap change does not need a
  // second number kept in step here.
  await backToHub('before the text-scale checks');

  // A native inset handler that flips the content padding between the system
  // bars and nothing moves the page by 48px every few frames; the whole page
  // jumps, and an IME re-dispatching insets turns it into a flash. One second
  // of frames at the hub has to report one height.
  const steady = await evaluate(
    'new Promise(function (resolve) {' +
      ' const seen = []; let frames = 0;' +
      ' (function tick() {' +
      '   seen.push(innerHeight);' +
      '   frames += 1;' +
      '   if (frames < 60) { requestAnimationFrame(tick); return; }' +
      '   resolve({ min: Math.min.apply(null, seen), max: Math.max.apply(null, seen) });' +
      ' })();' +
      '})',
    true
  );
  if (steady.max - steady.min > 1) {
    fail(`the page height moves without a size change: ${steady.min}-${steady.max}px`);
  }
  log(`the page height is steady at ${steady.max}px`);
  fontScaleSetting = adbSafe(['shell', 'settings', 'get', 'system', 'font_scale']).trim() || null;
  await setFontScale('1.0');
  const baseText = await until(
    'the hub at the default text scale',
    async () => {
      const state = await readTextLayout();
      return state.size > 0 ? state : null;
    },
    20000,
    250
  );
  log(`text at system 1.0: the hub title is ${baseText.size.toFixed(2)}px (${describeTextLayout(baseText)})`);
  // The manifest declares fontScale, so the activity keeps the page and only
  // re-applies the zoom. A reload would drop the player back on the hub.
  const pageStartedAt = await evaluate('performance.timeOrigin');

  async function textScaleCase(value) {
    await setFontScale(value);
    const state = await until(
      `the hub at system font scale ${value}`,
      async () => {
        const now = await readTextLayout();
        return now.size > 0 && Math.abs(now.size - baseText.size) > 0.01 ? now : null;
      },
      20000,
      200
    );
    if (state.overflow > 0) {
      fail(`at system font scale ${value} the hub scrolls sideways by ${state.overflow}px`);
    }
    if (state.wide.length) {
      const edge = (list) => list.map((el) => `${el.name} ${el.left}..${el.right}`).join(', ');
      fail(
        `at system font scale ${value} hub content sits outside the viewport (${describeTextLayout(state)}):` +
          ` ${state.shifted} control(s) shifted left, ${state.beyond} past the right edge;` +
          ` leftmost ${edge(state.leftmost)}; rightmost ${edge(state.rightmost)};` +
          ` ${state.wide.join(', ')}`
      );
    }
    return state;
  }

  const largeText = await textScaleCase('1.5');
  const largestText = await textScaleCase('2.0');
  const ratioLarge = largeText.size / baseText.size;
  const ratioLargest = largestText.size / baseText.size;
  // 2.0's ratio is the cap. 1.5 must resolve to its own setting or to that same
  // cap, never to something in between or above it.
  if (Math.abs(ratioLarge - Math.min(1.5, ratioLargest)) > 0.03) {
    fail(
      `the system text scale and its cap disagree: 1.5 gives ${ratioLarge.toFixed(2)}x,` +
        ` 2.0 gives ${ratioLargest.toFixed(2)}x`
    );
  }
  if (ratioLargest < 1.2 || ratioLargest > 2.05) {
    fail(`the system text scale is not followed: 2.0 gives ${ratioLargest.toFixed(2)}x`);
  }
  const pageStartedAfter = await evaluate('performance.timeOrigin');
  if (pageStartedAfter !== pageStartedAt) {
    fail('changing the system text size reloaded the page; fontScale is not kept by the activity');
  }
  log(
    `text follows the system size and its cap: 1.5 -> ${largeText.size.toFixed(2)}px` +
      ` (${ratioLarge.toFixed(2)}x), 2.0 -> ${largestText.size.toFixed(2)}px (${ratioLargest.toFixed(2)}x)`
  );

  // The hub check only sees the hub: a fixed game board can still clip a digit
  // while every hub control fits. Sudoku is the tightest grid in the app, so
  // open it at the largest system size and fail if any digit is taller or wider
  // than the cell that paints it. This is the check that would catch the cap
  // being raised past the point the board can hold.
  //
  // The board is built empty and the puzzle is generated on a 30ms timer, so
  // waiting for 81 cells alone measured the empty grid — 0px type in a 0px
  // cell, which passed without checking a digit. Wait for a real puzzle's
  // clues in laid-out cells, and measure the digit's inked box rather than the
  // cell's scroll size: a centred glyph overflows both sides but only the right
  // half reaches scrollWidth, and a line box too tall for a centred grid item
  // does not grow scrollHeight at all. Nor is the line box the digit: with
  // line-height 1 it is a full em and ran 1.8px past the cell on the 640dp
  // emulator while the painted digits sat well inside it.
  const openedSudoku = await evaluate(
    '(() => { const card = document.querySelector(\'.home-game[data-game="sudoku"]\');' +
      " if (!card) return 'the hub has no Sudoku card';" +
      ' card.click(); return ""; })()'
  );
  if (openedSudoku) fail(openedSudoku);
  // scrollWidth/scrollHeight round up; a 1px difference is the fractional
  // edge of a 25.9px cell, not a clipped digit. Anything larger fails.
  // A valid Sudoku has at least 17 clues; every level here deals 24 or more.
  // Fewer than that is a board that has not installed its puzzle yet.
  const MIN_CLUES = 17;
  const sudoku = await until(
    'the Sudoku board at system font scale 2.0 with its puzzle laid out',
    () =>
      evaluate(
        "(() => { const cells = document.querySelectorAll('#sudoku-board .sudoku-cell');" +
          ' if (cells.length !== 81) return null;' +
          ' const tiles = [].slice.call(cells);' +
          ' const filled = tiles.filter(function (tile) { return /^[1-9]$/.test(tile.textContent.trim()); });' +
          ` if (filled.length < ${MIN_CLUES}) return null;` +
          ' const box = tiles[0].getBoundingClientRect();' +
          ' if (box.width < 1 || box.height < 1) return null;' +
          ' const ctx = document.createElement("canvas").getContext("2d");' +
          ' if (!ctx) throw new Error("no 2d canvas to measure the digits");' +
          ' const over = []; let worst = 0; let ink = 0; let font = 0; let cell = 0;' +
          ' filled.forEach(function (tile) {' +
          '   const style = getComputedStyle(tile);' +
          '   const size = parseFloat(style.fontSize);' +
          '   ctx.font = style.fontStyle + " " + style.fontWeight + " " + style.fontSize + " " + style.fontFamily;' +
          '   const got = parseFloat((/(\\d+(?:\\.\\d+)?)px/.exec(ctx.font) || [0, "0"])[1]);' +
          '   if (Math.abs(got - size) > 0.5) throw new Error("the canvas refused the cell font: " + ctx.font);' +
          '   const measured = ctx.measureText(tile.textContent.trim());' +
          '   const inkWide = measured.actualBoundingBoxLeft + measured.actualBoundingBoxRight;' +
          '   const inkTall = measured.actualBoundingBoxAscent + measured.actualBoundingBoxDescent;' +
          '   const wide = inkWide - tile.clientWidth;' +
          '   const tall = inkTall - tile.clientHeight;' +
          '   ink = Math.max(ink, inkTall);' +
          '   font = Math.max(font, size);' +
          '   cell = Math.max(cell, tile.clientHeight);' +
          '   worst = Math.max(worst, wide, tall);' +
          '   if (wide > 1 || tall > 1) {' +
          "     over.push({ index: Number(tile.dataset.index), text: tile.textContent.trim(), by: Math.max(wide, tall) });" +
          '   }' +
          ' });' +
          ' return { cells: tiles.length, filled: filled.length, worst: worst, ink: ink, font: font, cell: cell, over: over.slice(0, 6) }; })()'
      ),
    20000,
    250
  );
  if (sudoku.over.length) {
    fail(
      'at system font scale 2.0 a Sudoku digit does not fit the cell that paints it:' +
        sudoku.over.map((cell) => ` cell ${cell.index} "${cell.text}" by ${cell.by}px`).join(',')
    );
  }
  log(
    `no Sudoku digit overflows its cell at system 2.0 (${sudoku.filled} of ${sudoku.cells} cells inked,` +
      ` ${sudoku.ink.toFixed(2)}px ink of a ${sudoku.font.toFixed(2)}px em in a ${sudoku.cell}px cell,` +
      ` worst ${sudoku.worst.toFixed(2)}px)`
  );
  await backToHub('after the Sudoku cell check');

  // Leave the page at its design size for the shortcut checks; the original
  // setting is restored in the cleanup.
  await setFontScale('1.0');
  await until(
    'the hub to return to the design text size',
    async () => {
      const now = await readTextLayout();
      return Math.abs(now.size - baseText.size) <= 0.01 ? now : null;
    },
    20000,
    200
  );

  // Water Sort is why the 6.1 fallback exists. The API 30 and 33 WebViews
  // reject every color-mix declaration, so the glass border and tint, the
  // liquid ramps and the selected/target rings only paint through the
  // @supports fallback. Open the game, reset it to level 1 through its own
  // reset sheet so the empty tubes give the selection real targets, and read
  // back what the screen paints: a dropped fallback leaves no border, no
  // background image or no ring.
  const openedWater = await evaluate(
    '(() => { const card = document.querySelector(\'.home-game[data-game="water"]\');' +
      " if (!card) return 'the hub has no Water Sort card'; card.click(); return ''; })()"
  );
  if (openedWater) fail(openedWater);
  await until(
    'the Water Sort screen and its tubes',
    () =>
      evaluate(
        "(() => { if (document.body.dataset.screen !== 'water') return null;" +
          " const screen = document.getElementById('water');" +
          ' if (!screen || screen.hidden) return null;' +
          ' return document.querySelectorAll("#water-tubes .water-tube").length >= 4 ? true : null; })()'
      ),
    20000,
    250
  );
  const waterReset = await evaluate(
    "(() => { const button = document.querySelector('#water .play-reset');" +
      " if (!button) return 'Water Sort has no reset control'; button.click(); return ''; })()"
  );
  if (waterReset) fail(waterReset);
  await until(
    'the Water Sort reset sheet',
    () =>
      evaluate(
        "(() => { const sheet = document.getElementById('reset-sheet');" +
          ' return sheet && !sheet.hidden ? true : null; })()'
      ),
    10000,
    150
  );
  const waterResetConfirm = await evaluate(
    "(() => { const button = document.getElementById('reset-confirm');" +
      " if (!button) return 'the reset sheet has no confirm button'; button.click(); return ''; })()"
  );
  if (waterResetConfirm) fail(waterResetConfirm);
  // 7.0 paints the liquid on one canvas, so a fresh board is a level label,
  // its tubes and a canvas with liquid pixels, not DOM bands.
  function waterPainted() {
    return evaluate(
      "(() => { const sheet = document.getElementById('reset-sheet');" +
        ' if (sheet && !sheet.hidden) return null;' +
        " const level = document.getElementById('water-level');" +
        " if (!level || level.textContent.trim() !== '1') return null;" +
        ' const tubes = document.querySelectorAll("#water-tubes .water-tube");' +
        " const canvas = document.getElementById('water-canvas');" +
        ' if (tubes.length < 4 || !canvas || !canvas.width || !canvas.height) return null;' +
        " const ctx = canvas.getContext('2d'); if (!ctx) return null;" +
        ' const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;' +
        ' let painted = 0;' +
        ' for (let i = 3; i < data.length; i += 4 * 97) if (data[i] > 0) painted += 1;' +
        ' if (!painted) return null;' +
        ' return { tubes: tubes.length, painted: painted }; })()'
    );
  }
  const water = await until(
    'a fresh Water Sort level with its canvas painted',
    waterPainted,
    20000,
    200
  );
  const waterPaint = await evaluate(
    "(() => { const flat = !(window.CSS && CSS.supports && CSS.supports('background', 'color-mix(in srgb, red 50%, transparent)'));" +
      " const tube = document.querySelector('#water-tubes .water-tube');" +
      " const glass = tube && tube.querySelector('.water-glass');" +
      " if (!glass) return { problem: 'the first Water Sort tube has no glass' };" +
      ' const style = getComputedStyle(glass);' +
      " const alpha = function (colour) { if (colour === 'transparent') return 0;" +
      "   const open = colour.indexOf('('); if (open === -1) return 1;" +
      "   const parts = colour.slice(open + 1, -1).split(',');" +
      '   return parts.length > 3 ? parseFloat(parts[3]) : 1; };' +
      ' const canvas = document.getElementById(\'water-canvas\');' +
      ' const ctx = canvas && canvas.getContext(\'2d\');' +
      ' if (!ctx) return { problem: \'the Water Sort board has no canvas\' };' +
      ' const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;' +
      ' let painted = 0;' +
      ' for (let i = 3; i < pixels.length; i += 4 * 97) if (pixels[i] > 0) painted += 1;' +
      ' tube.click();' +
      ' return { flat: flat, borderStyle: style.borderTopStyle,' +
      '   borderTop: parseFloat(style.borderTopWidth), borderSide: parseFloat(style.borderLeftWidth),' +
      '   borderColour: style.borderTopColor, borderAlpha: alpha(style.borderTopColor),' +
      '   tint: style.backgroundColor, background: style.backgroundImage,' +
      "   painted: painted, problem: '' }; })()"
  );
  if (waterPaint.problem) fail(waterPaint.problem);
  if (
    waterPaint.borderStyle !== 'solid' ||
    !(waterPaint.borderTop > 0) ||
    !(waterPaint.borderSide > 0) ||
    !(waterPaint.borderAlpha > 0)
  ) {
    fail(
      `the Water Sort glass paints no border (${waterPaint.borderStyle}` +
        ` ${waterPaint.borderTop}/${waterPaint.borderSide}px, ${waterPaint.borderColour})`
    );
  }
  if (waterPaint.background.indexOf('linear-gradient') === -1 || waterPaint.tint === 'rgba(0, 0, 0, 0)') {
    fail(`the Water Sort glass paints no tint (${waterPaint.tint}, ${waterPaint.background})`);
  }
  if (!waterPaint.painted) fail('the Water Sort canvas painted no liquid');
  if (waterPaint.flat && waterPaint.borderAlpha < 0.25) {
    fail(
      'the flat-palette fallback did not paint the Water Sort glass:' +
        ` border alpha ${waterPaint.borderAlpha} (${waterPaint.borderColour})`
    );
  }
  const waterRing = await until(
    'the selected Water Sort tube and its pour targets',
    () =>
      evaluate(
        "(() => { const selected = document.querySelectorAll('#water-tubes .water-tube.is-selected');" +
          ' if (selected.length !== 1) return null;' +
          " const ring = getComputedStyle(selected[0].querySelector('.water-glass')).boxShadow;" +
          " const targets = [].slice.call(document.querySelectorAll('#water-tubes .water-tube.is-target'));" +
          ' if (!targets.length) return null;' +
          " const dot = getComputedStyle(targets[0], '::after');" +
          ' return { ring: ring, targets: targets.length, dot: dot.boxShadow,' +
          "   pressed: selected[0].getAttribute('aria-pressed') }; })()"
      ),
    10000,
    200
  );
  const ringWidth = waterPaint.flat ? 1 : 3;
  if (waterRing.ring.indexOf(`0px 0px 0px ${ringWidth}px`) === -1 || waterRing.ring.indexOf('inset') !== -1) {
    fail(`the selected Water Sort tube has no ${ringWidth}px ring: ${waterRing.ring}`);
  }
  const targetWidth = waterPaint.flat ? 1 : 4;
  if (waterRing.dot.indexOf(`0px 0px 0px ${targetWidth}px`) === -1) {
    fail(`the Water Sort targets have no ${targetWidth}px dot ring: ${waterRing.dot}`);
  }
  if (waterRing.pressed !== 'true') fail('the selected Water Sort tube is not pressed for assistive tech');
  log(
    `Water Sort paints from the ${waterPaint.flat ? 'flat fallback' : 'color-mix path'}:` +
      ` ${waterPaint.borderTop}/${waterPaint.borderSide}px glass border, ${water.tubes} tubes,` +
      ` ${waterPaint.painted} painted canvas samples, ${waterRing.targets} target ring(s)`
  );
  await backToHub('after the Water Sort check');

  // Long-press shortcuts. The cold cases force-stop first, so the action is
  // delivered before the page exists; consuming it before the page's own
  // initRoute used to open a card that initRoute then replaced with the hub.
  // The warm case must arrive through onNewIntent, in the process already
  // running, not by starting the activity again.
  const warmPid = appPid();
  startActivity('sudoku');
  await until(
    'the warm Sudoku shortcut to route',
    () => evaluate("document.body.dataset.screen === 'sudoku' && Boolean(document.getElementById('sudoku-board'))"),
    30000,
    250
  );
  if (appPid() !== warmPid) fail('the warm shortcut restarted the app instead of reaching onNewIntent');
  log('a warm shortcut reached onNewIntent and opened Sudoku');

  await backToHub('after the warm shortcut');
  await assertNoReplay('after a warm shortcut');

  await startAndProveLaunch('fruit');
  const fruit = await until(
    'the cold Fruit Merge shortcut to route',
    () =>
      evaluate(
        "(() => { if (document.body.dataset.screen !== 'fruit') return null;" +
          " const view = document.getElementById('fruit');" +
          ' if (!view || view.hidden) return null;' +
          " const board = document.getElementById('fruit-canvas');" +
          ' return board ? { width: Math.round(board.getBoundingClientRect().width) } : null; })()'
      ),
    30000,
    250
  );
  log(`a cold shortcut opened Fruit Merge (${fruit.width}px board)`);
  await backToHub('after the cold shortcut');
  await assertNoReplay('after a cold start');

  await startAndProveLaunch('gauntlet');
  const gauntlet = await until(
    'the cold Daily Gauntlet shortcut to start its run',
    () =>
      evaluate(
        '(() => { const state = window.SixfoldGauntlet && window.SixfoldGauntlet.summary();' +
          ' if (!state || !state.active) return null;' +
          ' return document.body.dataset.screen === state.current' +
          ' ? { game: state.current, index: state.index } : null; })()'
      ),
    30000,
    250
  );
  log(`a cold shortcut started the Daily Gauntlet on ${gauntlet.game} (round ${gauntlet.index + 1}/6)`);
  await backToHub('after the Daily Gauntlet shortcut');

  // Both returns from the legal page. This runs late, after the palette, text
  // and shortcut checks, because each return loads the app document again; the
  // rotation below is the only step left and it re-reads the page's own colour.
  await assertLegalReturn('link');
  await assertLegalReturn('back');

  // The rotation is the last step. Returning to portrait is the same
  // configuration pass in reverse, but this emulator's SwiftShader render
  // thread segfaults on the return (a host crash, not an app crash), and the
  // reverse pass proves nothing the forward one did not. The cleanup below
  // still puts the device back, best effort, after the result is decided.
  //
  // Anchor the colour to what the page is painting now. The shortcut cold
  // starts above reopen the app, and a fresh launch resolves the appearance
  // it finds rather than necessarily keeping the light theme this run chose
  // earlier; comparing against a colour captured before those launches would
  // report the app's own restored appearance as a stale strip.
  const rotationPage = (
    await evaluate("getComputedStyle(document.documentElement).getPropertyValue('--page').trim()")
  ).toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(rotationPage)) fail(`the page colour is not a hex value: ${rotationPage}`);
  await awaitStrip(rotationPage, 'the strip before rotating');
  log('rotating the device');
  adb(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0']);
  await adbRetry(['shell', 'settings', 'put', 'system', 'user_rotation', '1'], 'rotating to landscape');
  await settleDevice('rotating to landscape');
  await until('the WebView to turn landscape', () => evaluate('innerWidth > innerHeight'), 30000, 250);
  await awaitStrip(rotationPage, 'the strip after rotating to landscape');
  log('the strip stayed on the page colour through the rotation');

  if (currentSession) currentSession.socket.close();
  asserted = true;
  log('the Android shell starts, renders and exposes its native plugins');
} catch (error) {
  if (error instanceof AppRemoved) {
    const evidence = error.evidence || {};
    if (evidence.crashed) {
      console.error(`::error::${error.message}`);
      if (evidence.line) console.error(`::error::the platform's record: ${evidence.line}`);
      console.error('::error::this was a crash or an ANR in the app, so it is not retried');
      process.exit(1);
    }
    if (!evidence.external) {
      console.error(`::error::${error.message}`);
      if (evidence.line) console.error(`::error::the platform's record: ${evidence.line}`);
      console.error('::error::no platform kill explains it, so it is reported as an app failure');
      process.exit(1);
    }
    // A platform removal is not the app's failure: the smoke repeats the
    // assertion on the same boot and that repeat decides the row. Reporting it
    // as an error left a green run with red annotations on every push, so the
    // diagnostics are warnings and only a repeat that fails is annotated as an
    // error.
    console.warn(`::warning::${error.message}`);
    if (evidence.line) console.warn(`::warning::the platform's record: ${evidence.line}`);
    console.warn('::warning::the platform removed the app; the smoke will repeat the assertion on this boot');
    process.exit(APP_REMOVED);
  }
  if (error instanceof EmulatorLost) {
    console.error(`::error::${error.message}`);
    console.error('::error::the emulator went away before the app could repaint; the smoke will restart it');
    process.exit(EMULATOR_GONE);
  }
  fail(error.message);
} finally {
  // The smoke may have turned the emulator to landscape and to night mode. Put
  // the device back the way it was found, so a local run is not left changed.
  try {
    // If the emulator died on the final rotation, the device is gone; waiting
    // out every retry would only delay a run that has already passed.
    if (await settleDevice('restoring the device settings', 15000)) {
      if (rotationSetting !== null) {
        await adbRetry(['shell', 'settings', 'put', 'system', 'accelerometer_rotation', rotationSetting], 'restoring the rotation setting', 3, false);
      }
      await adbRetry(['shell', 'settings', 'put', 'system', 'user_rotation', '0'], 'restoring the portrait rotation', 3, false);
      if (nightSetting !== null) {
        await adbRetry(['shell', 'cmd', 'uimode', 'night', nightSetting], 'restoring the system night mode', 3, false);
      }
      if (fontScaleSetting !== null) {
        await adbRetry(['shell', 'settings', 'put', 'system', 'font_scale', fontScaleSetting], 'restoring the system font scale', 3, false);
      }
    }
  } catch (error) {
    // Best effort: the job's exit status is what matters.
  }
  if (forwarded) {
    try {
      adb(['forward', '--remove', `tcp:${PORT}`]);
    } catch (error) {
      // Best effort: the job's exit status is what matters.
    }
  }
}
