const { test, expect } = require('@playwright/test');
const { LANGUAGE_NAMES } = require('./helpers');

const SENTENCE = 'The last 30 local days. Each date features one game; completed days are marked.';
const GRID_LABEL = 'Last 30 daily picks';

// The Arabic, Hindi and Kannada interfaces write numbers in their own digits
// while the catalogue holds the sentence with ASCII ones, so a rendered string
// cannot be compared to the catalogue value character for character.
const DIGIT_RUNS = [
  [/[\u0660-\u0669]/g, 0x0660], // Arabic-Indic
  [/[\u0966-\u096f]/g, 0x0966], // Devanagari
  [/[\u0ce6-\u0cef]/g, 0x0ce6]  // Kannada
];

function normalized(value) {
  let text = String(value);
  for (const [pattern, base] of DIGIT_RUNS) {
    text = text.replace(pattern, (digit) => String(digit.charCodeAt(0) - base));
  }
  return text.replace(/\s+/g, ' ').trim();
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

    const calendar = await page.evaluate(({ sentence, label }) => ({
      sentence: document.querySelector('#daily-calendar .sheet-sub').textContent,
      label: document.getElementById('daily-calendar-grid').getAttribute('aria-label'),
      // What the catalogue holds for the keys this markup is written against.
      expectedSentence: window.SixfoldI18n.t(sentence),
      expectedLabel: window.SixfoldI18n.t(label)
    }), { sentence: SENTENCE, label: GRID_LABEL });

    // A catalogue missing either key translates to the English source, which is
    // what the comparison below would otherwise accept as agreement.
    expect(normalized(calendar.sentence), `${locale} calendar sentence`).not.toBe(SENTENCE);
    expect(normalized(calendar.label), `${locale} calendar grid label`).not.toBe(GRID_LABEL);
    expect(normalized(calendar.sentence), `${locale} calendar sentence`).toBe(normalized(calendar.expectedSentence));
    expect(normalized(calendar.label), `${locale} calendar grid label`).toBe(normalized(calendar.expectedLabel));
  });
}
