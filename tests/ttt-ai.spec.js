/* The computer's three levels, checked where they are decided rather than
   through the screen. `window.SixfoldTttAi.choose(board, level, random)` is the
   same function the game calls, with the random source passed in, so a seeded
   sequence replays exactly and hundreds of positions cost milliseconds.

   What went wrong before: easy took a win 22% of the time and otherwise picked
   a uniform random empty square, so it never blocked and always lost the same
   way; sharp's quiet moves were a fixed centre-then-corner order, so after two
   rounds the human knew the reply. These tests pin the contract each level is
   sold on, and that none of them answers the same position the same way every
   time. */
const { test, expect } = require('@playwright/test');

async function ready(page) {
  await page.goto('/');
  await page.waitForFunction(() => window.SixfoldTttAi);
  await expect(page.locator('#boot-splash')).toBeHidden();
}

/* Seeded games, played inside the page: X is a scripted human, O is the level
   under test. Returns the AI's move sequence for each game. */
function playGames(page, { level, games, seed, human }) {
  return page.evaluate(
    ({ level, games, seed, human }) => {
      function mulberry32(value) {
        let state = value >>> 0;
        return () => {
          state = (state + 0x6d2b79f5) >>> 0;
          let t = state;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }
      const lines = [
        [0, 1, 2], [3, 4, 5], [6, 7, 8],
        [0, 3, 6], [1, 4, 7], [2, 5, 8],
        [0, 4, 8], [2, 4, 6]
      ];
      const winnerOf = (board) => {
        for (const [a, b, c] of lines) {
          if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
        }
        return '';
      };
      const played = (board) => board.every(Boolean);
      const emptyOf = (board) => board.map((mark, index) => (mark ? -1 : index)).filter((i) => i >= 0);
      const humanMove = (board, random) => {
        const empty = emptyOf(board);
        if (human === 'lowest') return empty[0];
        return empty[Math.floor(random() * empty.length)];
      };

      const results = [];
      for (let g = 0; g < games; g += 1) {
        const random = mulberry32(seed + g * 8191);
        const board = Array(9).fill('');
        const aiMoves = [];
        let winner = '';
        for (let ply = 0; ply < 9; ply += 1) {
          const move = humanMove(board, random);
          if (move === undefined) break;
          board[move] = 'X';
          winner = winnerOf(board);
          if (winner || played(board)) break;
          const reply = window.SixfoldTttAi.choose(board.slice(), level, random);
          if (reply === null) break;
          board[reply] = 'O';
          aiMoves.push(reply);
          winner = winnerOf(board);
          if (winner || played(board)) break;
        }
        results.push({ winner: winner, moves: aiMoves.join(''), first: aiMoves[0] });
      }
      return results;
    },
    { level, games, seed, human }
  );
}

/* How often the level answers one position with `expected` over `runs` seeds. */
function rateFor(page, { board, level, expected, runs }) {
  return page.evaluate(
    ({ board, level, expected, runs }) => {
      function mulberry32(value) {
        let state = value >>> 0;
        return () => {
          state = (state + 0x6d2b79f5) >>> 0;
          let t = state;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }
      let hits = 0;
      for (let run = 0; run < runs; run += 1) {
        if (window.SixfoldTttAi.choose(board.slice(), level, mulberry32(run + 1)) === expected) {
          hits += 1;
        }
      }
      return hits / runs;
    },
    { board, level, expected, runs }
  );
}

test('the perfect level never loses and still converts a careless opponent', async ({ page }) => {
  await ready(page);
  const games = await playGames(page, { level: 'perfect', games: 120, seed: 7, human: 'random' });

  expect(games.filter((game) => game.winner === 'X'), 'X never beats perfect play').toEqual([]);
  expect(
    games.filter((game) => game.winner === 'O').length,
    'and a random opponent still loses to it'
  ).toBeGreaterThan(10);
  expect(games.filter((game) => game.winner === '').length, 'the rest are draws').toBeGreaterThan(10);
});

test('easy takes a win and blocks sometimes, instead of only wandering', async ({ page }) => {
  await ready(page);

  // O has two in a row at 0 and 1: the win is at 2. Easy now sees it.
  const takesWin = await rateFor(page, {
    board: ['O', 'O', '', '', 'X', '', '', '', 'X'],
    level: 'easy',
    expected: 2,
    runs: 40
  });
  expect(takesWin, 'easy takes an available win most of the time').toBeGreaterThan(0.7);

  // X has two in a row at 0 and 1: the threat is 2. The old easy never looked,
  // so this is the fix; it still misses some, which is what keeps it easy.
  const blocks = await rateFor(page, {
    board: ['X', 'X', '', '', '', '', '', 'O', ''],
    level: 'easy',
    expected: 2,
    runs: 60
  });
  expect(blocks, 'easy blocks a real threat').toBeGreaterThan(0.2);
  expect(blocks, 'but not every time, or it is not easy').toBeLessThan(0.8);

  const games = await playGames(page, { level: 'easy', games: 80, seed: 11, human: 'random' });
  expect(games.filter((game) => game.winner === 'O').length, 'a random human loses to it').toBeGreaterThan(4);
  expect(games.filter((game) => game.winner === 'X').length, 'and can still win').toBeGreaterThan(4);
});

test('sharp takes every win, blocks every threat, and builds a fork', async ({ page }) => {
  await ready(page);

  const takesWin = await rateFor(page, {
    board: ['O', 'O', '', '', 'X', '', '', '', 'X'],
    level: 'sharp',
    expected: 2,
    runs: 40
  });
  expect(takesWin, 'sharp never declines a win').toBe(1);

  const blocks = await rateFor(page, {
    board: ['X', 'X', '', '', '', '', '', 'O', ''],
    level: 'sharp',
    expected: 2,
    runs: 40
  });
  expect(blocks, 'sharp never declines a block').toBe(1);

  // O on opposite corners with X in the middle: 0 and 8 are O, 4 is X. There
  // is no win to take and no threat to block, but O at 2 (or 6) threatens both
  // 1 and 5 (or 3 and 7) at once. That is the move that separates sharp from a
  // player who only reacts, so it should be the answer nearly every time.
  const forks = await page.evaluate(() => {
    function mulberry32(value) {
      let state = value >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const board = ['O', '', '', '', 'X', '', '', '', 'O'];
    let hits = 0;
    for (let run = 0; run < 40; run += 1) {
      const move = window.SixfoldTttAi.choose(board.slice(), 'sharp', mulberry32(run + 1));
      if (move === 2 || move === 6) hits += 1;
    }
    return hits / 40;
  });
  expect(forks, 'sharp takes the fork when one is there').toBeGreaterThan(0.75);
});

/* The three-piece rule, driven through the board in two-player mode so the
   sequence is fixed: X 0,1,3 then 5; O 2,4,7. No side ever completes a line,
   so the round can only end on the rule. */
test('infinite mode keeps three marks a side and pushes the oldest out', async ({ page }) => {
  await ready(page);
  await page.locator('.home-game[data-game="ttt"]').click();
  await expect(page.locator('#ttt')).toBeVisible();

  await page.locator('#ttt-difficulty [data-ttt-mode="two"]').click();
  const rule = page.locator('#ttt-difficulty [data-ttt-rule="endless"]');
  await rule.click();
  await expect(rule).toHaveAttribute('aria-pressed', 'true');

  const board = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('#ttt-board .ttt-cell')).map((cell) => cell.textContent.trim())
    );

  for (const square of [0, 2, 1, 4, 3, 7]) {
    await page.locator('#ttt-board .ttt-cell').nth(square).click();
  }

  // X has three marks before the fourth placement, and the oldest is marked as
  // the one that will leave.
  expect((await board()).filter((mark) => mark === 'X').length).toBe(3);
  await expect(page.locator('#ttt-board .ttt-cell').nth(0)).toHaveClass(/is-leaving/);

  await page.locator('#ttt-board .ttt-cell').nth(5).click();

  const after = await board();
  expect(after[0], 'the oldest X is pushed out').toBe('');
  expect(after[5]).toBe('X');
  expect(after.filter((mark) => mark === 'X').length, 'X still holds three').toBe(3);
  expect(after.filter((mark) => mark === 'O').length, 'O still holds three').toBe(3);
  await expect(page.locator('#ttt-result'), 'the round is still live, not drawn').toBeHidden();
});

test('no level answers the same position with the same script every round', async ({ page }) => {
  await ready(page);

  for (const level of ['easy', 'sharp', 'perfect']) {
    const games = await playGames(page, { level, games: 30, seed: 23, human: 'random' });
    const sequences = new Set(games.map((game) => game.moves));
    const openings = new Set(games.map((game) => game.first).filter((first) => first !== undefined));
    expect(sequences.size, level + ' produces many different rounds').toBeGreaterThan(8);
    expect(openings.size, level + ' varies its first move').toBeGreaterThan(1);
  }
});
