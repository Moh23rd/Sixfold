const { test, expect } = require('@playwright/test');

const STATE_KEY = 'merge-games.water.state.v3';
const TUBE = '#water-tubes .water-tube';

async function seed(page, tubes) {
  await page.addInitScript(({ key, tubes }) => {
    localStorage.setItem(key, JSON.stringify({
      level: 0,
      tubes: tubes,
      moves: 0,
      history: [],
      solved: false
    }));
  }, { key: STATE_KEY, tubes });
  await page.goto('/#water');
  await page.waitForSelector(TUBE);
}

test('a full tube is sealed with a cork and keeps it after reload', async ({ page }) => {
  await seed(page, [[0, 0, 0, 0], [1], [], [], []]);

  const sealed = page.locator(TUBE).nth(0);
  await expect(sealed.locator('.water-cork')).toHaveCount(1);
  await expect(sealed.locator('.water-cork')).toBeVisible();
  await expect(sealed.locator('.water-glass')).not.toHaveClass(/is-cork-flashing/);

  // A mixed or short tube is not sealed.
  await expect(page.locator(TUBE).nth(1).locator('.water-cork')).toHaveCount(0);

  await page.reload();
  await page.waitForSelector(TUBE);

  const reloaded = page.locator(TUBE).nth(0);
  await expect(reloaded.locator('.water-cork')).toBeVisible();
  expect(await reloaded.locator('.water-cork').evaluate((cork) => cork.getAnimations().length)).toBe(0);
});
