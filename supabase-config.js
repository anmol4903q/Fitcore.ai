// Each app shell owns one client. Its embedded screens share the verified account.
(() => {
  'use strict';

  function expose(auth) {
    const privatePage = window.FitcoreShell !== true && !window.location.pathname.endsWith('/auth.html');
    const owner = privatePage ? auth.getIdentity() : null;
    const currentPage = () => !privatePage || (owner !== null && auth.getIdentity() === owner);
    const getIdentity = () => currentPage() ? auth.getIdentity() : null;
    Object.assign(window, {
      FitcoreAuth: auth, BACKEND: auth.backendUrl,
      getSupabase: () => currentPage() ? auth.client() : null,
      getLocalAuth: getIdentity,
      handleSupabaseSession: async () => { await auth.ready(); return getIdentity(); },
      getUserId: () => {
        const user = getIdentity();
        if (!user) throw new Error('Sign in to continue.');
        return user.uid;
      },
      requireAuth: () => Boolean(getIdentity()),
      supabaseGoogleLogin: auth.google,
      supabaseSignOut: () => currentPage() ? auth.signOut() : Promise.resolve(),
      fitcoreFetch: (input, init) => currentPage()
        ? auth.fetch(input, init)
        : Promise.reject(new Error('This page belongs to a previous session.')),
    });
  }

  if (window.FitcoreShell !== true) {
    let host;
    try { if (window.parent !== window && window.parent.FitcoreShell === true) host = window.parent; }
    catch { /* A cross-origin embed cannot host a Fitcore session. */ }
    if (!host) return;
    expose(host.FitcoreAuth);
    window.fitcoreState = host.FitcoreStorage.forPage();
    return;
  }

  const settings = window.FITCORE_CONFIG || {};
  const projectUrl = settings.supabaseUrl;
  const anonKey = settings.supabaseAnonKey;
  if (!projectUrl || !anonKey || !settings.backendUrl) throw new Error('Fitcore could not load its sign-in settings.');
  const backend = new URL(settings.backendUrl);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(backend.hostname);
  if (backend.protocol !== 'https:' && !(loopback && backend.protocol === 'http:')) throw new Error('The Fitcore API requires HTTPS.');
  const backendUrl = backend.href.replace(/\/+$/, '');
  const trustedFetch = window.fetch.bind(window);
  const ended = new Set();
  let client = null;
  let identity = null;
  let verifiedUid = null;
  let opening = null;
  let generation = 0;

  // Retire old login markers without touching feature records saved by older versions.
  const projectRef = new URL(projectUrl).hostname.split('.')[0];
  const sessionKey = 'fitcore-' + projectRef + '-session-v2';
  const policyKey = sessionKey + '-accepted-policy';
  const policyVersion = '2026-12-21';
  const tokenKey = 'sb-' + projectRef + '-auth-token';
  const legacyAuthKeys = ['fitcore_auth_v3', 'fitcore_session_v1', 'fitcore_user_id',
    tokenKey, tokenKey + '-code-verifier', tokenKey + '-user'];
  for (const storageName of ['localStorage', 'sessionStorage']) {
    try {
      const storage = window[storageName];
      legacyAuthKeys.forEach(key => storage.removeItem(key));
    } catch { /* Browser storage can be disabled altogether. */ }
  }

  // Keep just the credentials and their owner between tabs. Supabase's default
  // serialized session also contains profile metadata and OAuth provider tokens.
  function sharedStorage() {
    try {
      const storage = window.localStorage;
      storage.setItem(sessionKey + '-probe', '1');
      storage.removeItem(sessionKey + '-probe');
      return {
        getItem(key) {
          if (key === sessionKey + '-code-verifier') return window.sessionStorage.getItem(key);
          if (key !== sessionKey) return null;
          const value = storage.getItem(key);
          if (!value) return null;
          try {
            const session = JSON.parse(value);
            if (session?.user?.id && session.access_token && session.refresh_token &&
                Number.isFinite(session.expires_at)) return value;
          } catch { /* Discard an unreadable session. */ }
          storage.removeItem(key);
          return null;
        },
        setItem(key, value) {
          if (key === sessionKey + '-code-verifier') return window.sessionStorage.setItem(key, value);
          if (key !== sessionKey) return;
          const session = JSON.parse(value);
          const { access_token, refresh_token, expires_at, expires_in, token_type, user } = session;
          storage.setItem(key, JSON.stringify({
            access_token, refresh_token, expires_at, expires_in, token_type, user: { id: user.id }
          }));
        },
        removeItem(key) {
          if (key === sessionKey + '-code-verifier') window.sessionStorage.removeItem(key);
          else if (key === sessionKey) storage.removeItem(key);
        },
      };
    } catch {
      return null;
    }
  }
  const storage = sharedStorage();

  function storedOwner() {
    if (!storage) return null;
    try {
      const session = JSON.parse(storage.getItem(sessionKey));
      return session?.access_token && session.refresh_token && session.user?.id || null;
    } catch {
      return null;
    }
  }

  function clearAccount(notify) {
    const hadAccount = Boolean(identity || verifiedUid || opening);
    generation++;
    identity = null;
    verifiedUid = null;
    opening = null;
    window.FitcoreStorage.clear();
    if (notify) ended.forEach(handler => handler(hadAccount));
  }

  // Storage events arrive only in other documents. Reopen their sign-in screen
  // to verify the new session and load its cloud data before showing private UI.
  function syncTabs() {
    if (!storage || callback || callbackReady) return;
    const uid = identity?.uid || verifiedUid || opening?.uid || null;
    if (storedOwner() !== uid) clearAccount(true);
  }
  window.addEventListener('storage', event => {
    if (event.key === sessionKey || event.key === null) syncTabs();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) syncTabs();
  });

  function getClient() {
    if (client) return client;
    if (!window.supabase?.createClient) throw new Error('Sign-in could not load. Check your connection and retry.');
    client = window.supabase.createClient(projectUrl, anonKey, {
      auth: {
        persistSession: Boolean(storage), storageKey: sessionKey, storage,
        autoRefreshToken: true, detectSessionInUrl: false, flowType: 'pkce'
      }
    });
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' && (identity || opening || verifiedUid)) {
        if (!storage || !storedOwner()) clearAccount(true);
      } else if (verifiedUid && session?.user && session.user.id !== verifiedUid &&
                 (!storage || storedOwner() !== verifiedUid)) {
        clearAccount(true);
      }
    });
    return client;
  }

  // Only the initiating tab has the PKCE verifier. Never accept bearer
  // credentials in a URL, including older email recovery links.
  function takeCallback() {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const params = url.searchParams;
    const rejected = ['error', 'error_code', 'error_description', 'access_token', 'refresh_token', 'recovery']
      .some(key => params.has(key) || fragment.has(key));
    if (!params.has('code') && !rejected) return null;
    const code = rejected || params.getAll('code').length !== 1 ? null : params.get('code');
    url.hash = '';
    url.search = '';
    window.history.replaceState(null, '', url);
    return {code};
  }
  let callback = takeCallback();
  let callbackReady = null;
  async function consumeCallback() {
    const {code} = callback;
    callback = null;
    try {
      // Only exchange a code from a sign-in started after accepting this policy.
      const accepted = window.sessionStorage.getItem(policyKey);
      window.sessionStorage.removeItem(policyKey);
      if (!code || code.length > 2048 || accepted !== policyVersion) throw new Error();
      const {data, error} = await getClient().auth.exchangeCodeForSession(code);
      if (error || !data?.session?.access_token) throw new Error();
    } catch {
      throw new Error('Google sign-in was interrupted. Try again.', {cause: 'oauth'});
    } finally {
      storage?.removeItem(sessionKey + '-code-verifier');
    }
  }

  function checkedBackendRequest(input, init) {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const basePath = backend.pathname.replace(/\/+$/, '');
    if (url.username || url.password || url.origin !== backend.origin ||
        (basePath && url.pathname !== basePath && !url.pathname.startsWith(basePath + '/'))) {
      throw new Error('The authenticated request must target the configured Fitcore API.');
    }
    return request;
  }

  function send(request, token) {
    const headers = new Headers(request.headers);
    headers.set('Authorization', 'Bearer ' + token);
    return trustedFetch(request, { headers, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' });
  }

  async function authenticatedFetch(input, init) {
    const request = checkedBackendRequest(input, init);
    const uid = verifiedUid;
    const epoch = generation;
    if (!uid) throw new Error('Sign in to continue.');
    const { data, error } = await getClient().auth.getSession();
    if (error) throw error;
    const session = data.session;
    if (epoch !== generation || !session?.access_token || session.user.id !== uid) throw new Error('Your sign-in session has ended.');
    return send(request, session.access_token);
  }

  function avatarUrl(value) {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password &&
          (url.hostname === 'googleusercontent.com' || url.hostname.endsWith('.googleusercontent.com'))) {
        return url.href;
      }
    } catch { /* Use initials for invalid metadata. */ }
    return null;
  }

  // A Google-linked account may retain email as its original provider.
  // The API still checks the sign-in method on this token before opening data.
  function hasGoogleIdentity(metadata) {
    if (!['google', 'email'].includes(metadata?.provider)) return false;
    if (!Object.hasOwn(metadata, 'providers')) return metadata.provider === 'google';
    const { providers } = metadata;
    return Array.isArray(providers) && providers.includes('google') &&
      providers.every(provider => provider === 'google' || provider === 'email');
  }

  async function prepareAccount(session, epoch) {
    const { data, error } = await getClient().auth.getUser(session.access_token);
    if (epoch !== generation) return null;
    if (error && [400, 401, 403].includes(error.status)) {
      await signOut();
      return null;
    }
    if (error) throw error;
    const user = data.user;
    if (!user?.id || user.id !== session.user.id) {
      await signOut();
      throw new Error('Unable to verify this account.');
    }
    const meta = user.user_metadata || {};
    if (!hasGoogleIdentity(user.app_metadata)) {
      await signOut();
      return null;
    }
    const name = [meta.full_name, meta.name, meta.display_name, user.email?.split('@')[0]]
      .find(value => typeof value === 'string' && value.trim());
    const snapshot = Object.freeze({
      uid: user.id, email: user.email || '', provider: 'google', mode: 'google',
      name: name?.trim().slice(0, 120) || 'Member',
      picture: avatarUrl(meta.avatar_url || meta.picture),
    });
    verifiedUid = user.id;
    const response = await send(checkedBackendRequest(backendUrl + '/user/sync', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }), session.access_token);
    if (response.status === 401) {
      if (epoch === generation) await signOut();
      return null;
    }
    if (!response.ok) throw new Error('Fitcore could not open your account. Check the connection and retry.');
    if (epoch !== generation) throw new Error('Your sign-in session has changed.');
    await window.FitcoreStorage.open(user.id, session.access_token);
    if (epoch !== generation) throw new Error('Your sign-in session has changed.');
    identity = snapshot;
    return identity;
  }

  async function ready() {
    if (callback) callbackReady = consumeCallback();
    if (callbackReady) {
      const pending = callbackReady;
      try { await pending; } finally { if (callbackReady === pending) callbackReady = null; }
    }
    const epoch = generation;
    const { data, error } = await getClient().auth.getSession();
    if (epoch !== generation) return null;
    if (error && !storedOwner() && [400, 401, 403].includes(error.status)) return null;
    if (error) throw error;
    const session = data.session;
    if (!session?.access_token) {
      if (verifiedUid) clearAccount(true);
      return null;
    }
    if (identity?.uid === session.user.id) return identity;
    if (opening?.uid === session.user.id) return opening.promise;
    if (opening || (verifiedUid && verifiedUid !== session.user.id)) clearAccount(true);
    const current = generation;
    const promise = prepareAccount(session, current).catch(err => {
      if (current === generation) {
        verifiedUid = null;
        window.FitcoreStorage.clear();
      }
      throw err;
    }).finally(() => { if (opening?.promise === promise) opening = null; });
    opening = { uid: session.user.id, promise };
    return promise;
  }

  async function google(accepted) {
    if (accepted !== true) throw new Error('Accept the Privacy and Security Policy to continue.');
    if (settings.googleEnabled === false || !storage) throw new Error('Google sign-in requires site storage.');
    const redirectTo = new URL('app.html', window.location.href).href;
    const { data, error } = await getClient().auth.signInWithOAuth({
      provider: 'google', options: { redirectTo, skipBrowserRedirect: true }
    });
    if (error) throw error;
    const target = new URL(data.url);
    if (target.origin !== new URL(projectUrl).origin || target.pathname !== '/auth/v1/authorize' ||
        target.searchParams.get('provider') !== 'google' || !storage.getItem(sessionKey + '-code-verifier')) {
      throw new Error('Unable to start Google sign-in.');
    }
    window.rememberFitcoreDestination();
    window.sessionStorage.setItem(policyKey, policyVersion);
    window.location.assign(target.href);
  }

  async function deleteAccount(owner, confirmation) {
    if (!owner || owner !== identity || confirmation !== 'DELETE' || storedOwner() !== owner.uid) {
      throw new Error('Confirm removal of the signed-in account.');
    }
    const epoch = generation;
    const { data, error } = await getClient().rpc('fitcore_delete_account', {
      p_confirmation: confirmation, p_expected_user: owner.uid
    });
    if (error || data !== true) throw new Error('Could not confirm account deletion.');
    if (generation !== epoch || owner !== identity) return;
    // The database already removed the session. Drop local credentials directly
    // instead of trying to save pending data or revoke a now-missing session.
    if (storedOwner() === owner.uid) storage.removeItem(sessionKey);
    window.fitcoreAccountDeleted = true;
    clearAccount(true);
  }

  async function signOut() {
    const epoch = generation;
    try { await window.FitcoreStorage.flush(); }
    catch {
      if (epoch !== generation) return;
      if (!window.confirm('Some changes could not be saved. Sign out and discard those changes?')) return;
    }
    if (epoch !== generation) return;
    const uid = verifiedUid || opening?.uid;
    if (uid && storage && storedOwner() !== uid) {
      clearAccount(true);
      return;
    }
    try {
      await client?.auth.signOut({ scope: 'local' });
    } finally {
      if (epoch === generation) {
        if (uid && storedOwner() === uid) storage.removeItem(sessionKey);
        clearAccount(true);
      }
    }
  }

  expose(Object.freeze({
    backendUrl, client: getClient, ready, google, signOut, deleteAccount,
    getIdentity: () => identity, fetch: authenticatedFetch,
    onSessionEnd(handler) { ended.add(handler); return () => ended.delete(handler); },
  }));
})();
