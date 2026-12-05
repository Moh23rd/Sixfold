/* The share card, in the 2.x pocket-arcade language: the page's own paper, the
   launcher mark, one huge number and the six-colour strip. The paper, ink and
   muted copy are read from the cascade on every draw, so a card saved after a
   palette or theme switch wears the colours on screen rather than the ones the
   session launched with. Everything but the mark is drawn locally; the mark is
   the app's own artwork, see `brandMark`. */
(function () {
  'use strict';

  const FONT = '"Google Sans Flex", ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';
  const SCRIPT_FONTS = {
    'zh-Hans': '"Sixfold SC"',
    'zh-Hant': '"Sixfold TC"',
    ja: '"Sixfold JP"',
    ko: '"Sixfold KR"',
    hi: '"Sixfold Devanagari", "Sixfold Devanagari Digits"',
    kn: '"Sixfold Kannada"',
    ar: '"Sixfold Arabic", "Sixfold Arabic Digits"'
  };
  const LABELS = {
    POINTS: 'Score',
    TIME: 'Time',
    MOVES: 'Moves',
    LASTED: 'Time',
    SORTING: 'Sorting',
    LOGIC: 'Logic',
    NUMBERS: 'Numbers',
    CLASSIC: 'Classic',
    MERGING: 'Merging'
  };
  // A card drawn before the cascade has an appearance falls back to these; they
  // are the two themes' own page, ink, muted copy, rule and card surface. The
  // live values are read per draw (see `cardColours`), never kept here: a
  // palette switch tints --page and a dark theme flips --ink, and a card saved
  // after either used to be painted in the colours the session started with.
  const LIGHT = {
    paper: '#f6f1e8',
    ink: '#3b3833',
    muted: '#6f665a',
    line: 'rgba(94, 76, 45, 0.12)',
    card: 'rgba(255, 255, 255, 0.8)'
  };
  const DARK = {
    paper: '#1a1918',
    ink: '#f1eae0',
    muted: '#a2988a',
    line: 'rgba(255, 255, 255, 0.1)',
    card: 'rgba(255, 255, 255, 0.07)'
  };
  const TILES = ['#e85f3b', '#efb07a', '#e3b94a', '#8bbd54', '#39a9a1', '#5b8fd5'];
  // Warm's yellow, the third cover tile, is the cards' small brand accent.
  const BRAND_ACCENT = 2;

  // One level of `var(--x)` is followed: a theme block may point a token at
  // another one, and the card has to paint the value the page resolved.
  function token(styles, name, fallback) {
    let value = styles.getPropertyValue(name).trim();
    const alias = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
    if (alias) value = styles.getPropertyValue(alias[1]).trim();
    return value || fallback;
  }

  // The card's paper, ink, muted copy, rule and card surface, read from the page
  // on every draw. A palette switch tints --page, a dark theme flips --ink, and
  // high contrast replaces both; reading them here is what keeps a card saved
  // after a switch from wearing the colours the session opened with.
  function cardColours() {
    const styles = getComputedStyle(document.documentElement);
    const base = document.documentElement.dataset.theme === 'dark' ? DARK : LIGHT;
    return {
      paper: token(styles, '--page', base.paper),
      ink: token(styles, '--ink', base.ink),
      muted: token(styles, '--muted', base.muted),
      line: token(styles, '--line', base.line),
      card: token(styles, '--card', base.card)
    };
  }

  // '#rgb', '#rrggbb' and rgb()/rgba() to [r, g, b]. Null means this reader
  // cannot measure the value (a named colour); the caller keeps the ink it
  // would have used without a measurement.
  function channels(value) {
    const text = String(value || '').trim();
    let match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
    if (match) {
      let raw = match[1];
      if (raw.length === 3) raw = raw[0] + raw[0] + raw[1] + raw[1] + raw[2] + raw[2];
      return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
    }
    match = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(text);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  }

  // WCAG relative luminance, 0 (black) … 1 (white).
  function luminance(value) {
    const rgb = channels(value);
    if (!rgb) return null;
    const linear = rgb.map(function (channel) {
      const part = channel / 255;
      return part <= 0.03928 ? part / 12.92 : Math.pow((part + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  }

  function contrast(a, b) {
    const first = luminance(a);
    const second = luminance(b);
    if (first == null || second == null) return null;
    return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
  }

  // The more readable of two inks on a filled swatch. A palette can put a pale
  // yellow or a deep red under the same pill, and the page's ink stopped being
  // legible at one end of that range; the page's own two tones are both to
  // hand, so the swatch takes whichever reads better.
  function readableOn(fill, first, second) {
    const a = contrast(fill, first);
    const b = contrast(fill, second);
    if (a == null || b == null) return first;
    return a >= b ? first : second;
  }

  // The six-piece mark and strip use the same cover-order tokens as the hub.
  function gameColours() {
    const styles = getComputedStyle(document.documentElement);
    return TILES.map(function (fallback, index) {
      return token(styles, '--six-' + (index + 1), fallback);
    });
  }

  function font(weight, px) {
    const locale = window.SixfoldI18n ? window.SixfoldI18n.locale() : 'en';
    const script = SCRIPT_FONTS[locale];
    return weight + ' ' + px + 'px ' + (script ? script + ', ' + FONT : FONT);
  }

  function number(value) {
    return window.SixfoldI18n && window.SixfoldI18n.number
      ? window.SixfoldI18n.number(String(value))
      : String(value);
  }

  function t(value) {
    return window.SixfoldI18n ? window.SixfoldI18n.t(String(value == null ? '' : value)) : String(value == null ? '' : value);
  }

  function titleCase(value) {
    const text = String(value == null ? '' : value);
    return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
  }

  function cardCopy(value) {
    const source = String(value == null ? '' : value);
    const direct = t(source);
    if (direct !== source) return direct;
    const punctuated = source + '.';
    const translated = t(punctuated);
    return translated !== punctuated ? translated.replace(/[.!。！]+$/, '') : source;
  }

  function cardKind(value) {
    const source = String(value == null ? '' : value);
    return t(LABELS[source] || titleCase(source));
  }

  function cardLabel(value) {
    const source = String(value == null ? '' : value);
    if (source === 'WINS – LOSSES') return t('Wins') + ' – ' + t('Losses');
    return t(LABELS[source] || source);
  }


  function fitFont(ctx, text, weight, start, maxWidth, min) {
    let px = start;
    const floor = min || 14;
    while (px > floor) {
      ctx.font = font(weight, px);
      if (!maxWidth || ctx.measureText(text).width <= maxWidth) break;
      px -= 2;
    }
    ctx.font = font(weight, px);
    return px;
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function tracked(ctx, text, x, baseline, spacing) {
    // Letter-by-letter drawing breaks Arabic joining and Indic shaping. Draw
    // those scripts as one run and keep the tracked treatment for Latin text.
    if (/[\u0590-\u08ff\u0900-\u0dff\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(text)) {
      ctx.fillText(text, x, baseline);
      return;
    }
    let cursor = x;
    for (let i = 0; i < text.length; i += 1) {
      ctx.fillText(text[i], cursor, baseline);
      cursor += ctx.measureText(text[i]).width + spacing;
    }
  }

  // The launcher mark at card scale. It is the app's own artwork, drawn from
  // the image `index.html` keeps for it (and, during the launch, from the boot
  // splash's copy of the same file): one source, one pin, so the card and the
  // launcher cannot drift apart and nothing is re-drawn by hand here. The URL
  // is the one the shell already caches, so the card costs no extra fetch and
  // works offline.
  function markArt() {
    return document.getElementById('share-mark') || document.querySelector('.boot-mark');
  }

  function brandMark(ctx, x, centerY, size) {
    const art = markArt();
    if (!art || !art.naturalWidth) return;
    ctx.drawImage(art, x, centerY - size / 2, size, size);
  }

  // Resolves once the mark can be drawn. The image is part of the document and
  // normally decoded long before a card exists; this only covers a save that
  // lands first, so it can never write a card without the mark.
  function markReady() {
    const art = markArt();
    if (!art || art.naturalWidth) return Promise.resolve();
    if (typeof art.decode === 'function') {
      return art.decode().catch(function () {});
    }
    return new Promise(function (resolve) {
      art.addEventListener('load', resolve, { once: true });
      art.addEventListener('error', resolve, { once: true });
    });
  }

  // The paper and its dot grid are the same 1080px square on every card, and
  // painting its ~900 dots was the largest single cost of a save on a phone.
  // Draw it once into an offscreen canvas and blit it after that. The key
  // carries the colours as well as the size: a palette or theme switch has to
  // repaint the sheet, and a size-only cache handed the first card's paper back
  // after the page had gone dark.
  let paperCanvas = null;
  let paperKey = '';

  function paperSheet(size, colours) {
    const key = size + '|' + colours.paper + '|' + colours.muted;
    if (paperCanvas && paperKey === key) return paperCanvas;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = colours.paper;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = colours.muted;
    ctx.globalAlpha = 0.12;
    for (let y = 26; y < size; y += 34) {
      for (let x = 28; x < size; x += 34) {
        ctx.beginPath();
        ctx.arc(x, y, 1.15, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    paperCanvas = canvas;
    paperKey = key;
    return canvas;
  }

  function paper(ctx, size, colours) {
    const sheet = paperSheet(size, colours);
    if (sheet) ctx.drawImage(sheet, 0, 0);
    else {
      ctx.fillStyle = colours.paper;
      ctx.fillRect(0, 0, size, size);
    }
  }

  // Everything a card needs before its first stroke: the mark's pixels and the
  // display face. Cached, so a second save starts drawing immediately instead
  // of waiting on the same decode and font load again.
  let prepared = null;

  function prepare() {
    if (prepared) return prepared;
    prepared = (async function () {
      await markReady();
      try {
        if (document.fonts && document.fonts.load) {
          await document.fonts.load(font(800, 64));
        }
      } catch (err) {
        /* draw with the fallback face */
      }
    })();
    return prepared;
  }

  // Decode the mark and the display face while the page is idle, so a save that
  // lands on the first tap only has to paint. The paper is left to the first
  // card: an idle hub should not hold a 4 MB canvas it may never use.
  const warm = function () { prepare().catch(function () {}); };
  if (window.requestIdleCallback) window.requestIdleCallback(warm, { timeout: 3000 });
  else window.setTimeout(warm, 1200);

  function drawDaily(data) {
    const W = 1080;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = W;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    const tiles = gameColours();
    const colours = cardColours();

    const accent = data.color || tiles[BRAND_ACCENT];
    ctx.direction = 'ltr';
    paper(ctx, W, colours);
    ctx.textBaseline = 'alphabetic';

    const markX = 80;
    const markY = 72;
    brandMark(ctx, markX, 93, 64);
    const brandX = markX + 64 + 14;
    ctx.fillStyle = colours.ink;
    ctx.font = font(800, 40);
    ctx.fillText('SIXFOLD', brandX, markY + 25);
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 10);
    tracked(ctx, t('Daily'), brandX + 1, markY + 43, 2.1);

    ctx.textAlign = 'right';
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 11);
    ctx.fillText(t('Daily Sixfold'), W - 80, markY + 22);
    ctx.fillStyle = colours.ink;
    fitFont(ctx, number(data.label || data.date || ''), 600, 19, 420);
    ctx.fillText(number(data.label || data.date || ''), W - 80, markY + 48);
    ctx.textAlign = 'left';

    ctx.fillStyle = colours.line;
    ctx.fillRect(80, 166, W - 160, 1.5);

    ctx.fillStyle = accent;
    ctx.fillRect(80, 208, 34, 3);
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 13);
    tracked(ctx, t('Today’s challenge'), 128, 214, 2.9);

    ctx.fillStyle = colours.ink;
    const game = t(data.game || 'Daily');
    fitFont(ctx, game, 800, 100, 920, 44);
    ctx.fillText(game, 80, 350);

    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 14);
    tracked(ctx, cardKind(data.kind || ''), 83, 410, 3.1);

    ctx.fillStyle = colours.ink;
    const goal = t(data.goal || '');
    fitFont(ctx, goal, 600, 26, 920, 18);
    ctx.fillText(goal, 80, 470);

    const dateWidth = Math.min(600, Math.max(270, (data.label || '').length * 15 + 70));
    roundRect(ctx, 80, 515, dateWidth, 56, 28);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.fillStyle = readableOn(accent, colours.ink, colours.paper);
    ctx.font = font(700, 19);
    ctx.textAlign = 'center';
    ctx.fillText(number(data.date || ''), 80 + dateWidth / 2, 550);
    ctx.textAlign = 'left';

    const stripY = 635;
    const strip = 76;
    for (let i = 0; i < 6; i += 1) {
      const x = 80 + i * (strip + 10);
      roundRect(ctx, x, stripY, strip, strip, 16);
      ctx.fillStyle = tiles[i];
      ctx.fill();
      if (Number(data.index) === i) {
        ctx.strokeStyle = colours.ink;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
    }
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 12);
    tracked(ctx, t('One game a day'), 82, stripY + strip + 30, 2.4);

    ctx.fillStyle = colours.ink;
    ctx.fillRect(0, 900, W, 180);
    ctx.fillStyle = colours.paper;
    ctx.font = font(800, 24);
    ctx.fillText('MOH23RD.GITHUB.IO/SIXFOLD', 80, 1000);
    ctx.fillStyle = readableOn(colours.ink, accent, colours.paper);
    ctx.font = font(700, 14);
    ctx.textAlign = 'right';
    ctx.fillText(t('Can you finish it?'), W - 80, 1000);
    ctx.textAlign = 'left';
    return canvas;
  }

  function drawApp(data) {
    const W = 1080;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = W;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    const tiles = gameColours();
    const colours = cardColours();

    ctx.direction = 'ltr';
    paper(ctx, W, colours);

    ctx.textBaseline = 'alphabetic';

    const markX = 80;
    const markY = 72;
    brandMark(ctx, markX, 93, 64);
    const brandX = markX + 64 + 14;
    ctx.fillStyle = colours.ink;
    ctx.font = font(800, 40);
    ctx.fillText('SIXFOLD', brandX, markY + 25);
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 10);
    tracked(ctx, t('Puzzle collection'), brandX + 1, markY + 43, 2.1);

    ctx.textAlign = 'right';
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 11);
    ctx.fillText(t('The pocket arcade'), W - 80, markY + 22);
    ctx.textAlign = 'left';

    ctx.fillStyle = colours.line;
    ctx.fillRect(80, 166, W - 160, 1.5);

    ctx.fillStyle = tiles[BRAND_ACCENT];
    ctx.fillRect(80, 208, 34, 3);
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 13);
    tracked(ctx, t('Six games. No filler.'), 128, 214, 2.9);

    ctx.fillStyle = colours.ink;
    fitFont(ctx, t('Six games.'), 800, 92, 900, 44);
    ctx.fillText(t('Six games.'), 80, 338);
    fitFont(ctx, t('No filler.'), 800, 92, 900, 44);
    ctx.fillText(t('No filler.'), 80, 432);

    ctx.fillStyle = colours.muted;
    const body = t('An offline pocket arcade.') + ' ' + t('No ads') + ' · ' + t('No accounts') + '.';
    fitFont(ctx, body, 600, 24, 520, 15);
    ctx.fillText(body, 80, 492);

    const stripY = 548;
    const strip = 78;
    for (let i = 0; i < 6; i += 1) {
      roundRect(ctx, 80 + i * (strip + 10), stripY, strip, strip, 16);
      ctx.fillStyle = tiles[i];
      ctx.fill();
    }
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 12);
    tracked(ctx, t('Play offline'), 82, stripY + strip + 30, 2.4);

    if (data.badge && Number(data.badge.days) > 0) {
      const color = data.badge.color || tiles[BRAND_ACCENT];
      const x = 636;
      const y = 520;
      const w = 364;
      const h = 332;
      roundRect(ctx, x, y, w, h, 24);
      ctx.fillStyle = colours.card;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = colours.muted;
      ctx.font = font(700, 11);
      tracked(ctx, t('Your badge'), x + 28, y + 36, 2.6);

      const cx = x + w / 2;
      const cy = y + 150;
      ctx.beginPath();
      ctx.arc(cx, cy, 72, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = 'rgba(33, 29, 24, 0.2)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, 60, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = readableOn(color, colours.ink, colours.paper);
      ctx.textAlign = 'center';
      ctx.font = font(800, 66);
      ctx.fillText(number(data.badge.days), cx, cy + 21);
      ctx.textAlign = 'left';

      ctx.fillStyle = readableOn(color, colours.ink, colours.paper);
      ctx.textAlign = 'center';
      const unit = t(data.badge.unit || 'DAY STREAK');
      fitFont(ctx, unit, 800, 15, w - 56, 10);
      ctx.fillText(unit, cx, y + 268);
      ctx.textAlign = 'left';
    } else {
      // No badge means no badge art at all, not a locked placeholder.
      ctx.fillStyle = colours.muted;
      ctx.font = font(700, 12);
      tracked(ctx, t('The pocket arcade'), 636, 620, 2.6);
      ctx.fillStyle = colours.ink;
      fitFont(ctx, t('No ads') + '.', 600, 22, 364, 14);
      ctx.fillText(t('No ads') + '.', 636, 658);
      fitFont(ctx, t('No accounts') + '.', 600, 22, 364, 14);
      ctx.fillText(t('No accounts') + '.', 636, 688);
      fitFont(ctx, t('Works offline') + '.', 600, 22, 364, 14);
      ctx.fillText(t('Works offline') + '.', 636, 718);
    }

    ctx.fillStyle = colours.ink;
    ctx.fillRect(0, 900, W, 180);
    ctx.fillStyle = colours.paper;
    ctx.font = font(800, 24);
    ctx.fillText('MOH23RD.GITHUB.IO/SIXFOLD', 80, 1000);
    ctx.fillStyle = readableOn(colours.ink, tiles[BRAND_ACCENT], colours.paper);
    ctx.font = font(700, 14);
    ctx.textAlign = 'right';
    ctx.fillText(t('Six games. No filler.'), W - 80, 1000);
    ctx.textAlign = 'left';

    return canvas;
  }

  function draw(data) {
    if (data && data.daily) return drawDaily(data);
    if (data && data.app) return drawApp(data);
    const W = 1080;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = W;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    const tiles = gameColours();
    const colours = cardColours();

    ctx.direction = 'ltr';
    // The quiet dotted paper from the hub and the social card.
    paper(ctx, W, colours);

    ctx.textBaseline = 'alphabetic';

    // Mark + wordmark.
    const markX = 80;
    const markY = 72;
    brandMark(ctx, markX, 93, 64);
    const brandX = markX + 64 + 14;
    ctx.fillStyle = colours.ink;
    ctx.font = font(800, 40);
    ctx.fillText('SIXFOLD', brandX, markY + 25);
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 10);
    tracked(ctx, t('Puzzle collection'), brandX + 1, markY + 43, 2.1);

    // Which cartridge this result belongs to.
    ctx.textAlign = 'right';
    ctx.fillStyle = colours.ink;
    fitFont(ctx, t(data.game || 'Sixfold'), 800, 17, 430);
    ctx.fillText(t(data.game || 'Sixfold'), W - 80, markY + 19);
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 10);
    ctx.fillText([data.number, cardKind(data.kind)].filter(Boolean).map(number).join('  ·  '), W - 80, markY + 39);
    ctx.textAlign = 'left';

    ctx.fillStyle = colours.line;
    ctx.fillRect(80, 166, W - 160, 1.5);

    // Kicker.
    ctx.fillStyle = data.accent || tiles[BRAND_ACCENT];
    ctx.fillRect(80, 208, 34, 3);
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 13);
    tracked(ctx, t('The pocket arcade'), 128, 214, 2.9);

    // Title and the number that matters.
    ctx.fillStyle = colours.ink;
    const title = cardCopy(data.title || 'Result');
    fitFont(ctx, title, 800, 64, 920, 34);
    ctx.fillText(title, 80, 306);

    const score = number(data.score == null ? '0' : data.score);
    const size = score.length <= 2 ? 224 : score.length === 3 ? 200 : score.length === 4 ? 168 : 138;
    ctx.font = font(800, size);
    ctx.fillText(score, 72, 512);

    ctx.fillStyle = tiles[BRAND_ACCENT];
    ctx.fillRect(82, 534, 118, 9);

    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 15);
    tracked(ctx, cardLabel(data.label || 'POINTS'), 84, 582, 2.8);

    if (data.meta && data.meta.length) {
      ctx.fillStyle = colours.ink;
      const meta = data.meta.map(cardCopy).map(number).join('   ·   ');
      fitFont(ctx, meta, 600, 26, 920, 15);
      ctx.fillText(meta, 80, 648);
    }

    // Six-piece footer strip in the six game colours.
    const stripY = 716;
    const strip = 64;
    for (let i = 0; i < 6; i += 1) {
      roundRect(ctx, 80 + i * (strip + 10), stripY, strip, strip, 15);
      ctx.fillStyle = tiles[i];
      ctx.fill();
    }
    ctx.fillStyle = colours.muted;
    ctx.font = font(700, 12);
    ctx.textAlign = 'right';
    ctx.fillText(t('Six games'), W - 80, stripY + 30);
    ctx.font = font(600, 11);
    ctx.fillStyle = colours.muted;
    ctx.fillText(t('No ads. No accounts. Offline.'), W - 80, stripY + 50);
    ctx.textAlign = 'left';

    // Ink footer with the address.
    ctx.fillStyle = colours.ink;
    ctx.fillRect(0, 900, W, 180);
    ctx.fillStyle = colours.paper;
    ctx.font = font(800, 24);
    ctx.fillText('MOH23RD.GITHUB.IO/SIXFOLD', 80, 1000);
    ctx.fillStyle = readableOn(colours.ink, tiles[BRAND_ACCENT], colours.paper);
    ctx.font = font(700, 14);
    ctx.textAlign = 'right';
    ctx.fillText(t('Six games. No filler.'), W - 80, 1000);
    ctx.textAlign = 'left';

    return canvas;
  }

  function fileName(data) {
    if (data.file) return String(data.file).replace(/[^a-z0-9-]+/gi, '-') + '.png';
    return 'sixfold-' + String(data.game || 'result').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png';
  }

  function asFile(blob, data) {
    const name = fileName(data);
    if (typeof File === 'function') return new File([blob], name, { type: 'image/png' });
    blob.name = name;
    return blob;
  }

  async function file(data) {
    await prepare();
    const canvas = draw(data);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) {
          reject(new Error('image unavailable'));
          return;
        }
        resolve(asFile(blob, data));
      }, 'image/png');
    });
  }

  function fileSync(data) {
    const canvas = draw(data);
    const dataUrl = canvas.toDataURL('image/png');
    const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return asFile(new Blob([bytes], { type: 'image/png' }), data);
  }

  function base64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        const result = String(reader.result || '');
        resolve(result.slice(result.indexOf(',') + 1));
      };
      reader.onerror = function () { reject(new Error('image unreadable')); };
      reader.readAsDataURL(blob);
    });
  }

  // Browsers cannot write to the photo gallery, so the same PNG is downloaded.
  function download(file) {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name || 'sixfold-result.png';
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function galleryPlugin() {
    const cap = window.Capacitor;
    if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return null;
    const plugin = cap.Plugins && cap.Plugins.GallerySave;
    // The chunked trio is the preferred path; a shell that only has the single
    // call still counts as a gallery plugin.
    return plugin && (plugin.begin || plugin.save) ? plugin : null;
  }

  // Save the card into the phone's photo gallery. Inside the Android shell the
  // GallerySave plugin writes it through MediaStore; everywhere else the file
  // is downloaded. Neither path opens a share sheet.
  //
  // The two paths are exclusive. Inside the shell a failed plugin call cannot be
  // rescued by an <a download>, which the WebView ignores, so falling back used
  // to report success for a picture that was never written.
  // 48 KiB of base64 per message: a card is split into a few pieces, no single
  // bridge message is large, and 48 KiB is a multiple of 4 so every piece
  // decodes on its own boundary.
  const CHUNK = 48 * 1024;

  // One save at a time. Two overlapping writes of the same card used to be
  // possible from a double tap, which is exactly the kind of duplicate the
  // gallery then collapses.
  let saving = null;

  function save(file) {
    if (saving) return saving;
    saving = saveOnce(file).then(function (value) {
      saving = null;
      return value;
    }, function () {
      saving = null;
      return false;
    });
    return saving;
  }

  async function saveOnce(file) {
    if (!file) return false;
    if (!window.Capacitor || !window.Capacitor.isNativePlatform || !window.Capacitor.isNativePlatform()) {
      try {
        download(file);
        return true;
      } catch (err) {
        return false;
      }
    }
    const plugin = galleryPlugin();
    if (!plugin) return false;
    const name = file.name || 'sixfold-result.png';
    try {
      const data = await base64(file);
      if (plugin.begin && plugin.write && plugin.end) {
        const started = await plugin.begin({ name: name });
        const id = started && started.id;
        if (!id) throw new Error('no image session');
        try {
          for (let at = 0; at < data.length; at += CHUNK) {
            await plugin.write({ id: id, data: data.slice(at, at + CHUNK) });
          }
          await plugin.end({ id: id });
        } catch (err) {
          if (plugin.abort) { try { await plugin.abort({ id: id }); } catch (ignored) {} }
          throw err;
        }
        return true;
      }
      await plugin.save({ data: data, name: name });
      return true;
    } catch (err) {
      return false;
    }
  }

  /* ---------- live previews ---------- */

  // The small picture on a result card is the one its Save button writes: the
  // same draw, at thumbnail size, shown before the tap. The data stays with the
  // image, so a repaint needs nothing from the game that opened the card. Merge
  // keeps its own preview in js/game.js because a save reuses the file it drew;
  // the compact result cards and Wordle use this.
  const previews = new Map();
  let previewListening = false;

  function repaintPreview(img, entry) {
    const token = entry.token + 1;
    entry.token = token;
    let pending;
    try {
      pending = file(entry.data);
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(function (blob) {
      if (entry.token !== token) return;
      const nextUrl = URL.createObjectURL(blob);
      const incoming = new Image();
      incoming.onload = function () {
        if (entry.token !== token) {
          URL.revokeObjectURL(nextUrl);
          return;
        }
        if (entry.url) URL.revokeObjectURL(entry.url);
        entry.url = nextUrl;
        img.src = nextUrl;
        img.hidden = false;
        const figure = img.closest ? img.closest('.result-preview') : null;
        if (figure) figure.hidden = false;
        // The swap fades in only once it is decoded, so a theme change never
        // leaves a blank square where the old picture was.
        img.classList.remove('is-fresh');
        void img.offsetWidth;
        img.classList.add('is-fresh');
      };
      incoming.onerror = function () { URL.revokeObjectURL(nextUrl); };
      incoming.src = nextUrl;
    }).catch(function () {
      /* an absent preview is not a save failure; the Save button reports that */
    });
  }

  function preview(img, data) {
    if (!img || !data) return;
    if (!previewListening) {
      previewListening = true;
      window.addEventListener('merge:appearance', function () {
        previews.forEach(function (entry, element) {
          // A closed card is repainted when it opens (refresh), so a palette
          // switch does not pay for a draw nobody can see.
          if (element.closest && element.closest('[hidden]')) return;
          repaintPreview(element, entry);
        });
      });
    }
    let entry = previews.get(img);
    if (!entry) {
      entry = { token: 0, url: '', data: null };
      previews.set(img, entry);
    }
    entry.data = data;
    repaintPreview(img, entry);
  }

  // A card that was closed while the page changed repaints when it opens.
  function refresh(img) {
    const entry = img && previews.get(img);
    if (entry) repaintPreview(img, entry);
  }

  window.MergeShareCard = {
    draw: draw, file: file, fileSync: fileSync, save: save,
    preview: preview, refresh: refresh
  };
})();
