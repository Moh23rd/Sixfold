# Sixfold

![Sixfold — six games. No filler.](og-image.png)

**v7.0** · six games, an arrangeable hub, a daily challenge, the Daily
Gauntlet, a local profile and a native Android shell — all on this device.

Six calm puzzle games in one installable, offline web app. No accounts, no ads,
no tracking — and the interface runs in twelve languages.

## Get Sixfold

- **Browser** — [moh23rd.github.io/Sixfold](https://moh23rd.github.io/Sixfold/).
  Installable from the page, and offline after the first visit.
- **Android** — a direct-install APK from the same tree, with Android's own
  splash screen, edge-to-edge bars and back gesture. No store account, review
  or cut. Build and signing notes are in [docs/ANDROID.md](docs/ANDROID.md).

Both routes carry every game and the same local saves, daily challenge, Daily
Gauntlet, streaks, badges, profile, appearance and settings.

## Games

- **Merge** — 2048 on a 4 × 4 board, with 3 × 3 and 5 × 5 variants.
- **Sudoku** — 9 × 9 in four difficulties, with notes, hints, undo and saved times.
- **Tic Tac Toe** — two players, three computer levels (Easy, Sharp and Perfect)
  and an Infinite mode where the fourth mark pushes the oldest off.
- **Minesweeper** — beginner, intermediate and expert fields with flags and chording.
- **Water Sort** — eight fixed levels, poured on one canvas; a cork seals a full tube.
- **Fruit Merge** — a Suika-style drop-and-merge board with eleven shaded 3D fruits.

Every game saves its board, score and progress on the device. The daily challenge,
Daily Gauntlet, profile, streaks, badges and Wordle (the hidden seventh game)
all work offline too.

## Run it locally

```sh
npm ci
python3 -m http.server 8000 --bind 127.0.0.1   # then open http://127.0.0.1:8000
```

Serve over loopback: the service worker, offline cache and install prompt need a
real origin. To preview uncommitted work without publishing it, `./scripts/beta.sh`
builds a marked copy in `beta-build/` and serves it on `127.0.0.1:4173`.

## Checks

```sh
npm test                  # Playwright: layout, games, accessibility, offline cache
npm run test:i18n         # catalogs and locale coverage
npm run test:webview-floor # ES2018 and Chromium 60 API floor
npm run audit:wordle      # dictionary provenance and policy
npm run test:death-report # Android launch death report, from recorded buffers
npm run test:reattach    # Android attach retry, without an emulator
npm run assets:icons:check # static launcher art and its pixel snapshots
npm run assets:manifest:check # shell content hashes
npm run test:shell-pins   # a shell file may not change without its ?v= pin
npm run test:shell-pins:fixture # the guard itself, against a throwaway repo
npm run test:cache-budget # shell bytes by asset class
npm run preflight         # the static shell guards, in one pass
npm run hooks:install     # run preflight automatically before every push
```

The Android shell lives in `android/`; build and distribution notes are in
[docs/ANDROID.md](docs/ANDROID.md). Reproducible font, iOS launch image,
launcher-art and adaptive-icon builds are in [docs/ASSETS.md](docs/ASSETS.md).
[docs/](docs/) also holds the Wordle audit, the source manifest and the
release history.

## Layout

GitHub Pages serves the repository root, and the APK copies the same files, so
the entry files stay there. Everything else sits in the folder that says what
it is.

```text
index.html, licenses.html   hub, game screens and the licence page
sw.js                       offline shell and cache
manifest*.webmanifest       install metadata, cream and dark
og-image.png                link preview and README banner
LICENSE                     GPL text, also cached for offline reading
asset-manifest.json         shell content hashes
capacitor.config.json       native shell configuration
package.json, package-lock.json   scripts and pinned tool versions
playwright.config.js        browser test entry
AGENTS.md                   animation and publication rules
css/                        one stylesheet per surface: shell, hub, games, polish
js/                         one script per game plus theme, sharing, daily, i18n glue
i18n/                       interface catalogs, one file per language
wordle-locales/             Wordle dictionaries, one pack per language
fonts/, icons/, splash/     bundled type, launcher art, boot and launch images
assets/                     icon master art and its pixel snapshots
docs/                       platform notes, release history, Wordle audit
tests/                      Playwright coverage and visual baselines
scripts/                    build, audit and guard scripts
android/                    Capacitor Android project
```

The release history is [docs/CHANGELOG.md](docs/CHANGELOG.md): no page or APK
build loads it, so it lives with the other notes. The root holds only files
that Pages, npm, Playwright, Capacitor or the offline shell open by path.

Published with GitHub Pages from the `main` branch root. No build step.

## Licence and credits

Game code is [GNU GPL v3.0](LICENSE) (`GPL-3.0-only`). Google Sans Flex ships
under the [SIL Open Font License 1.1](fonts/OFL.txt). Full attributions are on
[licenses.html](licenses.html).

Wordle dictionaries are adapted from **Wordle Global**, **wordfreq**, **Wordle JP**
and **Wordle Kannada**; revisions and hashes are pinned in
[docs/WORDLE-SOURCES.json](docs/WORDLE-SOURCES.json). Release history is in
[docs/CHANGELOG.md](docs/CHANGELOG.md).

Questions or bug reports: [open an issue](https://github.com/Moh23rd/Sixfold/issues/new/choose).
