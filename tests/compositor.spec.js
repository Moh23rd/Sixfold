const { test, expect } = require('@playwright/test');
const { waitForEntrance } = require('./helpers');

/* AGENTS.md allows will-change only while motion is running. A layer that is
   never released costs GPU memory on the phones this app targets, and the
   blurred bands make that memory expensive. Every check below samples the page
   at rest, after the motion that promoted an element has finished. */

/* A layer is not only promoted by will-change: in Chromium any 3D transform
   gives the element its own composited layer, which is why a permanent
   translateZ(0) is banned next to a stale will-change. A computed 3D rotation
   serialises as matrix3d, but translateZ(0) and translate3d(x, y, 0) flatten
   to a 2D matrix once computed, so those are read as declared values: from the
   element's inline style and from the stylesheet rules that apply to it. */
async function promoted(page) {
  return page.evaluate(() => {
    // Every game board stays laid out from boot and positions its tiles with
    // translate3d, so the audit follows the screen the player is on: a board
    // nobody is looking at is not a layer this rule is about.
    const screen = document.body.dataset.screen || 'home';
    const root = document.getElementById(screen) || document.getElementById('hub') || document.body;
    const nodes = [root, ...root.querySelectorAll('*')];

    // A stylesheet's translateZ(0) exists only in the rule, so the sheets have
    // to be read. A rule counts when an element on this screen matches it and
    // its media block is active; the shell nests rules at most one container
    // deep, and other conditions are not re-evaluated. Every sheet is
    // same-origin, so cssRules is readable; a cross-origin one would throw here
    // rather than go unchecked, and this app has none.
    const fromStylesheets = new Map();
    const visit = (rule, parent) => {
      if (parent && parent.media && !matchMedia(parent.media.mediaText).matches) return;
      const transform = rule.style && rule.style.transform;
      if (transform && rule.selectorText && /translateZ|translate3d/i.test(transform)) {
        for (const element of nodes) {
          let matches = false;
          try {
            matches = element.matches(rule.selectorText);
          } catch (error) {
            matches = false; // a pseudo-element selector has no element to match
          }
          if (matches) {
            fromStylesheets.set(element, transform);
            break;
          }
        }
      }
      if (rule.cssRules) for (const child of rule.cssRules) visit(child, rule);
    };
    for (const sheet of document.styleSheets) {
      for (const rule of sheet.cssRules) visit(rule, null);
    }

    const found = [];
    for (const element of nodes) {
      const style = getComputedStyle(element);
      const inline = element.style.willChange;
      const willChange = inline || (style.willChange !== 'auto' ? style.willChange : '');
      const declared = element.style.transform;
      const reasons = [];
      if (willChange) reasons.push('will-change: ' + willChange);
      if (style.transform.startsWith('matrix3d')) reasons.push('transform: ' + style.transform);
      else if (/translate3d|translateZ|rotate3d|matrix3d/i.test(declared)) reasons.push('transform: ' + declared);
      if (fromStylesheets.has(element)) reasons.push('stylesheet transform: ' + fromStylesheets.get(element));
      if (reasons.length === 0) continue;
      const classes = typeof element.className === 'string'
        ? element.className.trim().split(/\s+/).filter(Boolean).map((name) => '.' + name).join('')
        : '';
      found.push(
        (element.id ? '#' + element.id : element.tagName.toLowerCase()) + classes +
        ' [' + reasons.join('; ') + ']'
      );
    }
    return found;
  });
}

test('the hub releases every compositor layer once it is at rest', async ({ page }) => {
  await page.goto('/');
  await waitForEntrance(page);
  expect(await promoted(page)).toEqual([]);

  // A theme switch promotes the hub and the sheet cards for its cross-fade.
  // The theme controls live in the settings sheet, so open it first.
  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();
  await page.locator('#theme-seg button').last().click();
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.classList.contains('is-theme-fading')
  )).toBe(false);
  await page.waitForFunction(() => getComputedStyle(document.getElementById('hub')).willChange === 'auto');
  expect(await promoted(page), 'the cross-fade promotion is released').toEqual([]);

  // Closing the sheet must release the promoted card too.
  await page.locator('#sheet-done').click();
  await expect(page.locator('#sheet')).toBeHidden();
  await waitForEntrance(page);
  expect(await promoted(page), 'the closed sheet keeps no layer').toEqual([]);
});

test('the cover tilt holds its layer only while the pointer is over it', async ({ page }) => {
  await page.goto('/');
  await waitForEntrance(page);

  const art = await page.locator('.home-hero-art').boundingBox();
  await page.mouse.move(art.x + art.width * 0.7, art.y + art.height * 0.3);
  await expect.poll(() => page.evaluate(() =>
    document.querySelector('.home-six').classList.contains('is-tilting')
  )).toBe(true);
  expect(await page.evaluate(() =>
    getComputedStyle(document.querySelector('.home-six')).willChange
  )).toBe('transform');

  await page.mouse.move(0, 0);
  await expect.poll(() => page.evaluate(() =>
    document.querySelector('.home-six').classList.contains('is-tilting')
  )).toBe(false);
  // The class drops immediately, but the 180ms return transition still exposes
  // a 3D matrix until it lands, so wait for the element to be flat again.
  await page.waitForFunction(() => {
    const style = getComputedStyle(document.querySelector('.home-six'));
    return style.willChange === 'auto' && !style.transform.startsWith('matrix3d');
  });
  expect(await promoted(page), 'the tilt layer is released with the class').toEqual([]);
});

test('a game screen does not leave a promoted layer behind', async ({ page }) => {
  await page.goto('/');
  await waitForEntrance(page);

  await page.locator('.home-game[data-game="water"]').click();
  await expect(page.locator('#water-canvas')).toBeVisible();
  await waitForEntrance(page);
  expect(await promoted(page), 'the Water Sort board holds no hint').toEqual([]);

  await page.locator('#water [data-back]').first().click();
  await expect(page.locator('#hub')).toBeVisible();
  await waitForEntrance(page);
  expect(await promoted(page), 'returning to the hub releases the play screen').toEqual([]);
});

// The three tests above prove the app is clean; this one proves the audit can
// see the defect it is looking for. Without it, a detector that only matched a
// class name or a typo in a property would pass every check above.
test('the audit reports a planted layer of every kind', async ({ page }) => {
  await page.goto('/');
  await waitForEntrance(page);

  await page.evaluate(() => {
    const hub = document.getElementById('hub');
    const willChange = document.createElement('div');
    willChange.id = 'planted-will-change';
    willChange.style.willChange = 'transform';
    hub.appendChild(willChange);

    const transform = document.createElement('div');
    transform.id = 'planted-transform';
    transform.style.transform = 'translateZ(0)';
    hub.appendChild(transform);

    // The same declaration from a stylesheet computes to the same 2D matrix,
    // so only the rule itself can reveal it.
    const style = document.createElement('style');
    style.textContent = '#planted-stylesheet { transform: translateZ(0); }';
    document.head.appendChild(style);
    const stylesheet = document.createElement('div');
    stylesheet.id = 'planted-stylesheet';
    hub.appendChild(stylesheet);
  });

  const layers = await promoted(page);
  expect(layers.some((entry) => entry.startsWith('#planted-will-change'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-transform'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-stylesheet'))).toBe(true);
});
