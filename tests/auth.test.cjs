const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = readFileSync(path.join(__dirname, '..', 'supabase-config.js'), 'utf8');
const backend = 'https://api.example.test';
const privateUrl = backend + '/progress';

function browserStorage() {
  const records = new Map([
    ['fitcore_auth_v3', 'obsolete login'],
    ['sb-project-auth-token', 'obsolete token'],
    ['sb-other-auth-token', 'another application'],
    ['fitcore_journal_v1', 'old private entry'],
  ]);
  const accesses = [];
  return {
    records, accesses,
    getItem(key) { accesses.push(['read', key]); return records.get(key) ?? null; },
    setItem(key, value) { accesses.push(['write', key]); records.set(key, value); },
    removeItem(key) { records.delete(key); },
  };
}

function shell(shared = browserStorage(), suffix = '') {
  const requests = [];
  const client = { session: null };
  const listeners = {};
  let announce;
  const auth = {
    onAuthStateChange(fn) {
      announce = fn;
      return { data: { subscription: { unsubscribe() { announce = undefined; } } } };
    },
    async getSession() {
      const { persistSession, storage, storageKey } = client.options;
      if (persistSession) client.session = JSON.parse(storage.getItem(storageKey));
      return { data: { session: client.session } };
    },
    async getUser(token) {
      const uid = client.session?.user.id;
      return { data: { user: uid && token === 'synthetic-' + uid ? googleUser(uid) : null } };
    },
    async stopAutoRefresh() {},
    async signOut() {
      if (client.options.persistSession) client.options.storage.removeItem(client.options.storageKey);
      client.session = null;
      announce('SIGNED_OUT', null);
      return {};
    },
  };
  const win = {
    FitcoreShell: true,
    FITCORE_CONFIG: { supabaseUrl: 'https://project.supabase.co', supabaseAnonKey: 'public-test-key', backendUrl: backend, googleEnabled: true },
    location: new URL('https://fitcore.example.test/app.html' + suffix),
    history: { replaceState(_state, _title, url) { win.location.href = new URL(url, win.location).href; } },
    localStorage: shared, sessionStorage: browserStorage(),
    addEventListener(type, fn) { listeners[type] = fn; },
    FitcoreStorage: { async open() {}, async flush() {}, clear() {}, forPage() { return {}; } },
    supabase: { createClient(_url, _key, options) { client.options = options.auth; return { auth }; } },
    async fetch(request, init) {
      requests.push({ url: request.url, token: init.headers.get('Authorization') });
      return requests.deny ? {ok: false, status: 401} : { ok: true };
    },
  };
  function load(window) { vm.runInNewContext(source, { window, URL, URLSearchParams, Request, Headers, atob }); }
  load(win);
  function googleUser(uid) {
    return {
      id: uid, email: uid + '@example.test', app_metadata: { provider: 'google' },
      user_metadata: { full_name: 'Member' }
    };
  }
  function issue(uid) {
    win.getSupabase();
    client.session = {
      access_token: 'synthetic-' + uid, refresh_token: 'renew-' + uid,
      expires_at: Math.floor(Date.now() / 1000) + 3600, provider_token: 'provider-secret',
      user: googleUser(uid)
    };
    if (client.options.persistSession) {
      client.options.storage.setItem(client.options.storageKey, JSON.stringify(client.session));
    }
    announce('SIGNED_IN', client.session);
    return client.session;
  }
  function select(uid) {
    issue(uid);
    return win.handleSupabaseSession();
  }
  function page() {
    const frame = { parent: win, location: new URL('progress.html', win.location) };
    load(frame);
    return frame;
  }
  return { win, auth, client, requests, select, issue, page, listeners };
}

test('Google uses PKCE and a callback exchanges its code once before opening private data', async () => {
  const { win, auth, client, issue, requests } = shell(browserStorage(), '?code=synthetic-code');
  win.sessionStorage.setItem('fitcore-project-session-v2-accepted-policy','2026-12-21');
  let exchanges = 0;
  auth.exchangeCodeForSession = async code => {
    exchanges++;
    assert.equal(code, 'synthetic-code');
    assert.equal(win.location.searchParams.has('code'), false);
    assert.deepEqual(requests, []);
    return {data: {session: issue('alice')}, error: null};
  };
  const [first, second] = await Promise.all([win.handleSupabaseSession(), win.handleSupabaseSession()]);
  assert.equal(first.uid, 'alice');
  assert.equal(second.uid, 'alice');
  assert.equal(client.options.flowType, 'pkce');
  assert.equal(client.options.detectSessionInUrl, false);
  assert.equal(exchanges, 1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, backend + '/user/sync');
  for (const legacy of ['supabaseLogin', 'supabaseRegister', 'supabaseRequestRecovery', 'supabaseUpdatePassword']) {
    assert.equal(win[legacy], undefined);
  }
});

test('missing or stale acknowledgement prevents starting or completing a new Google login', async () => {
  const {win} = shell();
  await assert.rejects(win.supabaseGoogleLogin(), /Accept the Privacy/);
  await assert.rejects(win.supabaseGoogleLogin(false), /Accept the Privacy/);
  for (const version of ['', '2020-01-01']) {
    const {win, auth, requests} = shell(browserStorage(), '?code=synthetic');
    if (version) win.sessionStorage.setItem('fitcore-project-session-v2-accepted-policy', version);
    let exchanges = 0;
    auth.exchangeCodeForSession = async () => { exchanges++; };
    await assert.rejects(win.handleSupabaseSession(), /interrupted/);
    assert.equal(exchanges, 0);
    assert.deepEqual(requests, []);
    assert.equal(win.sessionStorage.getItem('fitcore-project-session-v2-accepted-policy'), null);
  }
});

test('an invalid OAuth code is removed and never opens private data', async () => {
  const { win, auth, requests } = shell(browserStorage(), '?code=expired');
  win.sessionStorage.setItem('fitcore-project-session-v2-accepted-policy','2026-12-21');
  let exchanges = 0;
  auth.exchangeCodeForSession = async () => {
    exchanges++;
    return {data: {session:null}, error: Error('Expired code')};
  };
  await assert.rejects(win.handleSupabaseSession());
  assert.equal(exchanges, 1);
  assert.equal(win.location.searchParams.has('code'), false);
  assert.equal(win.getLocalAuth(), null);
  await assert.rejects(win.fitcoreFetch(privateUrl));
  assert.deepEqual(requests, []);
});

test('a password account cannot access Fitcore by claiming Google in editable metadata', async () => {
  const { win, auth, requests, client, select } = shell();
  auth.getUser = async () => ({ data: { user: {
    id: 'alice', app_metadata: { provider: 'email' }, user_metadata: { provider: 'google' }
  } } });
  // A rejected session may return to the sign-in screen or surface a sign-in error.
  const user = await select('alice').catch(() => null);
  assert.equal(user, null);
  assert.equal(win.getLocalAuth(), null);
  assert.equal(win.localStorage.getItem(client.options.storageKey), null);
  await assert.rejects(win.fitcoreFetch(privateUrl));
  assert.deepEqual(requests, []);
});

test('a linked Google login keeps the original account ID only after API approval', async () => {
  for (const deny of [true, false]) {
    const { win, auth, requests, select } = shell();
    auth.getUser = async () => ({data:{user:{
      id:'alice', app_metadata:{provider:'email', providers:['email','google']}
    }}});
    requests.deny = deny;
    let opened = null;
    win.FitcoreStorage.open = async uid => { opened = uid; };
    const identity = await select('alice');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, backend + '/user/sync');
    assert.equal(requests[0].token, 'Bearer synthetic-alice');
    if (deny) {
      assert.equal(identity, null);
      assert.equal(opened, null);
      assert.equal(win.getLocalAuth(), null);
    } else {
      assert.equal(identity.uid, 'alice');
      assert.equal(identity.provider, 'google');
      assert.equal(opened, 'alice');
    }
  }
});

test('unknown or malformed linked providers never open account data', async () => {
  for (const app_metadata of [
    {provider:'email', providers:['email']},
    {provider:'github', providers:['google']},
    {provider:'email', providers:['email','google','github']},
    {provider:'google', providers:['google','apple']},
    {provider:'google', providers:null},
    {provider:'email', providers:'google'},
    {provider:'google', providers:[]}
  ]) {
    const { win, auth, requests, select } = shell();
    auth.getUser = async () => ({data:{user:{id:'alice', app_metadata}}});
    assert.equal(await select('alice'), null);
    assert.equal(win.getLocalAuth(), null);
    assert.deepEqual(requests, []);
  }
});

test('a rejected sign-in method clears any stale token and never loads records', async () => {
  const {win, select, client} = shell();
  await select('alice');
  // Preload a session whose method was rejected during server verification.
  const rejected = shell(win.localStorage);
  rejected.win.FitcoreStorage.open = async () => assert.fail('must not open records');
  rejected.requests.deny = true;
  assert.equal(await rejected.win.handleSupabaseSession(), null);
  assert.equal(win.localStorage.getItem(client.options.storageKey), null);
});

test('OAuth errors and old implicit credentials are discarded without a session', async () => {
  for (const suffix of ['?error=denied&error_description=untrusted', '#access_token=old&refresh_token=old']) {
    const {win, requests} = shell(browserStorage(), suffix);
    await assert.rejects(win.handleSupabaseSession(), /interrupted/);
    assert.equal(win.location.hash + win.location.search, '');
    assert.deepEqual(requests, []);
  }
});

test('a cached login or an unverified SDK session cannot open private requests', async () => {
  const { win, auth, select, requests } = shell();
  assert.equal(await win.handleSupabaseSession(), null);
  assert.throws(() => win.getUserId());
  await assert.rejects(win.fitcoreFetch(privateUrl));
  auth.getUser = async () => ({ error: new Error('identity verification failed') });
  await assert.rejects(select('unverified'), /verification failed/);
  assert.equal(win.getLocalAuth(), null);
  await assert.rejects(win.fitcoreFetch(privateUrl));
  assert.deepEqual(requests, []);
});

test('refresh and new tabs verify the same account, leaving fitness records in the cloud', async () => {
  const { win, client, select } = shell();
  await select('alice');
  assert.equal(client.options.persistSession, true);
  const saved = JSON.parse(win.localStorage.getItem(client.options.storageKey));
  assert.deepEqual(saved.user, {id: 'alice'});
  assert.equal(saved.provider_token, undefined);
  const tab = shell(win.localStorage);
  assert.equal(tab.win.getLocalAuth(), null);
  assert.equal((await tab.win.handleSupabaseSession()).uid, 'alice');
  assert.equal(tab.requests[0].token, 'Bearer synthetic-alice');
  const stale = tab.page();
  await win.supabaseSignOut();
  tab.listeners.storage({ key: client.options.storageKey });
  assert.equal(tab.win.getLocalAuth(), null);
  await assert.rejects(stale.fitcoreFetch(privateUrl));
  assert.equal(await shell(win.localStorage).win.handleSupabaseSession(), null);
  for (const store of [win.localStorage, win.sessionStorage]) {
    assert.deepEqual([...store.records.keys()], ['sb-other-auth-token', 'fitcore_journal_v1']);
  }
  assert.equal(win.getLocalAuth(), null);
});

test('an open tab reacts to another tab signing in or changing accounts', async () => {
  const first = shell();
  const other = shell(first.win.localStorage);
  assert.equal(await other.win.handleSupabaseSession(), null);
  const changes = [];
  other.win.FitcoreAuth.onSessionEnd(hadAccount => changes.push(hadAccount));
  await first.select('alice');
  const event = {key: first.client.options.storageKey};
  other.listeners.storage(event);
  assert.deepEqual(changes, [false]);
  assert.equal((await other.win.handleSupabaseSession()).uid, 'alice');
  const previousPage = other.page();
  other.listeners.storage(event);
  assert.deepEqual(changes, [false]);
  await first.select('bob');
  other.listeners.storage(event);
  assert.deepEqual(changes, [false, true]);
  assert.equal(previousPage.getLocalAuth(), null);
  assert.equal((await other.win.handleSupabaseSession()).uid, 'bob');
  await assert.rejects(previousPage.fitcoreFetch(privateUrl));
});

test('invalid credentials are cleared while temporary verification failures can be retried', async () => {
  const first = shell();
  await first.select('alice');
  for (const status of [503, 401]) {
    const other = shell(first.win.localStorage);
    other.auth.getUser = async () => ({error: Object.assign(Error('Verification failed'), {status})});
    if (status === 503) await assert.rejects(other.win.handleSupabaseSession(), /Verification failed/);
    else assert.equal(await other.win.handleSupabaseSession(), null);
    assert.equal(other.win.getLocalAuth(), null);
    assert.equal(first.win.localStorage.records.has(first.client.options.storageKey), status === 503);
    assert.deepEqual(other.requests, []);
  }
});

test('a blocked storage area still allows in-memory login and sign-out', async () => {
  const storage = browserStorage();
  storage.setItem = () => { throw Error('Blocked'); };
  const {win, client, select} = shell(storage);
  assert.equal((await select('alice')).uid, 'alice');
  assert.equal(client.options.persistSession, false);
  await win.supabaseSignOut();
  assert.equal(win.getLocalAuth(), null);
});

test('a pending sign-out or old page cannot act on the next account', async () => {
  const { win, select, page, requests } = shell();
  await select('alice');
  const oldPage = page();
  let finishSaving;
  win.FitcoreStorage.flush = () => new Promise(resolve => { finishSaving = resolve; });
  const oldSignOut = oldPage.supabaseSignOut();
  await select('bob');
  finishSaving();
  await oldSignOut;
  assert.equal(win.getUserId(), 'bob');
  assert.equal(oldPage.getLocalAuth(), null);
  assert.throws(() => oldPage.getUserId());
  await assert.rejects(oldPage.fitcoreFetch(privateUrl));
  await page().fitcoreFetch(privateUrl);
  assert.deepEqual(requests.filter(r => r.url === privateUrl), [{ url: privateUrl, token: 'Bearer synthetic-bob' }]);
});

test('only the configured API receives a bearer token and third-party avatars are ignored', async () => {
  const { win, auth, select, requests } = shell();
  auth.getUser = async () => ({ data: { user: {
    id: 'alice', email: 'member@example.test', app_metadata: { provider: 'google' },
    user_metadata: { full_name: 'Member', picture: 'https://other.example.test/image' }
  } } });
  await select('alice');
  assert.equal(win.getLocalAuth().picture, null);
  await assert.rejects(win.fitcoreFetch('https://other.example.test/progress'));
  assert.ok(requests.every(r => new URL(r.url).origin === backend));
});

test('notes and names are rendered as text and workout styles are predefined', () => {
  const win = {
    location: new URL('https://fitcore.example.test/mental.html'),
    parent: { FitcoreShell: true, FitcoreAuth: { getIdentity: () => ({uid: 'alice'}) } },
    addEventListener() {}
  };
  const document = { documentElement: { setAttribute() {} }, addEventListener() {} };
  vm.runInNewContext(readFileSync(path.join(__dirname, '..', 'page-entry.js'), 'utf8'), {window: win, location: win.location, document});
  assert.equal(win.escHtml(`O'Brien & <em>"rest"</em>`), 'O&#39;Brien &amp; &lt;em&gt;&quot;rest&quot;&lt;/em&gt;');
  assert.equal(win.dayTypeOf('other'), 'general');
  assert.equal(win.dayTypeOf('legs'), 'legs');
  const wellness = readFileSync(path.join(__dirname, '..', 'wellness.js'), 'utf8');
  assert.match(wellness, /escape\(mood\.note\|\|''\)/);
  assert.match(wellness, /escape\(j\.text\)/);
  assert.match(wellness, /escape\(j\.mood\|\|''\)/);
});
