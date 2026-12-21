(() => {
  'use strict';
  if (!document.documentElement.hasAttribute('data-fitcore-access')) return;
  const {mark} = window.FitcoreUI;
  for (const logo of document.querySelectorAll('.logo')) logo.innerHTML = mark;

  // Smoothstep gives both ends of a fade a zero slope.
  const ease=t=>t*t*(3-2*t)
  function stops(from,to,span=1){
    return Array.from({length:17},(_,i)=>{
      const t=i/16,a=from+(to-from)*ease(t)
      return `<stop offset="${span*t}" stop-color="currentColor" stop-opacity="${a.toFixed(4)}"/>`
    }).join('')
  }
  const blueStops=Array.from({length:17},(_,i)=>{
    const t=i/16,rgb=[16,40,107].map((v,j)=>Math.round(v+([87,134,255][j]-v)*ease(t)))
    return `<stop offset="${t}" stop-color="rgb(${rgb.join(',')})"/>`
  }).join('')

  const bends=Array.from({length:12},(_,i)=>{
    const r=120+i*28
    return `<path d="M${300-r} 820V404A${r} ${r} 0 0 1 300 ${404-r}H1050" fill="none" stroke="${i===5?'#8cafff':'#6f90ea'}" stroke-width="${i===5?3:1.2}" opacity="${i===5?1:.72}"/>`
  }).join('')
  const track=`<svg viewBox="0 0 640 640" preserveAspectRatio="xMidYMid slice" aria-hidden="true" class="track"><defs>
    <linearGradient id="lane" x1="0" y1="1" x2=".85" y2="0">${blueStops}</linearGradient>
    <linearGradient id="fade" color="white" x1="0" y1="0" x2="0" y2="1">${stops(0,1,.63)}</linearGradient>
    <mask id="edge"><rect width="640" height="640" fill="url(#fade)"/></mask>
  </defs><g mask="url(#edge)"><g transform="translate(80 74) rotate(26 310 400)">
    <path d="M40 820V404A260 260 0 0 1 300 144H1050" fill="none" stroke="url(#lane)" stroke-width="28"/>
    ${bends}
    <g fill="white" opacity=".83"><path d="M26 468h28v4H26zM26 482h28v4H26zM26 496h28v4H26z"/></g>
  </g></g></svg>`
  document.querySelector('.brand-side').insertAdjacentHTML('beforeend', track);

  const google = document.querySelector('[data-act="google"]');
  const acceptance = document.getElementById('accept-policy');
  const status = document.getElementById('signin-status');
  const error = document.querySelector('.entry [role="alert"]');
  const enabled = window.parent.FITCORE_CONFIG?.googleEnabled !== false;

  function showSignIn(message = '') {
    acceptance.checked = false;
    acceptance.disabled = !enabled;
    google.disabled = true;
    google.removeAttribute('aria-busy');
    status.textContent = enabled
      ? 'Sign in or create an account with Google.'
      : 'Google sign-in is not available in this preview yet. Refresh once setup is complete.';
    if (window.parent.fitcoreAccountDeleted) {
      status.textContent = 'Your FitCore account was deleted. Signing in again creates a new account.';
      delete window.parent.fitcoreAccountDeleted;
    }
    error.hidden = !enabled || !message;
    error.textContent = message;
  }

  acceptance.addEventListener('change', () => {
    google.disabled = !enabled || acceptance.disabled || !acceptance.checked;
  });

  google.addEventListener('click', async () => {
    if (!enabled || google.disabled || acceptance.disabled || !acceptance.checked) return;
    acceptance.disabled = true;
    google.disabled = true;
    google.setAttribute('aria-busy', 'true');
    error.hidden = true;
    status.textContent = 'Opening Google…';
    try {
      await window.supabaseGoogleLogin(acceptance.checked);
    } catch {
      showSignIn('Could not open Google. Check your connection and try again.');
      acceptance.focus();
    }
  });

  // Returning from Google's account picker can restore a disabled button.
  window.addEventListener('pageshow', event => {
    if (event.persisted) showSignIn();
  });

  window.handleSupabaseSession().then(account => {
    if (account?.uid) {
      location.replace(window.parent.fitcoreDestination());
      return;
    }
    const failed = new URLSearchParams(location.search).has('error');
    showSignIn(failed ? 'Google sign-in was interrupted. Try again.' : '');
  }).catch(() => {
    showSignIn('Could not verify your session. Please sign in again.');
  });
})();
