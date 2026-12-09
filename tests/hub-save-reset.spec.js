const { test, expect } = require('@playwright/test');

async function boot(page) {
  await page.addInitScript(() => {
    localStorage.setItem('sixfold.welcome.v1', '1');
    localStorage.removeItem('sixfold.hub.order.v1');
    localStorage.removeItem('sixfold.whats-new.dismissed');
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveClass(/home-ready/);
}

test('the hub save button shows a check, then returns to its icon', async ({ page }) => {
  await boot(page);
  const share = page.locator('#hub-share');
  await share.click();
  await expect(share).toHaveAttribute('data-save', 'done');
  await expect(share.locator('.share-check')).toHaveCSS('opacity', '1');
  // The filled square keeps its save glyph. A blank fill with only the corner
  // tab read as a broken button.
  await expect(share.locator('.share-icon')).toHaveCSS('opacity', '1');
  await expect(share).not.toHaveAttribute('data-save', 'done', { timeout: 3200 });
  await expect(share.locator('.share-check')).toHaveCSS('opacity', '0');
});

test('returning every card to the default order hides the reset', async ({ page }) => {
  await boot(page);
  const first = page.locator('.home-grid .home-game').first();
  await first.focus();
  await page.keyboard.press('Alt+ArrowDown');
  const reset = page.locator('#hub-order-reset');
  await expect(reset).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('sixfold.hub.order.v1'))).not.toBeNull();

  // The card that moved down is now second. Move it back and the stored
  // arrangement must be gone, not merely equivalent to the default.
  const moved = page.locator('.home-grid .home-game').nth(1);
  await moved.focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(reset).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('sixfold.hub.order.v1'))).toBeNull();
});

test('What’s New opens as one card, with no per-word spans', async ({ page }) => {
  await boot(page);
  const card = page.locator('#whats-new');
  await expect(card.locator('.wn-word')).toHaveCount(0);
  await card.locator('summary').click();
  await expect(card).not.toHaveClass(/is-entering/);
  await expect(card.locator('.whats-new-list')).toBeVisible();
});
