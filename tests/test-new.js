// The New UI (scripts/new.js, styles/new.css) and the Classic / New switch.
//  - the build is current and shipped offline; New's rules can't reach Classic
//  - New is the default; the switch works both ways, is saved, and is in place
//    before the first paint; Classic has none of New's page
//  - Home: what's waiting, one tap to log it, Undo, finishing and rating
//  - Library: lists, posters and rows, the filter, + on a poster
//  - watch links, + to Planning, Next, the travelling cover, launch shortcuts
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
    if (o.id === 1010 && o.title) { o.episodes = null; o.status = 'RELEASING'; o.nextAiringEpisode = { airingAt: Math.floor(Date.now() / 1000) + 9e4, episode: 1157, timeUntilAiring: 9e4 }; }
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
    const twice = async (sel) => { await p.locator(sel).scrollIntoViewIfNeeded(); await p.waitForTimeout(300); const r = await p.locator(sel).boundingBox();
      for (let i = 0; i < 3; i++) { await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2); await p.waitForTimeout(200); } };
    await twice(`${card(1000)} .deck-watched`);
    check('a tap too many doesn’t open the show', await E(p, () => !document.querySelector('.overlay.visible')) && S.entries.get(1000).progress === 8);
    check('the last one waiting: caught up, still in place', /Caught up/.test(await p.locator(card(1000)).innerText()) && await p.locator(`${card(1000)} .deck-watched`).count() === 0);
    await twice(`${card(1002)} .deck-watched`);
    check('or score it', !S.entries.get(1002).score);
    await p.waitForTimeout(800);
    check('finishing a show completes it and asks for a score', S.entries.get(1002).status === 'COMPLETED' && await p.locator(`${card(1002)} [data-rate]`).count() === 10);
    await p.click(`${card(1002)} [data-rate="9"]`); await p.waitForTimeout(300);
    check('the score is saved', S.entries.get(1002).score === 9 && /You gave it 9/.test(await p.locator(card(1002)).innerText()));
    check('Coming up lists what airs next', await p.locator('.coming-row').count() >= 2);
    check('plans offer what is planned', await E(p, () => [...document.querySelectorAll('#today-plan .card')].map((x) => x.dataset.mediaId).join()) === '1004');
    await E(p, () => switchTab('home')); await E(p, () => switchTab('today')); await p.waitForTimeout(400);
    check('a new visit drops what you finished', await E(p, () => [...document.querySelectorAll('.deck-card')].map((x) => x.dataset.mediaId).join()) === '1001');
    check('Home says when changes are waiting to sync', await E(p, () => {
      pendingWrites.push({}); updatePendingUI();
      const said = document.getElementById('today-pending').checkVisibility() && /1 change waiting/.test(document.getElementById('today-pending').textContent);
      pendingWrites.pop(); updatePendingUI();
      return said && document.getElementById('today-pending').hidden;
    }));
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

  // Every other screen
  {
    const { p, S, c, errs } = await open();
    await p.waitForSelector('.deck-card[data-media-id]');
    const undo = async () => { await E(p, () => [...document.querySelectorAll('#toast-stack .is-log .toast-action')].pop().click()); await p.waitForTimeout(400); };
    // Show page: +1 by its number, with Undo, and only for what's out
    await E(p, () => openMedia(1001)); await p.waitForSelector('#detail-body #detail-plus-btn');
    check('+1 says which episode', (await p.locator('#detail-plus-btn').innerText()).trim() === 'Ep 6', await p.locator('#detail-plus-btn').innerText());
    await p.click('#detail-plus-btn'); await p.waitForTimeout(400);
    check('and logs it', S.entries.get(1001).progress === 6 && (await p.locator('#detail-plus-btn').innerText()).trim() === 'Ep 7');
    await undo(); check('with Undo', S.entries.get(1001).progress === 5);
    await E(p, () => { closeAllPages(); openMedia(1003); }); await p.waitForSelector('.eps .ep'); await p.waitForTimeout(300);
    check('caught up: nothing to add', await p.locator('#detail-plus-btn').count() === 0);
    await E(p, () => { closeAllPages(); openMedia(1002); }); await p.waitForSelector('#detail-plus-btn'); await p.waitForTimeout(300);
    await p.click('#detail-plus-btn'); await p.waitForTimeout(400);
    check('the last one finishes the show', S.entries.get(1002).status === 'COMPLETED');
    await undo(); check('and Undo puts back the status too', S.entries.get(1002).status === 'CURRENT' && S.entries.get(1002).progress === 11, JSON.stringify(S.entries.get(1002)));
    // A long show, a hundred at a time
    S.entries.set(1010, { id: 510, status: 'CURRENT', score: 0, progress: 1120 });
    await E(p, () => { closeAllPages(); openMedia(1010); }); await p.waitForSelector('.ep-range'); await p.waitForTimeout(400);
    check('a long show opens on the hundred you’re in', await E(p, () => document.querySelector('.ep-range[aria-pressed="true"]').dataset.block === '11' && !!document.querySelector('.ep[data-ep="1121"].is-next') && document.querySelectorAll('.ep').length === 56));
    await p.click('.ep-range[data-block="0"]');
    check('any other hundred is a tap away, and changes nothing', await E(p, () => document.querySelectorAll('.ep').length === 100 && !!document.querySelector('.ep[data-ep="1"]')) && S.entries.get(1010).progress === 1120);
    // The edit sheet: one tap for a score
    await p.click('#detail-list-btn'); await p.waitForSelector('#edit-score');
    await p.click('#edit-score [data-score="8"]');
    check('a score is one tap', await E(p, () => editingScore === 8 && document.querySelector('#edit-score .active').textContent === '8'));
    await p.click('#edit-score [data-score="8"]');
    check('and one to take off', await E(p, () => editingScore === 0 && !document.querySelector('#edit-score .active')));
    await E(p, () => { editingEntry = { ...editingEntry, score: 9.5 }; editingScore = 10; scorePicked = false; syncScoreStepper(); });
    check('a decimal score is shown as it is', await p.locator('#list-edit-score').innerText() === '9.5' && await p.locator('#edit-score .active').count() === 0);
    await p.click('#edit-score [data-score="10"]'); await p.click('#list-edit-save-btn'); await p.waitForTimeout(500);
    check('and can be rounded up on purpose', S.entries.get(1010).score === 10, JSON.stringify(S.entries.get(1010)));
    await E(p, () => { closeListEditSheet(); closeAllPages(); });
    // Library rows
    await E(p, () => { state.libView = 'list'; switchTab('home'); }); await p.waitForSelector('#my-list-grid .row-plus');
    check('Classic’s list settings don’t follow you here', await E(p, () => {
      const was = [state.listTint, state.listStyle];
      state.listTint = true; state.listStyle = 'cards';
      const cls = myListClass(false);
      [state.listTint, state.listStyle] = was;
      return !/tint|cards/.test(cls);
    }));
    const was = S.entries.get(1001).progress;
    await p.click('#my-list-grid .list-row-wrap[data-media-id="1001"] .row-plus'); await p.waitForTimeout(500);
    const went = S.entries.get(1001).progress === was + 1;
    await undo(); check('a row’s + has Undo too', went && S.entries.get(1001).progress === was);
    check('show page and sheet: no script errors', errs.length === 0, errs.join(' | '));
    await c.close();
  }
  {
    const { p, S, c, errs } = await open();   // a fresh minute of requests
    await p.waitForSelector('.deck-card[data-media-id]');
    // Undo undoes what it says, or isn't there
    const stale = () => E(p, () => document.querySelectorAll('#toast-stack .is-log').length);
    await E(p, () => { state.libView = 'list'; switchTab('home'); }); await p.waitForSelector('#my-list-grid .row-plus');
    const row = p.locator('#my-list-grid .list-row-wrap[data-media-id="1001"]');
    await row.locator('.row-plus').click(); await p.waitForTimeout(400);
    await row.locator('.list-row').press('ArrowLeft'); await p.waitForTimeout(400);
    check('taking the +1 back by hand takes its Undo away', await stale() === 0 && S.entries.get(1001).progress === 5);
    await p.route('**/*', (r) => ((r.request().postData() || '').includes('SaveMediaListEntry')
      ? r.fulfill({ status: 400, contentType: 'application/json', body: '{"errors":[{"message":"no","status":400}]}' }) : r.fallback()));
    await row.locator('.row-plus').click(); await p.waitForTimeout(700);
    check('a +1 that failed offers no Undo', await stale() === 0 && S.entries.get(1001).progress === 5);
    check('episodes you’ve watched count as out; unreleased shows have none', await E(p, () => {
      const el = document.createElement('div');
      el.innerHTML = episodeStripHtml({ status: 'RELEASING', episodes: null, mediaListEntry: { progress: 30, status: 'CURRENT' } });
      return el.querySelectorAll('.ep:not(:disabled)').length === 30 && newDetailPlus({ status: 'NOT_YET_RELEASED', mediaListEntry: { progress: 0 } }, true) === '';
    }));
    // Airing: seven days
    await E(p, () => { state.seasonalView = 'schedule'; switchTab('seasonal'); }); await p.waitForSelector('.day-cell');
    check('the week is seven days, one of them today', await E(p, () => document.querySelectorAll('.day-cell').length === 7 && document.querySelectorAll('.day-chip.active').length === 1));
    // You
    await E(p, () => switchTab('profile')); await p.waitForSelector('.stat-legend-row');
    await p.locator('#stats-body [data-list-status="COMPLETED"]').click(); await p.waitForTimeout(500);
    check('a status in your numbers opens that list', await E(p, () => state.activeTab === 'home' && state.listStatus === 'COMPLETED' && document.querySelector('#lib-rail .active').dataset.status === 'COMPLETED'));
    // Settings
    await E(p, () => openSettings());
    const sw = p.locator('.switch[aria-label="New episode aired"]');
    const on = await sw.getAttribute('aria-checked'); await sw.click();
    check('On / Off is a switch, and saves', on === 'true' && await sw.getAttribute('aria-checked') === 'false'
      && await E(p, () => document.querySelector('[data-notif="episode"] [data-on="false"]').classList.contains('active')));
    // Notifications by day
    check('notifications go under their day', await E(p, () => {
      const now = Math.floor(Date.now() / 1000);
      const el = document.createElement('div');
      el.innerHTML = notifDaysHtml([0, 9 * 86400].map((ago, i) => ({ __typename: 'AiringNotification', id: i, episode: 4, createdAt: now - ago, media: { id: 1, title: { english: '<b>x</b>' }, coverImage: {} } })));
      return [...el.querySelectorAll('h3')].map((x) => x.textContent).join() === 'Today,Earlier' && !el.querySelector('b') && /Episode 4 is out/.test(el.textContent);
    }));
    // Someone else: their list or their numbers
    await E(p, () => { closeAllPages(); openUser(7001, 'x'); }); await p.waitForSelector('#user-list-rows .list-card, #user-list-rows .list-row'); await p.waitForTimeout(300);
    const list = !await p.locator('#ustats-section').isVisible();
    await p.click('[data-user-show="stats"]');
    check('a person’s page: list, then numbers', list && await p.locator('#ustats-section').isVisible() && !await p.locator('#user-list-rows').isVisible());
    await p.locator('#ustats-body [data-list-status]').last().click(); await p.waitForTimeout(400);
    check('their status opens their list, not yours', await E(p, () => document.getElementById('user-body').dataset.show === 'list' && userProfileState.status === 'COMPLETED' && document.getElementById('user-overlay').classList.contains('visible')),
      await E(p, () => [document.getElementById('user-body').dataset.show, userProfileState.status, state.activeTab].join()));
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

  // Density moves the spacing, and the edit sheet fits the smallest phone
  const sizes = {};
  await Promise.all([['compact', 360, 640], ['spacious', 430, 932], ['comfortable', 320, 568], ['compact', 320, 568], ['spacious', 320, 568]].map(async ([density, width, height]) => {
    const { p, c, errs } = await open({ density }, { width, height });
    await p.waitForSelector('.coming-art');
    if (width > 320 || density === 'comfortable') sizes[density] = await E(p, () => [document.querySelector('.coming-art').getBoundingClientRect().height,
      document.querySelector('.coming-row').getBoundingClientRect().height, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--h2'))]);
    await E(p, () => document.querySelector('.deck-card [data-edit]').click());
    await p.waitForTimeout(600);
    const r = await E(p, () => {
      const m = document.querySelector('#list-edit-modal .modal'); const q = m.getBoundingClientRect();
      m.scrollTop = m.scrollHeight;
      const last = [...m.querySelectorAll('.modal-actions button')].filter((x) => x.offsetParent);
      return { top: q.top, wide: m.scrollWidth - m.clientWidth, end: Math.max(...last.map((x) => x.getBoundingClientRect().bottom)), h: innerHeight, tall: last.filter((x) => x.scrollWidth > x.clientWidth + 1).length };
    });
    check(`${density} ${width}x${height}: the edit sheet can be read top to bottom`, r.top >= 0 && r.wide <= 0 && r.end <= r.h && !r.tall, JSON.stringify(r));
    check(`${density} ${width}x${height}: no script errors`, errs.length === 0, errs.join(' | '));
    await c.close();
  }));
  // Side by side on one phone: a real step between the three, on every kind of screen.
  const at = {};
  await Promise.all(['compact', 'comfortable', 'spacious'].map(async (density) => {
    const { p, c } = await open({ density }, { width: 393, height: 852 });
    await p.waitForSelector('.coming-art');
    const h = (sel) => E(p, (x) => document.querySelector(x).getBoundingClientRect().height, sel);
    const out = { deck: await h('.deck-card'), row: await h('.coming-row'), watched: await h('.deck-watched') };
    out.cols = await E(p, () => +getComputedStyle(document.documentElement).getPropertyValue('--grid-cols'));
    await E(p, () => openMedia(1000)); await p.waitForSelector('#detail-body .detail-cover');
    out.cover = await h('#detail-body .detail-cover');
    at[density] = out; await c.close();
  }));
  check('each density is a clear step from the next', ['deck', 'row', 'watched', 'cover'].every((k) =>
    at.compact[k] <= at.comfortable[k] * 0.93 && at.comfortable[k] <= at.spacious[k] * 0.93)
    && at.compact.cols === 4 && at.comfortable.cols === 3 && at.spacious.cols === 2, JSON.stringify(at));
  check('Compact is tighter than Cozy, and Spacious roomier', [0, 1, 2].every((i) => sizes.compact[i] <= sizes.comfortable[i] && sizes.comfortable[i] < sizes.spacious[i]) && sizes.compact[1] < sizes.comfortable[1], JSON.stringify(sizes));

  // Watch from Home, add from a poster, the next show, the cover's trip, launch links
  {
    const { p, c, S, errs } = await open({}, { width: 390, height: 844 });
    await p.waitForSelector('.deck-card[data-media-id]');
    const pill = await E(p, () => {
      const L = (url, site) => ({ url, site, type: 'STREAMING' });
      const at = (m) => { const d = document.createElement('div'); d.innerHTML = watchPillHtml({ id: 1, title: { userPreferred: 'A"<b>' }, ...m }); return d.firstElementChild; };
      const two = { externalLinks: [L('https://a.example/x', 'Crunchyroll'), L('https://b.example/y', 'Netflix')] };
      localStorage.removeItem('anilog-watch-site');
      const first = at(two); localStorage.setItem('anilog-watch-site', 'Netflix');
      const later = at(two); localStorage.removeItem('anilog-watch-site');
      return { none: at({ externalLinks: [] }), gone: at({}), bad: at({ externalLinks: [L('javascript:alert(1)', 'Netflix')] }),
        first: first.href, rel: first.rel, label: first.getAttribute('aria-label'), later: later.href };
    });
    check('watch button: only where there is a safe link, and to the service last used', pill.none === null && pill.gone === null && pill.bad === null
      && pill.first === 'https://a.example/x' && pill.later === 'https://b.example/y' && /noopener/.test(pill.rel) && pill.label === 'Watch A"<b> on Crunchyroll', JSON.stringify(pill));

    await E(p, () => switchTab('search'));
    await p.waitForSelector('.card-save[data-save="1006"]', { state: 'attached' });
    const plus = () => p.locator('#tab-search .card-save[data-save="1006"]').first();
    check('+ is only on shows that are not on the list', await p.locator('.card-save[data-save="1000"]').count() === 0);
    await plus().scrollIntoViewIfNeeded(); await plus().click();
    await p.waitForSelector('.toast.is-log');
    check('+ on a poster adds it to Planning without opening it', S.entries.get(1006)?.status === 'PLANNING'
      && await p.locator('.overlay.visible').count() === 0 && !await plus().isVisible());
    await p.locator('.toast.is-log button').click(); await p.waitForTimeout(600);
    check('and Undo takes it off and brings the + back', !S.entries.has(1006) && await plus().isVisible());
    await E(p, () => { window.__save = saveListEntry; saveListEntry = async () => ({ errors: [{ message: 'no' }] }); });
    await plus().click(); await p.waitForTimeout(300);
    check('if it could not be added, it says so and the + is back', await plus().isVisible() && /Couldn.t add/.test(await p.locator('#toast-stack').innerText()));

    await p.locator('#tab-search .card:not(.spotlight)[data-media-id="1006"] .card-image').first().click({ position: { x: 20, y: 60 } });
    const flew = await p.waitForSelector('.fly-cover', { state: 'attached', timeout: 1000 }).then(() => true, () => false);
    await p.waitForTimeout(700);
    check('the cover travels to the show page and leaves nothing behind', flew && await p.locator('.fly-cover, .is-flying').count() === 0 && await p.locator('#detail-body .detail-cover').isVisible());
    check('no script errors', errs.length === 0, errs.join(' | '));
    await c.close();
  }
  {
    const { p, c } = await open();
    await p.waitForSelector('.deck-card[data-media-id]');
    await p.locator('.deck-watched').first().click();
    await p.waitForSelector('.deck-next', { timeout: 4000 }).catch(() => {});
    const to = await p.locator('.deck-next').first().getAttribute('data-queue').catch(() => null);
    await p.waitForTimeout(900);   // the guard against a second tap
    await p.locator('.deck-next').first().click(); await p.waitForTimeout(900);
    const mid = await E(p, (id) => { const r = document.querySelector(`.deck-card[data-media-id="${id}"]`).getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }, to);
    check('caught up: Next goes to a show that has something out', !!to && mid, String(to));
    await p.goto(BASE + '/index.html?tab=seasonal'); await p.waitForSelector('#tab-seasonal.is-active', { timeout: 4000 }).catch(() => {});
    check('a home-screen shortcut opens its page and cleans the address', await p.locator('#tab-seasonal').isVisible() && !p.url().includes('tab='), p.url());
    await p.goto(BASE + '/index.html?tab=nonsense'); await p.waitForSelector('.deck-card[data-media-id]');
    check('an unknown one just opens the app', await p.locator('#tab-today').isVisible());
    await c.close();
  }

  // Leftovers: a save on one show, a filter, the plans, the theme's light
  {
    const { p, c, S, errs } = await open();
    await p.waitForSelector('#today-plan .card');
    await E(p, () => { window.__save = saveListEntry; window.__hold = []; window.__sent = [];
      saveListEntry = (v) => { __sent.push(v.mediaId); return new Promise((ok) => __hold.push(ok)); }; });
    await E(p, () => openMedia(1000)); await p.waitForSelector('#detail-body .ep[data-ep="8"]');
    await p.locator('#detail-body .ep[data-ep="8"]').click();
    await E(p, () => closeOverlay('detail-overlay')); await p.waitForTimeout(500);
    await E(p, () => openMedia(1001)); await p.waitForFunction(() => detailMediaOf(document.querySelector('#detail-body .ep'))?.id === 1001);
    const seen = () => p.locator('#detail-body .ep.is-seen').count();
    const was = await seen();
    await E(p, () => __hold[0]({ errors: [{ message: 'no' }] })); await p.waitForTimeout(200);
    check('a save that fails leaves another show\'s episodes alone', await seen() === was && was === 5, `${was} ${await seen()}`);
    await p.locator('#detail-body .ep[data-ep="6"]').click();
    await E(p, () => closeOverlay('detail-overlay')); await p.waitForTimeout(500);
    await E(p, () => openMedia(1003)); await p.waitForFunction(() => detailMediaOf(document.querySelector('#detail-body .ep'))?.id === 1003);
    await p.locator('#detail-body .ep[data-ep="7"]').click();
    check('a slow save on one show does not swallow taps on another', await E(p, () => __sent.join()) === '1000,1001,1003', await E(p, () => __sent.join()));
    await E(p, () => { __hold.forEach((f) => f({ errors: [{ message: 'no' }] })); saveListEntry = __save; closeOverlay('detail-overlay'); });
    await p.waitForTimeout(500);

    // The numbers are drawn from the list before the show has loaded.
    await E(p, () => { window.__ask = anilist; anilist = async (q, ...a) => { if (/Media\(id:/.test(q)) await new Promise((r) => setTimeout(r, 900)); return __ask(q, ...a); }; openMedia(1002); });
    await p.locator('#detail-body .ep[data-ep="4"]').click({ timeout: 700 }).catch(() => {});
    const early = await E(p, () => !detailMediaOf(document.querySelector('#detail-body .ep')));
    await p.waitForTimeout(1600);
    check('an episode tapped before the show has loaded still counts', early && S.entries.get(1002).progress === 4, `${early} ${S.entries.get(1002).progress}`);
    await E(p, () => { anilist = __ask; closeOverlay('detail-overlay'); }); await p.waitForTimeout(400);

    await E(p, () => switchTab('home')); await p.waitForSelector('#my-list-grid [data-media-id]');
    await p.fill('#lib-find', 'zzzz');
    await E(p, () => switchTab('today')); await p.locator('[data-plans]').click();
    await p.waitForSelector('#my-list-grid [data-media-id="1004"]:visible', { timeout: 4000 }).catch(() => {});
    check('See all plans opens the whole list, whatever was typed before', await p.locator('#my-list-grid [data-media-id="1004"]').isVisible() && await p.inputValue('#lib-find') === '');

    const last = await E(p, () => document.querySelector('#lib-rail .chip:last-child').dataset.status);
    await E(p, (st) => { switchTab('profile'); pickLibraryList(st); }, last); await p.waitForTimeout(600);
    check('and the list you came for is in view among the tabs', await E(p, () => { const r = document.querySelector('#lib-rail .active').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; }));
    await E(p, async () => { await saveListEntry({ mediaId: 1006, status: 'PLANNING' }); switchTab('today'); });
    await p.waitForSelector('#today-plan .card[data-media-id="1006"]', { timeout: 5000 }).catch(() => {});
    check('Home\'s plans keep up with the list', await p.locator('#today-plan .card[data-media-id="1006"]').count() === 1);

    const light = await E(p, async () => {
      const g = () => document.querySelector('#tab-profile .ambient').style.getPropertyValue('--you-room');
      state.theme = 'dark'; applyTheme(); lightYou({ coverImage: { color: '#336699' } }); const a = g();
      state.theme = 'light'; applyTheme(); await new Promise((r) => setTimeout(r)); return [a, g(), ambientColor('#336699')];
    });
    check('a new theme relights You', light[0] !== light[1] && light[1] === light[2], light.join(' '));
    check('leftovers: no script errors', errs.length === 0, errs.join(' | '));
    await c.close();
  }

  // Home can be switched off, and any page can open first.
  {
    const { p, c, errs } = await open({});
    await p.waitForSelector('.deck-card[data-media-id]');
    const now = () => E(p, () => ({ tab: state.activeTab, nav: [...document.querySelectorAll('.nav-btn')].filter((x) => x.checkVisibility()).map((x) => x.dataset.tab).join(),
      start: document.querySelector('#landing-seg .active')?.dataset.landing, n: [...document.querySelectorAll('#landing-seg .seg-btn')].filter((x) => !x.hidden).length,
      bell: document.getElementById('notif-bell').closest('.tab').id }));
    await E(p, () => openSettings()); await p.waitForTimeout(400);
    const fits = await E(p, () => { const s = document.getElementById('landing-seg').getBoundingClientRect(); return [...document.querySelectorAll('#landing-seg .seg-btn')].every((x) => { const r = x.getBoundingClientRect(); return r.left >= s.left && r.right <= s.right && x.scrollWidth <= x.clientWidth; }); });
    check('six startup pages, all in view', (await now()).n === 6 && fits, JSON.stringify(await now()));
    await p.locator('#home-switch').click(); await p.waitForTimeout(300);
    let r = await now();
    check('Home off: gone from the bar and the startup pages, and Library stands in', r.nav === 'home,search,seasonal,profile' && r.n === 5 && r.start === 'library' && r.tab !== 'today' && r.bell === 'tab-home', JSON.stringify(r));
    await p.reload(); await p.waitForSelector('#my-list-grid [data-media-id]');
    r = await now();
    check('…and stays off after a restart', r.tab === 'home' && r.nav === 'home,search,seasonal,profile' && await p.locator('#notif-bell').isVisible(), JSON.stringify(r));
    for (const [pick, tab] of [['social', 'social'], ['profile', 'profile'], ['library', 'home']]) {
      await E(p, (x) => document.querySelector(`#landing-seg [data-landing="${x}"]`).click(), pick);
      await p.reload(); await p.waitForTimeout(500);
      r = await now();
      check(`starts on ${pick}`, r.tab === tab && r.start === pick, JSON.stringify(r));
    }
    await E(p, () => document.getElementById('home-switch').click());
    await E(p, () => document.querySelector('#landing-seg [data-landing="home"]').click());
    await p.reload(); await p.waitForSelector('.deck-card[data-media-id]');
    r = await now();
    check('Home back on: first in the bar, with the bell', r.tab === 'today' && r.nav.startsWith('today,') && r.bell === 'tab-today', JSON.stringify(r));
    check('startup: no script errors', errs.length === 0, errs.join(' | '));
    await c.close();
  }

  // Paper, and accents whose buttons aren't the colour of their bars.
  {
    const look = () => { const r = document.documentElement, g = (el, k) => getComputedStyle(el)[k];
      return { theme: r.dataset.theme, paper: r.hasAttribute('data-paper'), bg: getComputedStyle(r).getPropertyValue('--bg').trim(), meta: document.querySelector('meta[name="theme-color"]').content,
        btn: document.querySelector('.deck-watched') && g(document.querySelector('.deck-watched'), 'backgroundColor'), face: r.hasAttribute('data-face') }; };
    const at = async (prefs) => { const { p, c } = await open(prefs); await p.waitForSelector(prefs.ui === 'classic' ? '#my-list-grid .list-row' : '.deck-card[data-media-id]'); const r = await E(p, look);
      if (prefs.ui === 'classic') r.seg = await E(p, () => [...document.querySelectorAll('#theme-seg .seg-btn')].map((x) => x.dataset.theme + (x.classList.contains('active') ? '*' : '')).join());
      await c.close(); return r; };
    const [paper, classic, onyx, pearl, iris, cut] = await Promise.all([{ theme: 'paper' }, { theme: 'paper', themeId: 'onyx', landing: 'library', hideHome: true, ui: 'classic' }, { theme: 'amoled', themeId: 'onyx' },
      { theme: 'light', themeId: 'pearl' }, { theme: 'dark', themeId: 'iris' }, { theme: 'dark', themeId: 'lime', accent: '#a8d930' }].map(at));
    check('Paper is a light theme on off-white', paper.theme === 'light' && paper.paper && paper.bg === paper.meta && paper.bg !== '#f4f5f6', JSON.stringify(paper));
    check('Classic shows Paper as its Light, and keeps its three themes', classic.theme === 'light' && !classic.paper && classic.bg === '#ffffff' && classic.seg === 'light*,dark,amoled', JSON.stringify(classic));
    {
      const { p, c } = await open({ theme: 'amoled' }); await p.waitForSelector('.deck-card[data-media-id]');
      const ink = await E(p, () => ({ t: document.querySelector('#theme-seg .active').textContent, bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() }));
      check('someone on AMOLED is still on it, now called Ink', ink.t === 'Ink' && ink.bg === '#000000', JSON.stringify(ink));
      await c.close();
    }
    check('Onyx on black: black buttons', onyx.btn === 'rgb(0, 0, 0)' && onyx.face, JSON.stringify(onyx));
    check('Pearl on white: white buttons', pearl.btn === 'rgb(255, 255, 255)' && pearl.face, JSON.stringify(pearl));
    check('other accents are one colour throughout', !iris.face && iris.btn === 'rgb(119, 88, 245)', JSON.stringify(iris));
    check('someone on Lime, which New dropped, gets Pistachio', cut.btn === 'rgb(191, 217, 138)', JSON.stringify(cut));
  }

  // Searching, the filter and picking sheets, the friends' feed.
  {
    const { p, c, errs } = await open({});
    await p.waitForSelector('.deck-card[data-media-id]');
    const seen = (sel) => p.locator(sel).first().isVisible();
    await E(p, () => switchTab('search'));
    await p.waitForTimeout(400);
    check('Discover has no search panel until you search', await seen('#search-pre') && !await seen('.search-ideas') && !await seen('.filter-bar'));
    await p.click('#search-input'); await p.waitForTimeout(150);
    check('tapping the field opens it, with a way back', !await seen('#search-pre') && await seen('.search-ideas') && await seen('#search-back'));
    await E(p, () => handleBack()); await p.waitForTimeout(150);
    check('Back closes it before it leaves Discover', await seen('#search-pre') && await E(p, () => state.activeTab) === 'search');
    await p.click('#search-input');
    await p.locator('.idea-list .chip', { hasText: 'Movies' }).click(); await p.waitForTimeout(600);
    const r = await E(p, () => ({ f: searchFilters.formats.join(), chips: [...document.querySelectorAll('#filter-active .recent-chip')].map((x) => x.textContent.trim()).join(), sort: document.getElementById('result-sort').textContent }));
    check('an idea is a filter you can take off', r.f === 'MOVIE' && /Movie/.test(r.chips) && r.sort === 'Popular', JSON.stringify(r));
    await p.click('#result-sort'); await p.waitForTimeout(300);
    const hints = await E(p, () => [...document.querySelectorAll('#sort-list .sort-option')].every((x) => x.querySelector('.sort-option-hint')));
    await p.locator('#sort-list .sort-option', { hasText: 'Newest' }).click(); await p.waitForTimeout(500);
    check('the order is changed from the line over the results', hints && await E(p, () => searchFilters.sort === 'START_DATE_DESC' && document.getElementById('result-sort').textContent === 'Newest'));
    await p.click('#filter-chip-clear'); await p.waitForTimeout(300);
    check('Clear brings Discover back', await E(p, () => document.getElementById('search-pre').checkVisibility() && filterCount() === 0));
    await p.click('#search-input'); await E(p, () => { switchTab('home'); switchTab('search'); }); await p.waitForTimeout(200);
    check('an empty search isn’t there when you come back', await seen('#search-pre'));

    const sorts = await E(p, () => [...LIST_SORT_OPTIONS, ...MEDIA_SORT_OPTIONS].filter((o) => !SORT_HINTS[o.value]).map((o) => o.value));
    check('every order says what it means', sorts.length === 0, sorts.join());

    await E(p, () => openThemeModal()); await p.waitForTimeout(300);
    await E(p, () => document.querySelector('#theme-list [data-theme-id="forest"]').click());
    const a = await E(p, () => ({ name: document.getElementById('accent-name').textContent, on: [...document.querySelectorAll('#theme-list [aria-pressed="true"]')].map((x) => x.dataset.themeId).join(), up: document.getElementById('theme-modal').classList.contains('visible') }));
    check('an accent is tried on with the sheet still up', a.name === 'Forest' && a.on === 'forest' && a.up, JSON.stringify(a));
    await p.click('#accent-done'); await p.waitForTimeout(300);
    check('…and Done closes it', await E(p, () => !document.getElementById('theme-modal').classList.contains('visible')));

    const feed = await E(p, () => {
      const el = document.createElement('div'), now = Math.floor(Date.now() / 1000), day = 86400;
      const act = (id, at, more) => ({ id, createdAt: at, likeCount: 1, replyCount: 0, user: { id: 5, name: '<b>x</b>', avatar: {} }, ...more });
      const show = { type: 'ANIME_LIST', status: 'watched episode', progress: '7', media: { id: 1, type: 'ANIME', title: { userPreferred: '<i>A</i>' }, coverImage: {} } };
      el.innerHTML = [act(1, now, show), act(2, now - 1, { type: 'TEXT', text: 'hi' }), act(3, now - 30 * day, show)].map((x) => renderActivity(x)).join('');
      markFeedDays(el); markFeedDays(el);
      return { days: [...el.querySelectorAll('.act-day')].map((x) => x.textContent).join(), cards: el.querySelectorAll(':scope > .activity-card').length, shows: el.querySelectorAll('.has-show').length, bad: !!el.querySelector('b, i'), said: el.querySelector('.activity-content').textContent.trim() };
    });
    check('the feed has its days once each, and reads as a sentence', feed.days === 'Today,Earlier' && feed.cards === 3 && feed.shows === 2 && feed.said === 'Watched episode 7 of <i>A</i>', JSON.stringify(feed));
    check('hostile names in the feed stay text', !feed.bad);
    check('search and sheets: no script errors', errs.length === 0, errs.join(' | '));
    await c.close();
  }

  await b.close();
  console.log(fail ? `\n${fail} FAILED` : '\nall passed');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
