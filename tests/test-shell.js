// The app shell: sign-in and its URLs, Profile, Settings, layers and focus,
// push re-linking, and the service worker's update flow.
//
// What this guards:
//  - a redirect sign-in keeps every saved preference (it used to save the
//    defaults over them before they were loaded)
//  - launch URLs (?relink=1, ?repaired=, ?user= without a name) are handled
//    and stripped
//  - Profile: statistics arrive when sign-in finishes with Profile open; a
//    signed-in user AniList can't reach sees "couldn't reach", not "Guest";
//    a failed Following list offers Retry instead of endless skeletons
//  - the score chart reads 5-star, 3-point and 100-point accounts correctly
//  - "Romaji" shows romaji, not the account's own title language
//  - Copy & open GitHub secret: one toast, and no false "popup blocked"
//  - selected states reach assistive tech (aria-current, aria-pressed)
//  - a layer takes focus, the rest is inert, and focus comes back on close;
//    the accent picker works from the keyboard and opens on its choice
//  - Sign out warns before dropping unsynced edits
//  - push: a subscription that changed while the app was closed raises the
//    re-link notice
//  - service worker: SHELL covers what the page loads; an update is announced
//    only once the new worker controls the page, and Reload then runs the new
//    build; a build whose HTML doesn't match its worker never installs; a
//    navigation never writes the next build's HTML into this build's cache
const { chromium } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { makeState, handler } = require('./anilist-fake');
const { NEW, openLibrary, homeReady } = require('./ui');

const ROOT = path.join(__dirname, '..');
const BASE_URL = (process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html';
let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const wait = (page, ms = 500) => page.waitForTimeout(ms);
const PREFS = { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK' };

// `ctl.wrap(route, q, v, next)` can answer a request itself or call next().
async function boot(b, prefs = PREFS, ctl = {}) {
  const S = makeState();
  const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  if (prefs) {
    await page.addInitScript((p) => {
      if (sessionStorage.getItem('seeded')) return;
      localStorage.setItem('anilog-prefs', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }, prefs);
  }
  if (ctl.init) await page.addInitScript(ctl.init);
  const h = handler(S, ctl.fake || {});
  await page.route('**/*', async (route) => {
    const u = route.request().url();
    if (!u.includes('graphql') || !ctl.wrap) return h(route);
    const body = JSON.parse(route.request().postData() || '{}');
    return ctl.wrap(route, body.query || '', body.variables || {}, () => h(route));
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE_URL + (ctl.url || ''), { waitUntil: 'load' });
  await wait(page, ctl.settle ?? 1500);
  return { ctx, page, S, errors };
}

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---------------------------------------------------------------- static
  console.log('Service worker shell (static)');
  {
    const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const version = sw.match(/const VERSION = '([^']+)'/)?.[1];
    const meta = html.match(/<meta name="anilog-build" content="([^"]+)">/)?.[1];
    check('index.html names the same build as sw.js VERSION', version && meta === version, `${meta} / ${version}`);
    const shell = new Set([...sw.match(/const SHELL = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)]
      .map((m) => m[1].replace(/^\.\//, '')));
    const local = (u) => u && !/^(https?:|data:|#|mailto:)/.test(u);
    const needed = [
      ...[...html.matchAll(/\s(?:href|src)="([^"]+)"/g)].map((m) => m[1]).filter(local),
      ...man.icons.map((i) => i.src.replace(/^\.\//, '')),
      ...[...sw.matchAll(/(?:badge|icon):\s*(?:payload\.icon \|\| )?'([^']+)'/g)].map((m) => m[1].replace(/^\.\//, '')),
    ];
    const missing = [...new Set(needed)].filter((u) => !shell.has(u));
    check('SHELL precaches every file the page, manifest and notifications use', !missing.length, missing.join(', '));
    const missingOnDisk = [...shell].filter((u) => u && !fs.existsSync(path.join(ROOT, u)));
    check('every SHELL entry exists', !missingOnDisk.length, missingOnDisk.join(', '));
    const nav = sw.slice(sw.indexOf("req.mode === 'navigate'"), sw.indexOf('Same-origin assets'));
    check('navigations never write into the cache', !/cache\.put/.test(nav));
  }

  // ---------------------------------------------------------------- sign-in
  console.log('Sign-in and launch URLs');
  {
    const saved = { ...PREFS, accessToken: null, theme: 'light', themeId: 'forest', accent: '#10b981',
      density: 'compact', listStyle: 'grid', landing: 'seasonal', recentSearches: ['naruto'], preferEnglish: false };
    const { ctx, page } = await boot(b, saved, { url: '#access_token=NEWTOK&token_type=Bearer' });
    const r = await page.evaluate(() => ({ p: JSON.parse(localStorage.getItem('anilog-prefs')), url: location.href,
      theme: document.documentElement.dataset.theme, tab: state.activeTab }));
    check('redirect sign-in saves the token', r.p.accessToken === 'NEWTOK');
    check('…and keeps every saved preference',
      r.p.theme === 'light' && r.p.themeId === 'forest' && r.p.density === 'compact' && r.p.listStyle === 'grid'
        && r.p.landing === 'seasonal' && r.p.recentSearches?.[0] === 'naruto' && r.p.preferEnglish === false,
      JSON.stringify({ theme: r.p.theme, themeId: r.p.themeId, density: r.p.density, landing: r.p.landing }));
    check('…paints in the saved theme and lands on the saved tab', r.theme === 'light' && r.tab === 'seasonal');
    check('…and the token leaves the URL', !r.url.includes('access_token'), r.url);
    await ctx.close();
  }
  {
    const { ctx, page } = await boot(b, PREFS, { url: '?repaired=123' });
    check('?repaired= is stripped after Repair app', !(await page.evaluate(() => location.search)));
    await ctx.close();
  }
  {
    const { ctx, page } = await boot(b, PREFS, { url: '?user=7001', settle: 2000 });
    const r = await page.evaluate(() => ({ url: location.search, title: document.getElementById('user-title').textContent,
      open: document.getElementById('user-overlay').classList.contains('visible') }));
    check('?user= without a name opens the profile and fills in its name', r.open && r.title === 'me' && !r.url, JSON.stringify(r));
    await ctx.close();
  }

  // ---------------------------------------------------------------- profile
  console.log('Profile');
  {
    // Profile open before the Viewer request returns.
    const { ctx, page } = await boot(b, { ...PREFS, user: null }, {
      settle: 0,
      wrap: async (route, q, v, next) => { if (q.includes('Viewer')) await new Promise((r) => setTimeout(r, 1500)); return next(); },
    });
    await page.evaluate(() => switchTab('profile'));
    const pending = await page.evaluate(() => document.getElementById('profile-card').innerText);
    check('a sign-in still on its way is not shown as Guest', !/Guest/.test(pending), JSON.stringify(pending));
    await wait(page, 2500);
    const r = await page.evaluate(() => ({ tiles: !!document.querySelector('#stats-body .stat-tiles'),
      fav: !document.getElementById('favourites-section').hidden,
      following: document.getElementById('hero-following-n')?.textContent }));
    check('statistics load when sign-in finishes with Profile open', r.tiles && r.fav, JSON.stringify(r));
    check('…and so do the follow counts', r.following === '13', r.following);
    await ctx.close();
  }
  {
    let down = true;
    const { ctx, page } = await boot(b, { ...PREFS, user: null }, {
      settle: 2500,
      wrap: (route, q, v, next) => (down && q.includes('Viewer')
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"errors":[{"message":"down","status":500}]}' })
        : next()),
    });
    await page.evaluate(() => switchTab('profile'));
    await page.waitForFunction(() => window.__anilogViewerFailed === true, null, { timeout: 15000 }).catch(() => {});
    await wait(page, 300);
    const text = await page.evaluate(() => document.getElementById('profile-card').innerText);
    check('AniList unreachable: Profile says so instead of "Guest"', /Couldn't reach AniList/.test(text) && !/Guest/.test(text), JSON.stringify(text));
    down = false;
    await page.click('#profile-retry-btn');
    await wait(page, 1500);
    const after = await page.evaluate(() => ({ name: document.querySelector('#profile-card .empty-title')?.textContent,
      tiles: !!document.querySelector('#stats-body .stat-tiles') }));
    check('…and Try again brings the profile and its statistics', after.name === 'me' && after.tiles, JSON.stringify(after));
    await ctx.close();
  }
  {
    const { ctx, page } = await boot(b, PREFS, {
      wrap: (route, q, v, next) => (q.includes('following(')
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"errors":[{"message":"no","status":500}]}' })
        : next()),
    });
    await page.evaluate(() => switchTab('profile'));
    await wait(page, 4000);
    const hero = await page.evaluate(() => document.getElementById('hero-following-n')?.textContent);
    check('failed follow counts show a dash, not a bare label', hero === '–', JSON.stringify(hero));
    await page.evaluate(() => openFollowList('following'));
    await wait(page, 4000);
    const r = await page.evaluate(() => ({ skel: document.querySelectorAll('#follow-list .skeleton').length,
      retry: !!document.querySelector('#follow-list .retry-btn'), text: document.getElementById('follow-list').innerText }));
    check('a failed Following list offers Retry, not endless skeletons', !r.skel && r.retry, JSON.stringify(r));
    await ctx.close();
  }

  console.log('Score chart');
  {
    const { ctx, page } = await boot(b, PREFS, { fake: { scoreFormat: 'POINT_5', scores: [{ score: 5, count: 4 }, { score: 1, count: 1 }] } });
    const cols = (html) => page.evaluate((h) => {
      const d = document.createElement('div'); d.innerHTML = h;
      return [...d.querySelectorAll('.stat-hist-col')].map((c) => parseFloat(c.querySelector('.stat-hist-bar').style.height));
    }, html);
    const hist = (scores, fmt) => page.evaluate(([s, f]) => renderStatHist(s, 'x', f), [scores, fmt]);
    const five = await cols(await hist([{ score: 5, count: 4 }, { score: 4, count: 2 }, { score: 1, count: 1 }], 'POINT_5'));
    check('5-star: five columns, five stars at the top end', five.length === 5 && five[4] === 100 && five[3] === 50, JSON.stringify(five));
    const three = await cols(await hist([{ score: 3, count: 2 }, { score: 1, count: 1 }], 'POINT_3'));
    check('3-point: three columns', three.length === 3 && three[2] === 100 && three[0] === 50, JSON.stringify(three));
    const hundred = await cols(await hist([{ score: 10, count: 1 }, { score: 95, count: 2 }], 'POINT_100'));
    check('100-point: a 10 is the lowest column, a 95 the highest', hundred.length === 10 && hundred[0] === 50 && hundred[9] === 100, JSON.stringify(hundred));
    const ten = await cols(await hist([{ score: 8, count: 1 }], 'POINT_10'));
    check('10-point unchanged', ten.length === 10 && ten[7] === 100);
    await page.evaluate(() => switchTab('profile'));
    await wait(page, 1500);
    const live = await page.evaluate(() => ({ n: document.querySelectorAll('#stats-body .stat-hist-col').length,
      axis: document.querySelector('#stats-body .stat-hist-axis')?.innerText }));
    check('Profile asks for the account\'s score format and charts by it', live.n === 5, JSON.stringify(live));
    await ctx.close();
  }

  // ---------------------------------------------------------------- settings
  console.log('Settings');
  {
    const { ctx, page, errors } = await boot(b);
    const t = await page.evaluate(() => {
      const ti = { english: 'Eng', romaji: 'Rom', userPreferred: 'Native script' };
      state.preferEnglish = false; const rom = pickTitle(ti);
      state.preferEnglish = true; const eng = pickTitle(ti);
      const fallback = pickTitle({ romaji: 'Rom', userPreferred: 'U' });
      return { rom, eng, fallback };
    });
    check('"Romaji" shows the romaji title, not the account preference', t.rom === 'Rom', t.rom);
    check('"English" shows English, falling back to romaji', t.eng === 'Eng' && t.fallback === 'Rom', JSON.stringify(t));

    // Nav and segmented controls expose their selected state.
    const current = () => page.evaluate(() => [...document.querySelectorAll('.nav-btn')].map((n) => n.getAttribute('aria-current')));
    if (NEW) {
      const atLaunch = await current();
      check('Home is the current tab at launch', await homeReady(page) && atLaunch.join() === 'page,,,,', JSON.stringify(atLaunch));
    }
    await page.evaluate(() => switchTab('search'));
    const nav = await current();
    // Second in Classic's bar; New has Home and Library before it.
    check('the selected tab carries aria-current="page" (and only it)',
      nav.filter((x) => x === 'page').length === 1 && nav[NEW ? 2 : 1] === 'page', JSON.stringify(nav));
    if (NEW) {
      // Friends lives under You: that tab stays current, and the switch at the
      // top says which side you're on.
      await page.evaluate(() => switchTab('profile'));
      await page.click('#tab-profile [data-you="social"]');
      await wait(page, 500);
      const friends = await current();
      const sides = await page.evaluate(() => ({ tab: state.activeTab,
        pressed: [...document.querySelectorAll('#tab-social [data-you]')].map((b) => `${b.dataset.you}:${b.getAttribute('aria-pressed')}`).join() }));
      check('Friends keeps You current, and the switch says Friends is picked',
        friends.join() === ',,,,page' && sides.tab === 'social' && sides.pressed === 'profile:false,social:true',
        JSON.stringify({ friends, ...sides }));
      await openLibrary(page);
      const chips = await page.evaluate(() => [...document.querySelectorAll('#lib-rail [data-status]')]
        .filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.status));
      check('the list picked in Library is pressed (and only it)', chips.join() === 'CURRENT', JSON.stringify(chips));
      await page.evaluate(() => switchTab('today'));
      await wait(page, 500);
      const queue = await page.evaluate(() => [...document.querySelectorAll('#today-body .queue-btn')].map((b) => b.getAttribute('aria-current')));
      check('Home\'s queue marks the show in front', queue.length > 1 && queue[0] === 'true' && queue.slice(1).every((x) => !x), JSON.stringify(queue));
    }
    await page.evaluate(() => switchTab('profile'));
    await page.click('#settings-btn');
    await wait(page, 500);
    await page.click('#density-seg [data-density="compact"]');
    const pressed = await page.evaluate(() => [...document.querySelectorAll('#density-seg .seg-btn')].map((x) => x.getAttribute('aria-pressed')));
    check('segmented buttons carry aria-pressed', JSON.stringify(pressed) === '["true","false","false"]', JSON.stringify(pressed));
    // New puts a switch over the two buttons, which stay in charge.
    const sw = '.seg[data-notif="like"] + [role="switch"]';
    const swOn = NEW && await page.getAttribute(sw, 'aria-checked');
    await page.click(NEW ? sw : '.seg[data-notif="like"] [data-on="false"]');
    if (NEW) check('a notification switch says on, then off', swOn === 'true' && await page.getAttribute(sw, 'aria-checked') === 'false', swOn);
    const notif = await page.evaluate(() => [...document.querySelectorAll('.seg[data-notif="like"] .seg-btn')].map((x) => x.getAttribute('aria-pressed')));
    check('…the notification toggles too', JSON.stringify(notif) === '["false","true"]', JSON.stringify(notif));

    // Copy & open GitHub secret: one toast, and the truth about the popup.
    const copy = async (opened) => {
      await page.evaluate((o) => {
        window.__opened = [];
        window.open = (u, t, f) => { window.__opened.push([u, t, f]); return o ? { opener: window } : null; };
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve() } });
        document.getElementById('toast-stack').innerHTML = '';
        setSetupCodesOpen(true);
        document.getElementById('token-reveal-wrap').hidden = false;
        document.getElementById('token-github-btn').click();
      }, opened);
      await wait(page, 300);
      return page.evaluate(() => ({ toasts: [...document.querySelectorAll('#toast-stack .toast')].map((x) => x.innerText),
        opened: window.__opened }));
    };
    const ok = await copy(true);
    check('Copy & open: one toast, no false "popup blocked"',
      ok.toasts.length === 1 && !/blocked/i.test(ok.toasts[0]) && /ANILIST_TOKEN$/.test(ok.opened[0][0]) && !ok.opened[0][2],
      JSON.stringify(ok));
    const blocked = await copy(false);
    check('…and a blocked tab is still one toast, saying so', blocked.toasts.length === 1 && /blocked/i.test(blocked.toasts[0]), JSON.stringify(blocked.toasts));
    check('no page errors', !errors.length, errors.join(' | '));
    await ctx.close();
  }

  console.log('Layers, focus and the keyboard');
  {
    const { ctx, page } = await boot(b);
    await page.evaluate(() => switchTab('profile'));
    await page.focus('#settings-btn');
    await page.keyboard.press('Enter');
    await wait(page, 500);
    const open = await page.evaluate(() => ({
      focus: document.activeElement?.matches('#settings-overlay .back-btn'),
      content: document.getElementById('content').inert,
      nav: document.querySelector('.bottombar').inert,
    }));
    check('opening Settings moves focus to its Back button', open.focus);
    check('…and the tab and the nav behind it are inert', open.content && open.nav, JSON.stringify(open));
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    check('Tab stays inside Settings', await page.evaluate(() => !!document.activeElement?.closest('#settings-overlay')));

    // The accent picker from the keyboard, opening on the chosen accent.
    await page.evaluate(() => { state.themeId = 'snow'; state.theme = 'light'; applyTheme(); updateThemeStripUI(); });
    await page.focus('#theme-picker-row');
    await page.keyboard.press('Enter');
    await wait(page, 400);
    const picker = await page.evaluate(() => {
      const list = document.getElementById('theme-list');
      const act = list.querySelector('.theme-option.active');
      const lr = list.getBoundingClientRect(), ar = act.getBoundingClientRect();
      const sw = getComputedStyle(act.querySelector('.theme-option-swatch')).backgroundColor;
      return { tag: act.tagName, pressed: act.getAttribute('aria-pressed'), inView: ar.top >= lr.top - 1 && ar.bottom <= lr.bottom + 1,
        focusInModal: !!document.activeElement?.closest('#theme-modal'), swatch: sw,
        settingsInert: document.getElementById('settings-overlay').inert };
    });
    check('accent options are buttons, the chosen one pressed and in view',
      picker.tag === 'BUTTON' && picker.pressed === 'true' && picker.inView, JSON.stringify(picker));
    check('the sheet takes focus; Settings under it is inert', picker.focusInModal && picker.settingsInert);
    const fit = await page.evaluate(() => {
      const list = document.getElementById('theme-list'), o = [...list.querySelectorAll('.theme-option')].map(e => e.getBoundingClientRect());
      return { n: o.length, scrolls: list.scrollHeight - list.clientHeight, small: Math.min(...o.map(r => Math.min(r.width, r.height))) };
    });
    check('every accent is in view at once, each a full tap target', fit.n === (NEW ? 44 : 24) && fit.scrolls <= 1 && fit.small >= 44, JSON.stringify(fit));
    check('Light shows the swatch the theme actually applies (Snow\'s lightColor; on New, a pale accent stays itself)',
      picker.swatch === (NEW ? 'rgb(168, 199, 250)' : 'rgb(59, 85, 119)'), picker.swatch);
    await page.focus('#theme-list .theme-option[data-theme-id="forest"]');
    await page.keyboard.press('Enter');
    await wait(page, 400);
    const picked = await page.evaluate(() => ({ id: state.themeId, open: document.getElementById('theme-modal').classList.contains('visible'),
      focus: document.activeElement?.id, inert: document.getElementById('settings-overlay').inert }));
    // New's sheet stays up to try another; Done closes it.
    if (NEW) {
      check('Enter picks an accent, and the sheet stays', picked.id === 'forest' && picked.open && picked.inert, JSON.stringify(picked));
      await page.focus('#accent-done');
      await page.keyboard.press('Enter');
      await wait(page, 400);
      Object.assign(picked, await page.evaluate(() => ({ open: document.getElementById('theme-modal').classList.contains('visible'),
        focus: document.activeElement?.id, inert: document.getElementById('settings-overlay').inert })));
    }
    check('an accent picked and the sheet closed: focus returns to the row', picked.id === 'forest' && !picked.open && picked.focus === 'theme-picker-row' && !picked.inert,
      JSON.stringify(picked));

    await page.keyboard.press('Escape');
    await wait(page, 500);
    const closed = await page.evaluate(() => ({ focus: document.activeElement?.id, content: document.getElementById('content').inert }));
    check('closing Settings returns focus to the gear and un-inerts the tab', closed.focus === 'settings-btn' && !closed.content, JSON.stringify(closed));

    // The lightbox gives focus back too.
    await page.evaluate(() => { const b = document.createElement('button'); b.id = 'opener'; document.getElementById('tab-profile').appendChild(b); b.focus(); openLightbox('data:image/gif;base64,R0lGODlhAQABAAAAACw='); });
    await wait(page, 300);
    const lb = await page.evaluate(() => document.activeElement?.id);
    await page.keyboard.press('Escape');
    await wait(page, 300);
    const back = await page.evaluate(() => document.activeElement?.id);
    check('the lightbox takes focus and returns it', lb === 'lightbox-close' && back === 'opener', `${lb} → ${back}`);

    // Reduced motion: re-tapping a tab jumps rather than animating.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    check('JS scrolling honours reduced motion', await page.evaluate(() => scrollBehavior()) === 'auto');
    await ctx.close();
  }

  console.log('Sign out');
  {
    const { ctx, page } = await boot(b);
    await page.evaluate(() => { switchTab('profile'); document.getElementById('settings-btn').click();
      pendingWrites.push({ query: 'mutation { SaveMediaListEntry(mediaId: 1) { id } }', variables: {}, ts: Date.now() }); });
    await wait(page, 400);
    let msg = '';
    page.once('dialog', (d) => { msg = d.message(); d.dismiss(); });
    await page.click('#signout-row');
    await wait(page, 400);
    check('Sign out with unsynced edits asks first', /1 change hasn't synced/.test(msg), msg);
    check('…and Cancel keeps you signed in', await page.evaluate(() => !!state.accessToken));
    await ctx.close();
  }

  console.log('Push re-link');
  {
    const init = () => {
      const sub = { endpoint: 'https://push.example/NEW', toJSON() { return { endpoint: this.endpoint, keys: {} }; } };
      const reg = { pushManager: { getSubscription: async () => sub } };
      if (navigator.serviceWorker) navigator.serviceWorker.getRegistration = async () => reg;
      localStorage.setItem('anilog-push-copied-endpoint', 'https://push.example/OLD');
    };
    const { ctx, page } = await boot(b, PREFS, { init });
    check('a subscription that changed while closed raises the re-link notice',
      await page.evaluate(() => !document.getElementById('push-relink-notice').hidden));
    await page.evaluate(() => { openSettings(); setSetupCodesOpen(true); });
    await wait(page, 300);
    await page.evaluate(async () => { await refreshSetupCodes(); document.getElementById('push-copy-btn').click(); });
    await wait(page, 300);
    const r = await page.evaluate(() => ({ hidden: document.getElementById('push-relink-notice').hidden,
      stored: localStorage.getItem('anilog-push-copied-endpoint') }));
    check('copying the new code retires it and remembers the endpoint', r.hidden && r.stored === 'https://push.example/NEW', JSON.stringify(r));
    await ctx.close();
  }
  {
    const { ctx, page } = await boot(b, PREFS, { url: '?relink=1' });
    const r = await page.evaluate(() => ({ url: location.search, settings: document.getElementById('settings-overlay').classList.contains('visible'),
      notice: !document.getElementById('push-relink-notice').hidden, tab: state.activeTab }));
    check('the re-link notification (?relink=1) opens Settings with the notice', r.settings && r.notice && r.tab === 'profile' && !r.url, JSON.stringify(r));
    await ctx.close();
  }

  // ---------------------------------------------------------------- update flow
  console.log('Service worker updates');
  {
    // A copy of the app on its own server, so the deploy can be changed.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anilog-sw-'));
    for (const f of ['index.html', 'sw.js', 'manifest.json', 'scripts', 'styles', 'assets']) {
      fs.cpSync(path.join(ROOT, f), path.join(dir, f), { recursive: true });
    }
    const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
    const srv = http.createServer((req, res) => {
      let p = path.join(dir, decodeURIComponent(req.url.split('?')[0]));
      if (p.endsWith('/')) p += 'index.html';
      fs.readFile(p, (e, d) => {
        if (e) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(d);
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${srv.address().port}`;
    const deploy = (version, { meta = version, marker } = {}) => {
      const sw = fs.readFileSync(path.join(dir, 'sw.js'), 'utf8').replace(/const VERSION = '[^']+'/, `const VERSION = '${version}'`);
      fs.writeFileSync(path.join(dir, 'sw.js'), sw);
      const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8')
        .replace(/<meta name="anilog-build" content="[^"]+">/, `<meta name="anilog-build" content="${meta}">`);
      fs.writeFileSync(path.join(dir, 'index.html'), html);
      if (marker) fs.appendFileSync(path.join(dir, 'scripts', 'app.js'), `\nwindow.__build = '${marker}';\n`);
    };
    deploy('anilog-vT1', { marker: 'one' });

    const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'allow' });
    const S = makeState();
    await ctx.route(/graphql\.anilist\.co/, handler(S));
    await ctx.addInitScript((p) => { if (!localStorage.getItem('anilog-prefs')) localStorage.setItem('anilog-prefs', JSON.stringify(p)); }, PREFS);
    const page = await ctx.newPage();
    await page.goto(origin + '/index.html');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
    await wait(page, 800);
    check('first install: controlled, no banner', await page.evaluate(() => document.getElementById('update-banner').hidden && window.__build === 'one'));

    // A navigation doesn't write the deploy's new HTML into the running build's cache.
    fs.writeFileSync(path.join(dir, 'index.html'),
      fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace('<title>AniLog</title>', '<title>AniLog NEXT</title>'));
    await page.reload(); await wait(page, 600); await page.reload(); await wait(page, 600);
    const cachedTitle = await page.evaluate(async () => {
      const c = await caches.open('anilog-vT1');
      return ((await (await c.match('./index.html')).text()).match(/<title>([^<]*)/) || [])[1];
    });
    check('navigations leave the build\'s cached HTML alone', cachedTitle === 'AniLog', cachedTitle);

    // A deploy whose HTML names another build never installs.
    deploy('anilog-vT2', { meta: 'anilog-vT1' });
    await page.evaluate(() => checkForUpdate());
    await page.waitForFunction(() => !document.getElementById('update-check-btn').disabled, null, { timeout: 70000 });
    const bad = await page.evaluate(async () => ({ banner: !document.getElementById('update-banner').hidden,
      status: document.getElementById('update-status').textContent, keys: await caches.keys() }));
    check('a deploy with mismatched HTML is refused, and no banner promises it',
      !bad.banner && /didn’t finish/.test(bad.status) && !bad.keys.includes('anilog-vT2'), JSON.stringify(bad));

    // A real update: banner only once the new worker controls the page.
    deploy('anilog-vT3', { marker: 'three' });
    await page.evaluate(() => {
      window.__log = [];
      const before = navigator.serviceWorker.controller;
      // Which worker controls the page at the moment the banner appears.
      new MutationObserver(() => {
        if (!document.getElementById('update-banner').hidden) {
          window.__log.push(navigator.serviceWorker.controller !== before ? 'banner after takeover' : 'banner too early');
        }
      }).observe(document.getElementById('update-banner'), { attributes: true });
      checkForUpdate();
    });
    await page.waitForFunction(() => window.__log.length, null, { timeout: 30000 }).catch(() => {});
    const log = await page.evaluate(() => ({ log: window.__log, status: document.getElementById('update-status').textContent,
      version: document.querySelector('#update-status')?.previousElementSibling?.textContent }));
    check('the banner comes after the new worker takes control', log.log[0] === 'banner after takeover', JSON.stringify(log.log));
    check('…the status says so, and the version number stays put', /reload to apply/.test(log.status) && /^v\d/.test(log.version), JSON.stringify(log));
    await page.click('#update-banner-dismiss');
    await page.evaluate(() => checkForUpdate());
    check('a dismissed banner comes back while the update is pending', await page.evaluate(() => !document.getElementById('update-banner').hidden));
    await page.click('#update-banner-reload');
    await page.waitForLoadState('load');
    await wait(page, 800);
    const after = await page.evaluate(async () => ({ build: window.__build, keys: await caches.keys(),
      banner: !document.getElementById('update-banner').hidden }));
    check('one Reload runs the new build, from its own cache only',
      after.build === 'three' && JSON.stringify(after.keys) === '["anilog-vT3"]' && !after.banner, JSON.stringify(after));

    // Repair app refills the cache, then strips its cache-buster.
    await page.evaluate(() => repairApp());
    await page.waitForLoadState('load');
    await wait(page, 1000);
    const repaired = await page.evaluate(async () => {
      const c = await caches.open('anilog-vT3');
      return { url: location.search, n: (await c.keys()).length, manifest: !!(await c.match('./manifest.json')),
        badge: !!(await c.match('./assets/icons/badge-96.png')) };
    });
    check('Repair app leaves a full cache and a clean URL',
      !repaired.url && repaired.manifest && repaired.badge && repaired.n >= 20, JSON.stringify(repaired));

    await ctx.close();
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
