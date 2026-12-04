const { test, expect } = require('@playwright/test');

const SENTENCE = 'The last 30 local days. Each date features one game; completed days are marked.';
const GRID_LABEL = 'Last 30 daily picks';

// The Arabic interface writes numbers in Arabic-Indic digits, so the rendered
// copy cannot be compared to the catalogue value character for character.
function normalized(value) {
  return String(value)
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, ' ')
    .trim();
}

test('the daily calendar copy is translated in Arabic, not left in English', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => localStorage.setItem('sixfold.locale.v1', 'ar'));
  await page.goto('/');
  await page.waitForFunction(() => document.documentElement.lang === 'ar' && window.SixfoldI18n);
  await expect(page.locator('#boot-splash')).toBeHidden();

  // The release note sits over the hub on a first visit, so close it the way a
  // reader does rather than pinning its release version in this spec.
  const releaseNote = page.locator('#whats-new-close');
  if (await releaseNote.isVisible()) await releaseNote.click();

  await page.locator('#daily-calendar-open').click();
  await expect(page.locator('#daily-calendar')).toBeVisible();

  const calendar = await page.evaluate(({ sentence, label }) => ({
    sentence: document.querySelector('#daily-calendar .sheet-sub').textContent,
    label: document.getElementById('daily-calendar-grid').getAttribute('aria-label'),
    // What the catalogue holds for the keys this markup is written against.
    expectedSentence: window.SixfoldI18n.t(sentence),
    expectedLabel: window.SixfoldI18n.t(label)
  }), { sentence: SENTENCE, label: GRID_LABEL });

  expect(normalized(calendar.sentence), 'calendar sentence').not.toBe(SENTENCE);
  expect(normalized(calendar.label), 'calendar grid label').not.toBe(GRID_LABEL);
  expect(normalized(calendar.sentence)).toBe(normalized(calendar.expectedSentence));
  expect(normalized(calendar.label)).toBe(normalized(calendar.expectedLabel));
});
