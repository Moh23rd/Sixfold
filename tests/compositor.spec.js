const { test, expect } = require('@playwright/test');
const { waitForEntrance } = require('./helpers');

/* AGENTS.md allows will-change only while motion is running. A layer that is
   never released costs GPU memory on the phones this app targets, and the
   blurred bands make that memory expensive. Every check below samples the page
   at rest, after the motion that promoted an element has finished. */

/* A layer is not only promoted by will-change: in Chromium a 3D transform gives
   the element its own composited layer, which is why a permanent translateZ(0)
   is banned next to a stale will-change. A computed 3D rotation serialises as
   matrix3d, but translateZ(0) flattens once computed, so it is read as a
   declared value: from the element's inline style and from the stylesheet rules
   that apply. Merge positions its tiles with a flat translate3d(x, y, 0), which
   this audit treats as positioning, so the ban covers translateZ and
   depth-bearing transforms. */
async function promoted(page) {
  return page.evaluate(() => {
    // will-change is the leak and translateZ is banned outright; Merge places
    // its tiles with translate3d(x, y, 0), so only a translateZ or a
    // depth-bearing translate3d is a promotion here.
    const promotes = (transform) => {
      if (/translateZ\(/i.test(transform)) return true;
      const calls = /translate3d\(([^)]*)\)/gi;
      let call;
      while ((call = calls.exec(transform))) {
        const z = call[1].split(',')[2];
        if (z && !/^\s*0*(?:\.0*)?(?:px|%|em|rem)?\s*$/i.test(z)) return true;
      }
      return false;
    };

    // Every screen stays laid out from boot, so the audit follows the one the
    // player is on: a board nobody is looking at is not a layer this rule is
    // about. Merge is the page itself and carries no game id.
    const screen = document.body.dataset.screen;
    const root = screen === 'merge' ? document.querySelector('main.app') : document.getElementById(screen);
    if (!root) throw new Error('compositor audit found no root for screen ' + screen);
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
      if (transform && rule.selectorText && promotes(transform)) {
        // A pseudo-element selector reports no match for its host and does not
        // throw, so match the selector it hangs off: `.x::before` still
        // promotes a layer.
        const selectors = rule.selectorText.split(',').map((part) =>
          (part.includes('::') ? part.split('::')[0] : part).trim()
        );
        for (const element of nodes) {
          let matches = false;
          for (const selector of selectors) {
            try {
              if (element.matches(selector)) { matches = true; break; }
            } catch (error) {
              matches = false; // a selector the engine cannot parse
            }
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
      const willChange = style.willChange !== 'auto' ? style.willChange : '';
      const declared = element.style.transform;
      const reasons = [];
      if (willChange) reasons.push('will-change: ' + willChange);
      if (style.transform.startsWith('matrix3d')) reasons.push('transform: ' + style.transform);
      else if (promotes(declared)) reasons.push('transform: ' + declared);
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
  // The page promotion for a theme switch runs in the native shell only; the
  // shell flag is what makes the cross-fade below a real check.
  await page.addInitScript(() => {
    window.Capacitor = { isNativePlatform: () => true };
  });
  await page.goto('/');
  await waitForEntrance(page);
  expect(await promoted(page)).toEqual([]);

  // A theme switch promotes the hub and the sheet cards for its cross-fade.
  // The theme controls live in the settings sheet, so open it first.
  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();
  await page.locator('#theme-seg button').last().click();
  expect(await page.evaluate(() => getComputedStyle(document.getElementById('hub')).willChange),
    'the shell promotes the page for the cross-fade').toBe('opacity');
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.classList.contains('is-theme-fading')
  )).toBe(false);
  await page.waitForFunction(() => {
    const released = (selector) => getComputedStyle(document.querySelector(selector)).willChange === 'auto';
    return released('#hub') && released('.sheet-card');
  });
  expect(await promoted(page), 'the cross-fade promotion is released').toEqual([]);

  // Closing the sheet must release the promoted card too. The card sits outside
  // the sampled hub, so read its release where it is.
  await page.locator('#sheet-done').click();
  await expect(page.locator('#sheet')).toBeHidden();
  await waitForEntrance(page);
  await expect.poll(() => page.evaluate(() =>
    getComputedStyle(document.querySelector('.sheet-card')).willChange
  )).toBe('auto');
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

  // Merge is the page itself, so a lookup by game id would sample the hidden
  // hub and pass without looking at the board.
  await page.locator('.home-game[data-game="merge"]').click();
  await expect(page.locator('body')).toHaveAttribute('data-screen', 'merge');
  await expect(page.locator('main.app')).toBeVisible();
  await waitForEntrance(page);
  expect(await promoted(page), 'the Merge board holds no hint').toEqual([]);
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

    // A depth-bearing translate3d is a promotion even though the flat one the
    // Merge board uses for positioning is not.
    const depth = document.createElement('div');
    depth.id = 'planted-depth';
    depth.style.transform = 'translate3d(0, 0, 10px)';
    hub.appendChild(depth);

    const flat = document.createElement('div');
    flat.id = 'planted-flat';
    flat.style.transform = 'translate3d(12px, 8px, 0)';
    hub.appendChild(flat);

    // The same declaration from a stylesheet computes to the same 2D matrix,
    // so only the rule itself can reveal it. The pseudo-element rule stands for
    // a sheet that styles a ::before instead of the element.
    const style = document.createElement('style');
    style.textContent =
      '#planted-stylesheet { transform: translateZ(0); }\n' +
      '#planted-pseudo::before { transform: translateZ(0); }';
    document.head.appendChild(style);
    const stylesheet = document.createElement('div');
    stylesheet.id = 'planted-stylesheet';
    hub.appendChild(stylesheet);
    const pseudo = document.createElement('div');
    pseudo.id = 'planted-pseudo';
    hub.appendChild(pseudo);
  });

  const layers = await promoted(page);
  expect(layers.some((entry) => entry.startsWith('#planted-will-change'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-transform'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-depth'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-stylesheet'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-pseudo'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-flat')), 'flat tile positioning is not a layer').toBe(false);
});
