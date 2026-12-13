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

function shell() {
  const requests = [];
  const client = { session: null };
  let announce;
  const auth = {
    onAuthStateChange(fn) {
      announce = fn;
      return { data: { subscription: { unsubscribe() { announce = undefined; } } } };
    },
    async getSession() { return { data: { session: client.session } }; },
    async getUser() { return { data: { user: client.session?.user } }; },
    async stopAutoRefresh() {},
    async signOut() { client.session = null; return {}; },
  };
  const win = {
    FitcoreShell: true,
    FITCORE_CONFIG: { supabaseUrl: 'https://project.supabase.co', supabaseAnonKey: 'public-test-key', backendUrl: backend },
    location: new URL('https://fitcore.example.test/app.html'),
    localStorage: browserStorage(), sessionStorage: browserStorage(),
    FitcoreStorage: { async open() {}, async flush() {}, clear() {}, forPage() { return {}; } },
    supabase: { createClient(_url, _key, options) { client.options = options.auth; return { auth }; } },
    async fetch(request, init) {
      requests.push({ url: request.url, token: init.headers.get('Authorization') });
      return { ok: true };
    },
  };
  function load(window) { vm.runInNewContext(source, { window, URL, URLSearchParams, Request, Headers }); }
  load(win);
  function select(uid) {
    win.getSupabase();
    client.session = { access_token: 'synthetic-' + uid, user: { id: uid, email: uid + '@example.test' } };
    announce('SIGNED_IN', client.session);
    return win.handleSupabaseSession();
  }
  function page() {
    const frame = { parent: win, location: new URL('progress.html', win.location) };
    load(frame);
    return frame;
  }
  return { win, auth, client, requests, select, page };
}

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

test('sign-in uses memory and leaves existing feature records and other apps alone', async () => {
  const { win, client, select } = shell();
  await select('alice');
  await win.supabaseSignOut();
  assert.equal(client.options.persistSession, false);
  for (const store of [win.localStorage, win.sessionStorage]) {
    assert.deepEqual(store.accesses, []);
    assert.deepEqual([...store.records.keys()], ['sb-other-auth-token', 'fitcore_journal_v1']);
  }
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
