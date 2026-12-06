const { test, expect } = require('@playwright/test');
const {
  LANGUAGE_NAMES,
  LOCALES,
  expectNoClippedText,
  recordTransient,
  readTransient,
  waitForTransient
} = require('./helpers');

const WHATS_NEW_ITEMS = [
  'Infinite Tic Tac Toe: three marks each — your fourth pushes the oldest off the board.',
  'Tic Tac Toe levels that answer back: easy blocks, sharp builds forks, perfect varies its good moves.',
  'Your badges page counts every round you play, not only the daily ones.',
  'Arrange the hub: hold a cover and drag it, and the six stay where you put them.',
  'Hub edges are properly blurred again, with a soft ramp instead of a hard band.',
  'A full-bleed Android icon, so the launcher mask no longer squashes the mark.',
  'Water Sort: smooth GPU pours, a cork on every full tube, and all four bands on older Android WebViews.',
  'Two ways to play: the installable web app and the direct Android APK — both on 6.1.'
];

test.describe('What’s New 6.1', () => {
  for (const locale of LOCALES) {
    test(LANGUAGE_NAMES[locale] + ' translations and 320px layout', async ({ page }) => {
      await page.addInitScript(({ locale }) => {
        localStorage.setItem('sixfold.locale.v1', locale);
        localStorage.removeItem('sixfold.whats-new.dismissed');
      }, { locale });
      await page.goto('/');
      await page.waitForFunction((locale) => document.documentElement.lang === locale && window.SixfoldI18n, locale);

      const panel = page.locator('#whats-new');
      await expect(panel).toBeVisible();
      const rendered = await panel.locator('.whats-new-list li').evaluateAll((items) => items.map((item) => item.textContent.trim()));
      const expected = await page.evaluate((keys) => keys.map((key) => window.SixfoldI18n.t(key)), WHATS_NEW_ITEMS);
      expect(rendered).toEqual(expected);

      const heading = (await panel.locator('.whats-new-label').textContent()).trim();
      const expectedHeading = await page.evaluate(() => {
        const i18n = window.SixfoldI18n;
        return i18n.number(i18n.t('What’s new in 6.1'));
      });
      expect(heading).toBe(expectedHeading);

      if (locale !== 'en') {
        expect(heading, locale + ' heading').not.toBe('What’s new in 6.1');
        expected.forEach((text, index) => {
          expect(text, locale + ' item ' + (index + 1)).not.toBe(WHATS_NEW_ITEMS[index]);
        });
      }

      // First visit stays a one-line release note: the collection is visible
      // before the reader asks for the changelog. Opening it reveals the list.
      const details = panel.locator('.whats-new-details');
      expect(await details.getAttribute('open'), locale + ' starts collapsed').toBeNull();
      await expect(panel.locator('.whats-new-list')).toBeHidden();
      const collapsedHeight = await panel.evaluate((element) => Math.round(element.getBoundingClientRect().height));
      expect(collapsedHeight, locale + ' collapsed panel height').toBeLessThanOrEqual(64);

      await details.locator('summary').click();
      await expect(details).toHaveAttribute('open', '');
      await expect(panel.locator('.whats-new-list')).toBeVisible();

      await page.setViewportSize({ width: 320, height: 720 });
      await expectNoClippedText(page, LANGUAGE_NAMES[locale] + ' What’s New at 320px', '#whats-new');

      if (locale === 'ar') {
        await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
        const direction = await panel.evaluate((element) => getComputedStyle(element).direction);
        expect(direction, 'Arabic What’s New direction').toBe('rtl');
        const width = await panel.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
        expect(width.scrollWidth, 'Arabic What’s New must not overflow').toBeLessThanOrEqual(width.clientWidth + 1);
      }
    });
  }
});

test('a dismissal saved under the beta key still shows the corrected note', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => {
    localStorage.setItem('sixfold.whats-new.dismissed', '6.1');
  });
  await page.goto('/');
  const panel = page.locator('#whats-new');
  await expect(panel).toBeVisible();
  await expect(panel).toHaveAttribute('data-version', '6.1.0');
  await panel.locator('.whats-new-details summary').click();
  await expect(panel.locator('.whats-new-list')).toContainText(
    'Arrange the hub: hold a cover and drag it, and the six stay where you put them.'
  );
});

test('dismissing the card fades it in place before hiding it', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.removeItem('sixfold.whats-new.dismissed');
  });
  await page.goto('/');
  const panel = page.locator('#whats-new');
  await expect(panel).toBeVisible();
  // Keep Playwright's click from scrolling the hub between the measurement
  // and the dismissal.
  await panel.scrollIntoViewIfNeeded();
  const before = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { height: rect.height, top: rect.top };
  });
  expect(before.height).toBeGreaterThan(20);

  // Tap, sample and place the exit in one task: the 160 ms fade is shorter than
  // a loaded protocol round-trip, and waiting a fixed few milliseconds for the
  // first painted frame is not something a busy machine promises either. The
  // exit is read as an animation and seeked to its middle, so the mid-flight
  // opacity comes from the style the card is painted with rather than from how
  // long this machine took to get there.
  const exit = await page.evaluate(() => {
    const element = document.getElementById('whats-new');
    document.getElementById('whats-new-close').click();
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const during = {
      leaving: element.classList.contains('is-leaving'),
      hidden: element.hidden,
      height: rect.height,
      top: rect.top,
      transition: style.transitionProperty
    };
    const fade = element.getAnimations()
      .find((animation) => animation.transitionProperty === 'opacity');
    let mid = null;
    if (fade) {
      fade.pause();
      fade.currentTime = 80;
      mid = {
        duration: fade.effect.getTiming().duration,
        opacity: Number(getComputedStyle(element).opacity)
      };
      fade.play();
    }
    return { during, mid };
  });
  const { during } = exit;
  expect(during.leaving, 'the card enters its exit state').toBe(true);
  expect(during.hidden, 'the card stays mounted while it fades').toBe(false);
  expect(during.top, 'the card does not detach from its place').toBeCloseTo(before.top, 0);
  expect(during.height, 'the card does not animate its height').toBeCloseTo(before.height, 0);
  expect(during.transition).toContain('opacity');
  expect(during.transition).toContain('transform');
  expect(during.transition).not.toContain('height');
  expect(during.transition).not.toContain('margin');
  await expect(page.locator('.whats-new-ghost')).toHaveCount(0);

  expect(exit.mid, 'the exit runs as an opacity fade').not.toBeNull();
  expect(exit.mid.duration, 'the exit fade is the 160 ms one').toBe(160);
  expect(exit.mid.opacity, 'mid-exit the card is part faded, not cut').toBeGreaterThan(0.2);
  expect(exit.mid.opacity, 'mid-exit the card is part faded, not cut').toBeLessThan(0.95);
  await expect(panel).toBeHidden({ timeout: 1500 });
  await expect.poll(() => page.evaluate(() => {
    const hero = document.querySelector('.home-hero');
    return {
      transform: getComputedStyle(hero).transform,
      inlineTransform: hero.style.transform,
      inlineWillChange: hero.style.willChange
    };
  })).toEqual({ transform: 'none', inlineTransform: '', inlineWillChange: '' });
  await expect.poll(() => page.evaluate(() => localStorage.getItem('sixfold.whats-new.dismissed'))).not.toBeNull();
});

test('the list reveal replays after the note is closed and opened again', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    localStorage.removeItem('sixfold.whats-new.dismissed');
  });
  await page.goto('/');
  const panel = page.locator('#whats-new');
  const details = panel.locator('.whats-new-details');
  await expect(panel).toBeVisible();

  // The reveal is 240ms and runs once per opening, so a poll for a running
  // animation can start after it has finished and then never recover. Count the
  // starts where they land: animationstart runs while the stagger is on, and
  // only a start inside the opening details is one the opening armed.
  await recordTransient(page, 'reveal', {
    animation: 'whats-new-item',
    scope: '.whats-new-details.is-opening'
  });
  const reveals = async () => (await readTransient(page, 'reveal')).count;

  await details.locator('summary').click();
  await expect(details).toHaveAttribute('open', '');
  await waitForTransient(page, 'reveal');
  const firstOpen = await reveals();
  expect(firstOpen, 'the first opening staggers the list').toBeGreaterThan(0);

  await details.locator('summary').click();
  await expect(details).not.toHaveAttribute('open', '');
  await details.locator('summary').click();
  await expect(details).toHaveAttribute('open', '');
  await waitForTransient(page, 'reveal', { above: firstOpen });
  expect(await reveals(), 'the second opening staggers the list again').toBeGreaterThan(firstOpen);
});
