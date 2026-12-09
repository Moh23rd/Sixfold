const { test, expect } = require('@playwright/test');
const { LANGUAGE_NAMES, LOCALES, setPreferences } = require('./helpers');

// The shipped hub line for Tic Tac Toe, written out per locale on purpose: a
// test that read these back from the catalogs would pass after an edit dropped
// the line from the page and the catalogs together. Arabic, Hindi and Kannada
// paint their own digits, so their expected lines use those numerals.
const CARD_LINE = {
  en: '3 levels · Infinite · 2 players',
  es: '3 niveles · Infinito · 2 jugadores',
  fr: '3 niveaux · Infini · 2 joueurs',
  de: '3 Stufen · Unendlich · 2 Spieler',
  'pt-BR': '3 níveis · Infinito · 2 jogadores',
  'zh-Hans': '3 级 · 无限 · 2 人',
  'zh-Hant': '3 個難度 · 無限 · 2 人對戰',
  ja: '3レベル · 無限 · 2人プレイ',
  ko: '3단계 · 무한 · 2인 플레이',
  hi: '३ स्तर · अनंत · २ खिलाड़ी',
  kn: '೩ ಹಂತಗಳು · ಅನಂತ · ೨ ಆಟಗಾರರು',
  ar: '٣ مستويات · لانهائي · لاعبان'
};

test('every supported locale has an expected Tic Tac Toe card line', () => {
  expect(Object.keys(CARD_LINE).sort()).toEqual([...LOCALES].sort());
});

for (const locale of LOCALES) {
  test(LANGUAGE_NAMES[locale] + ' Tic Tac Toe card keeps the Infinite line', async ({ page }) => {
    await setPreferences(page, 'light', locale);
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('.home-game[data-game="ttt"] .home-game-meta > span:first-child'))
      .toHaveText(CARD_LINE[locale]);
  });
}
