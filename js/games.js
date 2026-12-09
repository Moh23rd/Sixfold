/* The game collection shell. Merge keeps its own screen; the other games
   are self-contained, offline-first modules on the same page. */
(function () {
  'use strict';

  function localize(value) {
    return window.SixfoldI18n ? window.SixfoldI18n.t(value) : value;
  }

  function isNativeShell() {
    return Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  }

  const $ = function (id) { return document.getElementById(id); };
  const $$ = function (selector) { return Array.from(document.querySelectorAll(selector)); };

  function shareAccent(hex) {
    return window.MergeTheme && window.MergeTheme.colour ? window.MergeTheme.colour(hex) : hex;
  }
  const body = document.body;
  const app = document.querySelector('.app');
  const hub = $('hub');
  const screens = {
    water: $('water'),
    sudoku: $('sudoku'),
    fruit: $('fruit'),
    ttt: $('ttt'),
    mines: $('mines'),
    wordle: $('wordle'),
    badges: $('badges')
  };
  const cards = $$('[data-game]');
  const backButtons = $$('[data-back]');

  if (!app || !hub || !screens.water || !screens.sudoku || !screens.fruit || !screens.ttt || !screens.mines || !screens.wordle || !screens.badges) return;

  function load(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return fallback;
      return JSON.parse(raw);
    } catch (err) {
      return fallback;
    }
  }

  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      /* storage blocked — the current session still works */
    }
  }

  function shuffle(values, rng) {
    const random = rng || Math.random;
    for (let i = values.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      const temp = values[i];
      values[i] = values[j];
      values[j] = temp;
    }
    return values;
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  const FONT = '"Google Sans Flex", ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif';

  /* ---------- saving results ---------- */

  // Results are saved, never handed to a native share sheet: the Android shell
  // files the PNG into the photo gallery and a browser downloads it instead.
  let toastTimer = 0;

  function toast(message) {
    const el = $('toast');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('is-on');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      el.classList.remove('is-on');
      window.setTimeout(function () {
        if (!el.classList.contains('is-on')) el.hidden = true;
      }, 220);
    }, 2300);
  }

  // The button that asked for the save answers the tap itself: a pressed shape
  // lands with the tap, then a check confirms the gallery write. A result card
  // passes no source, so the focused control is the button that was tapped.
  function shareButton(source) {
    if (source && source.closest) {
      const direct = source.closest('.hub-share, .result-share, .daily-share, .overlay-save');
      if (direct) return direct;
    }
    const active = document.activeElement;
    return active && active.closest
      ? active.closest('.hub-share, .result-share, .daily-share, .overlay-save')
      : null;
  }

  const SAVE_CONFIRM_MS = 1500;
  const saveTimers = new WeakMap();

  function saveState(button, state, hold) {
    if (!button) return;
    const pending = saveTimers.get(button);
    if (pending) {
      window.clearTimeout(pending);
      saveTimers.delete(button);
    }
    if (state) button.dataset.save = state;
    else delete button.dataset.save;
    if (state === 'busy') button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
    if (!hold) return;
    saveTimers.set(button, window.setTimeout(function () {
      saveTimers.delete(button);
      if (!button.isConnected) return;
      delete button.dataset.save;
      button.removeAttribute('aria-busy');
    }, hold));
  }

  async function saveCard(data, source) {
    const button = shareButton(source);
    saveState(button, 'busy');
    if (button && window.MergeHaptics && window.MergeHaptics.tap) window.MergeHaptics.tap();
    let file = null;
    try {
      // The async path waits for the card's launcher mark to decode, so a save
      // that lands on the first frame still carries the app's own artwork.
      if (window.MergeShareCard && window.MergeShareCard.file) {
        file = await window.MergeShareCard.file(data);
      }
    } catch (err) {
      file = null;
    }
    if (!file || !window.MergeShareCard || !window.MergeShareCard.save) {
      saveState(button, 'error', SAVE_CONFIRM_MS);
      toast(localize('Couldn’t save the image.'));
      return;
    }
    // The card is built, so the confirmation does not wait for the gallery
    // write. A native save can take a second on a large card; a failure takes
    // the check back down and replaces the message.
    const success = isNativeShell() ? 'Saved to your gallery.' : 'Image downloaded.';
    saveState(button, 'done', SAVE_CONFIRM_MS);
    toast(localize(success));
    window.MergeShareCard.save(file).then(function (saved) {
      if (saved) return;
      saveState(button, 'error', SAVE_CONFIRM_MS);
      toast(localize('Couldn’t save the image.'));
    }).catch(function () {
      saveState(button, 'error', SAVE_CONFIRM_MS);
      toast(localize('Couldn’t save the image.'));
    });
  }

  // Every game keeps calling MergeShare.result; it now writes the card to the
  // gallery instead of opening the share sheet.
  function shareResult(title, text, data, source) {
    saveCard(data, source);
  }

  function shareAppData() {
    let summary = null;
    try {
      if (window.SixfoldDaily && window.SixfoldDaily.badgeSummary) {
        summary = window.SixfoldDaily.badgeSummary();
      }
    } catch (err) {}
    const badge = summary && summary.earned
      ? { days: summary.earned.days, color: summary.earned.color }
      : summary && summary.weekly
        ? { days: 6, color: '#8bbd54', unit: 'GAMES / WEEK' }
        : null;
    return { app: true, file: 'sixfold-collection', title: 'Sixfold', badge: badge };
  }

  function shareApp(source) {
    saveCard(shareAppData(), source);
  }

  function shareDaily(source) {
    if (!window.SixfoldDaily || !window.SixfoldDaily.shareData) return;
    saveCard(window.SixfoldDaily.shareData(), source);
  }

  window.MergeShare = {
    result: shareResult,
    app: shareApp,
    daily: shareDaily,
    save: saveCard,
    toast: toast
  };

  /* ---------- what's new ---------- */

  // A compact, per-release note. The stored version is the one the reader has
  // already dismissed, so the next release automatically brings a fresh note.
  (function whatsNew() {
    const panel = $('whats-new');
    if (!panel) return;
    const KEY = 'sixfold.whats-new.dismissed';
    const version = panel.dataset.version;
    if (!version) return;
    let dismissed = null;
    try { dismissed = localStorage.getItem(KEY); } catch (err) {}
    if (dismissed === version) return;
    panel.hidden = false;
    // The card enters as one object: a short lift and fade, never a per-word
    // reveal. The class is removed on the animation's own end, so no
    // compositor layer outlives the motion.
    panel.classList.add('is-entering');
    panel.addEventListener('animationend', function (event) {
      if (event.target === panel) panel.classList.remove('is-entering');
    });

    const details = panel.querySelector('.whats-new-details');
    const list = panel.querySelector('.whats-new-list');
    let belowFrom = 0;
    let measured = false;
    let gliding = 0;
    let opening = false;

    /* Only the siblings that are on screen need the glide; promoting every
       section below the fold would cost layers for motion nobody can see. */
    function visibleFollowing() {
      const visible = [];
      let node = panel.nextElementSibling;
      while (node) {
        const rect = node.getBoundingClientRect();
        if (rect.top < window.innerHeight && rect.bottom > 0) visible.push(node);
        node = node.nextElementSibling;
      }
      return visible;
    }

    /* The note sits above the hub, so its extra height moves every section
       below it. Measuring the first sibling before the state change lets that
       content start where it was and glide into place, instead of the page
       jumping while the list unfolds. */
    function glideBelow(fromTop) {
      if (!fromTop || reducedMotion()) return;
      const first = panel.nextElementSibling;
      if (!first) return;
      const shift = first.getBoundingClientRect().top - fromTop;
      if (!shift) return;
      const following = visibleFollowing();
      if (!following.length) return;
      gliding += 1;
      const token = gliding;
      following.forEach(function (el) {
        el.style.transition = 'none';
        el.style.transform = 'translateY(' + (-shift) + 'px)';
        el.style.willChange = 'transform';
      });
      // Commit the from-position before the release transition is armed.
      void first.offsetHeight;
      window.requestAnimationFrame(function () {
        following.forEach(function (el) {
          el.style.transition = 'transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)';
          el.style.transform = 'translateY(0)';
        });
      });
      window.setTimeout(function () {
        if (token !== gliding) return;
        following.forEach(function (el) {
          el.style.transition = '';
          el.style.transform = '';
          el.style.willChange = '';
        });
      }, 240);
    }

    function armOpen() {
      details.classList.remove('is-opening');
      // Re-adding the class restarts the whole-list fade on a second opening.
      void details.offsetWidth;
      details.classList.add('is-opening');
      opening = true;
    }

    if (details) {
      // The summary's click listeners run before its default toggle, so the
      // reveal is armed while the list is still hidden: the first painted
      // frame is already the start of the stagger. Arming it from `toggle`
      // instead painted the full list once and then faded it in.
      details.addEventListener('click', function (event) {
        if (!event.target.closest || !event.target.closest('summary')) return;
        const first = panel.nextElementSibling;
        belowFrom = first ? first.getBoundingClientRect().top : 0;
        measured = true;
        if (!details.open) armOpen();
      });
      details.addEventListener('toggle', function () {
        const fromTop = measured ? belowFrom : 0;
        measured = false;
        if (details.open) {
          if (!opening) armOpen();
        } else {
          details.classList.remove('is-opening');
          opening = false;
        }
        glideBelow(fromTop);
      });
    }

    const close = $('whats-new-close');
    if (close) close.addEventListener('click', function () {
      // Record the dismissal first: a reader who taps and immediately leaves
      // should not see the note again on the next launch.
      try { localStorage.setItem(KEY, version); } catch (err) {}
      if (reducedMotion()) {
        panel.hidden = true;
        return;
      }
      // Fade and lift the card in place, then take it out of the flow. The old
      // fixed ghost let the hub reflow underneath a translucent copy, so the
      // hero title showed through the card while it left. Keeping the real card
      // in the flow during the 200 ms exit avoids that collision and keeps the
      // whole dismissal on opacity and transform.
      panel.style.willChange = 'opacity, transform';
      void panel.offsetWidth;
      panel.classList.add('is-leaving');
      panel.setAttribute('aria-hidden', 'true');
      let closed = false;
      let following = [];
      const finish = function () {
        if (closed) return;
        closed = true;
        // Measure the space the card occupies before hiding it. The layout
        // collapses by this amount; the siblings below are first offset by the
        // same amount with a transform and then released, so the collapse is a
        // compositor glide instead of an instant jump. The card is already
        // faded out, so nothing overlaps while the content moves.
        const anchor = panel.nextElementSibling;
        const before = anchor ? anchor.getBoundingClientRect().top : 0;
        panel.hidden = true;
        panel.classList.remove('is-leaving');
        panel.removeAttribute('aria-hidden');
        panel.style.willChange = '';
        if (!anchor || reducedMotion()) return;
        following = visibleFollowing();
        if (!following.length) return;
        const shift = before - anchor.getBoundingClientRect().top;
        if (!(shift > 0)) return;
        following.forEach(function (el) {
          el.style.transition = 'none';
          el.style.transform = 'translateY(' + shift + 'px)';
          el.style.willChange = 'transform';
        });
        // Commit the from-position before starting the release transition.
        void anchor.offsetHeight;
        window.requestAnimationFrame(function () {
          following.forEach(function (el) {
            el.style.transition = 'transform 180ms cubic-bezier(0.4, 0, 1, 1)';
            el.style.transform = 'translateY(0)';
          });
        });
        window.setTimeout(function () {
          following.forEach(function (el) {
            el.style.transition = '';
            el.style.transform = '';
            el.style.willChange = '';
          });
        }, 220);
      };
      panel.addEventListener('transitionend', function (event) {
        if (event.target === panel && event.propertyName === 'opacity') finish();
      });
      window.setTimeout(finish, 280);
    });
  })();

  /* ---------- first-play coach ---------- */
  // Each coach card advances only when the player takes the action it asks
  // for. It is deliberately small so it can live in the existing status slot.
  const COACH_KEY = 'sixfold.coach.';
  const TUTORIALS = {
    merge: [
      { event: 'move', text: 'Swipe or drag the board to move every tile.' },
      { event: 'move', text: 'Push two matching numbers together to merge them.', test: function (d) { return d.merges > 0; } },
      { event: 'move', text: 'Keep going. A fresh tile appears after every move.', test: function (d) { return d.moves >= 3; } }
    ],
    water: [
      { event: 'select', text: 'Tap a tube to pick up its top colour.' },
      { event: 'pour', text: 'Now tap a second tube to pour it.' },
      { event: 'pour', text: 'Nice. Keep pouring until each tube holds one colour.', test: function (d) { return d.moves >= 2; } }
    ],
    sudoku: [
      { event: 'select', text: 'Tap a cell, then a number from the pad.' },
      { event: 'place', text: 'Every row, column and 3 × 3 box needs 1–9 once.', test: function (d) { return d.placed >= 1; } },
      { event: 'place', text: 'Use Notes for candidates and Hint when you are stuck.', test: function (d) { return d.placed >= 3; } }
    ],
    fruit: [
      { event: 'aim', text: 'Drag across the board to aim the fruit.' },
      { event: 'drop', text: 'Lift your finger to drop it.' },
      { event: 'merge', text: 'Drop a matching fruit on top to make a bigger one.' }
    ],
    ttt: [
      { event: 'xmove', text: 'Tap any square to place your X.' },
      { event: 'reply', text: 'O answers. Look for a line of three.' },
      { event: 'xmove', text: 'Now place your second X. Three in a row wins.', test: function (d) { return d.moves >= 3; } }
    ],
    mines: [
      { event: 'open', text: 'Tap a square to open it. The first tap is always safe.' },
      { event: 'flag', text: 'Switch on Flag and tap a square to mark a mine.' }
    ]
  };
  const coach = { game: null, step: 0, events: [], host: null, el: null };
  let coachEl = null;

  function coachSeen(game) {
    try { return localStorage.getItem(COACH_KEY + game) === '1'; } catch (err) { return false; }
  }

  function markCoachSeen(game) {
    if (!game) return;
    try { localStorage.setItem(COACH_KEY + game, '1'); } catch (err) {}
  }

  function coachHost(game) {
    if (game === 'merge') return document.querySelector('.app .status');
    const root = screens[game];
    return root ? root.querySelector('.play-feedback') : null;
  }

  function hideCoach() {
    if (coach.el && coach.el.parentNode) coach.el.parentNode.removeChild(coach.el);
    if (coach.host) coach.host.classList.remove('has-coach');
    coach.game = null;
    coach.host = null;
    coach.step = 0;
    coach.events = [];
  }

  function buildCoach() {
    const el = document.createElement('div');
    el.className = 'coach';
    // Built at runtime, so it opts into the appearance cross-fade here.
    el.dataset.fade = '';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', localize('Quick tutorial'));
    el.innerHTML = '<span class="coach-step" aria-hidden="true" data-fade></span>' +
      '<p class="coach-text" aria-live="polite"></p>' +
      '<button class="coach-skip" type="button" aria-label="' + localize('Skip tutorial') + '" title="' + localize('Skip tutorial') + '">' + localize('Skip') + '</button>';
    el.querySelector('.coach-skip').addEventListener('click', function () {
      markCoachSeen(coach.game);
      hideCoach();
    });
    return el;
  }

  function showCoachStep() {
    if (!coach.el || !coach.game) return;
    const steps = TUTORIALS[coach.game];
    const step = steps && steps[coach.step];
    if (!step) return;
    coach.el.querySelector('.coach-step').textContent = (coach.step + 1) + '/' + steps.length;
    coach.el.querySelector('.coach-text').textContent = localize(step.text);
    coach.el.classList.remove('coach-in');
    window.requestAnimationFrame(function () {
      if (coach.el) coach.el.classList.add('coach-in');
    });
  }

  function enterCoach(game) {
    if (coach.game === game) return;
    hideCoach();
    if (!TUTORIALS[game] || coachSeen(game)) return;
    const host = coachHost(game);
    if (!host) return;
    if (game === 'merge') {
      const overlay = $('overlay');
      if (overlay && !overlay.hidden) return;
    } else if (host.querySelector('.play-win:not([hidden])')) {
      return;
    }
    if (!coachEl) coachEl = buildCoach();
    coach.game = game;
    coach.host = host;
    coach.step = 0;
    coach.events = [];
    coach.el = coachEl;
    host.insertBefore(coachEl, host.firstChild);
    host.classList.add('has-coach');
    showCoachStep();
  }

  function coachEvent(game, type, detail) {
    if (coach.game !== game) return;
    coach.events.push({ type: type, detail: detail || {} });
    if (coach.events.length > 24) coach.events.shift();
    while (coach.game === game && coach.events.length) {
      const steps = TUTORIALS[game];
      const step = steps[coach.step];
      if (!step) {
        markCoachSeen(game);
        hideCoach();
        return;
      }
      const next = coach.events.shift();
      // Ignore actions that are not part of this step. Keeping an unrelated tap
      // at the front of the queue would block the real action behind it and the
      // card would never finish.
      if (next.type !== step.event) continue;
      if (step.test && !step.test(next.detail)) continue;
      coach.step += 1;
      if (coach.step >= steps.length) {
        markCoachSeen(game);
        hideCoach();
        return;
      }
      showCoachStep();
    }
  }

  function completeCoach(game) {
    if (coach.game !== game) return;
    markCoachSeen(game);
    hideCoach();
  }

  window.MergeCoach = {
    enter: enterCoach,
    event: coachEvent,
    complete: completeCoach
  };

  window.addEventListener('sixfold:merge-move', function (event) {
    coachEvent('merge', 'move', event.detail || {});
  });

  window.addEventListener('sixfold:merge-end', function () {
    completeCoach('merge');
  });

  let current = 'hub';
  let lastGame = 'merge';
  // The die's swing owns navigation for its 430 ms. Without this a card tapped
  // mid-swing opens its game, and the pick then replaces it, so the hub
  // visibly changes screen twice.
  let surpriseRolling = false;
  const games = {};

  /* Every finished round offers the same short pause before the next one
     starts. Three seconds is enough to read the card, win or loss, without
     making the arcade feel slow. The pause is a clock rather than a countdown
     that runs regardless: it freezes while the app is in the background or a
     sheet is open, and it never re-arms over a result the reader has closed.
     The remaining time is drawn as a progress edge under the button, so the
     button keeps the label the reader's language already gave it instead of
     an English "Next 3s". */
  const AUTO_NEXT_DELAY = 3000;
  let autoNextTimer = 0;
  let autoNextButton = null;
  let autoNextEnd = 0;
  let autoNextFrozen = 0;

  function cancelAutoNext() {
    if (autoNextTimer) {
      window.clearTimeout(autoNextTimer);
      autoNextTimer = 0;
    }
    if (autoNextButton) {
      autoNextButton.removeEventListener('click', cancelAutoNext);
      autoNextButton.classList.remove('is-counting');
      autoNextButton.style.removeProperty('--auto-next-left');
      autoNextButton = null;
    }
    autoNextFrozen = 0;
  }

  function scheduleAutoNext(button, action, delay) {
    cancelAutoNext();
    // A hidden card means the result was dismissed (or has not been shown yet),
    // so re-entering the screen must not start the next round by itself.
    if (!button || button.closest('[hidden]')) return;
    autoNextButton = button;
    const screen = document.body.dataset.screen;
    const total = Math.max(800, Number(delay) || AUTO_NEXT_DELAY);
    autoNextEnd = Date.now() + total;

    function paint() {
      const left = Math.max(0, Math.min(1, (autoNextEnd - Date.now()) / total));
      button.style.setProperty('--auto-next-left', left.toFixed(3));
    }

    paint();
    button.classList.add('is-counting');
    // A manual tap takes over immediately and stops the countdown.
    button.addEventListener('click', cancelAutoNext);

    function tick() {
      autoNextTimer = 0;
      if (!button.isConnected || button.closest('[hidden]') ||
          document.body.dataset.screen !== screen) {
        cancelAutoNext();
        return;
      }
      if (document.hidden || document.documentElement.classList.contains('sheet-open')) {
        if (!autoNextFrozen) autoNextFrozen = Date.now();
        autoNextTimer = window.setTimeout(tick, 250);
        return;
      }
      if (autoNextFrozen) {
        autoNextEnd += Date.now() - autoNextFrozen;
        autoNextFrozen = 0;
      }
      if (Date.now() >= autoNextEnd) {
        const nextAction = action;
        cancelAutoNext();
        nextAction();
        return;
      }
      paint();
      autoNextTimer = window.setTimeout(tick, 120);
    }

    autoNextTimer = window.setTimeout(tick, 120);
  }

  window.MergeAutoNext = {
    schedule: scheduleAutoNext,
    cancel: cancelAutoNext
  };

  /* ---------- the four compact result cards ---------- */

  // Water Sort, Tic Tac Toe, Minesweeper and Fruit Merge finish in a card that
  // covers the board, but the card was paint only: the board stayed tappable
  // behind its scrim, back walked out of the game, and a dismissed card could
  // never be read again. Each one is a real dialog now. Back, Escape and the
  // card's own action close it, the board and status behind it leave the tab
  // order and the pointer while it is up, and its footer keeps a quiet
  // "Result" chip so the last round stays reachable after the card is closed.
  // The header and footer stay live: the celebration covers the board, not the
  // frame, and the reader can open settings or leave without waiting it out.
  const compactResults = [
    { screen: 'water', card: $('water-win') },
    { screen: 'ttt', card: $('ttt-result') },
    { screen: 'mines', card: $('mines-result') },
    { screen: 'fruit', card: $('fruit-over') }
  ];

  function setCompactInert(card, screenEl, on) {
    if (on) {
      // Revealing a card is two calls: the one that shows it and the observer
      // that follows the hidden change. The second call would find its
      // siblings already inert, record an empty set, and leave nothing to
      // release when the card closes again, so keep the first set.
      if (card._covered && card._covered.length) return;
      // The celebration's dimmer is paint only (a box-shadow), so what really
      // swallowed a tap was this pass. Walking to the screen root also made the
      // header's settings control and the footer inert, which left the frame
      // dead for the whole pause: the reader could not stop the clock or open
      // settings. Only the content the card covers leaves the pointer and tab
      // order. The frame stays usable, and a sheet raised over the result
      // already freezes the clock.
      const boundary = card.closest('.play-main') || screenEl;
      const covered = [];
      let node = card;
      while (node && node !== boundary) {
        const parent = node.parentElement;
        if (!parent) break;
        Array.prototype.forEach.call(parent.children, function (sibling) {
          if (sibling === node || !('inert' in sibling) || sibling.inert) return;
          sibling.inert = true;
          covered.push(sibling);
        });
        node = parent;
      }
      card._covered = covered;
      return;
    }
    (card._covered || []).forEach(function (el) { el.inert = false; });
    card._covered = null;
  }

  function wireCompactResult(entry) {
    const card = entry.card;
    const screenEl = document.getElementById(entry.screen);
    if (!card || !screenEl || !('MutationObserver' in window)) return;
    const footer = screenEl.querySelector('.play-actions');
    if (!footer) return;
    const primary = card.querySelector('.play-btn');
    let chip = null;
    let dismissed = false;

    function makeChip() {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'play-btn play-btn--ghost play-result-chip';
      button.textContent = localize('Result');
      button.dataset.fade = '';
      button.hidden = true;
      button.addEventListener('click', function () {
        dismissed = false;
        card.hidden = false;
        sync();
        if (primary) primary.focus({ preventScroll: true });
      });
      footer.insertBefore(button, footer.firstChild);
      return button;
    }

    function sync() {
      const open = !card.hidden;
      setCompactInert(card, screenEl, open);
      if (!chip) chip = makeChip();
      if (open) dismissed = false;
      chip.hidden = open || !dismissed;
      if (!open && dismissed) chip.focus({ preventScroll: true });
    }

    entry.dismiss = function () {
      if (card.hidden) return;
      dismissed = true;
      card.hidden = true;
      // Closing the card is the reader's answer: no new round may start under
      // their hands three seconds later.
      cancelAutoNext();
      sync();
    };

    // A round that starts again replaces the result, so the chip goes with it.
    screenEl.addEventListener('click', function (event) {
      if (!dismissed || !event.target.closest) return;
      if (!event.target.closest('.play-btn') || event.target.closest('.play-result-chip')) return;
      dismissed = false;
      sync();
    });

    new MutationObserver(sync).observe(card, { attributes: true, attributeFilter: ['hidden'] });
    sync();
  }

  compactResults.forEach(wireCompactResult);

  function openCompactResult() {
    const screen = document.body.dataset.screen;
    for (let i = 0; i < compactResults.length; i += 1) {
      const entry = compactResults[i];
      if (entry.screen === screen && entry.card && entry.dismiss && !entry.card.hidden) return entry;
    }
    return null;
  }

  // The compact cards answer back and Escape the way the sheet stack does, so
  // one gesture never dismisses a card and leaves the game at the same time.
  document.addEventListener('sixfold:back', function (event) {
    if (document.documentElement.classList.contains('sheet-open')) return;
    const entry = openCompactResult();
    if (!entry) return;
    event.preventDefault();
    entry.dismiss();
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (document.documentElement.classList.contains('sheet-open')) return;
    const entry = openCompactResult();
    if (!entry) return;
    event.preventDefault();
    entry.dismiss();
  });

  function reducedMotion() {
    return Boolean(window.SixfoldMotion && window.SixfoldMotion.reduced());
  }

  function setScreen(screen) {
    const previous = current;
    if (current !== screen) cancelAutoNext();
    if (current !== screen && games[current] && games[current].deactivate) {
      games[current].deactivate();
    }
    current = screen;

    hub.hidden = screen !== 'hub';
    Object.keys(screens).forEach(function (key) {
      screens[key].hidden = key !== screen;
    });

    const isMerge = screen === 'merge';
    // Never make the element that contains focus aria-hidden. Firefox and
    // Chrome both warn about it, and some screen readers drop the next focus
    // move. The destination screen gets focus immediately after this call.
    if (!isMerge && app.contains(document.activeElement)) {
      try { document.activeElement.blur(); } catch (err) {}
    }
    // Element.toggleAttribute() is Chromium 69; the API 26 emulator's WebView
    // predates it, and this line runs before body.dataset.screen is set, so a
    // missing method would leave the game screen half-entered.
    if (isMerge) app.removeAttribute('inert');
    else app.setAttribute('inert', '');
    if (isMerge) app.removeAttribute('aria-hidden');
    else app.setAttribute('aria-hidden', 'true');
    body.dataset.screen = screen;

    // The hub's entrance belongs to the launch, not to every return. Once the
    // reader leaves the collection, the classes that own the entrance are
    // switched off, so coming back from a game does not replay the cover build
    // or the card stagger (the hub is display:none behind a game, and a CSS
    // animation restarts whenever that element is shown again).
    if (previous === 'hub' && screen !== 'hub') {
      document.documentElement.classList.add('hub-settled');
    }
    // A play screen arrives once too. The screens are display:none behind each
    // other, so a browser restarts each shell animation on every re-entry;
    // marking the screen as it is left keeps the first visit the only launch
    // moment.
    if (previous && previous !== 'hub' && screens[previous]) {
      screens[previous].classList.add('shell-settled');
    }
    if (screen === 'hub' && previous && previous !== 'hub') {
      // The hidden game's sequence starts fresh after a visit elsewhere, but
      // without the build animation that used to run here.
      resetSixProgress();
    }

    if (isMerge) {
      window.dispatchEvent(new Event('resize'));
      const back = $('back-to-games');
      if (back) back.focus({ preventScroll: true });
    } else if (screen === 'badges') {
      const back = $('badges-back');
      if (back) back.focus({ preventScroll: true });
    } else if (screen !== 'hub' && games[screen]) {
      games[screen].activate();
      const title = games[screen].title;
      if (title) title.focus({ preventScroll: true });
    }
    enterCoach(screen);
  }

  const GAME_NAMES = {
    merge: 'Merge',
    sudoku: 'Sudoku',
    ttt: 'Tic Tac Toe',
    mines: 'Minesweeper',
    water: 'Water Sort',
    fruit: 'Fruit Merge',
    wordle: 'Wordle'
  };
  const SCREEN_NAMES = Object.assign({ badges: 'Badges' }, GAME_NAMES);
  const VALID_GAMES = Object.keys(GAME_NAMES);
  const PUBLIC_GAMES = VALID_GAMES.filter(function (name) { return name !== 'wordle'; });

  function focusLastCard() {
    const card = document.querySelector('.home-game[data-game="' + lastGame + '"]') || document.querySelector('.home-game[data-game]');
    if (card) card.focus({ preventScroll: true });
  }

  function updateDocumentTitle() {
    const name = current === 'fruit' && games.fruit && games.fruit.label
      ? games.fruit.label()
      : SCREEN_NAMES[current];
    document.title = current === 'hub' ? 'Sixfold — Six games. No filler.' : localize(name || 'Sixfold') + ' — Sixfold';
  }

  function openBadges() {
    setScreen('badges');
    updateDocumentTitle();
    try {
      if (!history.state || history.state.game !== 'badges') {
        history.pushState({ game: 'badges' }, '', '#badges');
      }
    } catch (err) {
      /* file:// or a browser with history restricted */
    }
  }

  function openGame(game) {
    if (surpriseRolling) return;
    if (VALID_GAMES.indexOf(game) === -1 || game === 'wordle') return;
    lastGame = game;
    setScreen(game);
    updateDocumentTitle();
    try {
      if (!history.state || history.state.game !== game) {
        history.pushState({ game: game }, '', '#' + game);
      }
    } catch (err) {
      /* file:// or a browser with history restricted */
    }
  }

  // The word game is absent from the collection cards and the initial hash
  // route. The six-piece cover opens it, after which it behaves like the rest.
  const WORDLE_FOUND_KEY = 'sixfold.wordle.found.v1';
  const hiddenReveal = $('hidden-reveal');
  const hiddenRevealSkip = $('hidden-reveal-skip');
  let wordleFound = false;
  let hiddenRevealOpen = false;
  let hiddenRevealTimer = 0;
  let hiddenRevealCloseTimer = 0;

  function calmMotion() {
    return Boolean(window.SixfoldMotion && window.SixfoldMotion.reduced());
  }

  function wordleWasFound() {
    if (wordleFound) return true;
    try {
      return localStorage.getItem(WORDLE_FOUND_KEY) === '1';
    } catch (err) {
      return false;
    }
  }

  function markWordleFound() {
    wordleFound = true;
    try { localStorage.setItem(WORDLE_FOUND_KEY, '1'); } catch (err) {}
  }

  function closeHiddenReveal() {
    if (!hiddenRevealOpen || !hiddenReveal) return;
    hiddenRevealOpen = false;
    window.clearTimeout(hiddenRevealTimer);
    hiddenReveal.classList.remove('is-open');
    hiddenReveal.classList.add('is-closing');
    if (hub) hub.removeAttribute('inert');
    document.documentElement.classList.remove('hidden-reveal-open');
    // The game enters under the scrim that is already leaving, so the reader
    // sees one movement from the cover to the board instead of the hub being
    // swapped out after the reveal has gone.
    openWordle();
    window.clearTimeout(hiddenRevealCloseTimer);
    hiddenRevealCloseTimer = window.setTimeout(function () {
      hiddenReveal.hidden = true;
      hiddenReveal.setAttribute('aria-hidden', 'true');
      hiddenReveal.classList.remove('is-closing');
    }, calmMotion() ? 40 : 300);
  }

  function showHiddenReveal() {
    if (current !== 'hub') return;
    if (!hiddenReveal || wordleWasFound()) {
      window.setTimeout(openWordle, 120);
      return;
    }

    markWordleFound();
    hiddenRevealOpen = true;
    hiddenReveal.hidden = false;
    hiddenReveal.setAttribute('aria-hidden', 'false');
    if (hub) hub.setAttribute('inert', '');
    document.documentElement.classList.add('hidden-reveal-open');
    hiddenReveal.classList.remove('is-open', 'is-closing');
    void hiddenReveal.offsetWidth;
    hiddenReveal.classList.add('is-open');
    if (window.MergeHaptics && window.MergeHaptics.tap) window.MergeHaptics.tap();
    window.clearTimeout(hiddenRevealTimer);
    hiddenRevealTimer = window.setTimeout(closeHiddenReveal, calmMotion() ? 1300 : 2400);
    window.setTimeout(function () {
      try { if (hiddenRevealSkip) hiddenRevealSkip.focus({ preventScroll: true }); } catch (err) {}
    }, 90);
  }

  if (hiddenReveal) {
    hiddenReveal.addEventListener('click', function (event) {
      if (event.target === hiddenReveal || (event.target.closest && event.target.closest('[data-hidden-reveal-skip]'))) {
        closeHiddenReveal();
      }
    });
    if (hiddenRevealSkip) hiddenRevealSkip.addEventListener('click', closeHiddenReveal);
    document.addEventListener('keydown', function (event) {
      if (hiddenRevealOpen && event.key === 'Escape') {
        event.preventDefault();
        closeHiddenReveal();
      }
    });
    // Back during the reveal is the same exit as its scrim: skip the intro and
    // open the game, instead of closing the app from what is still the hub.
    document.addEventListener('sixfold:back', function (event) {
      if (!hiddenRevealOpen) return;
      event.preventDefault();
      closeHiddenReveal();
    });
  }

  function openWordle() {
    lastGame = 'wordle';
    setScreen('wordle');
    updateDocumentTitle();
    try {
      if (!history.state || history.state.game !== 'wordle') {
        history.pushState({ game: 'wordle' }, '', '#wordle');
      }
    } catch (err) {
      /* file:// or a browser with history restricted */
    }
  }

  function backToHub() {
    try {
      if (history.state && history.state.game && history.state.game !== 'hub') {
        history.back();
        return;
      }
      history.replaceState({ game: 'hub' }, '', location.pathname + location.search);
    } catch (err) {
      /* fall through to the local transition */
    }
    setScreen('hub');
    updateDocumentTitle();
    focusLastCard();
  }

  window.addEventListener('popstate', function (event) {
    const screen = event.state && event.state.game ? event.state.game : 'hub';
    if (screen === 'badges') {
      setScreen('badges');
    } else if (screen !== 'hub' && VALID_GAMES.indexOf(screen) !== -1) {
      lastGame = screen;
      setScreen(screen);
    } else {
      setScreen('hub');
      focusLastCard();
    }
    updateDocumentTitle();
  });

  function initRoute() {
    const initial = (location.hash || '').replace(/^#/, '');
    try {
      history.replaceState({ game: 'hub' }, '', location.pathname + location.search);
    } catch (err) {
      /* file:// or a browser with history restricted */
    }
    setScreen('hub');
    updateDocumentTitle();
    if (initial === 'badges') openBadges();
    else if (PUBLIC_GAMES.indexOf(initial) !== -1) openGame(initial);
  }

  let suppressHubClick = 0;
  cards.forEach(function (card) {
    card.addEventListener('click', function () {
      if (Date.now() < suppressHubClick) return;
      openGame(card.dataset.game);
    });
  });

  /* ---------- arranging the collection ---------- */
  // The six covers keep the reader's own order, and their numbers follow it:
  // a card that reads 05 in the first slot would make the layout look broken.
  // Only the order is stored. A saved list that no longer matches the six
  // games is ignored, so a removed or renamed game cannot blank the grid.
  const HUB_ORDER_KEY = 'sixfold.hub.order.v1';
  const HOLD_MS = 420;
  const grid = document.querySelector('.home-grid');
  const covers = grid ? Array.from(grid.querySelectorAll('.home-game[data-game]')) : [];
  const coverIds = covers.map(function (cover) { return cover.dataset.game; });

  function validOrder(value) {
    if (!Array.isArray(value) || value.length !== coverIds.length) return null;
    const seen = [];
    for (let i = 0; i < value.length; i += 1) {
      if (coverIds.indexOf(value[i]) === -1 || seen.indexOf(value[i]) !== -1) return null;
      seen.push(value[i]);
    }
    return seen;
  }

  function coverFor(id) {
    for (let i = 0; i < covers.length; i += 1) {
      if (covers[i].dataset.game === id) return covers[i];
    }
    return null;
  }

  function currentOrder() {
    return Array.from(grid.querySelectorAll('.home-game[data-game]')).map(function (cover) {
      return cover.dataset.game;
    });
  }

  // Two digits, so a card's number keeps its width when it moves: 01 through
  // 06, and the zero-padded form is what every existing cover already shows.
  // Only the card that is out of place is moved, never all six: re-inserting a
  // card restarts its entrance animation, and a drag would make the collection
  // flicker back to its loading state.
  function paintNumber(id, index) {
    const cover = coverFor(id);
    const num = cover && cover.querySelector('.home-game-num');
    if (num) num.textContent = (index < 9 ? '0' : '') + (index + 1);
  }

  function paintOrder(order) {
    order.forEach(function (id, index) {
      const cover = coverFor(id);
      if (!cover) return;
      const at = grid.children[index];
      if (at !== cover) grid.insertBefore(cover, at || null);
      paintNumber(id, index);
    });
  }

  if (grid && covers.length) {
    const savedOrder = validOrder(load(HUB_ORDER_KEY, null));
    if (savedOrder) paintOrder(savedOrder);
  }

  /* ---------- undoing the arrangement ---------- */
  // The line under the collection carries the way back to 01-06 whenever the
  // reader has an order of their own, and nothing at all when they do not: a
  // reset that resets nothing is worse than no reset.
  const orderReset = $('hub-order-reset');

  function hasOwnOrder() {
    const saved = validOrder(load(HUB_ORDER_KEY, null));
    // A stored list that matches 01-06 is the default order, not an
    // arrangement: a reader who drags a card out and back must not keep a
    // reset control for an order the reset would not change.
    if (!saved) return false;
    return saved.some(function (id, index) { return id !== coverIds[index]; });
  }

  function syncOrderReset() {
    if (orderReset) orderReset.hidden = !hasOwnOrder();
  }

  function resetOrder() {
    try { localStorage.removeItem(HUB_ORDER_KEY); } catch (err) {}
    // The launch stagger finished long ago; putting six cards back must not
    // replay it, so the collection is marked settled first.
    document.documentElement.classList.add('hub-settled');
    paintOrder(coverIds.slice());
    syncOrderReset();
    // The six-piece mark mirrors the collection, so the shortcut pieces have to
    // follow the order back as well.
    try { window.dispatchEvent(new CustomEvent('sixfold:hub-order')); } catch (err) {}
    if (window.MergeHaptics && window.MergeHaptics.tap) window.MergeHaptics.tap();
    // The control leaves the page as it is used; hand focus to the first card,
    // which is where the reset has just put the collection.
    if (orderReset && orderReset.hidden && covers[0]) covers[0].focus({ preventScroll: true });
  }

  if (orderReset) {
    orderReset.addEventListener('click', resetOrder);
    syncOrderReset();
  }

  /* ---------- arranging the collection ---------- */
  // A held card is lifted out of the grid: it becomes a fixed-position copy
  // that follows the pointer, and a placeholder takes its slot, so the grid
  // never reflows around the finger. The other five cards are FLIPped from
  // where they are painted to the slot they step into, which keeps a fast drag
  // from measuring its own half-finished animations and drifting. Only
  // transforms run; the placeholder is the one thing that changes layout, and
  // it moves at most once per slot.
  if (grid && covers.length > 1) {
    let hold = null;

    function persist() {
      const order = currentOrder();
      const isDefault = order.every(function (id, index) { return id === coverIds[index]; });
      try {
        if (isDefault) localStorage.removeItem(HUB_ORDER_KEY);
        else save(HUB_ORDER_KEY, order);
      } catch (err) {}
      syncOrderReset();
      // The six-piece mark is the same collection, so the shortcut piece in a
      // slot has to follow the card that landed there.
      try { window.dispatchEvent(new CustomEvent('sixfold:hub-order')); } catch (err) {}
    }

    // The box a card sits in with its transform taken off: layout, not paint.
    function layoutBox(el) {
      const transform = el.style.transform;
      if (!transform) return el.getBoundingClientRect();
      el.style.transform = 'none';
      const box = el.getBoundingClientRect();
      el.style.transform = transform;
      return box;
    }

    // Everything that owns a slot: the five resting cards plus the placeholder.
    // The lifted card is fixed, so it is not one of them.
    function slotChildren() {
      return Array.prototype.filter.call(grid.children, function (el) {
        return el !== hold.cover;
      });
    }

    function slotBoxes() {
      return slotChildren().map(function (el) { return layoutBox(el); });
    }

    function slotIndex() {
      return slotChildren().indexOf(hold.ghost);
    }

    // The arrangement the reader is looking at: the placeholder stands in for
    // the held card, so its slot is the slot the card will land in.
    function slotOrder() {
      return slotChildren().map(function (el) {
        return el === hold.ghost ? hold.cover.dataset.game : el.dataset.game;
      });
    }

    // Numbers follow the cards, not the slots: a card that reads 03 keeps
    // reading 03 when it is the third cover, and it does so while the finger is
    // still moving it.
    function paintSlotNumbers() {
      slotOrder().forEach(paintNumber);
    }

    function place() {
      const x = hold.x - hold.offsetX - hold.start.left;
      const y = hold.y - hold.offsetY - hold.start.top;
      hold.cover.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(1.02)';
    }

    // The slot the pointer is inside wins; in the gaps between cards the
    // nearest centre does. A card only changes slot once the finger is inside
    // another one, so two slots cannot trade it back and forth on alternate
    // frames — the flicker that made the old drag feel broken.
    function slotAtPointer() {
      const boxes = hold.slots;
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i];
        if (hold.x >= box.left && hold.x <= box.right && hold.y >= box.top && hold.y <= box.bottom) {
          return i;
        }
      }
      let nearest = -1;
      let closest = Infinity;
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i];
        const dx = hold.x - (box.left + box.width / 2);
        const dy = hold.y - (box.top + box.height / 2);
        const distance = dx * dx + dy * dy;
        if (distance < closest) {
          closest = distance;
          nearest = i;
        }
      }
      return nearest;
    }

    function clearCard(cover) {
      cover.style.transition = '';
      cover.style.willChange = '';
    }

    // One release per painted frame, however many slots the finger crossed
    // since the last one: every card queued here eases from the offset it was
    // just given.
    function releaseQueued() {
      const queued = hold.pending;
      hold.pending = [];
      hold.release = 0;
      queued.forEach(function (cover) {
        cover.style.transition = 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)';
        cover.style.transform = '';
        window.setTimeout(function () {
          if (cover.style.transform) return;
          clearCard(cover);
        }, 260);
      });
    }

    function queueRelease(cover) {
      hold.pending.push(cover);
      if (hold.release) return;
      hold.release = window.requestAnimationFrame(function () {
        if (hold) releaseQueued();
      });
    }

    // Move the placeholder, then bring every card from where it is painted to
    // the slot it just gained.
    function moveSlotTo(index) {
      const cards = slotChildren().filter(function (el) { return el !== hold.ghost; });
      const painted = new Map();
      cards.forEach(function (cover) { painted.set(cover, cover.getBoundingClientRect()); });
      grid.insertBefore(hold.ghost, cards[index] || null);
      hold.slots = slotBoxes();
      paintSlotNumbers();
      const calm = calmMotion();
      cards.forEach(function (cover) {
        const was = painted.get(cover);
        const now = layoutBox(cover);
        const dx = was.left - now.left;
        const dy = was.top - now.top;
        if (!dx && !dy) return;
        cover.style.transition = 'none';
        cover.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)';
        cover.style.willChange = 'transform';
        if (calm) {
          cover.style.transform = '';
          clearCard(cover);
          return;
        }
        queueRelease(cover);
      });
    }

    // The lifted card is fixed, so the collection slides underneath it: the
    // slot boxes have to be re-read whenever the scroller moves, and the hub
    // (not the page) is what scrolls here.
    function scroller() {
      if (hub && hub.scrollHeight > hub.clientHeight + 1) return hub;
      return document.scrollingElement || document.documentElement;
    }

    function scrolledBy() {
      const el = scroller();
      return el === document.scrollingElement || el === document.documentElement
        ? (window.pageYOffset || 0)
        : el.scrollTop;
    }

    function scrollStep(dy) {
      const el = scroller();
      if (el === document.scrollingElement || el === document.documentElement) window.scrollBy(0, dy);
      else el.scrollTop += dy;
    }

    // Hold a card near an edge and the collection keeps scrolling, so a card
    // can be carried further than one screen without letting go.
    function edgeScroll() {
      const edge = 88;
      const height = window.innerHeight;
      if (hold.y < edge) {
        scrollStep(-Math.max(3, Math.ceil((edge - hold.y) / 5)));
        return true;
      }
      if (hold.y > height - edge) {
        scrollStep(Math.max(3, Math.ceil((hold.y - (height - edge)) / 5)));
        return true;
      }
      return false;
    }

    function dragFrame() {
      if (!hold || !hold.lifted) return;
      hold.frame = window.requestAnimationFrame(dragFrame);
      const scrolled = edgeScroll();
      if (scrolled || scrolledBy() !== hold.scroll) {
        hold.scroll = scrolledBy();
        hold.slots = slotBoxes();
      }
      place();
      const index = slotAtPointer();
      if (index !== -1 && index !== slotIndex()) moveSlotTo(index);
    }

    function lift() {
      const cover = hold.cover;
      // The entrance stagger belongs to the launch; arranging the collection
      // happens after it, and moving a card must not replay it.
      document.documentElement.classList.add('hub-settled');
      const box = cover.getBoundingClientRect();
      hold.start = box;
      hold.offsetX = hold.startX - box.left;
      hold.offsetY = hold.startY - box.top;
      hold.scroll = scrolledBy();
      hold.pending = [];

      const ghost = document.createElement('div');
      ghost.className = 'home-game-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.width = box.width + 'px';
      ghost.style.height = box.height + 'px';
      grid.insertBefore(ghost, cover);
      hold.ghost = ghost;

      cover.classList.add('is-lifted');
      cover.style.width = box.width + 'px';
      cover.style.height = box.height + 'px';
      cover.style.left = box.left + 'px';
      cover.style.top = box.top + 'px';
      cover.style.margin = '0';
      cover.style.transition = 'none';
      cover.style.willChange = 'transform';
      hold.slots = slotBoxes();
      place();
      if (window.MergeHaptics && window.MergeHaptics.tap) window.MergeHaptics.tap();
      hold.frame = window.requestAnimationFrame(dragFrame);
    }

    function settle() {
      if (!hold) return;
      window.clearTimeout(hold.timer);
      if (hold.frame) window.cancelAnimationFrame(hold.frame);
      if (hold.release) window.cancelAnimationFrame(hold.release);
      if (hold.blockScroll) window.removeEventListener('touchmove', hold.blockScroll);
      document.removeEventListener('pointermove', hold.move);
      document.removeEventListener('pointerup', hold.end);
      document.removeEventListener('pointercancel', hold.end);
      document.removeEventListener('keydown', hold.escape);
      window.removeEventListener('blur', hold.interrupted);
      document.removeEventListener('visibilitychange', hold.interrupted);
      window.removeEventListener('pagehide', hold.interrupted);
      const cover = hold.cover;
      const lifted = hold.lifted;
      const moved = hold.moved;
      const ghost = hold.ghost;
      const queued = hold.pending.slice();
      const calm = calmMotion();
      hold = null;

      // The untransformed cards were still stepping aside when the finger let
      // go. Let them finish their step instead of cancelling it mid-paint.
      queued.forEach(function (other) {
        if (!other.style.transform) { clearCard(other); return; }
        other.style.transition = 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)';
        other.style.transform = '';
        window.setTimeout(function () {
          if (other.style.transform) return;
          clearCard(other);
        }, 260);
      });

      // A gesture can end without its pointer: the app is backgrounded mid-drag,
      // the system takes the touch for a gesture, or the page is hidden. The
      // card is put back either way — a released card must never keep the fixed
      // layer, and a placeholder must never outlive the drag that made it.
      if (!lifted && !cover.classList.contains('is-lifted') && !ghost) return;

      // The card takes the placeholder's place, then eases the last few pixels
      // from wherever the finger let go into that slot. The offset is a
      // transform, so the drop never animates layout.
      const floating = cover.getBoundingClientRect();
      // The placeholder can be gone already: a repaint that rebuilt the grid, a
      // second settle, or a gesture interrupted before the lift finished. The
      // card still has to land in the slot it is standing in, so fall back to
      // its recorded position and to the end of the grid.
      if (ghost && ghost.parentNode === grid) grid.insertBefore(cover, ghost);
      else if (cover.parentNode !== grid) grid.appendChild(cover);
      if (ghost && ghost.parentNode) ghost.parentNode.removeChild(ghost);
      // A placeholder from an earlier gesture that never settled would hold a
      // slot for a card nobody is holding; the grid is swept once per release.
      Array.prototype.slice.call(grid.querySelectorAll('.home-game-ghost')).forEach(function (stray) {
        if (stray !== ghost) stray.parentNode.removeChild(stray);
      });
      cover.style.position = '';
      cover.style.left = '';
      cover.style.top = '';
      cover.style.width = '';
      cover.style.height = '';
      cover.style.margin = '';
      cover.style.transition = 'none';
      cover.style.transform = '';
      cover.classList.remove('is-lifted');
      const landing = cover.getBoundingClientRect();
      const dx = floating.left - landing.left;
      const dy = floating.top - landing.top;
      if (!calm && (dx > 0.5 || dx < -0.5 || dy > 0.5 || dy < -0.5)) {
        cover.classList.add('is-settling');
        cover.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)';
        cover.style.willChange = 'transform';
        window.requestAnimationFrame(function () {
          cover.style.transition = 'transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)';
          cover.style.transform = '';
          window.setTimeout(function () {
            if (cover.style.transform) return;
            clearCard(cover);
            cover.classList.remove('is-settling');
          }, 260);
        });
      } else {
        cover.classList.remove('is-settling');
        clearCard(cover);
        cover.style.transition = '';
      }

      if (moved) persist();
      // A card that was picked up is not a card that was pressed: releasing it
      // must not open the game underneath the finger.
      suppressHubClick = Date.now() + 400;
    }

    function onPointerDown(event) {
      if (hold || (event.pointerType === 'mouse' && event.button !== 0)) return;
      const cover = event.currentTarget;
      hold = {
        cover: cover,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        x: event.clientX,
        y: event.clientY,
        offsetX: 0,
        offsetY: 0,
        start: null,
        slots: [],
        scroll: 0,
        ghost: null,
        pending: [],
        moved: false,
        lifted: false,
        timer: 0,
        frame: 0,
        release: 0,
        blockScroll: null,
        move: null,
        end: null
      };
      hold.timer = window.setTimeout(function () {
        if (!hold) return;
        hold.lifted = true;
        lift();
      }, HOLD_MS);

      hold.move = function (moveEvent) {
        if (!hold || moveEvent.pointerId !== hold.pointerId) return;
        // A second finger is not this card's pointer: it must not move the card,
        // and it must not drop it either. The card stays with the finger that
        // lifted it, and the platform's pointercancel ends the drag if the
        // second finger turns the gesture into a pinch.
        if (moveEvent.pointerType === 'touch' && moveEvent.isPrimary === false) return;
        hold.x = moveEvent.clientX;
        hold.y = moveEvent.clientY;
        if (!hold.lifted) {
          // A finger that slides before the hold finishes is scrolling the
          // hub, not arranging it.
          if (Math.abs(hold.x - hold.startX) > 8 || Math.abs(hold.y - hold.startY) > 8) {
            window.clearTimeout(hold.timer);
            settle();
          }
          return;
        }
        hold.moved = true;
      };

      // Only the pointer that lifted the card can put it down. A release from
      // anywhere else — another finger, a stylus, a synthetic event — used to
      // end the drag under the finger that was still moving it.
      hold.end = function (endEvent) {
        if (endEvent && endEvent.pointerId !== undefined && endEvent.pointerId !== hold.pointerId) return;
        settle();
      };

      // ...and if that pointer never comes back, the app leaving the foreground
      // or the page being hidden has to put the card down. A lost window focus
      // is the app switch, a notification shade, a permission prompt; the page
      // being hidden is the WebView going to the background for real.
      hold.interrupted = function (event) {
        if (event && event.type === 'visibilitychange' && document.visibilityState !== 'hidden') return;
        settle();
      };

      hold.escape = function (keyEvent) {
        if (keyEvent.key === 'Escape') settle();
      };

      // While a card is off the grid the page must not scroll under it, and
      // touch scrolling would otherwise take the gesture away from us.
      hold.blockScroll = function (touchEvent) {
        if (hold && hold.lifted) touchEvent.preventDefault();
      };
      document.addEventListener('touchmove', hold.blockScroll, { passive: false });
      document.addEventListener('pointermove', hold.move);
      document.addEventListener('pointerup', hold.end);
      document.addEventListener('pointercancel', hold.end);
      document.addEventListener('keydown', hold.escape);
      window.addEventListener('blur', hold.interrupted);
      document.addEventListener('visibilitychange', hold.interrupted);
      window.addEventListener('pagehide', hold.interrupted);
    }

    // Keyboard parity: a focused cover moves with Alt and an arrow key.
    function onKeyDown(event) {
      if (!event.altKey) return;
      const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1
        : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 0;
      if (!step) return;
      const order = currentOrder();
      const index = order.indexOf(event.currentTarget.dataset.game);
      const next = index + step;
      if (index === -1 || next < 0 || next >= order.length) return;
      event.preventDefault();
      order.splice(index, 1);
      order.splice(next, 0, event.currentTarget.dataset.game);
      paintOrder(order);
      persist();
      event.currentTarget.focus({ preventScroll: true });
    }

    covers.forEach(function (cover) {
      cover.addEventListener('pointerdown', onPointerDown);
      cover.addEventListener('keydown', onKeyDown);
    });
  }

  /* "Choose a game" used to jump the hash and snap the list. Scroll the hub
     instead and keep the URL on the hub route. */
  const chooseCta = document.querySelector('.home-cta');
  const collection = $('collection');
  if (chooseCta && collection) {
    chooseCta.addEventListener('click', function (event) {
      event.preventDefault();
      collection.scrollIntoView({
        behavior: reducedMotion() ? 'auto' : 'smooth',
        block: 'start'
      });
      if (cards[0]) cards[0].focus({ preventScroll: true });
    });
  }

  /* The hub's tape is the only thing that animates forever. Stop it as soon as
     the app stops being the window in front — blur, pagehide, or the native
     shell's own pause — instead of waiting for the WebView to call the page
     hidden, which arrives after the recents gesture has already started
     compositing the hub. Each signal clears only its own flag, so a late
     visibilitychange cannot restart the tape behind a paused window. */
  const away = { hidden: document.hidden, blurred: false, native: false };
  let awayPaused = false;

  function syncAway() {
    const paused = away.hidden || away.blurred || away.native;
    if (paused === awayPaused) return;
    awayPaused = paused;
    document.documentElement.classList.toggle('is-app-hidden', paused);
  }

  function markAway(source, value) {
    if (away[source] === value) return;
    away[source] = value;
    syncAway();
  }

  document.addEventListener('visibilitychange', function () {
    markAway('hidden', document.hidden);
  });
  window.addEventListener('blur', function () { markAway('blurred', true); });
  window.addEventListener('focus', function () { markAway('blurred', false); });
  window.addEventListener('pagehide', function () { markAway('blurred', true); });
  window.addEventListener('pageshow', function () { markAway('blurred', false); });
  // A tap proves the window is in front even if the shell skipped its focus or
  // its resume, so it clears both the window flag and the native one.
  // Otherwise a dropped resume would freeze the tape until the next reload.
  document.addEventListener('pointerdown', function () {
    markAway('blurred', false);
    markAway('native', false);
  }, { capture: true, passive: true });

  const nativeApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (nativeApp && nativeApp.addListener) {
    function listenNative(event, handler) {
      try {
        const pending = nativeApp.addListener(event, handler);
        if (pending && typeof pending.catch === 'function') pending.catch(function () {});
      } catch (err) {
        /* a shell without the App plugin still gets the DOM signals */
      }
    }
    listenNative('appStateChange', function (state) {
      markAway('native', !(state && state.isActive));
    });
    listenNative('pause', function () { markAway('native', true); });
    listenNative('resume', function () { markAway('native', false); });
  }
  syncAway();

  const hubShare = $('hub-share');
  if (hubShare) {
    hubShare.addEventListener('click', function () { shareApp(hubShare); });
  }

  const surpriseBtn = $('home-surprise');
  if (surpriseBtn) {
    surpriseBtn.addEventListener('click', function () {
      if (!cards.length || surpriseRolling) return;
      const pick = cards[Math.floor(Math.random() * cards.length)];
      if (!pick || !pick.dataset.game) return;
      if (reducedMotion()) {
        openGame(pick.dataset.game);
        return;
      }
      // Show the pick before opening it: the die rolls, the card it landed on
      // lifts if it is already on screen, and only then does the game take
      // over. The hub never scrolls to the pick, so the page does not move
      // under the finger that just tapped. The roll's own end is the cue, so
      // the CSS duration stays the only place the timing lives; the timeout
      // only covers a roll that never animates.
      surpriseRolling = true;
      let opened = false;
      let fallback = 0;
      const resolved = function () {
        if (opened) return;
        opened = true;
        window.clearTimeout(fallback);
        surpriseBtn.removeEventListener('animationend', onRollEnd);
        surpriseBtn.classList.remove('is-rolling');
        pick.classList.remove('is-picked');
        // Released in the same task as the open, so nothing can slip between
        // the swing ending and the pick taking the screen.
        surpriseRolling = false;
        openGame(pick.dataset.game);
      };
      const onRollEnd = function (event) {
        if (event.animationName === 'diceRoll') resolved();
      };
      surpriseBtn.classList.remove('is-rolling');
      void surpriseBtn.offsetWidth;
      surpriseBtn.classList.add('is-rolling');
      surpriseBtn.addEventListener('animationend', onRollEnd);
      pick.classList.remove('is-picked');
      void pick.offsetWidth;
      pick.classList.add('is-picked');
      fallback = window.setTimeout(resolved, 900);
    });
  }

  /* The cover is the six-piece Sixfold mark, and each numbered piece is a real
     shortcut to the game in that position. The hidden Wordle is still there:
     press and hold any piece instead of tapping it. */
  const sixArt = document.querySelector('.home-hero-art');
  const sixGrid = document.querySelector('.home-six');
  const sixPieces = $$('.home-six-piece');
  const sixHitTimers = new WeakMap();
  const SIX_GAMES = ['merge', 'sudoku', 'ttt', 'mines', 'water', 'fruit'];
  // The press is one transform transition in css/home.css. Releasing the class
  // before that transition lands was what made a tap end mid-press and snap
  // back; hold it for the full duration so the tile finishes settling first.
  const SIX_PRESS_MS = 160;
  let sixHoldTimer = 0;
  let sixHoldOrigin = null;
  let sixHoldConsumedAt = 0;
  let sixLocked = false;
  function clearSixPress() {
    sixPieces.forEach(function (piece) {
      piece.classList.remove('is-six-hit');
      const timer = sixHitTimers.get(piece);
      if (timer) window.clearTimeout(timer);
      sixHitTimers.delete(piece);
    });
  }
  function flashSixPiece(piece) {
    if (!piece) return;
    const previous = sixHitTimers.get(piece);
    if (previous) window.clearTimeout(previous);
    piece.classList.remove('is-six-hit');
    void piece.offsetWidth;
    piece.classList.add('is-six-hit');
    sixHitTimers.set(piece, window.setTimeout(function () {
      piece.classList.remove('is-six-hit');
      sixHitTimers.delete(piece);
    }, SIX_PRESS_MS));
  }
  function cancelSixHold() {
    window.clearTimeout(sixHoldTimer);
    sixHoldTimer = 0;
    sixHoldOrigin = null;
  }
  function startSixHold(index, x, y) {
    cancelSixHold();
    if (sixLocked) return;
    sixHoldOrigin = { index: index, x: x, y: y };
    sixHoldTimer = window.setTimeout(function () {
      sixHoldTimer = 0;
      const origin = sixHoldOrigin;
      sixHoldOrigin = null;
      if (!origin || sixLocked) return;
      sixHoldConsumedAt = Date.now();
      sixLocked = true;
      if (sixGrid) {
        sixGrid.classList.remove('is-unlocking');
        void sixGrid.offsetWidth;
        sixGrid.classList.add('is-unlocking');
      }
      if (window.MergeHaptics && window.MergeHaptics.tap) window.MergeHaptics.tap();
      window.setTimeout(function () {
        if (sixGrid) sixGrid.classList.remove('is-unlocking');
        showHiddenReveal();
      }, calmMotion() ? 80 : 320);
    }, 650);
  }
  function syncSixPieces() {
    if (typeof currentOrder !== 'function') return;
    const order = currentOrder();
    sixPieces.forEach(function (piece, index) {
      const game = order[index];
      if (!game) return;
      piece.dataset.game = game;
    });
    // The colour comes from the data-game rule in css/home.css, so a palette
    // switch repaints every piece with the fade. Copying the card's computed
    // colour here read the old value at the start of that fade and pinned it
    // inline, which is why the six tiles kept the previous palette until a
    // restart.
  }
  syncSixPieces();
  try { window.addEventListener('sixfold:hub-order', syncSixPieces); } catch (err) {}
  try { window.addEventListener('merge:appearance', syncSixPieces); } catch (err) {}

  function openSixGame(index) {
    if (sixLocked) return;
    const game = (typeof currentOrder === 'function' ? currentOrder()[index] : null) || SIX_GAMES[index];
    if (game) openGame(game);
  }
  // The build animation used to hold its final transform until the class was
  // removed, which is what stopped a finished tile from showing a press. Mark
  // the cover as settled after the last piece finishes building and the launch
  // layer has handed the hub over. Settling on the first piece's animationend
  // cut the rest of the stagger short, and the reduced-motion fallback used to
  // poll for home-ready; one observer does the waiting now.
  let sixBuildsLeft = sixPieces.length;
  let sixReadyWait = null;
  function settleSixCover() {
    const html = document.documentElement;
    if (html.classList.contains('six-settled')) return;
    if (!html.classList.contains('home-ready')) {
      if (sixReadyWait) return;
      if (!('MutationObserver' in window)) {
        sixReadyWait = window.setTimeout(function () {
          sixReadyWait = null;
          settleSixCover();
        }, 240);
        return;
      }
      sixReadyWait = new MutationObserver(function () {
        if (!document.documentElement.classList.contains('home-ready')) return;
        sixReadyWait.disconnect();
        sixReadyWait = null;
        settleSixCover();
      });
      sixReadyWait.observe(html, { attributes: true, attributeFilter: ['class'] });
      return;
    }
    // A launch with no build to wait for (Reduced motion, or a return from
    // another document) settles as soon as the hub is up.
    if (calmMotion() || !html.classList.contains('home-build')) sixBuildsLeft = 0;
    if (sixBuildsLeft > 0) return;
    html.classList.add('six-settled');
  }
  settleSixCover();

  sixPieces.forEach(function (piece, index) {
    piece.addEventListener('click', function () {
      if (Date.now() - sixHoldConsumedAt < 800) return;
      openSixGame(index);
    });
    piece.addEventListener('animationend', function (event) {
      if (event.animationName !== 'sixBuild') return;
      sixBuildsLeft = Math.max(0, sixBuildsLeft - 1);
      settleSixCover();
    });
    function holdStart(event) {
      const touch = event.touches && event.touches[0];
      const point = touch || event;
      if (typeof point.clientX === 'number') {
        flashSixPiece(piece);
        startSixHold(index, point.clientX, point.clientY);
      }
    }
    function holdMove(event) {
      if (!sixHoldOrigin || sixHoldOrigin.index !== index) return;
      const touch = event.touches && event.touches[0];
      const point = touch || event;
      if (Math.hypot(point.clientX - sixHoldOrigin.x, point.clientY - sixHoldOrigin.y) > 18) cancelSixHold();
    }
    function holdEnd() { cancelSixHold(); }
    piece.addEventListener('pointerdown', holdStart);
    piece.addEventListener('pointermove', holdMove);
    piece.addEventListener('pointerup', holdEnd);
    piece.addEventListener('pointercancel', holdEnd);
    piece.addEventListener('pointerleave', holdEnd);
  });

  /* The cover build is a launch animation. Returning to the hub only resets
     the long-press state; it never replays the build. */
  function resetSixProgress() {
    cancelSixHold();
    sixHoldConsumedAt = 0;
    sixLocked = false;
    clearSixPress();
    if (sixGrid) sixGrid.classList.remove('is-unlocking');
  }

  /* A small pointer tilt on the cover gives desktop mice the same sense of
     physicality that touch scrolling already gives the phone layout. The
     listeners attach whenever a fine pointer exists; the current Motion choice
     is read per frame, so switching Reduced to Full restores the tilt without
     a reload. */
  if (sixArt && sixGrid && window.matchMedia &&
      window.matchMedia('(hover: hover) and (pointer: fine)').matches) {
    let tiltFrame = 0;
    let tiltRect = null;
    let tiltPoint = null;

    function reduced() {
      return Boolean(window.SixfoldMotion && window.SixfoldMotion.reduced());
    }

    function clearTilt() {
      tiltPoint = null;
      tiltRect = null;
      if (tiltFrame) {
        window.cancelAnimationFrame(tiltFrame);
        tiltFrame = 0;
      }
      sixGrid.classList.remove('is-tilting');
      sixGrid.style.removeProperty('--six-tilt-x');
      sixGrid.style.removeProperty('--six-tilt-y');
    }

    function paintTilt() {
      tiltFrame = 0;
      if (!tiltPoint || reduced()) return;
      if (!tiltRect) tiltRect = sixArt.getBoundingClientRect();
      if (!tiltRect.width || !tiltRect.height) return;
      const x = (tiltPoint.x - tiltRect.left) / tiltRect.width - 0.5;
      const y = (tiltPoint.y - tiltRect.top) / tiltRect.height - 0.5;
      sixGrid.classList.add('is-tilting');
      sixGrid.style.setProperty('--six-tilt-x', (y * -4.5).toFixed(2) + 'deg');
      sixGrid.style.setProperty('--six-tilt-y', (x * 6.5).toFixed(2) + 'deg');
    }

    function queueTilt() {
      if (!tiltFrame) tiltFrame = window.requestAnimationFrame(paintTilt);
    }

    sixArt.addEventListener('pointerenter', function () {
      if (reduced()) return;
      tiltRect = sixArt.getBoundingClientRect();
      sixGrid.classList.add('is-tilting');
    });
    sixArt.addEventListener('pointermove', function (event) {
      if (event.pointerType === 'touch' || reduced()) return;
      tiltPoint = { x: event.clientX, y: event.clientY };
      queueTilt();
    });
    sixArt.addEventListener('pointerleave', clearTilt);
    window.addEventListener('sixfold:settings', function () {
      if (reduced()) clearTilt();
    });
    // A scroll changes the element's page position without a pointerenter.
    // Drop the cached box so the next mouse frame measures it again.
    document.addEventListener('scroll', function () { tiltRect = null; }, { capture: true, passive: true });
  }

  backButtons.forEach(function (button) {
    button.addEventListener('click', backToHub);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && current !== 'hub' && current !== 'merge' && !event.defaultPrevented) {
      event.preventDefault();
      backToHub();
    }
  });

  games.merge = {
    title: null,
    activate: function () {},
    deactivate: function () {
      if (window.MergeGame && window.MergeGame.isDaily && window.MergeGame.isDaily()) {
        window.MergeGame.endDaily();
      }
    },
    startDaily: function (seed, dateKey) {
      if (window.MergeGame) window.MergeGame.startDaily(seed, dateKey);
    },
    endDaily: function () {
      if (window.MergeGame) window.MergeGame.endDaily();
    }
  };

  const PLAY_HELP = {
    water: {
      title: 'How to play Water Sort',
      steps: [
        'Tap a tube to pick up its top colour, then tap another tube to pour.',
        'You can pour onto the same colour or into an empty tube.',
        'A tube is finished when it holds four of one colour.',
        'Sort every colour, one tube each. If no move remains, undo or start a fresh board.'
      ]
    },
    sudoku: {
      title: 'How to play Sudoku',
      steps: [
        'Fill the 9 × 9 grid so every row, column and 3 × 3 box contains 1–9 exactly once.',
        'Tap a cell, then a number from the pad. Given clues are locked and cannot be erased.',
        'Notes records small candidate numbers in a cell. Erase clears the selected cell.',
        'Undo takes back one move. Hint reveals one correct number and counts as a hint.',
        'Every puzzle has exactly one solution. Complete the grid to stop the clock and save a best time.',
        'Easy, Medium, Hard and Expert each keep their own best time on this device.'
      ]
    },
    fruit: {
      title: 'How to play Fruit Merge',
      steps: [
        'Drag left or right to aim, then release to drop the fruit.',
        'Two matching fruit join into the next, larger fruit.',
        'Each merge scores the value of the pair you combine.',
        'Two watermelons clear both and keep the run going.',
        'Keep the pile below the top line.',
        'Bigger merges score more. The best score saves on this device.'
      ]
    },
    ttt: {
      title: 'How to play Tic Tac Toe',
      steps: [
        'Tap any square to place your mark.',
        'On the computer levels, O answers after every X move.',
        'Easy plays loosely, Sharp takes wins and blocks, Perfect never misses.',
        'Choose 2 players to turn off the computer and pass the phone.',
        'Line up three marks across, down or diagonally to win.'
      ]
    },
    mines: {
      title: 'How to play Minesweeper',
      steps: [
        'Beginner is 9 × 9, Intermediate is 16 × 16, and Expert is 30 × 16 with 99 mines.',
        'Tap a square to open it. Your first tap opens a safe pocket.',
        'A number counts the mines in the eight surrounding squares.',
        'Long-press a square, or turn on Flag mode, to mark a mine.',
        'Tap an open number to clear around it when its flags match.',
        'Open every safe square to clear the field. Flags are optional.'
      ]
    },
    wordle: {
      title: 'How to play Wordle',
      steps: [
        'Guess the five-letter word in six tries.',
        'Green means the letter is in the right spot. Yellow means it is in the word but in another spot. Gray means it is not in the word.',
        'Duplicate letters score only as many times as they appear in the answer.',
        'Type on a keyboard or tap the keys, then press Enter to submit.',
        'After a win or a loss, New game starts a fresh round.'
      ]
    }
  };

  const RESET_COPY = {
    merge: 'This clears the current Merge board, all best scores and the tip history. Your look and board size stay as they are.',
    water: 'This clears Water Sort progress and starts again at level 1. Your other games are untouched.',
    sudoku: 'This clears your Sudoku progress, saved puzzle, best times and stats, and starts a fresh Easy puzzle. Your other games are untouched.',
    fruit: 'This clears your Fruit Merge best score and starts a fresh run. Your other games are untouched.',
    ttt: 'This clears your Tic Tac Toe records for both computer and two-player games and starts a new round. Your other games are untouched.',
    mines: 'This clears your Minesweeper field choice and starts a new Beginner field. Your other games are untouched.',
    wordle: 'This clears your Wordle stats and starts a fresh word. Your other games are untouched.'
  };

  function requestGameReset(game, opener) {
    const name = GAME_NAMES[game];
    const copy = RESET_COPY[game];
    const reset = function () {
      if (game === 'merge') {
        if (window.MergeGame && window.MergeGame.resetData) window.MergeGame.resetData();
      } else if (games[game] && games[game].reset) {
        games[game].reset();
      }
    };
    if (window.MergeTheme && window.MergeTheme.confirmReset) {
      window.MergeTheme.confirmReset({ name: name, copy: copy, onConfirm: reset, opener: opener });
    } else {
      reset();
    }
  }

  /* Every game gets the same chrome as Merge: a back arrow at the top, then
     title and stat cards, then the bottom tool row and its primary action.
     The tools are generated once so the five screens cannot drift apart. */
  function installPlayTools() {
    const hapticButtons = [];

    $$('.play-screen').forEach(function (screen) {
      const foot = screen.querySelector('.play-foot');
      if (!foot || foot.querySelector('.play-tools')) return;
      const guide = PLAY_HELP[screen.id];
      const name = guide ? guide.title.replace('How to play ', '') : 'this game';

      const tools = document.createElement('div');
      tools.className = 'play-tools';
      tools.setAttribute('role', 'group');
      tools.setAttribute('aria-label', localize('Game controls'));

      const hapticBtn = document.createElement('button');
      hapticBtn.type = 'button';
      hapticBtn.className = 'play-tool';
      hapticBtn.dataset.fade = '';
      hapticBtn.dataset.playTool = 'haptics';
      hapticBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="8.5" y="3" width="7" height="18" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8" /><g class="waves" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 9.4a4.6 4.6 0 0 0 0 5.2" /><path d="M19 9.4a4.6 4.6 0 0 1 0 5.2" /></g><path class="slash" d="M4.5 19.5l15-15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /></svg>';
      hapticBtn.addEventListener('click', function () {
        if (!window.MergeHaptics) return;
        window.MergeHaptics.toggle();
        syncHaptics();
      });
      tools.appendChild(hapticBtn);
      hapticButtons.push(hapticBtn);

      const helpBtn = document.createElement('button');
      helpBtn.type = 'button';
      helpBtn.className = 'play-tool';
      helpBtn.dataset.fade = '';
      helpBtn.dataset.playTool = 'help';
      helpBtn.setAttribute('aria-label', localize('How to play ' + name));
      helpBtn.title = localize('How to play ' + name);
      helpBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.6" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M9.6 9.4a2.6 2.6 0 0 1 5.1.7c0 1.7-2.4 1.9-2.4 3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /><circle cx="12" cy="17.3" r="1.05" fill="currentColor" /></svg>';
      helpBtn.addEventListener('click', function () {
        if (guide && window.MergeTheme && window.MergeTheme.openHelp) {
          window.MergeTheme.openHelp(guide.title, guide.steps, helpBtn);
        }
      });
      tools.appendChild(helpBtn);

      const resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'play-tool play-reset';
      resetBtn.dataset.fade = '';
      resetBtn.dataset.playTool = 'reset';
      resetBtn.setAttribute('aria-label', localize('Reset ' + name + ' data'));
      resetBtn.title = localize('Reset ' + name + ' data');
      resetBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" /><path d="M20 4v6h-6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>';
      resetBtn.addEventListener('click', function () { requestGameReset(screen.id, resetBtn); });
      tools.appendChild(resetBtn);

      foot.insertBefore(tools, foot.firstChild);
    });

    function syncHaptics() {
      if (!window.MergeHaptics) return;
      const enabled = window.MergeHaptics.isEnabled();
      hapticButtons.forEach(function (button) {
        button.classList.toggle('is-off', !enabled);
        button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
        button.setAttribute('aria-label', localize(enabled ? 'Vibration on' : 'Vibration off'));
        button.title = localize(enabled ? 'Vibration on' : 'Vibration off');
      });
    }

    // Merge's footer has its own vibration switch. A toggle in either place is
    // the same device setting, so every visible switch has to follow it.
    window.addEventListener('sixfold:haptics', syncHaptics);
    syncHaptics();
  }

  /* ======================================================================
     Water Sort
     ====================================================================== */

  (function waterSort() {
    const root = screens.water;
    if (!root) return;
    const tubesEl = $('water-tubes');
    const boardEl = tubesEl ? tubesEl.closest('.water-board') : null;
    const levelLabel = $('water-level-label');
    const levelValue = $('water-level');
    const movesEl = $('water-moves');
    const statusEl = $('water-status');
    const winEl = $('water-win');
    const nextBtn = $('water-next');
    const undoBtn = $('water-undo');
    const newBtn = $('water-new');
    const title = $('water-title');
    const STATE_KEY = 'merge-games.water.state.v3';
    const CAP = 4;
    const COLORS = [
      { name: 'coral', symbol: '●', hex: '#e85f3b', light: '#f39b7e', deep: '#b83828' },
      { name: 'amber', symbol: '◆', hex: '#e3a92f', light: '#f2d07a', deep: '#ad7414' },
      { name: 'lime', symbol: '▲', hex: '#8bbd54', light: '#bfe08f', deep: '#5d8e2f' },
      { name: 'teal', symbol: '■', hex: '#39a9a1', light: '#8ddcd6', deep: '#167b77' },
      { name: 'blue', symbol: '★', hex: '#5b8fd5', light: '#a8c6ef', deep: '#3264a5' },
      { name: 'grape', symbol: '✚', hex: '#9a6bb5', light: '#cdaee0', deep: '#6d4389' },
      { name: 'rose', symbol: '✦', hex: '#d96b8a', light: '#f0a8bb', deep: '#a33d5e' }
    ];
    const LEVELS = [
      { tier: 'Easy', colors: 3, tubes: [[2, 1, 0, 0], [1, 2, 0, 1], [1, 2, 0, 2], [], []] },
      { tier: 'Easy', colors: 4, tubes: [[0, 1, 1, 0], [2, 3, 3, 2], [0, 3, 2, 0], [1, 1, 2, 3], [], []] },
      { tier: 'Medium', colors: 4, tubes: [[2, 1, 3, 3], [0, 2, 1, 2], [1, 3, 0, 2], [1, 3, 0, 0], [], []] },
      { tier: 'Medium', colors: 5, tubes: [[2, 2, 0, 4], [1, 0, 1, 3], [2, 4, 4, 2], [3, 0, 0, 3], [4, 3, 1, 1], [], []] },
      { tier: 'Medium', colors: 5, tubes: [[0, 2, 3, 0], [1, 0, 3, 1], [1, 2, 0, 4], [3, 4, 2, 4], [2, 3, 4, 1], [], []] },
      { tier: 'Hard', colors: 6, tubes: [[1, 3, 1, 5], [2, 0, 2, 4], [5, 1, 2, 4], [4, 5, 3, 0], [0, 1, 0, 2], [4, 3, 5, 3], [], []] },
      { tier: 'Hard', colors: 6, tubes: [[1, 0, 2, 1], [4, 5, 3, 1], [5, 2, 0, 3], [5, 1, 0, 4], [4, 3, 2, 3], [4, 2, 0, 5], [], []] },
      { tier: 'Hard', colors: 6, tubes: [[5, 1, 0, 2], [2, 1, 0, 1], [5, 2, 4, 4], [3, 3, 0, 5], [3, 0, 4, 1], [4, 2, 3, 5], [], []] }
    ];

    let level = 0;
    let tubes = [];
    let moves = 0;
    let selected = -1;
    let history = [];
    let solved = false;
    let busy = false;
    let statusTimer = 0;
    let dailyActive = false;
    let dailyDate = '';
    let dailyLevel = 0;
    let tubeViews = [];

    function colorOf(index) {
      const base = COLORS[index] || COLORS[0];
      const theme = window.MergeTheme;
      if (theme && theme.colour) {
        return {
          name: base.name,
          symbol: base.symbol,
          hex: theme.colour(base.hex),
          light: theme.colour(base.light),
          deep: theme.colour(base.deep)
        };
      }
      return base;
    }

    function cloneTubes(source) {
      return source.map(function (tube) { return tube.slice(); });
    }

    function isSorted(state) {
      return state.every(function (tube) {
        if (!tube.length) return true;
        if (tube.length !== CAP) return false;
        return tube.every(function (color) { return color === tube[0]; });
      });
    }

    function canPour(from, to) {
      if (from === to) return 0;
      const source = tubes[from];
      const destination = tubes[to];
      if (!source || !source.length || !destination || destination.length >= CAP) return 0;
      const top = source[source.length - 1];
      if (destination.length && destination[destination.length - 1] !== top) return 0;
      let run = 0;
      for (let i = source.length - 1; i >= 0 && source[i] === top; i -= 1) run += 1;
      return Math.min(run, CAP - destination.length);
    }

    function hasMove() {
      for (let from = 0; from < tubes.length; from += 1) {
        if (!tubes[from].length) continue;
        for (let to = 0; to < tubes.length; to += 1) {
          if (from !== to && canPour(from, to) > 0) return true;
        }
      }
      return false;
    }

    function status(message, hold) {
      if (!statusEl) return;
      statusEl.textContent = message;
      window.clearTimeout(statusTimer);
      if (hold) {
        statusTimer = window.setTimeout(function () {
          if (!solved && selected === -1) statusEl.textContent = 'Tap a tube, then a target.';
        }, hold);
      }
    }

    function saveState() {
      // Daily boards are separate from the player's normal saved level.
      if (dailyActive) return;
      save(STATE_KEY, {
        level: level,
        tubes: cloneTubes(tubes),
        moves: moves,
        history: history.slice(-60),
        solved: solved
      });
    }

    function updateStats() {
      const label = LEVELS[level].tier + ' · Level ' + (level + 1) + ' of ' + LEVELS.length;
      const levelText = String(level + 1);
      const movesText = String(moves);
      if (levelLabel && levelLabel.textContent !== label) levelLabel.textContent = label;
      if (levelValue && levelValue.textContent !== levelText) levelValue.textContent = levelText;
      if (movesEl && movesEl.textContent !== movesText) movesEl.textContent = movesText;
    }

    function invalidate(index, message) {
      shakeTube(index);
      status(message, 2300);
    }

    function ensureTubeViews() {
      let changed = false;
      while (tubeViews.length < tubes.length) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'water-tube';
        button.dataset.index = String(tubeViews.length);
        const glass = document.createElement('span');
        glass.className = 'water-glass';
        glass.dataset.fade = '';
        button.appendChild(glass);
        tubesEl.appendChild(button);
        tubeViews.push({ button: button, glass: glass, marks: [], cork: null });
        changed = true;
      }
      while (tubeViews.length > tubes.length) {
        const view = tubeViews.pop();
        view.button.remove();
        changed = true;
      }
      if (changed) geom = [];
    }

    function updateMarks(view, tube) {
      while (view.marks.length > tube.length) view.marks.pop().remove();
      while (view.marks.length < tube.length) {
        const mark = document.createElement('span');
        mark.className = 'water-mark';
        mark.setAttribute('aria-hidden', 'true');
        view.glass.appendChild(mark);
        view.marks.push(mark);
      }
      tube.forEach(function (color, layer) {
        const mark = view.marks[layer];
        const symbol = colorOf(color).symbol;
        if (mark.dataset.symbol !== symbol) mark.dataset.symbol = symbol;
        const bottom = ((layer + 0.5) * (100 / CAP)) + '%';
        if (mark.style.bottom !== bottom) mark.style.bottom = bottom;
      });
    }

    /* A full tube is sealed while it holds four matching bands. The cork is a
       DOM mark over the painted glass, not part of the canvas: the pour still
       runs on the compositor, and the seal survives a reload. */
    function isCorked(tube) {
      if (!tube || tube.length !== CAP) return false;
      for (let i = 1; i < tube.length; i += 1) {
        if (tube[i] !== tube[0]) return false;
      }
      return true;
    }

    function removeCork(view) {
      if (view.cork) {
        view.cork.remove();
        view.cork = null;
      }
    }

    function animateCork(view) {
      if (!view.cork || reducedMotion()) return;
      const cork = view.cork;
      const glass = view.glass;
      const flash = document.createElement('span');
      flash.className = 'water-cork-flash';
      flash.setAttribute('aria-hidden', 'true');
      glass.appendChild(flash);
      glass.classList.add('is-cork-flashing');
      cork.style.willChange = 'transform, opacity';
      const drop = cork.animate([
        { transform: 'translate(-50%, -40px) rotate(-2deg)', opacity: 0 },
        { transform: 'translate(-50%, 2px) rotate(3deg)', opacity: 1, offset: 0.55 },
        { transform: 'translate(-50%, -4px) rotate(-2.4deg)', offset: 0.74 },
        { transform: 'translate(-50%, 1px) rotate(1.6deg)', offset: 0.88 },
        { transform: 'translate(-50%, 0) rotate(0deg)', opacity: 1 }
      ], { duration: 350, easing: 'ease-out', fill: 'both' });
      let settled = false;
      function settle() {
        if (settled) return;
        settled = true;
        if (drop.playState !== 'idle') drop.cancel();
        cork.style.willChange = '';
        glass.classList.remove('is-cork-flashing');
        flash.remove();
        if (boardEl) boardEl.classList.remove('is-corking');
      }
      drop.onfinish = settle;
      window.setTimeout(settle, 430);
    }

    function ensureCork(view, animate) {
      if (!view.cork) {
        const cork = document.createElement('span');
        cork.className = 'water-cork';
        cork.setAttribute('aria-hidden', 'true');
        view.glass.appendChild(cork);
        view.cork = cork;
      }
      if (animate) animateCork(view);
    }

    function syncCorks(animateIndex) {
      tubeViews.forEach(function (view, index) {
        if (isCorked(tubes[index])) ensureCork(view, animateIndex === index);
        else removeCork(view);
      });
    }

    function render() {
      if (!tubesEl) return;
      updateStats();
      if (winEl) winEl.hidden = !solved;
      if (statusEl) statusEl.hidden = solved;
      ensureTubeViews();
      const columns = tubes.length <= 3 ? tubes.length : tubes.length <= 6 ? 3 : 4;
      const columnsValue = String(columns);
      if (tubesEl.style.getPropertyValue('--water-cols') !== columnsValue) {
        tubesEl.style.setProperty('--water-cols', columnsValue);
      }
      if (tubesEl.dataset.count !== String(tubes.length)) tubesEl.dataset.count = String(tubes.length);

      tubes.forEach(function (tube, index) {
        const view = tubeViews[index];
        if (!view) return;
        const button = view.button;
        if (button.disabled !== solved) button.disabled = solved;
        const pressed = selected === index ? 'true' : 'false';
        if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
        const visible = tube.slice().reverse().map(function (color) { return colorOf(color).name; }).join(', ');
        const label = 'Tube ' + (index + 1) + ', ' +
          (tube.length ? (visible + ', ' + tube.length + ' of 4 full') : 'empty') +
          (selected === index ? ', selected' : '');
        if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
        const note = tube.length ? visible : 'Empty tube';
        if (button.title !== note) button.title = note;
        updateMarks(view, tube);
        const animating = Boolean(anim) && (index === anim.from || index === anim.to);
        view.marks.forEach(function (mark) {
          if (mark.hidden !== animating) mark.hidden = animating;
        });
      });

      if (!anim) { syncFills(); syncCorks(); }
      refreshCanvas();
    }

    /* ------------------------------------------------------------------
       The board is one canvas. A level surface, a tilting glass and a
       stream are all the same simulation, so they cannot disagree the way
       independent CSS animations did. Everything below works in the board
       coordinate space; a tube is drawn from its own bottom-centre pivot.
       ------------------------------------------------------------------ */

    const canvas = boardEl ? document.createElement('canvas') : null;
    const ctx = canvas ? canvas.getContext('2d') : null;
    const RIPPLE = 9;
    const TAU = Math.PI * 2;
    const GRAVITY = 900;
    const LIP_GAP = 5;
    let ui = {};
    let geom = [];
    let poses = [];
    let boardW = 0;
    let boardH = 0;
    let fills = [];
    let waves = [];
    let wobble = [];
    let anim = null;
    let motes = [];
    let raf = 0;
    let lastFrame = 0;
    let tubeSprites = null;

    if (canvas && boardEl) {
      canvas.className = 'water-canvas';
      canvas.id = 'water-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      boardEl.insertBefore(canvas, boardEl.firstChild);
    }

    function readPalette() {
      const doc = document.documentElement;
      const css = window.getComputedStyle(doc);
      const next = {
        ink: css.getPropertyValue('--ink').trim() || '#3b3833',
        dark: doc.dataset.theme === 'dark',
        contrast: doc.dataset.contrast === 'high',
        reduced: doc.dataset.motion === 'reduced'
      };
      if (next.ink !== ui.ink || next.dark !== ui.dark ||
          next.contrast !== ui.contrast || next.reduced !== ui.reduced) {
        tubeSprites = null;
      }
      ui = next;
    }

    function measure() {
      if (!ctx || !boardEl) return false;
      const box = canvas.getBoundingClientRect();
      if (box.width < 4 || box.height < 4) return false;
      const next = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.round(box.width * next);
      const height = Math.round(box.height * next);
      const sizeChanged = canvas.width !== width || canvas.height !== height;
      if (sizeChanged) {
        canvas.width = width;
        canvas.height = height;
      }
      boardW = box.width;
      boardH = box.height;
      ctx.setTransform(next, 0, 0, next, 0, 0);
      const previous = geom;
      geom = tubeViews.map(function (view) {
        const rect = view.glass.getBoundingClientRect();
        return { x: rect.left - box.left, y: rect.top - box.top, w: rect.width, h: rect.height };
      });
      let moved = sizeChanged || previous.length !== geom.length;
      for (let i = 0; !moved && i < geom.length; i += 1) {
        const a = previous[i];
        const b = geom[i];
        moved = Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5 ||
          Math.abs(a.w - b.w) > 0.5 || Math.abs(a.h - b.h) > 0.5;
      }
      if (moved) tubeSprites = null;
      return geom.length > 0 && geom[0].h > 4;
    }

    function refreshCanvas() {
      readPalette();
      measure();
      draw(window.performance.now());
    }

    function newWave() {
      return { eta: new Float32Array(RIPPLE), vel: new Float32Array(RIPPLE) };
    }

    function syncFills() {
      fills = tubes.map(function (tube) {
        return tube.map(function (color) { return { color: color, h: 1 }; });
      });
      while (waves.length < tubes.length) waves.push(newWave());
      waves.length = tubes.length;
      while (wobble.length < tubes.length) wobble.push(0);
      wobble.length = tubes.length;
    }

    function shakeTube(index) {
      if (!wobble.length) syncFills();
      if (wobble[index] === undefined) wobble[index] = 0;
      readPalette();
      if (!ui.reduced) {
        wobble[index] = 0.34;
        startLoop();
      }
    }

    function kick(index, strength, lean) {
      const wave = waves[index];
      if (!wave) return;
      for (let i = 0; i < RIPPLE; i += 1) {
        const t = RIPPLE === 1 ? 0.5 : i / (RIPPLE - 1);
        const shape = lean ? (t * 2 - 1) : 0.35 - Math.sin(Math.PI * t);
        wave.vel[i] += strength * shape;
      }
    }

    function layersTotal(layers) {
      let total = 0;
      for (let i = 0; i < layers.length; i += 1) total += layers[i].h;
      return total;
    }

    function visualLayers(index) {
      if (!anim) return fills[index] || [];
      if (index === anim.from) {
        const layers = anim.source.map(function (color) { return { color: color, h: 1 }; });
        let draining = anim.amount * anim.poured;
        for (let i = layers.length - 1; i >= 0 && draining > 0.0001; i -= 1) {
          const taken = Math.min(layers[i].h, draining);
          layers[i].h -= taken;
          draining -= taken;
          if (layers[i].h <= 0.0001) layers.splice(i, 1);
        }
        return layers;
      }
      if (index === anim.to) {
        const layers = anim.dest.map(function (color) { return { color: color, h: 1 }; });
        const added = anim.amount * anim.poured;
        if (added > 0.002) {
          if (layers.length && layers[layers.length - 1].color === anim.color) {
            layers[layers.length - 1].h += added;
          } else {
            layers.push({ color: anim.color, h: added });
          }
        }
        return layers;
      }
      return fills[index] || [];
    }

    /* The free surface is level in the world, so inside a glass tilted by
       `tilt` its depth ramps by x * tan(tilt). Find the intercept that keeps
       the same volume the upright glass had: this is what makes the liquid
       ride up one wall and fall away from the other as the glass turns. */
    function surfaceDepth(total, width, height, tilt) {
      if (!tilt) return clamp(total / CAP, 0, 1) * height;
      const target = clamp(total / CAP, 0, 1) * width * height;
      const slope = Math.tan(tilt);
      let low = -Math.abs(slope) * width / 2;
      let high = height + Math.abs(slope) * width / 2;
      for (let pass = 0; pass < 13; pass += 1) {
        const mid = (low + high) / 2;
        let area = 0;
        for (let i = 0; i < 12; i += 1) {
          const x = -width / 2 + width * (i + 0.5) / 12;
          area += clamp(mid + x * slope, 0, height) * (width / 12);
        }
        if (area < target) low = mid;
        else high = mid;
      }
      return (low + high) / 2;
    }

    /* The angle at which a glass holding `total` units spills over its lip: a
       full glass gives at 50 degrees, the last units need it almost on its
       side. The pour recomputes this from the live fill, so the glass starts
       shallow and turns as it drains instead of snapping straight to the angle
       for its final fill. 88 is the stop; past it the mouth faces the floor
       and the glass reads as dropped rather than poured. */
    function pourAngle(total, width, height) {
      const half = width / 2;
      for (let degrees = 50; degrees <= 88; degrees += 1) {
        const radians = degrees * Math.PI / 180;
        const base = surfaceDepth(total, width, height, radians);
        if (half * Math.sin(radians) + (base - height) * Math.cos(radians) > 0) return radians;
      }
      return 88 * Math.PI / 180;
    }

    function glassPath(width, height, inset) {
      const pad = inset || 0;
      const left = -width / 2 + pad;
      const right = width / 2 - pad;
      const top = -height + pad;
      const bottom = -pad;
      const rTop = Math.min(4, (right - left) * 0.14);
      const rBottom = Math.min((right - left) * 0.44, height * 0.22);
      ctx.beginPath();
      ctx.moveTo(left + rTop, top);
      ctx.lineTo(right - rTop, top);
      ctx.quadraticCurveTo(right, top, right, top + rTop);
      ctx.lineTo(right, bottom - rBottom);
      ctx.quadraticCurveTo(right, bottom, right - rBottom, bottom);
      ctx.lineTo(left + rBottom, bottom);
      ctx.quadraticCurveTo(left, bottom, left, bottom - rBottom);
      ctx.lineTo(left, top + rTop);
      ctx.quadraticCurveTo(left, top, left + rTop, top);
      ctx.closePath();
    }

    /* Nine spring columns per glass, coupled to their neighbours: the model
       prime31 describes for 2D water. The free surface stays level in the
       world while the glass turns, so the liquid rides up one wall. */
    function paintLiquid(width, height, layers, wave, tilt) {
      const total = layersTotal(layers);
      if (total < 0.02) return;
      const pad = 1.5;
      const innerW = width - pad * 2;
      const innerH = height - pad * 2;
      if (innerW < 4 || innerH < 6) return;
      const slope = Math.tan(tilt);
      const base = surfaceDepth(total, innerW, innerH, tilt);
      const scale = innerH / 148;

      ctx.save();
      glassPath(width, height, pad);
      ctx.clip();

      const xs = [];
      const depths = [];
      for (let i = 0; i < RIPPLE; i += 1) {
        const x = -innerW / 2 + (innerW * i) / (RIPPLE - 1);
        const ripple = wave ? wave.eta[i] * scale : 0;
        xs.push(x);
        depths.push(clamp(base + x * slope + ripple, 0, innerH));
      }

      // Clip to the body of liquid under the sampled surface.
      ctx.beginPath();
      ctx.moveTo(xs[0], -depths[0]);
      for (let i = 1; i < RIPPLE; i += 1) ctx.lineTo(xs[i], -depths[i]);
      ctx.lineTo(innerW / 2, 0);
      ctx.lineTo(-innerW / 2, 0);
      ctx.closePath();
      ctx.clip();

      let below = 0;
      layers.forEach(function (layer) {
        const swatch = colorOf(layer.color);
        const top = Math.min(innerH, below + (layer.h / CAP) * innerH);
        if (top > below) {
          ctx.fillStyle = swatch.hex;
          ctx.fillRect(-innerW / 2, -top, innerW, top - below + 0.6);
          if (below > 0.6) {
            ctx.globalAlpha = 0.5;
            ctx.strokeStyle = swatch.light;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(-innerW / 2, -below);
            ctx.lineTo(innerW / 2, -below);
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        }
        below = top;
      });

      // Cylindrical shading: lit left wall, shaded right wall, weight at the base.
      const side = ctx.createLinearGradient(-innerW / 2, 0, innerW / 2, 0);
      side.addColorStop(0, 'rgba(255,255,255,0.30)');
      side.addColorStop(0.22, 'rgba(255,255,255,0.05)');
      side.addColorStop(0.64, 'rgba(255,255,255,0)');
      side.addColorStop(1, 'rgba(0,0,0,0.18)');
      ctx.fillStyle = side;
      ctx.fillRect(-innerW / 2, -innerH, innerW, innerH);
      const baseShade = ctx.createLinearGradient(0, 0, 0, -innerH * 0.45);
      baseShade.addColorStop(0, 'rgba(0,0,0,0.20)');
      baseShade.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = baseShade;
      ctx.fillRect(-innerW / 2, -innerH * 0.45, innerW, innerH * 0.45);

      // The meniscus: a soft wide highlight under a crisp surface line.
      ctx.beginPath();
      ctx.moveTo(xs[0], -depths[0]);
      for (let i = 1; i < RIPPLE; i += 1) ctx.lineTo(xs[i], -depths[i]);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.28;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3.4;
      ctx.stroke();
      ctx.globalAlpha = 0.78;
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    function paintGlass(width, height) {
      // The body and the thick base sit behind the liquid. The front wall is
      // painted after the liquid, or the bands would hide every depth cue.
      glassPath(width, height, 0.9);
      const body = ctx.createLinearGradient(0, -height, 0, 0);
      body.addColorStop(0, ui.dark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.42)');
      body.addColorStop(0.55, ui.dark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.16)');
      body.addColorStop(1, ui.dark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.08)');
      ctx.fillStyle = body;
      ctx.fill();

      const side = ctx.createLinearGradient(-width / 2, 0, width / 2, 0);
      side.addColorStop(0, 'rgba(255,255,255,0.62)');
      side.addColorStop(0.10, 'rgba(255,255,255,0.22)');
      side.addColorStop(0.42, 'rgba(255,255,255,0)');
      side.addColorStop(0.80, 'rgba(0,0,0,0.09)');
      side.addColorStop(0.93, 'rgba(0,0,0,0.20)');
      side.addColorStop(1, 'rgba(0,0,0,0.32)');
      ctx.fillStyle = side;
      ctx.fill();

      // The base is a glass slab seen through the front wall.
      ctx.save();
      glassPath(width, height, 0.9);
      ctx.clip();
      ctx.beginPath();
      ctx.ellipse(0, -height * 0.045, width / 2 - 2, Math.max(2.4, height * 0.03), 0, 0, Math.PI * 2);
      ctx.fillStyle = ui.dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.24)';
      ctx.fill();
      ctx.restore();
    }

    /* The front wall is a second pass: the liquid now exists, so a lit left
       wall, a shaded right wall and a rolled mouth can sit over it. This is
       what makes the bands read as a cylinder rather than flat stripes. */
    function paintGlassFront(width, height) {
      ctx.save();
      glassPath(width, height, 0.9);
      ctx.clip();

      const curve = ctx.createLinearGradient(-width / 2, 0, width / 2, 0);
      curve.addColorStop(0, 'rgba(255,255,255,0.5)');
      curve.addColorStop(0.13, 'rgba(255,255,255,0.2)');
      curve.addColorStop(0.34, 'rgba(255,255,255,0.02)');
      curve.addColorStop(0.68, 'rgba(0,0,0,0)');
      curve.addColorStop(0.86, 'rgba(0,0,0,0.1)');
      curve.addColorStop(0.96, 'rgba(0,0,0,0.24)');
      curve.addColorStop(1, 'rgba(0,0,0,0.34)');
      ctx.fillStyle = curve;
      ctx.fillRect(-width / 2, -height, width, height);

      // A narrow specular strip gives the glass a hard edge to catch.
      const sheen = ctx.createLinearGradient(-width / 2 + 4, 0, -width / 2 + 11, 0);
      sheen.addColorStop(0, 'rgba(255,255,255,0.55)');
      sheen.addColorStop(0.5, 'rgba(255,255,255,0.22)');
      sheen.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(-width / 2 + 3.5, -height + 8, 8, height - 16);
      ctx.restore();

      // The mouth is a rolled lip: a pale ellipse with an ink rim. It is the
      // strongest cue that the glass is a vessel and not a painted rectangle.
      ctx.beginPath();
      ctx.ellipse(0, -height + 1.2, width / 2 - 1.1, 2.8, 0, 0, Math.PI * 2);
      ctx.fillStyle = ui.dark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.46)';
      ctx.fill();
      ctx.globalAlpha = ui.contrast ? 1 : 0.4;
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = ui.ink;
      ctx.stroke();
      ctx.globalAlpha = 1;

      glassPath(width, height, 0.9);
      ctx.lineWidth = ui.contrast ? 2 : 1.5;
      ctx.globalAlpha = ui.contrast ? 1 : 0.58;
      ctx.strokeStyle = ui.ink;
      ctx.stroke();

      ctx.globalAlpha = 0.5;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-width / 2 + 4.4, -height + 15);
      ctx.lineTo(-width / 2 + 4.4, -height * 0.5);
      ctx.stroke();

      // The bottom lip catches the same light, just before the base curves in.
      ctx.globalAlpha = 0.28;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(0, -height * 0.07, width / 2 - 4.5, Math.max(2.2, height * 0.024), 0, 0.15, Math.PI - 0.15);
      ctx.stroke();

      ctx.globalAlpha = ui.dark ? 0.4 : 0.22;
      ctx.strokeStyle = ui.ink;
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(width / 2 - 5.4, -height * 0.12);
      ctx.lineTo(width / 2 - 5.4, -height * 0.8);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    function ease(value) {
      const t = clamp(value, 0, 1);
      return t * t * (3 - 2 * t);
    }

    function poseFor(index) {
      const g = geom[index];
      const pose = { tilt: 0, tx: 0, ty: 0, shake: 0, g: g };
      if (!g) return pose;
      if (wobble[index] > 0) {
        const left = wobble[index] / 0.34;
        pose.shake = Math.sin(wobble[index] * 88) * 4.5 * left;
      }
      if (!anim || index !== anim.from) return pose;
      const target = geom[anim.to];
      if (!target) return pose;

      /* A pour is not a glass tipping where it stands: the glass is carried
         over the target and held with its lip just above the target's mouth,
         so the stream can only fall. Its body swings back over its own row as
         it drains, which is why the mouth ends up out of the way of the glass
         it is filling. */
      const fill = Math.max(0.3, anim.source.length - anim.amount * anim.poured);
      const tilt = anim.sign * pourAngle(fill, g.w - 3, g.h - 3);
      const cos = Math.cos(tilt);
      const sin = Math.sin(tilt);
      const hw = g.w / 2;
      const lipX = anim.sign * (hw - 1);
      let px = target.x + target.w / 2 - anim.sign * target.w * 0.14 - (lipX * cos + g.h * sin);
      let py = target.y - LIP_GAP - (lipX * sin - g.h * cos);

      // The mouth can sit closer to the tray's edge than a 148px glass is
      // long. Shift the pose only as far as the canvas needs; the lip moves
      // with it, so the stream leans in from the side. The canvas carries the
      // headroom above the tray the lifted glass needs.
      const x1 = hw * cos + g.h * sin;
      const y1 = hw * sin - g.h * cos;
      const x2 = -hw * cos + g.h * sin;
      const y2 = -hw * sin - g.h * cos;
      const x3 = hw * cos;
      const x4 = -hw * cos;
      const minX = Math.min(x1, x2, x3, x4);
      const maxX = Math.max(x1, x2, x3, x4);
      const minY = Math.min(y1, y2, hw * sin, -hw * sin);
      if (px + minX < 2) px = 2 - minX;
      else if (px + maxX > boardW - 2) px = boardW - 2 - maxX;
      if (py + minY < 2) py = 2 - minY;

      pose.tx = (px - (g.x + hw)) * anim.carry;
      pose.ty = (py - (g.y + g.h)) * anim.carry;
      pose.tilt = tilt * anim.carry;
      return pose;
    }

    function paintTube(index) {
      const g = geom[index];
      const pose = poseFor(index);
      poses[index] = pose;
      if (!g || g.w < 4 || g.h < 4) return;
      ctx.save();
      ctx.translate(g.x + g.w / 2 + pose.tx + pose.shake, g.y + g.h + pose.ty);
      ctx.rotate(pose.tilt);
      paintGlass(g.w, g.h);
      paintLiquid(g.w, g.h, visualLayers(index), waves[index], pose.tilt);
      paintGlassFront(g.w, g.h);
      ctx.restore();
    }

    function paintSelection() {
      const g = geom[selected];
      if (!g) return;
      ctx.save();
      ctx.translate(g.x + g.w / 2, g.y + g.h);
      glassPath(g.w, g.h, -1.5);
      ctx.globalAlpha = 0.95;
      ctx.strokeStyle = ui.ink;
      ctx.lineWidth = 2;
      ctx.stroke();
      glassPath(g.w, g.h, -5.5);
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    function paintTargets() {
      // Only the opening levels advertise every legal target; after that the
      // player reads the board without coaching dots.
      if (selected < 0 || level >= 2) return;
      geom.forEach(function (g, index) {
        if (!g || index === selected || !canPour(selected, index)) return;
        const x = g.x + g.w / 2;
        const y = g.y - 7;
        ctx.beginPath();
        ctx.arc(x, y, 2.6, 0, TAU);
        ctx.fillStyle = ui.ink;
        ctx.globalAlpha = 0.8;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, TAU);
        ctx.globalAlpha = 0.16;
        ctx.lineWidth = 3;
        ctx.strokeStyle = ui.ink;
        ctx.stroke();
        ctx.globalAlpha = 1;
      });
    }

    function spawnImpact(x, y, color, strength) {
      motes.push({ kind: 'ring', x: x, y: y, r: 2, life: 0, max: 0.42, color: color.light, alpha: 0.55 });
      const count = strength > 0.6 ? 3 : 2;
      for (let i = 0; i < count; i += 1) {
        const side = i % 2 === 0 ? -1 : 1;
        motes.push({
          kind: 'drop',
          x: x,
          y: y - 1,
          vx: side * (26 + Math.random() * 68),
          vy: -(48 + Math.random() * 92),
          r: 1.1 + Math.random() * 1.5,
          life: 0,
          max: 0.45 + Math.random() * 0.2,
          color: color.light,
          alpha: 0.9
        });
      }
      if (motes.length > 90) motes.splice(0, motes.length - 90);
    }

    function spawnBubble(x, y) {
      motes.push({
        kind: 'bubble',
        x: x,
        y: y,
        vy: 18 + Math.random() * 26,
        r: 1 + Math.random() * 1.8,
        seed: Math.random() * TAU,
        life: 0,
        max: 0.7 + Math.random() * 0.5,
        alpha: 0.55
      });
    }

    function streamWidth(index) {
      const g = geom[index];
      return g ? clamp(g.w / 62, 0.7, 1.35) : 1;
    }

    function paintStream(now) {
      if (!anim || anim.poured <= 0.001 || anim.poured >= 0.995) return;
      const pose = poses[anim.from];
      const target = geom[anim.to];
      if (!pose || !pose.g || !target) return;
      const g = pose.g;
      const cos = Math.cos(pose.tilt);
      const sin = Math.sin(pose.tilt);
      const lipX = anim.sign * (g.w / 2 - 1);
      const startX = g.x + g.w / 2 + pose.tx + lipX * cos + g.h * sin;
      const startY = g.y + g.h + pose.ty + lipX * sin - g.h * cos;
      const layers = visualLayers(anim.to);
      const depth = (layersTotal(layers) / CAP) * (target.h - 3);
      const endX = target.x + target.w / 2;
      const endY = target.y + target.h - depth;
      const color = colorOf(anim.color);
      const dx = endX - startX;
      const dy = Math.max(8, endY - startY);
      // The lip is held above the target, so the stream only ever falls: one
      // control point is the parabola gravity actually draws.
      const controlX = startX + dx * 0.2;
      const controlY = startY + dy * 0.72;
      const scale = streamWidth(anim.from);
      const rate = Math.sin(Math.PI * clamp(anim.poured, 0, 1));
      const half = (1.8 + 1.9 * rate) * scale;
      const steps = 15;
      const axis = [];
      const left = [];
      const right = [];

      for (let i = 0; i <= steps; i += 1) {
        const t = i / steps;
        const mt = 1 - t;
        const x = mt * mt * startX + 2 * mt * t * controlX + t * t * endX;
        const y = mt * mt * startY + 2 * mt * t * controlY + t * t * endY;
        axis.push([x, y]);
        const tx = 2 * mt * (controlX - startX) + 2 * t * (endX - controlX);
        const ty = 2 * mt * (controlY - startY) + 2 * t * (endY - controlY);
        const length = Math.hypot(tx, ty) || 1;
        const nx = -ty / length;
        const ny = tx / length;
        const width = half * (1 - t * 0.32) * (1 + 0.10 * Math.sin(t * 13 - now / 38));
        left.push([x + nx * width, y + ny * width]);
        right.push([x - nx * width, y - ny * width]);
      }

      ctx.beginPath();
      ctx.moveTo(left[0][0], left[0][1]);
      for (let i = 1; i < left.length; i += 1) ctx.lineTo(left[i][0], left[i][1]);
      for (let i = right.length - 1; i >= 0; i -= 1) ctx.lineTo(right[i][0], right[i][1]);
      ctx.closePath();
      ctx.fillStyle = color.hex;
      ctx.globalAlpha = 0.95;
      ctx.fill();
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = color.light;
      ctx.lineWidth = Math.max(0.8, half * 0.42);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(axis[0][0], axis[0][1]);
      for (let i = 1; i < axis.length; i += 1) ctx.lineTo(axis[i][0], axis[i][1]);
      ctx.stroke();
      ctx.globalAlpha = 1;

      if (now >= anim.nextDrop) {
        anim.nextDrop = now + 65;
        spawnImpact(endX, endY, color, rate);
        kick(anim.to, 0.22, 0);
      }
      if (now >= anim.nextBubble) {
        anim.nextBubble = now + 105;
        spawnBubble(target.x + target.w * (0.28 + Math.random() * 0.44), target.y + target.h - 4);
      }
    }

    function paintBubbles() {
      if (!anim) return;
      const target = geom[anim.to];
      if (!target) return;
      const color = colorOf(anim.color);
      ctx.save();
      ctx.translate(target.x + target.w / 2, target.y + target.h);
      glassPath(target.w, target.h, 2);
      ctx.clip();
      motes.forEach(function (mote) {
        if (mote.kind !== 'bubble') return;
        const life = mote.life / mote.max;
        if (life > 0.85) return;
        const x = mote.x - (target.x + target.w / 2);
        const y = mote.y - (target.y + target.h);
        ctx.globalAlpha = (1 - life) * 0.5;
        ctx.strokeStyle = color.light;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x, y, mote.r, 0, TAU);
        ctx.stroke();
      });
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    function paintMotes() {
      motes.forEach(function (mote) {
        if (mote.kind === 'bubble') return;
        const left = 1 - mote.life / mote.max;
        if (left <= 0) return;
        ctx.globalAlpha = left * (mote.alpha || 0.8);
        if (mote.kind === 'ring') {
          ctx.strokeStyle = mote.color;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.ellipse(mote.x, mote.y, mote.r, mote.r * 0.34, 0, 0, TAU);
          ctx.stroke();
        } else {
          ctx.fillStyle = mote.color;
          ctx.beginPath();
          ctx.arc(mote.x, mote.y, mote.r * left, 0, TAU);
          ctx.fill();
        }
      });
      ctx.globalAlpha = 1;
    }

    /* Only the source and target glasses change during a pour. The other
       glasses keep exactly the pixels they had when the move started, so the
       frame is a copy of those pixels plus the two live glasses and the
       stream. Copying at device scale and blitting the same rect keeps the
       untouched glasses bit for bit identical. */
    function captureTubeSprites(fromIndex, toIndex) {
      tubeSprites = null;
      if (!ctx || !canvas || motes.length) return;
      for (let i = 0; i < wobble.length; i += 1) {
        if (wobble[i] > 0) return;
      }
      for (let i = 0; i < waves.length; i += 1) {
        if (i === fromIndex || i === toIndex) continue;
        const wave = waves[i];
        if (!wave) continue;
        for (let j = 0; j < wave.eta.length; j += 1) {
          if (Math.abs(wave.eta[j]) > 0.01 || Math.abs(wave.vel[j]) > 0.01) return;
        }
      }
      const scale = ctx.getTransform().a || 1;
      const rects = [];
      let left = canvas.width;
      let top = canvas.height;
      let right = 0;
      let bottom = 0;
      for (let i = 0; i < geom.length; i += 1) {
        if (i === fromIndex || i === toIndex) continue;
        const g = geom[i];
        if (!g || g.w < 4 || g.h < 4) continue;
        const margin = 8;
        const x = Math.max(0, Math.floor((g.x - margin) * scale));
        const y = Math.max(0, Math.floor((g.y - margin) * scale));
        const width = Math.min(canvas.width, Math.ceil((g.x + g.w + margin) * scale)) - x;
        const height = Math.min(canvas.height, Math.ceil((g.y + g.h + margin) * scale)) - y;
        if (width < 4 || height < 4) continue;
        rects.push({ x: x, y: y, w: width, h: height });
        if (x < left) left = x;
        if (y < top) top = y;
        if (x + width > right) right = x + width;
        if (y + height > bottom) bottom = y + height;
      }
      if (!rects.length) return;
      /* One copy for the whole patch. Drawing each glass into its own canvas
         pulled the live surface back once per glass, and every readback waited
         on the renderer, so the pour began after three stalls. The copy is made
         at device scale and each rect is blitted back at the same integer
         pixels, so the still glasses stay bit for bit identical. */
      const sheet = document.createElement('canvas');
      sheet.width = right - left;
      sheet.height = bottom - top;
      sheet.getContext('2d').drawImage(canvas, left, top, sheet.width, sheet.height, 0, 0, sheet.width, sheet.height);
      tubeSprites = rects.map(function (rect) {
        return { canvas: sheet, sx: rect.x - left, sy: rect.y - top, x: rect.x, y: rect.y, w: rect.w, h: rect.h };
      });
    }

    function draw(now) {
      if (!ctx || !boardW || !geom.length) return;
      ctx.clearRect(0, 0, boardW, boardH);
      if (anim && tubeSprites) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        for (let i = 0; i < tubeSprites.length; i += 1) {
          const sprite = tubeSprites[i];
          ctx.drawImage(sprite.canvas, sprite.sx, sprite.sy, sprite.w, sprite.h, sprite.x, sprite.y, sprite.w, sprite.h);
        }
        ctx.restore();
        paintTube(anim.to);
        paintTube(anim.from);
        paintStream(now);
        paintBubbles();
        paintMotes();
        return;
      }
      const order = [];
      for (let i = 0; i < geom.length; i += 1) {
        if (!anim || i !== anim.from) order.push(i);
      }
      if (anim) order.push(anim.from);
      order.forEach(paintTube);
      if (anim) {
        paintStream(now);
        paintBubbles();
      }
      paintMotes();
      paintTargets();
      if (selected >= 0 && !anim) paintSelection();
    }

    function startPour(fromIndex, toIndex, colorIndex, amount, sourceBefore, destBefore) {
      if (!ctx) {
        syncFills();
        return;
      }
      readPalette();
      measure();
      const from = geom[fromIndex];
      const to = geom[toIndex];
      if (ui.reduced || !from || !to) {
        syncFills();
        return;
      }
      cancelPour();
      draw(window.performance.now());
      captureTubeSprites(fromIndex, toIndex);
      const fromX = from.x + from.w / 2;
      const toX = to.x + to.w / 2;
      // Tip toward the target; when both tubes share a column, tip toward the
      // middle of the tray so the glass's body still has room to hang.
      const sign = toX > fromX ? 1 : toX < fromX ? -1 : (fromX < boardW / 2 ? -1 : 1);
      anim = {
        from: fromIndex,
        to: toIndex,
        color: colorIndex,
        amount: amount,
        source: sourceBefore,
        dest: destBefore,
        sign: sign,
        elapsed: 0,
        flow: 0.40 + amount * 0.12,
        poured: 0,
        carry: 0,
        nextDrop: 0,
        nextBubble: 0
      };
      busy = true;
      root.classList.add('is-pouring');
      kick(fromIndex, -2.4, sign);
      startLoop();
    }

    function stepPour(dt) {
      if (!anim) return;
      const delay = 0.08;
      const tipEnd = 0.34;
      const flowEnd = tipEnd + anim.flow;
      const end = flowEnd + 0.26;
      anim.elapsed += dt;
      const back = anim.elapsed <= flowEnd ? 0 : ease((anim.elapsed - flowEnd) / (end - flowEnd));
      anim.poured = anim.elapsed <= tipEnd ? 0 : ease((anim.elapsed - tipEnd) / anim.flow);
      anim.carry = (anim.elapsed <= delay ? 0 : ease((anim.elapsed - delay) / (tipEnd - delay))) * (1 - back);
      if (anim.elapsed >= end) finishPour();
    }

    function finishPour() {
      if (!anim) return;
      const done = anim;
      anim = null;
      tubeSprites = null;
      root.classList.remove('is-pouring');
      busy = false;
      syncCorks(done.to);
      kick(done.to, 3.4, 0);
      kick(done.from, 1.6, 0);
      render();
      startLoop();
    }

    function cancelPour() {
      busy = false;
      tubeSprites = null;
      if (!anim) return;
      anim = null;
      root.classList.remove('is-pouring');
      syncFills();
    }

    function stepMotes(dt) {
      for (let i = motes.length - 1; i >= 0; i -= 1) {
        const mote = motes[i];
        mote.life += dt;
        if (mote.life >= mote.max) {
          motes.splice(i, 1);
          continue;
        }
        if (mote.kind === 'drop') {
          mote.vy += GRAVITY * dt;
          mote.x += mote.vx * dt;
          mote.y += mote.vy * dt;
        } else if (mote.kind === 'ring') {
          mote.r += 46 * dt;
        } else {
          mote.y -= mote.vy * dt;
          mote.x += Math.sin(mote.life * 7 + mote.seed) * 9 * dt;
        }
      }
    }

    function step(dt) {
      let active = false;
      if (anim) {
        stepPour(dt);
        active = true;
      }
      for (let i = 0; i < waves.length; i += 1) {
        const wave = waves[i];
        let energy = 0;
        for (let j = 0; j < RIPPLE; j += 1) {
          const left = j > 0 ? wave.eta[j - 1] : wave.eta[j];
          const right = j < RIPPLE - 1 ? wave.eta[j + 1] : wave.eta[j];
          const spread = (left + right - 2 * wave.eta[j]) * 52;
          wave.vel[j] += (-118 * wave.eta[j] - 6.2 * wave.vel[j] + spread) * dt;
        }
        for (let j = 0; j < RIPPLE; j += 1) {
          wave.eta[j] = clamp(wave.eta[j] + wave.vel[j] * dt, -4.5, 4.5);
          energy = Math.max(energy, Math.abs(wave.eta[j]), Math.abs(wave.vel[j]) * 0.05);
        }
        if (energy > 0.02) active = true;
      }
      for (let i = 0; i < wobble.length; i += 1) {
        if (wobble[i] > 0) {
          wobble[i] = Math.max(0, wobble[i] - dt);
          active = true;
        }
      }
      if (motes.length) {
        stepMotes(dt);
        active = true;
      }
      return active;
    }

    function frame(now) {
      raf = 0;
      const dt = lastFrame ? Math.min(0.033, (now - lastFrame) / 1000) : 0.016;
      lastFrame = now;
      const active = step(dt);
      draw(now);
      if (active) raf = window.requestAnimationFrame(frame);
      else lastFrame = 0;
    }

    function startLoop() {
      if (!raf && ctx) raf = window.requestAnimationFrame(frame);
    }

    function chooseTube(index) {
      if (solved || busy) return;
      if (selected === -1) {
        if (!tubes[index].length) {
          invalidate(index, 'That tube is empty. Pick one with colour in it.');
          return;
        }
        selected = index;
        render();
        coachEvent('water', 'select');
        status('Now choose a tube with room on top.', 2600);
        return;
      }
      if (selected === index) {
        selected = -1;
        render();
        status('Selection cleared.', 1400);
        return;
      }
      const amount = canPour(selected, index);
      if (!amount) {
        invalidate(index, 'That pour will not fit. Match the top colour and leave room.');
        return;
      }
      const sourceIndex = selected;
      const colorIndex = tubes[sourceIndex][tubes[sourceIndex].length - 1];
      const source = tubes[sourceIndex];
      const destination = tubes[index];
      const sourceBefore = source.slice();
      const destinationBefore = destination.slice();
      history.push({ tubes: cloneTubes(tubes), moves: moves });
      destination.push.apply(destination, source.splice(source.length - amount, amount));
      moves += 1;
      selected = -1;
      solved = isSorted(tubes);
      coachEvent('water', 'pour', { moves: moves });
      saveState();
      startPour(sourceIndex, index, colorIndex, amount, sourceBefore, destinationBefore);
      render();
      if (solved) {
        if (window.MergeCoach) window.MergeCoach.complete('water');
        if (dailyActive && window.SixfoldDaily) window.SixfoldDaily.complete('water', null, dailyDate);
        else if (window.SixfoldProfile && window.SixfoldProfile.recordPlay) window.SixfoldProfile.recordPlay('water');
        status('Level clear. Every colour has its own tube.');
        if (window.MergeHaptics) window.MergeHaptics.win();
        if (window.MergeCelebrate) {
          window.MergeCelebrate.win(winEl, { stamp: 'LEVEL CLEAR' });
        }
        if (nextBtn) {
          nextBtn.focus({ preventScroll: true });
          scheduleAutoNext(nextBtn, nextLevel);
        }
      } else if (!hasMove()) {
        status('No moves left. Undo or start a fresh board.', 0);
      } else {
        status('Poured. Keep going.', 1600);
        if (window.MergeHaptics) window.MergeHaptics.merge(moves);
      }
    }

    function loadLevel(index, message) {
      cancelAutoNext();
      cancelPour();
      level = ((index % LEVELS.length) + LEVELS.length) % LEVELS.length;
      tubes = cloneTubes(LEVELS[level].tubes);
      moves = 0;
      selected = -1;
      history = [];
      solved = isSorted(tubes);
      busy = false;
      saveState();
      render();
      status(solved ? 'Level clear. Every colour has its own tube.' : !hasMove()
        ? 'No moves left. Undo or start a fresh board.'
        : (message || 'Tap a tube, then a target.'), 0);
    }

    function restore() {
      cancelPour();
      const saved = load(STATE_KEY, null);
      const savedLevel = saved && Number.isInteger(saved.level) ? LEVELS[saved.level] : null;
      if (savedLevel && Array.isArray(saved.tubes) &&
          saved.tubes.length === savedLevel.tubes.length &&
          saved.tubes.every(function (tube) { return Array.isArray(tube) && tube.length <= CAP; })) {
        level = saved.level;
        tubes = saved.tubes.map(function (tube) {
          return tube.filter(function (color) { return Number.isInteger(color) && color >= 0 && color < COLORS.length; });
        });
        moves = Number.isInteger(saved.moves) && saved.moves >= 0 ? saved.moves : 0;
        history = Array.isArray(saved.history) ? saved.history.filter(function (entry) {
          return entry && Array.isArray(entry.tubes) && Number.isInteger(entry.moves);
        }).slice(-60) : [];
        solved = isSorted(tubes);
        render();
        status(solved ? 'Level clear. Every colour has its own tube.' : !hasMove()
          ? 'No moves left. Undo or start a fresh board.'
          : 'Tap a tube, then a target.', 0);
      } else {
        loadLevel(0);
      }
    }

    function undo() {
      cancelAutoNext();
      if (!history.length) {
        status('Nothing to undo yet.', 1700);
        return;
      }
      cancelPour();
      const previous = history.pop();
      tubes = cloneTubes(previous.tubes);
      moves = previous.moves;
      selected = -1;
      solved = false;
      busy = false;
      saveState();
      render();
      status('Undone. Take another look.', 1700);
    }

    function nextLevel() {
      cancelAutoNext();
      if (dailyActive) {
        loadLevel(dailyLevel, 'Daily Sixfold. Same seeded level.');
        return;
      }
      loadLevel(level + 1, 'Take your time.');
    }

    undoBtn.addEventListener('click', undo);
    newBtn.addEventListener('click', function () {
      loadLevel(dailyActive ? dailyLevel : level, dailyActive
        ? 'Daily Sixfold. Same seeded level.'
        : 'Fresh board. Same colours, same calm.');
    });
    nextBtn.addEventListener('click', nextLevel);

    const shareBtn = $('water-share');
    if (shareBtn) {
      shareBtn.addEventListener('click', function () {
        shareResult('Water Sort', 'I sorted Water Sort level ' + (level + 1) + ' of ' + LEVELS.length +
          ' in ' + moves + (moves === 1 ? ' move' : ' moves') + '. Can you?', {
          game: 'Water Sort', number: '05', kind: 'SORTING',
          title: 'Water Sort',
          score: moves,
          label: 'MOVES',
          meta: ['Level ' + (level + 1) + ' of ' + LEVELS.length, 'Every colour has its own tube.'],
          accent: shareAccent('#39a9a1')
        }, shareBtn);
      });
    }

    document.addEventListener('keydown', function (event) {
      if (current !== 'water' || event.defaultPrevented || document.documentElement.classList.contains('sheet-open')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target && target.closest && target.closest('input, textarea, select')) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === 'u') {
        event.preventDefault();
        undo();
        return;
      }
      if (key === 'r') {
        event.preventDefault();
        loadLevel(level, 'Fresh board. Same colours, same calm.');
        return;
      }
      if (key === 'n') {
        event.preventDefault();
        if (dailyActive) loadLevel(dailyLevel, 'Daily Sixfold. Same seeded level.');
        else loadLevel(level + 1, 'Next board. Take your time.');
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp' || event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        const buttons = $$('.water-tube');
        if (!buttons.length) return;
        let index = buttons.indexOf(document.activeElement);
        if (index === -1) index = selected >= 0 ? selected : 0;
        const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
        index = (index + (forward ? 1 : -1) + buttons.length) % buttons.length;
        buttons[index].focus({ preventScroll: true });
      }
    });

    // The board is rebuilt from the new palette when it is opened (activate),
    // so rebuilding it here painted a screen nobody was looking at — in the
    // middle of the appearance fade that triggered it.
    window.addEventListener('merge:appearance', function () {
      if (current !== 'water') return;
      render();
    });
    // The glass outline is painted, so a contrast change has to repaint it.
    window.addEventListener('sixfold:settings', function () {
      if (current !== 'water') return;
      render();
    });
    window.addEventListener('resize', function () {
      if (current !== 'water') return;
      render();
    });

    function startDaily(seed, dateKey) {
      if (!window.SixfoldDaily) return;
      cancelPour();
      dailyActive = true;
      dailyDate = dateKey || '';
      const day = Number(String(dateKey).slice(-2)) || 1;
      dailyLevel = day % LEVELS.length;
      loadLevel(dailyLevel, 'Daily Sixfold. Seeded ' + LEVELS[dailyLevel].tier.toLowerCase() + ' level.');
      status('Daily Sixfold. Clear this seeded level.');
    }

    function endDaily() {
      if (!dailyActive) return;
      dailyActive = false;
      dailyDate = '';
      restore();
    }

    if (tubesEl) {
      tubesEl.addEventListener('click', function (event) {
        const button = event.target.closest('.water-tube');
        if (!button || !tubesEl.contains(button)) return;
        chooseTube(Number(button.dataset.index));
      });
    }

    restore();
    games.water = {
      title: title,
      activate: function () {
        render();
        if (solved) scheduleAutoNext(nextBtn, nextLevel);
        else cancelAutoNext();
      },
      deactivate: function () {
        cancelAutoNext();
        cancelPour();
        if (dailyActive) endDaily();
        else saveState();
      },
      reset: function () {
        if (dailyActive) endDaily();
        try { localStorage.removeItem(STATE_KEY); } catch (err) {}
        loadLevel(0, 'Progress reset. Back to level 1.');
      },
      startDaily: startDaily,
      endDaily: endDaily
    };
  })();

  /* ======================================================================
     Sudoku
     ====================================================================== */

  games.sudoku = {
    title: $('sudoku-title'),
    activate: function () {
      if (window.SixfoldSudoku) window.SixfoldSudoku.activate();
    },
    deactivate: function () {
      if (window.SixfoldSudoku) window.SixfoldSudoku.deactivate();
    },
    reset: function () {
      if (window.SixfoldSudoku) window.SixfoldSudoku.reset();
    }
  };

  /* ======================================================================
     Tic Tac Toe
     ====================================================================== */

  (function ticTacToe() {
    const root = screens.ttt;
    if (!root) return;
    const boardEl = $('ttt-board');
    const statusEl = $('ttt-status');
    const resultEl = $('ttt-result');
    const resultTitle = $('ttt-result-title');
    const resultCopy = $('ttt-result-copy');
    const againBtn = $('ttt-again');
    const newBtn = $('ttt-new');
    const difficultyEl = $('ttt-difficulty');
    const ruleEl = $('ttt-rule');
    const winsEl = $('ttt-wins');
    const drawsEl = $('ttt-draws');
    const lossesEl = $('ttt-losses');
    const winsLabel = $('ttt-wins-label');
    const drawsLabel = $('ttt-draws-label');
    const lossesLabel = $('ttt-losses-label');
    const tagEl = $('ttt-tag');
    const subEl = $('ttt-sub');
    const noteEl = $('ttt-note');
    const title = $('ttt-title');
    const STATS_KEY = 'merge-games.ttt.stats.v2';
    const TWO_STATS_KEY = 'merge-games.ttt.two.v2';
    const DIFFICULTY_KEY = 'merge-games.ttt.difficulty.v2';
    const MODE_KEY = 'merge-games.ttt.mode.v1';
    // Infinite Tic Tac Toe: the three-piece rule. Each side keeps at most three
    // marks on the 3x3 board; placing a fourth takes that side's oldest mark
    // off first, so a round is never a draw and can run as long as the players
    // let it. The square the mark leaves is never a legal target, because the
    // mark is still on the board when its owner chooses the move.
    const RULE_KEY = 'merge-games.ttt.infinite.v1';
    const KEEP = 3;
    const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
    const AI_STYLES = {
      easy: { note: 'Easy computer: loose and forgiving.', status: 'Loose and forgiving.' },
      sharp: { note: 'Sharp computer: takes wins and blocks.', status: 'Takes wins and blocks.' },
      perfect: { note: 'Perfect computer: never misses.', status: 'Never misses.' }
    };
    const savedStats = load(STATS_KEY, null);
    const savedTwoStats = load(TWO_STATS_KEY, null);
    const savedDifficulty = load(DIFFICULTY_KEY, null);
    const savedMode = load(MODE_KEY, null);
    const savedRule = load(RULE_KEY, null);
    let stats = {
      wins: savedStats && Number.isInteger(savedStats.wins) ? savedStats.wins : 0,
      draws: savedStats && Number.isInteger(savedStats.draws) ? savedStats.draws : 0,
      losses: savedStats && Number.isInteger(savedStats.losses) ? savedStats.losses : 0
    };
    let twoStats = {
      x: savedTwoStats && Number.isInteger(savedTwoStats.x) ? savedTwoStats.x : 0,
      draws: savedTwoStats && Number.isInteger(savedTwoStats.draws) ? savedTwoStats.draws : 0,
      o: savedTwoStats && Number.isInteger(savedTwoStats.o) ? savedTwoStats.o : 0
    };
    let mode = savedMode && savedMode.mode === 'two' ? 'two' : 'computer';
    let difficulty = savedDifficulty && ['easy', 'sharp', 'perfect'].indexOf(savedDifficulty.difficulty) !== -1
      ? savedDifficulty.difficulty : 'sharp';
    let dailyActive = false;
    let dailyDate = '';
    let dailySeed = '';
    let normalMode = mode;
    let normalDifficulty = difficulty;
    let endless = Boolean(savedRule && savedRule.endless === true);
    let normalEndless = endless;
    let aiRandom = Math.random;
    let board = Array(9).fill('');
    let history = { X: [], O: [] };
    let turn = 'X';
    let over = false;
    let winner = '';
    let winLine = null;
    let thinking = false;
    let aiTimer = 0;
    const cells = [];

    function saveStats() {
      save(STATS_KEY, stats);
    }

    function saveDifficulty() {
      save(DIFFICULTY_KEY, { difficulty: difficulty });
    }

    function saveTwoStats() {
      save(TWO_STATS_KEY, twoStats);
    }

    function saveMode() {
      save(MODE_KEY, { mode: mode });
    }

    function saveRule() {
      save(RULE_KEY, { endless: endless });
    }

    function status(message) {
      if (statusEl) statusEl.textContent = message;
    }

    function findWinner(state) {
      for (let i = 0; i < LINES.length; i += 1) {
        const [a, b, c] = LINES[i];
        if (state[a] && state[a] === state[b] && state[a] === state[c]) {
          return { mark: state[a], line: LINES[i] };
        }
      }
      return null;
    }

    function full(state) {
      return state.every(function (cell) { return cell !== ''; });
    }

    function render() {
      if (!boardEl) return;
      const shown = mode === 'two' ? twoStats : stats;
      if (winsEl) winsEl.textContent = String(mode === 'two' ? shown.x : shown.wins);
      if (drawsEl) drawsEl.textContent = String(shown.draws);
      if (lossesEl) lossesEl.textContent = String(mode === 'two' ? shown.o : shown.losses);
      if (winsLabel) winsLabel.textContent = mode === 'two' ? 'X wins' : 'Wins';
      if (drawsLabel) drawsLabel.textContent = 'Draws';
      if (lossesLabel) lossesLabel.textContent = mode === 'two' ? 'O wins' : 'Losses';
      if (tagEl) tagEl.textContent = mode === 'two'
        ? 'Two players · one phone'
        : 'You are X · ' + difficulty.charAt(0).toUpperCase() + difficulty.slice(1);
      if (subEl) subEl.textContent = mode === 'two' ? 'Take turns. X starts.' : 'Beat the computer to three in a row.';
      if (noteEl) noteEl.textContent = endless
        ? 'Infinite: three marks each. Your fourth pushes your oldest off the board — no draws.'
        : mode === 'two'
          ? 'X and O take turns. Tap a level to play the computer.'
          : AI_STYLES[difficulty].note;
      if (difficultyEl) {
        Array.from(difficultyEl.querySelectorAll('[data-ttt-difficulty]')).forEach(function (button) {
          button.setAttribute('aria-pressed', mode === 'computer' && button.dataset.tttDifficulty === difficulty ? 'true' : 'false');
          button.classList.toggle('is-inactive', mode === 'two');
        });
        Array.from(difficultyEl.querySelectorAll('[data-ttt-mode]')).forEach(function (button) {
          button.setAttribute('aria-pressed', button.dataset.tttMode === mode ? 'true' : 'false');
        });
      }
      if (ruleEl) {
        const ruleButton = ruleEl.querySelector('[data-ttt-rule]');
        if (ruleButton) ruleButton.setAttribute('aria-pressed', endless ? 'true' : 'false');
      }
      cells.forEach(function (cell, index) {
        const mark = board[index];
        cell.textContent = mark;
        cell.disabled = Boolean(mark) || over || thinking;
        // The mark that this side's next placement will push off the board.
        const leaving = endless && mark && history[mark].length >= KEEP &&
          history[mark][0] === index;
        cell.className = 'ttt-cell' +
          (mark === 'X' ? ' is-x' : mark === 'O' ? ' is-o' : '') +
          (winLine && winLine.indexOf(index) !== -1 ? ' is-win' : '') +
          (leaving ? ' is-leaving' : '');
        const row = Math.floor(index / 3) + 1;
        const col = (index % 3) + 1;
        cell.setAttribute('aria-label', 'Row ' + row + ', column ' + col + ', ' + (mark || 'empty'));
      });
      drawStrike();
      if (resultEl) resultEl.hidden = !over;
      if (over) {
        if (resultTitle) {
          resultTitle.textContent = mode === 'two'
            ? (winner === 'X' ? 'X wins.' : winner === 'O' ? 'O wins.' : 'A draw.')
            : (winner === 'X' ? 'You win.' : winner === 'O' ? 'Computer wins.' : 'A draw.');
        }
        if (resultCopy) resultCopy.textContent = winner ? 'Three in a row.' : 'Every square filled. Nothing wasted.';
      }
      if (statusEl) statusEl.hidden = over;
    }

    // The document calls for a strike-through line across the winning triplet.
    // The board is a square 3 x 3 grid, so the eight lines can be drawn from the
    // cell centres in percentage space and stay aligned at every board size.
    function drawStrike() {
      if (!boardEl) return;
      const previous = boardEl.querySelector('.ttt-strike');
      if (previous) previous.remove();
      if (!over || !winLine) return;
      const first = winLine[0];
      const last = winLine[2];
      const x1 = ((first % 3) * 2 + 1) / 6 * 100;
      const y1 = (Math.floor(first / 3) * 2 + 1) / 6 * 100;
      const x2 = ((last % 3) * 2 + 1) / 6 * 100;
      const y2 = (Math.floor(last / 3) * 2 + 1) / 6 * 100;
      const strike = document.createElement('span');
      strike.className = 'ttt-strike';
      strike.setAttribute('aria-hidden', 'true');
      strike.style.left = x1 + '%';
      strike.style.top = y1 + '%';
      strike.style.width = Math.hypot(x2 - x1, y2 - y1) + '%';
      strike.style.transform = 'rotate(' + (Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI) + 'deg)';
      boardEl.appendChild(strike);
    }

    function finish(mark, line) {
      over = true;
      winner = mark;
      if (window.MergeCoach) window.MergeCoach.complete('ttt');
      if (dailyActive && mode === 'computer' && mark === 'X' && window.SixfoldDaily) {
        window.SixfoldDaily.complete('ttt', { difficulty: difficulty }, dailyDate);
      } else if (window.SixfoldProfile && window.SixfoldProfile.recordPlay) {
        window.SixfoldProfile.recordPlay('ttt');
      }
      winLine = line;
      if (mode === 'two') {
        if (mark === 'X') twoStats.x += 1;
        else if (mark === 'O') twoStats.o += 1;
        else twoStats.draws += 1;
        saveTwoStats();
      } else {
        if (mark === 'X') stats.wins += 1;
        else if (mark === 'O') stats.losses += 1;
        else stats.draws += 1;
        saveStats();
      }
      status(mode === 'two'
        ? (mark ? mark + ' wins this round.' : 'A draw. Every square filled.')
        : (mark === 'X' ? 'You win. Three in a row.' : mark === 'O' ? 'Computer wins this round.' : 'A draw. Every square filled.'));
      render();
      const playerWin = Boolean(mark) && (mode === 'two' || mark === 'X');
      const winCard = resultCopy && resultCopy.closest('.play-win');
      if (playerWin) {
        if (window.MergeHaptics) window.MergeHaptics.win();
        if (window.MergeCelebrate) {
          window.MergeCelebrate.win(winCard, {
            stamp: mode === 'two' ? mark + ' WINS' : 'THREE IN A ROW'
          });
        }
      } else {
        // A draw or a loss ends the round too, and used to end it silently.
        if (window.MergeHaptics) window.MergeHaptics.over();
        if (window.MergeCelebrate) window.MergeCelebrate.clear(winCard);
      }
      if (againBtn) againBtn.focus({ preventScroll: true });
      scheduleAutoNext(againBtn, newRound);
    }

    function finishDraw() {
      finish('', null);
    }

    function applyMove(index, mark) {
      if (board[index] || over) return;
      board[index] = mark;
      if (endless) {
        // Place, then pop: the mark that leaves is the oldest of the previous
        // three, so it can never be the square just played.
        history[mark].push(index);
        if (history[mark].length > KEEP) board[history[mark].shift()] = '';
      }
      // Each square that lands gets the same short tick as a keypress in the
      // other games. The computer's reply stays silent: it is not a move the
      // player made.
      if ((mark === 'X' || mode === 'two') && window.MergeHaptics && window.MergeHaptics.tap) {
        window.MergeHaptics.tap();
      }
      if (mark === 'X') coachEvent('ttt', 'xmove', { index: index, moves: board.filter(Boolean).length });
      else coachEvent('ttt', 'reply', { index: index });
      const result = findWinner(board);
      if (result) {
        finish(result.mark, result.line);
        return;
      }
      if (full(board)) {
        finishDraw();
        return;
      }
      turn = mark === 'X' ? 'O' : 'X';
      thinking = false;
      render();
      if (mode === 'computer') {
        if (turn === 'O') {
          status('Computer is thinking…');
          scheduleAI();
        } else {
          status('Your move. You are X.');
        }
      } else {
        status(turn === 'X' ? "X's move." : "O's move.");
      }
    }

    function randomMove(state, random) {
      const empty = [];
      state.forEach(function (mark, index) { if (!mark) empty.push(index); });
      return empty.length ? empty[Math.floor(random() * empty.length)] : null;
    }

    function winningMove(state, mark) {
      for (let i = 0; i < 9; i += 1) {
        if (state[i]) continue;
        state[i] = mark;
        const result = findWinner(state);
        state[i] = '';
        if (result) return i;
      }
      return null;
    }

    function minimax(state, isMax, depth, alpha, beta) {
      const result = findWinner(state);
      if (result) return result.mark === 'O' ? 10 - depth : depth - 10;
      if (full(state)) return 0;
      let best = isMax ? -Infinity : Infinity;
      for (let i = 0; i < 9; i += 1) {
        if (state[i]) continue;
        state[i] = isMax ? 'O' : 'X';
        const score = minimax(state, !isMax, depth + 1, alpha, beta);
        state[i] = '';
        if (isMax) {
          best = Math.max(best, score);
          alpha = Math.max(alpha, score);
        } else {
          best = Math.min(best, score);
          beta = Math.min(beta, score);
        }
        if (beta <= alpha) break;
      }
      return best;
    }

    /* The squares where `mark` would be one move from two separate wins. A fork
       is what separates a player who reacts from one that builds: take it and
       the opponent can answer one threat and still lose to the other. */
    function forkMoves(state) {
      const forks = [];
      for (let i = 0; i < 9; i += 1) {
        if (state[i]) continue;
        state[i] = 'O';
        let threats = 0;
        for (let j = 0; j < 9 && threats < 2; j += 1) {
          if (state[j]) continue;
          state[j] = 'O';
          if (findWinner(state)) threats += 1;
          state[j] = '';
        }
        state[i] = '';
        if (threats >= 2) forks.push(i);
      }
      return forks;
    }

    /* A quiet move is drawn from the squares a person would weigh: the centre
       counts three times, a corner twice, a side once. */
    function weightedMove(state, random) {
      const pool = [];
      for (let i = 0; i < 9; i += 1) {
        if (state[i]) continue;
        const weight = i === 4 ? 3 : i % 2 === 0 ? 2 : 1;
        for (let n = 0; n < weight; n += 1) pool.push(i);
      }
      return pool.length ? pool[Math.floor(random() * pool.length)] : null;
    }

    /* One policy per level, all driven by the injected random so a test can pin
       the sequence while the app varies it. */
    function chooseFor(state, level, random, vanish) {
      // The square this move pushes off the board in infinite mode, else null.
      const leaving = Number.isInteger(vanish) ? vanish : null;

      if (level === 'perfect' && leaving === null) {
        // Perfect play can still vary: pick at random between equally optimal
        // moves, so the board does not follow the same script every round.
        let bestScore = -Infinity;
        let bestMoves = [];
        for (let i = 0; i < 9; i += 1) {
          if (state[i]) continue;
          state[i] = 'O';
          const score = minimax(state, false, 1, -Infinity, Infinity);
          state[i] = '';
          if (score > bestScore) {
            bestScore = score;
            bestMoves = [i];
          } else if (score === bestScore) {
            bestMoves.push(i);
          }
        }
        return bestMoves.length ? bestMoves[Math.floor(random() * bestMoves.length)] : null;
      }

      // A win is only a win on the board the turn leaves behind: in infinite
      // mode the oldest mark leaves after this move, so a line through it is
      // not a line.
      const wins = [];
      for (let i = 0; i < 9; i += 1) {
        if (state[i]) continue;
        const next = state.slice();
        next[i] = 'O';
        if (leaving !== null) next[leaving] = '';
        const result = findWinner(next);
        if (result && result.mark === 'O') wins.push(i);
      }
      const block = winningMove(state.slice(), 'X');

      if (level === 'easy') {
        // The skipped win and the missed block are the whole difficulty: it sees
        // both, and takes them only some of the time.
        if (wins.length && random() < 0.8) return wins[Math.floor(random() * wins.length)];
        if (block !== null && random() < 0.45) return block;
        if (random() < 0.2 && leaving === null) {
          const forks = forkMoves(state.slice());
          if (forks.length) return forks[Math.floor(random() * forks.length)];
        }
        return weightedMove(state, random);
      }

      if (wins.length) return wins[Math.floor(random() * wins.length)];
      if (block !== null) return block;
      // A human-like lapse, so a round does not always read as a script.
      if (leaving === null && random() < 0.12) return randomMove(state, random);
      const forks = leaving === null ? forkMoves(state.slice()) : [];
      if (forks.length) return forks[Math.floor(random() * forks.length)];
      return weightedMove(state, random);
    }

    function chooseMove() {
      // Infinite mode has no terminal positions — the tree cycles — so minimax
      // has nothing to solve and "perfect" plays the sharp policy there. The
      // vanish is passed either way, so no level aims at a line whose mark is
      // about to leave the board.
      const level = endless && difficulty === 'perfect' ? 'sharp' : difficulty;
      const vanish = endless && history.O.length >= KEEP ? history.O[0] : null;
      return chooseFor(board, level, aiRandom, vanish);
    }

    // The level policies are pure given a board and a random source, so the
    // tests can pin the sequence and check them over hundreds of positions
    // without driving the screen.
    window.SixfoldTttAi = { choose: chooseFor };

    function scheduleAI() {
      if (mode !== 'computer') return;
      window.clearTimeout(aiTimer);
      thinking = true;
      render();
      aiTimer = window.setTimeout(function () {
        if (current !== 'ttt' || over) return;
        thinking = false;
        const move = chooseMove();
        if (move === null) return;
        applyMove(move, 'O');
      }, 320);
    }

    function newRound() {
      cancelAutoNext();
      window.clearTimeout(aiTimer);
      if (dailyActive && window.SixfoldDaily) {
        aiRandom = window.SixfoldDaily.seededRandom(dailySeed + '|round');
      }
      board = Array(9).fill('');
      history = { X: [], O: [] };
      turn = 'X';
      over = false;
      winner = '';
      winLine = null;
      thinking = false;
      render();
      status(dailyActive
        ? 'Daily Sixfold. Your move. You are X.'
        : mode === 'two' ? "X's move." : 'Your move. You are X.');
    }

    function makeBoard() {
      if (!boardEl) return;
      boardEl.innerHTML = '';
      for (let i = 0; i < 9; i += 1) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'ttt-cell';
        cell.dataset.index = String(i);
        cell.addEventListener('click', function () {
          if (over || thinking || board[i]) return;
          if (mode === 'two') applyMove(i, turn);
          else if (turn === 'X') applyMove(i, 'X');
        });
        boardEl.appendChild(cell);
        cells.push(cell);
      }
    }

    if (difficultyEl) {
      difficultyEl.addEventListener('click', function (event) {
        const twoPlayer = event.target.closest('[data-ttt-mode="two"]');
        if (twoPlayer) {
          mode = 'two';
          saveMode();
          newRound();
          status('Two players. X starts.');
          return;
        }
        const button = event.target.closest('[data-ttt-difficulty]');
        if (!button) return;
        if (mode !== 'computer') {
          mode = 'computer';
          saveMode();
        }
        difficulty = button.dataset.tttDifficulty;
        saveDifficulty();
        newRound();
        status('New round. ' + AI_STYLES[difficulty].status);
      });
    }
    if (ruleEl) {
      ruleEl.addEventListener('click', function (event) {
        if (!event.target.closest('[data-ttt-rule]')) return;
        // The daily round is a fixed classic puzzle; the rule belongs to the
        // rounds the player starts.
        if (dailyActive) {
          status('The daily round is classic.');
          return;
        }
        endless = !endless;
        saveRule();
        newRound();
        status(endless
          ? 'Infinite. Three marks each; the fourth pushes the oldest off.'
          : 'Classic. Three in a row on the full board.');
      });
    }
    againBtn.addEventListener('click', newRound);
    newBtn.addEventListener('click', newRound);

    const shareBtn = $('ttt-share');
    if (shareBtn) {
      shareBtn.addEventListener('click', function () {
        const level = difficulty.charAt(0).toUpperCase() + difficulty.slice(1);
        const copy = mode === 'two'
          ? (winner ? winner + ' won a two-player round of Tic Tac Toe on one phone.' : 'Our two-player Tic Tac Toe round ended in a draw.')
          : winner === 'X'
            ? 'I beat the ' + level + ' computer at Tic Tac Toe.'
            : winner === 'O'
              ? 'The ' + level + ' computer got me at Tic Tac Toe.'
              : 'I drew against the ' + level + ' computer at Tic Tac Toe.';
        const isTwo = mode === 'two';
        const draws = isTwo ? twoStats.draws : stats.draws;
        shareResult('Tic Tac Toe', copy, {
          game: 'Tic Tac Toe', number: '03', kind: 'CLASSIC',
          title: winner ? (isTwo ? winner + ' wins' : winner === 'X' ? 'You win' : 'Computer wins') : 'A draw',
          score: isTwo ? (twoStats.x + '–' + twoStats.o) : (stats.wins + '–' + stats.losses),
          label: isTwo ? 'X – O' : 'WINS – LOSSES',
          meta: [isTwo ? '2 players' : level],
          accent: shareAccent('#e3b94a')
        }, shareBtn);
      });
    }

    function startDaily(seed, dateKey) {
      if (!window.SixfoldDaily) return;
      if (!dailyActive) {
        normalMode = mode;
        normalDifficulty = difficulty;
        normalEndless = endless;
      }
      endless = false;
      dailyActive = true;
      dailyDate = dateKey || '';
      dailySeed = seed;
      mode = 'computer';
      const day = Number(String(dateKey).slice(-2)) || 1;
      difficulty = day % 3 === 0 ? 'perfect' : day % 3 === 1 ? 'sharp' : 'easy';
      aiRandom = window.SixfoldDaily.seededRandom(seed + '|round');
      newRound();
      status('Daily Sixfold. Beat the seeded ' + difficulty + ' computer.');
    }

    function endDaily() {
      if (!dailyActive) return;
      dailyActive = false;
      dailyDate = '';
      aiRandom = Math.random;
      mode = normalMode;
      difficulty = normalDifficulty;
      endless = normalEndless;
      newRound();
    }

    makeBoard();
    newRound();

    games.ttt = {
      title: title,
      activate: function () {
        render();
        if (over) {
          scheduleAutoNext(againBtn, newRound);
        } else if (mode === 'computer' && turn === 'O') scheduleAI();
        else cancelAutoNext();
      },
      deactivate: function () {
        cancelAutoNext();
        window.clearTimeout(aiTimer);
        thinking = false;
        if (dailyActive) endDaily();
        render();
      },
      startDaily: startDaily,
      endDaily: endDaily,
      reset: function () {
        stats = { wins: 0, draws: 0, losses: 0 };
        twoStats = { x: 0, draws: 0, o: 0 };
        try {
          localStorage.removeItem(STATS_KEY);
          localStorage.removeItem(TWO_STATS_KEY);
        } catch (err) {}
        newRound();
        status('Record reset. New round.');
      }
    };
  })();

  /* ======================================================================
     Fruit Merge
     ====================================================================== */

  (function fruitMerge() {
    const root = screens.fruit;
    if (!root) return;
    const canvas = $('fruit-canvas');
    if (!canvas) return;
    let ctx = canvas.getContext('2d');
    let aimFrame = 0;
    const scoreEl = $('fruit-score');
    const bestEl = $('fruit-best');
    const nextDot = $('fruit-next-dot');
    const nextName = $('fruit-next-name');
    const statusEl = $('fruit-status');
    const overlay = $('fruit-over');
    const finalScore = $('fruit-final-score');
    const finalBest = $('fruit-final-best');
    const againBtn = $('fruit-again');
    const newBtn = $('fruit-new');
    const title = $('fruit-title');
    const BEST_KEY = 'merge-games.fruit.best.v3';

    const W = 360;
    const H = 450;
    const LEFT = 16;
    const RIGHT = W - 16;
    const BOTTOM = H - 10;
    const TOP = 22;
    const DANGER = 112;
    const GRAVITY = 1200;
    const DROP_LOCK = 0.4;
    const DANGER_GRACE = 1.15;
    /* Suika scores the pair being consumed using triangular values:
       cherries pay 1, strawberries 3, and so on up to 66 for two watermelons. */
    const SCORES = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 66];

    /* The canonical eleven-fruit chain. Radii rise with the rank so the
       physics naturally makes larger fruit take more space. The tones are
       sampled from the fruit themselves instead of one shared ramp: cherry
       and strawberry split into crimson and vermilion, grapes keep their
       bloom, and the melon is a cantaloupe rather than another green ball. */
    const FRUITS = [
      { name: 'Cherry', value: 2, color: '#a8122b', light: '#e35a63', deep: '#4d0714', r: 13 },
      { name: 'Strawberry', value: 4, color: '#bf2434', light: '#f06a5f', deep: '#5c0c17', r: 16 },
      { name: 'Grapes', value: 8, color: '#5f3472', light: '#a97cc1', deep: '#2e1739', r: 20 },
      { name: 'Dekopon', value: 16, color: '#dd7a1e', light: '#f8b949', deep: '#8c3c07', r: 24 },
      { name: 'Persimmon', value: 32, color: '#d65f17', light: '#f2a04c', deep: '#7d3305', r: 29 },
      { name: 'Apple', value: 64, color: '#b02a29', light: '#e87a60', deep: '#5c1012', r: 34 },
      { name: 'Pear', value: 128, color: '#a1ac3b', light: '#d6dd7b', deep: '#5b6621', r: 40 },
      { name: 'Peach', value: 256, color: '#df8670', light: '#f8c4a9', deep: '#9a4738', r: 46 },
      { name: 'Pineapple', value: 512, color: '#c78c1c', light: '#e9c456', deep: '#7a510c', r: 52 },
      { name: 'Melon', value: 1024, color: '#ad9757', light: '#dbca95', deep: '#6a5b30', r: 58 },
      { name: 'Watermelon', value: 2048, color: '#2e6c3a', light: '#719f72', deep: '#12331f', r: 65 }
    ];

    // Number Merge keeps the same physics and chain, but every piece is a
    // numbered tile. The choice is a device setting, so it survives a restart
    // and travels with the JSON backup.
    let numberMode = Boolean(window.SixfoldSettings && window.SixfoldSettings.get('fruitNumbers'));

    // Keep the hand-picked fruit colours and recolour copies when the palette
    // changes, so the canvas follows the same six choices as Merge.
    const FRUIT_BASE = FRUITS.map(function (fruit) { return Object.assign({}, fruit); });

    function syncPalette() {
      // Fruit has its own natural colours. The app palette may recolour the
      // board, tubes and chrome, but a cherry should never turn teal.
      FRUITS.forEach(function (fruit, index) {
        const base = FRUIT_BASE[index];
        fruit.color = base.color;
        fruit.light = base.light;
        fruit.deep = base.deep;
      });
    }

    let fruits = [];
    let effects = [];
    let score = 0;
    let best = Number(load(BEST_KEY, 0)) || 0;
    let nextTier = 0;
    let dailyActive = false;
    let dailyDate = '';
    let dailySeed = '';
    let fruitRandom = Math.random;
    let aimX = W / 2;
    let over = false;
    let running = false;
    let raf = 0;
    let lastTime = 0;
    let dropLock = 0;
    let pointer = null;
    let nearTop = false;
    let warningShown = false;
    let ui = {};
    let dpr = 1;
    let backgroundCanvas = null;
    let backgroundCtx = null;
    let backgroundKey = '';
    let fruitSprites = [];

    function readUi() {
      const computed = getComputedStyle(document.documentElement);
      ui = {
        page: computed.getPropertyValue('--page').trim() || '#f6f1e8',
        panel: computed.getPropertyValue('--panel').trim() || '#e4d9c7',
        card: computed.getPropertyValue('--card').trim() || 'rgba(255,255,255,.8)',
        ink: computed.getPropertyValue('--ink').trim() || '#3b3833',
        muted: computed.getPropertyValue('--muted').trim() || '#6f665a',
        warn: computed.getPropertyValue('--warn').trim() || '#c94b35',
        line: computed.getPropertyValue('--line').trim() || 'rgba(94,76,45,.12)'
      };
    }

    function setupCanvas() {
      // A 2× backing store stays sharp on phones without the extra memory a
      // 2.5× canvas costs on every resize and page restore.
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      const dprChanged = nextDpr !== dpr;
      dpr = nextDpr;
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.aspectRatio = W + ' / ' + H;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      backgroundKey = '';
      if (!fruitSprites.length || dprChanged) buildFruitSprites();
    }

    function buildFruitSprites() {
      const previous = ctx;
      const sprites = [];
      FRUITS.forEach(function (def, tier) {
        const size = Math.ceil(def.r * 3.2);
        const sprite = document.createElement('canvas');
        sprite.width = Math.round(size * dpr);
        sprite.height = Math.round(size * dpr);
        const spriteCtx = sprite.getContext('2d');
        spriteCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx = spriteCtx;
        if (numberMode) paintNumber({ tier: tier, r: def.r, x: size / 2, y: size / 2, angle: 0 });
        else paintFruit({ tier: tier, r: def.r, x: size / 2, y: size / 2, angle: 0 });
        sprites.push({ canvas: sprite, size: size });
      });
      ctx = previous;
      fruitSprites = sprites;
    }

    function drawFruitSprite(fruit) {
      const sprite = fruitSprites[fruit.tier];
      if (!sprite) return;
      ctx.save();
      ctx.translate(fruit.x, fruit.y);
      // Numbered tiles stay upright: a rotated two looks like a different
      // digit, and the board has to be read at a glance.
      ctx.rotate(numberMode ? 0 : (fruit.angle || 0));
      ctx.drawImage(sprite.canvas, -sprite.size / 2, -sprite.size / 2, sprite.size, sprite.size);
      ctx.restore();
    }

    function drawBackgroundFrame() {
      if (!backgroundCanvas) {
        backgroundCanvas = document.createElement('canvas');
        backgroundCtx = backgroundCanvas.getContext('2d');
      }
      const key = [ui.page, ui.panel, ui.card, ui.line, ui.warn, ui.muted, nearTop, dpr].join('|');
      if (key !== backgroundKey) {
        const pixelWidth = Math.round(W * dpr);
        const pixelHeight = Math.round(H * dpr);
        if (backgroundCanvas.width !== pixelWidth || backgroundCanvas.height !== pixelHeight) {
          backgroundCanvas.width = pixelWidth;
          backgroundCanvas.height = pixelHeight;
        }
        backgroundCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const previous = ctx;
        ctx = backgroundCtx;
        drawBackground();
        ctx = previous;
        backgroundKey = key;
      }
      ctx.drawImage(backgroundCanvas, 0, 0, W, H);
    }

    function randomTier() {
      /* Smaller fruit dominate the queue so an early run does not get buried
         under three large drops in a row. Large fruit still appear; they are
         simply rarer, as in a tuned Suika-style opening. */
      const weights = [20, 22, 22, 19, 17];
      let roll = fruitRandom() * 100;
      for (let i = 0; i < weights.length; i += 1) {
        roll -= weights[i];
        if (roll < 0) return i;
      }
      return 0;
    }

    function saveBest() {
      save(BEST_KEY, best);
    }

    function setStatus(message) {
      if (statusEl && statusEl.textContent !== message) statusEl.textContent = message;
    }

    function updateHud() {
      if (scoreEl) scoreEl.textContent = String(score);
      if (bestEl) bestEl.textContent = String(best);
      const fruit = FRUITS[nextTier];
      if (nextDot) {
        // The dot previews the next piece's colour. The number itself is the
        // label beside it, so the tiny disc stays a swatch rather than a
        // second, harder-to-read copy of the same digit.
        nextDot.classList.remove('is-number');
        nextDot.textContent = '';
        if (numberMode) {
          nextDot.style.background = fruit.light;
          nextDot.style.boxShadow = 'inset 0 0 0 2px ' + fruit.color;
        } else {
          nextDot.style.background = 'radial-gradient(circle at 32% 28%, ' + fruit.light + ', ' + fruit.color + ' 58%, ' + fruit.deep + ')';
          nextDot.style.boxShadow = 'inset -2px -3px 0 rgba(0,0,0,.14)';
        }
      }
      if (nextName) nextName.textContent = numberMode ? String(fruit.value) : fruit.name;
      canvas.setAttribute('aria-label', numberMode
        ? 'Number Merge board. Score ' + score +
          '. Next tile: ' + fruit.value + '. Drag to aim, release to drop. Arrow keys aim, space drops.'
        : 'Fruit Merge board. Score ' + score +
          '. Next fruit: ' + fruit.name + '. Drag to aim, release to drop. Arrow keys aim, space drops.');
    }

    /* The mode is visible outside the canvas too: the hub card and the game
       header swap their name and art. Markup carries both versions so the
       translation pass sees both strings; the root attribute does the swap. */
    function syncModeUI() {
      const card = document.querySelector('.home-game[data-game="fruit"]');
      if (card) card.setAttribute('aria-label', localize(numberMode ? 'Play Number Merge' : 'Play Fruit Merge'));
      const stats = root.querySelector('.play-stats');
      if (stats) stats.setAttribute('aria-label', localize(numberMode ? 'Number Merge score' : 'Fruit Merge score'));
      if (current === 'fruit') updateDocumentTitle();
    }

    function newRun() {
      cancelAutoNext();
      fruits = [];
      effects = [];
      score = 0;
      nextTier = randomTier();
      aimX = W / 2;
      over = false;
      dropLock = 0;
      nearTop = false;
      warningShown = false;
      drag = null;
      if (overlay) overlay.hidden = true;
      if (window.MergeCelebrate) window.MergeCelebrate.clear(document.querySelector('.fruit-stage'));
      if (finalScore) finalScore.textContent = '0';
      if (finalBest) finalBest.textContent = String(best);
      updateHud();
      if (statusEl) statusEl.hidden = false;
      setStatus(numberMode
        ? 'Drag to aim. Release to drop. Match two of the same number.'
        : 'Drag to aim. Release to drop. Match two of the same fruit.');
      render(0);
    }

    function startLoop() {
      if (running) return;
      running = true;
      lastTime = 0;
      raf = window.requestAnimationFrame(loop);
    }

    function stopLoop() {
      running = false;
      window.cancelAnimationFrame(raf);
    }

    /* True when nothing is moving and no merge effect is still playing. */
    function atRest() {
      if (effects.length || dropLock > 0) return false;
      // The round is over: step() stops simulating, so its last velocities are
      // frozen and must not keep the frame loop alive behind the result card.
      if (over) return true;
      for (let i = 0; i < fruits.length; i += 1) {
        const fruit = fruits[i];
        if (Math.abs(fruit.vx) + Math.abs(fruit.vy) > 4) return false;
      }
      return true;
    }

    function loop(time) {
      if (!running) return;
      const delta = lastTime ? Math.min(0.033, (time - lastTime) / 1000) : 0.016;
      lastTime = time;
      step(delta);
      render(delta);
      /* A settled board needs no more frames. The next drop wakes the loop, so
         an idle game no longer holds a 60 fps draw loop open. */
      if (atRest()) {
        stopLoop();
        return;
      }
      raf = window.requestAnimationFrame(loop);
    }

    function makeFruit(tier, x, y) {
      return {
        x: x,
        y: y,
        vx: 0,
        vy: 0,
        r: FRUITS[tier].r,
        tier: tier,
        age: 0,
        mergeLock: 0,
        angle: (Math.random() - 0.5) * 0.3,
        spin: 0,
        dangerTime: 0,
        dead: false
      };
    }

    function resolvePair(a, b) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const minimum = a.r + b.r;
      let distance = Math.hypot(dx, dy);
      if (distance >= minimum) return;
      if (distance < 0.001) distance = 0.001;
      const nx = dx / distance;
      const ny = dy / distance;
      const overlap = minimum - distance;
      const invA = 1 / (a.r * a.r);
      const invB = 1 / (b.r * b.r);
      const total = invA + invB;
      a.x -= nx * overlap * (invA / total);
      a.y -= ny * overlap * (invA / total);
      b.x += nx * overlap * (invB / total);
      b.y += ny * overlap * (invB / total);

      const relativeX = b.vx - a.vx;
      const relativeY = b.vy - a.vy;
      const along = relativeX * nx + relativeY * ny;
      if (along < 0) {
        const impulse = -(1.04) * along / total;
        a.vx -= impulse * nx * invA;
        a.vy -= impulse * ny * invA;
        b.vx += impulse * nx * invB;
        b.vy += impulse * ny * invB;
      }
      const tangentX = -ny;
      const tangentY = nx;
      const tangentSpeed = relativeX * tangentX + relativeY * tangentY;
      const friction = tangentSpeed * 0.2;
      a.vx += friction * tangentX * (invA / total);
      a.vy += friction * tangentY * (invA / total);
      b.vx -= friction * tangentX * (invB / total);
      b.vy -= friction * tangentY * (invB / total);
    }

    function addMergeEffect(a, b, tier, points) {
      const x = (a.x + b.x) / 2;
      const y = (a.y + b.y) / 2;
      effects.push({ type: 'ring', x: x, y: y, r: Math.max(a.r, b.r), tier: tier, life: 0.42, max: 0.42 });
      for (let i = 0; i < 9; i += 1) {
        const angle = (Math.PI * 2 * i) / 9 + Math.random() * 0.4;
        const speed = 48 + Math.random() * 90;
        effects.push({
          type: 'spark', x: x, y: y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 30,
          r: 1.6 + Math.random() * 2.2, life: 0.38 + Math.random() * 0.25, max: 0.63, tier: tier
        });
      }
      effects.push({
        type: 'score', x: x, y: y - 8, text: '+' + points, life: 0.72, max: 0.72, tier: tier
      });
    }

    /* A larger fruit displaces the fruit around the contact point. This is a
       velocity impulse rather than a position nudge, so chain reactions can
       travel through a settled pile. */
    function scatterNeighbours(merged, first, second) {
      const growth = Math.max(2, merged.r - Math.max(first.r, second.r));
      const reach = merged.r + 8;
      fruits.forEach(function (other) {
        if (other === merged || other.dead) return;
        const dx = other.x - merged.x;
        const dy = other.y - merged.y;
        const distance = Math.hypot(dx, dy);
        if (distance > reach + other.r) return;
        const nx = distance > 0.001 ? dx / distance : 0;
        const ny = distance > 0.001 ? dy / distance : -1;
        const falloff = clamp(1 - distance / (reach + other.r), 0, 1);
        const push = growth * 18 * falloff;
        other.vx += nx * push;
        other.vy += ny * push;
      });
    }

    function mergePair(a, b, pending) {
      if (a.dead || b.dead) return;
      a.dead = true;
      b.dead = true;
      const newTier = a.tier + 1;
      const finalClear = newTier >= FRUITS.length;
      const points = SCORES[a.tier];
      const x = clamp((a.x + b.x) / 2, LEFT + FRUITS[Math.min(newTier, FRUITS.length - 1)].r, RIGHT - FRUITS[Math.min(newTier, FRUITS.length - 1)].r);
      const y = clamp((a.y + b.y) / 2, TOP + FRUITS[Math.min(newTier, FRUITS.length - 1)].r, BOTTOM - FRUITS[Math.min(newTier, FRUITS.length - 1)].r);
      pending.push({ tier: newTier, x: x, y: y, a: a, b: b });
      addMergeEffect(a, b, newTier, points);
      score += points;
      if (newTier === FRUITS.length - 1) {
        setStatus(numberMode
          ? FRUITS[newTier].value + '! You reached the top of the number chain.'
          : 'Watermelon! You reached the top of the fruit chain.');
        if (window.MergeHaptics) window.MergeHaptics.win();
        if (window.MergeCelebrate) {
          window.MergeCelebrate.win(document.querySelector('.fruit-stage'), {
            stamp: numberMode ? String(FRUITS[newTier].value) : 'WATERMELON'
          });
        }
      }
      if (finalClear) {
        setStatus(numberMode
          ? 'Two ' + FRUITS[FRUITS.length - 1].value + ' tiles cleared — +' + points + '!'
          : 'Two watermelons cleared — +' + points + '!');
      }
      if (score > best) {
        best = score;
        saveBest();
      }
      updateHud();
      coachEvent('fruit', 'merge', { tier: newTier });
      if (window.MergeHaptics) window.MergeHaptics.merge(newTier * 40);
    }

    function step(delta) {
      effects = effects.filter(function (effect) {
        effect.life -= delta;
        if (effect.type === 'spark') {
          effect.x += effect.vx * delta;
          effect.y += effect.vy * delta;
          effect.vy += 260 * delta;
          effect.vx *= 0.98;
        }
        return effect.life > 0;
      });

      if (over) return;
      dropLock = Math.max(0, dropLock - delta);

      fruits.forEach(function (fruit) {
        fruit.age += delta;
        fruit.mergeLock = Math.max(0, fruit.mergeLock - delta);
        fruit.vy += GRAVITY * delta;
        fruit.x += fruit.vx * delta;
        fruit.y += fruit.vy * delta;
        fruit.vx *= 0.998;
        fruit.spin += fruit.vx * delta * 0.018;
        fruit.angle += fruit.spin * delta;
        if (fruit.x - fruit.r < LEFT) {
          fruit.x = LEFT + fruit.r;
          fruit.vx = Math.abs(fruit.vx) * 0.18;
          fruit.spin *= 0.7;
        } else if (fruit.x + fruit.r > RIGHT) {
          fruit.x = RIGHT - fruit.r;
          fruit.vx = -Math.abs(fruit.vx) * 0.18;
          fruit.spin *= 0.7;
        }
        if (fruit.y + fruit.r > BOTTOM) {
          fruit.y = BOTTOM - fruit.r;
          if (fruit.vy > 0) fruit.vy *= -0.1;
          fruit.vx *= 0.9;
          fruit.spin *= 0.8;
          if (Math.abs(fruit.vy) < 7) fruit.vy = 0;
        }
      });

      const pending = [];
      for (let pass = 0; pass < 5; pass += 1) {
        for (let i = 0; i < fruits.length; i += 1) {
          const a = fruits[i];
          if (a.dead) continue;
          for (let j = i + 1; j < fruits.length; j += 1) {
            const b = fruits[j];
            if (b.dead) continue;
            // Most pairs do not touch; compare squared distance first so the
            // physics pass avoids a square root for every pair on every frame.
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const reach = a.r + b.r;
            if (dx * dx + dy * dy >= reach * reach) continue;
            if (a.tier === b.tier && a.mergeLock <= 0 && b.mergeLock <= 0 && a.age > 0.1 && b.age > 0.1) {
              mergePair(a, b, pending);
            } else if (!a.dead && !b.dead) {
              resolvePair(a, b);
            }
          }
        }
      }

      pending.forEach(function (item) {
        if (item.tier < FRUITS.length) {
          const fruit = makeFruit(item.tier, item.x, item.y);
          fruit.vx = (item.a.vx + item.b.vx) * 0.38;
          fruit.vy = Math.min((item.a.vy + item.b.vy) * 0.38, 70);
          fruit.mergeLock = 0.16;
          fruits.push(fruit);
          scatterNeighbours(fruit, item.a, item.b);
        }
      });
      fruits = fruits.filter(function (fruit) { return !fruit.dead; });

      nearTop = fruits.some(function (fruit) { return fruit.age > 0.8 && fruit.y - fruit.r < DANGER + 26; });
      fruits.forEach(function (fruit) {
        const speed = Math.hypot(fruit.vx, fruit.vy);
        if (fruit.age > 0.85 && fruit.y - fruit.r < DANGER && speed < 150) {
          fruit.dangerTime += delta;
        } else if (fruit.age > 0.2) {
          fruit.dangerTime = Math.max(0, fruit.dangerTime - delta * 1.6);
        }
      });
      if (fruits.some(function (fruit) { return fruit.dangerTime > DANGER_GRACE; })) {
        endRun();
        return;
      }

      if (nearTop && !warningShown) {
        warningShown = true;
        setStatus('Careful — the pile is close to the top.');
      } else if (!nearTop && warningShown) {
        warningShown = false;
        setStatus('Room again. Keep building pairs.');
      }
      if (fruits.length > 64) fruits = fruits.slice(-64);
    }

    function endRun() {
      if (over) return;
      over = true;
      if (window.MergeCoach) window.MergeCoach.complete('fruit');
      if (dailyActive && window.SixfoldDaily) window.SixfoldDaily.complete('fruit', { score: score }, dailyDate);
      else if (window.SixfoldProfile && window.SixfoldProfile.recordPlay) window.SixfoldProfile.recordPlay('fruit');
      if (overlay) overlay.hidden = false;
      if (finalScore) finalScore.textContent = String(score);
      if (finalBest) finalBest.textContent = String(best);
      setStatus('The pile reached the top. Start a fresh run.');
      if (statusEl) statusEl.hidden = true;
      if (window.MergeHaptics) window.MergeHaptics.over();
      if (window.MergeCelebrate) window.MergeCelebrate.clear(document.querySelector('.fruit-stage'));
      render(0);
      if (againBtn) againBtn.focus({ preventScroll: true });
      scheduleAutoNext(againBtn, beginNewRun);
    }

    function roundedPath(x, y, width, height, radius) {
      const r = Math.min(radius, width / 2, height / 2);
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + width - r, y);
      ctx.quadraticCurveTo(x + width, y, x + width, y + r);
      ctx.lineTo(x + width, y + height - r);
      ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
      ctx.lineTo(x + r, y + height);
      ctx.quadraticCurveTo(x, y + height, x, y + height - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    }

    function drawBackground() {
      ctx.clearRect(0, 0, W, H);
      ctx.save();
      ctx.fillStyle = ui.page;
      ctx.fillRect(0, 0, W, H);

      roundedPath(LEFT - 2, TOP - 12, RIGHT - LEFT + 4, BOTTOM - TOP + 18, 20);
      ctx.fillStyle = ui.panel;
      ctx.shadowColor = 'rgba(70, 48, 22, 0.2)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 12;
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.strokeStyle = ui.line;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const inner = ctx.createLinearGradient(0, TOP, 0, BOTTOM);
      inner.addColorStop(0, ui.page);
      inner.addColorStop(1, ui.card);
      roundedPath(LEFT + 4, TOP + 2, RIGHT - LEFT - 8, BOTTOM - TOP + 2, 15);
      ctx.fillStyle = inner;
      ctx.fill();

      // Glass: a broad soft sheen down each side, a bright rim and a thicker
      // base lip. Kept as paint, not blur, so it stays cheap on phones.
      const glass = ctx.createLinearGradient(LEFT, 0, RIGHT, 0);
      glass.addColorStop(0, 'rgba(255, 255, 255, 0.26)');
      glass.addColorStop(0.12, 'rgba(255, 255, 255, 0.07)');
      glass.addColorStop(0.5, 'rgba(255, 255, 255, 0)');
      glass.addColorStop(0.86, 'rgba(255, 255, 255, 0.05)');
      glass.addColorStop(1, 'rgba(255, 255, 255, 0.2)');
      roundedPath(LEFT + 4, TOP + 2, RIGHT - LEFT - 8, BOTTOM - TOP + 2, 15);
      ctx.fillStyle = glass;
      ctx.fill();

      roundedPath(LEFT + 6, TOP + 4, RIGHT - LEFT - 12, BOTTOM - TOP - 2, 13);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      roundedPath(LEFT + 18, BOTTOM - 6, RIGHT - LEFT - 36, 8, 4);
      ctx.fillStyle = 'rgba(94, 76, 45, 0.07)';
      ctx.fill();

      if (nearTop) {
        const warning = ctx.createLinearGradient(0, TOP, 0, DANGER + 34);
        warning.addColorStop(0, 'rgba(201, 75, 53, 0.16)');
        warning.addColorStop(1, 'rgba(201, 75, 53, 0)');
        ctx.fillStyle = warning;
        ctx.fillRect(LEFT + 4, TOP + 2, RIGHT - LEFT - 8, DANGER - TOP + 32);
      }

      ctx.strokeStyle = nearTop ? ui.warn : 'rgba(201, 75, 53, 0.48)';
      ctx.lineWidth = 1.3;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(LEFT + 8, DANGER);
      ctx.lineTo(RIGHT - 8, DANGER);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = nearTop ? ui.warn : ui.muted;
      ctx.font = '800 8px ' + FONT;
      ctx.textAlign = 'left';
      ctx.fillText(nearTop ? 'DANGER — MERGE TO MAKE ROOM' : 'KEEP BELOW', LEFT + 12, DANGER - 7);
      ctx.restore();
    }

    /* ---------- fruit paint ----------
       A sprite is painted once per size and then drawn as an image, so the art
       can afford real modeling: a light side, a shadow that wraps the lower
       right, bounce along the rim and one small specular catch. Each fruit
       owns its silhouette and its skin sits inside that clip, so a strawberry
       seed or a watermelon stripe follows the fruit rather than a bounding
       circle. */

    // A deterministic scatter keeps every rebuild of a sprite identical to the
    // one the reader saw before a resize.
    function scatter(seed) {
      let state = seed % 2147483647;
      if (state <= 0) state += 2147483646;
      return function () {
        state = (state * 16807) % 2147483647;
        return (state - 1) / 2147483646;
      };
    }

    function fruitBody(tier, r) {
      ctx.beginPath();
      if (tier === 1) {
        // Strawberry: broad shoulders, a soft waist and a pointed tip.
        ctx.moveTo(0, r * 0.97);
        ctx.bezierCurveTo(-r * 0.48, r * 0.78, -r * 0.9, r * 0.36, -r * 0.88, -r * 0.08);
        ctx.bezierCurveTo(-r * 0.86, -r * 0.54, -r * 0.42, -r * 0.8, 0, -r * 0.78);
        ctx.bezierCurveTo(r * 0.42, -r * 0.8, r * 0.86, -r * 0.54, r * 0.88, -r * 0.08);
        ctx.bezierCurveTo(r * 0.9, r * 0.36, r * 0.48, r * 0.78, 0, r * 0.97);
      } else if (tier === 3) {
        // Dekopon: a wide mandarin with the small neck that names it.
        ctx.ellipse(0, r * 0.03, r * 0.96, r * 0.9, 0, 0, Math.PI * 2);
      } else if (tier === 4) {
        // Persimmon: squat, with a broad shoulder under the calyx.
        ctx.ellipse(0, r * 0.04, r * 0.94, r * 0.82, 0, 0, Math.PI * 2);
      } else if (tier === 5) {
        // Apple: two shoulders around the stem well, narrowing at the base.
        ctx.moveTo(0, -r * 0.5);
        ctx.bezierCurveTo(r * 0.3, -r * 0.88, r * 0.82, -r * 0.7, r * 0.88, -r * 0.12);
        ctx.bezierCurveTo(r * 0.94, r * 0.46, r * 0.5, r * 0.9, 0, r * 0.9);
        ctx.bezierCurveTo(-r * 0.5, r * 0.9, -r * 0.94, r * 0.46, -r * 0.88, -r * 0.12);
        ctx.bezierCurveTo(-r * 0.82, -r * 0.7, -r * 0.3, -r * 0.88, 0, -r * 0.5);
      } else if (tier === 6) {
        // Pear: a narrow neck over a wide, low body.
        ctx.moveTo(0, r * 0.96);
        ctx.bezierCurveTo(-r * 0.6, r * 0.94, -r * 0.9, r * 0.5, -r * 0.74, r * 0.06);
        ctx.bezierCurveTo(-r * 0.62, -r * 0.26, -r * 0.36, -r * 0.42, -r * 0.3, -r * 0.72);
        ctx.bezierCurveTo(-r * 0.26, -r * 0.96, r * 0.26, -r * 0.96, r * 0.3, -r * 0.72);
        ctx.bezierCurveTo(r * 0.36, -r * 0.42, r * 0.62, -r * 0.26, r * 0.74, r * 0.06);
        ctx.bezierCurveTo(r * 0.9, r * 0.5, r * 0.6, r * 0.94, 0, r * 0.96);
      } else if (tier === 7) {
        // Peach: a rounded heart, a little broader than it is tall.
        ctx.moveTo(0, -r * 0.84);
        ctx.bezierCurveTo(r * 0.5, -r * 0.9, r * 0.9, -r * 0.42, r * 0.88, r * 0.1);
        ctx.bezierCurveTo(r * 0.86, r * 0.68, r * 0.42, r * 0.94, 0, r * 0.94);
        ctx.bezierCurveTo(-r * 0.42, r * 0.94, -r * 0.86, r * 0.68, -r * 0.88, r * 0.1);
        ctx.bezierCurveTo(-r * 0.9, -r * 0.42, -r * 0.5, -r * 0.9, 0, -r * 0.84);
      } else if (tier === 8) {
        // Pineapple: a tall barrel, a little fuller below the crown.
        ctx.ellipse(0, r * 0.1, r * 0.76, r * 0.9, 0, 0, Math.PI * 2);
      } else {
        // Melon and watermelon are the true spheres of the chain.
        ctx.arc(0, 0, r * 0.98, 0, Math.PI * 2);
      }
      ctx.closePath();
    }

    function paintStem(path, width) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(79, 55, 26, 0.95)';
      ctx.lineWidth = width;
      ctx.beginPath();
      path();
      ctx.stroke();
      ctx.strokeStyle = 'rgba(184, 146, 88, 0.5)';
      ctx.lineWidth = Math.max(0.5, width * 0.34);
      ctx.stroke();
      ctx.restore();
    }

    function paintLeaf(x, y, size, angle, colors) {
      const tones = colors || ['#94b56e', '#628b46', '#3c602c'];
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      const sheen = ctx.createLinearGradient(0, 0, size, 0);
      sheen.addColorStop(0, tones[0]);
      sheen.addColorStop(0.55, tones[1]);
      sheen.addColorStop(1, tones[2]);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(size * 0.44, -size * 0.43, size, -size * 0.05);
      ctx.quadraticCurveTo(size * 0.42, size * 0.37, 0, 0);
      ctx.fillStyle = sheen;
      ctx.fill();
      ctx.strokeStyle = 'rgba(39, 62, 27, 0.34)';
      ctx.lineWidth = Math.max(0.6, size * 0.03);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(size * 0.07, -size * 0.02);
      ctx.quadraticCurveTo(size * 0.5, -size * 0.06, size * 0.94, -size * 0.04);
      ctx.strokeStyle = 'rgba(232, 248, 204, 0.38)';
      ctx.lineWidth = Math.max(0.45, size * 0.022);
      ctx.stroke();
      ctx.restore();
    }

    function paintContact(r) {
      const width = 0.86;
      ctx.save();
      ctx.translate(0, r * 0.9);
      ctx.scale(1, 0.3);
      const shade = ctx.createRadialGradient(0, 0, r * 0.06, 0, 0, r * width);
      shade.addColorStop(0, 'rgba(48, 31, 14, 0.3)');
      shade.addColorStop(0.55, 'rgba(48, 31, 14, 0.13)');
      shade.addColorStop(1, 'rgba(48, 31, 14, 0)');
      ctx.beginPath();
      ctx.arc(0, 0, r * width, 0, Math.PI * 2);
      ctx.fillStyle = shade;
      ctx.fill();
      ctx.restore();
    }

    function bodyPaint(def, r) {
      const body = ctx.createLinearGradient(-r * 0.72, -r * 0.92, r * 0.86, r * 0.96);
      body.addColorStop(0, def.light);
      body.addColorStop(0.38, def.color);
      body.addColorStop(1, def.deep);
      return body;
    }

    // Assumes the body path is current. The falloff, bounce and two highlights
    // are what turn a flat silhouette into a volume; all of it is painted once.
    function paintVolume(r) {
      ctx.save();
      ctx.clip();

      const falloff = ctx.createLinearGradient(-r * 0.3, -r * 0.5, r * 0.92, r * 0.98);
      falloff.addColorStop(0, 'rgba(36, 15, 6, 0)');
      falloff.addColorStop(0.48, 'rgba(36, 15, 6, 0.08)');
      falloff.addColorStop(1, 'rgba(36, 15, 6, 0.4)');
      ctx.fillStyle = falloff;
      ctx.fillRect(-r * 1.6, -r * 1.6, r * 3.2, r * 3.2);

      const bounce = ctx.createLinearGradient(r * 0.05, r * 0.1, r * 0.95, r * 0.98);
      bounce.addColorStop(0, 'rgba(255, 244, 216, 0)');
      bounce.addColorStop(0.62, 'rgba(255, 244, 216, 0.04)');
      bounce.addColorStop(1, 'rgba(255, 244, 216, 0.34)');
      ctx.fillStyle = bounce;
      ctx.fillRect(-r * 1.6, -r * 1.6, r * 3.2, r * 3.2);

      const soft = ctx.createRadialGradient(-r * 0.36, -r * 0.44, r * 0.04, -r * 0.3, -r * 0.38, r * 0.72);
      soft.addColorStop(0, 'rgba(255, 253, 242, 0.5)');
      soft.addColorStop(0.36, 'rgba(255, 253, 242, 0.13)');
      soft.addColorStop(1, 'rgba(255, 253, 242, 0)');
      ctx.beginPath();
      ctx.ellipse(-r * 0.38, -r * 0.46, r * 0.42, r * 0.3, -0.55, 0, Math.PI * 2);
      ctx.fillStyle = soft;
      ctx.fill();

      const catchLight = ctx.createRadialGradient(-r * 0.52, -r * 0.56, 0, -r * 0.52, -r * 0.56, r * 0.13);
      catchLight.addColorStop(0, 'rgba(255, 255, 250, 0.9)');
      catchLight.addColorStop(0.55, 'rgba(255, 255, 250, 0.34)');
      catchLight.addColorStop(1, 'rgba(255, 255, 250, 0)');
      ctx.beginPath();
      ctx.ellipse(-r * 0.52, -r * 0.56, r * 0.11, r * 0.065, -0.6, 0, Math.PI * 2);
      ctx.fillStyle = catchLight;
      ctx.fill();

      ctx.restore();
    }

    function paintBody(def, r, tier) {
      fruitBody(tier, r);
      ctx.fillStyle = bodyPaint(def, r);
      ctx.fill();
      paintVolume(r);
      fruitBody(tier, r);
      ctx.strokeStyle = 'rgba(49, 27, 10, 0.16)';
      ctx.lineWidth = Math.max(0.7, r * 0.016);
      ctx.stroke();
    }

    function clippedTo(tier, r, paint) {
      ctx.save();
      fruitBody(tier, r);
      ctx.clip();
      paint();
      ctx.restore();
    }

    function paintCherries(def, r) {
      const left = { x: -r * 0.4, y: r * 0.26, size: r * 0.54 };
      const right = { x: r * 0.44, y: r * 0.2, size: r * 0.48 };

      function contact(cx, cy, size) {
        ctx.save();
        ctx.translate(cx, cy + size * 0.92);
        ctx.scale(1, 0.3);
        const shade = ctx.createRadialGradient(0, 0, size * 0.05, 0, 0, size * 0.9);
        shade.addColorStop(0, 'rgba(48, 31, 14, 0.24)');
        shade.addColorStop(1, 'rgba(48, 31, 14, 0)');
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.9, 0, Math.PI * 2);
        ctx.fillStyle = shade;
        ctx.fill();
        ctx.restore();
      }

      function cherry(cx, cy, size) {
        const body = ctx.createRadialGradient(cx - size * 0.36, cy - size * 0.42, size * 0.05, cx, cy, size * 1.02);
        body.addColorStop(0, def.light);
        body.addColorStop(0.46, def.color);
        body.addColorStop(1, def.deep);
        ctx.beginPath();
        ctx.arc(cx, cy, size, 0, Math.PI * 2);
        ctx.fillStyle = body;
        ctx.fill();

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, size, 0, Math.PI * 2);
        ctx.clip();
        const falloff = ctx.createLinearGradient(cx - size * 0.4, cy - size * 0.4, cx + size * 0.9, cy + size * 0.9);
        falloff.addColorStop(0, 'rgba(36, 15, 6, 0)');
        falloff.addColorStop(0.55, 'rgba(36, 15, 6, 0.08)');
        falloff.addColorStop(1, 'rgba(36, 15, 6, 0.38)');
        ctx.fillStyle = falloff;
        ctx.fillRect(cx - size * 1.2, cy - size * 1.2, size * 2.4, size * 2.4);

        const bounce = ctx.createLinearGradient(cx, cy, cx + size * 0.95, cy + size * 0.95);
        bounce.addColorStop(0, 'rgba(255, 244, 216, 0)');
        bounce.addColorStop(0.62, 'rgba(255, 244, 216, 0.05)');
        bounce.addColorStop(1, 'rgba(255, 244, 216, 0.3)');
        ctx.fillStyle = bounce;
        ctx.fillRect(cx - size * 1.2, cy - size * 1.2, size * 2.4, size * 2.4);

        const gloss = ctx.createRadialGradient(cx - size * 0.38, cy - size * 0.44, 0, cx - size * 0.38, cy - size * 0.44, size * 0.4);
        gloss.addColorStop(0, 'rgba(255, 255, 248, 0.85)');
        gloss.addColorStop(0.4, 'rgba(255, 255, 248, 0.16)');
        gloss.addColorStop(1, 'rgba(255, 255, 248, 0)');
        ctx.beginPath();
        ctx.ellipse(cx - size * 0.38, cy - size * 0.44, size * 0.22, size * 0.15, -0.55, 0, Math.PI * 2);
        ctx.fillStyle = gloss;
        ctx.fill();
        ctx.restore();

        // The stem well sits in a shallow dimple at the top of the fruit.
        ctx.beginPath();
        ctx.ellipse(cx, cy - size * 0.72, size * 0.26, size * 0.1, 0, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(62, 8, 17, 0.32)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(49, 27, 10, 0.18)';
        ctx.lineWidth = Math.max(0.6, size * 0.03);
        ctx.beginPath();
        ctx.arc(cx, cy, size, 0, Math.PI * 2);
        ctx.stroke();
      }

      contact(left.x, left.y, left.size);
      contact(right.x, right.y, right.size);

      paintStem(function () {
        ctx.moveTo(left.x, left.y - left.size * 0.66);
        ctx.quadraticCurveTo(left.x + r * 0.24, -r * 0.92, r * 0.14, -r * 1.02);
      }, Math.max(1.2, r * 0.068));
      paintStem(function () {
        ctx.moveTo(right.x, right.y - right.size * 0.66);
        ctx.quadraticCurveTo(right.x - r * 0.02, -r * 0.88, r * 0.14, -r * 1.02);
      }, Math.max(1.1, r * 0.06));
      paintLeaf(r * 0.16, -r * 1.02, r * 0.46, -0.5);

      cherry(right.x, right.y, right.size);
      cherry(left.x, left.y, left.size);
    }

    function paintStrawberrySkin(r) {
      clippedTo(1, r, function () {
        const rows = [-0.56, -0.34, -0.12, 0.1, 0.32, 0.54, 0.74];
        rows.forEach(function (row, rowIndex) {
          const count = rowIndex < 2 ? 3 : 4;
          for (let i = 0; i < count; i += 1) {
            const spread = 1.42 - Math.abs(row) * 0.5;
            const x = ((i + 0.5) / count - 0.5) * r * spread + (rowIndex % 2 ? r * 0.05 : 0);
            const y = row * r;
            ctx.beginPath();
            ctx.ellipse(x, y, r * 0.048, r * 0.07, 0.14, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(89, 11, 20, 0.35)';
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(x, y - r * 0.012, r * 0.032, r * 0.05, 0.14, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(255, 232, 178, 0.9)';
            ctx.fill();
          }
        });
      });

      // The calyx is the leafy star at the shoulder, with a short stem nub.
      for (let i = 0; i < 6; i += 1) {
        paintLeaf(0, -r * 0.74, r * 0.44, (i / 6) * Math.PI * 2 - Math.PI / 2, ['#8eae62', '#5d7f3d', '#39552a']);
      }
      ctx.beginPath();
      ctx.arc(0, -r * 0.76, r * 0.1, 0, Math.PI * 2);
      ctx.fillStyle = '#4a6b34';
      ctx.fill();
      paintStem(function () {
        ctx.moveTo(0, -r * 0.82);
        ctx.quadraticCurveTo(r * 0.03, -r * 1.0, r * 0.14, -r * 1.02);
      }, Math.max(1, r * 0.055));
    }

    function paintGrapes(def, r) {
      ctx.save();
      ctx.translate(0, r * 0.02);
      ctx.scale(1, 0.3);
      const contact = ctx.createRadialGradient(0, r * 0.95, r * 0.1, 0, r * 0.95, r * 0.95);
      contact.addColorStop(0, 'rgba(48, 31, 14, 0.26)');
      contact.addColorStop(1, 'rgba(48, 31, 14, 0)');
      ctx.beginPath();
      ctx.arc(0, r * 0.95, r * 0.95, 0, Math.PI * 2);
      ctx.fillStyle = contact;
      ctx.fill();
      ctx.restore();

      // A dark mass behind the bunch closes the gaps without changing its
      // silhouette; the grapes then read as one cluster, not loose beads.
      ctx.beginPath();
      ctx.ellipse(0, r * 0.06, r * 0.66, r * 0.76, 0, 0, Math.PI * 2);
      ctx.fillStyle = def.deep;
      ctx.fill();

      const grapes = [
        [-0.24, -0.58], [0.2, -0.56],
        [-0.46, -0.32], [-0.02, -0.32], [0.44, -0.3],
        [-0.54, -0.02], [-0.18, -0.02], [0.18, -0.02], [0.52, 0.02],
        [-0.4, 0.28], [-0.04, 0.3], [0.34, 0.28],
        [-0.2, 0.56], [0.16, 0.56],
        [0, 0.8]
      ];
      grapes.forEach(function (grape, index) {
        const gx = grape[0] * r;
        const gy = grape[1] * r;
        const gr = r * (0.235 + (index % 3) * 0.008);
        const body = ctx.createRadialGradient(gx - gr * 0.4, gy - gr * 0.44, gr * 0.05, gx, gy, gr * 1.02);
        body.addColorStop(0, def.light);
        body.addColorStop(0.5, def.color);
        body.addColorStop(1, def.deep);
        ctx.beginPath();
        ctx.arc(gx, gy, gr, 0, Math.PI * 2);
        ctx.fillStyle = body;
        ctx.fill();
        ctx.strokeStyle = 'rgba(44, 20, 58, 0.2)';
        ctx.lineWidth = Math.max(0.5, r * 0.012);
        ctx.stroke();

        const gloss = ctx.createRadialGradient(gx - gr * 0.36, gy - gr * 0.4, 0, gx - gr * 0.36, gy - gr * 0.4, gr * 0.34);
        gloss.addColorStop(0, 'rgba(255, 250, 255, 0.72)');
        gloss.addColorStop(0.45, 'rgba(255, 250, 255, 0.12)');
        gloss.addColorStop(1, 'rgba(255, 250, 255, 0)');
        ctx.beginPath();
        ctx.ellipse(gx - gr * 0.36, gy - gr * 0.42, gr * 0.18, gr * 0.11, -0.6, 0, Math.PI * 2);
        ctx.fillStyle = gloss;
        ctx.fill();
      });

      // A faint bloom, like the dust on a just-picked bunch.
      ctx.beginPath();
      ctx.ellipse(-r * 0.12, -r * 0.12, r * 0.62, r * 0.6, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(226, 218, 236, 0.07)';
      ctx.fill();

      paintStem(function () {
        ctx.moveTo(0, -r * 0.52);
        ctx.quadraticCurveTo(r * 0.06, -r * 0.94, r * 0.3, -r * 0.96);
      }, Math.max(1.4, r * 0.06));
      paintLeaf(r * 0.32, -r * 0.94, r * 0.5, -0.3);
    }

    function paintCitrusSkin(r) {
      clippedTo(3, r, function () {
        const rand = scatter(37);
        for (let i = 0; i < 84; i += 1) {
          const angle = rand() * Math.PI * 2;
          const distance = Math.sqrt(rand()) * r * 0.9;
          const x = Math.cos(angle) * distance;
          const y = Math.sin(angle) * distance * 0.92;
          ctx.beginPath();
          ctx.arc(x, y, r * (0.011 + rand() * 0.015), 0, Math.PI * 2);
          ctx.fillStyle = rand() > 0.42 ? 'rgba(137, 60, 7, 0.18)' : 'rgba(255, 231, 170, 0.2)';
          ctx.fill();
        }
      });
      ctx.beginPath();
      ctx.ellipse(0, -r * 0.84, r * 0.2, r * 0.07, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(116, 62, 15, 0.55)';
      ctx.fill();
      paintStem(function () {
        ctx.moveTo(0, -r * 0.86);
        ctx.quadraticCurveTo(-r * 0.04, -r * 1.02, r * 0.16, -r * 1.04);
      }, Math.max(1, r * 0.045));
      paintLeaf(r * 0.18, -r * 1.03, r * 0.52, -0.25);
    }

    function paintPersimmonSkin(r) {
      clippedTo(4, r, function () {
        ctx.strokeStyle = 'rgba(108, 40, 6, 0.16)';
        ctx.lineWidth = Math.max(0.7, r * 0.02);
        for (let i = -1.5; i <= 1.5; i += 1) {
          ctx.beginPath();
          ctx.moveTo(i * r * 0.34, -r * 0.62);
          ctx.quadraticCurveTo(i * r * 0.46, r * 0.05, i * r * 0.3, r * 0.7);
          ctx.stroke();
        }
      });
      // Four broad sepals and the stem sit in the fruit's flat crown.
      for (let i = 0; i < 4; i += 1) {
        paintLeaf(0, -r * 0.64, r * 0.52, -Math.PI / 2 + (i - 1.5) * 0.84, ['#a3a45f', '#767a3e', '#4c5026']);
      }
      ctx.beginPath();
      ctx.arc(0, -r * 0.66, r * 0.13, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(74, 78, 38, 0.9)';
      ctx.fill();
      paintStem(function () {
        ctx.moveTo(0, -r * 0.72);
        ctx.quadraticCurveTo(-r * 0.04, -r * 0.94, r * 0.1, -r * 0.98);
      }, Math.max(1.2, r * 0.05));
    }

    function paintAppleSkin(r) {
      clippedTo(5, r, function () {
        const well = ctx.createRadialGradient(0, -r * 0.56, 0, 0, -r * 0.5, r * 0.34);
        well.addColorStop(0, 'rgba(74, 12, 12, 0.42)');
        well.addColorStop(1, 'rgba(74, 12, 12, 0)');
        ctx.beginPath();
        ctx.ellipse(0, -r * 0.54, r * 0.3, r * 0.16, 0, 0, Math.PI * 2);
        ctx.fillStyle = well;
        ctx.fill();

        ctx.strokeStyle = 'rgba(122, 24, 24, 0.2)';
        ctx.lineWidth = Math.max(0.7, r * 0.018);
        for (let i = -2; i <= 2; i += 1) {
          ctx.beginPath();
          ctx.moveTo(i * r * 0.26, -r * 0.5);
          ctx.quadraticCurveTo(i * r * 0.42, r * 0.06, i * r * 0.24, r * 0.62);
          ctx.stroke();
        }
        const rand = scatter(19);
        for (let i = 0; i < 26; i += 1) {
          const angle = rand() * Math.PI * 2;
          const distance = Math.sqrt(rand()) * r * 0.82;
          ctx.beginPath();
          ctx.arc(Math.cos(angle) * distance, Math.sin(angle) * distance, r * 0.012, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255, 222, 186, 0.34)';
          ctx.fill();
        }
      });
      paintStem(function () {
        ctx.moveTo(0, -r * 0.56);
        ctx.quadraticCurveTo(-r * 0.04, -r * 0.9, r * 0.14, -r * 0.98);
      }, Math.max(1.3, r * 0.05));
      paintLeaf(r * 0.1, -r * 0.92, r * 0.5, -0.42);
    }

    function paintPearSkin(r) {
      clippedTo(6, r, function () {
        const rand = scatter(23);
        for (let i = 0; i < 58; i += 1) {
          const angle = rand() * Math.PI * 2;
          const distance = Math.sqrt(rand()) * r * 0.86;
          const x = Math.cos(angle) * distance * 0.9;
          const y = Math.sin(angle) * distance;
          ctx.beginPath();
          ctx.arc(x, y, r * (0.012 + rand() * 0.018), 0, Math.PI * 2);
          ctx.fillStyle = rand() > 0.5 ? 'rgba(95, 104, 32, 0.3)' : 'rgba(240, 241, 174, 0.3)';
          ctx.fill();
        }
        // A soft russet blush on the sun side.
        const blush = ctx.createRadialGradient(-r * 0.34, -r * 0.2, r * 0.04, -r * 0.3, -r * 0.15, r * 0.6);
        blush.addColorStop(0, 'rgba(180, 132, 48, 0.14)');
        blush.addColorStop(1, 'rgba(180, 132, 48, 0)');
        ctx.fillStyle = blush;
        ctx.fillRect(-r, -r, r * 2, r * 2);
      });
      paintStem(function () {
        ctx.moveTo(0, -r * 0.9);
        ctx.quadraticCurveTo(-r * 0.04, -r * 1.04, r * 0.1, -r * 1.06);
      }, Math.max(1.2, r * 0.045));
      paintLeaf(r * 0.06, -r * 0.98, r * 0.46, -0.55);
    }

    function paintPeachSkin(r) {
      clippedTo(7, r, function () {
        // The cleft is a soft valley, darkest just off the centre line.
        ctx.strokeStyle = 'rgba(126, 45, 34, 0.3)';
        ctx.lineWidth = Math.max(1, r * 0.026);
        ctx.beginPath();
        ctx.moveTo(-r * 0.04, -r * 0.74);
        ctx.bezierCurveTo(r * 0.12, -r * 0.2, r * 0.02, r * 0.4, -r * 0.06, r * 0.8);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(255, 220, 200, 0.22)';
        ctx.lineWidth = Math.max(0.6, r * 0.014);
        ctx.beginPath();
        ctx.moveTo(r * 0.02, -r * 0.72);
        ctx.bezierCurveTo(r * 0.18, -r * 0.18, r * 0.08, r * 0.42, 0, r * 0.78);
        ctx.stroke();

        // Peach skin is matte; a light dusting kills the last plastic sheen.
        ctx.fillStyle = 'rgba(255, 229, 210, 0.1)';
        ctx.fillRect(-r, -r, r * 2, r * 2);
        const rand = scatter(29);
        for (let i = 0; i < 40; i += 1) {
          const angle = rand() * Math.PI * 2;
          const distance = Math.sqrt(rand()) * r * 0.8;
          ctx.beginPath();
          ctx.arc(Math.cos(angle) * distance, Math.sin(angle) * distance, r * 0.011, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255, 236, 218, 0.28)';
          ctx.fill();
        }
      });
      paintLeaf(-r * 0.06, -r * 0.8, r * 0.5, -0.9);
    }

    function paintPineappleSkin(r) {
      clippedTo(8, r, function () {
        ctx.strokeStyle = 'rgba(103, 65, 9, 0.34)';
        ctx.lineWidth = Math.max(0.7, r * 0.016);
        for (let i = -3; i <= 3; i += 1) {
          ctx.beginPath();
          ctx.moveTo(i * r * 0.34 - r * 0.9, -r * 0.95);
          ctx.quadraticCurveTo(i * r * 0.28, 0, i * r * 0.34 + r * 0.9, r * 1.0);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(i * r * 0.34 + r * 0.9, -r * 0.95);
          ctx.quadraticCurveTo(i * r * 0.28, 0, i * r * 0.34 - r * 0.9, r * 1.0);
          ctx.stroke();
        }
        // Each diamond carries a small dry eye, which is what makes the
        // rind read as a pineapple rather than a textured ball.
        for (let row = -3; row <= 3; row += 1) {
          for (let col = -2; col <= 2; col += 1) {
            const x = col * r * 0.34 + (row % 2 ? r * 0.17 : 0);
            const y = row * r * 0.3 + r * 0.06;
            if (Math.abs(x) > r * 0.62) continue;
            ctx.beginPath();
            ctx.moveTo(x, y - r * 0.05);
            ctx.lineTo(x + r * 0.05, y + r * 0.04);
            ctx.lineTo(x, y + r * 0.07);
            ctx.lineTo(x - r * 0.05, y + r * 0.04);
            ctx.closePath();
            ctx.fillStyle = 'rgba(103, 63, 8, 0.5)';
            ctx.fill();
            ctx.beginPath();
            ctx.arc(x - r * 0.01, y - r * 0.005, r * 0.014, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(240, 208, 122, 0.55)';
            ctx.fill();
          }
        }
      });

      // The crown is a fan of stiff, pointed leaves.
      for (let i = 0; i < 9; i += 1) {
        const angle = -Math.PI / 2 + (i - 4) * 0.24;
        const size = r * (i === 4 ? 0.56 : 0.46 - Math.abs(i - 4) * 0.02);
        paintLeaf(0, -r * 0.72, size, angle, ['#8fb163', '#5b813c', '#345524']);
      }
      ctx.beginPath();
      ctx.ellipse(0, -r * 0.76, r * 0.26, r * 0.1, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(96, 68, 20, 0.55)';
      ctx.fill();
    }

    function paintMelonSkin(r) {
      clippedTo(9, r, function () {
        const rand = scatter(41);
        // Cantaloupe netting is a web of short raised cords. Many small arcs
        // at mixed angles read as a rind; a few long curves read as string
        // wrapped around a ball, which is the wrong fruit.
        for (let i = 0; i < 36; i += 1) {
          const angle = rand() * Math.PI * 2;
          const distance = Math.sqrt(rand()) * r * 0.84;
          const cx = Math.cos(angle) * distance;
          const cy = Math.sin(angle) * distance * 0.94;
          const length = r * (0.16 + rand() * 0.22);
          const tilt = rand() * Math.PI;
          const bow = (rand() - 0.5) * length * 0.6;
          const x1 = cx - Math.cos(tilt) * length * 0.5;
          const y1 = cy - Math.sin(tilt) * length * 0.5;
          const x2 = cx + Math.cos(tilt) * length * 0.5;
          const y2 = cy + Math.sin(tilt) * length * 0.5;
          const mx = cx - Math.sin(tilt) * bow;
          const my = cy + Math.cos(tilt) * bow;

          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.quadraticCurveTo(mx, my, x2, y2);
          ctx.strokeStyle = 'rgba(80, 66, 28, 0.26)';
          ctx.lineWidth = Math.max(1.4, r * 0.028);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(x1 - r * 0.008, y1 - r * 0.008);
          ctx.quadraticCurveTo(mx - r * 0.008, my - r * 0.008, x2 - r * 0.008, y2 - r * 0.008);
          ctx.strokeStyle = 'rgba(240, 230, 194, 0.55)';
          ctx.lineWidth = Math.max(0.7, r * 0.013);
          ctx.stroke();
        }

        // A handful of cords cross the whole face so the web connects.
        for (let i = 0; i < 5; i += 1) {
          const y = (rand() - 0.5) * r * 1.3;
          const bow = (rand() - 0.5) * r * 0.4;
          ctx.beginPath();
          ctx.moveTo(-r * 0.92, y);
          ctx.quadraticCurveTo(0, y + bow, r * 0.92, y + bow * 0.2);
          ctx.strokeStyle = 'rgba(80, 66, 28, 0.22)';
          ctx.lineWidth = Math.max(1.2, r * 0.024);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(-r * 0.9, y - r * 0.01);
          ctx.quadraticCurveTo(0, y + bow - r * 0.01, r * 0.9, y + bow * 0.2 - r * 0.01);
          ctx.strokeStyle = 'rgba(240, 230, 194, 0.46)';
          ctx.lineWidth = Math.max(0.6, r * 0.011);
          ctx.stroke();
        }

        const field = ctx.createRadialGradient(0, r * 0.48, r * 0.05, 0, r * 0.4, r * 0.6);
        field.addColorStop(0, 'rgba(226, 206, 128, 0.3)');
        field.addColorStop(1, 'rgba(226, 206, 128, 0)');
        ctx.fillStyle = field;
        ctx.fillRect(-r, -r, r * 2, r * 2);
      });
      ctx.beginPath();
      ctx.ellipse(0, -r * 0.92, r * 0.16, r * 0.06, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(96, 78, 30, 0.55)';
      ctx.fill();
      paintStem(function () {
        ctx.moveTo(0, -r * 0.94);
        ctx.quadraticCurveTo(-r * 0.02, -r * 1.04, r * 0.12, -r * 1.05);
      }, Math.max(1, r * 0.04));
    }

    function paintWatermelonSkin(r) {
      clippedTo(10, r, function () {
        const stripes = [-3, -2, -1, 0, 1, 2, 3];
        stripes.forEach(function (band, index) {
          const base = band * r * 0.27;
          ctx.beginPath();
          ctx.moveTo(base * 0.55, -r * 1.02);
          ctx.bezierCurveTo(base + r * 0.16, -r * 0.35, base - r * 0.16, r * 0.35, base * 0.55, r * 1.02);
          ctx.lineWidth = r * (index % 2 ? 0.13 : 0.17);
          ctx.strokeStyle = 'rgba(9, 45, 24, 0.7)';
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(base * 0.55 + r * 0.03, -r * 0.98);
          ctx.bezierCurveTo(base + r * 0.19, -r * 0.35, base - r * 0.13, r * 0.35, base * 0.55 + r * 0.03, r * 0.98);
          ctx.lineWidth = Math.max(0.7, r * 0.018);
          ctx.strokeStyle = 'rgba(150, 190, 130, 0.22)';
          ctx.stroke();
        });
        const field = ctx.createRadialGradient(r * 0.16, r * 0.5, r * 0.05, r * 0.16, r * 0.46, r * 0.5);
        field.addColorStop(0, 'rgba(226, 210, 128, 0.28)');
        field.addColorStop(1, 'rgba(226, 210, 128, 0)');
        ctx.fillStyle = field;
        ctx.fillRect(-r, -r, r * 2, r * 2);
      });
      paintStem(function () {
        ctx.moveTo(0.02 * r, -r * 0.94);
        ctx.bezierCurveTo(-r * 0.12, -r * 1.14, r * 0.3, -r * 1.3, r * 0.34, -r * 1.1);
      }, Math.max(1.3, r * 0.045));
      paintLeaf(r * 0.3, -r * 1.08, r * 0.4, -0.2);
    }

    function paintNumber(fruit) {
      const def = FRUITS[fruit.tier];
      const r = fruit.r;
      ctx.save();
      ctx.translate(fruit.x, fruit.y);

      // A soft contact shadow keeps the chip on the board instead of
      // floating over it.
      ctx.beginPath();
      ctx.ellipse(0, r * 0.9, r * 0.82, r * 0.18, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(48, 33, 20, 0.16)';
      ctx.fill();

      // The chip is a thick disc: a dark rolled rim under a lit face. The
      // gradient runs light-to-deep rather than one flat fill, so the tile
      // reads as a solid object at every size up to 2048.
      const rim = ctx.createLinearGradient(0, -r, 0, r);
      rim.addColorStop(0, def.light);
      rim.addColorStop(0.52, def.color);
      rim.addColorStop(1, def.deep);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = rim;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, r * 0.035, r * 0.87, 0, Math.PI * 2);
      const face = ctx.createRadialGradient(-r * 0.38, -r * 0.46, r * 0.06, 0, 0, r * 0.98);
      face.addColorStop(0, '#fffdf8');
      face.addColorStop(0.32, def.light);
      face.addColorStop(1, def.color);
      ctx.fillStyle = face;
      ctx.fill();

      // A bright inner lip and a darker lower lip become the bevel.
      ctx.lineWidth = Math.max(1.2, r * 0.055);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.62)';
      ctx.beginPath();
      ctx.arc(0, r * 0.01, r * 0.8, Math.PI * 1.04, Math.PI * 1.9);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.14)';
      ctx.beginPath();
      ctx.arc(0, r * 0.05, r * 0.8, Math.PI * 0.06, Math.PI * 0.82);
      ctx.stroke();

      // One short gloss stroke, offset to the light side.
      ctx.beginPath();
      ctx.ellipse(-r * 0.32, -r * 0.4, r * 0.3, r * 0.15, -0.55, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fill();

      const text = String(def.value);
      const size = Math.round(r * (text.length >= 4 ? 0.6 : text.length === 3 ? 0.72 : 0.88));
      ctx.font = '800 ' + size + 'px ' + FONT;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // An engraved pair: a light lower edge under the ink.
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.fillText(text, 0, r * 0.075);
      ctx.fillStyle = '#221d19';
      ctx.fillText(text, 0, r * 0.02);
      ctx.restore();
    }

    function paintFruit(fruit) {
      const def = FRUITS[fruit.tier];
      const r = fruit.r;
      const tier = fruit.tier;
      ctx.save();
      ctx.translate(fruit.x, fruit.y);
      ctx.rotate(fruit.angle || 0);

      // Cherry and grapes are clusters, so they build themselves from several
      // volumes; every other tier is one silhouette with its own skin.
      if (tier === 0) {
        paintCherries(def, r);
      } else if (tier === 2) {
        paintGrapes(def, r);
      } else {
        paintContact(r);
        paintBody(def, r, tier);
        if (tier === 1) paintStrawberrySkin(r);
        else if (tier === 3) paintCitrusSkin(r);
        else if (tier === 4) paintPersimmonSkin(r);
        else if (tier === 5) paintAppleSkin(r);
        else if (tier === 6) paintPearSkin(r);
        else if (tier === 7) paintPeachSkin(r);
        else if (tier === 8) paintPineappleSkin(r);
        else if (tier === 9) paintMelonSkin(r);
        else if (tier === 10) paintWatermelonSkin(r);
      }

      ctx.restore();
    }

    function drawGuide() {
      if (over) return;
      const tier = nextTier;
      const r = FRUITS[tier].r;
      const x = clamp(aimX, LEFT + r, RIGHT - r);
      ctx.save();
      ctx.strokeStyle = 'rgba(111, 102, 90, 0.24)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 7]);
      ctx.beginPath();
      ctx.moveTo(x, 38 + r);
      ctx.lineTo(x, BOTTOM - 8);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.globalAlpha = 1;
      const ghost = { x: x, y: 44, r: r, tier: tier, angle: 0 };
      drawFruitSprite(ghost);
      ctx.globalAlpha = 1;
      ctx.fillStyle = ui.muted;
      ctx.font = '800 8px ' + FONT;
      ctx.textAlign = 'center';
      ctx.restore();
    }

    function drawEffects() {
      effects.forEach(function (effect) {
        const alpha = Math.max(0, effect.life / effect.max);
        ctx.save();
        ctx.globalAlpha = alpha;
        if (effect.type === 'ring') {
          ctx.strokeStyle = FRUITS[Math.min(effect.tier, FRUITS.length - 1)].light;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(effect.x, effect.y, effect.r + (1 - alpha) * 28, 0, Math.PI * 2);
          ctx.stroke();
        } else if (effect.type === 'spark') {
          ctx.fillStyle = FRUITS[Math.min(effect.tier, FRUITS.length - 1)].light;
          ctx.beginPath();
          ctx.arc(effect.x, effect.y, effect.r, 0, Math.PI * 2);
          ctx.fill();
        } else if (effect.type === 'score') {
          ctx.fillStyle = ui.ink;
          ctx.font = '800 12px ' + FONT;
          ctx.textAlign = 'center';
          ctx.fillText(effect.text, effect.x, effect.y - (1 - alpha) * 22);
        }
        ctx.restore();
      });
    }

    function render() {
      drawBackgroundFrame();
      fruits.forEach(drawFruitSprite);
      drawEffects();
      drawGuide();
    }

    function scheduleAimRender() {
      if (aimFrame || running) return;
      aimFrame = window.requestAnimationFrame(function () {
        aimFrame = 0;
        if (current === 'fruit' && !over) render();
      });
    }

    function aimFromEvent(event) {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      aimX = clamp(((event.clientX - rect.left) / rect.width) * W, 0, W);
      // Pointer events can arrive faster than the display can paint; redraw
      // once per frame instead of repainting the whole board for every event.
      scheduleAimRender();
    }

    function dropFruit() {
      if (over || dropLock > 0) {
        if (!over && dropLock > 0) setStatus('Let the last fruit settle for a moment.');
        return;
      }
      if (aimFrame) {
        window.cancelAnimationFrame(aimFrame);
        aimFrame = 0;
      }
      const tier = nextTier;
      const r = FRUITS[tier].r;
      const x = clamp(aimX, LEFT + r, RIGHT - r);
      const fruit = makeFruit(tier, x, 34);
      fruit.vy = 60;
      fruit.mergeLock = 0.12;
      fruits.push(fruit);
      nextTier = randomTier();
      dropLock = DROP_LOCK;
      updateHud();
      startLoop();
      if (numberMode) {
        setStatus('Dropped ' + FRUITS[tier].value + '. Pair it with another.');
      } else {
        const droppedName = FRUITS[tier].name.toLowerCase();
        setStatus('Dropped ' + (droppedName === 'grapes' ? 'grapes' : 'a ' + droppedName) + '. Pair it with another.');
      }
      coachEvent('fruit', 'drop');
      if (window.MergeHaptics) window.MergeHaptics.merge(20);
      render();
    }

    function beginNewRun() {
      cancelAutoNext();
      if (dailyActive && window.SixfoldDaily) {
        fruitRandom = window.SixfoldDaily.seededRandom(dailySeed + '|run');
      }
      newRun();
      startLoop();
      setStatus(dailyActive
        ? 'Daily Sixfold. Drag to aim, release to drop.'
        : numberMode
          ? 'Fresh run. Drag to aim, release to drop.'
          : 'Fresh fruit. Drag to aim, release to drop.');
    }

    let drag = null;
    canvas.addEventListener('pointerdown', function (event) {
      if (over) return;
      event.preventDefault();
      canvas.focus({ preventScroll: true });
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
      aimFromEvent(event);
      coachEvent('fruit', 'aim');
      try { canvas.setPointerCapture(event.pointerId); } catch (err) {}
    });
    canvas.addEventListener('pointermove', function (event) {
      if (over) return;
      if (drag && event.pointerId === drag.id) {
        aimFromEvent(event);
      } else if (event.pointerType === 'mouse' && !drag) {
        aimFromEvent(event);
      }
    });
    canvas.addEventListener('pointerup', function (event) {
      if (over) return;
      if (drag && event.pointerId === drag.id) {
        aimFromEvent(event);
        drag = null;
        dropFruit();
      }
    });
    canvas.addEventListener('pointercancel', function () { drag = null; });

    document.addEventListener('keydown', function (event) {
      if (current !== 'fruit' || event.defaultPrevented || document.documentElement.classList.contains('sheet-open')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target && target.closest && target.closest('button, a, input, textarea, select')) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const step = event.key === 'ArrowLeft' ? -10 : 10;
        aimX = clamp(aimX + step, 0, W);
        render();
        coachEvent('fruit', 'aim');
      } else if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        if (!over) dropFruit();
      } else if (event.key === 'r' || event.key === 'R' || event.key === 'n' || event.key === 'N') {
        event.preventDefault();
        beginNewRun();
      }
    });

    againBtn.addEventListener('click', beginNewRun);
    newBtn.addEventListener('click', beginNewRun);

    const shareBtn = $('fruit-share');
    if (shareBtn) {
      shareBtn.addEventListener('click', function () {
        const gameName = numberMode ? 'Number Merge' : 'Fruit Merge';
        shareResult(gameName, 'I scored ' + score + ' in ' + gameName + '. My best is ' + best + '. Can you beat it?', {
          game: gameName, number: '06', kind: numberMode ? 'NUMBERS' : 'MERGING',
          title: 'Round complete',
          score: score,
          label: 'POINTS',
          meta: ['Best ' + best],
          accent: shareAccent('#5b8fd5')
        }, shareBtn);
      });
    }

    // Same rule as Water Sort: a run that is not on screen takes its new
    // colours from activate(), which reads them again before drawing.
    window.addEventListener('merge:appearance', function () {
      if (current !== 'fruit') return;
      syncPalette();
      readUi();
      updateHud();
      render();
    });
    window.addEventListener('resize', function () {
      setupCanvas();
      if (current === 'fruit') render();
    });

    /* A hidden tab gets no animation frames; a visible one picks the loop up
       again only while this game is the open screen. */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        stopLoop();
      } else if (current === 'fruit') {
        startLoop();
        render();
      }
    });

    function startDaily(seed, dateKey) {
      if (!window.SixfoldDaily) return;
      dailyActive = true;
      dailyDate = dateKey || '';
      dailySeed = seed;
      beginNewRun();
      setStatus('Daily Sixfold. Seeded fruit run.');
    }

    function endDaily() {
      if (!dailyActive) return;
      dailyActive = false;
      dailyDate = '';
      fruitRandom = Math.random;
      newRun();
    }

    window.addEventListener('sixfold:settings', function (event) {
      const next = Boolean(event.detail && event.detail.fruitNumbers);
      if (next === numberMode) return;
      numberMode = next;
      fruitSprites = [];
      setupCanvas();
      syncModeUI();
      updateHud();
      if (current === 'fruit') render();
    });

    syncPalette();
    readUi();
    setupCanvas();
    newRun();
    render();
    syncModeUI();
    games.fruit = {
      title: title,
      label: function () { return numberMode ? 'Number Merge' : 'Fruit Merge'; },
      activate: function () {
        readUi();
        setupCanvas();
        updateHud();
        render();
        startLoop();
        if (over) scheduleAutoNext(againBtn, beginNewRun);
        else cancelAutoNext();
      },
      deactivate: function () {
        cancelAutoNext();
        stopLoop();
        drag = null;
        if (aimFrame) {
          window.cancelAnimationFrame(aimFrame);
          aimFrame = 0;
        }
        if (dailyActive) endDaily();
      },
      startDaily: startDaily,
      endDaily: endDaily,
      reset: function () {
        best = 0;
        try { localStorage.removeItem(BEST_KEY); } catch (err) {}
        if (bestEl) bestEl.textContent = '0';
        if (finalBest) finalBest.textContent = '0';
        beginNewRun();
        setStatus('Best score reset. Fresh run.');
      }
    };

    // Deterministic seam for the post-game frame-loop regression. The query
    // flag keeps these controls out of normal play; the test uses them to end
    // a run while a fruit is still moving, which is the state that used to
    // keep atRest() false forever.
    if (location.search.indexOf('fruit-loop-test=1') !== -1) {
      window.__sixfoldFruitTest = {
        finishWithMovingFruit: function () {
          fruits = [makeFruit(0, W / 2, BOTTOM - FRUITS[0].r)];
          fruits[0].vx = 40;
          fruits[0].vy = 40;
          fruits[0].age = 1;
          endRun();
          // The shared auto-next starts a fresh run after three seconds, which
          // would stop the old loop for the wrong reason.
          if (window.MergeAutoNext) window.MergeAutoNext.cancel();
          startLoop();
          return snapshot();
        },
        state: snapshot
      };

      function snapshot() {
        return {
          over: over,
          running: running,
          maxSpeed: fruits.reduce(function (max, fruit) {
            return Math.max(max, Math.abs(fruit.vx) + Math.abs(fruit.vy));
          }, 0)
        };
      }
    }
  })();

  /* ======================================================================
     Minesweeper
     ====================================================================== */

  (function minesweeper() {
    const root = screens.mines;
    if (!root) return;
    const boardEl = $('mines-board');
    const statusEl = $('mines-status');
    const resultEl = $('mines-result');
    const resultTitle = $('mines-result-title');
    const resultCopy = $('mines-result-copy');
    const againBtn = $('mines-again');
    const newBtn = $('mines-new');
    const difficultyEl = $('mines-difficulty');
    const flagBtn = $('mines-flag-toggle');
    const leftEl = $('mines-left');
    const timeEl = $('mines-time');
    const levelTag = $('mines-level-tag');
    const title = $('mines-title');
    const DIFFICULTY_KEY = 'merge-games.mines.difficulty.v1';
    const LEVELS = {
      easy: { label: 'Beginner', cols: 9, rows: 9, mines: 10 },
      medium: { label: 'Intermediate', cols: 16, rows: 16, mines: 40 },
      hard: { label: 'Expert', cols: 30, rows: 16, mines: 99 }
    };
    const NUMBERS = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const savedDifficulty = load(DIFFICULTY_KEY, null);
    let difficulty = savedDifficulty && LEVELS[savedDifficulty.difficulty] ? savedDifficulty.difficulty : 'easy';
    let cols = LEVELS[difficulty].cols;
    let rows = LEVELS[difficulty].rows;
    let mineCount = LEVELS[difficulty].mines;
    let cells = [];
    let started = false;
    let over = false;
    let won = false;
    let flags = 0;
    let moves = 0;
    let revealed = 0;
    let timerStartedAt = 0;
    let timerElapsed = 0;
    let timerInterval = 0;
    let flagMode = false;
    let focusIndex = 0;
    let longPressTimer = 0;
    let longPressIndex = -1;
    let pointerStart = null;
    let suppressClick = false;
    let cellButtons = [];
    let explodedIndex = -1;
    let dailyActive = false;
    let dailyDate = '';
    let dailySeed = '';
    let normalDifficulty = difficulty;
    let mineRandom = Math.random;

    function currentLevel() {
      return LEVELS[difficulty];
    }

    function indexOf(row, col) {
      return row * cols + col;
    }

    function neighbours(index) {
      const row = Math.floor(index / cols);
      const col = index % cols;
      const result = [];
      for (let r = row - 1; r <= row + 1; r += 1) {
        for (let c = col - 1; c <= col + 1; c += 1) {
          if (r < 0 || c < 0 || r >= rows || c >= cols) continue;
          if (r === row && c === col) continue;
          result.push(indexOf(r, c));
        }
      }
      return result;
    }

    function status(message) {
      if (statusEl) statusEl.textContent = message;
    }

    function formatTime(ms) {
      const seconds = Math.floor(ms / 1000);
      return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    }

    function elapsedTime() {
      return timerElapsed + (timerStartedAt ? Date.now() - timerStartedAt : 0);
    }

    function updateTimer() {
      if (timeEl) timeEl.textContent = formatTime(elapsedTime());
    }

    function stopTimer() {
      if (timerStartedAt) {
        timerElapsed += Date.now() - timerStartedAt;
        timerStartedAt = 0;
      }
      if (timerInterval) {
        window.clearInterval(timerInterval);
        timerInterval = 0;
      }
    }

    function startTimer() {
      if (timerStartedAt || over) return;
      timerStartedAt = Date.now();
      updateTimer();
      timerInterval = window.setInterval(updateTimer, 250);
    }

    function clearTimer() {
      stopTimer();
      timerElapsed = 0;
      updateTimer();
    }

    function updateStats() {
      if (leftEl) leftEl.textContent = String(Math.max(0, mineCount - flags));
      updateTimer();
      if (levelTag) levelTag.textContent = currentLevel().label + ' · ' + cols + ' × ' + rows;
      if (flagBtn) {
        flagBtn.setAttribute('aria-pressed', flagMode ? 'true' : 'false');
        flagBtn.classList.toggle('is-on', flagMode);
      }
      if (difficultyEl) {
        Array.from(difficultyEl.querySelectorAll('[data-mines-difficulty]')).forEach(function (button) {
          button.setAttribute('aria-pressed', button.dataset.minesDifficulty === difficulty ? 'true' : 'false');
        });
      }
    }

    function makeBoard() {
      cells = [];
      for (let i = 0; i < cols * rows; i += 1) {
        cells.push({ mine: false, open: false, flag: false, count: 0 });
      }
      boardEl.style.setProperty('--mines-cols', String(cols));
      boardEl.style.setProperty('--mines-rows', String(rows));
      boardEl.style.aspectRatio = cols + ' / ' + rows;
      boardEl.dataset.cols = String(cols);
      boardEl.dataset.rows = String(rows);
      boardEl.setAttribute('aria-label', currentLevel().label + ' Minesweeper board, ' + cols + ' columns by ' + rows + ' rows');
      boardEl.innerHTML = '';
      boardEl.setAttribute('aria-rowcount', String(rows));
      boardEl.setAttribute('aria-colcount', String(cols));
      cellButtons = [];
      let rowEl = null;
      for (let i = 0; i < cells.length; i += 1) {
        if (i % cols === 0) {
          rowEl = document.createElement('div');
          rowEl.className = 'mines-row';
          rowEl.setAttribute('role', 'row');
          boardEl.appendChild(rowEl);
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mines-cell';
        button.dataset.fade = '';
        button.dataset.index = String(i);
        button.setAttribute('role', 'gridcell');
        button.setAttribute('tabindex', i === 0 ? '0' : '-1');
        button.setAttribute('aria-label', 'Row 1, column 1, hidden');
        rowEl.appendChild(button);
        cellButtons.push(button);
      }
    }

    function reset(message) {
      cancelAutoNext();
      if (dailyActive && window.SixfoldDaily) {
        mineRandom = window.SixfoldDaily.seededRandom(dailySeed + '|field');
      }
      const level = currentLevel();
      root.dataset.difficulty = difficulty;
      cols = level.cols;
      rows = level.rows;
      mineCount = level.mines;
      started = false;
      over = false;
      won = false;
      flags = 0;
      moves = 0;
      revealed = 0;
      flagMode = false;
      focusIndex = 0;
      explodedIndex = -1;
      clearTimer();
      if (resultEl) resultEl.hidden = true;
      if (statusEl) statusEl.hidden = false;
      makeBoard();
      updateStats();
      render();
      status(message || 'Tap a square to begin. Long-press to flag.');
      if (dailyActive) {
        // Place the field once, from the date seed, instead of on the first
        // tap. A seeded numbered opening cell is revealed so every player
        // gets the same board and a safe foothold.
        const safeRandom = window.SixfoldDaily.seededRandom(dailySeed + '|opening');
        const safeIndex = Math.floor(safeRandom() * cells.length);
        placeMines(safeIndex);
        const opening = cells.findIndex(function (cell) { return !cell.mine && cell.count > 0; });
        const fallback = cells.findIndex(function (cell) { return !cell.mine; });
        started = true;
        openCell(opening >= 0 ? opening : fallback);
        startTimer();
        status('Daily Sixfold. Opening square revealed. Clear the seeded field.');
      }
    }

    function placeMines(safeIndex) {
      const safe = new Set([safeIndex]);
      neighbours(safeIndex).forEach(function (index) { safe.add(index); });
      const candidates = [];
      for (let i = 0; i < cells.length; i += 1) {
        if (!safe.has(i)) candidates.push(i);
      }
      shuffle(candidates, mineRandom);
      for (let i = 0; i < Math.min(mineCount, candidates.length); i += 1) {
        cells[candidates[i]].mine = true;
      }
      cells.forEach(function (cell, index) {
        if (cell.mine) return;
        cell.count = neighbours(index).filter(function (n) { return cells[n].mine; }).length;
      });
    }

    function cellLabel(index) {
      const cell = cells[index];
      const row = Math.floor(index / cols) + 1;
      const col = (index % cols) + 1;
      if (index === explodedIndex) return 'Row ' + row + ', column ' + col + ', detonated mine';
      if (over && cell.flag && !cell.mine) return 'Row ' + row + ', column ' + col + ', misplaced flag';
      if (cell.flag) return 'Row ' + row + ', column ' + col + ', flagged';
      if (!cell.open) return 'Row ' + row + ', column ' + col + ', hidden';
      if (cell.mine) return 'Row ' + row + ', column ' + col + ', mine';
      return 'Row ' + row + ', column ' + col + ', ' + (cell.count || 'empty');
    }

    function render() {
      updateStats();
      cells.forEach(function (cell, index) {
        const button = cellButtons[index];
        if (!button) return;
        button.className = 'mines-cell' +
          (cell.open ? ' is-open' : '') +
          (cell.flag ? ' is-flagged' : '') +
          (cell.mine && (cell.open || over) ? ' is-mine' : '') +
          (cell.mine && cell.open && index === explodedIndex ? ' is-detonated' : '') +
          (cell.open && !cell.mine && cell.count > 0 ? ' has-' + cell.count : '') +
          (cell.open && !cell.mine && cell.count === 0 ? ' is-empty' : '') +
          (over && !cell.mine && cell.flag ? ' is-wrong' : '');
        if (cell.open && !cell.mine && cell.count > 0) {
          button.textContent = String(cell.count);
        } else if (cell.open && cell.mine) {
          button.textContent = '✹';
        } else if (cell.flag) {
          button.textContent = over && !cell.mine ? '×' : '⚑';
        } else {
          button.textContent = '';
        }
        button.setAttribute('aria-label', cellLabel(index));
        button.setAttribute('aria-disabled', over ? 'true' : 'false');
        button.setAttribute('tabindex', index === focusIndex ? '0' : '-1');
      });
      if (over) {
        if (resultTitle) resultTitle.textContent = won ? 'Field cleared.' : 'Mine hit.';
        if (resultCopy) resultCopy.textContent = won
          ? 'Every safe square is open.'
          : dailyActive
            ? 'Try the same seeded field again.'
            : 'Try a fresh field. The first square is always safe.';
        if (resultEl) resultEl.hidden = false;
        // On a loss the result card already says "Mine hit"; keeping the status
        // line too made the page taller in landscape and pushed the board off.
        if (statusEl) statusEl.hidden = true;
      }
    }

    function finish(win, exploded) {
      over = true;
      won = win;
      if (window.MergeCoach) window.MergeCoach.complete('mines');
      if (win && dailyActive && window.SixfoldDaily) window.SixfoldDaily.complete('mines', null, dailyDate);
      else if (window.SixfoldProfile && window.SixfoldProfile.recordPlay) window.SixfoldProfile.recordPlay('mines');
      explodedIndex = win ? -1 : (Number.isInteger(exploded) ? exploded : -1);
      if (win) {
        cells.forEach(function (cell) {
          if (cell.mine) cell.flag = true;
        });
        flags = mineCount;
        stopTimer();
        if (window.MergeHaptics) window.MergeHaptics.win();
        status('Field cleared. Every safe square is open.');
      } else {
        cells.forEach(function (cell) {
          if (cell.mine) cell.open = true;
        });
        stopTimer();
        if (window.MergeHaptics) window.MergeHaptics.over();
        status('Mine hit. The field is revealed.');
      }
      render();
      const winResultCard = resultTitle && resultTitle.closest('.play-win');
      if (window.MergeCelebrate) {
        if (win) window.MergeCelebrate.win(winResultCard, { stamp: 'CLEARED' });
        else window.MergeCelebrate.clear(winResultCard);
      }
      if (againBtn) againBtn.focus({ preventScroll: true });
      scheduleAutoNext(againBtn, function () {
        reset('Fresh field. The first square is always safe.');
      });
    }

    function checkWin() {
      if (revealed === cols * rows - mineCount) finish(true);
    }

    function openCell(index) {
      if (over || cells[index].open || cells[index].flag) return;
      if (!started) {
        started = true;
        placeMines(index);
        startTimer();
      }
      const cell = cells[index];
      if (cell.mine) {
        cell.open = true;
        finish(false, index);
        return;
      }
      const queue = [index];
      while (queue.length) {
        const current = queue.shift();
        const item = cells[current];
        if (item.open || item.flag || item.mine) continue;
        item.open = true;
        revealed += 1;
        if (item.count === 0) {
          neighbours(current).forEach(function (neighbour) {
            if (!cells[neighbour].open && !cells[neighbour].flag) queue.push(neighbour);
          });
        }
      }
      moves += 1;
      coachEvent('mines', 'open', { moves: moves });
      updateStats();
      render();
      status(cell.count ? 'A ' + cell.count + '. Count the mines around it.' : 'Open space. Keep reading the numbers.');
      if (window.MergeHaptics) window.MergeHaptics.merge(10);
      checkWin();
    }

    function toggleFlag(index) {
      if (over || cells[index].open) return;
      const cell = cells[index];
      if (!cell.flag && flags >= mineCount) {
        status('All ' + mineCount + ' flags are placed. Remove one first.');
        return;
      }
      cell.flag = !cell.flag;
      flags += cell.flag ? 1 : -1;
      moves += 1;
      coachEvent('mines', 'flag', { flags: flags });
      updateStats();
      render();
      status(cell.flag ? 'Flag placed. Tap it again to remove it.' : 'Flag removed.');
      if (window.MergeHaptics) window.MergeHaptics.merge(8);
      checkWin();
    }

    function chord(index) {
      if (over || !cells[index].open || !cells[index].count) return;
      const around = neighbours(index);
      const flagged = around.filter(function (n) { return cells[n].flag; }).length;
      if (flagged !== cells[index].count) {
        status('That number needs ' + cells[index].count + ' flag' + (cells[index].count === 1 ? '' : 's') + ' first.');
        return;
      }
      around.forEach(function (neighbour) {
        if (!cells[neighbour].flag && !cells[neighbour].open) openCell(neighbour);
      });
    }

    function focusCell(index) {
      if (!cellButtons[index]) return;
      focusIndex = index;
      cellButtons.forEach(function (button, i) {
        button.setAttribute('tabindex', i === index ? '0' : '-1');
      });
      cellButtons[index].focus({ preventScroll: true });
    }

    function handleActivate(index) {
      focusIndex = index;
      cellButtons.forEach(function (button, i) {
        button.setAttribute('tabindex', i === index ? '0' : '-1');
      });
      if (over) return;
      if (flagMode) toggleFlag(index);
      else if (cells[index].open && cells[index].count) chord(index);
      else openCell(index);
    }

    boardEl.addEventListener('click', function (event) {
      const button = event.target.closest('.mines-cell');
      if (!button) return;
      const index = Number(button.dataset.index);
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      focusCell(index);
      handleActivate(index);
    });

    boardEl.addEventListener('contextmenu', function (event) {
      const button = event.target.closest('.mines-cell');
      if (!button) return;
      event.preventDefault();
      const index = Number(button.dataset.index);
      focusCell(index);
      toggleFlag(index);
    });

    boardEl.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      const button = event.target.closest('.mines-cell');
      if (!button) return;
      pointerStart = { x: event.clientX, y: event.clientY };
      longPressIndex = Number(button.dataset.index);
      window.clearTimeout(longPressTimer);
      longPressTimer = window.setTimeout(function () {
        if (longPressIndex < 0) return;
        suppressClick = true;
        focusCell(longPressIndex);
        toggleFlag(longPressIndex);
        if (window.MergeHaptics) window.MergeHaptics.merge(16);
        longPressIndex = -1;
      }, 420);
    });

    boardEl.addEventListener('pointermove', function (event) {
      if (!pointerStart) return;
      if (Math.hypot(event.clientX - pointerStart.x, event.clientY - pointerStart.y) > 10) {
        window.clearTimeout(longPressTimer);
        pointerStart = null;
      }
    });

    boardEl.addEventListener('pointerup', function () {
      window.clearTimeout(longPressTimer);
      pointerStart = null;
      window.setTimeout(function () {
        longPressIndex = -1;
        suppressClick = false;
      }, 30);
    });

    boardEl.addEventListener('pointercancel', function () {
      window.clearTimeout(longPressTimer);
      pointerStart = null;
      longPressIndex = -1;
      suppressClick = false;
    });

    document.addEventListener('keydown', function (event) {
      if (current !== 'mines' || event.defaultPrevented || document.documentElement.classList.contains('sheet-open')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target && target.closest && target.closest('input, textarea, select')) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === 'f') {
        event.preventDefault();
        toggleFlag(focusIndex);
        return;
      }
      if (key === 'c') {
        event.preventDefault();
        chord(focusIndex);
        return;
      }
      if (key === 'r' || key === 'n') {
        event.preventDefault();
        reset('Fresh field. The first square is always safe.');
        return;
      }
      if (event.key.indexOf('Arrow') !== 0) return;
      event.preventDefault();
      const row = Math.floor(focusIndex / cols);
      const col = focusIndex % cols;
      let nextRow = row;
      let nextCol = col;
      if (event.key === 'ArrowUp') nextRow = Math.max(0, row - 1);
      if (event.key === 'ArrowDown') nextRow = Math.min(rows - 1, row + 1);
      if (event.key === 'ArrowLeft') nextCol = Math.max(0, col - 1);
      if (event.key === 'ArrowRight') nextCol = Math.min(cols - 1, col + 1);
      focusCell(indexOf(nextRow, nextCol));
    });

    difficultyEl.addEventListener('click', function (event) {
      const button = event.target.closest('[data-mines-difficulty]');
      if (!button) return;
      difficulty = button.dataset.minesDifficulty;
      save(DIFFICULTY_KEY, { difficulty: difficulty });
      reset('New ' + currentLevel().label + ' field. First square is safe.');
    });

    flagBtn.addEventListener('click', function () {
      flagMode = !flagMode;
      updateStats();
      status(flagMode ? 'Flag mode on. Tap squares to mark mines.' : 'Flag mode off. Tap to dig.');
    });

    againBtn.addEventListener('click', function () { reset('Fresh field. The first square is always safe.'); });
    newBtn.addEventListener('click', function () { reset('Fresh field. The first square is always safe.'); });

    const shareBtn = $('mines-share');
    if (shareBtn) {
      shareBtn.addEventListener('click', function () {
        const copy = won
          ? 'I cleared Minesweeper on ' + currentLevel().label + ' in ' + formatTime(elapsedTime()) + '.'
          : 'The ' + currentLevel().label + ' Minesweeper field got me after ' + formatTime(elapsedTime()) + '.';
        shareResult('Minesweeper', copy, {
          game: 'Minesweeper', number: '04', kind: 'LOGIC',
          title: won ? 'Field cleared' : 'Mine hit',
          score: formatTime(elapsedTime()),
          label: won ? 'TIME' : 'LASTED',
          meta: [currentLevel().label, won ? 'Every safe square is open.' : 'Mine hit.'],
          accent: shareAccent('#8bbd54')
        }, shareBtn);
      });
    }

    function startDaily(seed, dateKey) {
      if (!window.SixfoldDaily) return;
      if (!dailyActive) normalDifficulty = difficulty;
      dailyActive = true;
      dailyDate = dateKey || '';
      dailySeed = seed;
      const day = Number(String(dateKey).slice(-2)) || 1;
      difficulty = day % 3 === 0 ? 'hard' : day % 3 === 1 ? 'medium' : 'easy';
      mineRandom = window.SixfoldDaily.seededRandom(seed + '|field');
      reset('Daily Sixfold. First tap is safe.');
      status('Daily Sixfold. Clear the seeded ' + currentLevel().label.toLowerCase() + ' field.');
    }

    function endDaily() {
      if (!dailyActive) return;
      dailyActive = false;
      dailyDate = '';
      mineRandom = Math.random;
      difficulty = normalDifficulty;
      reset('Daily challenge closed. Fresh normal field.');
    }

    reset('Tap a square to begin. Long-press to flag.');
    games.mines = {
      title: title,
      activate: function () {
        render();
        if (over) {
          scheduleAutoNext(againBtn, function () {
            reset('Fresh field. The first square is always safe.');
          });
        } else {
          cancelAutoNext();
          if (started) startTimer();
        }
      },
      deactivate: function () {
        cancelAutoNext();
        stopTimer();
        if (dailyActive) endDaily();
      },
      startDaily: startDaily,
      endDaily: endDaily,
      reset: function () {
        difficulty = 'easy';
        try { localStorage.removeItem(DIFFICULTY_KEY); } catch (err) {}
        reset('Board reset. Beginner field. First tap is safe.');
        updateStats();
      }
    };
  })();

  const mergeResetBtn = $('merge-reset');
  if (mergeResetBtn) {
    mergeResetBtn.addEventListener('click', function () {
      requestGameReset('merge', mergeResetBtn);
    });
  }

  games.wordle = {
    title: $('wordle-title'),
    activate: function () {
      if (window.SixfoldWordle) window.SixfoldWordle.activate();
    },
    deactivate: function () {
      if (window.SixfoldWordle) window.SixfoldWordle.deactivate();
    },
    reset: function () {
      if (window.SixfoldWordle) window.SixfoldWordle.reset();
    }
  };

  // The daily layer opens games through the same router as the hub cards.
  window.MergeGames = {
    open: openGame,
    openBadges: openBadges,
    back: backToHub,
    startDaily: function (game, seed, dateKey) {
      if (games[game] && games[game].startDaily) games[game].startDaily(seed, dateKey);
    }
  };

  // The legal page is its own document, so coming back from it is a fresh
  // launch. theme.js records where the hub was before the link is followed; the
  // launch layer waits for this restore before it lifts, so the return never
  // paints the top of the collection and then snaps down to the saved place.
  function restoreHubScroll() {
    let top = 0;
    let pending = false;
    try {
      if (typeof window.__sixfoldHubScroll === 'number' && window.__sixfoldHubScroll > 0) {
        top = window.__sixfoldHubScroll;
        pending = true;
      } else {
        const saved = sessionStorage.getItem('sixfold.hubScroll');
        if (saved !== null) {
          top = Number(saved);
          pending = true;
        }
      }
      sessionStorage.removeItem('sixfold.hubScroll');
    } catch (err) {
      pending = false;
    }
    window.__sixfoldHubScroll = 0;

    const hubEl = $('hub');
    let tries = 0;

    function done() {
      window.__sixfoldHubRestored = true;
      try {
        window.dispatchEvent(new Event('sixfold:hub-restored'));
      } catch (err) {}
    }

    // The scroller clamps a scroll it cannot reach yet, so apply the position
    // over the next couple of frames (the cards and their images settle the
    // height) and report as soon as it sticks.
    function apply() {
      if (!hubEl) return done();
      if (top > 0) hubEl.scrollTop = top;
      tries += 1;
      const settled = Math.abs(hubEl.scrollTop - top) <= 1;
      if (!pending || top <= 0 || settled || tries >= 3) return done();
      window.requestAnimationFrame(apply);
    }

    if (!pending) return done();
    apply();
  }

  installPlayTools();
  initRoute();
  restoreHubScroll();
})();
