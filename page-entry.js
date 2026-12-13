// Old bookmarks and email callbacks must enter the same tab that owns the session.
(() => {
  const page = location.pathname.split('/').pop() || 'index.html';
  let host;
  try {
    if (window.parent !== window && window.parent.FitcoreShell === true) host = window.parent;
  } catch { /* Embedded on a different origin. */ }
  if (!host) {
    const shell = new URL('app.html', location.href);
    const query = new URLSearchParams(location.search);
    shell.searchParams.set('page', page);
    for (const key of ['setup', 'recovery', 'code', 'error', 'error_code', 'error_description']) {
      if (query.has(key)) shell.searchParams.set(key, query.get(key));
    }
    shell.hash = location.hash;
    location.replace(shell.href);
    return;
  }
  const owner = host.FitcoreAuth?.getIdentity()?.uid;
  function checkAccess() {
    if (page === 'auth.html' || (owner && owner === host.FitcoreAuth.getIdentity()?.uid && !host.FitcoreAuth.isRecovering())) {
      document.documentElement.setAttribute('data-fitcore-access', '');
      return;
    }
    document.documentElement.removeAttribute('data-fitcore-access');
    location.replace('auth.html');
  }
  checkAccess();
  window.addEventListener('pageshow', checkAccess);
})();
