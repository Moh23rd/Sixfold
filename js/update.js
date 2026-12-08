/* Browsers throttle their own update checks, so an installed app can keep the
   previous shell long after a deploy. Ask explicitly on launch, whenever the
   app returns to the foreground, and while it stays open. The worker stages
   the new shell, activates itself and navigates the window, so there is no
   prompt to show and nothing the page has to wait for. */
(function () {
  'use strict';

  function watch(registration) {
    if (!registration || !registration.update) return;
    let checking = false;
    let lastCheck = 0;
    const check = function () {
      if (checking || document.visibilityState !== 'visible') return;
      if (lastCheck && Date.now() - lastCheck < 5 * 60 * 1000) return;
      checking = true;
      lastCheck = Date.now();
      registration.update().catch(function () {}).then(function () {
        checking = false;
      });
    };
    check();
    window.setInterval(check, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('online', check);
  }

  window.addEventListener('sixfold:sw', function (event) { watch(event.detail); });
})();
