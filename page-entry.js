// Run bookmarks and Google callbacks through the shell before rendering a screen.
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
    for (const key of ['setup', 'edit', 'code', 'error', 'error_code', 'error_description']) {
      if (query.has(key)) shell.searchParams.set(key, query.get(key));
    }
    shell.hash = location.hash;
    if (page === 'app.html' || shell.href === location.href) {
      document.addEventListener('DOMContentLoaded', () => {
        document.body.textContent = 'Fitcore could not initialize its application shell. Please reload after the next deployment.';
      }, {once: true});
      return;
    }
    location.replace(shell.href);
    return;
  }
  const owner = host.FitcoreAuth?.getIdentity()?.uid;
  function checkAccess() {
    if (page === 'auth.html' || (owner && owner === host.FitcoreAuth.getIdentity()?.uid)) {
      document.documentElement.setAttribute('data-fitcore-access', '');
      return;
    }
    document.documentElement.removeAttribute('data-fitcore-access');
    location.replace('auth.html');
  }
  checkAccess();
  window.addEventListener('pageshow', checkAccess);

  // Action names are resolved only against a screen's explicit handlers.
  // Stored values and quick prompts are always passed as data.
  window.bindActions = handlers => {
    document.addEventListener('click', event => {
      const el = event.target.closest('[data-action]');
      if (!el || !Object.hasOwn(handlers, el.dataset.action)) return;
      if (el.matches('a')) event.preventDefault();
      handlers[el.dataset.action](el.dataset.arg, el);
    });
  };

  document.addEventListener('error', event => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    if (image.dataset.fallback) {
      image.hidden = true;
      const icon = document.getElementById(image.dataset.fallback);
      if (icon) icon.style.display = 'flex';
      if (image.closest('.logo-img-box')) image.parentElement.style.display = 'none';
    } else if (image.alt === 'You') {
      image.replaceWith(document.createTextNode('👤'));
    }
  }, true);

  window.escHtml = value => String(value ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  window.dayTypeOf = type =>
    ['push','pull','legs','core','rest','general'].includes(type) ? type : 'general';

  // Calendar days follow the member's clock. Only timestamps are stored in UTC.
  window.fitcoreDay = (date = new Date()) => {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return [date.getFullYear(), month, day].join('-');
  };

  window.clearChatHistory = async page => {
    const send = document.getElementById('sendBtn');
    if (send.disabled || !confirm('Clear this conversation?')) return false;
    send.disabled = true;
    try {
      const response = await fitcoreFetch(BACKEND + '/clear', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({page})
      });
      if (!response.ok) throw new Error();
      return true;
    } catch {
      showToast('Could not clear this conversation. Please try again.', 'error');
      return false;
    } finally {
      send.disabled = false;
    }
  };

  window.saveChecklist = async (tasks, mode, day = new Date()) => {
    const response = await fitcoreFetch(BACKEND + '/tasks/checklist', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        tasks, mode, date: fitcoreDay(day), utc_offset_minutes: -day.getTimezoneOffset()
      })
    });
    if (!response.ok) throw new Error('Could not save the checklist.');
    const result = await response.json();
    if (!Array.isArray(result.tasks)) throw new Error('Missing checklist.');
    return result.tasks;
  };

  window.saveWorkoutPlan = async (plan, raw) => {
    const response = await fitcoreFetch(BACKEND + '/plan/save', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({plan, raw})
    });
    if (!response.ok) throw new Error('Could not save the plan.');
    const now = new Date();
    const meta = {createdAt: now.toISOString(), dayCount: Object.keys(plan).length};
    fitcoreState.setItem('fitcore_plan_v1', raw);
    fitcoreState.setItem('fitcore_plan_full_v1', JSON.stringify(plan));
    fitcoreState.setItem('fitcore_plan_meta_v1', JSON.stringify(meta));
    const today = now.toLocaleDateString('en-US', {weekday: 'long'}).toLowerCase();
    // An explicit rest day replaces unfinished plan rows, keeping custom and completed ones.
    if (Array.isArray(plan[today])) await saveChecklist(plan[today], 'plan', now);
    return meta;
  };
})();
