
    if (window.top !== window.self) {
      document.body.replaceChildren('Open Fitcore directly in its own tab.');
      throw new Error('Embedded sign-in is disabled.');
    }
    const pages = new Set(['auth.html', 'index.html', 'profile-setup.html', 'workout.html', 'diet.html', 'mental.html', 'progress.html', 'coach.html', 'profile.html']);
    const query = new URLSearchParams(location.search);
    const routes = {"dashboard":"index.html","workout":"workout.html","nutrition":"diet.html","wellness":"mental.html","progress":"progress.html","coach":"coach.html","profile":"profile.html","onboarding":"profile-setup.html","login":"auth.html"};
    const cleanRouting = location.hostname.endsWith('.vercel.app');
    const route = cleanRouting ? Object.keys(routes).find(key => location.pathname === '/' + key) : undefined;
    const requested = route ? routes[route] : pages.has(query.get('page')) ? query.get('page') : 'index.html';
    let destination = requested;
    if (query.get('setup') === '1') destination = 'profile-setup.html';
    if (destination === 'profile-setup.html' && query.get('edit') === '1') destination += '?edit=1';
    // The fixed Google callback replaces this document. Keep only an internal
    // route in the initiating tab and consume it once, even on cancellation.
    const returnKey = 'fitcore:return:' + new URL('app.html', location.href).pathname;
    const oauthReturn = query.has('code') || query.has('error') ||
      new URLSearchParams(location.hash.slice(1)).has('error');
    try {
      const saved = sessionStorage.getItem(returnKey);
      sessionStorage.removeItem(returnKey);
      if (oauthReturn && (saved === 'profile-setup.html?edit=1' || (pages.has(saved) && saved !== 'auth.html'))) {
        destination = saved;
      }
    } catch { /* The sign-in screen can explain unavailable storage. */ }
    window.rememberFitcoreDestination = () => sessionStorage.setItem(returnKey, destination);
    window.fitcoreDestination = () => {
      const next = destination;
      destination = 'index.html';
      return next;
    };
    const frame = document.getElementById('screen');
    const loader = document.getElementById('loader');
    let fade, revision = 0;
    const statusText = document.getElementById('status');
    const retry = document.getElementById('retry');
    const saveAlert = document.getElementById('sync-alert');
    window.addEventListener('fitcore-save-status', event => { saveAlert.hidden = !event.detail.failed; });
    saveAlert.querySelector('button').onclick = () => FitcoreStorage.flush().catch(() => {});
    retry.onclick = () => location.reload();
    // A different preference may arrive from another device. Decode it offscreen
    // so the visible artwork and its background always change in the same paint.
    async function updateArtwork(theme) {
      const id = ++revision;
      const image = loader.querySelector('img');
      const src = artwork(theme);
      if (image.getAttribute('src') !== src) {
        const next = image.cloneNode(false);
        next.src = src;
        try { await next.decode(); } catch { return; }
        if (revision !== id) return;
        image.replaceWith(next);
      }
      applyAppearance(theme);
    }
    window.fitcoreThemeChanged = value => {
      const saved = value === 'dark' || value === 'light';
      try {
        if (saved) localStorage.setItem(appearanceKey, value);
        else localStorage.removeItem(appearanceKey);
      } catch { /* Site storage may be unavailable. */ }
      updateArtwork(saved ? value : deviceTheme());
    };
    motion.addEventListener('change', () => {
      if (motion.matches) fade?.finish();
      updateArtwork(document.documentElement.dataset.theme);
    });
    function showLoader() {
      fade?.cancel();
      fade = null;
      loader.removeAttribute('aria-hidden');
      window.fitcoreThemeChanged(FitcoreStorage.forPage().getItem('fitcore_theme_v1'));
      frame.hidden = true;
      loader.hidden = false;
      statusText.hidden = true;
      retry.hidden = true;
    }
    function mount(page) {
      showLoader();
      frame.src = page;
    }
    // A signed-in frame can finish parsing before the first screen has its data.
    window.fitcoreScreenReady = doc => {
      if (doc !== frame.contentDocument || !doc.documentElement.hasAttribute('data-fitcore-access')) return;
      frame.hidden = false;
      if (loader.hidden || fade) return;
      loader.setAttribute('aria-hidden', 'true');
      if (motion.matches || document.hidden || !loader.animate) {
        loader.hidden = true;
        return;
      }
      const exit = fade = loader.animate([{opacity: 1}, {opacity: 0}], {
        duration: 560, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards'
      });
      exit.finished.then(() => {
        if (fade !== exit) return;
        loader.hidden = true;
        fade = null;
        exit.cancel();
      }, () => {});
    };
    frame.addEventListener('load', () => {
      const page = frame.contentWindow.location.pathname.split('/').pop();
      if (!pages.has(page)) return;
      if (frame.contentDocument.querySelector('[data-starting]')) showLoader();
      else window.fitcoreScreenReady(frame.contentDocument);
      document.title = frame.contentDocument.title;
      const url = new URL(location.href);
      url.search = '';
      url.hash = '';
      if (cleanRouting) {
        const key = Object.keys(routes).find(key => routes[key] === page);
        if (key) url.pathname = '/' + key;
      } else url.searchParams.set('page', page);
      if (page === 'profile-setup.html' && new URLSearchParams(frame.contentWindow.location.search).get('edit') === '1') {
        url.searchParams.set('edit', '1');
      }
      history.replaceState(null, '', url);
    });
    (async () => {
      try {
        const response = await fetch('public-config.json', {cache: 'no-cache'});
        if (!response.ok) throw new Error('Fitcore could not load its sign-in settings. Please try again.');
        window.FITCORE_CONFIG = {...await response.json(), ...window.FITCORE_CONFIG};
        await import('./supabase-config.js');
        FitcoreAuth.onSessionEnd(hadAccount => {
          if (hadAccount) destination = 'index.html';
          delete window.fitcorePlanReadyFor;
          saveAlert.hidden = true;
          mount('auth.html');
        });
        const user = await Promise.race([
  FitcoreAuth.ready(),
  new Promise(resolve => setTimeout(() => resolve(null), 8000))
]);
if (user) mount(window.fitcoreDestination());
else mount('auth.html');
      } catch (error) {
        if (error.cause === 'oauth') {
          mount('auth.html?error=oauth');
          return;
        }
        frame.hidden = true;
        loader.hidden = true;
        statusText.hidden = false;
        statusText.textContent = error.message || 'Fitcore could not connect. Please try again.';
        retry.hidden = false;
      }
    })();
  
