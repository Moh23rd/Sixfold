const { test, expect } = require('@playwright/test');
const { waitForEntrance } = require('./helpers');

/* AGENTS.md allows will-change only while motion is running. A layer that is
   never released costs GPU memory on the phones this app targets, and the
   blurred bands make that memory expensive. Every check below samples the page
   at rest, after the motion that promoted an element has finished. */

/* A layer is not only promoted by will-change: in Chromium any 3D transform
   gives the element its own composited layer, which is why the permanent
   translateZ(0) hack is banned next to a stale will-change. A computed 3D
   transform serialises as matrix3d even when it is the identity, so that
   prefix catches translateZ, translate3d and rotate3d alike. A computed 2D
   transform is a plain matrix and is left alone. */
async function promoted(page) {
  return page.evaluate(() => {
    // Every game board stays laid out from boot and positions its tiles with
    // translate3d, so the audit follows the screen the player is on: a board
    // nobody is looking at is not a layer this rule is about.
    const screen = document.body.dataset.screen || 'home';
    const root = document.getElementById(screen) || document.getElementById('hub') || document.body;
    const found = [];
    root.querySelectorAll('*').forEach((element) => {
      const style = getComputedStyle(element);
      const inline = element.style.willChange;
      const willChange = inline || (style.willChange !== 'auto' ? style.willChange : '');
      const reasons = [];
      if (willChange) reasons.push('will-change: ' + willChange);
      // Chromium flattens translateZ(0) and translate3d(x, y, 0) into a 2D
      // matrix once computed, so the declared inline transform is the only
      // place that layer stays visible; a 3D rotation keeps its matrix3d.
      const declared = element.style.transform;
      const is3d = style.transform.startsWith('matrix3d') ||
        /translate3d|translateZ|rotate3d|matrix3d/i.test(declared);
      if (is3d) reasons.push('transform: ' + (declared || style.transform));
      if (reasons.length === 0) return;
      const classes = typeof element.className === 'string'
        ? element.className.trim().split(/\s+/).filter(Boolean).map((name) => '.' + name).join('')
        : '';
      found.push(
        (element.id ? '#' + element.id : element.tagName.toLowerCase()) + classes +
        ' [' + reasons.join('; ') + ']'
      );
    });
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
test('the audit reports a planted layer of either kind', async ({ page }) => {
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
  });

  const layers = await promoted(page);
  expect(layers.some((entry) => entry.startsWith('#planted-will-change'))).toBe(true);
  expect(layers.some((entry) => entry.startsWith('#planted-transform'))).toBe(true);
});
