// What made the app slow, held by what it does rather than by timing it: a
// stopwatch on a shared machine fails for its own reasons. To time it, use
// tools/perf/perf.js.
const { chromium } = require('playwright');
const { NEW, openLibrary, homeReady, skip } = require('./ui');
const { makeState, handler } = require('./anilist-fake');
const BASE = (process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html';
let fails = 0;
const check = (n, ok, d) => { if (!ok) fails++; console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`); };

async function boot(b, S, { season, opts } = {}) {
  const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, ...opts });
  const page = await ctx.newPage();
  page.errs = []; page.on('pageerror', (e) => page.errs.push(e.message));
  await page.addInitScript(() => { if (!('anilog-prefs' in localStorage)) localStorage.setItem('anilog-prefs', JSON.stringify({ theme: 'dark', themeId: 'iris', accessToken: 'TOK', listSort: 'UPDATED_TIME_DESC' })); });
  const h = handler(S);
  await page.route('**/*', (r) => {
    const body = r.request().postData() || '';
    if (!season || !body.includes('seasonYear: $year')) return h(r);
    const n = JSON.parse(body).variables.page; season.push(n);
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { Page: { pageInfo: { hasNextPage: true },
      media: Array.from({ length: 25 }, (_, i) => ({ id: n * 100 + i, title: { userPreferred: `S${n * 100 + i}` }, coverImage: {}, genres: [], mediaListEntry: null })) } } }) });
  });
  await page.goto(BASE); await page.waitForTimeout(2500);
  return page;
}

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  console.log('[opening the app]');
  {
    const season = [];
    const p = await boot(b, makeState(), { season });
    await p.waitForTimeout(2500);
    check('the hidden Airing tab warms one page, not the whole season', season.length === 1, 'pages ' + season.join());
    await p.evaluate(() => { state.seasonalView = 'grid'; switchTab('seasonal'); });
    await p.waitForTimeout(800);
    const n = await p.evaluate(() => document.querySelectorAll('#seasonal-grid .card[data-media-id]').length);
    check('opening it shows that page', n >= 25, `cards=${n}`);
    await p.evaluate(() => { document.getElementById('content').scrollTop = 1e6; });
    await p.waitForTimeout(1200);
    check('and scrolling still loads more', season.includes(2), 'pages ' + season.join());
    check('no page errors', !p.errs.length, p.errs[0] || '');
    await p.context().close();
  }

  console.log('[a list that has not changed is not redrawn]');
  const S = makeState();
  const p = await boot(b, S);
  for (const view of NEW ? ['list', 'grid'] : ['list']) {
    await openLibrary(p, { view });
    const mark = () => p.evaluate(() => { document.querySelectorAll('#my-list-grid > [data-media-id]').forEach((e) => { e.__kept = true; }); });
    const kept = () => p.evaluate(() => { const a = [...document.querySelectorAll('#my-list-grid > [data-media-id]')]; return a.length > 0 && a.every((e) => e.__kept); });
    await mark();
    await p.evaluate(() => { switchTab('profile'); switchTab('home'); }); await p.waitForTimeout(400);
    check(`${view}: coming back keeps it`, await kept());
    await p.evaluate(() => loadMyList({ fresh: true })); await p.waitForTimeout(400);
    check(`${view}: the same answer from AniList keeps it`, await kept());
    S.entries.get(1000).progress += 1;
    await p.evaluate(() => loadMyList({ fresh: true })); await p.waitForTimeout(400);
    check(`${view}: a different answer redraws it`, !(await kept()));
    // Something else has changed what's on screen since it was drawn.
    await p.evaluate(() => { document.querySelector('#my-list-grid > [data-media-id]').firstElementChild.remove(); return loadMyList(); });
    await p.waitForTimeout(300);
    check(`${view}: a list that was altered on screen is put right`, await p.evaluate(() => document.querySelector('#my-list-grid > [data-media-id]').childElementCount > 1));
  }
  await openLibrary(p);
  await p.evaluate(() => { switchTab('profile'); switchTab('home'); }); await p.waitForTimeout(300);
  const was = S.entries.get(1000).progress;
  const step = async (key) => { await p.evaluate((k) => { const r = document.querySelector('#my-list-grid .list-row-wrap[data-media-id="1000"] .list-row'); r.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); }, key); await p.waitForTimeout(700); };
  await step('ArrowRight');
  check('+1 on a kept row counts once', S.entries.get(1000).progress === was + 1, `${was} → ${S.entries.get(1000).progress}`);
  await step('ArrowLeft');
  check('and −1 takes it back', S.entries.get(1000).progress === was, `now ${S.entries.get(1000).progress}`);

  console.log('[Home]');
  if (NEW) {
    await p.evaluate(() => switchTab('today')); await p.waitForTimeout(500);
    check('Home is up', await homeReady(p));
    const mark = () => p.evaluate(() => document.querySelectorAll('#today-body .deck-card').forEach((e) => { e.__kept = true; }));
    const kept = () => p.evaluate(() => [...document.querySelectorAll('#today-body .deck-card')].every((e) => e.__kept));
    await mark();
    await p.evaluate(() => loadToday({ fresh: true })); await p.waitForTimeout(400);
    check('the same answer from AniList keeps the cards', await kept());
    const id = await p.evaluate(() => +document.querySelector('.deck-card .deck-watched').closest('.deck-card').dataset.mediaId);
    const ep = () => p.evaluate((i) => document.querySelector(`.deck-card[data-media-id="${i}"] .deck-ep strong`)?.textContent, id);
    const first = +(await ep());
    await p.click(`.deck-card[data-media-id="${id}"] .deck-watched`); await p.waitForTimeout(500);
    await p.evaluate(() => loadToday({ fresh: true })); await p.waitForTimeout(400);
    check('logging, then a refresh, shows the next episode', +(await ep()) === first + 1, `${first} → ${await ep()}`);
    S.entries.get(id).progress = first - 1;   // changed back on another device
    await p.waitForTimeout(100);
    await p.evaluate(() => { _journal.length = 0; return loadToday({ fresh: true }); }); await p.waitForTimeout(400);
    check('a number changed elsewhere shows, even back to one drawn before', +(await ep()) === first, `${await ep()}`);
    // The strip under the status bar belongs to the page under it.
    const scrim = () => p.evaluate(() => getComputedStyle(document.querySelector('.status-scrim')).backgroundColor);
    const go = async (t) => { await p.evaluate((x) => switchTab(x), t); await p.waitForTimeout(700); return scrim(); };
    const today = await go('today'), airing = await go('seasonal'), you = await go('profile'), again = await go('today');
    check('the status bar strip is lit on Home and You, plain elsewhere', today !== airing && you !== airing && again === today, [today, airing, you, again].join(' | '));
    await p.evaluate(() => switchTab('home')); await p.waitForTimeout(400);
    const count = () => p.evaluate(() => document.querySelector('#lib-rail [data-status="PLANNING"] .chip-n').textContent);
    const n = +(await count());
    await p.evaluate(() => saveListEntry({ mediaId: 1099, status: 'PLANNING' })); await p.waitForTimeout(700);
    check('the Library tabs count a show you add', +(await count()) === n + 1, `${n} → ${await count()}`);
  } else skip("New's Home, status bar strip and Library tabs", 'Classic has none of them');
  check('no page errors', !p.errs.length, p.errs[0] || '');

  console.log('[styles]');
  const wide = await p.evaluate(() => {
    const out = [];
    const walk = (rules) => { for (const r of rules) { if (r.cssRules?.length) walk(r.cssRules); if (r.selectorText && /(^|,\s*)(:root|html|body)[^\s>+~,]*:has\(/.test(r.selectorText)) out.push(r.selectorText); } };
    for (const s of document.styleSheets) walk(s.cssRules);
    return out;
  });
  check('no rule searches the whole page (:root:has, body:has)', wide.length === 0, wide.join(' ; '));

  console.log('[times]');
  const cdp = await p.context().newCDPSession(p);
  const clock = async (tz) => { await cdp.send('Emulation.setTimezoneOverride', { timezoneId: tz }); return p.evaluate(() => [formatClock(1700000000), new Date(1700000000 * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })]); };
  const ny = await clock('America/New_York'), tk = await clock('Asia/Tokyo');
  check('follow the phone to another time zone', ny[0] === ny[1] && tk[0] === tk[1] && ny[0] !== tk[0], JSON.stringify([ny, tk]));
  await p.context().close();

  console.log('[a long history]');
  {
    const L = makeState(); L.entries.clear();
    for (let i = 0; i < 400; i++) L.entries.set(1000 + i, { id: 5000 + i, status: 'COMPLETED', score: 8, progress: 12 });
    const q = await boot(b, L);
    await openLibrary(q);
    await q.evaluate(() => { state.listStatus = 'COMPLETED'; savePrefs(); return loadMyList(); }); await q.waitForTimeout(500);
    const saved = await q.evaluate(() => { persistNow(); const c = JSON.parse(localStorage.getItem('anilog-cache-v1')); return Object.keys(c).filter((k) => k.includes('MediaListCollection') && k.includes('COMPLETED')).map((k) => JSON.stringify(c[k].data).length); });
    check('400 finished shows are kept for the next launch', saved.some((n) => n > 150 * 1024), `${saved.map((n) => Math.round(n / 1024) + ' KB').join()}`);
    await q.unroute('**/*');
    await q.route(/anilist\.co/, (r) => r.abort());
    await q.reload(); await q.waitForTimeout(1500);
    await openLibrary(q);
    const n = await q.evaluate(() => document.querySelectorAll('#my-list-grid > [data-media-id]').length);
    check('and are there with AniList unreachable', n === 400, `rows=${n}`);
    await q.context().close();
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close(); process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
