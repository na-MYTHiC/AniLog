// The New UI (scripts/new.js, styles/new.css) and the Classic / New switch.
//  - the build is current and shipped offline; New's rules can't reach Classic
//  - New is the default; the switch works both ways, is saved, and is in place
//    before the first paint; Classic has none of New's page
//  - Home: what's waiting, one tap to log it, Undo, finishing and rating
//  - Library: lists, posters and rows, the filter, + on a poster
//  - the show page's episodes; Friends under You; Back; guest; phones, themes
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const F = require('./anilist-fake');
const BASE = process.env.ANILOG_BASE || 'http://localhost:8099';
const root = path.join(__dirname, '..');
let fail = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '  ok  ' : ' FAIL '} ${n}${ok ? '' : `  ${x}`}`); if (!ok) fail++; };
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// Waiting: 1000 (1 behind, ep 8 of 12), 1001 (3 behind), 1002 (finale, no
// countdown). Caught up: 1003. Planned: 1004. Finished: 1005.
function world() {
  const S = F.makeState(); S.entries.clear();
  [['CURRENT', 7], ['CURRENT', 5], ['CURRENT', 11], ['CURRENT', 8], ['PLANNING', 0], ['COMPLETED', 12]]
    .forEach(([status, progress], i) => S.entries.set(1000 + i, { id: 500 + i, status, score: 0, progress }));
  const h = F.handler(S);
  const fix = (o) => {
    if (!o || typeof o !== 'object') return o;
    for (const k in o) fix(o[k]);
    if (o.id === 1002 && o.title) { o.nextAiringEpisode = null; o.status = 'FINISHED'; }
    return o;
  };
  const route = (r) => h({ request: () => r.request(), continue: () => r.continue(),
    fulfill: (o) => r.fulfill({ ...o, body: JSON.stringify(fix(JSON.parse(o.body))) }) });
  return { S, route };
}

(async () => {
  const src = read('styles/new.src.css');
  check('styles/new.css matches its source (run tools/build-new.sh)', read('styles/new.css')
    === '/* GENERATED from styles/new.src.css by tools/build-new.sh — edit the source. */\n' + src.replace(/\$N/g, ':root[data-ui="new"]'));
  const sw = read('sw.js');
  const critical = eval(`[${sw.split('const SHELL = [')[1].split('];')[0]}]`).slice(0, +sw.match(/SHELL\.slice\(0, (\d+)\)/)[1]);
  check('New is in the offline shell', ['./styles/new.css', './scripts/new.js', './manifest.json'].every((f) => critical.includes(f)));

  const b = await chromium.launch();
  const open = async (prefs = {}, vp = { width: 390, height: 844 }) => {
    const c = await b.newContext({ viewport: vp, serviceWorkers: 'block' });
    const p = await c.newPage(); const w = world(); const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.addInitScript((x) => { if (!localStorage.getItem('anilog-prefs')) localStorage.setItem('anilog-prefs', JSON.stringify(x)); },
      { accessToken: 'TOK', ...prefs });
    await p.route('**/*', w.route);
    await p.goto(BASE + '/index.html');
    return { c, p, S: w.S, errs };
  };
  const E = (p, f, a) => p.evaluate(f, a);

  // Every selector in new.css is scoped, so Classic can't be touched by it.
  {
    const { p, c } = await open({ ui: 'classic' });
    await p.waitForSelector('#my-list-grid .list-row');
    check('Classic opens on My List, with its own nav and none of New',
      await E(p, () => document.documentElement.dataset.ui === 'classic' && state.activeTab === 'home'
        && !document.querySelector('#tab-today, #lib-tools, #genre-rail, .you-switch, .poster-plus')
        && [...document.querySelectorAll('.nav-btn span')].map((s) => s.textContent).join() === 'List,Search,Seasonal,Social,Profile'),
      await E(p, () => [...document.querySelectorAll('.nav-btn span')].map((s) => s.textContent).join()));
    const loose = await E(p, () => {
      const bad = [];
      const walk = (rules) => { for (const r of rules) { if (r.cssRules?.length && !r.selectorText) walk(r.cssRules);
        else if (r.selectorText) r.selectorText.split(/,(?![^(]*\))/).forEach((s) => { if (!s.trim().startsWith(':root[data-ui="new"]')) bad.push(s); }); } };
      walk([...document.styleSheets].find((s) => s.href?.endsWith('new.css')).cssRules);
      return bad.filter((s) => !/^(from|to|\d)/.test(s.trim()));
    });
    check('every rule in new.css is scoped to New', loose.length === 0, loose.slice(0, 3).join(' | '));
    await E(p, () => openSettings());
    check('the switch shows Classic', await E(p, () => document.querySelector('#ui-seg .active').dataset.ui === 'classic'));
    await Promise.all([p.waitForNavigation(), p.click('#ui-seg [data-ui="new"]')]);
    await p.waitForSelector('#settings-overlay.visible');
    check('switching to New: saved, and back in Settings', await E(p, () => state.ui === 'new' && !!document.getElementById('tab-today')
      && JSON.parse(localStorage.getItem('anilog-prefs')).ui === 'new'));
    await Promise.all([p.waitForNavigation(), p.click('#ui-seg [data-ui="classic"]')]);
    await p.waitForSelector('#settings-overlay.visible');
    check('and back to Classic', await E(p, () => state.ui === 'classic' && !document.getElementById('tab-today')));
    await c.close();
  }

  // Home
  {
    const { p, c, S, errs } = await open();
    await p.waitForSelector('.deck-card[data-media-id]');
    check('New is the default and opens on Home', await E(p, () => state.activeTab === 'today' && document.querySelector('.nav-btn.active').dataset.tab === 'today'));
    const ids = await E(p, () => [...document.querySelectorAll('.deck-card')].map((x) => +x.dataset.mediaId).sort());
    check('the deck is only what has an episode out', ids.join() === '1000,1001,1002', ids.join());
    const card = (id) => `.deck-card[data-media-id="${id}"]`;
    check('it names the next episode and how many wait', /Episode\s*6\s*3 ready/.test(await p.locator(card(1001)).innerText()), await p.locator(card(1001)).innerText());
    await p.click(`${card(1001)} .deck-watched`);
    check('one tap moves the number at once', await p.locator(`${card(1001)} .deck-ep strong`).innerText() === '7');
    await p.waitForTimeout(300);
    check('and it is saved', S.entries.get(1001).progress === 6);
    await p.click('.toast.is-log .toast-action'); await p.waitForTimeout(300);
    check('Undo takes it back, on AniList too', S.entries.get(1001).progress === 5 && await p.locator(`${card(1001)} .deck-ep strong`).innerText() === '6');
    await p.click(`${card(1000)} .deck-watched`); await p.waitForTimeout(300);
    check('the last one waiting: caught up, still in place', /Caught up/.test(await p.locator(card(1000)).innerText()) && await p.locator(`${card(1000)} .deck-watched`).count() === 0);
    await p.click(`${card(1002)} .deck-watched`); await p.waitForTimeout(300);
    check('finishing a show completes it and asks for a score', S.entries.get(1002).status === 'COMPLETED' && await p.locator(`${card(1002)} [data-rate]`).count() === 10);
    await p.click(`${card(1002)} [data-rate="9"]`); await p.waitForTimeout(300);
    check('the score is saved', S.entries.get(1002).score === 9 && /You gave it 9/.test(await p.locator(card(1002)).innerText()));
    check('Coming up lists what airs next', await p.locator('.coming-row').count() >= 2);
    check('plans offer what is planned', await E(p, () => [...document.querySelectorAll('#today-plan .card')].map((x) => x.dataset.mediaId).join()) === '1004');
    await E(p, () => switchTab('home')); await E(p, () => switchTab('today')); await p.waitForTimeout(400);
    check('a new visit drops what you finished', await E(p, () => [...document.querySelectorAll('.deck-card')].map((x) => x.dataset.mediaId).join()) === '1001');
    // Library
    await E(p, () => switchTab('home')); await p.waitForSelector('#my-list-grid .list-card');
    check('Library opens as posters, lists in a row', await p.locator('#my-list-grid .list-card').count() === 3 && await p.locator('#lib-rail .chip').count() >= 6);
    await p.click('.list-card[data-media-id="1001"] .poster-plus'); await p.waitForTimeout(300);
    check('+ on a poster logs without opening the show', S.entries.get(1001).progress === 6 && await E(p, () => !document.querySelector('.overlay.visible')));
    await p.fill('#lib-find', 'anime 3');
    check('the filter narrows the list', await p.locator('#my-list-grid .list-card:visible').count() === 1);
    await p.fill('#lib-find', 'zzz');
    check('and says when nothing matches', await p.locator('#lib-none').isVisible());
    await p.click('#lib-rail [data-status="COMPLETED"]'); await p.waitForTimeout(400);
    check('another list, filter cleared', await p.locator('#my-list-grid .list-card:visible').count() === 2 && await p.inputValue('#lib-find') === '');
    await p.click('#lib-view-btn'); await p.waitForTimeout(300);
    check('the same list as rows', await p.locator('#my-list-grid .list-row').count() === 2);
    // Show page
    await E(p, () => openMedia(1003)); await p.waitForSelector('.eps .ep');
    check('episodes: watched, and not out yet', await E(p, () => document.querySelectorAll('.ep.is-seen').length === 8 && document.querySelector('.ep[data-ep="9"]').disabled));
    await p.click('.ep[data-ep="3"]'); await p.waitForTimeout(400);
    check('tapping an episode sets where you are', S.entries.get(1003).progress === 3 && await p.locator('.ep.is-seen').count() === 3);
    await E(p, () => [...document.querySelectorAll('.toast-action')].pop().click()); await p.waitForTimeout(400);
    check('with Undo', S.entries.get(1003).progress === 8);
    await E(p, () => { closeAllPages(); openMedia(1004); }); await p.waitForSelector('.ep[data-ep="1"]:not(:disabled)'); await p.waitForTimeout(300);
    await p.click('.ep[data-ep="1"]'); await p.waitForTimeout(400);
    check('an episode of a planned show starts it', S.entries.get(1004).status === 'CURRENT' && S.entries.get(1004).progress === 1);
    await E(p, () => closeAllPages());
    // You, Back
    await p.click('.nav-btn[data-tab="profile"]'); await p.click('#tab-profile [data-you="social"]');
    check('Friends sits under You', await E(p, () => state.activeTab === 'social' && document.querySelector('.nav-btn.active').dataset.tab === 'profile'));
    await E(p, () => handleBack());
    check('Back goes to Home', await E(p, () => state.activeTab === 'today'));
    check('no script errors', errs.length === 0, errs.join(' | '));
    await c.close();
  }

  // Text and colours from AniList are data, whatever is in them
  {
    const c = await b.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const p = await c.newPage(); const S = F.makeState(); const h = F.handler(S);
    let down = false;
    const evil = (o) => { if (!o || typeof o !== 'object') return o; for (const k in o) evil(o[k]);
      if (o.coverImage && o.title) { const x = `"><img src=x onerror="window.__pwned=1">'`; o.title = { userPreferred: x, english: x, romaji: x };
        o.coverImage = { large: 'x" onerror="window.__pwned=1', extraLarge: 'javascript:window.__pwned=1', color: 'red;background:url(https://evil.example/x)' }; }
      return o; };
    await p.addInitScript(() => { if (!localStorage.getItem('anilog-prefs')) localStorage.setItem('anilog-prefs', JSON.stringify({ accessToken: 'TOK' })); });
    await p.route('**/*', (r) => {
      if (down && !r.request().url().includes('//localhost:') && (r.request().postData() || '').includes('MediaListCollection')) return r.fulfill({ status: 404, body: 'x' });
      return h({ request: () => r.request(), continue: () => r.continue(), fulfill: (o) => r.fulfill({ ...o, body: JSON.stringify(evil(JSON.parse(o.body))) }) });
    });
    await p.goto(BASE + '/index.html'); await p.waitForSelector('.deck-card[data-media-id]'); await p.waitForTimeout(500);
    const clean = () => E(p, () => !window.__pwned && !document.querySelector('.tab.active [onerror]:not(.card-image img), .tab.active img[src="x"]')
      && ![...document.querySelectorAll('.tab.active [style]')].some((x) => /evil/.test(x.getAttribute('style'))) && !/evil|url/.test(document.documentElement.getAttribute('style') || ''));
    check('hostile titles, covers and colours stay text: Home', await clean());
    await E(p, () => switchTab('home')); await p.waitForSelector('#my-list-grid .list-card');
    check('hostile titles, covers and colours stay text: Library', await clean());
    check('someone else’s poster has nothing to log', await E(p, () => !/poster-plus|is-you| ready/.test(renderListCard({ status: 'CURRENT', progress: 1, score: 8, media: { id: 5, title: {}, episodes: 12, status: 'FINISHED' } }))));
    // AniList down: what's on screen stays; with nothing to show, say so and offer a retry.
    down = true;
    await E(p, () => switchTab('today')); await E(p, () => loadToday({ fresh: true }));
    check('a failed refresh keeps the deck', await p.locator('.deck-card[data-media-id]').count() > 0);
    await E(p, () => { window.addEventListener('pagehide', () => localStorage.removeItem('anilog-cache-v1')); localStorage.removeItem('anilog-cache-v1'); });
    await p.reload(); await E(p, () => { Object.keys(cache).forEach((k) => delete cache[k]); });
    await p.waitForSelector('#today-body .retry-btn', { timeout: 15000 }).catch(() => {});
    check('nothing to show: says so, with a way to try again', await p.locator('#today-body .retry-btn').count() === 1, await p.locator('#today-body').innerText());
    down = false;
    await p.click('#today-body .retry-btn').catch(() => {}); await p.waitForSelector('.deck-card[data-media-id]', { timeout: 8000 }).catch(() => {});
    check('and trying again works', await p.locator('.deck-card[data-media-id]').count() > 0);
    await c.close();
  }

  // Guest
  {
    const { p, c, errs } = await open({ accessToken: null });
    await p.waitForSelector('.welcome [data-signin]');
    check('signed out: Home explains itself and offers a way in', await p.locator('.welcome .btn-primary').isVisible() && await p.locator('.deck').count() === 0);
    await E(p, () => switchTab('home'));
    check('signed out: Library has one title and no tools', await p.locator('#tab-home .list-bar-title:visible').count() === 1 && !await p.locator('#lib-tools').isVisible());
    check('guest: no script errors', errs.length === 0, errs.join(' | '));
    await c.close();
  }

  // Sizes, themes, densities
  const lum = `(c)=>{const v=c.match(/[\\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=.03928?x/12.92:((x+.055)/1.055)**2.4});return .2126*v[0]+.7152*v[1]+.0722*v[2]}`;
  await Promise.all([['dark', 'comfortable', 360, 740], ['light', 'compact', 390, 844], ['amoled', 'spacious', 820, 1180], ['light', 'comfortable', 1440, 900]].map(async ([theme, density, width, height]) => {
    const { p, c, errs } = await open({ theme, density }, { width, height });
    await p.waitForSelector('.deck-card[data-media-id]');
    const name = `${theme} ${density} ${width}`;
    const over = [];
    for (const t of ['today', 'home', 'search', 'seasonal', 'profile', 'social']) {
      await E(p, (x) => switchTab(x), t); await p.waitForTimeout(500);
      const r = await E(p, (id) => {
        const el = document.getElementById('content');
        const tabEl = document.getElementById(`tab-${id}`);
        const small = [...tabEl.querySelectorAll('button')].filter((x) => x.offsetParent && x.checkVisibility()).map((x) => [x, x.getBoundingClientRect()])
          .filter(([, q]) => q.width && (q.height < 35.5 || q.width < 31)).map(([x]) => x.id || x.className);
        return { wide: el.scrollWidth - el.clientWidth, y: Math.round(tabEl.querySelector('.list-bar-title:not([hidden])').getBoundingClientRect().top), small };
      }, t);
      if (r.wide > 0) over.push(`${t}+${r.wide}`);
      if (r.small.length) over.push(`${t} small: ${r.small.slice(0, 3)}`);
    }
    check(`${name}: nothing too wide, every button big enough`, over.length === 0, over.join(' | '));
    const low = await E(p, (l) => {
      const L = eval(l); const bg = L(getComputedStyle(document.body).backgroundColor);
      const cs = getComputedStyle(document.documentElement);
      const probe = document.createElement('i'); document.body.append(probe);
      return ['--text', '--text-dim', '--text-faint', '--accent-text'].filter((k) => { probe.style.color = cs.getPropertyValue(k); const a = L(getComputedStyle(probe).color);
        return (Math.max(a, bg) + .05) / (Math.min(a, bg) + .05) < 4.5; });
    }, lum);
    check(`${name}: text reads against the page`, low.length === 0, low.join());
    check(`${name}: no script errors`, errs.length === 0, errs.join(' | '));
    await c.close();
  }));

  await b.close();
  console.log(fail ? `\n${fail} FAILED` : '\nall passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
