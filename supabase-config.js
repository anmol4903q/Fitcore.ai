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
        if (!user || auth.isRecovering()) throw new Error('Sign in to continue.');
        return user.uid;
      },
      requireAuth: () => Boolean(getIdentity() && !auth.isRecovering()),
      supabaseLogin: auth.login, supabaseRegister: auth.register, supabaseGoogleLogin: auth.google,
      supabaseRequestRecovery: auth.requestRecovery, supabaseUpdatePassword: auth.updatePassword,
      isPasswordRecovery: auth.isRecovering,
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
  let subscription = null;
  let identity = null;
  let verifiedUid = null;
  let recovery = false;
  let opening = null;
  let generation = 0;

  // Retire old login markers without touching feature records saved by older versions.
  const projectRef = new URL(projectUrl).hostname.split('.')[0];
  const sessionKey = 'fitcore-' + projectRef + '-session-v2';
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
          if (key !== sessionKey) return;
          const session = JSON.parse(value);
          const { access_token, refresh_token, expires_at, expires_in, token_type, user } = session;
          storage.setItem(key, JSON.stringify({
            access_token, refresh_token, expires_at, expires_in, token_type, user: { id: user.id }
          }));
        },
        removeItem(key) {
          storage.removeItem(key);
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
    recovery = false;
    window.FitcoreStorage.clear();
    if (notify) ended.forEach(handler => handler(hadAccount));
  }

  // Storage events arrive only in other documents. Reopen their sign-in screen
  // to verify the new session and load its cloud data before showing private UI.
  function syncTabs() {
    if (recovery || !storage || callback || callbackReady) return;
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
        persistSession: Boolean(storage) && !recovery, storageKey: sessionKey, storage,
        autoRefreshToken: true, detectSessionInUrl: false, flowType: 'implicit'
      }
    });
    subscription = client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' && (identity || opening || verifiedUid)) {
        if (recovery || !storage || !storedOwner()) clearAccount(true);
      } else if (verifiedUid && session?.user && session.user.id !== verifiedUid &&
                 (!storage || recovery || storedOwner() !== verifiedUid)) {
        clearAccount(true);
      }
    }).data.subscription;
    return client;
  }

  // Read the Supabase implicit-flow fragment once and erase credentials from
  // the address bar before the shell opens a page or follows another link.
  function takeCallback() {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (!fragment.has('access_token') && !fragment.has('refresh_token') && !fragment.has('error') && !url.searchParams.has('error')) return null;
    const error = fragment.get('error_description') || fragment.get('error') || url.searchParams.get('error_description') || url.searchParams.get('error');
    const result = { error, access_token: fragment.get('access_token'), refresh_token: fragment.get('refresh_token'), recovery: fragment.get('type') === 'recovery' };
    url.hash = '';
    ['error', 'error_code', 'error_description'].forEach(key => url.searchParams.delete(key));
    window.history.replaceState(null, '', url);
    return result;
  }
  let callback = takeCallback();
  let callbackReady = null;
  async function consumeCallback() {
    const value = callback;
    callback = null;
    if (value.error) throw new Error(value.error);
    if (!value.access_token || !value.refresh_token) throw new Error('The sign-in link is incomplete. Request a new link.');
    recovery = value.recovery;
    const { error } = await getClient().auth.setSession({ access_token: value.access_token, refresh_token: value.refresh_token });
    if (error) throw error;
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
    if (!uid || recovery) throw new Error('Sign in to continue.');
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
    const provider = user.app_metadata?.provider || 'email';
    const name = [meta.full_name, meta.name, meta.display_name, user.email?.split('@')[0]]
      .find(value => typeof value === 'string' && value.trim());
    const snapshot = Object.freeze({
      uid: user.id, email: user.email || '', provider, mode: provider,
      name: name?.trim().slice(0, 120) || 'Member',
      picture: avatarUrl(meta.avatar_url || meta.picture),
    });
    verifiedUid = user.id;
    if (!recovery) {
      const response = await send(checkedBackendRequest(backendUrl + '/user/sync', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
      }), session.access_token);
      if (!response.ok) throw new Error('Fitcore could not open your account. Check the connection and retry.');
      if (epoch !== generation) throw new Error('Your sign-in session has changed.');
      await window.FitcoreStorage.open(user.id, session.access_token);
    }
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

  function returnUrl(flag) {
    const url = new URL('app.html', window.location.href);
    url.searchParams.set('page', 'auth.html');
    if (flag) url.searchParams.set(flag, '1');
    return url.href;
  }

  async function login(email, password) {
    const { data, error } = await getClient().auth.signInWithPassword({ email, password });
    if (error) throw error;
    if (!data.session || !(await ready())) throw new Error('Sign-in did not return a verified session.');
    return data;
  }

  async function register(email, password, name) {
    const { data, error } = await getClient().auth.signUp({
      email, password, options: { emailRedirectTo: returnUrl('setup'), data: { full_name: name } }
    });
    if (error) throw error;
    if (data.session && !(await ready())) throw new Error('Could not verify the registered account.');
    return data;
  }

  async function google() {
    const { data, error } = await getClient().auth.signInWithOAuth({
      provider: 'google', options: { redirectTo: returnUrl(), skipBrowserRedirect: true }
    });
    if (error) throw error;
    if (!data.url || new URL(data.url).origin !== new URL(projectUrl).origin) throw new Error('The sign-in provider returned an invalid redirect.');
    window.location.assign(data.url);
  }

  async function requestRecovery(email) {
    const { error } = await getClient().auth.resetPasswordForEmail(email, { redirectTo: returnUrl('recovery') });
    if (error) throw error;
  }

  async function updatePassword(password) {
    if (!recovery || !(await ready())) throw new Error('Request a new password reset link.');
    const { error } = await getClient().auth.updateUser({ password });
    if (error) throw error;
    // A reset link is private to its tab until the password change succeeds.
    const { data: { session } } = await client.auth.getSession();
    subscription.unsubscribe();
    client.auth.dispose?.();
    client = null;
    clearAccount(false);
    try {
      if (!session) throw new Error('Recovery session expired.');
      const { error } = await getClient().auth.setSession({
        access_token: session.access_token, refresh_token: session.refresh_token
      });
      if (error || !(await ready())) throw new Error('Sign in again.');
    } catch (error) {
      throw new Error('Your password was changed. Sign in again to open your Fitcore account.', { cause: error });
    }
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
    if (uid && storage && !recovery && storedOwner() !== uid) {
      clearAccount(true);
      return;
    }
    try {
      await client?.auth.signOut({ scope: 'local' });
    } finally {
      if (epoch === generation) {
        if (!recovery && uid && storedOwner() === uid) storage.removeItem(sessionKey);
        clearAccount(true);
      }
    }
  }

  expose(Object.freeze({
    backendUrl, client: getClient, ready, login, register, google, requestRecovery, updatePassword, signOut,
    getIdentity: () => identity, isRecovering: () => recovery, fetch: authenticatedFetch,
    onSessionEnd(handler) { ended.add(handler); return () => ended.delete(handler); },
  }));
})();
