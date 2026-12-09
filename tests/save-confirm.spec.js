const { test, expect } = require('@playwright/test');

// The 6.1 build answered a save on the button itself: a pressed shape while
// the card is drawn, then a ring for 1.6 s. 7.0 lost that state in the Merge
// result card, so this proves the confirmation returns and clears.
test('Merge result save confirms on the button and clears', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('merge2048.save', JSON.stringify({
      size: 4,
      score: 128,
      moves: 24,
      won: false,
      cells: [
        [2, 0, 0], [4, 0, 1], [2, 0, 2], [4, 0, 3],
        [4, 1, 0], [2, 1, 1], [4, 1, 2], [2, 1, 3],
        [2, 2, 0], [4, 2, 1], [2, 2, 2], [4, 2, 3],
        [4, 3, 0], [2, 3, 1], [4, 3, 2], [2, 3, 3]
      ]
    }));
  });

  await page.goto('/');
  await page.locator('.home-game[data-game="merge"]').click();
  await expect(page.locator('#overlay')).toBeVisible();

  const button = page.locator('#overlay-save');

  // Prove the ring itself first, without racing the 1.6 s confirmation.
  await page.evaluate(() => {
    document.getElementById('overlay-save').dataset.save = 'done';
  });
  await expect.poll(
    () => button.evaluate((el) => Number(getComputedStyle(el, '::after').opacity)),
    { timeout: 2000 }
  ).toBeGreaterThan(0.9);
  await page.evaluate(() => {
    delete document.getElementById('overlay-save').dataset.save;
  });

  // Record every state the button passes through. The save promise resolves
  // at once, so busy and done can land in the same observer callback.
  await page.evaluate(() => {
    window.__saveStates = [];
    const el = document.getElementById('overlay-save');
    new MutationObserver(() => {
      window.__saveStates.push(el.dataset.save || '');
    }).observe(el, { attributes: true, attributeFilter: ['data-save'] });
    window.MergeShareCard.save = () => Promise.resolve(true);
  });

  await button.click();
  await expect.poll(
    () => page.evaluate(() => window.__saveStates.indexOf('done')),
    { timeout: 3000 }
  ).toBeGreaterThan(-1);
  await expect(button).toHaveText('Saved');

  // The confirmation is short; the label and the ring both come back to rest.
  await expect(button).not.toHaveAttribute('data-save', 'done', { timeout: 3000 });
  await expect(button).toHaveText('Save image');
  await expect(button).toBeEnabled();
});
