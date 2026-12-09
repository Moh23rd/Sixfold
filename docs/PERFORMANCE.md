# Performance

Sixfold runs as a plain HTML/CSS/JS shell inside an Android WebView and as an
installed web app, usually on mid-range phones. `AGENTS.md` is the animation
contract; this page says how the contract and the storage budgets are enforced,
and how to measure a change.

## Motion and compositing

- Motion uses `transform` and `opacity`. The appearance cross-fade is the one
  exception: it transitions colour properties for 160 ms on the `[data-fade]`
  surfaces, held for a single switch. A transition on `top`, `width`, `margin`
  or `padding` runs layout on every frame.
- `will-change` is attached while an element moves and removed when it stops.
  The promoted surfaces are the cover tilt, the closing sheet card, the What's
  New glide and exit, the theme cross-fade and the overscroll stretch.
  `tests/compositor.spec.js` samples the active screen at rest: it reads
  `will-change`, the computed transform (`matrix3d` once a 3D transform
  promotes a layer), the declared inline transform and the stylesheet rules
  that match, because Chromium flattens `translateZ(0)` to a 2D matrix. A flat
  `translate3d(x, y, 0)` is how Merge positions its tiles, so the audit treats
  it as positioning; a `translateZ`, a depth-bearing transform or a
  `will-change` still set at rest fails.
- Controls move in 150–250 ms and larger surfaces in 250–350 ms on ease-out
  curves. The Motion setting gates the decorative motion, and script-driven
  motion honours `prefers-reduced-motion`.

## Canvases and frame loops

- Water Sort draws every tube, the liquid, the tilt, the stream and the
  droplets on one board canvas, and copies still glasses back as pixels.
- Fruit Merge paints each of the eleven fruit once into an offscreen sprite and
  blits it, with board DPR capped at 2.
- Frame loops stop at rest and restart on input: Water Sort when a pour
  settles, Fruit Merge when no fruit moves and no merge effect plays.
- `tests/visual.spec.js` keeps small screenshot baselines of the hub fruit art
  and both boards, so a lost gradient, stem or tube shows up as a diff.

## Cache budgets

`npm run test:cache-budget` splits the raw shell into documents, stylesheet,
script, catalog, icon and font classes. The class ceilings live in
`scripts/check-cache-budgets.mjs` and add up to the whole-shell total, so every
class's room comes out of the same 1608 KiB.

The twelve-locale installed footprint is measured by
`tests/cache-footprint.spec.js` and compared with
`scripts/locale-cache-baseline.json`. Drift fails above the larger of 24 KiB or
1.5% and names the class and largest file that grew. An intentional increase is
a reviewed baseline committed with the change that needs it; see
`docs/ASSETS.md`, "Cache footprint baselines".

## Measuring a change

Frame intervals are the wrong metric in headless Chromium: a canvas board and a
DOM board both hold 60 Hz. Trace the page with the DevTools timeline categories
and compare against the commit before the change:

- `EvaluateScript` per file at boot — the one-time cost of a larger script;
- `RunTask`, `FunctionCall` and `ScriptDuration` over one interaction — the
  per-frame cost while a loop runs;
- `Layout`, `UpdateLayoutTree` and `Paint` over the same window — the work the
  change moved elsewhere.

Against the pre-canvas board, a Water Sort pour adds about 24 ms of script and
11–13 ms of main-thread time across a ~700 ms pour (~0.6 ms per frame), Fruit
Merge is unchanged within noise, and `games.js` evaluation at boot grows by
about 15 ms once. No frame-time threshold is pinned in CI yet; it should come
from a device trace, not from desktop headless numbers.
