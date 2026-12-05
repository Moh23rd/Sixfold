const { test, expect } = require('@playwright/test');

const STATE_KEY = 'merge-games.water.state.v3';
const TUBE = '#water-tubes .water-tube';

async function seed(page, tubes) {
  await page.addInitScript(({ key, tubes }) => {
    localStorage.setItem(key, JSON.stringify({
      level: 0,
      tubes: tubes,
      moves: 0,
      history: [],
      solved: false
    }));
  }, { key: STATE_KEY, tubes });
  await page.goto('/#water');
  await page.waitForSelector(TUBE);
}

async function pick(page, index) {
  await page.locator(TUBE).nth(index).click();
}

test('the pour is compositor-only and finishes with clean state', async ({ page }) => {
  await seed(page, [[0, 1], [1], [], [], []]);
  await pick(page, 0);

  await page.evaluate(() => {
    const proof = {
      source: null,
      sourceLiquid: null,
      target: null,
      targetLiquid: null,
      stream: null,
      bubbles: null,
      cork: null
    };
    window.__waterProof = proof;

    function animationFrames(element) {
      if (!element) return [];
      return element.getAnimations().flatMap((animation) => animation.effect.getKeyframes());
    }

    function sample() {
      const source = document.querySelector('.water-tube.is-pouring');
      const target = document.querySelector('.water-tube.is-receiving');
      const sourceLiquid = source && source.querySelector('.water-liquid');
      const targetLiquid = target && target.querySelector('.water-liquid');
      if (source && !proof.source) {
        proof.source = {
          frames: animationFrames(source),
          name: getComputedStyle(sourceLiquid).animationName,
          origin: getComputedStyle(sourceLiquid).transformOrigin,
          willChange: getComputedStyle(sourceLiquid).willChange
        };
        proof.sourceLiquid = {
          frames: animationFrames(sourceLiquid),
          name: getComputedStyle(sourceLiquid).animationName,
          scale: source.style.getPropertyValue('--source-scale'),
          drain: source.style.getPropertyValue('--drain-ms')
        };
      }
      if (target && !proof.target) {
        proof.target = {
          frames: animationFrames(targetLiquid),
          name: getComputedStyle(targetLiquid).animationName,
          origin: getComputedStyle(targetLiquid).transformOrigin,
          willChange: getComputedStyle(targetLiquid).willChange,
          receive: target.style.getPropertyValue('--receive-scale'),
          drain: target.style.getPropertyValue('--drain-ms'),
          bubbles: target.querySelectorAll('.water-bubble').length
        };
      }
      const stream = document.querySelector('.water-pour-stream');
      if (stream && !proof.stream) {
        proof.stream = {
          tag: stream.tagName,
          colour: getComputedStyle(stream).backgroundColor,
          width: stream.getBoundingClientRect().width,
          frames: animationFrames(stream)
        };
      }
      if (!proof.bubbles && targetLiquid) {
        proof.bubbles = {
          count: targetLiquid.querySelectorAll('.water-bubble').length,
          frames: animationFrames(targetLiquid.querySelector('.water-bubble'))
        };
      }
    }

    const observer = new MutationObserver(sample);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    sample();
  });

  await pick(page, 1);
  await expect(page.locator('.water-tube.is-pouring')).toHaveCount(1);
  await expect.poll(() => page.locator('.water-tube.is-pouring').count(), { timeout: 5000 }).toBe(0);

  const proof = await page.evaluate(() => window.__waterProof);
  const cleanup = await page.evaluate(() => {
    const source = document.querySelector('.water-tube');
    const target = document.querySelectorAll('.water-tube')[1];
    return {
      stream: document.querySelectorAll('.water-pour-stream').length,
      bubbles: document.querySelectorAll('.water-bubbles').length,
      sourceWillChange: source.style.willChange,
      targetWillChange: target.style.willChange,
      sourceLiquidWillChange: getComputedStyle(source.querySelector('.water-liquid')).willChange,
      targetLiquidWillChange: getComputedStyle(target.querySelector('.water-liquid')).willChange,
      sourceTransform: getComputedStyle(source).transform,
      targetFill: target.querySelector('.water-liquid').style.getPropertyValue('--fill'),
      targetLabel: target.getAttribute('aria-label')
    };
  });

  expect(proof.source).not.toBeNull();
  expect(proof.source.frames.some((frame) => /rotate\(60deg\)/.test(frame.transform || ''))).toBe(true);
  expect(proof.source.frames.some((frame) => /rotate\(80deg\)/.test(frame.transform || ''))).toBe(true);
  expect(proof.source.name).toBe('waterSourceDrain');
  expect(proof.source.origin).toMatch(/ 0px$/);
  expect(proof.source.willChange).toContain('transform');
  expect(proof.sourceLiquid.scale).toBe('0.5');
  expect(proof.sourceLiquid.drain).toBe('290ms');
  expect(proof.target).not.toBeNull();
  expect(proof.target.name).toBe('waterTargetFill');
  expect(proof.target.origin).toMatch(/px$/);
  expect(proof.target.origin).not.toBe(proof.source.origin);
  expect(proof.target.willChange).toContain('transform');
  expect(proof.target.receive).toBe('0.5');
  expect(proof.target.drain).toBe('290ms');
  expect(proof.target.bubbles).toBe(3);
  expect(proof.stream).not.toBeNull();
  expect(proof.stream.tag).toBe('SPAN');
  expect(proof.stream.colour).not.toBe('rgba(0, 0, 0, 0)');
  expect(proof.stream.width).toBeLessThanOrEqual(3);
  expect(proof.bubbles.count).toBe(3);

  const frames = [].concat(
    proof.source.frames,
    proof.sourceLiquid.frames,
    proof.target.frames,
    proof.bubbles.frames,
    proof.stream.frames
  );
  const forbidden = ['clipPath', 'width', 'height', 'top', 'left', 'filter', 'backgroundColor', 'strokeDashoffset'];
  const painted = frames.flatMap((frame) => Object.keys(frame)).filter((key) => forbidden.indexOf(key) !== -1);
  expect(painted).toEqual([]);

  expect(cleanup.stream).toBe(0);
  expect(cleanup.bubbles).toBe(0);
  expect(cleanup.sourceWillChange).toBe('');
  expect(cleanup.targetWillChange).toBe('');
  expect(cleanup.sourceLiquidWillChange).toBe('auto');
  expect(cleanup.targetLiquidWillChange).toBe('auto');
  expect(cleanup.sourceTransform).toBe('none');
  expect(cleanup.targetFill).toBe('2');
  expect(cleanup.targetLabel).toContain('2 of 4 full');
});

test('the drain duration scales with the amount moved', async ({ page }) => {
  await seed(page, [[0, 1, 1], [1], [], [], []]);
  await pick(page, 0);
  await pick(page, 1);

  const target = page.locator(TUBE).nth(1);
  await expect(target).toHaveClass(/is-receiving/);
  expect(await target.evaluate((element) => element.style.getPropertyValue('--drain-ms'))).toBe('360ms');
  await expect.poll(() => page.locator('.water-tube.is-pouring').count(), { timeout: 5000 }).toBe(0);
});

test('a full single-colour tube gets one permanent cork after the pour', async ({ page }) => {
  await seed(page, [[0, 0, 0, 1], [1, 1, 1], [], [], []]);
  await pick(page, 0);

  await page.evaluate(() => {
    function animationFrames(element) {
      if (!element) return [];
      return element.getAnimations().flatMap((animation) => animation.effect.getKeyframes());
    }
    window.__corkProof = null;
    const observer = new MutationObserver(() => {
      const cork = document.querySelectorAll('#water-tubes .water-tube')[1].querySelector('.water-cork');
      if (!cork || window.__corkProof) return;
      const glass = cork.closest('.water-glass');
      window.__corkProof = {
        frames: animationFrames(cork),
        willChange: cork.style.willChange,
        flash: glass.classList.contains('is-cork-flashing'),
        flashNode: Boolean(glass.querySelector('.water-cork-flash')),
        flashName: glass.querySelector('.water-cork-flash')
          ? getComputedStyle(glass.querySelector('.water-cork-flash')).animationName
          : null
      };
    });
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
  });

  await pick(page, 1);
  await page.waitForFunction(() => window.__corkProof);

  const proof = await page.evaluate(() => window.__corkProof);
  expect(proof.willChange).toBe('transform, opacity');
  expect(proof.flash).toBe(true);
  expect(proof.flashNode).toBe(true);
  expect(proof.flashName).toBe('waterCorkFlash');
  expect(proof.frames.some((frame) => /-40px/.test(frame.transform || ''))).toBe(true);
  expect(proof.frames.some((frame) => /rotate\(3deg\)/.test(frame.transform || ''))).toBe(true);

  const target = page.locator(TUBE).nth(1);
  await expect(target.locator('.water-glass')).not.toHaveClass(/is-cork-flashing/, { timeout: 4000 });
  await expect(target.locator('.water-cork')).toHaveCount(1);
  await expect(target.locator('.water-cork')).toBeVisible();
  await expect(target).toHaveAttribute('aria-label', /4 of 4 full/);

  // The init script reseeds on navigation, so open the saved state in a fresh
  // page in the same context instead of reloading the seeded one.
  const reopened = await page.context().newPage();
  await reopened.goto('/#water');
  await reopened.waitForSelector(TUBE);
  const reloaded = reopened.locator(TUBE).nth(1);
  await expect(reloaded.locator('.water-cork')).toHaveCount(1);
  await expect(reloaded.locator('.water-cork')).toBeVisible();
  expect(await reloaded.locator('.water-cork').evaluate((cork) => cork.getAnimations().length)).toBe(0);
  await reopened.close();
});

test('reduced motion applies the pour and cork without choreography', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('sixfold.settings.v1', JSON.stringify({ motion: 'reduced' }));
  });
  await seed(page, [[0, 0, 0, 1], [1, 1, 1], [], [], []]);
  await page.waitForFunction(() => document.documentElement.getAttribute('data-motion') === 'reduced');

  await pick(page, 0);
  await pick(page, 1);

  const target = page.locator(TUBE).nth(1);
  await expect(target.locator('.water-cork')).toBeVisible();
  const result = await page.evaluate(() => {
    const source = document.querySelector('.water-tube');
    const target = document.querySelectorAll('.water-tube')[1];
    return {
      pouring: document.querySelectorAll('.water-tube.is-pouring').length,
      receiving: document.querySelectorAll('.water-tube.is-receiving').length,
      stream: document.querySelectorAll('.water-pour-stream').length,
      bubbles: document.querySelectorAll('.water-bubbles').length,
      flash: document.querySelectorAll('.water-cork-flash').length,
      sourceAnimation: getComputedStyle(source.querySelector('.water-liquid')).animationName,
      targetAnimation: getComputedStyle(target.querySelector('.water-liquid')).animationName,
      corkAnimations: target.querySelector('.water-cork').getAnimations().length
    };
  });

  expect(result.pouring).toBe(0);
  expect(result.receiving).toBe(0);
  expect(result.stream).toBe(0);
  expect(result.bubbles).toBe(0);
  expect(result.flash).toBe(0);
  expect(result.sourceAnimation).toBe('none');
  expect(result.targetAnimation).toBe('none');
  expect(result.corkAnimations).toBe(0);
});
