(function () {
  var root = document.documentElement;
  var THEME_KEY = 'fitcore-landing-theme';

  // Sync initial theme (respects existing app data-theme if set by page-entry.js)
  try {
    var saved = localStorage.getItem(THEME_KEY);
    if (root.getAttribute('data-theme') === 'dark' || saved === 'dark') {
      root.classList.add('dark');
      root.setAttribute('data-theme', 'dark');
    }
  } catch (e) {}

  var themeToggle = document.getElementById('theme-toggle');
  if (themeToggle) {
    themeToggle.addEventListener('click', function () {
      var isDark = root.classList.toggle('dark');
      root.setAttribute('data-theme', isDark ? 'dark' : 'light');
      try {
        localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
      } catch (e) {}
    });
  }

  // Mobile navigation drawer
  var menuBtn = document.getElementById('mobile-menu-btn');
  var drawer = document.getElementById('mobile-drawer');
  function closeDrawer() {
    if (!drawer || !menuBtn) return;
    drawer.setAttribute('hidden', '');
    menuBtn.setAttribute('aria-expanded', 'false');
  }
  if (menuBtn && drawer) {
    menuBtn.addEventListener('click', function () {
      var isOpen = !drawer.hasAttribute('hidden');
      if (isOpen) closeDrawer();
      else {
        drawer.removeAttribute('hidden');
        menuBtn.setAttribute('aria-expanded', 'true');
      }
    });
    document.querySelectorAll('[data-close-drawer="true"]').forEach(function (el) {
      el.addEventListener('click', closeDrawer);
    });
  }

  // Interactive 5-module showcase tabs
  var tabs = document.querySelectorAll('.fc-tab');
  var panels = document.querySelectorAll('.fc-panel');
  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      var target = tab.getAttribute('data-tab');
      tabs.forEach(function (t) {
        var active = t === tab;
        t.setAttribute('aria-selected', active ? 'true' : 'false');
        t.classList.toggle('is-active', active);
      });
      panels.forEach(function (panel) {
        if (panel.id === 'panel-' + target) panel.removeAttribute('hidden');
        else panel.setAttribute('hidden', '');
      });
    });
  });

  // Auth modal uses the original application loader artwork.
  var overlay = document.getElementById('auth-overlay');
  var loader = document.getElementById('auth-loader');
  var card = document.getElementById('auth-card');
  var loaderTimer = null;
  var hasLoadedOnce = false;
  var motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  var loaderImage = loader && loader.querySelector('img');
  function syncLoaderArtwork() {
    if (loaderImage) loaderImage.src = motion.matches ? 'logo.png' : root.dataset.theme === 'dark' ? 'loader-dark.gif' : 'loader-light.gif';
  }
  syncLoaderArtwork();
  motion.addEventListener('change', syncLoaderArtwork);
  new MutationObserver(syncLoaderArtwork).observe(root, {attributes:true, attributeFilter:['data-theme']});

  function openAuth(skipLoader) {
    if (!overlay || !loader || !card) return;
    clearTimeout(loaderTimer);
    overlay.removeAttribute('hidden');
    document.body.classList.add('fc-modal-open');

    if (skipLoader || hasLoadedOnce || motion.matches) {
      loader.setAttribute('hidden', '');
      card.removeAttribute('hidden');
      hasLoadedOnce = true;
      return;
    }

    syncLoaderArtwork();
    loader.removeAttribute('hidden');
    card.setAttribute('hidden', '');
    loaderTimer = setTimeout(function () {
      loader.setAttribute('hidden', '');
      card.removeAttribute('hidden');
      hasLoadedOnce = true;
    }, 550);
  }

  function closeAuth() {
    if (!overlay) return;
    clearTimeout(loaderTimer);
    overlay.setAttribute('hidden', '');
    document.body.classList.remove('fc-modal-open');
  }

  document.querySelectorAll('[data-open-auth="true"]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      openAuth(false);
    });
  });

  document.querySelectorAll('[data-close-auth="true"]').forEach(function (btn) {
    btn.addEventListener('click', closeAuth);
  });

  if (overlay) {
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) closeAuth();
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && overlay && !overlay.hasAttribute('hidden')) {
      closeAuth();
    }
  });

  // Open sign-in immediately if URL targets #signin
  if (window.location.hash === '#signin') {
    openAuth(true);
  }

  // Auto-open sign-in modal if auth-screen.js surfaces an error
  var fieldError = document.querySelector('.entry .field-error');
  if (fieldError && 'MutationObserver' in window) {
    var observer = new MutationObserver(function () {
      if (!fieldError.hidden && fieldError.textContent.trim()) {
        openAuth(true);
      }
    });
    observer.observe(fieldError, { attributes: true, childList: true, subtree: true });
  }
})();
