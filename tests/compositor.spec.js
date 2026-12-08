const { test, expect } = require('@playwright/test');
const { waitForEntrance } = require('./helpers');

/* AGENTS.md allows will-change only while motion is running. A layer that is
   never released costs GPU memory on the phones this app targets, and the
   blurred bands make that memory expensive. Every check below samples the page
   at rest, after the motion that promoted an element has finished. */

async function promoted(page) {
  return page.evaluate(() => {
    const found = [];
    document.querySelectorAll('*').forEach((element) => {
      const inline = element.style.willChange;
      const computed = getComputedStyle(element).willChange;
      const active = (computed && computed !== 'auto') || inline;
      if (!active) return;
      const classes = typeof element.className === 'string'
        ? element.className.trim().split(/\s+/).filter(Boolean).map((name) => '.' + name).join('')
        : '';
      found.push(
        (element.id ? '#' + element.id : element.tagName.toLowerCase()) + classes +
        ' [' + (inline || computed) + ']'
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
