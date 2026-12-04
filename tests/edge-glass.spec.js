const { test, expect } = require('@playwright/test');
const { pngGrey, waitForEntrance } = require('./helpers');

// Insets are applied through Chromium's own safe-area emulation, so env()
// returns them exactly as the edge-to-edge WebView does on a phone.
const CASES = [
  { name: '320x568 portrait', viewport: { width: 320, height: 568 }, insets: { top: 44, bottom: 34, left: 0, right: 0 } },
  { name: '390x844 portrait', viewport: { width: 390, height: 844 }, insets: { top: 47, bottom: 34, left: 0, right: 0 } },
  { name: '844x390 landscape', viewport: { width: 844, height: 390 }, insets: { top: 0, bottom: 21, left: 44, right: 44 } }
];

// Every screen the app can show: the element that scrolls, the first resting
// row (the header a reader sees at scroll position zero) and the last one.
const SCREENS = [
  { name: 'hub', path: '/', container: '#hub', first: '.hub-top', last: '.home-ticker', glass: true },
  // The badge collection is a scrolling page, not a fixed game frame. It gets
  // the same glass as the hub so its cards dissolve under the status bar.
  { name: 'badges', path: '/#badges', container: '#badges', first: '.badges-head', last: '#badges .profile-gauntlet', glass: true },
  { name: 'merge', path: '/#merge', container: 'main.app', first: 'main.app .header', last: 'main.app footer' },
  { name: 'sudoku', path: '/#sudoku', container: '#sudoku', first: '#sudoku .play-head', last: '#sudoku .play-foot' },
  { name: 'tic tac toe', path: '/#ttt', container: '#ttt', first: '#ttt .play-head', last: '#ttt .play-foot' },
  { name: 'minesweeper', path: '/#mines', container: '#mines', first: '#mines .play-head', last: '#mines .play-foot' },
  { name: 'water sort', path: '/#water', container: '#water', first: '#water .play-head', last: '#water .play-foot' },
  { name: 'fruit merge', path: '/#fruit', container: '#fruit', first: '#fruit .play-head', last: '#fruit .play-foot' }
];

// The rebuilt ramp: three shards, each one constant-radius backdrop pass with
// its own mask slice. The radii are the contract the rest of the spec measures
// against, so a retune has to update them here on purpose.
const RADII = ['blur(0.8px)', 'blur(3.5px)', 'blur(13px) saturate(1.25)'];
// Shard heights as a share of the band, measured from the outer (bar) edge:
// whisper 45% starting at 55%, body 80%, deep 55%.
const SHARES = [0.45, 0.8, 0.55];
const WHISPER_START = 0.55;

async function measure(page, screen) {
  return page.evaluate(({ container, first, last }) => {
    const rect = (selector) => {
      const el = document.querySelector(selector);
      return el ? el.getBoundingClientRect() : null;
    };
    const topBand = rect('.edge-glass--top');
    const bottomBand = rect('.edge-glass--bottom');
    const box = document.querySelector(container);
    if (!topBand || !bottomBand || !box) return null;
    const firstBox = rect(first);
    const lastBox = rect(last);

    return {
      topBandHeight: topBand.height,
      topBandBottom: topBand.bottom,
      bottomBandHeight: bottomBand.height,
      bottomBandTop: bottomBand.top,
      firstContentTop: firstBox ? firstBox.top : null,
      lastContentBottom: lastBox ? lastBox.bottom : null,
      scrolls: box.scrollHeight > box.clientHeight + 1,
      viewportBottom: window.innerHeight
    };
  }, screen);
}

for (const testCase of CASES) {
  for (const screen of SCREENS) {
    const title = screen.glass
      ? 'edge glass stays off resting content: '
      : 'play screens carry no edge glass: ';
    test(title + screen.name + ' at ' + testCase.name, async ({ page }) => {
      await page.setViewportSize(testCase.viewport);
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setSafeAreaInsetsOverride', { insets: testCase.insets });

      await page.goto(screen.path);
      await expect(page.locator(screen.container)).toBeVisible();
      await expect(page.locator('#boot-splash')).toBeHidden();

      // The glass belongs to the hub and the badge collection, the two screens
      // that scroll under the bars. A play screen owns its frame, so nothing
      // sits over a board.
      if (!screen.glass) {
        await expect(page.locator('.edge-glass--top')).toBeHidden();
        await expect(page.locator('.edge-glass--bottom')).toBeHidden();
        return;
      }
      const topBand = page.locator('.edge-glass--top');
      await expect(topBand).toBeVisible();

      // A real blur, in three cross-dissolved backdrop passes: a whisper at the
      // content edge, the band's body, and the deep frost under the system bar.
      // The band itself paints nothing, so an engine without backdrop-filter
      // shows the scrim from the painted path instead of half a ramp.
      await expect(topBand).toHaveCSS('backdrop-filter', 'none');
      expect(await topBand.locator('span').count()).toBe(3);
      const slices = await topBand.locator('span').evaluateAll((elements) =>
        elements.map((element) => {
          const style = getComputedStyle(element);
          return {
            blur: style.webkitBackdropFilter || style.backdropFilter,
            mask: style.maskImage || style.webkitMaskImage,
            height: element.getBoundingClientRect().height
          };
        })
      );
      expect(slices.map((slice) => slice.blur)).toEqual(RADII);
      slices.forEach((slice) => {
        expect(slice.mask).toContain('linear-gradient');
        // Every shard releases through a transparent stop. A mask that ended
        // opaque would cut the neighbour off mid-band, which is the seam.
        expect(slice.mask).toContain('rgba(0, 0, 0, 0)');
        expect(slice.height).toBeGreaterThan(0);
      });

      // The veil is the material, not a decoration: the page colour over the
      // blur, faded toward the content edge, so the bar stays legible over any
      // card. Without it this is a bare blur, which is what reads as a smear.
      const veil = await topBand.evaluate((element) => {
        const style = getComputedStyle(element, '::after');
        return {
          background: style.backgroundColor,
          mask: style.maskImage || style.webkitMaskImage
        };
      });
      expect(veil.background).not.toBe('rgba(0, 0, 0, 0)');
      expect(veil.mask).toContain('linear-gradient');

      // The frost is dithered, so an eight-bit mask ramp cannot band into
      // visible tonal steps across smooth colour.
      const dither = await topBand.evaluate((element) =>
        getComputedStyle(element, '::before').backgroundImage
      );
      expect(dither).toContain('feTurbulence');

      // The shards sit at different depths in the band, not on one edge. The
      // hand-overs are complementary: the deep pass fades across the body,
      // which is already opaque underneath, and the body fades across the
      // whisper, which is already opaque underneath. That is what makes the
      // composite a single variable blur instead of a haze.
      const bandBox = await topBand.boundingBox();
      const bandHeight = bandBox.height;
      slices.forEach((slice) => expect(slice.height).toBeLessThanOrEqual(bandHeight + 0.5));
      const boxes = await topBand.locator('span').evaluateAll((elements) =>
        elements.map((element) => {
          const box = element.getBoundingClientRect();
          return { top: box.top, bottom: box.bottom, height: box.height };
        })
      );
      SHARES.forEach((share, index) => {
        expect(boxes[index].height / bandHeight).toBeCloseTo(share, 1);
      });
      // The deep pass reaches the bar, the whisper reaches the content edge,
      // and the whisper starts while the body still covers its hard top edge.
      expect(boxes[2].top).toBeCloseTo(bandBox.y, 0);
      expect(boxes[0].bottom).toBeCloseTo(bandBox.y + bandHeight, 0);
      expect(boxes[0].top).toBeCloseTo(bandBox.y + bandHeight * WHISPER_START, 0);
      expect(boxes[0].top).toBeLessThan(boxes[1].bottom - 1);
      expect(boxes[2].bottom).toBeLessThan(boxes[1].bottom - 1);

      // Let the screen's entrance animation finish before measuring resting
      // positions: a sliding screen reports its content away from the band
      // until the transform lands.
      await page.evaluate((container) => {
        const el = document.querySelector(container);
        if (el) el.scrollTop = 0;
      }, screen.container);
      await waitForEntrance(page);
      const layout = await measure(page, screen);
      expect(layout).not.toBeNull();

      // The top band is at least as thick as the system bar it sits under.
      expect(layout.topBandHeight).toBeGreaterThanOrEqual(testCase.insets.top);

      expect(layout.bottomBandHeight).toBeGreaterThanOrEqual(testCase.insets.bottom);

      // Nothing resting is blurred: the first resting row starts below the band.
      expect(layout.firstContentTop - layout.topBandBottom).toBeGreaterThanOrEqual(2);

      expect(layout.firstContentTop).not.toBeNull();
      // A screen that scrolls puts content under the band by design; one that
      // fits must keep its last row (the footer) inside the gutter.
      expect(layout.bottomBandTop + layout.bottomBandHeight).toBeCloseTo(layout.viewportBottom, 0);
      if (!layout.scrolls && layout.lastContentBottom !== null) {
        expect(layout.bottomBandTop - layout.lastContentBottom).toBeGreaterThanOrEqual(2);
      }
    });
  }
}

// The band is a ramp, not a pane of glass: strongest at the system bar, thinning
// to nothing at its inner edge, so a row of controls fades under the chrome
// instead of meeting a line. A striped surface is put behind the band and the
// contrast of each band row is read back from a screenshot: washed out at the
// bar, rising monotonically down the band, and back to the stripes' own contrast
// a few pixels below it. Shape only — no absolute level that could be fitted.
test('the band ramps from the system bar to nothing at its inner edge', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 47, bottom: 34, left: 0, right: 0 }
  });
  await page.goto('/');
  await expect(page.locator('.edge-glass--top')).toBeVisible();
  // The launch cover paints over everything; the stripes have to be the
  // backdrop the band filters, not something hidden behind a splash.
  await expect(page.locator('#boot-splash')).toBeHidden();
  await waitForEntrance(page);

  const bandHeight = await page.evaluate(() => {
    // The hub is hidden, not removed: its layout (and the band's backdrop area)
    // stays, and the stripes are the only thing under the band.
    const hub = document.getElementById('hub');
    if (hub) hub.style.visibility = 'hidden';
    const stripes = document.createElement('div');
    // Six pixels on, six off. A finer pattern aliases against the kernels
    // themselves: two-pixel stripes are averaged to nothing by a 3.5px pass and
    // partly rebuilt by a 0.8px one, so the reading can climb back up while the
    // blur grows. The probe has to be coarser than every radius it grades.
    stripes.style.cssText =
      'position:fixed;left:0;right:0;top:0;height:200px;z-index:1;pointer-events:none;' +
      'background:repeating-linear-gradient(90deg,#000 0 6px,#fff 6px 12px);';
    document.body.appendChild(stripes);
    return document.querySelector('.edge-glass--top').getBoundingClientRect().height;
  });
  // Two frames: the stripes are in the DOM, and the band has repainted over
  // them.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );

  const shot = await page.screenshot({ clip: { x: 0, y: 0, width: 390, height: 200 } });
  const { width, height, grey } = pngGrey(shot);
  const contrastAt = (cssY) => {
    const y = Math.round(cssY);
    if (y < 0 || y >= height) return NaN;
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let x = Math.round(width * 0.1); x < Math.round(width * 0.9); x += 1) {
      const value = grey[y * width + x];
      sum += value;
      sumSq += value * value;
      count += 1;
    }
    const mean = sum / count;
    return Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  };

  const crisp = contrastAt(bandHeight + 3);
  expect(crisp).toBeGreaterThan(60);
  const ramp = [0.1, 0.3, 0.5, 0.7, 0.9, 0.98].map((fraction) => contrastAt(bandHeight * fraction));

  // Under the bar the stripes are washed out: blurred and veiled, the way a
  // material is, not merely softened.
  expect(ramp[0]).toBeLessThan(crisp * 0.25);
  // Each step toward the content is at least as sharp as the one above it, so
  // the hand-off between shards never steps backwards into a visible line.
  for (let index = 1; index < ramp.length; index += 1) {
    expect(ramp[index]).toBeGreaterThanOrEqual(ramp[index - 1] - crisp * 0.02);
  }
  // And it has fully let go by the band's inner edge.
  expect(ramp[ramp.length - 1]).toBeGreaterThan(crisp * 0.8);
});

// The bottom band is tuned separately because it is shorter and hangs off the
// navigation bar instead of the status bar. Its shards mirror the top band's
// depths, and the mask direction has to run toward its own edge.
test('the bottom band ramps from the navigation bar to the content', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 47, bottom: 34, left: 0, right: 0 }
  });
  await page.goto('/');
  const band = page.locator('.edge-glass--bottom');
  await expect(band).toBeVisible();
  await expect(page.locator('#boot-splash')).toBeHidden();
  const box = await band.boundingBox();
  const slices = await band.locator('span').evaluateAll((elements) =>
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
        blur: style.webkitBackdropFilter || style.backdropFilter,
        mask: style.maskImage || style.webkitMaskImage
      };
    })
  );

  expect(slices.map((slice) => slice.blur)).toEqual(RADII);
  slices.forEach((slice) => expect(slice.mask).toContain('rgba(0, 0, 0, 0)'));
  // The whisper starts at the content edge, the deep pass reaches the
  // navigation bar, and each shard keeps the top band's share of the height.
  expect(slices[0].top).toBeCloseTo(box.y, 0);
  expect(slices[2].bottom).toBeCloseTo(box.y + box.height, 0);
  expect(slices[0].height).toBeCloseTo(box.height * SHARES[0], 0);
  expect(slices[1].height).toBeCloseTo(box.height * SHARES[1], 0);
  expect(slices[2].height).toBeCloseTo(box.height * SHARES[2], 0);
  // Mirrored band: the deep pass reaches furthest up from the navigation bar,
  // so its top is below the body's, and both sit inside the whisper's span.
  expect(slices[2].top).toBeGreaterThan(slices[1].top + 1);
  expect(slices[1].top).toBeLessThan(slices[0].bottom - 1);

  // Geometry alone cannot catch an inverted ramp: the mirrored band would
  // still place its shards correctly with every mask facing the wrong way. So
  // read the contrast back from a striped surface behind the band, the same
  // way the top band is graded.
  const bandTop = await page.evaluate(() => {
    const hub = document.getElementById('hub');
    if (hub) hub.style.visibility = 'hidden';
    const stripes = document.createElement('div');
    stripes.style.cssText =
      'position:fixed;left:0;right:0;bottom:0;height:200px;z-index:1;pointer-events:none;' +
      'background:repeating-linear-gradient(90deg,#000 0 6px,#fff 6px 12px);';
    document.body.appendChild(stripes);
    const box = document.querySelector('.edge-glass--bottom').getBoundingClientRect();
    return { top: box.top, height: box.height, viewport: window.innerHeight };
  });
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
  );
  const shot = await page.screenshot({ clip: { x: 0, y: 644, width: 390, height: 200 } });
  const { width, height, grey } = pngGrey(shot);
  const contrastAt = (cssY) => {
    const y = Math.round(cssY - 644);
    if (y < 0 || y >= height) return NaN;
    let sum = 0;
    let sumSq = 0;
    let count = 0;
    for (let x = Math.round(width * 0.1); x < Math.round(width * 0.9); x += 1) {
      const value = grey[y * width + x];
      sum += value;
      sumSq += value * value;
      count += 1;
    }
    const mean = sum / count;
    return Math.sqrt(Math.max(0, sumSq / count - mean * mean));
  };

  const crisp = contrastAt(bandTop.top - 3);
  expect(crisp).toBeGreaterThan(60);
  // 0 is the navigation bar, 1 the content edge above it.
  const ramp = [0.02, 0.3, 0.5, 0.7, 0.9, 0.98].map((fraction) =>
    contrastAt(bandTop.viewport - fraction * bandTop.height)
  );
  expect(ramp[0]).toBeLessThan(crisp * 0.25);
  for (let index = 1; index < ramp.length; index += 1) {
    expect(ramp[index]).toBeGreaterThanOrEqual(ramp[index - 1] - crisp * 0.02);
  }
  expect(ramp[ramp.length - 1]).toBeGreaterThan(crisp * 0.8);
});

// The standalone legal page shares the app's stylesheet instead of carrying a
// second implementation. The GPL is kept behind a native disclosure so the page
// opens on the licenses that are actually short enough to scan.
test('the legal page uses the shared glass and keeps the GPL collapsible', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { top: 47, bottom: 34, left: 0, right: 0 }
  });

  await page.goto('/licenses.html');
  const details = page.locator('#gpl-text');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(page.locator('.edge-glass--top')).toBeVisible();
  await expect(page.locator('.edge-glass--top > span').first()).toHaveCSS('backdrop-filter', 'blur(0.8px)');
  // Each band feathers toward its own edge: 0% of every mask is the system bar,
  // so the bottom band's gradient runs the opposite way to the top band's.
  // Reusing the top band's direction left the navigation bar sharp and peaked
  // the blur mid-band.
  const direction = await page.locator('.edge-glass--bottom').evaluate((el) =>
    getComputedStyle(el).getPropertyValue('--edge-direction').trim()
  );
  expect(direction).toBe('to top');

  // The bands are fixed to the page, not left at their static position after
  // the content. Scroll first so a missing `top: 0` cannot pass at rest.
  await page.evaluate(() => window.scrollTo(0, 520));
  const topBand = await page.locator('.edge-glass--top').boundingBox();
  const bottomBand = await page.locator('.edge-glass--bottom').boundingBox();
  expect(topBand?.y).toBe(0);
  expect(Math.round((bottomBand?.y ?? 0) + (bottomBand?.height ?? 0))).toBe(844);

  await details.locator('summary').click();
  await expect(details).toHaveAttribute('open', '');
  await expect(details.locator('pre')).toContainText('GNU GENERAL PUBLIC LICENSE');
});

// The legal page is a separate document, so it resolves the app's saved
// settings itself. Reading only the OS queries left it light and animated
// while the app it belongs to was dark and calm.
test('the legal page follows the saved theme, motion and language', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('merge2048.theme', 'dark');
    localStorage.setItem('sixfold.settings.v1', JSON.stringify({ motion: 'reduced' }));
    localStorage.setItem('sixfold.locale.v1', 'ar');
    localStorage.setItem('sixfold.locale.explicit.v1', '1');
  });
  // The device says light and full motion; the saved settings still win.
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await page.goto('/licenses.html');

  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).toHaveAttribute('data-motion', 'reduced');
  await expect(html).toHaveAttribute('lang', 'ar');
  await expect(html).toHaveAttribute('dir', 'rtl');
  // This page resolves its own language, so ask its catalogue for the copy. A
  // missing entry falls back to the English key, and the guard catches that.
  const copy = await page.evaluate(() => {
    const t = window.SixfoldI18n.t;
    return { licences: t('Licenses'), back: t('Back to Sixfold') };
  });
  expect(copy.licences, 'the legal heading is translated').not.toBe('Licenses');
  expect(copy.back, 'the back link is translated').not.toBe('Back to Sixfold');
  await expect(page.locator('h1')).toHaveText(copy.licences);
  await expect(page.locator('.bar a').first()).toContainText(copy.back);
  // The canonical terms stay in English inside their disclosure.
  await expect(page.locator('#gpl-text pre')).toContainText('GNU GENERAL PUBLIC LICENSE');

  // The palette is a setting of its own, and the app tints its page and panels
  // with it. This page is a separate document, so it tints its own copy;
  // without that a reader on Berry saw the app's surfaces everywhere except
  // here, which stayed on the neutral page colour.
  // In the light appearance: the dark page is nearly neutral, so its own hue
  // shift rounds back to the same hex in either setting.
  await page.evaluate(() => {
    localStorage.setItem('merge2048.theme', 'light');
    localStorage.removeItem('merge2048.palette');
  });
  await page.goto('/licenses.html');
  const neutral = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--page').trim()
  );
  await page.evaluate(() => localStorage.setItem('merge2048.palette', 'berry'));
  await page.goto('/licenses.html');
  const tinted = await page.evaluate(() => ({
    page: getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
    panel: getComputedStyle(document.documentElement).getPropertyValue('--panel').trim(),
    chrome: document.querySelector('meta[name="theme-color"]').getAttribute('content')
  }));
  expect(tinted.page).not.toBe(neutral);
  expect(tinted.panel).not.toBe(neutral);
  // The status bar follows the page, as it does in the app.
  expect(tinted.chrome).toBe(tinted.page);

  // Custom and wallpaper are the two appearances that are chosen rather than
  // picked from the fixed ramps; the standalone page has to resolve both.
  await page.evaluate(() => {
    localStorage.setItem('merge2048.palette', 'custom');
    localStorage.setItem('merge2048.palette.custom', '#3366cc');
  });
  await page.reload();
  const custom = await page.evaluate(() => ({
    page: getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
    chrome: document.querySelector('meta[name="theme-color"]').getAttribute('content')
  }));
  expect(custom.page).not.toBe(neutral);
  expect(custom.chrome).toBe(custom.page);

  await page.evaluate(() => {
    localStorage.setItem('merge2048.palette', 'wallpaper');
    localStorage.setItem('merge2048.palette.wallpaper', '#0a7d57');
    localStorage.setItem('merge2048.palette.wallpaper.colors', JSON.stringify(['#0a7d57', '#b23a48']));
  });
  await page.reload();
  const wallpaper = await page.evaluate(() => ({
    page: getComputedStyle(document.documentElement).getPropertyValue('--page').trim(),
    chrome: document.querySelector('meta[name="theme-color"]').getAttribute('content')
  }));
  expect(wallpaper.page).not.toBe(custom.page);
  expect(wallpaper.chrome).toBe(wallpaper.page);
});

// Custom and Wallpaper are resolved at runtime from a seed. The legal page
// rebuilds the same tint from the same base panel, so its page and panel have
// to land on the app's exact colours, not merely on a colour that changed.
test('the legal page paints the app’s own surfaces for custom and wallpaper', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/licenses.html');
  const read = () => page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    return {
      page: style.getPropertyValue('--page').trim(),
      panel: style.getPropertyValue('--panel').trim()
    };
  });

  for (const theme of ['light', 'dark']) {
    for (const palette of ['custom', 'wallpaper']) {
      await page.evaluate(({ theme, palette }) => {
        localStorage.setItem('merge2048.theme', theme);
        localStorage.setItem('merge2048.palette', palette);
        localStorage.setItem('merge2048.palette.custom', '#3f8f5f');
        localStorage.setItem('merge2048.palette.wallpaper', '#8a3ff0');
        localStorage.setItem('merge2048.palette.wallpaper.colors', JSON.stringify(['#8a3ff0', '#3f8f5f']));
      }, { theme, palette });

      await page.goto('/');
      await expect(page.locator('#boot-splash')).toBeHidden();
      const app = await read();
      await page.goto('/licenses.html');
      const legal = await read();

      expect(legal.page, theme + ' / ' + palette + ' page').toBe(app.page);
      expect(legal.panel, theme + ' / ' + palette + ' panel').toBe(app.panel);
    }
  }
});

// Merge is a play screen too, including its full-bleed desktop grid.
test('the Merge board carries no edge glass', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.goto('/#merge');
  await expect(page.locator('main.app')).toBeVisible();
  await expect(page.locator('.edge-glass--top')).toBeHidden();
  await expect(page.locator('.edge-glass--bottom')).toBeHidden();
});

// The page follows the device while the app is set to System, so a scheme
// change under an open legal page has to repaint it, not wait for a reload.
test('the legal page follows a live scheme change', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.addInitScript(() => localStorage.removeItem('merge2048.theme'));
  await page.goto('/licenses.html');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--page').trim())).toBe('#1a1918');
  expect(await page.evaluate(() => document.querySelector('meta[name="theme-color"]').getAttribute('content'))).toBe('#1a1918');
});
