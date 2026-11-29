const { test, expect } = require('@playwright/test');

// The collection's order belongs to the reader: touch and hold a cover, drag
// it, and the six cards keep that arrangement, numbers and all.

const ORDER = ['merge', 'sudoku', 'ttt', 'mines', 'water', 'fruit'];

async function openHub(page) {
  await page.addInitScript(() => localStorage.setItem('sixfold.welcome.v1', '1'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toBeHidden();
  await page.evaluate(() => document.querySelector('#collection').scrollIntoView({ block: 'start' }));
  await expect(page.locator('.home-grid .home-game')).toHaveCount(6);
}

function readOrder(page) {
  return page.evaluate(() => ({
    order: Array.from(document.querySelectorAll('.home-grid .home-game')).map((cover) => cover.dataset.game),
    numbers: Array.from(document.querySelectorAll('.home-grid .home-game')).map((cover) => {
      const num = cover.querySelector('.home-game-num');
      return cover.dataset.game + ':' + (num ? num.textContent : '');
    }),
    stored: localStorage.getItem('sixfold.hub.order.v1')
  }));
}

// Drag a cover to the slot at toIndex. Every wait is on the state the gesture
// produces — the lift, the moved card, the settled grid — never on a clock.
// The destination is re-read between bursts: the cards step aside as the order
// settles, so a single burst aimed at the first box stops short of the slot.
async function holdAndDrag(page, fromIndex, toIndex) {
  const covers = page.locator('.home-grid .home-game');
  const from = await covers.nth(fromIndex).boundingBox();
  const game = await covers.nth(fromIndex).getAttribute('data-game');
  const pointer = { x: from.x + from.width / 2, y: from.y + from.height / 2 };

  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.down();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const order = (await readOrder(page)).order;
    if (order.indexOf(game) === toIndex) break;
    const target = await covers.nth(toIndex).boundingBox();
    const end = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
    for (let step = 1; step <= 8; step += 1) {
      pointer.x = pointer.x + (end.x - pointer.x) / (9 - step);
      pointer.y = pointer.y + (end.y - pointer.y) / (9 - step);
      await page.mouse.move(pointer.x, pointer.y);
    }
    // Two painted frames let the re-order land before the next read.
    await page.evaluate(() => new Promise((done) => {
      requestAnimationFrame(() => requestAnimationFrame(done));
    }));
  }

  await page.mouse.up();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
}

test('holding a cover and dragging it arranges the collection, and the layout keeps it', async ({ page }) => {
  await openHub(page);
  expect((await readOrder(page)).order).toEqual(ORDER);

  // Merge, first card, goes after Tic Tac Toe.
  await holdAndDrag(page, 0, 2);
  await expect.poll(async () => (await readOrder(page)).order)
    .toEqual(['sudoku', 'ttt', 'merge', 'mines', 'water', 'fruit']);

  const moved = await readOrder(page);
  expect(moved.stored).toBe(JSON.stringify(moved.order));

  // The numbers follow the cards, not the slots: Merge is the third cover now.
  expect(moved.numbers).toEqual([
    'sudoku:01', 'ttt:02', 'merge:03', 'mines:04', 'water:05', 'fruit:06'
  ]);

  await page.reload();
  await expect(page.locator('#boot-splash')).toBeHidden();
  await expect.poll(async () => (await readOrder(page)).order).toEqual(moved.order);
  expect((await readOrder(page)).numbers).toEqual(moved.numbers);
});

test('a drag never opens the game it ends on', async ({ page }) => {
  await openHub(page);
  const covers = page.locator('.home-grid .home-game');
  const from = await covers.nth(0).boundingBox();
  const to = await covers.nth(1).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + 80);
  await page.mouse.down();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
  for (let step = 1; step <= 6; step += 1) {
    await page.mouse.move(
      from.x + from.width / 2 + ((to.x - from.x) * step) / 6,
      from.y + 80 + ((to.y - from.y) * step) / 6
    );
  }
  await page.mouse.up();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-screen', 'hub');
});

test('a plain tap still opens its game', async ({ page }) => {
  await openHub(page);
  await page.locator('.home-grid .home-game[data-game="ttt"]').click();
  await expect(page.locator('body')).toHaveAttribute('data-screen', 'ttt');
});

test('the keyboard moves a focused cover the same way', async ({ page }) => {
  await openHub(page);
  const first = page.locator('.home-grid .home-game').first();
  await first.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(async () => (await readOrder(page)).order.slice(0, 2)).toEqual(['sudoku', 'merge']);

  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(async () => (await readOrder(page)).order).toEqual(ORDER);
  // Moving all the way back leaves the default arrangement stored, not a
  // second copy of it.
  expect((await readOrder(page)).stored).toBe(JSON.stringify(ORDER));
});

test('a saved order that no longer matches the games is ignored', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('sixfold.welcome.v1', '1');
    localStorage.setItem('sixfold.hub.order.v1', JSON.stringify(['merge', 'sudoku', 'ttt', 'mines', 'water']));
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#boot-splash')).toBeHidden();
  await expect.poll(async () => (await readOrder(page)).order).toEqual(ORDER);
});
