const { test, expect } = require('@playwright/test');
const { waitForEntrance } = require('./helpers');

// Canvas and gradient art has no textual assertion that can tell a missing
// stem, a shifted tube or a flat background from the intended frame. These
// baselines are small element shots, not full pages, so an unrelated copy
// change does not move them. A one-percent pixel budget absorbs antialiasing
// while a lost colour, shape or shadow still fails.
const SHOT = { animations: 'disabled', maxDiffPixelRatio: 0.01 };

test('the hub fruit thumbnail keeps its painted fruit', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => document.fonts.ready);
  await waitForEntrance(page);
  await page.mouse.move(0, 0);
  await expect(page.locator('.home-game--fruit .home-game-stage'))
    .toHaveScreenshot('hub-fruit.png', SHOT);
});

test('the Water Sort board paints its glasses and liquid', async ({ page }) => {
  await page.goto('/#water');
  await page.waitForSelector('#water-tubes .water-tube');
  await page.waitForFunction(() => Boolean(document.getElementById('water-canvas')));
  await waitForEntrance(page);
  await page.mouse.move(0, 0);
  await expect(page.locator('.water-board')).toHaveScreenshot('water-board.png', SHOT);
});

test('the Fruit Merge board settles on its painted frame', async ({ page }) => {
  // The opening fruit is drawn at random, so the baseline would otherwise be a
  // bet on which one came up. A fixed stream keeps the shot about the paint.
  await page.addInitScript(() => {
    let seed = 7;
    Math.random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
  });
  await page.goto('/#fruit');
  await page.waitForSelector('#fruit-canvas');
  // The frame loop stops itself when the board is at rest, so the board is
  // still by the time the screenshot is taken.
  await waitForEntrance(page);
  await page.mouse.move(0, 0);
  await expect(page.locator('#fruit-canvas')).toHaveScreenshot('fruit-board.png', SHOT);
});
