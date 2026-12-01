/* Theme (auto / light / dark), colour palettes and browser chrome. */
(function () {
  'use strict';

  const THEME_KEY = 'merge2048.theme';
  const PALETTE_KEY = 'merge2048.palette';
  // The seed behind the two colour sources that are not fixed ramps. The
  // wallpaper's own colour is cached so a restart shows the right palette
  // before the native plugin has answered.
  const WALLPAPER_KEY = 'merge2048.palette.wallpaper';
  const WALLPAPER_COLORS_KEY = 'merge2048.palette.wallpaper.colors';
  const CUSTOM_KEY = 'merge2048.palette.custom';

  // The hand-tuned "Warm" ramp, one colour per tile for 2 … 2048.
  const WARM = [
    '#f3ecdf', '#f0e3c8', '#efb07a', '#ee9563', '#ec7c55', '#e85f3b',
    '#e7c364', '#e3b94a', '#dcab30', '#cf9822', '#b9801a'
  ];

  // Red is a hand-tuned ramp rather than a hue-shifted Warm ramp: the deepest
  // Warm tiles are gold, and shifting them by a few degrees left them orange.
  const RED = [
    '#f8e9e5', '#f4d3cc', '#f0b0a4', '#ec8c7c', '#e86b5b', '#e24b46',
    '#d6383a', '#c42b32', '#ab222b', '#8f1a23', '#70131b'
  ];

  // The seven accent colours the collection games use for tubes, fruit, marks
  // and mine numbers. They follow the selected palette just like the tiles.
  const GAME_ACCENTS = [
    '#e85f3b', '#e3a92f', '#8bbd54', '#39a9a1', '#5b8fd5', '#9a6bb5', '#d96b8a'
  ];

  // Other palettes are the warm colours hue-shifted, so they keep the same
  // brightness curve and stay equally readable. Red uses its own ramp.
  const PALETTES = [
    { id: 'warm', label: 'Warm' },
    { id: 'ocean', label: 'Ocean', shift: 196 },
    { id: 'forest', label: 'Forest', shift: 104 },
    { id: 'berry', label: 'Berry', shift: 296 },
    { id: 'dusk', label: 'Dusk', shift: 252 },
    { id: 'red', label: 'Red', ramp: RED, shift: -14, satScale: 1.04 }
  ];

  // Page chrome colours that pick up the palette, page background included.
  const PAGE_VARS = ['--page', '--panel', '--sheet-bg', '--overlay'];

  const root = document.documentElement;
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const state = { theme: 'auto', palette: 'warm', wallpaper: '#e85f3b', custom: '#e85f3b', wallpaperColors: [] };

  try {
    const savedTheme = localStorage.getItem(THEME_KEY);
    if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'auto') state.theme = savedTheme;
    const savedPalette = localStorage.getItem(PALETTE_KEY);
    // Mono was retired in 6.0 in favour of Red. A reader who had chosen it
    // should land on the new red ramp rather than silently back on Warm.
    if (savedPalette === 'mono') {
      state.palette = 'red';
      localStorage.setItem(PALETTE_KEY, 'red');
    } else if (PALETTES.some(function (p) { return p.id === savedPalette; }) ||
      savedPalette === 'wallpaper' || savedPalette === 'custom') state.palette = savedPalette;
    const savedWallpaper = normalizeHex(localStorage.getItem(WALLPAPER_KEY));
    if (savedWallpaper) state.wallpaper = savedWallpaper;
    const savedWallpaperColors = JSON.parse(localStorage.getItem(WALLPAPER_COLORS_KEY) || 'null');
    state.wallpaperColors = normalizeColours(savedWallpaperColors);
    if (!state.wallpaperColors.length && savedWallpaper) state.wallpaperColors = [savedWallpaper];
    const savedCustom = normalizeHex(localStorage.getItem(CUSTOM_KEY));
    if (savedCustom) state.custom = savedCustom;
  } catch (err) {
    /* storage blocked — defaults are fine */
  }

  /* ---------- appearance cross-fade ---------- */

  // A theme or palette switch repaints every surface at once. The class below
  // is what turns on the colour transitions at the end of v5.css: they are
  // raised for the length of one switch and taken away again, so the app pays
  // nothing for them while it is being played.
  const FADE_MS = 160;
  let fadeTimer = 0;

  function endCrossFade() {
    window.clearTimeout(fadeTimer);
    fadeTimer = 0;
    root.classList.remove('is-theme-fading');
  }

  function isNativeShell() {
    return Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  }

  function crossFade() {
    // A page set to reduced motion, or one the launch script already put on
    // the light paint path, keeps the instant switch it had.
    if (window.SixfoldMotion && window.SixfoldMotion.reduced()) return;
    if (window.MergePerf && window.MergePerf.lite) return;
    // The shell fades too: its WebView composites each faded surface
    // separately, which used to leave a page on an in-between colour until
    // something forced a repaint. repaintNativePage() promotes those surfaces
    // for the length of the switch, so the layer carries the new colours.
    root.classList.add('is-theme-fading');
    window.clearTimeout(fadeTimer);
    fadeTimer = window.setTimeout(endCrossFade, FADE_MS + 60);
  }

  // The launch call lands under the splash, where a fade would only add work
  // to the first paint. Every later switch — a swatch, a theme button or the
  // phone turning to dark at sunset — is a real change and gets the fade.
  function switchIsVisible(persist) {
    return Boolean(persist) || root.classList.contains('home-ready');
  }

  // Copy set from code goes through the same catalog as the document pass,
  // so a panel opened after a language change is not left in English.
  function tr(value) {
    return window.SixfoldI18n ? window.SixfoldI18n.t(value) : value;
  }

  /* ---------- colour helpers ---------- */

  function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    if (max !== min) {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return [h, s, l];
  }

  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let rgb;
    if (h < 60) rgb = [c, x, 0];
    else if (h < 120) rgb = [x, c, 0];
    else if (h < 180) rgb = [0, c, x];
    else if (h < 240) rgb = [0, x, c];
    else if (h < 300) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    return '#' + rgb.map(function (v) {
      const n = Math.max(0, Math.min(255, Math.round((v + m) * 255)));
      return (n < 16 ? '0' : '') + n.toString(16);
    }).join('');
  }

  // The fixed ramps plus the two sources built at runtime: the wallpaper's
  // colour and a hex the reader chose. Keeping them in one list means the
  // rest of the module (swatches, persistence, the colour read-back for the
  // browser chrome) never needs a second branch.
  let dynamicPalettes = [];

  function allPalettes() {
    return PALETTES.concat(dynamicPalettes);
  }

  function activePalette() {
    const all = allPalettes();
    return all.filter(function (p) { return p.id === state.palette; })[0] || PALETTES[0];
  }

  // #rgb or #rrggbb in, a lowercase #rrggbb out, or null.
  function normalizeHex(value) {
    const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value || '').trim());
    if (!match) return null;
    let raw = match[1].toLowerCase();
    if (raw.length === 3) raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
    return '#' + raw;
  }

  // The wallpaper reader returns primary, secondary and tertiary. Keep them
  // deduplicated and ordered, and never more than the three Android supplies:
  // the ramp uses them as anchor colours, so a repeated anchor would waste a
  // third of the board's range.
  function normalizeColours(value) {
    const source = Array.isArray(value) ? value : [value];
    const seen = {};
    return source.map(normalizeHex).filter(function (hex) {
      if (!hex || seen[hex]) return false;
      seen[hex] = true;
      return true;
    }).slice(0, 3);
  }

  // A palette built from one real colour: the warm ramp keeps its brightness
  // curve and takes the seed's hue. Saturation and lightness follow the seed
  // only part of the way — a wallpaper that is almost white still has to leave
  // the board readable, and a neon one must not turn every tile into a lamp.
  function seededPalette(id, label, seed) {
    const value = normalizeHex(seed) || '#e85f3b';
    const n = parseInt(value.slice(1), 16);
    const hsl = rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
    return {
      id: id,
      label: label,
      seed: value,
      // The ramp's middle tile sits near 14°, so starting there puts the seed's
      // hue where the strongest tile is and keeps the light and deep ends
      // leaning the way the hand-tuned ramp does.
      shift: hsl[0] - 14,
      satScale: Math.max(0.62, Math.min(1.18, 0.58 + hsl[1] * 0.78)),
      lightShift: Math.max(-0.06, Math.min(0.06, (hsl[2] - 0.5) * 0.16))
    };
  }

  // A wallpaper palette keeps one hue: the primary colour Android extracted.
  // Android also reports a secondary and tertiary colour, but those are often
  // complementary accents from elsewhere in the image; mixing them into the
  // board made a green wallpaper produce red and purple tiles. Every tile and
  // game accent is a shade of the primary colour instead. Lightness still comes
  // from the hand-tuned ramp, so a dark wallpaper cannot erase the numbers and
  // a pale one cannot wash out the board.
  function wallpaperPalette(id, label, seed, colours) {
    const anchors = normalizeColours(colours);
    const primary = normalizeHex(seed) || anchors[0] || '#e85f3b';
    const base = seededPalette(id, label, primary);
    const n = parseInt(primary.slice(1), 16);
    const hsl = rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
    const saturation = Math.max(0.28, Math.min(0.88, hsl[1] * 0.92));
    // Seven steps of the one hue keep the collection's cards and the games'
    // pieces distinguishable without borrowing a second colour from the image.
    const accentLightness = [0.66, 0.58, 0.50, 0.42, 0.70, 0.54, 0.46];
    base.anchors = [primary];
    base.colors = [primary];
    // Keep the hand-tuned ramp's lightness curve, but pin every step to the
    // primary hue. Recolouring the Warm ramp by hue-shift would leave the
    // light and gold ends pointing at their own hues, which is how a green
    // wallpaper ended up with blue and cyan tiles.
    base.ramp = WARM.map(function (hex) {
      const value = parseInt(hex.slice(1), 16);
      const source = rgbToHsl((value >> 16) & 255, (value >> 8) & 255, value & 255);
      const tileSaturation = Math.max(0.08, Math.min(0.88, source[1] * 0.7 + hsl[1] * 0.3));
      const tileLightness = Math.max(0.10, Math.min(0.94, source[2] + (hsl[2] - 0.5) * 0.10));
      return hslToHex(hsl[0], tileSaturation, tileLightness);
    });
    base.accents = accentLightness.map(function (lightness) {
      return hslToHex(hsl[0], saturation, lightness);
    });
    base.inkLow = hslToHex(hsl[0], 0.14, 0.38);
    return base;
  }

  function setDynamicPalette(id, label, seed) {
    const palette = seededPalette(id, label, seed);
    dynamicPalettes = dynamicPalettes.filter(function (p) { return p.id !== id; }).concat([palette]);
    return palette;
  }

  function setWallpaperPalette(seed, colours) {
    const palette = wallpaperPalette('wallpaper', tr('Wallpaper'), seed, colours);
    dynamicPalettes = dynamicPalettes.filter(function (p) { return p.id !== 'wallpaper'; }).concat([palette]);
    return palette;
  }

  function dynamicPalette(id) {
    return dynamicPalettes.filter(function (p) { return p.id === id; })[0] || null;
  }

  // Recolours #rrggbb or #rrggbbaa for the given palette, keeping alpha.
  function recolor(hex, palette) {
    const value = String(hex).trim();
    const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
    if (!match) return hex;
    if (!palette.ramp && !palette.shift && !palette.satScale && !palette.lightShift) return value;

    const alpha = match[2] ? match[2].toLowerCase() : '';
    const n = parseInt(match[1], 16);
    const hsl = rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
    if (palette.ramp) {
      const warmIndex = WARM.indexOf(match[1].toLowerCase());
      if (warmIndex !== -1) return palette.ramp[warmIndex] + alpha;
      const accentIndex = GAME_ACCENTS.indexOf(match[1].toLowerCase());
      if (accentIndex !== -1 && palette.accents) return palette.accents[accentIndex] + alpha;
    }
    const hue = hsl[0] + (palette.shift || 0);
    const saturation = Math.max(0, Math.min(1, hsl[1] * (palette.satScale || 1)));
    // The clamp keeps a seed at either end from pushing the page's own light
    // or dark base past pure white or black, where a tint would vanish.
    const lightness = Math.max(0.06, Math.min(0.96, hsl[2] + (palette.lightShift || 0)));
    return hslToHex(hue, saturation, lightness) + alpha;
  }

  // Page surfaces take the wallpaper's colour at a much lower saturation than
  // the board. The board can be vivid; a full-strength wall colour behind every
  // panel would make the app look like a different theme and hurt contrast.
  function tintSurface(hex, palette) {
    if (!palette.anchors) return recolor(hex, palette);
    const value = String(hex).trim();
    const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
    if (!match) return hex;
    const alpha = match[2] ? match[2].toLowerCase() : '';
    const n = parseInt(match[1], 16);
    const source = rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
    const a = parseInt(palette.anchors[0].slice(1), 16);
    const anchor = rgbToHsl((a >> 16) & 255, (a >> 8) & 255, a & 255);
    const saturation = Math.max(0, Math.min(0.4, anchor[1] * 0.34 + source[1] * 0.16));
    const lightness = Math.max(0.06, Math.min(0.96, source[2] + (anchor[2] - 0.5) * 0.08));
    return hslToHex(anchor[0], saturation, lightness) + alpha;
  }

  /* ---------- page tint ---------- */

  function tintPage() {
    PAGE_VARS.forEach(function (name) {
      root.style.removeProperty(name);
    });
    const computed = getComputedStyle(root);
    const bases = PAGE_VARS.map(function (name) {
      return [name, computed.getPropertyValue(name).trim()];
    });
    const palette = activePalette();
    // The hub's cover thumbnails are the collection's artwork, not the page. A
    // wallpaper palette is one hue, so those covers keep the page colour the
    // card had before the tint (home.css reads this pair) while everything
    // around them still follows the wallpaper.
    if (palette.anchors) {
      root.style.setProperty('--cover-page', computed.getPropertyValue('--page').trim());
      root.style.setProperty('--cover-panel', computed.getPropertyValue('--panel').trim());
    } else {
      root.style.removeProperty('--cover-page');
      root.style.removeProperty('--cover-panel');
    }
    if (!palette.ramp && !palette.anchors && !palette.shift) return;

    bases.forEach(function (pair) {
      if (!/^#[0-9a-f]{6,8}$/i.test(pair[1])) return;
      root.style.setProperty(pair[0], tintSurface(pair[1], palette));
    });
  }

  /* ---------- browser chrome ---------- */

  // The two flat page colours, used only if --page has not resolved yet.
  const PAGE_BASE = { light: '#f6f1e8', dark: '#1a1918' };

  // The window surface takes a six- or eight-digit hex; a custom property is
  // kept exactly as written, so a #fff in the cascade has to be expanded first.
  function pageHex(value) {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(String(value || '').trim());
    if (!match) return null;
    const raw = match[1].toLowerCase();
    if (raw.length === 3) return '#' + raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
    return '#' + raw;
  }

  // The page colour for the theme, palette and contrast in use. Reading --page
  // back from the cascade, rather than recolouring a second copy of the bases,
  // keeps the bar, the manifest and the window surface on the colour the page
  // actually paints: high contrast replaces --page with pure white or black, and
  // a palette tints whatever value resolved. It is a style read, not a layout
  // read, so a swatch still repaints the bar in the same task.
  function chromeColour() {
    return pageHex(getComputedStyle(root).getPropertyValue('--page'))
      || tintSurface(root.dataset.theme === 'dark' ? PAGE_BASE.dark : PAGE_BASE.light, activePalette());
  }

  // The colour the page actually painted, kept with the appearance it belongs
  // to. The next launch reads it in the head, before any script has resolved a
  // palette, so the first frame is the page colour instead of the flat
  // light/dark base — otherwise a tinted palette opened on the base colour and
  // flipped to its own once theme.js ran, which read as a flash in the middle
  // of the launch.
  const LAUNCH_PAGE_KEY = 'merge2048.page';

  // The window surface behind the WebView is only seen at the edges while a
  // system animation runs, so it has to follow the page and not the phone's
  // day/night setting. One report per distinct colour: the appearance paths
  // already repaint through refreshPage, so without this memo the same colour
  // would cross the bridge twice. A browser ignores this entirely.
  let reportedSurface = null;

  function paintWindowSurface(bg) {
    if (bg === reportedSurface) return;
    const native = window.Capacitor && window.Capacitor.Plugins;
    const plugin = native && native.WindowSurface;
    if (!plugin || typeof plugin.setColor !== 'function') return;
    reportedSurface = bg;
    try {
      const pending = plugin.setColor({ color: bg });
      // A report that never landed left the surface on the old colour. Forget
      // it, so the next appearance change tries again instead of treating the
      // colour as already painted for the rest of the session.
      if (pending && pending.catch) {
        pending.catch(function () {
          if (reportedSurface === bg) reportedSurface = null;
        });
      }
    } catch (err) {
      /* an older APK without the plugin keeps the static launch colour */
      reportedSurface = null;
    }
  }

  // The phone's status bar / address bar follows the page, palette included.
  function paintBrowserChrome() {
    const bg = chromeColour();
    // The document's own background is this colour too, and it is written here
    // rather than left to the stylesheet alone: the inline value is what the
    // head painted before this script ran, so keeping it in step means the
    // page never shows the stylesheet's flat base between a launch and the
    // palette resolving — and a switch cannot leave it on the old colour,
    // because every appearance and palette change comes through here.
    root.style.backgroundColor = bg;
    try {
      localStorage.setItem(LAUNCH_PAGE_KEY, root.dataset.theme + ':' + bg);
    } catch (err) {
      /* storage full or blocked — the next launch falls back to the base */
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && meta.getAttribute('content') !== bg) meta.setAttribute('content', bg);
    // Scrollbars, form controls and the phone's own surfaces follow this too.
    const scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute('content', root.dataset.theme === 'dark' ? 'dark' : 'light');
    paintWindowSurface(bg);
  }

  // The installed app's bottom strip comes from the manifest, not theme-color.
  // Keep the theme cookie for a future install, and point the link at the
  // matching light/dark file so a fresh install captures the right colour.
  function syncManifest() {
    const theme = root.dataset.theme === 'dark' ? 'dark' : 'light';
    try {
      const age = '; path=/; max-age=31536000; SameSite=Lax';
      document.cookie = 'merge2048_theme=' + theme + age;
    } catch (err) {
      /* cookies blocked — the manifest falls back to the phone's theme */
    }

    let link = document.getElementById('manifest-link');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'manifest';
      link.id = 'manifest-link';
      document.head.appendChild(link);
    }
    // Follow the build epoch the page was served with. A second copy of the
    // number here went stale for two builds and pointed the switch at the
    // previous build's manifest; the page's own link is the single source.
    const current = link.getAttribute('href') || '';
    const query = current.indexOf('?') === -1 ? '' : current.slice(current.indexOf('?'));
    const href = (theme === 'dark' ? 'manifest-dark.webmanifest' : 'manifest.webmanifest') + query;
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  }

  // Pointing the manifest at the light or dark file makes the browser fetch and
  // parse it again. That is worth doing — a fresh install should capture the
  // bottom chrome this page is using — but it is not worth doing inside the
  // frame the appearance switch is animating in, so it waits for idle.
  let manifestTimer = 0;
  function syncManifestLater() {
    window.clearTimeout(manifestTimer);
    const run = function () {
      manifestTimer = 0;
      syncManifest();
    };
    if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 1200 });
    else manifestTimer = window.setTimeout(run, 120);
  }

  // Android's WebView presents an appearance switch one frame behind on its
  // composited scrollers (the hub, a game screen, the sheet card): the controls
  // take the new colours, but the large page surface keeps the colours of the
  // previous switch until some later frame forces it out. Promoting the page
  // briefly creates the layer that carries the new colours, and dropping the
  // promotion puts it back on the normal path. It only runs in the shell; a
  // browser commits the switch on its own. will-change: opacity is the
  // promotion that does not turn the page into a containing block, so a fixed
  // banner or dialog keeps its place while it is held.
  let repaintToken = 0;

  function repaintNativePage() {
    if (!isNativeShell()) return;
    // The surfaces that own a full-page colour, not <html>: the fixed hub and
    // play screens and the sheet card are their own composited layers, so
    // promoting the root leaves their stale raster in place.
    const surfaces = document.querySelectorAll('.hub, .play-screen, .sheet-card, .app');
    if (!surfaces.length) return;
    const token = ++repaintToken;
    surfaces.forEach(function (el) { el.style.willChange = 'opacity'; });
    // Hold the layer long enough to cover a sheet that starts leaving in the
    // same task (its 320ms exit owns that window). Dropping the promotion in
    // the middle of that transition can leave the card on screen.
    window.setTimeout(function () {
      if (token !== repaintToken) return;
      surfaces.forEach(function (el) { el.style.willChange = ''; });
    }, FADE_MS + 80);
  }

  function refreshPage() {
    tintPage();
    paintBrowserChrome();
    syncManifestLater();
    repaintNativePage();
  }

  // High contrast replaces --page with pure white or black, and it can be
  // switched while a palette has already tinted the page inline. The settings
  // module only writes the attribute, so this is the pass that resolves the new
  // page colour and takes the bar and the window surface with it.
  window.addEventListener('sixfold:settings', refreshPage);

  // The result image is drawn from the page colours, so tell the game when they
  // change and an open result card can redraw it with the new appearance.
  function announceAppearance() {
    try {
      window.dispatchEvent(new CustomEvent('merge:appearance'));
    } catch (err) {
      /* an old browser: the preview keeps the colours it opened with */
    }
  }

  /* ---------- theme ---------- */

  function resolvedTheme() {
    return state.theme === 'auto' ? (mq.matches ? 'dark' : 'light') : state.theme;
  }

  function syncThemeButtons() {
    document.querySelectorAll('[data-theme-opt]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.dataset.themeOpt === state.theme ? 'true' : 'false');
    });
    // The header button is a plain light/dark switch, independent of the Auto setting.
    const toggle = document.getElementById('theme-toggle');
    if (toggle) {
      const isDark = root.dataset.theme === 'dark';
      toggle.setAttribute('aria-pressed', isDark ? 'true' : 'false');
      const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';
      toggle.setAttribute('aria-label', label);
      toggle.title = label;
    }
  }

  // The shell's cold-start window is painted by the system from the app theme
  // before any page runs, so the page's choice has to reach the OS too. The
  // plugin persists it as the app's per-app night mode (Android 12+); a phone
  // set to dark then still opens a light app on a light splash, and Auto keeps
  // following the phone. A browser ignores this.
  let reportedTheme = null;
  function syncNativeNightMode(pref) {
    const native = window.Capacitor && window.Capacitor.Plugins;
    const plugin = native && native.WindowSurface;
    if (!plugin || typeof plugin.setTheme !== 'function') return;
    if (reportedTheme === pref) return;
    reportedTheme = pref;
    try {
      const pending = plugin.setTheme({ preference: pref });
      if (pending && typeof pending.catch === 'function') {
        pending.catch(function () { reportedTheme = null; });
      }
    } catch (err) {
      reportedTheme = null;
    }
  }

  function applyTheme(pref, persist) {
    state.theme = pref;
    syncNativeNightMode(pref);
    if (switchIsVisible(persist)) crossFade();
    root.dataset.theme = resolvedTheme();
    if (persist) {
      try { localStorage.setItem(THEME_KEY, pref); } catch (err) {}
    }
    syncThemeButtons();
    refreshPage();
    announceAppearance();
  }

  /* ---------- palettes ---------- */

  function syncPaletteButtons() {
    document.querySelectorAll('[data-palette-opt]').forEach(function (btn) {
      btn.setAttribute('aria-pressed', btn.dataset.paletteOpt === state.palette ? 'true' : 'false');
    });
  }

  function syncHubPalette() {
    const label = document.getElementById('hub-palette-label');
    if (label) label.textContent = tr(activePalette().label);
  }

  // Where a palette write came from, as one stack frame. Run #163's artifact
  // showed the app back on Warm with nothing to say what put it there: the
  // palette changed between the swatch sample and the strip check, and the
  // capture could only show the result. The caller is the whole cause a logcat
  // line can carry, so each write names its own. The frame after applyPalette
  // is the caller; the two helpers themselves sit above it and are not named.
  function paletteCaller() {
    try {
      const frames = String(new Error().stack || '')
        .split('\n')
        .map(function (line) { return line.trim().replace(/^at\s+/, ''); })
        .filter(function (frame) { return frame && frame !== 'Error'; });
      for (let i = 0; i < frames.length; i++) {
        if (frames[i].indexOf('applyPalette') !== -1) return frames[i + 1] || frames[i];
      }
      return frames[0] || 'an unknown caller';
    } catch (err) {
      return 'an unknown caller';
    }
  }

  function applyPalette(id, persist, instant) {
    const palette = allPalettes().filter(function (p) { return p.id === id; })[0] || PALETTES[0];
    // Opt-in only: the caller stack names the frame that moved the palette,
    // but building it on every boot is not worth a release log line.
    if (window.__sixfoldDebug) {
      try {
        console.log(
          '[appearance] palette ' + state.palette +
            (state.palette === palette.id ? ' kept' : ' -> ' + palette.id) +
            (persist ? ', saved' : ', unsaved') +
            ', at ' + paletteCaller()
        );
      } catch (err) {
        /* a logger that is not there must not stop the switch */
      }
    }
    state.palette = palette.id;
    if (!instant && switchIsVisible(persist)) crossFade();

    for (let i = 0; i < WARM.length; i++) {
      root.style.setProperty('--t' + (2 << i), palette.ramp ? palette.ramp[i] : recolor(WARM[i], palette));
    }
    // Shared accents for the other five games (see games.css/games.js).
    for (let i = 0; i < GAME_ACCENTS.length; i++) {
      root.style.setProperty(
        '--g' + (i + 1),
        palette.accents ? palette.accents[i] : recolor(GAME_ACCENTS[i], palette)
      );
    }
    root.style.setProperty(
      '--ink-tile-low',
      palette.inkLow || (palette.ramp ? hslToHex(0, 0.16, 0.38) :
        palette.shift ? hslToHex(34 + palette.shift, 0.11, 0.46) : '#857a6b')
    );

    // The hub's cover thumbnails are the collection's own artwork. A wallpaper
    // palette is a single hue by design, and painting all six covers from it
    // flattened them into one shade, so they keep the fixed Warm ramp while the
    // page and the boards follow the wallpaper. Any other palette leaves the
    // pair unset, and home.css mirrors the ramp just applied.
    const fixedCovers = Boolean(palette.anchors);
    for (let i = 0; i < WARM.length; i++) {
      const cover = '--cover-t' + (2 << i);
      if (fixedCovers) root.style.setProperty(cover, WARM[i]);
      else root.style.removeProperty(cover);
    }
    for (let i = 0; i < GAME_ACCENTS.length; i++) {
      const cover = '--cover-g' + (i + 1);
      if (fixedCovers) root.style.setProperty(cover, GAME_ACCENTS[i]);
      else root.style.removeProperty(cover);
    }
    if (fixedCovers) root.style.setProperty('--cover-ink-tile-low', '#857a6b');
    else root.style.removeProperty('--cover-ink-tile-low');

    if (persist) {
      try {
        localStorage.setItem(PALETTE_KEY, palette.id);
        if (palette.id === 'wallpaper') {
          localStorage.setItem(WALLPAPER_KEY, palette.seed);
          if (palette.colors) localStorage.setItem(WALLPAPER_COLORS_KEY, JSON.stringify(palette.colors));
        }
        if (palette.id === 'custom') localStorage.setItem(CUSTOM_KEY, palette.seed);
      } catch (err) {}
    }
    syncPaletteButtons();
    syncHubPalette();
    refreshPage();
    announceAppearance();
  }

  let customSwatch = null;
  let customDetails = null;

  function paletteSwatch(palette) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'palette';
    // Opted in where it is built, so a palette swatch added later has to say
    // whether it takes part in the appearance cross-fade.
    btn.dataset.fade = '';
    btn.dataset.paletteOpt = palette.id;
    btn.setAttribute('aria-pressed', 'false');
    // Use the visible palette name. A composed "Warm colours" label stops
    // matching the visible word once the locale translates them separately.
    btn.setAttribute('aria-label', tr(palette.label));

    const sw = document.createElement('span');
    sw.className = 'swatches';
    [2, 6, 10].forEach(function (i) {
      const dot = document.createElement('span');
      dot.style.background = recolor(WARM[i], palette);
      sw.appendChild(dot);
    });

    const label = document.createElement('span');
    label.textContent = tr(palette.label);

    btn.appendChild(sw);
    btn.appendChild(label);
    return btn;
  }

  // The dynamic swatches show what the board would look like now, so their
  // dots are repainted whenever their seed moves.
  function paintSwatchDots(btn, palette) {
    if (!btn || !palette) return;
    const dots = btn.querySelectorAll('.swatches span');
    [2, 6, 10].forEach(function (i, index) {
      if (dots[index]) dots[index].style.background = recolor(WARM[i], palette);
    });
  }

  function wallpaperPlugin() {
    const plugins = window.Capacitor && window.Capacitor.Plugins;
    const plugin = plugins && plugins.WallpaperColors;
    return plugin && typeof plugin.colors === 'function' ? plugin : null;
  }

  // Reads the phone's wallpaper colours and rebuilds the wallpaper palette.
  // Returns false where no shell can answer, so the caller keeps the cached
  // seed instead of leaving the reader on a dead swatch.
  // A read already crossing the bridge is reused by the next resume instead of
  // stacked: a phone that repaints its wallpaper on every lock and unlock would
  // otherwise queue one round trip per flick, each one a chance to repaint.
  let wallpaperRead = null;

  function readWallpaper(persist) {
    const plugin = wallpaperPlugin();
    if (!plugin) return false;
    if (wallpaperRead) return true;
    let pending;
    try { pending = plugin.colors(); } catch (err) { return false; }
    if (!pending || typeof pending.then !== 'function') return false;
    wallpaperRead = pending;
    pending.then(function (result) {
      wallpaperRead = null;
      // Only the primary colour is ours. Android's secondary and tertiary are
      // separate accents from the image and can be a complementary red or
      // purple; keeping them in the palette is what broke a green wallpaper.
      const seed = normalizeHex(result && result.primary);
      if (!seed) return;
      const colors = [seed];
      const current = dynamicPalette('wallpaper');
      // The common resume: the same wallpaper the last paint already used.
      // Rebuilding the ramp here used to repaint every surface and run a fade
      // for a colour that had not moved, which is exactly the churn a phone
      // that changes wallpaper on every lock would make constant.
      if (state.palette === 'wallpaper' && current && current.colors &&
        current.colors[0] === seed) return;
      state.wallpaper = seed;
      state.wallpaperColors = colors;
      setWallpaperPalette(seed, colors);
      paintSwatchDots(document.querySelector('[data-palette-opt="wallpaper"]'), dynamicPalette('wallpaper'));
      // A wallpaper that did change arrives without the switch transition: the
      // reader is looking at a freshly resumed screen, not at a choice, and the
      // new colours should already be in place by the first frame.
      applyPalette('wallpaper', persist, !persist);
    }).catch(function () {
      wallpaperRead = null;
      /* an older shell or a wallpaper with no extracted colours */
    });
    return true;
  }

  function buildPalettes() {
    const wrap = document.getElementById('palettes');
    if (!wrap) return;
    PALETTES.forEach(function (p) {
      const btn = paletteSwatch(p);
      btn.addEventListener('click', function () {
        applyPalette(p.id, true);
      });
      wrap.appendChild(btn);
    });

    // A browser cannot read the wallpaper, and showing a control that can
    // never answer would be worse than not offering it. The palette still
    // resolves from the cached seed, so a reader who chose it in the app keeps
    // its colours if the page is opened outside the shell.
    if (wallpaperPlugin()) {
      const btn = paletteSwatch(dynamicPalette('wallpaper') || seededPalette('wallpaper', tr('Wallpaper'), state.wallpaper));
      btn.addEventListener('click', function () {
        if (!readWallpaper(true)) applyPalette('wallpaper', true);
      });
      wrap.appendChild(btn);
    }

    customSwatch = paletteSwatch(dynamicPalette('custom') || seededPalette('custom', tr('Custom'), state.custom));
    customSwatch.addEventListener('click', function () {
      applyPalette('custom', true);
      const field = document.getElementById('colour-hex');
      if (field) field.value = state.custom.toUpperCase();
      if (customDetails) customDetails.open = true;
    });
    wrap.appendChild(customSwatch);
  }

  // The custom panel is a disclosure under the swatches: a preview row while
  // it is closed, and the picker, the hex field and one Apply while it is open.
  // Typing paints the preview live; only Apply (or the platform picker's own
  // confirmation) commits, so a half-typed hex never recolours the whole app.
  function wireCustomColour() {
    customDetails = document.getElementById('colour-custom');
    const picker = document.getElementById('colour-picker');
    const field = document.getElementById('colour-hex');
    const applyBtn = document.getElementById('colour-apply');
    const hint = document.getElementById('colour-hint');
    const preview = document.getElementById('colour-custom-preview');
    const printed = document.getElementById('colour-custom-hex');
    if (!picker || !field || !applyBtn) return;

    function paint(value) {
      const hex = normalizeHex(value) || state.custom;
      if (preview) preview.style.background = hex;
      if (printed) printed.textContent = hex.toUpperCase();
      picker.value = hex;
    }

    function commit() {
      const value = normalizeHex(field.value);
      if (!value) {
        field.setAttribute('aria-invalid', 'true');
        if (hint) hint.textContent = tr('Enter a hex colour such as #RRGGBB.');
        return;
      }
      field.removeAttribute('aria-invalid');
      field.value = value.toUpperCase();
      state.custom = value;
      setDynamicPalette('custom', tr('Custom'), value);
      paintSwatchDots(customSwatch, dynamicPalette('custom'));
      paint(value);
      applyPalette('custom', true);
      if (hint) hint.textContent = tr('Custom colour applied.');
    }

    field.addEventListener('input', function () {
      const value = normalizeHex(field.value);
      if (!value) {
        field.setAttribute('aria-invalid', 'true');
        return;
      }
      field.removeAttribute('aria-invalid');
      paint(value);
    });
    field.addEventListener('keydown', function (event) {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commit();
    });
    picker.addEventListener('input', function () {
      field.value = String(picker.value || '').toUpperCase();
      field.removeAttribute('aria-invalid');
      paint(picker.value);
    });
    picker.addEventListener('change', commit);
    applyBtn.addEventListener('click', commit);
    paint(state.custom);
  }

  /* ---------- fullscreen ---------- */

  function fullscreenAvailable() {
    return !!(root.requestFullscreen || root.webkitRequestFullscreen || root.webkitRequestFullScreen);
  }

  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement || null;
  }

  function standaloneDisplay() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
        (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) ||
        window.navigator.standalone === true;
    } catch (err) {
      return false;
    }
  }

  const homeFocusBtn = document.getElementById('home-focus-toggle');
  if (homeFocusBtn) {
    if (!fullscreenAvailable() || isNativeShell() || standaloneDisplay()) {
      homeFocusBtn.hidden = true;
    } else {
      const syncHomeFocus = function () {
        homeFocusBtn.setAttribute('aria-pressed', String(!!fullscreenElement()));
      };

      const toggleHomeFocus = function () {
        if (fullscreenElement()) {
          const exit = document.exitFullscreen || document.webkitExitFullscreen || document.webkitCancelFullScreen;
          if (!exit) return;
          try {
            const pending = exit.call(document);
            if (pending && typeof pending.catch === 'function') pending.catch(function () {});
          } catch (err) {}
          return;
        }
        const request = root.requestFullscreen || root.webkitRequestFullscreen || root.webkitRequestFullScreen;
        if (!request) return;
        try {
          const pending = request.call(root);
          if (pending && typeof pending.catch === 'function') pending.catch(function () {});
        } catch (err) {}
      };

      homeFocusBtn.addEventListener('click', toggleHomeFocus);
      document.addEventListener('fullscreenchange', syncHomeFocus);
      document.addEventListener('webkitfullscreenchange', syncHomeFocus);
      syncHomeFocus();
    }
  }

  /* ---------- sheet ---------- */

  const appEl = document.querySelector('.app');
  const hubEl = document.getElementById('hub');
  const sheetOpeners = new WeakMap();
  const sheetCloseTimers = new WeakMap();
  // The sheet that is up, if any. Android's back gesture asks the page first
  // (js/native.js dispatches sixfold:back), and the panel on top is what it
  // should dismiss — not the app underneath it.
  let openSheetEl = null;

  /* Back is the only gesture some readers have in a browser, so a sheet adds one
     history entry while it is up: back closes the panel instead of leaving the
     screen (or the page). The native shell already asks the page first, and its
     sixfold:back path goes through closeSheet, which takes that entry with it. */
  let sheetHistorySheet = null;
  let sheetHistoryClosing = false;

  function pushSheetHistory(sheet) {
    if (!sheet || !window.history || !history.pushState) return;
    try {
      history.pushState({ sixfoldSheet: sheet.id || 'sheet', game: document.body.dataset.screen || 'hub' }, '');
      sheetHistorySheet = sheet;
    } catch (err) {
      /* history restricted: the sheet still closes from its own controls */
    }
  }

  function popSheetHistory(sheet) {
    if (sheetHistorySheet !== sheet) return;
    sheetHistorySheet = null;
    // A close from the sheet's own controls has to take its entry with it, or
    // the next back would only undo an invisible step.
    sheetHistoryClosing = true;
    try { history.back(); } catch (err) { sheetHistoryClosing = false; }
  }

  window.addEventListener('popstate', function (event) {
    if (sheetHistoryClosing) {
      sheetHistoryClosing = false;
      event.stopImmediatePropagation();
      return;
    }
    // Forward into an entry a sheet pushed: the panel stays up.
    if (event.state && event.state.sixfoldSheet) {
      event.stopImmediatePropagation();
      return;
    }
    if (!sheetHistorySheet) return;
    const sheet = sheetHistorySheet;
    sheetHistorySheet = null;
    // This entry is the sheet's, not a route: games.js must not read it as one.
    event.stopImmediatePropagation();
    closeSheet(sheet);
  });

  function openSheet(sheet, opener) {
    if (!sheet) return;
    const pendingClose = sheetCloseTimers.get(sheet);
    if (pendingClose) {
      window.clearTimeout(pendingClose);
      sheetCloseTimers.delete(sheet);
    }
    sheetOpeners.set(sheet, opener || null);
    openSheetEl = sheet;
    sheet.hidden = false;
    // A panel that was left halfway down opens at its title again: a settings
    // sheet should always start at the top, not where the last visit stopped.
    const card = sheet.querySelector('.sheet-card');
    if (card) card.scrollTop = 0;
    // Commit the display change before the entering styles, so the card rises
    // rather than appearing on the same frame it is revealed.
    void sheet.offsetWidth;
    traceSheetPaint(sheet);
    sheet.classList.remove('is-closing');
    sheet.classList.add('is-open');
    // The page behind the sheet can't be tabbed into or tapped while it's open.
    // Hub, Merge and the five game screens each have their own top-level layer.
    const screen = document.body.dataset.screen;
    const background = screen === 'hub' ? hubEl : screen === 'merge' ? appEl : document.getElementById(screen);
    if (background && 'inert' in background && !background.inert) {
      background.inert = true;
      sheet._inertBackground = background;
    }
    document.documentElement.classList.add('sheet-open');
    pushSheetHistory(sheet);
    const doneBtn = sheet.querySelector('.sheet-done');
    if (doneBtn) {
      doneBtn.focus();
      // Applying inert to the page can move focus to the document in some
      // browsers, so re-assert the dialog focus on the next frame.
      window.setTimeout(function () {
        if (!sheet.hidden && !sheet.classList.contains('is-closing')) {
          doneBtn.focus({ preventScroll: true });
        }
      }, 40);
    }
  }

  /* A device trace for the first frame that carries the scrim. Playwright can
     read the computed style, but only the phone can say when the compositor
     actually painted the backdrop-filter. The marker is deliberately tiny and
     fires once per open; it is not a polling loop. */
  function traceSheetPaint(sheet) {
    if (!window.performance || typeof window.performance.now !== 'function' || !window.requestAnimationFrame) return;
    const start = window.performance.now();
    const id = sheet.id || 'sheet';
    window.requestAnimationFrame(function () {
      const backdrop = sheet.querySelector('.sheet-backdrop');
      const style = backdrop ? window.getComputedStyle(backdrop) : null;
      const record = {
        sheet: id,
        ms: Math.round((window.performance.now() - start) * 10) / 10,
        lite: Boolean(window.MergePerf && window.MergePerf.lite),
        filter: style ? (style.webkitBackdropFilter || style.backdropFilter || 'none') : 'none',
        background: style ? style.backgroundColor : ''
      };
      window.__sixfoldSheetPaint = record;
      try {
        const from = 'sixfold-sheet-' + id + '-start';
        const to = 'sixfold-sheet-' + id + '-first-frame';
        window.performance.mark(from);
        window.performance.mark(to);
        window.performance.measure(to, from, to);
      } catch (err) {}
      if (typeof window.CustomEvent === 'function' && window.dispatchEvent) {
        window.dispatchEvent(new CustomEvent('sixfold:sheet-paint', { detail: record }));
      }
    });
  }

  // The heading of the screen that is up is a sensible place to leave focus
  // when the element that opened a sheet is no longer on the page.
  function focusScreenStart() {
    const screen = document.body.dataset.screen;
    const host = screen && screen !== 'hub' ? document.getElementById(screen) : hubEl;
    const title = host && host.querySelector('h1[tabindex="-1"]');
    if (title && title.getClientRects().length) title.focus({ preventScroll: true });
  }

  function closeSheet(sheet) {
    if (!sheet || sheet.hidden || sheet.classList.contains('is-closing')) return;
    popSheetHistory(sheet);
    if (openSheetEl === sheet) openSheetEl = null;
    // The sheet's own leave animation owns the next 320ms. A colour fade
    // raised by a theme tap a moment ago would replace it, so end it here.
    endCrossFade();
    // Let the scrim and card leave before removing the dialog from the page.
    sheet.classList.remove('is-open');
    sheet.classList.add('is-closing');
    const reduced = window.SixfoldMotion && window.SixfoldMotion.reduced();
    const timer = window.setTimeout(function () {
      sheet.hidden = true;
      sheet.classList.remove('is-open', 'is-closing');
      document.documentElement.classList.remove('sheet-open');
      if (sheet._inertBackground) {
        sheet._inertBackground.inert = false;
        sheet._inertBackground = null;
      }
      // Send focus back to whatever opened the sheet — unless that opener is
      // inside a panel that has since closed. Erasing data from Look & feel
      // used to leave focus on its hidden Done button.
      const opener = sheetOpeners.get(sheet);
      if (opener && opener.isConnected && opener.getClientRects().length) opener.focus();
      else focusScreenStart();
      sheetOpeners.delete(sheet);
      sheetCloseTimers.delete(sheet);
    // Reduced fades the sheet in place for 160ms; keep it mounted long enough
    // for that fade before removing the dialog.
    }, reduced ? 180 : 320);
    sheetCloseTimers.set(sheet, timer);
  }

  document.addEventListener('sixfold:back', function (event) {
    if (!openSheetEl) return;
    event.preventDefault();
    // The guide records that it was seen inside closeWelcome; closing the raw
    // sheet here would show it again on the next launch.
    if (openSheetEl === welcomeSheet) closeWelcome();
    else closeSheet(openSheetEl);
  });

  /* The legal page is its own document, so a return from it is a fresh
     launch. Record where the hub was before the link is followed, or the
     reader comes back to the top of the collection instead of their place. */
  document.addEventListener('click', function (event) {
    const link = event.target.closest && event.target.closest('a[href$="licenses.html"]');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const top = (hubEl && hubEl.scrollTop) ||
      (document.scrollingElement && document.scrollingElement.scrollTop) || 0;
    try { sessionStorage.setItem('sixfold.hubScroll', String(top)); } catch (err) {}
  });

  const appearanceSheet = document.getElementById('sheet');
  const appearanceBtn = document.getElementById('appearance');
  const sizeSheet = document.getElementById('size-sheet');
  const sizeBtn = document.getElementById('merge-size');
  const helpSheet = document.getElementById('help');
  const helpBtn = document.getElementById('how-to');
  const aboutSheet = document.getElementById('about');
  const aboutBtn = document.getElementById('hub-about');
  const welcomeSheet = document.getElementById('welcome');
  const welcomeStart = document.getElementById('welcome-start');
  const welcomeOpen = document.getElementById('welcome-open');
  const WELCOME_KEY = 'sixfold.welcome.v1';
  const resetSheet = document.getElementById('reset-sheet');
  const sudokuSettingsSheet = document.getElementById('sudoku-settings');
  const sudokuSettingsBtn = document.getElementById('sudoku-settings-open');
  const waterSettingsSheet = document.getElementById('water-settings');
  const waterSettingsBtn = document.getElementById('water-settings-open');
  const minesSettingsSheet = document.getElementById('mines-settings');
  const minesSettingsBtn = document.getElementById('mines-settings-open');
  const fruitSettingsSheet = document.getElementById('fruit-settings');
  const fruitSettingsBtn = document.getElementById('fruit-settings-open');
  const wipeSheet = document.getElementById('wipe-sheet');
  const wipeBtn = document.getElementById('wipe-open');
  const wipeConfirmBtn = document.getElementById('wipe-confirm');
  const resetTitleEl = document.getElementById('reset-title');
  const resetCopyEl = document.getElementById('reset-copy');
  const resetConfirmBtn = document.getElementById('reset-confirm');
  let resetAction = null;
  const helpTitleEl = document.getElementById('help-title');
  const helpStepsEl = document.getElementById('help-steps');
  const defaultHelpTitle = helpTitleEl ? helpTitleEl.textContent : 'How to play';
  const defaultHelpSteps = helpStepsEl
    ? Array.prototype.map.call(helpStepsEl.children, function (item) { return item.textContent; })
    : [];

  function localize(value) {
    return window.SixfoldI18n ? window.SixfoldI18n.t(value) : value;
  }

  function renderHelp(title, steps) {
    if (!helpTitleEl || !helpStepsEl) return;
    helpTitleEl.textContent = localize(title || defaultHelpTitle);
    helpStepsEl.textContent = '';
    (steps && steps.length ? steps : defaultHelpSteps).forEach(function (copy) {
      const item = document.createElement('li');
      item.textContent = localize(copy);
      helpStepsEl.appendChild(item);
    });
  }

  function wireSheet(sheet, openerBtn) {
    if (!sheet || !openerBtn) return;
    openerBtn.addEventListener('click', function () {
      // Merge's own help button always sees Merge's instructions, even after
      // another game has borrowed the sheet.
      if (sheet === helpSheet) renderHelp(defaultHelpTitle, defaultHelpSteps);
      openSheet(sheet, openerBtn);
    });
    sheet.querySelectorAll('[data-close], .sheet-done').forEach(function (el) {
      el.addEventListener('click', function () {
        closeSheet(sheet);
      });
    });
  }

  wireSheet(appearanceSheet, appearanceBtn);
  wireSheet(sizeSheet, sizeBtn);
  wireSheet(helpSheet, helpBtn);
  wireSheet(aboutSheet, aboutBtn);
  wireSheet(sudokuSettingsSheet, sudokuSettingsBtn);
  wireSheet(waterSettingsSheet, waterSettingsBtn);
  wireSheet(minesSettingsSheet, minesSettingsBtn);
  wireSheet(fruitSettingsSheet, fruitSettingsBtn);

  /* ---------- first-run welcome ---------- */
  // A fresh install gets one short guide in the same sheet language as Look &
  // feel: where the six games live, what the daily set is, and where the rest
  // of the app hides. Seeing it, or tapping past it, records it; Look & feel
  // can replay it at any time.
  function welcomeSeen() {
    try { return localStorage.getItem(WELCOME_KEY) === '1'; } catch (err) { return false; }
  }

  function markWelcomeSeen() {
    try { localStorage.setItem(WELCOME_KEY, '1'); } catch (err) {}
  }

  function closeWelcome() {
    if (!welcomeSheet || welcomeSheet.hidden) return;
    markWelcomeSeen();
    closeSheet(welcomeSheet);
    // Hand the reader to the collection rather than leaving focus on a dialog
    // that no longer exists.
    window.setTimeout(function () {
      const first = document.querySelector('.home-game');
      if (first) first.focus({ preventScroll: true });
    }, 340);
  }

  function openWelcome(opener) {
    if (!welcomeSheet) return;
    markWelcomeSeen();
    openSheet(welcomeSheet, opener || null);
    if (welcomeStart) {
      window.setTimeout(function () {
        if (!welcomeSheet.hidden && !welcomeSheet.classList.contains('is-closing')) {
          welcomeStart.focus({ preventScroll: true });
        }
      }, 60);
    }
  }

  function maybeWelcome() {
    if (!welcomeSheet || welcomeSeen()) return;
    if (document.body.dataset.screen !== 'hub') return;
    if (document.querySelector('.sheet.is-open:not(.is-closing)')) return;
    openWelcome(null);
  }

  if (welcomeSheet) {
    welcomeSheet.querySelectorAll('[data-close]').forEach(function (el) {
      el.addEventListener('click', closeWelcome);
    });
    if (welcomeStart) welcomeStart.addEventListener('click', closeWelcome);
    if (welcomeOpen) {
      welcomeOpen.addEventListener('click', function () {
        closeSheet(appearanceSheet);
        window.setTimeout(function () { openWelcome(appearanceBtn); }, 340);
      });
    }

    // The hub is held back until the guide is up, so there is nothing to wait
    // for: a short tick lets the sheet module finish wiring before it opens.
    if (document.documentElement.classList.contains('home-ready')) {
      window.setTimeout(maybeWelcome, 30);
    } else if ('MutationObserver' in window) {
      const readyObserver = new MutationObserver(function () {
        if (!document.documentElement.classList.contains('home-ready')) return;
        readyObserver.disconnect();
        window.setTimeout(maybeWelcome, 30);
      });
      readyObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
  }

  // Erasing everything is deliberately two separate taps: the quiet button in
  // Look & feel opens a warning sheet, and only its red button clears data.
  function wipeEverything() {
    // Merge keeps its board in memory and rewrites it on pagehide. Suspend that
    // write before clearing the keys, or the old board returns after the reload.
    if (window.MergeGame && window.MergeGame.suspendSaving) window.MergeGame.suspendSaving();
    [window.localStorage, window.sessionStorage].forEach(function (store) {
      try {
        Object.keys(store).forEach(function (key) {
          if (/^(merge2048\.|merge-games\.|sixfold\.)/.test(key)) store.removeItem(key);
        });
      } catch (err) {
        /* storage blocked — reload still returns a clean page */
      }
    });
    try {
      document.cookie = 'merge2048_theme=; Max-Age=0; path=/';
      document.cookie = 'merge2048_theme=; Max-Age=0; path=/Sixfold';
    } catch (err) {
      /* cookies blocked */
    }
    window.setTimeout(function () {
      window.location.replace(window.location.pathname + window.location.search);
    }, 140);
  }

  if (wipeSheet) {
    wipeSheet.querySelectorAll('[data-close], .sheet-done').forEach(function (el) {
      el.addEventListener('click', function () { closeSheet(wipeSheet); });
    });
  }
  if (wipeBtn && wipeSheet) {
    wipeBtn.addEventListener('click', function () {
      closeSheet(appearanceSheet);
      window.setTimeout(function () { openSheet(wipeSheet, wipeBtn); }, 340);
    });
  }
  if (wipeConfirmBtn) {
    wipeConfirmBtn.addEventListener('click', function () {
      if (wipeConfirmBtn.disabled) return;
      wipeConfirmBtn.disabled = true;
      wipeConfirmBtn.setAttribute('aria-busy', 'true');
      // Keep the reader's own label, which the catalog already translated, and
      // only add the ellipsis: a hard-coded "Erasing…" stayed English here.
      wipeConfirmBtn.textContent = wipeConfirmBtn.textContent.trim() + '…';
      wipeEverything();
    });
  }

  if (resetSheet) {
    resetSheet.querySelectorAll('[data-close]').forEach(function (el) {
      el.addEventListener('click', function () {
        resetAction = null;
        closeSheet(resetSheet);
      });
    });
    if (resetConfirmBtn) {
      resetConfirmBtn.addEventListener('click', function () {
        const action = resetAction;
        resetAction = null;
        closeSheet(resetSheet);
        if (action) action();
      });
    }
  }

  function openGameReset(options) {
    if (!options) return;
    if (!resetSheet || !resetTitleEl || !resetCopyEl || !resetConfirmBtn) {
      if (options.onConfirm) options.onConfirm();
      return;
    }
    resetTitleEl.textContent = localize('Reset ' + options.name + '?');
    resetCopyEl.textContent = localize(options.copy || ('This clears ' + options.name + ' data on this device.'));
    resetConfirmBtn.textContent = localize('Reset ' + options.name);
    resetAction = options.onConfirm || null;
    openSheet(resetSheet, options.opener || null);
  }

  function activeSheet() {
    // openSheet always knows which panel is on top, including the per-game
    // settings sheets an explicit list kept forgetting.
    if (openSheetEl && !openSheetEl.hidden && !openSheetEl.classList.contains('is-closing')) return openSheetEl;
    return document.querySelector('.sheet:not([hidden])');
  }

  function sheetFocusables(sheet) {
    return Array.prototype.slice.call(
      sheet.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    ).filter(function (el) {
      return !el.hidden && !el.disabled && el.getClientRects().length > 0;
    });
  }

  if (appearanceSheet || helpSheet || aboutSheet || resetSheet) {
    document.addEventListener('keydown', function (e) {
      const sheet = activeSheet();
      if (!sheet) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (sheet === welcomeSheet) closeWelcome();
        else closeSheet(sheet);
        return;
      }
      if (e.key !== 'Tab') return;

      const focusables = sheetFocusables(sheet);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !sheet.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !sheet.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  // The in-game coach handles the first moves; Help stays available in Look.

  if (appearanceSheet) {
    appearanceSheet.querySelectorAll('[data-theme-opt]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyTheme(btn.dataset.themeOpt, true);
      });
    });
  }

  /* ---------- start ---------- */

  // Both runtime palettes exist before the first apply, so restoring
  // "wallpaper" or "custom" from storage resolves to real colours.
  setWallpaperPalette(state.wallpaper, state.wallpaperColors);
  setDynamicPalette('custom', tr('Custom'), state.custom);
  buildPalettes();
  wireCustomColour();
  applyTheme(state.theme, false);
  applyPalette(state.palette, false);
  // The cache is what the page last saw; ask the phone once the page is up, so
  // a wallpaper changed since then is picked up without a visible re-entry.
  if (state.palette === 'wallpaper' && wallpaperPlugin()) readWallpaper(false);
  // The head paints the page colour inline so a launch or a hard reload (a
  // return from the legal page) never shows the stylesheet's base colour while
  // the palette resolves. paintBrowserChrome keeps that inline value in step
  // with --page, so it cannot survive a theme switch as the old colour.

  // Display controls on the other game screens use the same theme state and
  // persistence as Merge's footer toggle, without duplicating the theme logic.
  window.MergeTheme = {
    toggle: function () {
      applyTheme(root.dataset.theme === 'dark' ? 'light' : 'dark', true);
    },
    isDark: function () {
      return root.dataset.theme === 'dark';
    },
    openHelp: function (title, steps, opener) {
      if (!helpSheet) return;
      renderHelp(title, steps);
      openSheet(helpSheet, opener || helpBtn);
    },
    palette: function () {
      return state.palette;
    },
    // Recolour any accent hex with the active palette. Canvas games call this.
    colour: function (hex) {
      return recolor(hex, activePalette());
    },
    // Android's SystemBars restyles the window background while it changes the
    // bar icons, which undoes the report made just before it. Send the page
    // colour again, past the memo, so that write is the one that stays.
    repaintSurface: function () {
      reportedSurface = null;
      paintWindowSurface(chromeColour());
    },
    confirmReset: openGameReset,
    closeSheet: closeSheet,
    openSheet: openSheet
  };

  const onSchemeChange = function () {
    if (state.theme === 'auto') applyTheme('auto', false);
  };
  if (mq.addEventListener) mq.addEventListener('change', onSchemeChange);
  else if (mq.addListener) mq.addListener(onSchemeChange);

  // A wallpaper set while the app was in the background is the common way the
  // phone changes it, and the palette should already match on the way back.
  // Only the wallpaper source pays for this; the fixed ramps never ask.
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || state.palette !== 'wallpaper') return;
    readWallpaper(false);
  });
})();
