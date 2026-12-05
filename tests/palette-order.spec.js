const { test, expect } = require('@playwright/test');

const GAMES = ['merge', 'sudoku', 'ttt', 'mines', 'water', 'fruit'];
const COVER = ['#e85f3b', '#efb07a', '#e3b94a', '#8bbd54', '#39a9a1', '#5b8fd5'];

test('six game colours stay in cover order on every shared surface', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.MergeShareCard && window.MergeTheme);

  for (const palette of ['warm', 'ocean', 'dusk']) {
    await page.evaluate((id) => {
      document.querySelector('[data-palette-opt="' + id + '"]').click();
    }, palette);

    const surfaces = await page.evaluate(({ games, cover }) => {
      const expected = cover.map((hex) => window.MergeTheme.colour(hex));
      const hub = games.map((game) => {
        const card = document.querySelector('.home-game[data-game="' + game + '"]');
        return getComputedStyle(card).getPropertyValue('--game-accent').trim();
      });
      const cartridges = games.map((game) => {
        const screen = document.querySelector(game === 'merge' ? '.app' : '#' + game);
        return getComputedStyle(screen).getPropertyValue('--cart').trim();
      });
      const dots = games.map((game) => {
        const dot = document.querySelector('.daily-week-dot[data-game="' + game + '"]');
        return getComputedStyle(dot).getPropertyValue('--dot-color').trim();
      });

      const pixel = (canvas, x, y) => {
        const data = canvas.getContext('2d').getImageData(x, y, 1, 1).data;
        return '#' + [data[0], data[1], data[2]].map((value) => value.toString(16).padStart(2, '0')).join('');
      };
      const daily = window.MergeShareCard.draw({
        daily: true, game: 'Merge', kind: 'Numbers', goal: 'Test goal',
        date: '2026-01-01', label: 'Thursday, January 1', color: expected[0], index: 0
      });
      const result = window.MergeShareCard.draw({
        game: 'Merge', number: '01', kind: 'NUMBERS', title: 'Test',
        score: 2048, label: 'POINTS', meta: [], accent: expected[0]
      });

      return {
        expected,
        hub,
        cartridges,
        dots,
        dailyStrip: [0, 1, 2, 3, 4, 5].map((i) => pixel(daily, 118 + i * 86, 670)),
        resultStrip: [0, 1, 2, 3, 4, 5].map((i) => pixel(result, 112 + i * 74, 748)),
        resultAccent: pixel(result, 90, 538)
      };
    }, { games: GAMES, cover: COVER });

    if (palette === 'warm') expect(surfaces.expected, 'Warm should be the hand-tuned cover colours').toEqual(COVER);
    for (const surface of ['hub', 'cartridges', 'dots', 'dailyStrip', 'resultStrip']) {
      expect(surfaces[surface], palette + ' ' + surface).toEqual(surfaces.expected);
    }
    expect(surfaces.resultAccent, palette + ' share-card accent').toBe(surfaces.expected[2]);
  }
});

// The card used to be a fixed cream sheet: a reader on Ocean, or one whose
// phone was in dark mode, shared a picture of an app they were not looking at.
// Paper, ink and the rule now come from the page, and the paper is cached — so
// this checks the colours and that a switch repaints the cache instead of
// handing the first card back.
test('a share card wears the page colours, and a switch repaints it', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.MergeShareCard && window.MergeTheme);

  const read = () => page.evaluate(() => {
    const html = getComputedStyle(document.documentElement);
    const pixel = (canvas, x, y) => {
      const data = canvas.getContext('2d').getImageData(x, y, 1, 1).data;
      return '#' + [data[0], data[1], data[2]].map((value) => value.toString(16).padStart(2, '0')).join('');
    };
    const result = window.MergeShareCard.draw({
      game: 'Merge', number: '01', kind: 'NUMBERS', title: 'Test',
      score: 2048, label: 'POINTS', meta: []
    });
    const daily = window.MergeShareCard.draw({
      daily: true, game: 'Merge', kind: 'Numbers', goal: 'Test goal',
      date: '2026-01-01', label: 'Thursday, January 1', index: 0
    });
    return {
      theme: document.documentElement.dataset.theme,
      page: html.getPropertyValue('--page').trim(),
      ink: html.getPropertyValue('--ink').trim(),
      // A quiet corner of the paper, and the ink band along the bottom edge.
      paper: pixel(result, 10, 180),
      dailyPaper: pixel(daily, 10, 180),
      footer: pixel(result, 10, 940)
    };
  });

  const light = await read();
  expect(light.paper, 'the result card is drawn on the page').toBe(light.page);
  expect(light.dailyPaper, 'the daily card is drawn on the page').toBe(light.page);
  expect(light.footer, 'the ink band is the page ink').toBe(light.ink);

  await page.evaluate(() => document.querySelector('[data-theme-opt="dark"]').click());
  const dark = await read();
  expect(dark.theme).toBe('dark');
  expect(dark.paper, 'the card follows the dark page').toBe(dark.page);
  expect(dark.footer, 'the ink band follows the dark ink').toBe(dark.ink);
  expect(dark.paper, 'the paper cache was repainted for the new theme').not.toBe(light.paper);
  expect(dark.footer, 'the footer was repainted for the new theme').not.toBe(light.footer);

  await page.evaluate(() => document.querySelector('[data-theme-opt="light"]').click());
  await page.evaluate(() => document.querySelector('[data-palette-opt="ocean"]').click());
  const ocean = await read();
  expect(ocean.page, 'the palette tints the page').not.toBe(light.page);
  expect(ocean.paper, 'a palette switch repaints the card').toBe(ocean.page);
});
