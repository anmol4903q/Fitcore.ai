// Run with node tests/frontend.cjs, Playwright and Chrome. All traffic is intercepted.
'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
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
  const [, sdkURL, pin] = shell.match(/<script src="(https:[^"]+supabase-js[^"]+)"[^>]*integrity="([^"]+)"/);
  const state = new Map();
  const fixture = { errors: [], authorizations: 0, weights: [], plan:null, generations: 0, planWrites:0, profile: {}, saves: 0, tasks: [
    { id: 1, task_text: 'Squats', day_type: 'legs', badge: 'workout', completed: false }
  ] };
  await context.exposeFunction('testState', (uid, action, key, value) => {
    assert.equal(uid, 'test-member');
    if (action === 'write') state.set(key, value);
    if (action === 'delete') state.delete(key);
    return { data: Array.from(state, ([key, value]) => ({ key, value })) };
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
      if (/^[\w.-]+\.(html|css|js|json|png)$/.test(file)) return route.fulfill({ path: path.join(root, file) });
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
        case '/profile/load': return json({ profile: fixture.profile });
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
          return json({reply:'<img src=x> This should stay plain text.'});
        case '/plan/save':
          if (++fixture.planWrites === 1) return json({error:'Try again'},503);
          fixture.plan = data.plan;
          return json({status:'saved'});
        case '/history': return json({ history: [] });
        case '/plan/load': return json({ plan: fixture.plan, raw: null });
        case '/tasks': return json({ tasks: fixture.tasks, date: url.searchParams.get('date') });
        case '/tasks/update':
          fixture.tasks.find(item => item.id === data.task_id).completed = data.completed;
          return json({ status: 'updated' });
        case '/tasks/checklist':
          fixture.added = data;
          for (const item of data.tasks) fixture.tasks.push({ ...item, id: fixture.tasks.length + 1, completed: false });
          return json({ tasks: fixture.tasks });
        case '/tasks/history': return json({ by_date: [], weekly_days: [], by_day_type: [] });
        case '/progress':
          if (request.method()==='POST') {
            fixture.weights=[data];
            return json({status:'saved'});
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
  assert.equal(await lookup('input, [data-act=join], [data-act=forgot]').count(), 0);
  assert.equal(await lookup('button').count(), 1);
  assert.equal(await lookup('.entry').evaluate(el => getComputedStyle(el).animationName), 'appear');
  fixture.googleOffline = true;
  await page.reload();
  await lookup('.entry [role=status]').filter({ hasText: /not available/i }).waitFor();
  assert.equal(await action('google').isDisabled(), true);
  assert.equal(await lookup('input').count(), 0);
  fixture.googleOffline = false;
  await page.reload();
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
  await lookup('#height').fill('176');
  await lookup('#weight').fill('72');
  await lookup('#aboutform button[type=submit]').click();
  for (const [field, value] of Object.entries({ goal: 'cut', level: 'beginner', place: 'gym', days: '4' })) {
    await lookup('[data-k=' + field + '][data-v="' + value + '"]').click();
  }
  assert.ok(await animated('slide-in'));
  await action('applysetup').click();
  await action('applysetup').filter({ hasText: /retry save/i }).waitFor();
  assert.equal(fixture.saves, 1);
  await action('applysetup').click();
  await action('retryplan').waitFor();
  assert.equal(fixture.profile.goal, 'cut');
  assert.equal(fixture.saves, 2);
  await action('skipplan').click();
  await visible('nav a[href="workout.html"]');
  assert.equal(await action('theme').count(), 0);
  assert.equal(await lookup('nav a[href="profile.html"]').count(), 0);
  await visible('.home .calorie');
  assert.ok(await animated('tile-arrive'));
  assert.ok(await animated('ring-fill'));
  await action('menu').click();
  assert.ok(await animated('menu-rise'));
  await page.keyboard.press('Escape');
  assert.equal(await action('menu').getAttribute('aria-expanded'), 'false');
  await action('sb').click();
  assert.equal(await lookup('.main').evaluate(el => getComputedStyle(el).animationName), 'reposition');
  await visible('.top a.logo svg');
  assert.ok(await action('menu').evaluate(el => el.getBoundingClientRect().right <= innerWidth));
  assert.match(await lookup('.top a.logo').textContent(), /fitcore/i);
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
  await page.reload();
  await action('theme').waitFor();
  assert.equal(await action('theme').getAttribute('aria-checked'), 'true');
  assert.equal(await page.evaluate(() => localStorage.length), 1, 'Only session credentials belong in browser storage');

  const phone = await context.newPage();
  await phone.setViewportSize({ width: 320, height: 670 });
  await phone.emulateMedia({ reducedMotion: 'reduce' });
  await phone.goto(base + 'workout.html');
  const mobile = phone.frameLocator('#screen');
  await mobile.locator('html[data-theme=dark] .plan-controls [data-act=editgoal]').waitFor();
  await mobile.locator('.top a.logo svg').waitFor();
  assert.match(await mobile.locator('.top a.logo').textContent(), /fitcore/i);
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
  await action('finish').press('Enter');
  await action('confirmFinish').click();
  await visible('.today .workout-saved');
  assert.ok(fixture.tasks.every(task => task.completed));
  assert.ok(await animated('workout-tick'));
  assert.equal(fixture.generations,1);
  assert.equal(fixture.planWrites,2);
  assert.equal(fixture.added.mode,'plan');
  assert.equal(await action('chk').first().isChecked(), true);
  await lookup('nav a[href="diet.html"]').click();
  await visible('#foodform');
  await lookup('#fn').fill('Oats & berries');
  await lookup('#fk').fill('325');
  await lookup('#fp').fill('15');
  await lookup('#foodform button').click();
  await visible('.meals .swr');
  await lookup('[data-water] [data-act=mw]').click();
  await lookup('[data-water] [data-count]').filter({hasText:'1'}).waitFor();
  await page.evaluate(() => window.FitcoreStorage.flush());
  await page.reload();
  await visible('.meals .swr');
  assert.match(await lookup('.meals').innerText(),/Oats & berries/);
  assert.equal(await lookup('[data-count]').innerText(),'1');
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
  await lookup('#wi').fill('71.5');
  await lookup('#weightform button').click();
  await visible('.loglist');
  assert.equal(fixture.weights[0].weight,71.5);
  assert.equal(fixture.weights[0].date,'2026-12-21');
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
  await lookup('.identity').click();
  const savesBeforeLogout=fixture.saves;
  await action('leave').click();
  await visible('[data-act=google]');
  await mobile.locator('[data-act=google]').waitFor();
  assert.equal(await mobile.locator('input').count(), 0);
  assert.equal(await mobile.locator('#pg').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await phone.evaluate(() => localStorage.length), 0);

  // A tab that is already on sign-in must also open the account on a fresh login.
  await page.goto(base + 'workout.html');
  await action('google').click();
  await visible('.plan-controls');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'workout.html');
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  await mobile.locator('.today').waitFor();
  assert.equal(new URL(phone.url()).searchParams.get('page'), 'index.html');
  assert.equal(fixture.authorizations, 2, 'Each Google sign-in needs only one redirect, including across tabs');
  assert.equal(fixture.saves, savesBeforeLogout, 'Signing in again must not overwrite a profile');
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
      await exercise(context, fixture);
      assert.deepEqual(fixture.errors, []);
      console.log('Offline Google sign-in, profile retry, workouts, theme, mobile and session checks passed.');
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
