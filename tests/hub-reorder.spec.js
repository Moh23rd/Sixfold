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

// Drag a cover to the slot at toIndex. The destination is a slot, not a card:
// once the drag starts, the card that used to own that slot steps aside, so
// chasing it would chase a moving target. Read the slot before the lift, walk
// the pointer into it, and let the release land the card there. Every wait is
// on the state the gesture produces — the lift, the dropped card — never on a
// clock.
async function holdAndDrag(page, fromIndex, toIndex) {
  const covers = page.locator('.home-grid .home-game');
  const from = await covers.nth(fromIndex).boundingBox();
  const slot = await covers.nth(toIndex).boundingBox();
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  const end = { x: slot.x + slot.width / 2, y: slot.y + slot.height / 2 };

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);

  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(
      start.x + ((end.x - start.x) * step) / 10,
      start.y + ((end.y - start.y) * step) / 10
    );
  }
  // Two painted frames let the placeholder reach the slot before the drop.
  await page.evaluate(() => new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(done));
  }));

  await page.mouse.up();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (
    Array.from(document.querySelectorAll('.home-grid .home-game')).filter((cover) => cover.style.transform).length
  ))).toBe(0);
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

// The arrangement is the reader's, so it can be given back: the way out sits on
// the line under the collection, appears only once there is something to undo,
// and leaves 01–06 behind when it is used.
test('the reset under the collection puts the default order back', async ({ page }) => {
  await openHub(page);
  const reset = page.locator('#hub-order-reset');
  await expect(reset).toBeHidden();

  await holdAndDrag(page, 0, 2);
  await expect.poll(async () => (await readOrder(page)).order)
    .toEqual(['sudoku', 'ttt', 'merge', 'mines', 'water', 'fruit']);
  await expect(reset).toBeVisible();

  await reset.click();
  await expect.poll(async () => (await readOrder(page)).order).toEqual(ORDER);
  const back = await readOrder(page);
  expect(back.stored).toBeNull();
  expect(back.numbers).toEqual([
    'merge:01', 'sudoku:02', 'ttt:03', 'mines:04', 'water:05', 'fruit:06'
  ]);
  await expect(reset).toBeHidden();

  // And it stays back: the reset removes the saved order rather than writing
  // the default one over it.
  await page.reload();
  await expect(page.locator('#boot-splash')).toBeHidden();
  await expect.poll(async () => (await readOrder(page)).order).toEqual(ORDER);
  await expect(page.locator('#hub-order-reset')).toBeHidden();
});

test('the numbered shortcuts follow the arrangement, colour included', async ({ page }) => {
  await openHub(page);
  await holdAndDrag(page, 0, 2);
  await expect.poll(async () => (await readOrder(page)).order)
    .toEqual(['sudoku', 'ttt', 'merge', 'mines', 'water', 'fruit']);

  const pieces = await page.evaluate(() => Array.from(document.querySelectorAll('.home-six-piece'))
    .map((piece) => {
      const card = document.querySelector('.home-grid .home-game[data-game="' + piece.dataset.game + '"]');
      const art = card && card.querySelector('.home-game-art');
      return {
        game: piece.dataset.game,
        piece: getComputedStyle(piece).backgroundColor,
        card: art ? getComputedStyle(art).backgroundColor : ''
      };
    }));

  expect(pieces.map((piece) => piece.game)).toEqual(['sudoku', 'ttt', 'merge', 'mines', 'water', 'fruit']);
  pieces.forEach((piece) => {
    expect(piece.card, 'the piece has a card to mirror').toMatch(/^rgb/);
    expect(piece.piece, 'the piece wears the card colour').toBe(piece.card);
  });
});

test('the held card tracks the pointer on a fixed layer while a placeholder holds its slot', async ({ page }) => {
  await openHub(page);
  const covers = page.locator('.home-grid .home-game');
  const from = await covers.nth(0).boundingBox();
  const next = await covers.nth(2).boundingBox();
  await page.mouse.move(from.x + 40, from.y + 60);
  await page.mouse.down();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
  await expect(page.locator('.home-game-ghost')).toHaveCount(1);

  const lifted = await page.evaluate(() => {
    const card = document.querySelector('.home-game.is-lifted');
    return { position: getComputedStyle(card).position, transform: card.style.transform };
  });
  expect(lifted.position, 'the held card leaves the grid flow').toBe('fixed');
  expect(lifted.transform, 'the held card is placed with a transform').toContain('translate3d');

  await page.mouse.move(next.x + 40, next.y + 60);
  await page.evaluate(() => new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(done));
  }));
  const ghostAt = await page.evaluate(() => {
    const grid = document.querySelector('.home-grid');
    const held = document.querySelector('.home-game.is-lifted');
    const slots = Array.prototype.filter.call(grid.children, (el) => el !== held);
    return slots.indexOf(document.querySelector('.home-game-ghost'));
  });
  // Slot 2, counting only the children that own a slot: the held card is fixed
  // and out of the grid.
  expect(ghostAt, 'the placeholder follows the finger into the next slot').toBe(2);
  await page.mouse.up();
  await expect(page.locator('.home-game-ghost')).toHaveCount(0);
});

test('dragging the same cover twice in a row does not drift the others', async ({ page }) => {
  await openHub(page);
  // A row down and back. A drag that ends on the bottom edge is the edge-scroll
  // test's job: there the hub scrolls under the finger by design, so the slot
  // that lands is the one under it now, not the one measured before the lift.
  await holdAndDrag(page, 0, 3);
  await expect.poll(async () => (await readOrder(page)).order)
    .toEqual(['sudoku', 'ttt', 'mines', 'merge', 'water', 'fruit']);

  // Back to the first slot in one gesture, then read where the cards sit. This
  // is the layout, not the painted box: a neighbour finishing its 220ms step
  // aside is still offset, and that is motion, not drift.
  await holdAndDrag(page, 3, 0);
  await expect.poll(async () => (await readOrder(page)).order).toEqual(ORDER);
  const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('.home-grid .home-game'))
    .map((cover) => cover.offsetTop));
  expect(boxes, 'the cards sit in reading order').toEqual([...boxes].sort((a, b) => a - b));
  expect(new Set(boxes).size, 'three rows of two').toBe(3);
  expect((await readOrder(page)).stored).toBe(JSON.stringify(ORDER));
});

// Touch is the pointer this feature was built for, and Playwright's own
// touchscreen can only tap. These drive CDP's touch input, which is the same
// touchstart/touchmove/touchend a phone WebView delivers — including the hold
// that lifts the card.
test.describe('real touch', () => {
  test.use({ hasTouch: true });

  async function touchDrag(page, fromIndex, toIndex) {
    const covers = page.locator('.home-grid .home-game');
    const from = await covers.nth(fromIndex).boundingBox();
    const slot = await covers.nth(toIndex).boundingBox();
    const start = { x: Math.round(from.x + from.width / 2), y: Math.round(from.y + from.height / 2) };
    const end = { x: Math.round(slot.x + slot.width / 2), y: Math.round(slot.y + slot.height / 2) };
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, point) => cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: point ? [{ x: point.x, y: point.y, id: 1, radiusX: 14, radiusY: 14, force: 1 }] : []
    });

    await touch('touchStart', start);
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
    for (let step = 1; step <= 12; step += 1) {
      await touch('touchMove', {
        x: Math.round(start.x + ((end.x - start.x) * step) / 12),
        y: Math.round(start.y + ((end.y - start.y) * step) / 12)
      });
    }
    await page.evaluate(() => new Promise((done) => {
      requestAnimationFrame(() => requestAnimationFrame(done));
    }));
    await touch('touchEnd', null);
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
  }

  // A CDP touch session that can hold more than one finger at once. The points
  // are the fingers currently down — which is exactly the shape a phone sends
  // when a second one lands in the middle of a hold.
  async function touchSession(page) {
    const cdp = await page.context().newCDPSession(page);
    const send = (type, points) => cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((point) => ({
        x: Math.round(point.x),
        y: Math.round(point.y),
        id: point.id,
        radiusX: 14,
        radiusY: 14,
        force: 1
      }))
    });
    return {
      start: (points) => send('touchStart', points),
      move: (points) => send('touchMove', points),
      end: (points) => send('touchEnd', points)
    };
  }

  async function liftWithFinger(page, session) {
    const cover = await page.locator('.home-grid .home-game').nth(0).boundingBox();
    const finger = { id: 1, x: cover.x + cover.width / 2, y: cover.y + cover.height / 2 };
    await session.start([finger]);
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
    await expect(page.locator('.home-game-ghost')).toHaveCount(1);
    return finger;
  }

  // A phone ends a drag in ways a mouse never does. The card belongs to the
  // pointer that lifted it: a second finger must not move it and must not drop
  // it, and a page that is hidden mid-drag has to put it back in its slot.
  test('a second finger during the hold leaves the card with the finger that lifted it', async ({ page }) => {
    await openHub(page);
    const session = await touchSession(page);
    const finger = await liftWithFinger(page, session);
    const second = { id: 2, x: finger.x + 30, y: finger.y + 120 };

    await session.start([finger, second]);
    await session.move([finger, { ...second, y: second.y + 140 }]);
    await session.move([finger, { id: 2, x: second.x + 60, y: second.y + 200 }]);
    // The second finger goes first. CDP's touchEnd names the finger being
    // lifted, and that release arrives as a pointerup for its own pointer id —
    // which is the one the drag must not mistake for its own.
    await session.end([second]);

    // The card is still held, still in its own slot, and the grid is intact.
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
    await expect(page.locator('.home-game-ghost')).toHaveCount(1);
    // The held card is fixed on the body while it is off the grid, so all six
    // still exist and the five resting ones keep their order.
    await expect(page.locator('.home-game')).toHaveCount(6);
    await expect(page.locator('.home-grid .home-game')).toHaveCount(5);
    // The fixed card has to live on the body: inside the hub it inherits the
    // overscroll stretch as its containing block and jumps or clips.
    expect(await page.evaluate(() => {
      const lifted = document.querySelector('.home-game.is-lifted');
      return lifted ? lifted.parentElement === document.body : false;
    })).toBe(true);
    expect((await readOrder(page)).order).toEqual(ORDER.filter((id) => id !== 'merge'));

    // ...and it lets go when the finger that lifted it does.
    await session.end([finger]);
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
    await expect(page.locator('.home-game-ghost')).toHaveCount(0);
    await expect(page.locator('.home-grid .home-game')).toHaveCount(6);
    expect(await page.evaluate(() => {
      const cover = document.querySelector('.home-game[data-game="merge"]');
      return cover ? cover.closest('.home-grid') !== null : false;
    })).toBe(true);
    expect((await readOrder(page)).order).toEqual(ORDER);
  });

  test('the page being hidden mid-drag puts the card back', async ({ page }) => {
    await openHub(page);
    const session = await touchSession(page);
    const finger = await liftWithFinger(page, session);

    // Chromium offers no CDP switch for a hidden page: `bringToFront` on another
    // tab, `Page.setWebLifecycleState` and focus emulation all leave this one
    // visible. So the document reports hidden for the one event the platform
    // would fire, and the app's own handler is what has to react.
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    });

    await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
    await expect(page.locator('.home-game-ghost')).toHaveCount(0);
    await expect(page.locator('.home-grid .home-game')).toHaveCount(6);
    expect((await readOrder(page)).order).toEqual(ORDER);
    const stuck = await page.evaluate(() => Array.from(document.querySelectorAll('.home-grid .home-game'))
      .filter((cover) => cover.style.position === 'fixed' || cover.style.transform).length);
    expect(stuck, 'no card keeps the fixed layer after the page hides').toBe(0);

    await session.end([finger]);
  });

  test('a finger drags a cover into another slot and the arrangement keeps', async ({ page }) => {
    await page.addInitScript(() => {
      window.__pointerTypes = [];
      document.addEventListener('pointerdown', (event) => window.__pointerTypes.push(event.pointerType), true);
    });
    await openHub(page);
    expect((await readOrder(page)).order).toEqual(ORDER);

    // Merge, first cover, goes after Tic Tac Toe — the same move as the mouse
    // test, so both pointers have to agree on the result.
    await touchDrag(page, 0, 2);
    // A finger, not a mouse in a costume: the drag has to have arrived as a
    // touch pointer for this to say anything about phones.
    expect(await page.evaluate(() => window.__pointerTypes)).toContain('touch');
    await expect.poll(async () => (await readOrder(page)).order)
      .toEqual(['sudoku', 'ttt', 'merge', 'mines', 'water', 'fruit']);
    const moved = await readOrder(page);
    expect(moved.stored).toBe(JSON.stringify(moved.order));
    expect(moved.numbers).toEqual([
      'sudoku:01', 'ttt:02', 'merge:03', 'mines:04', 'water:05', 'fruit:06'
    ]);

    await page.reload();
    await expect(page.locator('#boot-splash')).toBeHidden();
    await expect.poll(async () => (await readOrder(page)).order).toEqual(moved.order);
  });

  test('a finger drag neither scrolls the hub nor opens a game', async ({ page }) => {
    await openHub(page);
    const before = await page.evaluate(() => document.getElementById('hub').scrollTop);
    await touchDrag(page, 0, 1);
    const after = await page.evaluate(() => document.getElementById('hub').scrollTop);
    expect(after, 'the held card owns the gesture, not the scroller').toBe(before);
    await expect(page.locator('body')).toHaveAttribute('data-screen', 'hub');
    expect((await readOrder(page)).order).toEqual(['sudoku', 'merge', 'ttt', 'mines', 'water', 'fruit']);
  });
});

// A drag can end without its pointer arriving: the app is backgrounded, the
// system takes the touch for a gesture, or the reader presses Escape. The card
// has to come back every time — a stuck card reads as a game that disappeared,
// with its placeholder left holding the slot.
test.describe('interrupted gestures', () => {
  async function lift(page, index = 0) {
    const box = await page.locator('.home-grid .home-game').nth(index).boundingBox();
    await page.mouse.move(box.x + 40, box.y + 50);
    await page.mouse.down();
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
    await expect(page.locator('.home-game-ghost')).toHaveCount(1);
  }

  async function expectNothingHeld(page) {
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
    await expect(page.locator('.home-game-ghost')).toHaveCount(0);
    await expect(page.locator('.home-grid .home-game')).toHaveCount(6);
    const stuck = await page.evaluate(() => Array.from(document.querySelectorAll('.home-grid .home-game'))
      .filter((cover) => cover.style.position === 'fixed' || cover.style.transform).length);
    expect(stuck, 'no card keeps the fixed layer after a release').toBe(0);
  }

  test('leaving the foreground mid-drag puts the card back', async ({ page }) => {
    await openHub(page);
    await lift(page);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expectNothingHeld(page);
    await page.mouse.up();
    expect((await readOrder(page)).order).toEqual(ORDER);
  });

  test('a release from another pointer does not drop the held card', async ({ page }) => {
    await openHub(page);
    await lift(page);
    await page.evaluate(() => {
      document.dispatchEvent(new PointerEvent('pointerup', { pointerId: 99, bubbles: true }));
    });
    // The finger is still down, so the card is still up.
    await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
    await page.mouse.up();
    await expectNothingHeld(page);
  });

  test('Escape cancels the drag and leaves the order alone', async ({ page }) => {
    await openHub(page);
    await lift(page, 2);
    await page.keyboard.press('Escape');
    await expectNothingHeld(page);
    await page.mouse.up();
    expect((await readOrder(page)).order).toEqual(ORDER);
  });
});

test('holding a card at the bottom edge scrolls the collection under it', async ({ page }) => {
  await openHub(page);
  const cover = page.locator('.home-grid .home-game[data-game="merge"]');
  const box = await cover.boundingBox();
  await page.mouse.move(box.x + 40, box.y + 60);
  await page.mouse.down();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(1);
  const before = await page.evaluate(() => document.getElementById('hub').scrollTop);
  await page.mouse.move(box.x + 40, 834, { steps: 4 });
  await expect.poll(() => page.evaluate(() => document.getElementById('hub').scrollTop)).toBeGreaterThan(before);
  await page.mouse.up();
  await expect(page.locator('.home-game.is-lifted')).toHaveCount(0);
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
