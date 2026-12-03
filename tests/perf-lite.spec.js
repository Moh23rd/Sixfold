const { test, expect } = require('@playwright/test');

// The lite switch is decided by the inline script before the stylesheets
// arrive, so the first paint is already the version the phone keeps using. It
// is an explicit request now — save-data, or ?perf=lite — not an inference from
// memory and core counts, which used to take the blurred band away from phones
// that composite it fine.

async function withSaveData(page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'connection', {
      get: () => ({ saveData: true }),
      configurable: true
    });
  });
}

async function withPhone(page, { memory, cores }) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(({ memory, cores }) => {
    Object.defineProperty(navigator, 'deviceMemory', { get: () => memory, configurable: true });
    Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => cores, configurable: true });
  }, { memory, cores });
}

// The tape is the one thing on the hub that animates forever, so it has to stop
// on the first signal that the app is leaving, not on visibilitychange, which
// the Android shell only delivers once the window is already gone.
async function tape(page) {
  return page.evaluate(() => ({
    away: document.documentElement.classList.contains('is-app-hidden'),
    play: getComputedStyle(document.querySelector('.home-ticker-track')).animationPlayState,
    visibility: document.visibilityState
  }));
}

test('save-data gets the light paint path', async ({ page }) => {
  await withSaveData(page);
  await page.goto('/');

  const state = await page.evaluate(() => {
    const band = document.querySelector('.progressive-blur--top');
    const style = getComputedStyle(band);
    return {
      lite: document.documentElement.classList.contains('perf-lite'),
      why: window.MergePerf && window.MergePerf.why,
      children: band.children.length,
      slices: Array.from(band.children).map((slice) => getComputedStyle(slice).display),
      blur: style.webkitBackdropFilter || style.backdropFilter,
      background: style.backgroundColor,
      mask: style.maskImage || style.webkitMaskImage,
      bandHeight: band.getBoundingClientRect().height,
      ticker: getComputedStyle(document.querySelector('.home-ticker-track')).animationName
    };
  });

  expect(state.lite).toBe(true);
  expect(state.why).toBe('save-data');
  // The band keeps its geometry but is one painted gradient: no backdrop
  // filter to composite on a phone that cannot afford it.
  expect(state.children).toBe(3);
  expect(state.slices.every((display) => display === 'none')).toBe(true);
  expect(state.blur === 'none' || state.blur === '').toBe(true);
  // The light path paints one solid page-coloured surface, masked into the same
  // ramp: no backdrop filter, no per-slice compositing.
  expect(state.background).not.toBe('rgba(0, 0, 0, 0)');
  expect(state.mask).toContain('linear-gradient');
  expect(state.bandHeight).toBeGreaterThan(0);
  expect(state.ticker).toBe('none');
});

test('a 4 GB four-core phone keeps the blurred band', async ({ page }) => {
  // The exact signals that used to pick the painted surface on a phone: this
  // band is three slices on a 72px strip, which this device composites.
  await withPhone(page, { memory: 2, cores: 4 });
  await page.goto('/');

  const state = await page.evaluate(() => {
    const band = document.querySelector('.progressive-blur--top');
    const style = getComputedStyle(band);
    const soft = band.children[0];
    return {
      lite: document.documentElement.classList.contains('perf-lite'),
      why: window.MergePerf && window.MergePerf.why,
      display: style.display,
      background: style.backgroundImage,
      slices: Array.from(band.children).map((slice) =>
        getComputedStyle(slice).webkitBackdropFilter || getComputedStyle(slice).backdropFilter
      ),
      softDisplay: soft ? getComputedStyle(soft).display : 'none'
    };
  });

  expect(state.lite).toBe(false);
  expect(state.why).toBe('default');
  expect(state.display).not.toBe('none');
  // The device's own choice is the real blur: three masked backdrop-filter
  // slices and no painted gradient behind them.
  expect(state.slices).toEqual(['blur(1.2px)', 'blur(4.5px)', 'blur(14px) saturate(1.45)']);
  expect(state.softDisplay).not.toBe('none');
  expect(state.background === 'none' || state.background === '').toBe(true);
});

test('the query string can force either mode for testing', async ({ page }) => {
  await page.goto('/?perf=lite');
  expect(await page.evaluate(() => document.documentElement.classList.contains('perf-lite'))).toBe(true);

  await page.goto('/?perf=full');
  expect(await page.evaluate(() => document.documentElement.classList.contains('perf-lite'))).toBe(false);
});

test('the lite sheet uses a readable solid scrim instead of a blur', async ({ page }) => {
  await page.goto('/?perf=lite');
  await page.locator('#hub-about').click();

  const backdrop = await page.locator('#about .sheet-backdrop').evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      filter: style.webkitBackdropFilter || style.backdropFilter,
      background: style.backgroundColor
    };
  });

  expect(backdrop.filter).toBe('none');
  expect(backdrop.background).not.toBe('rgba(0, 0, 0, 0)');
  expect(backdrop.background).toContain('0.96');
});

test('reduced motion stops the tape', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Full is the page default now; System is the choice that follows the device.
  await page.addInitScript(() => {
    localStorage.setItem('sixfold.settings.v1', JSON.stringify({ motion: 'system' }));
  });
  await page.goto('/');

  const state = await page.evaluate(() => ({
    lite: document.documentElement.classList.contains('perf-lite'),
    ticker: getComputedStyle(document.querySelector('.home-ticker-track')).animationName
  }));

  expect(state.lite).toBe(false);
  expect(state.ticker).toBe('none');
});

test('blur stops the tape while the page is still visible', async ({ page }) => {
  await page.goto('/');
  expect((await tape(page)).play).toBe('running');

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  const leaving = await tape(page);
  // The recents gesture starts compositing the hub before the WebView admits
  // the page is hidden, so blur on its own has to be enough.
  expect(leaving.visibility).toBe('visible');
  expect(leaving.away).toBe(true);
  expect(leaving.play).toBe('paused');

  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect((await tape(page)).play).toBe('running');
});

test("the shell's appStateChange stops the tape with no DOM signal", async ({ page }) => {
  await page.addInitScript(() => {
    const handlers = {};
    window.__appState = (isActive) => {
      if (handlers.appStateChange) handlers.appStateChange({ isActive });
    };
    // Only the App plugin's event contract is stood up here; the web build of
    // the shell glue stays out of the way so nothing else is stubbed.
    window.Capacitor = {
      isNativePlatform: () => false,
      Plugins: {
        App: {
          addListener(event, handler) {
            handlers[event] = handler;
            return Promise.resolve({ remove() {} });
          }
        }
      }
    };
  });
  await page.goto('/');
  expect((await tape(page)).play).toBe('running');

  await page.evaluate(() => window.__appState(false));
  const paused = await tape(page);
  expect(paused.visibility).toBe('visible');
  expect(paused.play).toBe('paused');

  // A stray focus or pageshow cannot restart the tape while the shell still
  // says it is in the background.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
  });
  expect((await tape(page)).play).toBe('paused');

  // A tap means the shell is in front again, so a resume the bridge dropped
  // cannot leave the tape frozen for the rest of the session.
  await page.evaluate(() => {
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  });
  expect((await tape(page)).play).toBe('running');

  await page.evaluate(() => window.__appState(false));
  expect((await tape(page)).play).toBe('paused');

  await page.evaluate(() => window.__appState(true));
  expect((await tape(page)).play).toBe('running');
});
