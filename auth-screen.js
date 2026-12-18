(() => {
  'use strict';
  if (!document.documentElement.hasAttribute('data-fitcore-access')) return;
  const {mark, icon} = window.FitcoreUI;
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

  const params = new URLSearchParams(location.search);
  const screens = {
    login: ['Welcome back', 'Sign in to your Fitcore account.', 'Sign in', 'enter'],
    join: ['Create an account', 'Start with a few details about you.', 'Create account', 'signup'],
    forgot: ['Forgot password?', 'Enter your email to request a password reset.', 'Send reset link', 'resetlink'],
    change: ['Set a new password', 'Choose a password with at least 8 characters.', 'Save password', 'change'],
    registered: ['Check your inbox', 'Follow the link in your email to finish signing up. If you already have an account, sign in.'],
    sent: ['Check your inbox', 'If an account uses this email, you’ll receive a link to reset your password.']
  };
  let entry = document.querySelector('.entry');
  let mode, email = '', busy = false;

  function passwordField(id, title, current = false) {
    return `<div class="field">
      <div class="row spread">
        <label for="${id}">${title}</label>
        ${current ? '<button type="button" class="textlink" data-act="forgot">Forgot password?</button>' : ''}
      </div>
      <div class="password-box">
        <input type="password" name="${id}" id="${id}" autocomplete="${current ? 'current-password' : 'new-password'}"
          ${current ? '' : 'minlength="8"'} ${id === 'regPass' ? 'placeholder="At least 8 characters"' : ''} required>
        <button class="ib" type="button" data-act="reveal" aria-label="Show password" aria-controls="${id}">
          <svg class="ic" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">
            <path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>
          </svg>
        </button>
      </div>
    </div>`;
  }

  function show(next) {
    const [title, detail, label, action] = screens[next];
    const join = next === 'join', login = next === 'login';
    const emailId = join ? 'regEmail' : 'loginEmail';
    const pane = document.createElement('section');
    pane.className = 'entry';
    pane.innerHTML = `<h1 tabindex="-1">${title}</h1><p class="m">${detail}</p>
      ${action ? `<form id="authform" method="post">
        ${join ? '<label class="field">Name<input autocomplete="name" type="text" id="regName" name="name" maxlength="120" required></label>' : ''}
        ${next === 'change'
          ? passwordField('newPassword', 'New password') + passwordField('confirmNewPassword', 'Confirm password')
          : `<label class="field">Email<input id="${emailId}" name="email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>`}
        ${join || login ? passwordField(join ? 'regPass' : 'loginPass', 'Password', login) : ''}
        <p class="field-error" role="alert" hidden></p>
        <button type="submit" class="btn mainlink" data-act="${action}">${label} ${icon('arrow')}</button>
      </form>` : ''}
      <div class="switchline">
        ${login ? 'New to Fitcore?' : join ? 'Already have an account?' : ''}
        ${next === 'change' ? '<a class="textlink" href="app.html?page=auth.html" target="_top">Back to sign in</a>'
          : `<button type="button" class="textlink" data-act="${login ? 'join' : 'login'}">${login ? 'Create account' : join ? 'Sign in' : 'Back to sign in'}</button>`}
      </div>`;
    if ((login || join) && window.parent.FITCORE_CONFIG?.googleEnabled !== false) {
      pane.querySelector('form').prepend(document.getElementById('provider').content.cloneNode(true));
    }
    const input = pane.querySelector('input[type=email]');
    if (input) input.value = email;
    entry.replaceWith(pane);
    entry = pane;
    if (mode) entry.querySelector('h1').focus({preventScroll: true});
    document.getElementById('pg').scrollTop = 0;
    mode = next;
  }

  function error(message) {
    const box = entry.querySelector('[role=alert]');
    box.hidden = false;
    box.textContent = message;
    box.scrollIntoView({block: 'nearest'});
  }

  function enterApp() {
    const destination = params.get('setup') === '1' ? 'profile-setup.html' : window.parent.fitcoreDestination();
    location.replace(destination);
  }

  async function authenticate(action) {
    if (busy) return;
    const form = entry.querySelector('form');
    const controls = entry.querySelectorAll('input, button');
    const button = form.querySelector(`[data-act="${action}"]`);
    const label = button.innerHTML;
    email = form.elements.email?.value.trim() || '';
    busy = true;
    form.setAttribute('aria-busy', 'true');
    form.querySelector('[role=alert]').hidden = true;
    for (const control of controls) control.disabled = true;
    button.textContent = 'Please wait…';
    try {
      switch (action) {
        case 'google':
          await supabaseGoogleLogin();
          break;
        case 'enter':
          await supabaseLogin(email, form.elements.loginPass.value);
          enterApp();
          break;
        case 'signup': {
          const name = form.elements.namedItem('name').value.trim();
          if (!name) return error('Enter a name to continue.');
          const {session, user} = await supabaseRegister(email, form.elements.regPass.value, name);
          if (!user) return error('Could not create your account. Try again.');
          if (session?.user?.id) location.replace('profile-setup.html');
          else show('registered');
          break;
        }
        case 'resetlink':
          await supabaseRequestRecovery(email);
          show('sent');
          break;
        case 'change': {
          const password = form.elements.newPassword.value;
          if (password !== form.elements.confirmNewPassword.value) return error('Enter the same password in both fields.');
          await supabaseUpdatePassword(password);
          form.reset();
          location.replace('index.html');
          break;
        }
      }
    } catch (cause) {
      error(cause.message || 'Could not complete this request. Please try again.');
    } finally {
      for (const control of controls) control.disabled = false;
      button.innerHTML = label;
      form.removeAttribute('aria-busy');
      busy = false;
    }
  }

  document.addEventListener('submit', event => {
    event.preventDefault();
    authenticate(screens[mode][3]);
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('button[data-act]');
    if (!button || busy) return;
    const action = button.dataset.act;
    if (action === 'google') authenticate(action);
    if (['login', 'join', 'forgot'].includes(action)) {
      email = entry.querySelector('input[type=email]')?.value.trim() ?? email;
      show(action);
    }
    if (action === 'reveal') {
      const field = document.getElementById(button.getAttribute('aria-controls'));
      const hidden = field.type === 'password';
      field.type = hidden ? 'text' : 'password';
      button.setAttribute('aria-label', hidden ? 'Hide password' : 'Show password');
    }
  });

  // A recovery URL alone never authorizes a password change.
  handleSupabaseSession().then(account => {
    if (isPasswordRecovery() || params.get('recovery') === '1') {
      if (isPasswordRecovery() && account?.uid) show('change');
      else {
        show('login');
        error('This reset link has expired. Request a new link using Forgot password.');
      }
    } else if (account?.uid) enterApp();
    else show('login');
  }).catch(() => {
    show('login');
    error('Could not verify your session. Check your connection and try again.');
  });
})();
