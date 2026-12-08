const { test, expect } = require('@playwright/test');
const { waitForEntrance } = require('./helpers');

/* AGENTS.md allows will-change only while motion is running. A layer that is
   never released costs GPU memory on the phones this app targets, and the
   blurred bands make that memory expensive. Every check below samples the page
   at rest, after the motion that promoted an element has finished. */

/* A layer is not only promoted by will-change: in Chromium any 3D transform
   gives the element its own composited layer, which is why the permanent
   translateZ(0) hack is banned next to a stale will-change. A computed 3D
   transform serialises as matrix3d, so that prefix catches a live rotation,
   but translateZ(0) and translate3d(x, y, 0) are flattened to a 2D matrix
   once computed. Those can only be read as declared values, so both places
   they can be declared are checked: the element's inline style and the
   stylesheet rules that apply to it.

   Two consequences worth knowing. A stylesheet declared translate3d that
   positions an element is reported exactly like the promotion hack, because
   the two are the same declaration; the audit runs on the screen the player
   is on, where the game boards' tile positioning does not apply. And a rule
   that is defined but not active (a media block that does not match, a class
   nobody has) is not reported. */
async function promoted(page) {
  return page.evaluate(() => {
    // Every game board stays laid out from boot and positions its tiles with
    // translate3d, so the audit follows the screen the player is on: a board
    // nobody is looking at is not a layer this rule is about.
    const screen = document.body.dataset.screen || 'home';
    const root = document.getElementById(screen) || document.getElementById('hub') || document.body;
    const nodes = [root, ...root.querySelectorAll('*')];

    // Media and supports conditions gate a rule the same way the engine gates
    // it, so a desktop-only or supports-only rule is not read on a page where
    // it does not apply.
    const applies = (rule) => {
      for (let parent = rule.parentRule; parent; parent = parent.parentRule) {
        if (parent.media && !matchMedia(parent.media.mediaText).matches) return false;
        if (!parent.media && parent.conditionText) {
          try {
            if (!window.CSS || !CSS.supports || !CSS.supports(parent.conditionText)) return false;
          } catch (error) {
            return false;
          }
        }
      }
      return true;
    };

    const fromStylesheets = new Map();
    const visit = (rule) => {
      const transform = rule.style && rule.style.transform;
      if (transform && /translateZ|translate3d/i.test(transform) && applies(rule)) {
        for (const element of nodes) {
          let matches = false;
          try {
            matches = element.matches(rule.selectorText);
          } catch (error) {
            matches = false;
          }
          if (matches) {
            fromStylesheets.set(element, transform);
            break;
          }
        }
      }
      if (rule.cssRules) for (const child of rule.cssRules) visit(child);
    };
    for (const sheet of document.styleSheets) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (error) {
        continue; // a cross-origin sheet cannot be read, and this app has none
      }
      if (rules) for (const rule of rules) visit(rule);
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
