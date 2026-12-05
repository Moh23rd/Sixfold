const { test, expect } = require('@playwright/test');
const fs = require('fs');

const WATER_SORT = {
  title: 'Water Sort',
  text: 'I sorted Water Sort in 4 moves. Can you?',
  fileName: 'sixfold-water-sort.png',
  data: {
    game: 'Water Sort', number: '05', kind: 'SORTING', title: 'Water Sort',
    score: 4, label: 'MOVES', meta: ['Level 1 of 8', 'Every colour sorted'], accent: '#39a9a1'
  }
};

const NON_MERGE_CARDS = [
  WATER_SORT,
  {
    title: 'Sudoku',
    text: 'I solved a Medium Sudoku in 4:12 with no hints. Can you?',
    fileName: 'sixfold-sudoku.png',
    data: {
      game: 'Sudoku', number: '02', kind: 'LOGIC', title: 'Sudoku',
      score: '4:12', label: 'TIME', meta: ['Medium', 'no hints'], accent: '#39a9a1'
    }
  },
  {
    title: 'Tic Tac Toe',
    text: 'I beat the Medium computer at Tic Tac Toe.',
    fileName: 'sixfold-tic-tac-toe.png',
    data: {
      game: 'Tic Tac Toe', number: '03', kind: 'CLASSIC', title: 'You win',
      score: '3–1', label: 'WINS – LOSSES', meta: ['Medium computer', '2 draws'], accent: '#8bbd54'
    }
  },
  {
    title: 'Minesweeper',
    text: 'I cleared Minesweeper on Beginner in 0:42.',
    fileName: 'sixfold-minesweeper.png',
    data: {
      game: 'Minesweeper', number: '04', kind: 'LOGIC', title: 'Field cleared',
      score: '0:42', label: 'TIME', meta: ['Beginner', 'Every safe square open'], accent: '#5b8fd5'
    }
  },
  {
    title: 'Fruit Merge',
    text: 'I scored 512 in Fruit Merge. My best is 1024. Can you beat it?',
    fileName: 'sixfold-fruit-merge.png',
    data: {
      game: 'Fruit Merge', number: '06', kind: 'MERGING', title: 'Run complete',
      score: 512, label: 'POINTS', meta: ['Best 1024', 'Endless mode'], accent: '#e3b94a'
    }
  }
];

test.beforeEach(async ({ page }) => {
  // Any native share call would now be a regression, so record them.
  await page.addInitScript(() => {
    window.__shareCalls = [];
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: (data) => {
        window.__shareCalls.push(data);
        return Promise.resolve();
      }
    });
    Object.defineProperty(navigator, 'canShare', {
      configurable: true,
      value: () => true
    });
  });
});

async function openPage(page) {
  await page.goto('/');
  await page.waitForFunction(() => window.MergeShare && window.MergeShare.result);
}

async function saveCard(page, card) {
  const downloadPromise = page.waitForEvent('download');
  await page.evaluate(({ title, text, data }) => {
    window.MergeShare.result(title, text, data);
  }, card);
  const download = await downloadPromise;
  const size = fs.statSync(await download.path()).size;
  const shareCalls = await page.evaluate(() => window.__shareCalls.length);
  return { name: download.suggestedFilename(), size, shareCalls };
}

test('every game downloads its PNG instead of opening a share sheet', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await openPage(page);

  for (const card of NON_MERGE_CARDS) {
    const result = await saveCard(page, card);
    expect(result.shareCalls, card.title + ' should not call navigator.share').toBe(0);
    expect(result.name, card.title + ' saved file name').toBe(card.fileName);
    expect(result.size, card.title + ' saved a non-empty PNG').toBeGreaterThan(1000);
    await expect(page.locator('#toast')).toHaveText('Image downloaded.');
  }

  expect(pageErrors).toEqual([]);
});

test('the card carries the launcher art itself, not a redrawing of it', async ({ page }) => {
  await openPage(page);
  const seen = await page.evaluate(async () => {
    const art = document.getElementById('share-mark');
    await window.MergeShareCard.file({ title: 'Mark' });
    const canvas = window.MergeShareCard.draw({ title: 'Mark' });
    // The mark sits at x 80, y 61..125 in the card's 1080px square. The plate is
    // dark across most of that box; cream paper would leave it empty.
    const pixels = canvas.getContext('2d').getImageData(80, 61, 64, 64).data;
    let dark = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 80) dark += 1;
    }
    return {
      src: art && art.getAttribute('src'),
      width: art ? art.naturalWidth : 0,
      dark
    };
  });

  expect(seen.width, 'the card draws the checked-in launcher art').toBeGreaterThanOrEqual(456);
  expect(seen.src).toMatch(/^icons\/mark-456\.webp\?v=/);
  expect(seen.dark, 'the mark is painted on the card').toBeGreaterThan(400);
});

test('a rejected gallery write takes the success pill back down', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await openPage(page);
  await page.evaluate(() => {
    window.MergeShareCard.save = () => Promise.reject(new Error('gallery unavailable'));
  });
  await page.evaluate(({ title, text, data }) => window.MergeShare.result(title, text, data), WATER_SORT);
  await expect(page.locator('#toast')).toHaveText('Couldn’t save the image.');
  expect(pageErrors).toEqual([]);
});

test('the hub saves the collection card', async ({ page }) => {
  await openPage(page);
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#hub-share').click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toBe('sixfold-collection.png');
  expect(fs.statSync(await download.path()).size).toBeGreaterThan(1000);
  expect(await page.evaluate(() => window.__shareCalls.length)).toBe(0);
});

test('the daily share saves the daily card', async ({ page }) => {
  await openPage(page);
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#daily-share').click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toMatch(/^sixfold-daily-\d{4}-\d{2}-\d{2}\.png$/);
  expect(fs.statSync(await download.path()).size).toBeGreaterThan(1000);
  expect(await page.evaluate(() => window.__shareCalls.length)).toBe(0);
});

// A daily save's done tab is a timed confirmation, and a timed state is exactly
// what hand-measuring got wrong: a sampled flash read as 300 ms while the hold
// was 1500 ms. Record the dataset writes where they land, then assert the clear
// is the app's own timer, not a second write racing the hold.
test('the daily save keeps its done tab for the full 1.5 s hold', async ({ page }) => {
  await openPage(page);
  await page.evaluate(() => {
    const button = document.getElementById('daily-share');
    window.__saveStates = [];
    const record = () => {
      const state = button.dataset.save || null;
      const last = window.__saveStates[window.__saveStates.length - 1];
      // One entry per settled value: a busy -> done -> clear run is three
      // writes, and a repeat of the same value is not a new state.
      if (last && last.state === state) return;
      window.__saveStates.push({ state: state, at: performance.now() });
    };
    record();
    new MutationObserver(record).observe(button, { attributes: true, attributeFilter: ['data-save'] });
  });

  const downloadPromise = page.waitForEvent('download');
  await page.locator('#daily-share').click();
  await downloadPromise;

  // Wait for the clear itself. Sleeping through the hold would race the timer
  // on a loaded runner; the recorded timestamps below carry the duration.
  await expect(page.locator('#daily-share')).not.toHaveAttribute('data-save', /./);

  const states = await page.evaluate(() => window.__saveStates);
  const values = states.map((entry) => entry.state);
  const done = states.find((entry) => entry.state === 'done');
  const cleared = done ? states[states.indexOf(done) + 1] : null;

  expect(values, 'the save starts busy, then confirms').toContain('busy');
  expect(values.indexOf('done'), 'the done tab follows the busy one').toBeGreaterThan(values.indexOf('busy'));
  expect(cleared && cleared.state, 'the done state is cleared, not replaced').toBe(null);
  // The observer stamps a record a microtask after the write that caused it, so
  // 100 ms of slack keeps the measurement honest without hiding a short hold:
  // the 300 ms flash this pins measured a third of the intended window.
  const held = cleared.at - done.at;
  expect(held, 'the tab is still done a beat before the hold ends').toBeGreaterThanOrEqual(1400);
  expect(held, 'the tab clears with the 1500 ms timer rather than idling on').toBeLessThan(4000);
});

test('Merge saves its PNG from the result card and offers no share button', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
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
  await expect(page.locator('#result-preview-img')).toBeVisible();
  await expect(page.locator('#overlay-share')).toHaveCount(0);

  const downloadPromise = page.waitForEvent('download');
  await page.locator('#overlay-save').click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toBe('sixfold-merge.png');
  expect(fs.statSync(await download.path()).size).toBeGreaterThan(1000);
  expect(await page.evaluate(() => window.__shareCalls.length)).toBe(0);
  await expect(page.locator('#overlay-save')).toHaveText('Saved');
  expect(pageErrors).toEqual([]);
});
