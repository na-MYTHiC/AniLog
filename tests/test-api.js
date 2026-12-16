// The API client's two guarantees, tested against a fake AniList that fails
// and rate-limits the way the real one does.
//
//  1. A failure is never stored as the answer. One error response used to be
//     cached as `null`, served as a fresh hit for 15 minutes, persisted across
//     relaunches, and returned again by Retry without touching the network — so
//     a season or a search that happened to fail once stayed dead.
//  2. The client keeps itself under AniList's documented rate limit (30/min in
//     the degraded state, 60s lockout) instead of discovering it by being
//     locked out, honours a 429 globally, and tells the user while it waits.
const { chromium } = require('playwright');
const { makeState, handler } = require('./anilist-fake');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const PREFS = { theme: 'dark', themeId: 'iris', accessToken: 'TOK', listStatus: 'CURRENT', seasonalView: 'grid' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After' };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const isSeason = (q) => /season: \$season/.test(q);
const parse = (r) => { const b = JSON.parse(r.request().postData() || '{}'); return { q: b.query || '', v: b.variables || {} }; };

// `intercept(route, q, v)` may answer a request itself (return true); anything
// it leaves goes to the fake. Every AniList request is logged with its time.
async function boot(b, { intercept, rate, seed, prefs } = {}) {
  const S = makeState();
  const page = await b.newPage({ viewport: { width: 412, height: 915 } });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const log = [];
  await page.addInitScript(({ p, rate, seed }) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('anilog-prefs', JSON.stringify(p));
      if (seed) localStorage.setItem('anilog-cache-v1', JSON.stringify(seed));
      sessionStorage.setItem('seeded', '1');
    }
    if (rate) window.__ANILOG_RATE__ = rate;
  }, { p: { ...PREFS, ...(prefs || {}) }, rate: rate || null, seed: seed || null });
  const h = handler(S);
  await page.route('**/*', async (r) => {
    const u = r.request().url();
    if (u.startsWith('data:') || u.includes('//localhost:')) return r.continue();
    const { q, v } = parse(r);
    const entry = { t: Date.now(), q, v, status: 200 };
    log.push(entry);
    if (intercept && await intercept(r, q, v, entry)) return;
    return h(r);
  });
  await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(2200);
  return { page, log, errs, S };
}
const seasonCards = (page) => page.evaluate(() => document.querySelectorAll('#seasonal-grid .card[data-media-id]').length);
// The sentinel, and the rate-limit note that leads the placeholders while
// page 1 waits (it used to sit in the sentinel, under them, off screen).
const sentinelText = (page) => page.evaluate(() => [...document.querySelectorAll('#seasonal-grid > .api-wait:not([hidden]), #seasonal-grid .scroll-sentinel')]
  .map(e => e.textContent).join(' ').replace(/\s+/g, ' ').trim());
// Anything stored that isn't a real answer, in memory or on disk.
const nullsStored = (page) => page.evaluate(() => {
  const bad = (d) => !d || typeof d !== 'object' || !Object.values(d).some(x => x !== null && x !== undefined);
  const mem = Object.keys(cache).filter(k => bad(cache[k])).length;
  let disk = 0;
  try { const p = JSON.parse(localStorage.getItem('anilog-cache-v1') || '{}');
    disk = Object.keys(p).filter(k => bad(p[k] && p[k].data)).length; } catch (e) { disk = -1; }
  return { mem, disk };
});
const nextYear = new Date().getFullYear() + 1;
async function openNextYearSeason(page) {
  await page.evaluate(() => switchTab('seasonal'));
  await page.waitForTimeout(800);
  await page.evaluate(() => { shownSeason.year += 1; loadSeasonal(); });
}

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- 1. A failure is never cached ----------------------------------------
  console.log('Failures are never cached');
  const SHAPES = [
    ['HTTP 400 + errors, data null', 400, '{"errors":[{"message":"Validation error","status":400}],"data":null}'],
    ['HTTP 200 + errors, data null', 200, '{"errors":[{"message":"Internal Server Error","status":500}],"data":null}'],
    ['HTTP 200, Page null (partial)', 200, '{"errors":[{"message":"x"}],"data":{"Page":null}}'],
    ['HTTP 403 (API disabled notice)', 403, '{"errors":[{"message":"The AniList API has been temporarily disabled","status":403}],"data":null}'],
  ];
  for (const [label, status, body] of SHAPES) {
    let broken = true;
    const { page, log, errs } = await boot(b, {
      intercept: async (r, q, v, e) => {
        if (broken && isSeason(q) && v.year === nextYear) {
          e.status = status;
          await r.fulfill({ status, contentType: 'application/json', headers: CORS, body });
          return true;
        }
      },
    });
    await openNextYearSeason(page);
    await page.waitForTimeout(4500);   // every attempt and backoff plays out
    const failedText = await sentinelText(page);
    const stored = await nullsStored(page);
    broken = false;
    const before = log.filter(l => isSeason(l.q) && l.v.year === nextYear).length;
    await page.evaluate(() => document.querySelector('#seasonal-grid .retry-btn')?.click());
    await page.waitForTimeout(1200);
    const after = log.filter(l => isSeason(l.q) && l.v.year === nextYear).length;
    const cards = await seasonCards(page);
    await page.waitForTimeout(1300);   // let the debounced persist write land
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(2200);
    await openNextYearSeason(page);
    await page.waitForTimeout(1500);
    const relaunched = await seasonCards(page);
    console.log(` [${label}]`);
    check('the failure says so with a Retry', /Couldn.t load/.test(failedText), `"${failedText.slice(0, 60)}"`);
    check('nothing null stored, in memory or in localStorage', stored.mem === 0 && stored.disk === 0, JSON.stringify(stored));
    check('Retry sends a new request and the season loads', after > before && cards > 0, `${before} -> ${after} requests, ${cards} cards`);
    check('a relaunch loads it', relaunched > 0, `${relaunched} cards`);
    check('no page errors', errs.length === 0, errs[0] || '');
    await page.close();
  }

  // ---- 2. An already-poisoned install heals on boot ------------------------
  console.log('An install poisoned by an older version heals on launch');
  {
    // Learn the real cache key for next year's season from a healthy run...
    const first = await boot(b);
    await openNextYearSeason(first.page);
    await first.page.waitForTimeout(1500);
    const key = await first.page.evaluate((y) => Object.keys(cache).find(k => /season: \$season/.test(k) && k.includes(`"year":${y}`)), nextYear);
    await first.page.close();
    // ...then boot with that key poisoned exactly the way v5.08 stored it:
    // fresh for another 15 minutes, data null.
    const far = Date.now() + 15 * 60 * 1000;
    const seed = { [key]: { data: null, exp: far }, 'auth:x{}': { data: { Page: null }, exp: far },
      'auth:y{}': { exp: far }, 'auth:z{}': { data: { Page: { media: [] } }, exp: far } };
    const { page, log } = await boot(b, { seed });
    const disk = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('anilog-cache-v1') || '{}')));
    await openNextYearSeason(page);
    await page.waitForTimeout(1500);
    const sent = log.filter(l => isSeason(l.q) && l.v.year === nextYear).length;
    check('the poisoned entries are gone from localStorage at boot',
      !disk.includes(key) && !disk.includes('auth:x{}') && !disk.includes('auth:y{}') && disk.includes('auth:z{}'), JSON.stringify(disk.map(k => k.slice(0, 12))));
    check('the poisoned season is fetched and shows', sent === 1 && await seasonCards(page) > 0, `${sent} request(s)`);
    await page.close();
  }

  // ---- 3. Fewer requests ----------------------------------------------------
  console.log('Requests saved');
  {
    const { page, log } = await boot(b);
    await page.evaluate(() => switchTab('search'));
    await page.waitForTimeout(1500);
    let n = log.length;
    for (const v of ['f', 'fr', 'fri', 'frie']) {
      await page.evaluate((x) => { const i = document.getElementById('search-input'); i.value = x; i.dispatchEvent(new Event('input', { bubbles: true })); }, v);
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(1500);
    const searches = log.slice(n).filter(l => l.v.s !== undefined);
    check('typing "frie" at 100ms a key sends one search', searches.length === 1 && searches[0].v.s === 'frie',
      JSON.stringify(searches.map(s => s.v.s)));

    await page.evaluate(() => switchTab('seasonal'));
    await page.waitForTimeout(1500);
    n = log.length;
    for (let i = 0; i < 5; i++) { await page.evaluate(() => document.getElementById('season-next').click()); await page.waitForTimeout(120); }
    const title = await page.evaluate(() => document.getElementById('seasonal-title').textContent);
    await page.waitForTimeout(1500);
    const seasons = log.slice(n).filter(l => isSeason(l.q));
    check('five quick season taps send one request, for the season landed on',
      seasons.length === 1 && title === `${seasons[0]?.v.season[0]}${seasons[0]?.v.season.slice(1).toLowerCase()} ${seasons[0]?.v.year}`,
      `${seasons.length} request(s), header "${title}"`);
    check('...and it shows', await seasonCards(page) > 0);

    n = log.length;
    await page.evaluate(() => openMedia(1007));
    await page.waitForTimeout(1500);
    const show = log.slice(n);
    const userFacing = show.filter(l => !/isFollowing: true/.test(l.q));
    check('opening a show is at most 2 requests besides the low-priority friends row',
      userFacing.length <= 2 && show.length <= 3, `${show.length} total, ${userFacing.length} user-facing`);
    const sections = await page.evaluate(() => ({
      skel: !!document.querySelector('#detail-body .detail-skel, #detail-body [data-chars-row] .skeleton'),
      title: document.querySelector('#detail-body .detail-title')?.textContent,
    }));
    check('the detail page finishes (no skeleton left)', !sections.skel && sections.title === 'Anime 7', JSON.stringify(sections));
    await page.close();
  }

  // ---- 4. A heavy session against the real limit never gets a 429 ----------
  console.log('A heavy session stays under 30/min');
  {
    // The documented limiter: 30 a minute, then a one-minute lockout.
    let lockedUntil = 0;
    const win = [];
    const { page, log } = await boot(b, {
      intercept: async (r, q, v, e) => {
        const now = Date.now();
        while (win.length && now - win[0] > 60000) win.shift();
        win.push(now);
        if (now < lockedUntil || win.length > 30) {
          if (now >= lockedUntil) lockedUntil = now + 60000;
          e.status = 429;
          await r.fulfill({ status: 429, headers: { ...CORS, 'Retry-After': '60' }, contentType: 'application/json',
            body: '{"errors":[{"message":"Too Many Requests.","status":429}],"data":null}' });
          return true;
        }
        await sleep(120);
      },
    });
    await page.evaluate(() => switchTab('search'));
    await page.waitForTimeout(1500);
    for (const v of ['f', 'fr', 'fri', 'frie']) {
      await page.evaluate((x) => { const i = document.getElementById('search-input'); i.value = x; i.dispatchEvent(new Event('input', { bubbles: true })); }, v);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(1200);
    for (const id of [1001, 1002, 1004, 1005, 1008]) {
      await page.evaluate((i) => { closeOverlay('detail-overlay'); openMedia(i); }, id);
      await page.waitForTimeout(700);
    }
    await page.evaluate(() => { closeOverlay('detail-overlay'); switchTab('seasonal'); });
    await page.waitForTimeout(1000);
    for (let i = 0; i < 4; i++) { await page.evaluate(() => document.getElementById('season-next').click()); await page.waitForTimeout(1300); }
    for (let i = 0; i < 3; i++) { await page.evaluate(() => document.getElementById('season-prev').click()); await page.waitForTimeout(1300); }
    const waiting = await sentinelText(page);
    // Let everything that queued go out.
    for (let i = 0; i < 70 && !(await seasonCards(page)); i++) await page.waitForTimeout(1000);
    await page.waitForTimeout(1000);
    const refused = log.filter(l => l.status === 429).length;
    let peak = 0;
    for (const l of log) peak = Math.max(peak, log.filter(m => m.t >= l.t && m.t < l.t + 60000).length);
    check('never refused with a 429', refused === 0, `${log.length} requests, ${refused} refused`);
    check('never more than the budget (26) in any rolling minute', peak <= 26, `peak ${peak}`);
    check('the season the user landed on still loads', await seasonCards(page) > 0, `while waiting it said: "${waiting.slice(0, 70)}"`);
    await page.close();
  }

  // ---- 5. A 429 that does arrive is honoured, globally, and explained -------
  console.log('A 429 blocks everything until Retry-After, and says so');
  {
    let refusedAt = 0;
    const { page, log } = await boot(b, {
      intercept: async (r, q, v, e) => {
        if (!refusedAt && isSeason(q) && v.year === nextYear) {
          refusedAt = Date.now();
          e.status = 429;
          await r.fulfill({ status: 429, headers: { ...CORS, 'Retry-After': '3' }, contentType: 'application/json',
            body: '{"errors":[{"message":"Too Many Requests.","status":429}],"data":null}' });
          return true;
        }
      },
    });
    await openNextYearSeason(page);
    await page.waitForTimeout(900);
    const shown = await sentinelText(page);
    // Something else the user does meanwhile must wait too.
    await page.evaluate(() => { openMedia(1009); });
    await page.waitForTimeout(800);
    const countdown = await page.evaluate(() => document.querySelector('#detail-body .api-wait:not([hidden])')?.textContent || '');
    await page.evaluate(() => closeOverlay('detail-overlay'));
    await page.waitForTimeout(2500);
    const during = log.filter(l => l.t > refusedAt && l.t < refusedAt + 2950);
    const cards = await seasonCards(page);
    check('the waiting grid says AniList is limiting, with a countdown', /AniList is limiting requests — continuing in \ds/.test(shown), `"${shown}"`);
    check('the detail skeleton says so too', /continuing in \ds/.test(countdown), `"${countdown}"`);
    check('zero requests until Retry-After has elapsed', during.length === 0, `${during.length} sent: ${during.map(d => d.q.slice(0, 30).replace(/\s+/g, ' ')).join(' | ')}`);
    check('then it loads by itself', cards > 0 && !/limiting/.test(await sentinelText(page)), `${cards} cards`);
    await page.close();
  }

  // ---- 6. A CORS-less 429 backs off ----------------------------------------
  // If AniList's 429 carries no CORS headers, fetch rejects with a bare
  // TypeError. Near the limit that's read as a refusal: one block, not three
  // retries inside a second. (Thresholds shrunk so the test needn't burn a
  // real window first.)
  console.log('A CORS-less refusal near the limit backs off');
  {
    let aborted = 0;
    const { page, log } = await boot(b, {
      rate: { nearShare: 0.1, suspectBlockMs: 3000 },
      intercept: async (r, q, v) => {
        if (!aborted && isSeason(q) && v.year === nextYear) { aborted = Date.now(); await r.abort('failed'); return true; }
      },
    });
    await openNextYearSeason(page);
    await page.waitForTimeout(1000);
    const status = await page.evaluate(() => apiStatus());
    await page.waitForTimeout(1700);
    const quick = log.filter(l => isSeason(l.q) && l.v.year === nextYear && l.t - aborted < 2500).length;
    await page.waitForTimeout(2000);
    check('treated as a rate limit: a block is set', status.blockedUntil > Date.now() - 3000, JSON.stringify(status));
    check('no quick retries', quick === 1, `${quick} request(s) in the first 2.5s`);
    check('loads after the wait', await seasonCards(page) > 0);
    await page.close();
  }

  // ---- 7. Writes are never starved ----------------------------------------
  console.log('A write goes out while reads wait for budget');
  {
    const { page, log } = await boot(b);
    const t = await page.evaluate(async () => {
      // 30 distinct reads: more than the read budget, so most of them queue.
      for (let i = 0; i < 30; i++) anilist('query ($p: Int) { Page(page: $p) { media { id } } }', { p: 100 + i });
      await new Promise(r => setTimeout(r, 4000));
      const s = apiStatus();
      const t0 = Date.now();
      await mutateList(`mutation ($mediaId: Int, $status: MediaListStatus) {
        SaveMediaListEntry(mediaId: $mediaId, status: $status) { id status progress score }
      }`, { mediaId: 1003, status: 'CURRENT' });
      return { ms: Date.now() - t0, queued: s.queued, used: s.used };
    });
    const muts = log.filter(l => l.q.includes('SaveMediaListEntry')).length;
    check('reads are queued once their budget is spent', t.queued > 0 && t.used <= 23, JSON.stringify(t));
    check('the mutation still goes out promptly', muts === 1 && t.ms < 1500, `${t.ms}ms`);
    await page.close();
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close(); process.exit(fails ? 1 : 0);
})();
