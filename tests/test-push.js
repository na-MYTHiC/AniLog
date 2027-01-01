// Push, end to end but for the push service itself: the sender
// (tools/send-push.js) run for real against a stand-in AniList and web-push,
// and the phone's side (scripts/push-link.js) against a stand-in
// PushManager and GitHub.
//
// What this guards:
//  - a hiccup half-way through a batch loses nothing and repeats nothing
//  - a dead subscription keeps its alerts for the one that replaces it
//  - "Invalid token", which AniList says as a 400, is named as such
//  - alerts go out at high urgency, or Android holds them back
//  - the phone replaces a subscription the push service has refused, instead
//    of offering the same dead code to copy again
//  - what the phone seals, only the sender can open; one bad variable doesn't
//    silence the rest
//  - one phone never ends up on the sender's list twice; the test alert comes
//    even to a phone that was already on it
//  - tapping an alert while a sheet is open shows what was tapped
//  - the switches in Settings reach the sender, and GitHub refusing the key
//    says so
const { chromium } = require('playwright');
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeState, handler } = require('./anilist-fake');

const ROOT = path.join(__dirname, '..');
let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const idOf = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

const pair = crypto.createECDH('prime256v1');
pair.generateKeys();
const PUB = pair.getPublicKey().toString('base64url');
const PRIV = pair.getPrivateKey().toString('base64url').padStart(43, 'A');

// ---- The sender, in a folder of its own -------------------------------------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anilog-push-'));
fs.mkdirSync(path.join(dir, 'tools')); fs.mkdirSync(path.join(dir, 'scripts'));
fs.copyFileSync(path.join(ROOT, 'tools/send-push.js'), path.join(dir, 'tools/send-push.js'));
fs.writeFileSync(path.join(dir, 'scripts/config.js'), `const VAPID_PUBLIC_KEY = '${PUB}';\n`);
fs.writeFileSync(path.join(dir, 'stub.js'), `
  const Module = require('module'), fs = require('fs'), path = require('path');
  const T = JSON.parse(process.env.T);
  const log = [];
  const load = Module._load;
  Module._load = function (n, ...a) {
    if (n !== 'web-push') return load.call(this, n, ...a);
    return { setVapidDetails() {}, async sendNotification(sub, body, o) {
      const p = JSON.parse(body), code = (T.refuse[sub.endpoint] || {})[p.tag] || (T.refuse[sub.endpoint] || {})['*'];
      log.push({ to: sub.endpoint, tag: p.tag, code: code || 201, o });
      fs.writeFileSync(path.join(__dirname, 'log.json'), JSON.stringify(log));
      if (code) throw Object.assign(new Error('refused'), { statusCode: code });
    } };
  };
  const wait = setTimeout; globalThis.setTimeout = (f, ms, ...a) => wait(f, Math.min(ms, 5), ...a);
  globalThis.fetch = async () => T.anilist
    ? new Response(T.anilist.body, { status: T.anilist.status })
    : new Response(JSON.stringify({ data: { Page: { notifications: T.items } } }), { status: 200 });
`);
const statePath = path.join(dir, 'tools/push-state.json');
const now = () => Math.floor(Date.now() / 1000);
const sub = (n) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: 'x', auth: 'y' } });
const airing = (id, ageH = 1) => ({ __typename: 'AiringNotification', id, createdAt: now() - ageH * 3600, episode: id, media: { id: 5, title: { english: 'Show' } } });
const like = (id) => ({ __typename: 'ActivityLikeNotification', id, createdAt: now() - 60, activityId: 1, user: { id: 2, name: 'Ann' } });
function run({ items = [], refuse = {}, secret, vars, anilist } = {}) {
  fs.rmSync(path.join(dir, 'log.json'), { force: true });
  const r = spawnSync(process.execPath, ['--require', path.join(dir, 'stub.js'), path.join(dir, 'tools/send-push.js')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, T: JSON.stringify({ items, refuse, anilist }), ANILIST_TOKEN: 't', VAPID_PRIVATE_KEY: PRIV,
      PUSH_SUBSCRIPTION: secret ? JSON.stringify(secret) : '', LINKED_VARS: JSON.stringify(vars || {}) },
  });
  let log = [];
  try { log = JSON.parse(fs.readFileSync(path.join(dir, 'log.json'), 'utf8')); } catch (e) {}
  return { rc: r.status, err: r.stderr, log, got: log.filter((l) => l.code === 201).map((l) => `${l.to.split('/').pop()}:${l.tag}`).join(' '),
    state: JSON.parse(fs.readFileSync(statePath, 'utf8')) };
}
const setState = (s) => fs.writeFileSync(statePath, JSON.stringify(s));

const PREFS = { theme: 'dark', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK' };

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // A phone with a stand-in push service, GitHub and sender record.
  async function phone({ health = null, copied, permission = 'granted', gone = false, github = {} } = {}) {
    const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const ctl = { health, github, writes: [], errors: [] };
    page.on('pageerror', (e) => ctl.errors.push(e.message));
    await page.addInitScript(([prefs, copied, permission, gone]) => {
      localStorage.setItem('anilog-prefs', JSON.stringify(prefs));
      if (copied) localStorage.setItem('anilog-push-copied-endpoint', copied);
      window.__made = 0;
      const make = (n) => ({ endpoint: `https://push.example/${n}`, toJSON() { return { endpoint: this.endpoint, keys: { p256dh: 'x', auth: 'y' } }; },
        async unsubscribe() { window.__sub = null; return true; } });
      window.__sub = gone ? null : make('first');
      const reg = { showNotification: async () => {}, pushManager: {
        getSubscription: async () => window.__sub,
        subscribe: async () => (window.__sub = make(`new${++window.__made}`)),
      } };
      Object.defineProperty(navigator, 'serviceWorker', { value: {
        ready: Promise.resolve(reg), getRegistration: async () => reg, register: async () => reg, addEventListener() {}, controller: null } });
      Object.defineProperty(Notification, 'permission', { get: () => permission });
    }, [PREFS, copied, permission, gone]);
    await page.route('**/*', handler(makeState()));
    await page.route(/raw\.githubusercontent\.com/, (r) => r.fulfill(ctl.health
      ? { json: ctl.health, headers: { 'access-control-allow-origin': '*' } } : { status: 404, body: '' }));
    await page.route(/api\.github\.com/, (r) => {
      const q = r.request();
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, content-type', 'access-control-allow-methods': '*' };
      if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      ctl.writes.push({ method: q.method(), url: q.url(), auth: q.headers().authorization, ...q.postDataJSON() });
      return r.fulfill({ status: ctl.github[q.method()] || 204, headers: cors, body: '' });
    });
    await page.goto((process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html');
    await page.waitForTimeout(1800);
    return { ctx, page, ctl };
  }
  const health = (o) => ({ lastId: 1, checkedAt: now() - 60, sentAt: now() - 600, subs: [], dead: [], error: null, ...o });
  const seen = (page) => page.evaluate(() => ({ endpoint: window.__sub?.endpoint, level: document.getElementById('push-health').dataset.level,
    text: document.getElementById('push-health').textContent, notice: !document.getElementById('push-relink-notice').hidden,
    auto: document.getElementById('push-auto-sub').textContent }));
  const KEY = 'github_pat_' + 'A'.repeat(40);

  console.log('The sender');
  {
    const one = sub('one');
    setState({ lastId: 10, subs: [idOf(one.endpoint)] });
    let r = run({ secret: one, items: [airing(13), airing(12), airing(11)], refuse: { [one.endpoint]: { 'airing-12': 503 } } });
    check('a hiccup stops at the one it hit', r.got === 'one:airing-11' && r.state.lastId === 11, `${r.got} last ${r.state.lastId}`);
    r = run({ secret: one, items: [airing(13), airing(12), airing(11)] });
    check('…and the next pass sends the rest, once', r.got === 'one:airing-12 one:airing-13' && r.state.lastId === 13, r.got);
    check('sent at high urgency, for a day at most', r.log.every((l) => l.o.urgency === 'high' && l.o.TTL === 86400), JSON.stringify(r.log[0].o));
    r = run({ secret: one, items: [airing(15), airing(14)], refuse: { [one.endpoint]: { 'airing-14': 413 } } });
    check('a message the service will never take doesn\'t block the next', r.got === 'one:airing-15' && r.state.lastId === 15, r.got);

    const two = sub('two');
    r = run({ secret: [one, two], items: [airing(17), airing(16)], refuse: { [two.endpoint]: { '*': 500 } } });
    r = run({ secret: [one, two], items: [airing(17), airing(16)] });
    check('one phone\'s trouble costs only that phone a wait', r.got === 'two:airing-16 two:airing-17', r.got);

    r = run({ secret: one, items: [airing(18)], refuse: { [one.endpoint]: { '*': 410 } } });
    check('a dead subscription fails the run the first time', r.rc === 1 && r.state.error === 'subscription-expired' && r.state.dead[0] === idOf(one.endpoint) && r.state.lastId === 17, `${r.rc} ${JSON.stringify(r.state)}`);
    r = run({ secret: one, items: [airing(18)], refuse: { [one.endpoint]: { '*': 410 } } });
    check('…and only the first time', r.rc === 0);
    r = run({ secret: sub('three'), items: [airing(18), airing(3, 40)] });
    check('its replacement gets what was missed, nothing over a day old', r.got === 'three:airing-18' && r.state.error === null, r.got);

    r = run({ secret: one, anilist: { status: 400, body: '{"data":null,"errors":[{"message":"Invalid token","status":400}]}' } });
    check('"Invalid token" as a 400 is an expired token', r.state.error === 'anilist-token', r.state.error);
  }

  console.log('A phone whose subscription died, not linked');
  {
    const old = 'https://push.example/first';
    const { ctx, page, ctl } = await phone({ copied: old, health: health({ subs: [idOf(old)], dead: [idOf(old)], error: 'subscription-expired' }) });
    const s = await seen(page);
    check('it gets a new subscription by itself', s.endpoint === 'https://push.example/new1', s.endpoint);
    check('…and asks for it to be passed on, not the dead one', s.level === 'bad' && s.notice, JSON.stringify(s));
    await page.evaluate(() => checkPushHealth());
    check('looking again doesn\'t make another', (await seen(page)).endpoint === 'https://push.example/new1');
    check('nothing is sent to GitHub without a key', ctl.writes.length === 0 && !ctl.errors.length, ctl.errors.join());
    await ctx.close();
  }

  console.log('Automatic repair');
  {
    const first = 'https://push.example/first';
    const { ctx, page, ctl } = await phone({ health: health({ subs: [idOf(first)] }), github: { PATCH: 404, POST: 201 } });
    await page.evaluate((k) => { openSettings(); document.getElementById('push-auto-toggle').click(); document.getElementById('push-auto-key').value = k; document.getElementById('push-auto-save').click(); }, KEY);
    await page.waitForTimeout(900);
    const w = ctl.writes[ctl.writes.length - 1];
    check('saving the key makes a variable for this phone', w?.method === 'POST' && /^PUSH_DEVICE_[0-9A-F]{12}$/.test(w.name) && w.auth === `Bearer ${KEY}`, JSON.stringify({ m: w?.method, n: w?.name }));
    check('what GitHub holds gives nothing away', w && !w.value.includes('push.example'));
    check('Settings says it\'s on, and the key left the page', await page.evaluate(() => /^On\./.test(document.getElementById('push-auto-sub').textContent)
      && !document.getElementById('push-auto-key').value && document.getElementById('push-auto-setup').hidden));

    // The app's real key is in the page; seal with this test's to read it back.
    const { openLink } = require('../tools/send-push.js');
    const sealed = await page.evaluate((k) => sealForSender({ sub: { endpoint: 'https://push.example/é' } }, k), PUB);
    check('the sender opens what the phone seals', openLink(sealed, PUB, PRIV).sub.endpoint === 'https://push.example/é');
    const other = crypto.createECDH('prime256v1'); other.generateKeys();
    let opened = true;
    try { openLink(sealed, PUB, other.getPrivateKey().toString('base64url')); } catch (e) { opened = false; }
    check('…and nobody else can', !opened);

    // The subscription dies.
    ctl.github = {}; ctl.writes.length = 0;
    ctl.health = health({ subs: [idOf(first)], dead: [idOf(first)], error: 'subscription-expired' });
    await page.evaluate(() => checkPushHealth());
    let s = await seen(page);
    check('a dead subscription is replaced and passed on with no taps', s.endpoint === 'https://push.example/new1' && ctl.writes.length === 1 && ctl.writes[0].method === 'PATCH', JSON.stringify(s));
    check('…and says so without alarm', s.level === 'warn' && !s.notice, s.text);
    await page.evaluate(() => checkPushHealth());
    check('…once', ctl.writes.length === 1);
    check('why it was needed is counted', await page.evaluate(async () => JSON.stringify((await getPushLink()).repairs)) === '{"refused":1}');
    await page.evaluate(() => { window.__sub = null; return checkPushHealth(); });
    check('a subscription the browser dropped is counted apart', await page.evaluate(async () => JSON.stringify((await getPushLink()).repairs)) === '{"refused":1,"lost":1}' && ctl.writes.length === 2);
    ctl.writes.length = 1;

    // A switch.
    await page.evaluate(() => document.querySelector('.seg[data-notif="like"] [data-on="false"]').click());
    await page.waitForTimeout(2200);
    check('turning a kind off reaches the sender', ctl.writes.length === 2, String(ctl.writes.length));

    // The sender's side of all that.
    const seal = (v) => page.evaluate(([x, k]) => sealForSender(x, k), [v, PUB]);
    const mine = { sub: sub('linked'), prefs: { episode: true, reply: true, like: false }, hello: 111, repairs: { lost: 4, x: 'no' }, at: 2 };
    const vars = { PUSH_DEVICE_AA: await seal(mine), PUSH_DEVICE_BB: 'not a link', OTHER: 'x',
      PUSH_DEVICE_CC: await seal({ sub: sub('linked'), prefs: {}, at: 1 }) };
    setState({ lastId: 20, subs: [idOf('https://push.example/one')], error: 'subscription-expired' });
    let r = run({ vars, secret: sub('one'), items: [like(22), airing(21)], refuse: { 'https://push.example/one': { '*': 410 } } });
    check('two links for one phone count once, the newer one', r.got.split('airing-21').length === 2 && !/like-22/.test(r.got), r.got);
    check('a linked phone gets a hello, then what it missed, minus what\'s off', r.rc === 0 && r.got === 'linked:push-linked linked:airing-21', r.got);
    check('…with the old code dead beside it, and a bad variable skipped', r.state.error === null && r.state.dead.length === 1 && /PUSH_DEVICE_BB/.test(r.err));
    r = run({ vars, secret: sub('one'), items: [like(22), airing(21)], refuse: { 'https://push.example/one': { '*': 410 } } });
    check('the next pass repeats none of it', r.got === '', r.got);
    check('the counts reach the record, and nothing else does', JSON.stringify(r.state.repairs[0]) === '{"lost":4,"refused":0,"permission":0}', JSON.stringify(r.state.repairs));
    r = run({ vars, items: [airing(23)], refuse: { 'https://push.example/linked': { '*': 410 } } });
    check('a linked phone dropping out isn\'t worth an email yet', r.rc === 0 && r.state.error === 'subscription-expired' && r.state.reported === false);
    // What tools/push-loop.sh reads to look for a new link at once.
    const again = run({ vars, items: [airing(23)], refuse: { 'https://push.example/linked': { '*': 410 } } });
    check('only the first sighting hurries the next job', r.state.errorSince === r.state.checkedAt && again.state.errorSince === r.state.errorSince);
    setState({ ...r.state, errorSince: now() - 25 * 3600 });
    r = run({ vars, items: [airing(23)], refuse: { 'https://push.example/linked': { '*': 410 } } });
    check('…a day later it is, once', r.rc === 1 && run({ vars, items: [airing(23)], refuse: { 'https://push.example/linked': { '*': 410 } } }).rc === 0);

    setState({ lastId: 30, subs: [idOf('https://push.example/linked')] });
    r = run({ vars: { PUSH_DEVICE_AA: vars.PUSH_DEVICE_AA }, items: [airing(30)] });
    check('the test alert comes to a phone the sender already knew', r.got === 'linked:push-linked', r.got);

    // Two phones; one is refused, and comes back with a new code.
    const B2 = { PUSH_DEVICE_B: await seal({ sub: sub('b2'), was: [idOf('https://push.example/b1')], at: 3 }) };
    const B1 = { PUSH_DEVICE_B: await seal({ sub: sub('b1'), at: 2 }) };
    setState({ lastId: 30 });
    run({ vars: B1, secret: sub('a'), items: [airing(31)], refuse: { 'https://push.example/b1': { '*': 410 } } });
    r = run({ vars: B2, secret: sub('a'), items: [airing(31)] });
    check('a phone that comes back gets what it missed, though another had it', r.got === 'b2:airing-31', r.got);

    // Off, on again, and a bad key in between.
    const name = ctl.writes[0].name;
    ctl.github = { PATCH: 401 };
    const save = async () => { await page.evaluate((k) => { document.getElementById('push-auto-key').value = k; document.getElementById('push-auto-save').click(); }, KEY); await page.waitForTimeout(700); };
    await save();
    check('a refused key leaves the working one alone', await page.evaluate(async () => { const l = await getPushLink(); return !!l && !l.error; }));
    await page.evaluate(() => { localStorage.setItem('anilog-push-copied-at', '0'); document.getElementById('push-auto-off').click(); });
    await page.waitForTimeout(500);
    check('turning it off raises no false alarm', !(await seen(page)).notice && await page.evaluate(async () => (await getPushLink()) === null));
    ctl.github = {}; ctl.writes.length = 0;
    await save();
    check('on again, it\'s the same variable', ctl.writes.length === 1 && ctl.writes[0].name === name, ctl.writes.map((w) => w.name).join());

    // The key is revoked, and the phone changes again.
    ctl.github = { PATCH: 401 };
    await page.evaluate(() => { window.__sub = null; return checkPushHealth(); });
    s = await seen(page);
    check('a refused key says so and asks for a new one', s.level === 'bad' && /key/.test(s.text) && /new one/.test(s.auto), JSON.stringify(s));
    check('no page errors', !ctl.errors.length, ctl.errors.join());
    await ctx.close();
  }

  console.log('Tapping an alert');
  {
    const { ctx, page } = await phone({});
    const r = await page.evaluate(async () => {
      openSignInModal();
      openFromNotification({});
      const kept = document.getElementById('signin-modal').classList.contains('visible');
      openFromNotification({ mediaId: 1000 });
      await new Promise((d) => setTimeout(d, 600));
      const top = document.elementFromPoint(196, 60);
      return { kept, sheet: document.getElementById('signin-modal').classList.contains('visible'), onTop: !!top?.closest('#detail-overlay') };
    });
    check('with a sheet open, the show comes up in front of it', !r.sheet && r.onTop, JSON.stringify(r));
    check('…but an alert with nowhere to go closes nothing', r.kept);
    await ctx.close();
  }

  console.log('Other ways it goes wrong');
  {
    const c = await phone({ copied: 'https://push.example/first', gone: true, permission: 'default', health: health({}) });
    const s = await seen(c.page);
    check('notifications switched off on the phone are named, with Enable on show', s.level === 'bad' && /turned off/.test(s.text)
      && await c.page.evaluate(() => !document.getElementById('push-enable-btn').hidden), s.text);
    await c.ctx.close();

    const old = 'https://push.example/first';
    const f = await phone({ health: health({ subs: [idOf('x')] }) });
    f.ctl.health = health({ subs: [idOf(old)], dead: [idOf(old)] });
    await f.page.evaluate(async () => { const reg = await navigator.serviceWorker.ready; reg.pushManager.subscribe = async () => { throw new Error('no'); }; await checkPushHealth(); });
    const fs_ = await seen(f.page);
    check('a new subscription that can\'t be had is said, not hidden', fs_.level === 'bad' && /Tap Enable/.test(fs_.text), fs_.text);
    await f.ctx.close();

    const n = await phone({ gone: true, health: health({}) });
    check('a phone that never had push isn\'t nagged or subscribed', !(await seen(n.page)).endpoint && await n.page.evaluate(() => document.getElementById('push-health').hidden));
    await n.ctx.close();

    const k = await phone({ health: health({ subs: [idOf('https://push.example/first')] }), github: { PATCH: 404, POST: 403 } });
    await k.page.evaluate((key) => { openSettings(); document.getElementById('push-auto-key').value = key; document.getElementById('push-auto-save').click(); }, KEY);
    await k.page.waitForTimeout(900);
    check('a key for the wrong repository isn\'t kept', await k.page.evaluate(async () => (await getPushLink()) === null));
    await k.ctx.close();
  }

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close(); process.exit(fails ? 1 : 0);
})();
