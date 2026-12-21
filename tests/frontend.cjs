// Run with node tests/frontend.cjs, Playwright and Chrome. All traffic is intercepted.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const origin = 'https://fitcore.test';
const base = origin + '/Fitcore.ai/';
const config = {
  ...JSON.parse(readFileSync(path.join(root, 'public-config.json'), 'utf8')),
  supabaseUrl: 'https://project.supabase.test', googleEnabled: true
};
const shell = readFileSync(path.join(root, 'app.html'), 'utf8');

// Use Fitcore's real storage adapter, shell, redirects, account state and fetch wrapper.
// Replace just the external SDK and its pinned digest in the test response.
function syntheticSDK() {
  const user = {
    id: 'test-member', email: 'member@example.test', app_metadata: { provider: 'google' },
    user_metadata: { full_name: 'Taylor' }
  };
  window.supabase = { createClient(_url, _key, { auth: settings }) {
    const { storage, storageKey } = settings;
    const read = () => JSON.parse(storage.getItem(storageKey));
    const verifierKey = storageKey + '-code-verifier';
    function exchangeCodeForSession(code) {
      if (code !== 'mock-code' || storage.getItem(verifierKey) !== 'mock-verifier') {
        throw Error('Missing PKCE verification on callback');
      }
      storage.removeItem(verifierKey);
      const session = {
        access_token: 'test-access', refresh_token: 'test-refresh', user,
        expires_at: Math.floor(Date.now() / 1000) + 3600
      };
      storage.setItem(storageKey, JSON.stringify(session));
      return { data: { user, session } };
    }
    return {
      auth: {
        onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
        signInWithOAuth({ provider, options }) {
          if (provider !== 'google' || settings.flowType !== 'pkce') throw Error('Expected Google with PKCE');
          storage.setItem(verifierKey, 'mock-verifier');
          const url = new URL('/auth/v1/authorize', _url);
          url.searchParams.set('provider', provider);
          url.searchParams.set('redirect_to', options.redirectTo);
          return { data: { url: url.href } };
        },
        exchangeCodeForSession,
        getSession() { return { data: { session: read() } }; },
        getUser(token) { return { data: { user: token === 'test-access' ? user : null } }; },
        signOut() { storage.removeItem(storageKey); }
      },
      rpc(name, args) {
        if (name === 'fitcore_delete_account') return window.testRemoval(args);
        return window.testLog(read()?.user.id, name, args);
      },
      from(table) {
        if (table !== 'account_page_state' || read()?.user.id !== user.id) throw Error('Unexpected table or user');
        return {
          select: () => ({ eq: (_, uid) => window.testState(uid, 'read') }),
          upsert: row => window.testState(row.user_id, 'write', row.key, row.value),
          delete: () => ({ eq: (_, uid) => ({ eq: (_, key) => window.testState(uid, 'delete', key) }) })
        };
      }
    };
  } };
}

async function installFixtures(context) {
  const sdk = '(' + syntheticSDK.toString() + ')()';
  const digest = 'sha384-' + createHash('sha384').update(sdk).digest('base64');
  const [, sdkURL, pin] = shell.match(/<script\b[^>]*src="(https:[^"]+supabase-js[^"]+)"[^>]*integrity="([^"]+)"/);
  const state = new Map();
  const fixture = { state, taskWrites: [], errors: [], authorizations: 0, weights: [], moods: [], journal: [],
    plan:null, generations: 0, planWrites:0, profile: {}, saves: 0, tasks: [
    { id: 1, task_text: 'Squats', day_type: 'legs', badge: 'workout', completed: false }
  ] };
  await context.exposeFunction('testState', (uid, action, key, value) => {
    assert.equal(uid, 'test-member');
    if (action === 'write' && fixture.failedKey === key) return {error: {message: 'Offline'}};
    if (action === 'write') state.set(key, value);
    if (action === 'delete') state.delete(key);
    return { data: Array.from(state, ([key, value]) => ({ key, value })) };
  });
  fixture.removals = 0;
  await context.exposeFunction('testRemoval', args => {
    assert.deepEqual(args,{p_confirmation:'DELETE', p_expected_user:'test-member'});
    if (++fixture.removals === 1) return {error:{message:'Failed test deletion'}};
    state.clear();
    fixture.profile = {};
    return {data:true,error:null};
  });
  const requests = new Set();
  await context.exposeFunction('testLog', (uid, name, args) => {
    assert.equal(uid, 'test-member');
    assert.equal(name, 'fitcore_change_log');
    const { p_day: day, p_action: action, p_item: item, p_request: id } = args;
    assert.match(day, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(id, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
    assert.ok(['drink', 'undo_drink', 'add_meal', 'remove_meal'].includes(action));
    const water = action === 'drink' || action === 'undo_drink';
    const key = water ? 'fitcore_water_v1' : 'fitcore_food_log_v1';
    if (fixture.failedKey === key) return { data: null, error: {message: 'Offline'} };
    const log = JSON.parse(state.get(key) || '{}');
    if (!requests.has(id)) {
      if (water) {
        assert.equal(item, null);
        log[day] = Math.max(0, (log[day] || 0) + (action === 'drink' ? 1 : -1));
      } else {
        const meals = log[day] ||= [];
        if (action === 'add_meal') meals.push(item);
        else {
          const index = meals.findIndex(meal => isDeepStrictEqual(meal, item));
          if (index >= 0) meals.splice(index, 1);
        }
      }
      requests.add(id);
      state.set(key, JSON.stringify(log));
    }
    return { data: log, error: null };
  });
  context.on('page', page => {
    page.on('pageerror', error => fixture.errors.push(error.message));
    page.on('console', event => {
      if (/content security policy|integrity attribute/i.test(event.text())) fixture.errors.push(event.text());
    });
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization, Content-Type' };
    const json = (body, status = 200) => route.fulfill({ json: body, headers, status });
    if (url.href === sdkURL) return route.fulfill({ body: sdk, contentType: 'application/javascript', headers });
    if (url.origin === config.supabaseUrl && url.pathname === '/auth/v1/authorize') {
      fixture.authorizations++;
      assert.equal(request.frame(), request.frame().page().mainFrame());
      assert.equal(url.searchParams.get('provider'), 'google');
      const callback = new URL(url.searchParams.get('redirect_to'));
      assert.equal(callback.origin + callback.pathname, base + 'app.html');
      callback.searchParams.set('code', 'mock-code');
      // Navigate from a test provider document so the return trip is also intercepted.
      return route.fulfill({
        contentType: 'text/html',
        body: '<script>location.replace(' + JSON.stringify(callback.href) + ')</script>'
      });
    }
    if (url.origin === origin) {
      const file = path.basename(url.pathname);
      if (file === 'favicon.ico') return route.fulfill({ status: 204 });
      if (file === 'public-config.json') return json({ ...config, googleEnabled: !fixture.googleOffline });
      if (file === 'app.html') return route.fulfill({ body: shell.replaceAll(pin, digest), contentType: 'text/html' });
      if (/^[\w.-]+\.(html|css|js|json|png|gif|svg)$/.test(file)) return route.fulfill({ path: path.join(root, file) });
    }
    if (url.origin === config.backendUrl) {
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      if (request.headers().authorization !== 'Bearer test-access') {
        fixture.errors.push('Private request without the session token: ' + url.pathname);
        return json({}, 401);
      }
      const data = request.postDataJSON();
      switch (url.pathname) {
        case '/user/sync': return json({ status: 'ok' });
        case '/profile/load':
          if (fixture.profileGate) await fixture.profileGate;
          return json({ profile: fixture.profile });
        case '/profile/save':
          if (++fixture.saves === 1) return json({ error: 'Test save failure' }, 503);
          fixture.profile = data.profile;
          return json({ status: 'saved' });
        case '/chat':
          if (fixture.saves < 2 || !fixture.coachOnline) return json({ reply: 'AI chat is unavailable right now.' }, 503);
          if (data.page === 'workout') {
            fixture.generations++;
            return json({reply:"## Monday — Push\n- Bench press: 3 x 8 reps\n## Tuesday — Pull\n- Row: 3×12\n## Wednesday — Rest\n## Thursday — Legs\n1. Squat: 3 sets of 10\n## Friday — Rest\n## Saturday — Cardio\n- Jog: 20 minutes\n## Sunday — Recovery"});
          }
          return json({reply: fixture.reply || '<img src=x> This should stay plain text.'});
        case '/plan/save':
          if (++fixture.planWrites === 1) return json({error:'Try again'},503);
          fixture.plan = data.plan;
          return json({status:'saved'});
        case '/history': return json({ history: fixture.history || [] });
        case '/clear':
          assert.deepEqual(data, {page:'diet'});
          if (fixture.clearOffline) return json({ error:'Please retry' }, 503);
          state.delete('fitcore_diet_chat_v2');
          return json({ status:'cleared' });
        case '/mood': {
          if (request.method() === 'GET') return json({ mood_log: fixture.moods });
          const existing = fixture.moods.find(row => row.date === data.date);
          if (existing) Object.assign(existing, data);
          else fixture.moods.unshift({ ...data, id: fixture.moods.length + 1, created_at: new Date().toISOString() });
          return json({ status: 'saved', date: data.date });
        }
        case '/journal':
          if (request.method() === 'GET') return json({ entries: fixture.journal });
          if (fixture.journalOffline) return json({ error: 'Try again' }, 503);
          fixture.journal.unshift({ ...data, id: fixture.journal.length + 1, created_at: new Date().toISOString() });
          return json({ status: 'saved', date: data.date });
        case '/plan/load': return json({ plan: fixture.plan, raw: null });
        case '/tasks': return json({ tasks: fixture.tasks, date: url.searchParams.get('date') });
        case '/tasks/update':
          fixture.taskWrites.push(data.task_id);
          if (fixture.failedTask === data.task_id) return json({error:'Try again'}, 503);
          fixture.tasks.find(item => item.id === data.task_id).completed = data.completed;
          return json({ status: 'updated', completed:data.completed });
        case '/tasks/checklist':
          fixture.added = data;
          for (const item of data.tasks) fixture.tasks.push({ ...item, id: fixture.tasks.length + 1, completed: false });
          return json({ tasks: fixture.tasks });
        case '/tasks/history': {
          const date = fixture.added?.date;
          const done = fixture.tasks.filter(item => item.completed).length;
          const total = fixture.tasks.length;
          return json({ by_date: date ? [{ date, done, total }] : [], weekly_days: [], by_day_type: [] });
        }
        case '/progress':
          if (request.method()==='POST') {
            if (fixture.weightOffline) return json({error:'Try again'}, 503);
            fixture.weights=fixture.weights.filter(row => row.date !== data.date).concat(data);
            return json({status:'saved', date:data.date});
          }
          if (fixture.progressGate) await fixture.progressGate;
          if (fixture.progressOffline) return json({}, 503);
          return json({ progress: fixture.weights });
        case '/macros': return json({ targets: null });
      }
    }
    fixture.errors.push('Unexpected request: ' + url.href);
    return route.abort('blockedbyclient');
  });
  return fixture;
}

async function exerciseLoader(context) {
  for (const colorScheme of ['light', 'dark']) {
    const page = await context.newPage();
    await page.emulateMedia({ colorScheme, reducedMotion: 'no-preference' });
    if (colorScheme === 'dark') await page.setViewportSize({ width: 320, height: 670 });
    // Hold the actual startup request so even a fast local run sees the first paint.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const configURL = base + 'public-config.json';
    await page.route(configURL, async route => {
      await gate;
      if (colorScheme === 'dark') return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: config });
    }, { times: 1 });
    await page.addInitScript(() => {
      const track = () => {
        const loader = document.querySelector('#loader');
        if (loader && !loader.hidden && !document.querySelector('#screen')?.hidden) {
          const opacity = Number(getComputedStyle(loader).opacity);
          if (opacity > 0 && opacity < 1) window.sawFade = true;
        }
        if (!loader?.hidden) requestAnimationFrame(track);
      };
      requestAnimationFrame(track);
    });
    const loader = page.locator('#loader');
    try {
      await Promise.all([
        page.waitForRequest(configURL),
        page.goto(base + 'app.html', { waitUntil: 'domcontentloaded' })
      ]);
      await page.getByRole('status', { name: 'Loading Fitcore' }).waitFor();
      assert.equal((await loader.innerText()).trim(), '');
      assert.doesNotMatch(await page.locator('body').innerText(), /Opening Fitcore/i);
      const image = loader.locator('img:visible');
      await image.waitFor();
      const src = await image.evaluate(async img => {
        await img.decode();
        return img.currentSrc;
      });
      assert.equal(path.basename(new URL(src).pathname), 'loader-' + colorScheme + '.gif');
      const box = await image.boundingBox();
      const { width, height } = page.viewportSize();
      assert.ok(box.width > 0 && box.height > 0 && box.width <= width && box.height <= height);
      assert.ok(Math.abs(box.x + box.width / 2 - width / 2) <= 1);
      assert.ok(Math.abs(box.y + box.height / 2 - height / 2) <= 1);
    } finally {
      release();
    }
    if (colorScheme === 'dark') {
      await page.locator('#retry').waitFor();
      assert.ok(await loader.isHidden());
      await page.locator('#status').waitFor();
      assert.ok((await page.locator('#status').innerText()).trim());
      await page.locator('#retry').click();
    }
    await page.frameLocator('#screen').locator('[data-act=google]').waitFor();
    await loader.waitFor({ state: 'hidden' });
    assert.ok(await page.locator('#retry').isHidden());
    assert.ok(await page.evaluate(()=>window.sawFade), 'Loader fades over the ready frame');
    await page.close();
  }
}

async function exercise(context, fixture) {
  const page = await context.newPage();
  // Monday after midnight in the member's timezone, still Sunday in UTC.
  await page.clock.setFixedTime(new Date('2026-12-20T19:00:00Z'));
  await page.addInitScript(() => {
    window.motionEvents = new Set();
    document.addEventListener('animationstart', event => window.motionEvents.add(event.animationName));
  });
  await page.goto(base + 'workout.html');
  const screen = page.frameLocator('#screen');
  const lookup = selector => screen.locator(selector);
  const action = name => lookup('[data-act=' + name + ']');
  const visible = selector => lookup(selector).waitFor({ state: 'visible' });
  await visible('[data-act=google]');
  assert.equal(await lookup('input:not([type=checkbox]), [data-act=join], [data-act=forgot]').count(), 0);
  const consent = lookup('#accept-policy');
  assert.ok(await action('google').isDisabled());
  assert.ok(!await consent.isChecked());
  await page.locator('#loader').waitFor({ state: 'hidden' });
  await lookup('#accept-policy:enabled').waitFor();
  for (const fragment of ['privacy', 'security']) {
    const [policy] = await Promise.all([
      context.waitForEvent('page'),
      lookup('a[href="policy.html#'+fragment+'"]').click()
    ]);
    await policy.locator('#'+fragment).waitFor();
    assert.equal(policy.url(), base+'policy.html#'+fragment);
    await policy.setViewportSize({width:320,height:670});
    assert.ok(await policy.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await policy.close();
    assert.ok(!await consent.isChecked());
    assert.equal(fixture.authorizations, 0);
  }
  await consent.check();
  assert.ok(await action('google').isEnabled());
  await consent.uncheck();
  assert.ok(await action('google').isDisabled());
  assert.equal(await lookup('button').count(), 1);
  assert.equal(await lookup('.entry').evaluate(el => getComputedStyle(el).animationName), 'appear');
  fixture.googleOffline = true;
  await page.reload();
  await lookup('.entry [role=status]').filter({ hasText: /not available/i }).waitFor();
  assert.equal(await action('google').isDisabled(), true);
  assert.ok(await consent.isDisabled());
  fixture.googleOffline = false;
  await page.reload();
  await consent.check();
  await action('google').click();

  const animated = async name => lookup('body').evaluate(async (_, key) => {
    for (let frame = 0; frame < 60; ++frame) {
      if (window.motionEvents.has(key) || document.getAnimations().some(a => a.animationName === key)) return true;
      await new Promise(requestAnimationFrame);
    }
    return false;
  }, name);
  await lookup('#alias').fill('Taylor');
  assert.equal(fixture.authorizations, 1);
  assert.equal(new URL(page.url()).searchParams.has('code'), false);
  await lookup('#age').fill('25');
  await lookup('[data-k=gender][data-v=male]').click();
  await lookup('#height').fill('176');
  await lookup('#weight').fill('72');
  await lookup('#aboutform button[type=submit]').click();
  for (const [field, value] of Object.entries({ goal: 'cut', level: 'beginner', place: 'gym', days: '4', diet: 'vegan', activity: 'low' })) {
    await lookup('[data-k=' + field + '][data-v="' + value + '"]').click();
  }
  assert.ok(await animated('slide-in'));
  await action('applysetup').click();
  await action('applysetup').filter({ hasText: /retry save/i }).waitFor();
  assert.equal(fixture.saves, 1);
  await action('applysetup').click();
  await action('retryplan').waitFor();
  assert.equal(fixture.profile.goal, 'cut');
  const planKey = 'fitcore_meal_plan_v1';
  const cutting = JSON.parse(fixture.state.get(planKey));
  assert.equal(cutting.diet, 'vegan');
  assert.equal(cutting.meals.length, 4);
  assert.ok(cutting.calories < cutting.maintenance);
  assert.equal(fixture.state.has('fitcore_food_log_v1'), false);
  assert.equal(fixture.saves, 2);
  await action('skipplan').click();
  await visible('nav a[href="workout.html"]');
  assert.equal(await action('theme').count(), 0);
  assert.equal(await lookup('nav a[href="profile.html"]').count(), 0);
  await visible('.home .calorie');
  assert.ok((await lookup('.home .calorie').innerText()).includes(cutting.calories.toLocaleString('en-US')));
  assert.ok(await animated('tile-arrive'));
  assert.ok(await animated('ring-fill'));
  await action('menu').click();
  assert.ok(await animated('menu-rise'));
  await page.keyboard.press('Escape');
  assert.equal(await action('menu').getAttribute('aria-expanded'), 'false');
  await action('sb').click();
  assert.equal(await lookup('.main').evaluate(el => getComputedStyle(el).animationName), 'reposition');
  await visible('.top a.logo img.brand-light');
  assert.ok(await action('menu').evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  assert.equal(await lookup('.top a.logo img:visible').getAttribute('alt'), 'FitCore');
  assert.equal(await lookup('a.logo:visible').count(), 1);
  await lookup('nav a[href="workout.html"]').click();
  await visible('.plan-controls [data-act=editgoal]');
  assert.ok(await animated('pill-slide'));
  assert.equal(await action('editgoal').count(), 1);
  assert.match(await action('editgoal').innerText(), /lose fat/i);
  assert.doesNotMatch(await lookup('.plan-controls').innerText(), /build muscle|stay fit/i);
  assert.equal(await lookup('.plan-controls button').count(),1);
  await action('chk').check();
  await lookup('#exerciseform input').fill('Stretch');
  await lookup('#exerciseform button').click();
  await action('chk').nth(1).waitFor();
  assert.equal(fixture.added.mode, 'custom');
  assert.equal(fixture.added.date, '2026-12-21');
  assert.equal(fixture.added.utc_offset_minutes, 330);
  assert.equal(fixture.tasks[0].completed, true);
  assert.equal(fixture.tasks[1].task_text, 'Stretch');
  await page.reload();
  await action('chk').nth(1).waitFor();
  assert.equal(await action('chk').first().isChecked(), true);

  await lookup('.identity').click();
  await action('theme').waitFor();
  assert.equal(await action('theme').getAttribute('aria-checked'), 'false');
  const settings = lookup('details.preferences summary').filter({hasText:'Settings'});
  await settings.click();
  await lookup('details.preferences:not([open])').waitFor();
  await settings.click();
  await action('theme').click();
  await visible('html[data-theme=dark]');
  if (await lookup('html').evaluate(() => !!document.startViewTransition)) {
    assert.ok(await animated('theme-circle'));
  }
  await page.evaluate(() => window.FitcoreStorage.flush());
  // On this light device the account has a dark theme. Keep loading through the profile fetch.
  let resumeProfile;
  fixture.profileGate = new Promise(resolve => { resumeProfile = resolve; });
  try {
    await Promise.all([
      page.waitForRequest(r => r.method() === 'GET' && new URL(r.url()).pathname === '/profile/load'),
      page.reload({waitUntil:'domcontentloaded'})
    ]);
    const img = page.locator('#loader img');
    await img.waitFor();
    assert.ok(await page.locator('#screen').isHidden());
    assert.equal(await img.evaluate(async el => { await el.decode(); return el.currentSrc; }), base+'loader-dark.gif');
  } finally {
    resumeProfile();
    delete fixture.profileGate;
  }
  await action('theme').waitFor();
  await page.locator('#loader').waitFor({state:'hidden'});
  assert.equal(await action('theme').getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => localStorage.length), 2, 'Only session credentials and light/dark belong in browser storage');
  assert.equal(await page.evaluate(() => localStorage.getItem('fitcore:appearance:/Fitcore.ai/app.html')), 'dark');

  // A light account on a dark OS must never fetch or show the dark animation on refresh.
  await page.emulateMedia({colorScheme:'dark'});
  await action('theme').click();
  await visible('html[data-theme=light]');
  await page.waitForFunction(() => localStorage.getItem('fitcore:appearance:/Fitcore.ai/app.html') === 'light');
  const otherTab = await context.newPage();
  await otherTab.emulateMedia({colorScheme:'dark'});
  const gifs = [];
  otherTab.on('request', req => { if (req.url().endsWith('.gif')) gifs.push(req.url()); });
  let resume;
  const stopped = new Promise(resolve => { resume = resolve; });
  await otherTab.route(base+'public-config.json', async route => {
    await stopped;
    await route.fulfill({json:config});
  }, {times:1});
  try {
    await otherTab.goto(base+'app.html', {waitUntil:'domcontentloaded'});
    const first = await otherTab.locator('#loader img').evaluate(async img => {
      await img.decode();
      return [img.currentSrc, getComputedStyle(img.parentNode).backgroundColor];
    });
    assert.deepEqual(first,[base+'loader-light.gif','rgb(255, 255, 255)']);
  } finally { resume(); }
  await otherTab.locator('#loader').waitFor({state:'hidden'});
  assert.deepEqual(gifs,[base+'loader-light.gif']);
  await otherTab.close();
  await page.emulateMedia({colorScheme:'light'});
  await action('theme').click();
  await page.waitForFunction(() => localStorage.getItem('fitcore:appearance:/Fitcore.ai/app.html') === 'dark');

  const phone = await context.newPage();
  await phone.clock.setFixedTime(new Date('2026-12-20T19:00:00Z'));
  await phone.setViewportSize({ width: 320, height: 670 });
  await phone.emulateMedia({ reducedMotion: 'reduce' });
  await phone.goto(base + 'workout.html');
  const mobile = phone.frameLocator('#screen');
  await mobile.locator('html[data-theme=dark] .plan-controls [data-act=editgoal]').waitFor();
  await mobile.locator('.top a.logo img.brand-dark').waitFor();
  assert.equal(await phone.locator('#loader img').evaluate(img => img.currentSrc), base+'logo.png');
  assert.equal(await mobile.locator('.top a.logo img:visible').getAttribute('alt'), 'FitCore');
  const mark = await mobile.locator('.top a.logo').boundingBox();
  assert.ok(mark.x >= 0 && mark.x < 48 && mark.y >= 0 && mark.y < 72);
  assert.equal(await mobile.locator('#pg').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await mobile.locator('[data-act=theme]').count(), 0);
  assert.equal(await mobile.locator('.canvas').evaluate(el => getComputedStyle(el).animationName), 'none');
  assert.equal(await mobile.locator('body').evaluate(() => document.getAnimations().length), 0);
  await mobile.locator('[data-act=finish]').press('Enter');
  await mobile.locator('[data-act=confirmFinish]').waitFor();
  await phone.keyboard.press('Escape');
  assert.equal(fixture.tasks[1].completed, false);
  await phone.emulateMedia({reducedMotion:'no-preference'});
  assert.equal(await mobile.locator('.canvas').evaluate(el => getComputedStyle(el).animationName), 'appear');
  await phone.emulateMedia({reducedMotion:'reduce'});
  await mobile.locator('#nav a[href="diet.html"]').click();
  await mobile.locator('#foodform').waitFor();
  assert.equal(await mobile.locator('.menu-grid article').count(),4);
  assert.match(await mobile.locator('.plan-summary').innerText(),/Vegan/);
  assert.equal(new URL(phone.url()).searchParams.get('page'), 'diet.html');
  assert.equal(await mobile.locator('#nav [aria-current=page]').getAttribute('data-page'), 'nut');
  assert.equal(await mobile.locator('body').evaluate(() => document.getAnimations().length), 0);
  assert.equal(await mobile.locator('#pg').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  // Switch the profile goal through setup and retry a plan write using
  // the same generated text. Previously completed tasks must stay checked.
  await action('editsetup').click();
  await visible('#alias');
  await page.reload();
  await visible('#alias');
  assert.equal(new URL(page.url()).searchParams.get('edit'), '1');
  await lookup('#aboutform button[type=submit]').click();
  await lookup('[data-k=goal][data-v=strength]').click();
  await lookup('[data-k=diet][data-v=vegetarian]').click();
  await action('applysetup').click();
  await visible('.today');
  await lookup('nav a[href="workout.html"]').click();
  await visible('.plan-controls');
  assert.match(await action('editgoal').innerText(), /build strength/i);
  fixture.coachOnline=true;
  await action('gen').click();
  await action('gen').filter({hasText:/retry save/i}).waitFor();
  await action('gen').click();
  await visible('.routine[open]');
  assert.equal(await lookup('.routine').count(), 7);
  assert.ok(await animated('confirm-plan'));
  const heart = action('fav').first();
  await heart.click();
  assert.equal(await heart.getAttribute('aria-pressed'), 'true');
  assert.ok(await animated('heart-wave'));
  // Reject only the last task. A retry must not rewrite completed rows.
  fixture.failedTask = fixture.tasks.at(-1).id;
  await action('finish').press('Enter');
  await action('confirmFinish').click();
  await lookup('.toast[data-kind=error]').filter({hasText:/retry the remaining/i}).waitFor();
  assert.equal(await lookup('.workout-saved').count(), 0);
  assert.deepEqual(fixture.tasks.map(task => task.completed), [true, true, false]);
  const beforeRetry = fixture.taskWrites.length;
  delete fixture.failedTask;
  await action('finish').press('Enter');
  await action('confirmFinish').click();
  await visible('.today .workout-saved');
  assert.ok(fixture.tasks.every(task => task.completed));
  assert.ok(await animated('workout-tick'));
  assert.equal(fixture.generations,1);
  assert.equal(fixture.planWrites,2);
  assert.equal(fixture.added.mode,'plan');
  assert.deepEqual(fixture.taskWrites.slice(beforeRetry), [fixture.tasks.at(-1).id]);
  await page.reload();
  await visible('.today .workout-saved');
  assert.equal(await lookup('[data-act=chk]:checked').count(), fixture.tasks.length);
  assert.equal(await action('chk').first().isChecked(), true);
  await lookup('nav a[href="diet.html"]').click();
  await visible('#foodform');
  const currentMenu = JSON.parse(fixture.state.get(planKey));
  assert.equal(currentMenu.diet, 'vegetarian');
  assert.equal(currentMenu.goal, 'strength');
  assert.ok(currentMenu.calories > cutting.calories);
  assert.equal(await lookup('.menu-grid article').count(),4);
  assert.equal(await lookup('#target-calories').inputValue(), String(currentMenu.calories));
  const goals = {calories:2100, protein:100, carbs:230, fat:70};
  await lookup('summary').filter({hasText:'Daily targets'}).click();
  for (const [key,value] of Object.entries(goals)) await lookup('#target-'+key).fill(String(value));
  await lookup('#targetform button').click();
  await lookup('.toast.show').filter({hasText:'Targets saved'}).waitFor();
  assert.deepEqual(JSON.parse(fixture.state.get('fitcore_macro_targets_v1')), goals);
  await lookup('#fn').fill('Oats & berries');
  await lookup('#fk').fill('325');
  await lookup('#fp').fill('15');
  await lookup('#fc').fill('42');
  await lookup('#ff').fill('9');
  await lookup('#foodform button').click();
  await visible('.meals .swr');
  const today = '2026-12-21';
  const meals = JSON.parse(fixture.state.get('fitcore_food_log_v1'))[today];
  assert.equal(meals.length, 1);
  assert.deepEqual(meals[0], {id:meals[0].id, name:'Oats & berries', cals:325, protein:15, carbs:42, fat:9});
  // A failed water update is queued by the shell. Retry once and read back
  // after reload to distinguish the on-screen counter from an actual write.
  const waterKey = 'fitcore_water_v1';
  fixture.failedKey = waterKey;
  await lookup('[data-water] [data-act=mw]').click();
  await lookup('[data-water] [data-count]').filter({hasText:'1'}).waitFor();
  await page.locator('#sync-alert').waitFor();
  assert.equal(fixture.state.has(waterKey), false);
  delete fixture.failedKey;
  await page.locator('#sync-alert button').click();
  await page.locator('#sync-alert').waitFor({state:'hidden'});
  assert.equal(JSON.parse(fixture.state.get(waterKey))[today], 1);
  await page.reload();
  await visible('.meals .swr');
  assert.match(await lookup('.meals').innerText(),/Oats & berries/);
  assert.equal(await lookup('[data-count]').innerText(),'1');
  assert.equal(await lookup('.glass .f').count(), 1);
  for (const [key,amount] of Object.entries({calories:325, protein:15, carbs:42, fat:9})) {
    assert.equal(await lookup('[data-stat='+key+']').getAttribute('data-value'), String(amount));
    assert.equal(await lookup('#target-'+key).inputValue(), String(goals[key]));
  }
  await action('rmf').click();
  await visible('[data-act=confirmMeal]');
  await page.keyboard.press('Escape');
  await visible('.meals .swr');
  // A pending route must leave the previous view visible and navigation usable.
  // Track the actual elements so an iframe reload cannot pass this check.
  const shellNodes = await lookup('body').evaluateHandle(() =>
    ['#nav', '#pg', '.avatar'].map(selector => document.querySelector(selector)));
  await lookup('body').evaluate(() => window.motionEvents.clear());
  let release, delayed;
  fixture.progressGate = new Promise(resolve => { release = resolve; });
  try {
    [delayed] = await Promise.all([
      page.waitForRequest(request => request.method() === 'GET' && new URL(request.url()).pathname === '/progress'),
      lookup('#nav a[href="progress.html"]').click()
    ]);
    await visible('#pg[aria-busy=true]');
    assert.ok(await animated('pill-slide'));
    assert.equal(await lookup('#nav [aria-current=page]').getAttribute('data-page'), 'prog');
    assert.ok(await lookup('#foodform').evaluate(form =>
      form.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })));
    assert.equal(await lookup('#pg .loading').count(), 0);
    await lookup('#nav a[href="coach.html"]').click();
    await visible('#chat');
    assert.ok(await animated('route-in'));
  } finally {
    release();
    delete fixture.progressGate;
  }
  // An aborted request has no response. Otherwise let the late reply render
  // before checking that it cannot replace the user's latest selection.
  const late = await delayed.response();
  if (late) await late.finished();
  await lookup('#pg').evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(new URL(page.url()).searchParams.get('page'), 'coach.html');
  assert.equal(await lookup('#nav [aria-current=page]').getAttribute('data-page'), 'coach');
  assert.ok(await lookup('#chat').isVisible());
  assert.equal(await lookup('#wi').count(), 0);
  await page.goBack();
  await visible('#foodform');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'diet.html');
  await page.goForward();
  await visible('#chat');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'coach.html');
  fixture.progressOffline = true;
  await lookup('#nav a[href="progress.html"]').press('Enter');
  await visible('#route-error button');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'coach.html');
  assert.ok(await lookup('#chat').isVisible());
  assert.equal(await lookup('#nav [aria-current=page]').getAttribute('data-page'), 'coach');
  fixture.progressOffline = false;
  await lookup('#route-error button').click();
  await visible('#wi');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'progress.html');
  assert.ok(await lookup('#pg').evaluate(el => el.scrollWidth <= el.clientWidth));
  assert.ok(await shellNodes.evaluate(nodes => nodes.every(node => node.isConnected)));
  await shellNodes.dispose();
  const history = lookup('.card').filter({hasText:'Workout history'});
  assert.match(await history.innerText(), /Dec 21 · 3 exercises/);
  assert.equal(await lookup('[data-stat=total]').getAttribute('data-value'), '1');
  fixture.weightOffline = true;
  await lookup('#wi').fill('71.5');
  await lookup('#weightform button').click();
  await visible('.toast.show[data-kind=error]');
  assert.equal(await lookup('#wi').inputValue(), '71.5');
  assert.equal(fixture.weights.length, 0);
  fixture.weightOffline = false;
  await lookup('#weightform button').click();
  await visible('.loglist');
  assert.equal(fixture.weights[0].weight,71.5);
  assert.equal(fixture.weights[0].date,'2026-12-21');
  assert.equal(fixture.weights[0].workout_done, true);
  await lookup('#wi').fill('71.8');
  await lookup('#weightform button').click();
  await lookup('.loglist li').filter({hasText:'71.8 kg'}).waitFor({state:'attached'});
  await page.reload();
  await lookup('.loglist summary').click();
  assert.equal(await lookup('.loglist li').count(), 1);
  assert.match(await lookup('.loglist li').innerText(), /71\.8 kg/);
  assert.match(await history.innerText(), /Dec 21 · 3 exercises/);
  assert.equal(fixture.weights.length, 1);
  assert.equal(await action('range').allTextContents().then(labels=>labels.join(' ')), '7d 30d');
  assert.equal(await lookup('.plot [data-date]').count(), 1);
  fixture.weights.unshift({date:'2026-11-21',weight:74},{date:'2026-11-22',weight:73},{date:'2026-12-15',weight:72});
  await page.reload();
  await visible('.plot[data-range="30d"] polyline');
  assert.equal(await lookup('.plot [data-date]').count(),3);
  await lookup('[data-act=range][data-v="7d"]').click();
  await visible('.plot[data-range="7d"] polyline');
  assert.equal(await lookup('.plot [data-date]').count(),2);
  await page.setViewportSize({width:320,height:670});
  assert.ok(await lookup('.plot').evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth<=el.clientWidth));
  await page.setViewportSize({width:1280,height:860});
  await lookup('nav a[href="index.html"]').click();
  await visible('.today .workout-saved');
  assert.equal(await lookup('[data-stat=weekly]').getAttribute('data-value'), '1');
  assert.equal(await lookup('[data-stat=calories]').getAttribute('data-value'), '325');
  assert.equal(await lookup('[data-count]').innerText(), '1');

  // The phone opened Nutrition before the first meal and glass were saved.
  // A stale tab must apply its action to the latest log, then show that result.
  const phoneCount = mobile.locator('[data-water] [data-count]');
  assert.equal(await phoneCount.innerText(), '0');
  assert.equal(await mobile.locator('.meals .swr').count(), 0);
  await mobile.locator('[data-water] [data-act=mw]').click();
  await phoneCount.filter({hasText: /^2$/}).waitFor();
  assert.equal(JSON.parse(fixture.state.get(waterKey))[today], 2);
  await lookup('[data-water] [data-act=lw]').click();
  await page.evaluate(() => window.FitcoreStorage.flush());
  await lookup('[data-water] [data-count]').filter({hasText: /^1$/}).waitFor();
  assert.equal(JSON.parse(fixture.state.get(waterKey))[today], 1);

  const phoneMeal = name => mobile.locator('.meals .swr').filter({hasText: name});
  const savedMeals = () => JSON.parse(fixture.state.get('fitcore_food_log_v1'))[today];
  await mobile.locator('#fn').fill('Banana');
  await mobile.locator('#fk').fill('95');
  await mobile.locator('#foodform button').click();
  await phoneMeal('Banana').waitFor();
  await phoneMeal('Oats & berries').waitFor();
  assert.deepEqual(savedMeals().map(row => row.name), ['Oats & berries', 'Banana']);
  await phoneMeal('Banana').locator('[data-act=rmf]').click();
  await mobile.locator('[data-act=confirmMeal]').click();
  await phoneMeal('Banana').waitFor({state: 'detached'});
  assert.deepEqual(savedMeals(), meals);
  await phone.reload();
  await phoneMeal('Oats & berries').waitFor();
  assert.equal(await mobile.locator('.meals .swr').count(), 1);
  assert.equal(await phoneCount.innerText(), '1');
  await lookup('nav a[href="coach.html"]').click();
  await lookup('[data-act=mode][data-v=Nutrition]').click();
  await visible('#chat.new-topic');
  assert.equal(await lookup('#chat').evaluate(el => getComputedStyle(el).animationName), 'slide-in');
  await lookup('[data-act=mode][data-v=General]').click();
  await visible('[data-act=mode][data-v=General][aria-pressed=true]');
  await lookup('#cm').fill('How should I warm up?');
  await lookup('#coachform button').click();
  await lookup('.bub').filter({hasText:'<img src=x>'}).waitFor();
  assert.equal(await lookup('#chat img').count(),0);
  fixture.reply = '## Warm up\n**Take it easy**\n\n| Movement | Sets | Time |\n| --- | ---: | --- |\n| Walk | 1 | 5 min |';
  await lookup('#cm').fill('**Table**');
  await lookup('#coachform button').click();
  await visible('.reply table');
  assert.equal(await lookup('.bub.u').last().innerText(), '**Table**');
  assert.equal(await lookup('.reply h2').innerText(), 'Warm up');
  assert.equal(await lookup('.reply strong').innerText(), 'Take it easy');
  assert.equal(await lookup('.reply th').count(), 3);
  assert.doesNotMatch(await lookup('.reply').last().innerText(), /[#|*]/);
  fixture.history = [{ role: 'assistant', content: fixture.reply }];
  fixture.state.set('fitcore_diet_chat_v2','[{"role":"user","content":"Old message"}]');
  fixture.state.set('fitcore_mental_chat_v2','[{"role":"user","content":"Other topic"}]');
  await page.reload();
  await visible('.reply table');
  await page.setViewportSize({width:320, height:670});
  assert.ok(await lookup('.coach-table').evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
  assert.equal(await lookup('.reply td').last().getAttribute('data-label'), 'Time');
  await page.setViewportSize({width:1280,height:860});
  delete fixture.reply;
  delete fixture.history;
  // Older members can have a saved chat copy without any messages in /history.
  await lookup('[data-act=mode][data-v=Nutrition]').click();
  await visible('[data-act=mode][data-v=Nutrition][aria-pressed=true]');
  assert.equal(await lookup('#chat .reply, #chat .u').count(), 0);
  fixture.clearOffline = true;
  await action('clear').click();
  await action('confirmClear').click();
  await visible('.toast.show[data-kind=error]');
  assert.ok(fixture.state.has('fitcore_diet_chat_v2'));
  delete fixture.clearOffline;
  await action('clear').click();
  await action('confirmClear').click();
  await lookup('.toast.show').filter({hasText:'Conversation cleared'}).waitFor();
  assert.equal(await action('clear').count(),0);
  assert.equal(fixture.state.has('fitcore_diet_chat_v2'),false);
  assert.ok(fixture.state.has('fitcore_mental_chat_v2'));
  await lookup('[data-act=mode][data-v=Wellness]').click();
  await visible('[data-act=wellness]');
  const coachURL = page.url();
  const chat = await lookup('#chat').elementHandle();
  await action('wellness').click();
  await visible('#wellness[open]');
  assert.equal(page.url(), coachURL);
  assert.ok(await chat.evaluate(el => el.isConnected), 'Opening the card should leave Coach mounted');
  await chat.dispose();
  const submitEntry = async (kind, status = 200) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/' + kind),
      lookup('#' + kind + '-form button[type=submit]').click()
    ]);
    assert.equal(response.status(), status);
    await response.finished();
  };
  const note = 'Walked in the sunshine';
  const mood = score => lookup('#mood-form label:has(input[name=score][value="' + score + '"])');
  await mood(3).click();
  await submitEntry('mood');
  assert.equal(fixture.moods[0].score, 3);
  await mood(4).click();
  await lookup('#mood-form textarea').fill(note);
  await submitEntry('mood');
  assert.equal(fixture.moods.length, 1, 'A second mood updates the same local day');
  assert.equal(fixture.moods[0].date, today);
  assert.equal(fixture.moods[0].score, 4);
  assert.equal(fixture.moods[0].note, note);

  const draft = lookup('#journal-form textarea');
  const firstEntry = 'A quiet morning <img src=x>';
  const secondEntry = 'A good stretch before bed';
  await draft.fill(firstEntry);
  fixture.journalOffline = true;
  await submitEntry('journal', 503);
  assert.equal(fixture.journal.length, 0);
  assert.equal(await draft.inputValue(), firstEntry);
  fixture.journalOffline = false;
  await submitEntry('journal');
  await draft.fill(secondEntry);
  await submitEntry('journal');
  assert.deepEqual(fixture.journal.map(row => [row.date, row.text]), [[today, secondEntry], [today, firstEntry]]);
  await lookup('#wellness [data-panel=history]').click();
  for (const text of [note, firstEntry, secondEntry]) await lookup('#well-history').filter({ hasText: text }).waitFor();
  assert.equal(await lookup('#well-history img[src=x]').count(), 0);
  await page.keyboard.press('Escape');
  await lookup('#wellness[open]').waitFor({ state: 'hidden' });
  assert.equal(page.url(), coachURL);
  assert.equal(await page.evaluate(() => localStorage.length), 2);

  // An old bookmark in a second tab should reopen the card with the saved records.
  await phone.goto(base + 'mental.html');
  const card = mobile.locator('#wellness[open]');
  await card.waitFor();
  await card.locator('#mood-form input[name=score][value="4"]:checked').waitFor({state:'attached'});
  assert.equal(await card.locator('#mood-form textarea').inputValue(), note);
  const fitsPhone = el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().left >= 0 &&
    el.getBoundingClientRect().right <= innerWidth;
  assert.ok(await card.evaluate(fitsPhone));
  await card.locator('[data-panel=history]').click();
  for (const text of [note, firstEntry, secondEntry]) await card.locator('#well-history').filter({ hasText: text }).waitFor();
  assert.ok(await card.evaluate(fitsPhone));
  await card.locator('[data-panel=pause]').click();
  await card.locator('#well-start').click();
  await card.locator('.well-breath').filter({hasText:'Breathe in'}).waitFor();
  const quote = await card.locator('blockquote').innerText();
  await card.locator('#well-next').click();
  assert.notEqual(await card.locator('blockquote').innerText(), quote);
  assert.equal(await card.locator('.well-breath').evaluate(el => el.getAnimations().length), 0);
  await card.locator('[data-panel=write]').click();
  assert.equal(await card.locator('#well-start').textContent(), 'Start breathing');
  assert.equal(await card.locator('#journal-form textarea').inputValue(), '');
  await card.locator('[data-well-close]').click();
  await card.waitFor({ state: 'hidden' });
  await mobile.locator('#chat').waitFor();
  await lookup('.identity').click();
  await lookup('nav a[href="diet.html"]').click();
  await action('useplan').click();
  await action('applyplan').click();
  await lookup('.toast.show').filter({hasText:'Daily targets updated'}).waitFor();
  assert.equal(fixture.state.has('fitcore_macro_targets_v1'), false);
  assert.equal(await lookup('#target-calories').inputValue(),String(currentMenu.calories));
  await lookup('.identity').click();
  const savesBeforeLogout=fixture.saves;
  await action('leave').click();
  await visible('[data-act=google]');
  await mobile.locator('[data-act=google]').waitFor();
  assert.equal(await mobile.locator('input:not([type=checkbox])').count(), 0);
  assert.ok(!await mobile.locator('#accept-policy').isChecked());
  assert.ok(await mobile.locator('[data-act=google]').isDisabled());
  assert.equal(await mobile.locator('#pg').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await phone.evaluate(() => localStorage.length), 0);

  // A tab that is already on sign-in must also open the account on a fresh login.
  await page.goto(base + 'workout.html');
  await consent.check();
  await action('google').click();
  await visible('.plan-controls');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'workout.html');
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await mobile.locator('.today').waitFor();
  assert.equal(new URL(phone.url()).searchParams.get('page'), 'index.html');
  assert.equal(fixture.authorizations, 2, 'Each Google sign-in needs only one redirect, including across tabs');
  assert.equal(fixture.saves, savesBeforeLogout, 'Signing in again must not overwrite a profile');
  await lookup('.identity').click();
  await action('deleteAccount').click();
  const confirm = lookup('#confirm-delete');
  const remove = lookup('#delete-account button[type=submit]');
  await confirm.fill('delete');
  assert.ok(await remove.isDisabled());
  await confirm.fill('DELETE');
  assert.ok(await remove.isEnabled());
  await lookup('#delete-account [data-act=cancel]').click();
  assert.equal(fixture.removals,0);
  await action('deleteAccount').click();
  assert.equal(await confirm.inputValue(),'');
  await confirm.fill('DELETE');
  await remove.click();
  await lookup('#delete-account [role=alert]').filter({hasText:'Couldn’t confirm'}).waitFor();
  assert.equal(fixture.removals,1);
  assert.ok(await remove.isDisabled());
  assert.ok(fixture.state.has(planKey));
  await confirm.fill('DELETE');
  await remove.click();
  await lookup('#signin-status').filter({hasText:'account was deleted'}).waitFor();
  await mobile.locator('[data-act=google]').waitFor();
  assert.equal(fixture.removals,2);
  assert.equal(fixture.state.size,0);
  assert.equal(await page.evaluate(() => localStorage.length),0);
}

(async () => {
  const browser = await chromium.launch({ channel: process.env.FITCORE_BROWSER || 'chrome', headless: true });
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block', timezoneId: 'Asia/Kolkata', colorScheme: 'light',
      viewport: { width: 1280, height: 860 }
    });
    context.setDefaultTimeout(8000);
    const fixture = await installFixtures(context);
    try {
      await exerciseLoader(context);
      await exercise(context, fixture);
      assert.deepEqual(fixture.errors, []);
      console.log('Offline loading, sign-in, profile, workouts, nutrition, water, progress, Wellness, theme and mobile checks passed.');
    } catch (error) {
      console.error(fixture.errors);
      for (const tab of context.pages()) {
        for (const frame of tab.frames()) console.error(frame.url(), (await frame.locator('body').innerText().catch(() => '')).slice(0, 280));
      }
      throw error;
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
