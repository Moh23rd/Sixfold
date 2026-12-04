const { expect } = require('@playwright/test');

async function waitForEntrance(page) {
  // Screens fade and lift into place. Axe has to measure the settled design; a
  // frame mid-transition reports blended colors. Infinite marquees are ignored.
  await page.waitForFunction(() => {
    return !document.body.getAnimations({ subtree: true }).some((animation) => {
      const timing = animation.effect && animation.effect.getComputedTiming();
      return timing && timing.endTime !== Infinity && animation.playState === 'running';
    });
  });
}

const LANGUAGE_NAMES = {
  en: 'English', es: 'Spanish', fr: 'French', de: 'German',
  'zh-Hans': 'Simplified Chinese', 'zh-Hant': 'Traditional Chinese',
  ja: 'Japanese', ko: 'Korean', 'pt-BR': 'Brazilian Portuguese',
  hi: 'Hindi', kn: 'Kannada', ar: 'Arabic'
};
const LOCALES = Object.keys(LANGUAGE_NAMES);

async function expectNoClippedText(page, screen, rootSelector) {
  await page.mouse.move(0, 0);
  await waitForEntrance(page);
  const issues = await page.evaluate((rootSelector) => {
    const root = document.querySelector(rootSelector) || document.body;
    const problems = [];
    const viewport = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > viewport + 1) {
      problems.push('page scrolls horizontally (' + document.documentElement.scrollWidth + 'px for ' + viewport + 'px)');
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue.trim()) continue;
      const parent = node.parentElement;
      // Decorative ticker copy is aria-hidden and deliberately scrolls past the
      // viewport; its clipping is the design, not a layout defect.
      if (!parent || parent.closest('script,style,svg,textarea,.sr-only,[hidden],.home-ticker')) continue;
      let visiblyHidden = false;
      for (let ancestor = parent; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) { visiblyHidden = true; break; }
      }
      if (visiblyHidden) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = Array.from(range.getClientRects()).filter((rect) => rect.width > 0.5 && rect.height > 0.5);
      if (!lines.length) continue;

      let box = parent;
      while (box && box !== document.body) {
        const boxStyle = getComputedStyle(box);
        const overflow = boxStyle.overflowX + boxStyle.overflowY;
        if (/auto|scroll/.test(overflow)) break;
        if (/hidden|clip/.test(overflow)) {
          const bounds = box.getBoundingClientRect();
          const clipped = lines.some((line) => line.left < bounds.left - 1 || line.right > bounds.right + 1 || line.top < bounds.top - 1 || line.bottom > bounds.bottom + 1);
          if (clipped) {
            problems.push('clipped: "' + node.nodeValue.trim().slice(0, 48) + '" in ' + (box.tagName.toLowerCase() + (box.id ? '#' + box.id : '') + (box.className && typeof box.className === 'string' ? '.' + box.className.trim().split(/\s+/).join('.') : '')));
          }
          break;
        }
        box = box.parentElement;
      }

      lines.forEach((line) => {
        if (line.right > viewport + 1 || line.left < -1) {
          problems.push('outside viewport: "' + node.nodeValue.trim().slice(0, 48) + '"');
        }
      });
    }

    root.querySelectorAll('button, a').forEach((element) => {
      if (element.innerText.trim().length < 3 || element.closest('[hidden],.sr-only,.home-ticker')) return;
      if (element.scrollWidth > element.clientWidth + 2 || element.scrollHeight > element.clientHeight + 2) {
        problems.push('overflowing control: "' + element.innerText.trim().slice(0, 48) + '"');
      }
    });
    return Array.from(new Set(problems));
  }, rootSelector);
  expect(issues, 'layout issues on ' + screen + ':\n' + issues.join('\n')).toEqual([]);
}

async function openLanguagePicker(page) {
  const picker = page.locator('#language-picker');
  if (!(await picker.evaluate((element) => element.open))) {
    await page.locator('#language-picker summary').click();
  }
}

async function chooseLocale(page, locale) {
  await openLanguagePicker(page);
  await page.locator('[data-locale="' + locale + '"]').click();
}

async function setPreferences(page, theme, locale) {
  await page.addInitScript(({ theme, locale }) => {
    localStorage.setItem('merge2048.theme', theme);
    localStorage.setItem('sixfold.locale.v1', locale);
  }, { theme, locale });
}

/* Transient states last less than one protocol round-trip: a 160 ms press, a
   320 ms leave, a 240 ms stagger, a 3 s pause. Polling for one after the action
   is a race the test loses on a loaded runner, and widening the timeout only
   swaps that race for a slower one. These record the state where it is
   created — the observer's callback runs while the class is on, and
   animationstart runs while the animation plays — so the assertion below reads
   the instant that mattered, never a sample taken afterwards.

     recordTransient(page, name, spec)        start watching now
     recordTransientOnBoot(page, name, spec)  watch from the next navigation's
                                              first script, for a state that can
                                              appear during boot before the
                                              test's first round-trip
     readTransient(page, name)                the record, or null
     waitForTransient(page, name, { above })  resolve once count > above

   spec:
     selector    element whose class marks the moment (class kind)
     class       the class whose appearance is the moment
     ends        also record when that class goes away, as `endedAt`
     animation   instead: the animation whose start is the moment
     scope       animation only: only starts inside this element count
     attribute   instead: the attribute whose write is the moment, for a paint
                 that is a style write rather than a class (the hub's stretch
                 transform, which is set inside the touch handler)
     keep        fields sampled at that first occurrence, as
                 { name, pick, from, class }
                 pick: 'class', 'hasClass', 'animation', 'transform', 'running'
                 from: 'target' (the watched element), 'html', or a selector

   A record is { count, at, endedAt, fields }: the fields are sampled once,
   while the state is live, so they describe the instant and not whatever a
   later read would find. */
function transientRecorder() {
  if (window.__transient) return;
  window.__transient = {};

  function elementOf(from, target) {
    if (!from || from === 'target') return target;
    if (from === 'html') return document.documentElement;
    return document.querySelector(from);
  }

  function sample(element, field) {
    if (!element) return null;
    switch (field.pick) {
      case 'class': return element.className;
      case 'hasClass': return element.classList.contains(field.class);
      case 'animation': return getComputedStyle(element).animationName;
      case 'transform': return getComputedStyle(element).transform;
      case 'running': return element.getAnimations().some((animation) =>
        animation.playState === 'running' && Boolean(animation.animationName)
      );
      default: throw new Error('unknown transient field pick: ' + field.pick);
    }
  }

  window.__transientArm = function (name, spec) {
    const record = { count: 0, at: null, endedAt: null, fields: {} };
    window.__transient[name] = record;

    function hit(target) {
      record.count += 1;
      if (record.at !== null) return;
      record.at = performance.now();
      (spec.keep || []).forEach((field) => {
        record.fields[field.name] = sample(elementOf(field.from, target), field);
      });
    }

    if (spec.animation) {
      document.addEventListener('animationstart', (event) => {
        if (event.animationName !== spec.animation) return;
        if (spec.scope && !event.target.closest(spec.scope)) return;
        hit(event.target);
      });
      return;
    }

    if (spec.attribute) {
      // A style write is the paint: the stretch handlers set the transform
      // synchronously inside the touch event, so the mutation is the frame the
      // gesture produced, and it is gone by the time a later reading looks.
      new MutationObserver((mutations) => {
        const target = document.querySelector(spec.selector);
        if (!target) return;
        for (const mutation of mutations) {
          if (mutation.target === target) hit(target);
        }
      }).observe(document, {
        attributes: true,
        attributeFilter: [spec.attribute],
        subtree: true
      });
      return;
    }

    // Watch from the document so a class that lands on an element built later
    // (the pause is armed on boot, its button is not) is still seen at the
    // mutation that adds it.
    let on = false;
    new MutationObserver(() => {
      const target = document.querySelector(spec.selector);
      if (!target) return;
      const now = target.classList.contains(spec.class);
      if (now && !on) hit(target);
      if (!now && on && spec.ends) record.endedAt = performance.now();
      on = now;
    }).observe(document, { attributes: true, attributeFilter: ['class'], subtree: true });
  };
}

async function recordTransient(page, name, spec) {
  await page.evaluate(transientRecorder);
  await page.evaluate(({ name, spec }) => window.__transientArm(name, spec), { name, spec });
}

async function recordTransientOnBoot(page, name, spec) {
  await page.addInitScript(transientRecorder);
  await page.addInitScript(({ name, spec }) => window.__transientArm(name, spec), { name, spec });
}

async function readTransient(page, name) {
  return page.evaluate((name) => (window.__transient && window.__transient[name]) || null, name);
}

async function waitForTransient(page, name, options = {}) {
  const above = options.above || 0;
  await page.waitForFunction(
    ({ name, above }) => {
      const record = window.__transient && window.__transient[name];
      return Boolean(record) && record.count > above;
    },
    { name, above }
  );
}

/* The hidden seventh game opens from a press-and-hold on the cover mark. A
   Playwright click is too short for that, and the welcome sheet can be over
   the hub, so drive the real pointer events directly. */
async function holdCover(page) {
  await page.evaluate(async () => {
    const piece = document.querySelector('.home-six-piece');
    if (!piece) throw new Error('cover piece missing');
    const rect = piece.getBoundingClientRect();
    const at = {
      bubbles: true,
      cancelable: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      pointerId: 1,
      pointerType: 'touch',
      isPrimary: true
    };
    piece.dispatchEvent(new PointerEvent('pointerdown', at));
    await new Promise((resolve) => setTimeout(resolve, 720));
    piece.dispatchEvent(new PointerEvent('pointerup', at));
  });
  // The hold either opens the reveal, or — on a profile that already found the
  // hidden game — goes straight to Wordle. Both are states the callers wait on
  // next; this used to be a 360 ms guess at which one arrives.
  await page.waitForSelector('#hidden-reveal.is-open, body[data-screen="wordle"]', { timeout: 5000 });
}

// A screenshot's red channel, row by row. Playwright returns a PNG and the repo
// has no image decoder as a dependency, so the ramp test reads the one format
// it gets: 8-bit RGB/RGBA, the filters Chromium's encoder emits.
function pngGrey(buffer) {
  const zlib = require('node:zlib');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    pos += 12 + length;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (bitDepth !== 8 || !channels) throw new Error(`unsupported PNG ${bitDepth}-bit type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const grey = Buffer.alloc(width * height);
  let previous = Buffer.alloc(stride);
  let read = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[read];
    read += 1;
    const line = Buffer.from(raw.subarray(read, read + stride));
    read += stride;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = previous[x];
      const c = x >= channels ? previous[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = value & 0xff;
    }
    for (let x = 0; x < width; x += 1) grey[y * width + x] = line[x * channels];
    previous = line;
  }
  return { width, height, grey };
}

module.exports = {
  LANGUAGE_NAMES,
  LOCALES,
  waitForEntrance,
  recordTransient,
  recordTransientOnBoot,
  readTransient,
  waitForTransient,
  expectNoClippedText,
  openLanguagePicker,
  chooseLocale,
  setPreferences,
  holdCover,
  pngGrey
};
