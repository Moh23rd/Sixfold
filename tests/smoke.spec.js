const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');
const { LOCALES, chooseLocale } = require('./helpers');
const pkg = require('../package.json');

const SW_SOURCE = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
const SHELL_MATCH = SW_SOURCE.match(/const SHELL = \[([\s\S]*?)\n\];/);
if (!SHELL_MATCH) throw new Error('sw.js no longer declares a SHELL list');
const SHELL_BLOCK = SHELL_MATCH[1];
const SHELL_ENTRIES = (SHELL_BLOCK.match(/^  ['"]/gm) || []).length;
const DYNAMIC_MATCH = SW_SOURCE.match(/const MAX_DYNAMIC_ENTRIES = (\d+);/);
if (!DYNAMIC_MATCH) throw new Error('sw.js no longer declares MAX_DYNAMIC_ENTRIES');
// The cache holds the shell, the budgeted runtime entries, and the marker that
// records the active locale. The floor proves the shell itself was cached
// rather than skipped; the ceiling keeps runtime growth tied to the worker.
const RUNTIME_CACHE_ALLOWANCE = Number(DYNAMIC_MATCH[1]) + 1;

test('all six hub cards open their game screen', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('.home-game[data-game="merge"]');
  const expected = {
    merge: 'Merge',
    sudoku: 'Sudoku',
    ttt: 'Tic Tac Toe',
    mines: 'Minesweeper',
    water: 'Water Sort',
    fruit: 'Fruit Merge'
  };
  for (const [game, title] of Object.entries(expected)) {
    await page.locator('.home-game[data-game="' + game + '"]').click();
    await expect(page.locator('body')).toHaveAttribute('data-screen', game);
    if (game === 'merge') {
      await expect(page.locator('main.app')).toBeVisible();
      await expect(page.locator('main.app h1')).toContainText(title);
      await page.locator('#back-to-games').click();
    } else {
      await expect(page.locator('#' + game)).toBeVisible();
      await expect(page.locator('#' + game + '-title')).toContainText(title);
      await page.locator('#' + game + ' [data-back]').first().click();
    }
    await expect(page.locator('#hub')).toBeVisible();
  }
});

test('the surprise die opens one game, not a card tapped mid-swing', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('.home-game[data-game="merge"]');
  await page.evaluate(() => {
    window.__screens = [];
    new MutationObserver(() => {
      window.__screens.push(document.body.dataset.screen);
    }).observe(document.body, { attributes: true, attributeFilter: ['data-screen'] });
  });

  // Tap the die, then a different card before the 430 ms swing lands. The tap
  // used to open its own game and be replaced by the pick a moment later.
  const picked = await page.evaluate(() => {
    document.getElementById('home-surprise').click();
    const lifted = document.querySelector('.home-game.is-picked');
    const other = document.querySelector('.home-game[data-game="' + (lifted.dataset.game === 'ttt' ? 'sudoku' : 'ttt') + '"]');
    other.click();
    return { game: lifted.dataset.game, other: other.dataset.game };
  });
  expect(picked.game).not.toBe(picked.other);

  await expect(page.locator('body')).toHaveAttribute('data-screen', picked.game);
  expect(await page.evaluate(() => window.__screens)).toEqual([picked.game]);
});

test('Daily Sixfold picks a date-seeded featured game', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#daily')).toBeVisible();
  await expect(page.locator('#daily-date')).not.toBeEmpty();
  await expect(page.locator('#daily-games')).toHaveCount(0);
  await expect(page.locator('.daily-feature')).toHaveCount(1);

  const info = await page.evaluate(() => {
    const picks = [];
    for (let day = 1; day <= 18; day += 1) {
      const date = new Date(2026, 0, day);
      const key = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
      picks.push(window.SixfoldDaily.featuredGame(key));
    }
    const current = window.SixfoldDaily.featuredGame(window.SixfoldDaily.todayKey());
    return {
      picks: picks,
      varied: new Set(picks).size,
      current: current,
      buttonGame: document.getElementById('daily-featured').dataset.game,
      buttonText: document.getElementById('daily-featured-label').textContent
    };
  });
  expect(info.varied, 'the seeded featured game should use the whole collection').toBe(6);
  for (let index = 1; index < info.picks.length; index += 1) {
    expect(info.picks[index], 'the same game must not run two days in a row').not.toBe(info.picks[index - 1]);
  }
  expect(info.buttonGame).toBe(info.current);
  expect(info.buttonText).not.toBe('Play daily Sudoku');

  await page.locator('#daily-featured').click();
  await expect(page.locator('body')).toHaveAttribute('data-screen', info.current);
});

test('daily calendar shows the selected day\'s game', async ({ page }) => {
  await page.goto('/');
  const expected = await page.evaluate(() => {
    const labels = {
      merge: ['Merge', 'Numbers'],
      sudoku: ['Sudoku', 'Numbers'],
      ttt: ['Tic Tac Toe', 'Classic'],
      mines: ['Minesweeper', 'Logic'],
      water: ['Water Sort', 'Sorting'],
      fruit: ['Fruit Merge', 'Merging']
    };
    let key = window.SixfoldDaily.todayKey();
    let game = 'sudoku';
    for (let i = 0; i < 30 && game === 'sudoku'; i += 1) {
      key = window.SixfoldDaily.shiftKey(key, -1);
      game = window.SixfoldDaily.featuredGame(key);
    }
    return { key: key, game: game, label: labels[game][0], kind: labels[game][1] };
  });

  await page.locator('#daily-calendar-open').click();
  await expect(page.locator('#daily-calendar')).toBeVisible();
  const day = page.locator('.daily-day[data-date="' + expected.key + '"]');
  await day.click();
  await expect(day).toHaveClass(/is-selected/);
  await expect(page.locator('#daily-day-title')).toContainText(expected.label);
  await expect(page.locator('#daily-day-copy')).toHaveText(expected.kind);
  expect(expected.game).not.toBe('sudoku');
  await expect(page.locator('#daily-day-play')).toBeVisible();
  await expect(page.locator('#daily-day-play')).toContainText('Replay');
});

test('daily milestone badge is earned from the best streak', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('sixfold.daily.v1', JSON.stringify({ days: {}, best: 7 }));
  });
  await page.reload();
  await expect(page.locator('#daily-badge')).toHaveClass(/is-earned/);
  await expect(page.locator('#daily-badge-value')).toHaveText('7');
  await expect(page.locator('#daily-badge-next')).toContainText('30');
});

test('earned badge progress never grows wider than the badge', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('sixfold.daily.v1', JSON.stringify({ days: {}, best: 7 }));
  });
  await page.reload();
  await expect(page.locator('#daily-badge-next')).toBeVisible();

  const measure = () => page.evaluate(() => {
    const badge = document.getElementById('daily-badge').getBoundingClientRect();
    const progress = document.getElementById('daily-badge-progress').getBoundingClientRect();
    return {
      badgeWidth: badge.width,
      badgeLeft: badge.left,
      badgeRight: badge.right,
      progressWidth: progress.width,
      progressLeft: progress.left,
      progressRight: progress.right
    };
  });

  const earned = await measure();
  expect(earned.progressWidth).toBeCloseTo(earned.badgeWidth, 1);
  expect(earned.progressLeft).toBeCloseTo(earned.badgeLeft, 1);
  expect(earned.progressRight).toBeCloseTo(earned.badgeRight, 1);

  // A longer next-badge line must widen the badge with the track, not leave
  // the track hanging past the badge edge.
  await page.evaluate(() => {
    const next = document.getElementById('daily-badge-next');
    next.hidden = false;
    next.textContent = '265 days to 365 · keep going';
  });
  const stretched = await measure();
  expect(stretched.progressWidth).toBeCloseTo(stretched.badgeWidth, 1);
  expect(stretched.progressLeft).toBeCloseTo(stretched.badgeLeft, 1);
  expect(stretched.progressRight).toBeCloseTo(stretched.badgeRight, 1);
});

test('daily section can be hidden and restored from Look & feel', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#daily')).toBeVisible();
  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();
  await page.locator('[data-setting="dailyPuzzle"]').click();
  await expect(page.locator('#daily')).toBeHidden();

  await page.reload();
  await expect(page.locator('#daily')).toBeHidden();
  await page.locator('#appearance').click();
  await expect(page.locator('[data-setting="dailyPuzzle"]')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('[data-setting="dailyPuzzle"]').click();
  await expect(page.locator('#daily')).toBeVisible();
});

 test('Sudoku settings live in the Sudoku screen', async ({ page }) => {
  await page.goto('/#sudoku');
  await page.waitForSelector('#sudoku-board .sudoku-cell');
  await expect(page.locator('#sheet [data-setting="largeDigits"]')).toHaveCount(0);

  await page.locator('#sudoku-settings-open').click();
  await expect(page.locator('#sudoku-settings')).toBeVisible();
  await page.locator('#sudoku-settings [data-setting="largeDigits"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-large-digits', 'on');
  await page.locator('#sudoku-settings .sheet-done').click();
  await expect(page.locator('#sudoku-settings')).toBeHidden();
});

test('Minesweeper and Water Sort settings live in their screens', async ({ page }) => {
  await page.goto('/#water');
  await page.waitForSelector('#water-tubes .water-tube');
  await page.locator('#water-settings-open').click();
  await expect(page.locator('#water-settings')).toBeVisible();
  await page.locator('#water-settings [data-setting="colorblind"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-colorblind', 'on');
  const symbol = await page.locator('#water-tubes .water-mark').first().evaluate((mark) => (
    window.getComputedStyle(mark, '::after').content
  ));
  expect(symbol).not.toBe('none');
  await page.locator('#water-settings .sheet-done').click();
  await expect(page.locator('#water-settings')).toBeHidden();

  await page.goto('/');
  await page.locator('.home-game[data-game="mines"]').click();
  await page.waitForSelector('#mines-board .mines-cell');
  await page.locator('#mines-settings-open').click();
  await expect(page.locator('#mines-settings')).toBeVisible();
  await page.locator('#mines-settings [data-setting="largeMines"]').click();
  await page.locator('#mines-settings [data-setting="hideTimer"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-large-mines', 'on');
  await expect(page.locator('#mines .play-stats .play-stat:last-child')).toBeHidden();
  const size = await page.locator('#mines-board .mines-cell').first().evaluate((cell) => parseFloat(
    window.getComputedStyle(cell).fontSize
  ));
  expect(size).toBeGreaterThanOrEqual(19);
});

test('Fruit Merge switches to numbered tiles and remembers the choice', async ({ page }) => {
  await page.goto('/#fruit');
  await page.waitForFunction(() => window.SixfoldSettings);
  await page.locator('#fruit-settings-open').click();
  await expect(page.locator('#fruit-settings')).toBeVisible();
  await page.locator('#fruit-settings [data-setting="fruitNumbers"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-fruit-numbers', 'on');
  await expect(page.locator('#fruit-title')).toContainText('Number Merge');
  await expect(page.locator('#fruit-next-name')).toHaveText(/^\d+$/);
  await page.locator('#fruit-settings .sheet-done').click();

  await page.goto('/');
  const card = page.locator('.home-game[data-game="fruit"]');
  await expect(card.locator('.home-game-title')).toContainText('Number Merge');
  await expect(card.locator('.mini-number-cluster')).toBeVisible();
  await expect(card.locator('.mini-fruit-cluster')).toBeHidden();

  await page.reload();
  await expect(page.locator('.home-game[data-game="fruit"] .home-game-title')).toContainText('Number Merge');
  await expect(page.locator('.home-game[data-game="fruit"] .mini-number-cluster')).toBeVisible();
});

test('Arabic, Hindi and Kannada interface numbers use native digits', async ({ page }) => {
  await page.goto('/');
  for (const [locale, zero, digitPattern] of [
    ['ar', '٠', /[٠-٩]/],
    ['hi', '०', /[०-९]/],
    ['kn', '೦', /[೦-೯]/]
  ]) {
    await page.evaluate((next) => localStorage.setItem('sixfold.locale.v1', next), locale);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('#daily-streak')).toHaveText(zero);
    const date = await page.locator('#daily-date').innerText();
    expect(date).toMatch(digitPattern);
    expect(date).not.toMatch(/[0-9]/);
  }
});

test('Sudoku hint opens the learning panel', async ({ page }) => {
  await page.goto('/#sudoku');
  await page.waitForSelector('#sudoku-board .sudoku-cell');
  await page.locator('#sudoku-hint').click();
  await expect(page.locator('#sudoku-hint-panel')).toBeVisible();
  await expect(page.locator('#sudoku-hint-title')).not.toBeEmpty();
  await expect(page.locator('#sudoku-hint-copy')).not.toBeEmpty();
});

test('appearance settings update the document and backup downloads', async ({ page }) => {
  await page.goto('/');
  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();
  await expect(page.locator('#accessibility-settings')).not.toHaveAttribute('open', '');
  await expect(page.locator('[data-setting="sound"]')).toHaveCount(0);
  await page.locator('#accessibility-settings summary').click();
  await expect(page.locator('#accessibility-settings')).toHaveAttribute('open', '');
  await page.locator('#sheet [data-setting="highContrast"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-contrast', 'high');
  await page.locator('#sheet [data-setting="highContrast"]').click();
  await expect(page.locator('html')).not.toHaveAttribute('data-contrast', 'high');

  const downloadPromise = page.waitForEvent('download');
  await page.locator('#backup-export').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^sixfold-backup-.*\.json$/);
});

test('language switch to Spanish survives a reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();
  await expect(page.locator('#language-picker')).not.toHaveAttribute('open', '');
  await expect(page.locator('#language-seg')).toBeHidden();

  const switched = page.waitForEvent('load');
  await chooseLocale(page, 'es');
  await switched;

  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.locator('#daily-today')).toHaveText('Hoy');
  expect(await page.evaluate(() => localStorage.getItem('sixfold.locale.v1'))).toBe('es');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.locator('#daily-today')).toHaveText('Hoy');

  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();
  await expect(page.locator('[data-locale="es"]')).toHaveAttribute('aria-pressed', 'true');
});

test('language switch back to English survives a reload', async ({ page }) => {
  // Seed Spanish once. addInitScript re-runs on every navigation and would
  // overwrite the English choice that this test is verifying.
  await page.goto('/');
  await page.evaluate(() => localStorage.setItem('sixfold.locale.v1', 'es'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();

  const switched = page.waitForEvent('load');
  await chooseLocale(page, 'en');
  await switched;

  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#daily-today')).toHaveText('Today');
  expect(await page.evaluate(() => localStorage.getItem('sixfold.locale.v1'))).toBe('en');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('#daily-today')).toHaveText('Today');

  await page.locator('#appearance').click();
  await expect(page.locator('#sheet')).toBeVisible();
  await expect(page.locator('[data-locale="en"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-locale="es"]')).toHaveAttribute('aria-pressed', 'false');
});

test('every added language switches from settings and persists', async ({ page }) => {
  // Every added locale, each with a full reload in and out of the picker.
  test.setTimeout(180000);
  await page.goto('/');
  for (const locale of LOCALES.filter((code) => code !== 'en')) {
    await expect(page.locator('#boot-splash')).toBeHidden();
    await page.locator('#appearance').click();
    await expect(page.locator('#sheet')).toBeVisible();
    const switched = page.waitForEvent('load');
    await chooseLocale(page, locale);
    await switched;
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const today = await page.evaluate(() => SixfoldI18n.t('Today'));
    await expect(page.locator('#daily-today')).toHaveText(today);
    expect(await page.evaluate(() => localStorage.getItem('sixfold.locale.v1'))).toBe(locale);

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('#daily-today')).toHaveText(today);
    await expect(page.locator('#boot-splash')).toBeHidden();
    await page.locator('#appearance').click();
    await expect(page.locator('[data-locale="' + locale + '"]')).toHaveAttribute('aria-pressed', 'true');

    const reset = page.waitForEvent('load');
    await chooseLocale(page, 'en');
    await reset;
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    expect(await page.evaluate(() => localStorage.getItem('sixfold.locale.v1'))).toBe('en');
  }
});

test('first visit loads only the active language catalog', async ({ page }) => {
  const catalogs = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/\/i18n-(fr|de|zh-hans|zh-hant|ja|ko|pt-br|hi|kn|ar)\.js$/.test(url.pathname)) catalogs.push(url.pathname);
  });
  await page.addInitScript(() => localStorage.setItem('sixfold.locale.v1', 'fr'));
  await page.goto('/');
  await page.waitForFunction(() => window.SixfoldI18n && document.documentElement.lang === 'fr');
  await expect.poll(() => catalogs.slice()).toEqual(['/i18n/i18n-fr.js']);
});

test.describe('service worker locale cache', () => {
  test.use({ serviceWorkers: 'allow' });

  test('installs without unused catalogs and warms only the active pack', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('sixfold.locale.v1', 'fr'));
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);

    const cachedLocaleFiles = () => page.evaluate(async () => {
      const files = [];
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const path = new URL(request.url).pathname;
          if (/^\/i18n\/i18n-(?!locale\.js$|js$)/.test(path)) files.push(path);
        }
      }
      return [...new Set(files)].sort();
    });

    await expect.poll(cachedLocaleFiles).toEqual(['/i18n/i18n-fr.js', '/i18n/i18n-patterns.js']);
  });

  test('a new worker prunes stale versioned assets', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('sixfold.locale.v1', 'fr'));
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);
    const currentLocaleVersion = await page.evaluate(() => window.SixfoldLocale.VERSION);

    await page.evaluate(async (version) => {
      const name = (await caches.keys()).find((value) => value.startsWith('sixfold-'));
      if (!name) throw new Error('No Sixfold cache');
      const cache = await caches.open(name);
      await cache.put(new Request('/css/home.css?v=4.0.0-w10'), new Response('stale css'));
      await cache.put(new Request('/i18n/i18n-fr.js?v=4.0.0'), new Response('stale catalog'));
      await cache.put(new Request('/wordle-locales/fr.js?v=4.0.0'), new Response('stale wordle pack'));
      await cache.put(new Request('/i18n/i18n-fr.js?v=' + version), new Response('current catalog'));
    }, currentLocaleVersion);

    await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    });
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);

    const cachedPaths = () => page.evaluate(async () => {
      const paths = [];
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const url = new URL(request.url);
          paths.push(url.pathname + url.search);
        }
      }
      return paths;
    });

    await expect.poll(async () => {
      const paths = await cachedPaths();
      return paths.includes('/css/home.css?v=4.0.0-w10') ||
        paths.includes('/i18n/i18n-fr.js?v=4.0.0') ||
        paths.includes('/wordle-locales/fr.js?v=4.0.0');
    }).toBe(false);

    const paths = await cachedPaths();
    expect(paths).toContain('/index.html');
    expect(paths).toContain('/i18n/i18n-fr.js?v=' + currentLocaleVersion);
  });

  test('runtime caching stays an allowlist and within its entry budget', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);

    const probe = '/splash/ios-640x1136-light.png?probe=' + Date.now();
    await page.evaluate(async (url) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error('Probe asset is missing');
      await response.blob();
    }, probe);
    await page.waitForTimeout(400);

    const paths = await page.evaluate(async () => {
      const paths = [];
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const url = new URL(request.url);
          paths.push(url.pathname + url.search);
        }
      }
      return paths;
    });

    expect(paths.some((entry) => entry.indexOf('?probe=') !== -1)).toBe(false);
    expect(paths.length).toBeGreaterThanOrEqual(SHELL_ENTRIES);
    expect(paths.length).toBeLessThanOrEqual(SHELL_ENTRIES + RUNTIME_CACHE_ALLOWANCE);
  });

  test('keeps only the selected script face', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('sixfold.locale.v1', 'ja'));
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);

    const scriptFonts = () => page.evaluate(async () => {
      const fonts = [];
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const pathname = new URL(request.url).pathname;
          if (pathname.indexOf('/fonts/sixfold-') === 0) fonts.push(pathname);
        }
      }
      return [...new Set(fonts)].sort();
    });

    await expect.poll(scriptFonts).toEqual(['/fonts/sixfold-jp.woff2']);

    // The picker renders every language name; those font downloads must not
    // turn into offline cache entries for a Japanese reader.
    await page.locator('#appearance').click();
    await page.locator('#language-picker summary').click();
    await page.waitForTimeout(500);
    await expect.poll(scriptFonts).toEqual(['/fonts/sixfold-jp.woff2']);

    await page.evaluate(() => localStorage.setItem('sixfold.locale.v1', 'en'));
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);
    await expect.poll(scriptFonts).toEqual([]);
  });

  test('caches the selected script face on a first visit', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('sixfold.locale.v1', 'ja'));
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);

    const scriptFonts = () => page.evaluate(async () => {
      const fonts = [];
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const pathname = new URL(request.url).pathname;
          if (pathname.indexOf('/fonts/sixfold-') === 0) fonts.push(pathname);
        }
      }
      return [...new Set(fonts)].sort();
    });

    await expect.poll(scriptFonts).toEqual(['/fonts/sixfold-jp.woff2']);
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
    await expect.poll(scriptFonts).toEqual(['/fonts/sixfold-jp.woff2']);
  });

  test('a failed shell install leaves the live cache unchanged', async ({ page, context }) => {
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);
    const cachedPaths = () => page.evaluate(async () => {
      const paths = [];
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          const url = new URL(request.url);
          paths.push(url.pathname + url.search);
        }
      }
      return paths.sort();
    });
    const before = await cachedPaths();

    await context.route('**/css/home.css*', (route) => route.abort());
    await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    });
    await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});

    await expect.poll(() => page.evaluate(async () => {
      return Boolean(await navigator.serviceWorker.getRegistration());
    })).toBe(false);
    const after = await cachedPaths();
    const cacheNames = await page.evaluate(async () => {
      return (await caches.keys()).filter((value) => value.startsWith('sixfold-'));
    });
    expect(after).toEqual(before);
    expect(cacheNames.some((name) => name.endsWith('-install'))).toBe(false);
  });

  test('trims an oversized runtime entry', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);

    const manifest = '/manifest.webmanifest?v=' + pkg.version;
    const cached = (url) => page.evaluate(async (target) => {
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        if (await cache.match(target)) return true;
      }
      return false;
    }, url);

    await page.evaluate(async (url) => {
      const name = (await caches.keys()).find((value) => value.startsWith('sixfold-'));
      if (!name) throw new Error('No Sixfold cache');
      const cache = await caches.open(name);
      await cache.put(new Request(url), new Response('x'.repeat(2.5 * 1024 * 1024)));
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration || !registration.active) throw new Error('No active worker');
      registration.active.postMessage({ type: 'sixfold-active-locale', locale: 'en' });
    }, manifest);

    await expect.poll(() => cached(manifest)).toBe(false);
  });

  test('an install leaves no staging cache behind', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);
    const stagingName = await page.evaluate(async () => {
      const name = (await caches.keys()).find((value) => value.startsWith('sixfold-'));
      if (!name) throw new Error('No Sixfold cache');
      const staging = name + '-install';
      const cache = await caches.open(staging);
      await cache.put('/staging-probe.js', new Response('probe'));
      return staging;
    });

    await page.evaluate(async () => {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    });
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);

    await expect.poll(() => page.evaluate(async (name) => (await caches.keys()).includes(name), stagingName)).toBe(false);
  });
});

test('Water Sort paints a poured colour into the destination glass', async ({ page }) => {
  await page.goto('/#water');
  await page.waitForSelector('#water-tubes .water-tube');

  const target = page.locator('#water-tubes .water-tube').nth(3);
  await page.locator('#water-tubes .water-tube').first().click();
  await target.click();
  // The pour owns the board until the glass has tipped back into its rack.
  await expect(page.locator('#water')).toHaveClass(/is-pouring/);
  await expect(page.locator('#water-status')).toHaveText(/Poured/);
  await expect(page.locator('#water')).not.toHaveClass(/is-pouring/);
  await expect(target).toHaveAttribute('aria-label', /coral(, coral)?, 2 of 4 full/);
  await expect(page.locator('#water-tubes .water-tube').first())
    .toHaveAttribute('aria-label', /amber, lime, 2 of 4 full/);

  // The glass and its liquid are canvas, not DOM, so read the painted pixel
  // where one quarter of a glass of coral now sits.
  const painted = await page.evaluate(() => {
    const canvas = document.querySelector('#water-canvas');
    const rect = canvas.getBoundingClientRect();
    const glass = document.querySelectorAll('#water-tubes .water-glass')[3].getBoundingClientRect();
    const ctx = canvas.getContext('2d');
    const dpr = canvas.width / rect.width;
    const data = ctx.getImageData(
      Math.round((glass.left + glass.width / 2 - rect.left) * dpr),
      Math.round((glass.bottom - 8 - rect.top) * dpr), 1, 1).data;
    return { alpha: data[3], red: data[0], blue: data[2] };
  });
  expect(painted.alpha, 'the board canvas should paint the destination glass').toBeGreaterThan(200);
  expect(painted.red, 'coral should stay warm through the glass shading').toBeGreaterThan(painted.blue);
});

test('Water Sort repaints its glass when high contrast turns on', async ({ page }) => {
  await page.goto('/#water');
  await page.waitForSelector('#water-canvas');
  await page.waitForFunction(() => document.body.dataset.screen === 'water');
  const canvas = page.locator('#water-canvas');
  const before = await canvas.evaluate((el) => el.toDataURL());
  await page.evaluate(() => window.SixfoldSettings.set('highContrast', true));
  await expect.poll(() => canvas.evaluate((el) => el.toDataURL())).not.toBe(before);
});

test('an in-progress daily Sudoku resumes after a reload', async ({ page }) => {
  await page.goto('/#sudoku');
  await page.waitForSelector('#sudoku-board .sudoku-cell');
  await page.waitForFunction(() => window.SixfoldSudoku);
  await page.evaluate(() => window.SixfoldSudoku.startDaily('2026-11-21'));
  await page.waitForFunction(() => {
    const cells = Array.from(document.querySelectorAll('#sudoku-board .sudoku-cell'));
    return window.SixfoldSudoku.currentDaily() === '2026-11-21' &&
      cells.length === 81 && cells.some((cell) => cell.textContent.trim());
  });

  await page.reload();
  await page.waitForSelector('#sudoku-board .sudoku-cell');
  await expect.poll(() => page.evaluate(() => window.SixfoldSudoku.currentDaily())).toBe('2026-11-21');
});

test('finishing the sixth game of a week announces Perfect six', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const start = window.SixfoldDaily.weekStartKey(window.SixfoldDaily.todayKey());
    const days = {};
    days[start] = { games: { merge: true, sudoku: true, ttt: true, mines: true, water: true } };
    localStorage.setItem('sixfold.daily.v1', JSON.stringify({ days, best: 0 }));
  });
  await page.reload();
  await page.waitForFunction(() => window.SixfoldDaily);

  const result = await page.evaluate(() => {
    const ok = window.SixfoldDaily.complete('fruit', null, window.SixfoldDaily.todayKey());
    return {
      ok: ok,
      weekly: window.SixfoldDaily.weeklyBadge(),
      pulse: document.getElementById('daily-badge').classList.contains('is-new')
    };
  });

  expect(result.ok).toBe(true);
  expect(result.weekly).toBe(true);
  // The completion itself used to be counted before the "previous" week was
  // read, which made this branch unreachable on the sixth game.
  expect(result.pulse, 'the weekly badge is celebrated').toBe(true);
});

test('Sudoku hint places the digit it announces after a wrong entry', async ({ page }) => {
  const solution = '534678912672195348198342567859761423426853791713924856961537284287419635345286179'.split('').map(Number);
  const puzzle = '530070000600195000098000060800060003400803001700020006060000280000419005000080079'.split('').map(Number);
  const grid = puzzle.slice();
  // Cell 3 needs 6 and has candidates {2,6}. Put 6 in empty cell 2 on the same
  // row: a hint built from the current grid sees cell 3 as a naked 2, while
  // applying it writes the solution 6. That mismatch is the regression.
  grid[2] = 6;
  await page.addInitScript((state) => {
    localStorage.setItem('sixfold.sudoku.state.v1', JSON.stringify(state));
  }, {
    puzzle: puzzle,
    solution: solution,
    grid: grid,
    notes: new Array(81).fill(0),
    difficulty: 'easy',
    elapsed: 0,
    hints: 0,
    mistakes: 0,
    solved: false
  });

  await page.goto('/#sudoku');
  await page.waitForSelector('#sudoku-board .sudoku-cell');
  // The first-visit coach sits in the same feedback slot as the hint panel.
  const skipCoach = page.locator('#sudoku .coach-skip');
  if (await skipCoach.isVisible()) await skipCoach.click();
  await expect(page.locator('.sudoku-cell[data-index="2"]')).toHaveText('6');
  await expect(page.locator('.sudoku-cell[data-index="3"]')).toHaveText('');

  await page.locator('.sudoku-cell[data-index="3"]').click();
  await page.locator('#sudoku-hint').click();
  await expect(page.locator('#sudoku-hint-panel')).toBeVisible();

  const targetIndex = await page.evaluate(() =>
    Number(document.querySelector('#sudoku-board .sudoku-cell.is-selected').dataset.index));
  const announced = Number((await page.locator('#sudoku-hint-place').innerText()).match(/\d+/)[0]);
  await page.locator('#sudoku-hint-place').click();
  const placed = Number((await page.locator('.sudoku-cell[data-index="' + targetIndex + '"]').innerText()).trim());

  expect(placed, 'the hint must place the digit it just announced').toBe(announced);
});

test('Fruit Merge stops its frame loop after a moving game over', async ({ page }) => {
  await page.goto('/?fruit-loop-test=1#fruit');
  await page.waitForSelector('body[data-screen="fruit"]');
  await page.waitForFunction(() => window.__sixfoldFruitTest);

  const started = await page.evaluate(() => window.__sixfoldFruitTest.finishWithMovingFruit());
  expect(started.over).toBe(true);
  expect(started.running, 'the frame loop is running before it is expected to stop').toBe(true);
  expect(started.maxSpeed, 'the frozen fruit is still above the rest threshold').toBeGreaterThan(4);

  await expect.poll(() => page.evaluate(() => window.__sixfoldFruitTest.state().running)).toBe(false);
});

// A throwaway copy of the shell under the served, gitignored test-results/
// gives an update test its own scope, so sw.js can be replaced at the same
// script URL without touching the checkout or starting a second server.
const SHELL_COPY = ['index.html', 'licenses.html', 'LICENSE', 'css', 'js', 'i18n', 'icons', 'fonts'];

function copyShell(directory) {
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true });
  for (const entry of SHELL_COPY) {
    const source = path.join(__dirname, '..', entry);
    const target = path.join(directory, entry);
    if (fs.statSync(source).isDirectory()) fs.cpSync(source, target, { recursive: true });
    else fs.copyFileSync(source, target);
  }
}

test.describe('service worker shell update', () => {
  test.use({ serviceWorkers: 'allow' });

  test('a page controlled by an older shell reloads onto the new worker', async ({ page }) => {
    const root = path.join(__dirname, '..');
    const dir = path.join(root, 'test-results', 'sw-update-shell');
    const worker = path.join(dir, 'sw.js');

    copyShell(dir);
    fs.writeFileSync(worker, [
      "const VERSION = 'sixfold-7.0.0';",
      "self.addEventListener('install', (event) => {",
      '  event.waitUntil(caches.open(VERSION)',
      "    .then((cache) => cache.put('./old-shell.txt', new Response('old shell')))",
      '    .then(() => self.skipWaiting()));',
      '});',
      "self.addEventListener('activate', (event) => {",
      '  event.waitUntil(self.clients.claim());',
      '});'
    ].join('\n'));

    try {
      await page.goto('/test-results/sw-update-shell/');
      await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);
      expect(await page.evaluate(() => caches.keys())).toContain('sixfold-7.0.0');

      // Same script URL, new bytes: the update every installed app takes.
      fs.copyFileSync(path.join(root, 'sw.js'), worker);
      // The overwrite can land inside the same Last-Modified second; move the
      // mtime forward so the update fetch cannot be answered with a 304.
      const later = new Date(Date.now() + 2000);
      fs.utimesSync(worker, later, later);

      await page.evaluate(() => {
        window.__oldShellOnScreen = true;
        navigator.serviceWorker.getRegistration().then((registration) => registration.update());
      });

      // The replacement worker navigates the controlled page, so the marker
      // from the old document is gone only if the shell actually reloaded.
      await page.waitForFunction(() => !window.__oldShellOnScreen, null, { timeout: 20000 });
      await expect.poll(() => page.evaluate(() =>
        caches.keys().then((keys) => keys.filter((key) => key.startsWith('sixfold-')))
      )).toEqual(['sixfold-7.0.7']);
      expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
      await expect(page.locator('#hub')).toBeVisible();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // A release can move a shell pin without moving VERSION: an icon or a single
  // script changes, the worker installs into the same cache name, and the page
  // still has to move onto the new file. This is the path a pin-only release
  // takes, and it is the one the VERSION-change test above does not cover.
  test('a pin-only release swaps the shell under the same cache version', async ({ page }) => {
    const root = path.join(__dirname, '..');
    const dir = path.join(root, 'test-results', 'sw-pin-shell');
    const worker = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    const version = worker.match(/const VERSION = '([^']+)'/)[1];

    // Both halves of a release move together: the worker's pin and the page's
    // script URL. The appended marker is the bytes the new pin must deliver.
    // Each release moves the mtime further into the future: two writes inside
    // the same second would otherwise let If-Modified-Since answer 304 and the
    // worker would never see the new pin.
    let release = 0;
    const pinShell = (pin, marker) => {
      fs.writeFileSync(
        path.join(dir, 'sw.js'),
        worker.replace(/const GAMES_JS = '[^']+'/, "const GAMES_JS = '" + pin + "'")
      );
      fs.writeFileSync(
        path.join(dir, 'index.html'),
        fs.readFileSync(path.join(root, 'index.html'), 'utf8')
          .replace(/js\/games\.js\?v=[^"]+/, 'js/games.js?v=' + pin)
      );
      fs.appendFileSync(path.join(dir, 'js', 'games.js'), "\nwindow.__pinProbe = '" + marker + "';\n");
      release += 1;
      const later = new Date(Date.now() + release * 60000);
      for (const file of ['sw.js', 'index.html', 'js/games.js']) {
        fs.utimesSync(path.join(dir, file), later, later);
      }
    };

    // The copy lives under test-results/, so a shell entry resolves against
    // the page's own directory, not the origin root.
    const cached = (relative) => page.evaluate(async (path) => {
      const target = new URL(path, location.href).href;
      for (const name of (await caches.keys()).filter((value) => value.startsWith('sixfold-'))) {
        const cache = await caches.open(name);
        if (await cache.match(target)) return true;
      }
      return false;
    }, relative);

    copyShell(dir);

    try {
      pinShell('0.0.1', 'first release');
      await page.goto('/test-results/sw-pin-shell/');
      await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller);
      expect(await page.evaluate(() => window.__pinProbe)).toBe('first release');
      await expect.poll(() => cached('js/games.js?v=0.0.1')).toBe(true);

      pinShell('0.0.2', 'second release');
      await page.evaluate(() => {
        window.__oldPinOnScreen = true;
        navigator.serviceWorker.getRegistration().then((registration) => registration.update());
      });

      // The new worker navigates the controlled page, so the marker from the
      // old document is gone only if the same-VERSION update actually ran. The
      // probe is read in the same condition so it cannot land before games.js
      // has executed in the new document.
      await page.waitForFunction(
        () => !window.__oldPinOnScreen && window.__pinProbe === 'second release',
        null,
        { timeout: 20000 }
      );
      await expect.poll(() => cached('js/games.js?v=0.0.2')).toBe(true);
      await expect.poll(() => cached('js/games.js?v=0.0.1')).toBe(false);
      expect(await page.evaluate(() =>
        caches.keys().then((keys) => keys.filter((key) => key.startsWith('sixfold-')))
      )).toEqual([version]);
      await expect(page.locator('#hub')).toBeVisible();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
