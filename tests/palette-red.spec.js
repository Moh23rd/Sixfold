const { test, expect } = require('@playwright/test');

function channels(value) {
  const text = String(value).trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(text);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  const match = /(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(text);
  if (!match) throw new Error('not a colour: ' + value);
  return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]) };
}

function luminance({ r, g, b }) {
  const part = (value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * part(r) + 0.7152 * part(g) + 0.0722 * part(b);
}

function contrast(a, b) {
  const high = Math.max(luminance(a), luminance(b));
  const low = Math.min(luminance(a), luminance(b));
  return (high + 0.05) / (low + 0.05);
}

test('Red reads as red in its tiles, thumbnail and custom picker', async ({ page }) => {
  await page.goto('/?perf=full');
  await page.waitForSelector('[data-palette-opt="red"]', { state: 'attached' });
  await page.evaluate(() => document.querySelector('[data-palette-opt="red"]').click());
  await page.waitForFunction(() => !document.documentElement.classList.contains('is-theme-fading'));

  const seen = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return {
      light: root.getPropertyValue('--t4').trim(),
      mid: root.getPropertyValue('--t64').trim(),
      deep: root.getPropertyValue('--t2048').trim(),
      inkLow: root.getPropertyValue('--ink-tile-low').trim(),
      dots: Array.from(document.querySelectorAll('[data-palette-opt="red"] .swatches span'))
        .map((dot) => getComputedStyle(dot).backgroundColor),
      picker: document.getElementById('colour-picker').value.toLowerCase(),
      hex: document.getElementById('colour-hex').value
    };
  });

  const light = channels(seen.light);
  const mid = channels(seen.mid);
  const deep = channels(seen.deep);

  // A true red has green and blue at the same level. Salmon and orange have
  // visibly more green than blue, which is what the old ramp showed.
  for (const [name, colour] of [['light', light], ['mid', mid], ['deep', deep]]) {
    expect(Math.abs(colour.g - colour.b), name + ' is not orange').toBeLessThanOrEqual(2);
    // Even the blush tile leans red; the mid and deep tiles are unmistakable.
    expect(colour.r, name + ' is red-dominant').toBeGreaterThan(colour.g + (name === 'light' ? 25 : 60));
  }
  expect(luminance(light)).toBeGreaterThan(luminance(mid));
  expect(luminance(mid)).toBeGreaterThan(luminance(deep));
  expect(contrast(mid, { r: 255, g: 255, b: 255 }), 'white numbers on a 64 tile').toBeGreaterThanOrEqual(4.5);
  expect(contrast(deep, { r: 255, g: 255, b: 255 }), 'white numbers on the deepest tile').toBeGreaterThanOrEqual(7);
  expect(contrast(light, channels(seen.inkLow)), 'dark numbers on the lightest tile').toBeGreaterThanOrEqual(4.5);

  // The thumbnail uses the deep half of the ramp, so all three dots read red.
  const dots = seen.dots.map((dot) => {
    const colour = channels(dot);
    expect(Math.abs(colour.g - colour.b), 'a swatch dot is not orange').toBeLessThanOrEqual(2);
    expect(colour.r, 'a swatch dot is red-dominant').toBeGreaterThan(colour.g + 60);
    return colour;
  });
  expect(luminance(dots[0])).toBeGreaterThan(luminance(dots[2]));

  // Choosing Red previews that red in the custom controls. Selecting Custom
  // still restores the reader's own saved hex.
  expect(seen.picker).toBe(seen.mid);
  expect(seen.hex).toBe(seen.mid.toUpperCase());
});
