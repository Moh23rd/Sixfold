const { test, expect } = require('@playwright/test');
const { LANGUAGE_NAMES } = require('./helpers');

const SENTENCE = 'The last 30 local days. Each date features one game; completed days are marked.';
const GRID_LABEL = 'Last 30 daily picks';

// The catalogue stores the sentence with ASCII digits and Arabic, Hindi and
// Kannada render them in their own shapes. The expected value is translated
// through the interface's own helper rather than restating those shapes here.
function normalized(value) {
  return String(value).replace(/\s+/g, ' ').trim();
}

// English is the source language, so it has nothing to fall back from.
const LOCALES = Object.keys(LANGUAGE_NAMES).filter((locale) => locale !== 'en');

for (const locale of LOCALES) {
  test(`the daily calendar copy is translated in ${LANGUAGE_NAMES[locale]} (${locale}), not left in English`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.addInitScript((locale) => localStorage.setItem('sixfold.locale.v1', locale), locale);
    await page.goto('/');
    await page.waitForFunction((locale) => document.documentElement.lang === locale && window.SixfoldI18n, locale);
    await expect(page.locator('#boot-splash')).toBeHidden();

    // The release note sits over the hub on a first visit, so close it the way a
    // reader does rather than pinning its release version in this spec.
    const releaseNote = page.locator('#whats-new-close');
    if (await releaseNote.isVisible()) await releaseNote.click();

    await page.locator('#daily-calendar-open').click();
    await expect(page.locator('#daily-calendar')).toBeVisible();

    const calendar = await page.evaluate(({ sentence, label }) => {
      // What the app renders for the keys this markup is written against, with
      // digit shapes applied the way the interface applies them.
      const localised = (key) => window.SixfoldI18n.number(window.SixfoldI18n.t(key));
      return {
        sentence: document.querySelector('#daily-calendar .sheet-sub').textContent,
        label: document.getElementById('daily-calendar-grid').getAttribute('aria-label'),
        expectedSentence: localised(sentence),
        expectedLabel: localised(label)
      };
    }, { sentence: SENTENCE, label: GRID_LABEL });

    // A catalogue missing either key translates to the English source, which is
    // what the comparison below would otherwise accept as agreement.
    expect(normalized(calendar.sentence), `${locale} calendar sentence`).not.toBe(SENTENCE);
    expect(normalized(calendar.label), `${locale} calendar grid label`).not.toBe(GRID_LABEL);
    expect(normalized(calendar.sentence), `${locale} calendar sentence`).toBe(normalized(calendar.expectedSentence));
    expect(normalized(calendar.label), `${locale} calendar grid label`).toBe(normalized(calendar.expectedLabel));
  });
}
