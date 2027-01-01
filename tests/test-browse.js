// Search and Seasonal, against a fake AniList that really filters, sorts and
// paginates (tests/anilist-fake.js answers every Page the same way, which
// can't tell one query's results or total from another's).
//
// What this is guarding — each one shipped broken:
//  - the filter sheet is a draft: dismissing it changes nothing on the bar
//  - a tap in the sheet doesn't rebuild it (scroll and focus survive)
//  - the result count and the preview count belong to the query on screen
//  - typing over a search in flight neither throws nor poisons the next one
//  - a failed first page is fetched once, and says "Couldn't load."
//  - Recent keeps submitted searches, not the prefixes typed on the way
//  - a chosen sort is the order you get; a sort alone is a browse
//  - "Top 100" stops at 100; "60+" means 60 and up
//  - cards and chips work from a keyboard
//  - Seasonal keeps its pages and place when you come back to it
//  - the rate-limit note is on screen, above the placeholders
//  - empty seasons, failed first pages, and the arrows' range
//  - the schedule: day rail, signed-in-but-loading, aired episodes, midnight
const { chromium } = require(require.resolve('playwright', { paths: [__dirname, '/home/user/AniLog/tests'] }));
const { NEW } = require('./ui');

const BASE = process.env.ANILOG_BASE || 'http://localhost:8099';
let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const IMG = 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="35"><rect width="24" height="35" fill="#446"/></svg>');
const GENRES = ['Action', 'Romance', 'Comedy', 'Drama', 'Fantasy', 'Slice of Life'];
const FORMATS = ['TV', 'MOVIE', 'OVA', 'ONA'];
const SEASONS = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
const NOW = () => Math.floor(Date.now() / 1000);

function makeDB() {
  const db = [];
  for (let i = 0; i < 260; i++) {
    const t = i === 0 ? 'Naruto' : i === 1 ? 'Naruto Shippuden' : `Show ${i}`;
    db.push({
      id: 3000 + i, type: 'ANIME',
      // Every fifth show has no English title, so a re-rank by title would
      // push it down — which must not happen under an explicit sort.
      title: { userPreferred: t, english: i % 5 === 3 ? null : t, romaji: t },
      coverImage: { large: IMG, color: '#335577' },
      averageScore: 40 + (i * 7) % 60, format: FORMATS[i % 4], episodes: 12,
      season: SEASONS[i % 4], seasonYear: 2026, status: 'FINISHED',
      genres: [GENRES[i % 6]], tags: [i % 2 ? 'Isekai' : 'Time Skip'],
      nextAiringEpisode: null, mediaListEntry: null, popularity: 100000 - i,
    });
  }
  return db;
}

// opts.delay(q, v) → ms; opts.fail(q, v) → true for a 500; opts.limit(q, v)
// → true for a 429 (Retry-After 30); opts.airing → extra RELEASING media.
function handler(S, opts = {}) {
  return async (route) => {
    const u = route.request().url();
    if (!u.includes('graphql.anilist.co')) return route.continue();
    const body = JSON.parse(route.request().postData() || '{}');
    const q = body.query || '', v = body.variables || {};
    S.log.push({ q, v, t: Date.now() });
    const J = (d) => route.fulfill({ status: 200, contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ data: d }) });
    const d = opts.delay?.(q, v);
    if (d) await wait(d);
    if (opts.limit?.(q, v)) return route.fulfill({ status: 429,
      headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After', 'Retry-After': '30' },
      contentType: 'application/json', body: '{"errors":[{"message":"Too Many Requests.","status":429}],"data":null}' });
    if (opts.fail?.(q, v)) return route.fulfill({ status: 500, contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' }, body: '{"errors":[{"message":"boom","status":500}],"data":null}' });

    if (q.includes('Viewer')) {
      if (opts.viewerDelay) await wait(opts.viewerDelay);
      return J({ Viewer: { id: 42, name: 'me', avatar: { large: IMG, medium: IMG }, unreadNotificationCount: 0,
        options: {}, mediaListOptions: { scoreFormat: 'POINT_10' }, statistics: { anime: { count: 1 } } } });
    }
    if (q.includes('MediaTagCollection')) return J({ MediaTagCollection: [
      ...['Isekai', 'Time Skip'].map((name) => ({ name, isAdult: false, isGeneralSpoiler: false })),
      ...Array.from({ length: 60 }, (_, i) => ({ name: 'Tag ' + String(i).padStart(2, '0'), isAdult: false, isGeneralSpoiler: false }))] });
    if (q.includes('MediaListCollection')) {
      const entries = (opts.watching || []).map((m, i) => ({ id: 800 + i, status: 'CURRENT', score: 0, progress: 1, media: m }));
      return J({ MediaListCollection: { lists: [{ name: 'Watching', status: 'CURRENT', entries }] } });
    }
    if (q.includes('status: RELEASING')) {
      const airing = opts.airing || [];
      return J({ p1: { media: airing }, p2: { media: [] } });
    }
    // Aliased carousels on the search tab.
    const al = [...q.matchAll(/^\s*(\w+):\s*Page\(/gm)].map((m) => m[1]);
    if (al.length) return J(Object.fromEntries(al.map((a) => [a, { media: S.db.slice(0, 12) }])));
    if (q.includes('Page(')) {
      const per = +(/perPage:\s*(\d+)/.exec(q) || [0, 30])[1];
      const pg = v.page || 1;
      let r = S.db.slice();
      if (v.season && v.year) r = v.year > 2028 ? [] : r.filter((m) => m.season === v.season);
      if (v.s) r = r.filter((m) => m.title.romaji.toLowerCase().includes(v.s.toLowerCase()));
      if (v.genres) r = r.filter((m) => v.genres.every((g) => m.genres.includes(g)));
      if (v.genre) r = r.filter((m) => m.genres.includes(v.genre));
      if (v.formats) r = r.filter((m) => v.formats.includes(m.format));
      if (v.minScore !== undefined) r = r.filter((m) => m.averageScore > v.minScore);
      const sort = (Array.isArray(v.sort) ? v.sort[0] : v.sort) || (/sort:\s*\[\s*([A-Z_]+)/.exec(q) || [])[1];
      if (sort === 'SCORE_DESC') r.sort((a, b) => b.averageScore - a.averageScore);
      const total = r.length;
      return J({ Page: { pageInfo: { hasNextPage: pg * per < total, total }, media: r.slice((pg - 1) * per, pg * per) } });
    }
    if (/Media\s*\(/.test(q)) {
      const m = S.db.find((x) => x.id === v.id) || S.db[0];
      return J({ Media: { ...m, bannerImage: null, description: 'd', meanScore: 70, favourites: 1, duration: 24,
        studios: { nodes: [], edges: [] }, tags: [], trailer: null, source: 'ORIGINAL', countryOfOrigin: 'JP',
        externalLinks: [], synonyms: [], startDate: { year: 2026, month: 1, day: 1 }, endDate: null,
        characters: { edges: [] }, relations: { edges: [] }, recommendations: { edges: [] }, rankings: [], stats: null, staff: { edges: [] } } });
    }
    return J({ Page: { pageInfo: { hasNextPage: false, total: 0 }, media: [] } });
  };
}

async function boot(b, opts = {}) {
  const S = { db: makeDB(), log: [] };
  const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, locale: opts.locale, timezoneId: opts.timezoneId });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  if (opts.clock) await page.clock.install({ time: opts.clock });
  const prefs = { theme: 'dark', themeId: 'iris', landing: 'search', ...(opts.prefs || {}) };
  if (!opts.guest && !prefs.accessToken) prefs.accessToken = 'TOK';
  await page.addInitScript((p) => {
    if (sessionStorage.getItem('seeded')) return;
    localStorage.setItem('anilog-prefs', JSON.stringify(p));
    sessionStorage.setItem('seeded', '1');
  }, prefs);
  await page.route('**/*', handler(S, opts));
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(opts.settle ?? 1500);
  return { page, S, ctx };
}
const type = (p, t) => p.evaluate((t) => {
  const i = document.getElementById('search-input');
  i.value = t;
  i.dispatchEvent(new Event('input', { bubbles: true }));
}, t);
// Scroll a list to its end, page by page, until it says so (the request
// budget paces pages, so a fixed number of scrolls isn't enough).
async function scrollToEnd(page, scrollSel, gridSel, maxMs = 20000) {
  const until = Date.now() + maxMs;
  while (Date.now() < until) {
    const end = await page.evaluate(([s, g]) => {
      const el = s === '#content' ? document.getElementById('content') : document.querySelector(s);
      el.scrollTop = el.scrollHeight;
      return /end of list/.test(document.querySelector(g + ' .scroll-sentinel')?.textContent || '');
    }, [scrollSel, gridSel]);
    if (end) return true;
    await page.waitForTimeout(300);
  }
  return false;
}
const searches = (S, pred = () => true) => S.log.filter((l) => /pageInfo \{ hasNextPage total \}/.test(l.q) && pred(l.v));

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- The filter sheet is a draft ----------------------------------------
  console.log('Search: the filter sheet');
  {
    const { page, S, ctx } = await boot(b);
    await page.evaluate(() => document.getElementById('filter-btn').click());
    await page.waitForTimeout(500);
    await page.evaluate(() => document.querySelector('#filter-sheet .chip[data-facet="genres"][data-value="Action"]').click());
    const pressed = await page.evaluate(() =>
      document.querySelector('#filter-sheet .chip[data-facet="genres"][data-value="Action"]').getAttribute('aria-pressed'));
    check('a sheet chip says it is pressed', pressed === 'true', pressed);
    // Dismiss with Escape: nothing was applied, so nothing may show as set.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => ({
      open: document.getElementById('filter-modal').classList.contains('visible'),
      on: document.getElementById('filter-btn').classList.contains('on'),
      chips: document.querySelectorAll('#filter-active .recent-chip').length,
      label: document.getElementById('filter-btn').getAttribute('aria-label'),
      pre: !document.getElementById('search-pre').classList.contains('hidden'),
    }));
    check('dismissing the sheet applies nothing', !after.open && !after.on && after.chips === 0 && after.pre, JSON.stringify(after));

    // Reopen: the draft starts from what's applied (nothing), not the dropped tap.
    await page.evaluate(() => document.getElementById('filter-btn').click());
    await page.waitForTimeout(400);
    check('reopened sheet starts from the applied filters', await page.evaluate(() =>
      !document.querySelector('#filter-sheet .chip.active[data-facet="genres"]')));

    // A tap keeps the Year list where it was scrolled, and the tag field focus.
    const yr = await page.evaluate(() => {
      const box = document.querySelector('#filter-sheet [data-section="year"] .filter-chips');
      const chip = box.querySelector('[data-value="2000"]');
      // New's years run sideways.
      const way = box.scrollWidth > box.clientWidth + 1 ? 'scrollLeft' : 'scrollTop';
      box[way] = way === 'scrollLeft' ? chip.offsetLeft - 20 : chip.offsetTop - box.offsetTop - 20;
      const before = box[way];
      chip.click();
      const now = document.querySelector('#filter-sheet [data-section="year"] .filter-chips');
      return { before, after: now[way], same: now === box, active: chip.classList.contains('active') };
    });
    check('tapping a year keeps the year list scrolled', yr.same && yr.before > 0 && yr.after === yr.before && yr.active, JSON.stringify(yr));
    await page.click('#filter-tag-search');
    await page.keyboard.type('Tag 1');
    await page.waitForTimeout(200);
    await page.evaluate(() => {
      document.getElementById('filter-tag-search').focus();
      document.querySelector('#filter-sheet [data-section="tags"] .chip').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    check('tapping a tag leaves the tag search focused', await page.evaluate(() => document.activeElement?.id === 'filter-tag-search'));

    // Min score 60+ asks for > 59.
    await page.evaluate(() => {
      document.querySelector('#filter-sheet .chip[data-facet="year"].active')?.click();
      document.querySelector('#filter-sheet .chip.active[data-facet="tags"]')?.click();
      document.querySelector('#filter-sheet .chip[data-facet="minScore"][data-value="60"]').click();
      document.getElementById('filter-apply-btn').click();
    });
    await page.waitForTimeout(900);
    const ms = searches(S).pop();
    check('"60+" is sent as averageScore_greater 59', ms?.v.minScore === 59, JSON.stringify(ms?.v));
    const bar = await page.evaluate(() => ({
      label: document.getElementById('filter-btn').getAttribute('aria-label'),
      chip: document.querySelector('#filter-active .recent-chip')?.tagName,
    }));
    check('the filter button names its count', bar.label === 'Filters (1 active)', bar.label);
    check('bar chips are buttons', bar.chip === 'BUTTON', bar.chip);
    await page.evaluate(() => document.getElementById('filter-chip-clear').click());
    await page.waitForTimeout(500);

    // Sort alone is a browse, and shows on the bar.
    await page.evaluate(() => document.getElementById('filter-btn').click());
    await page.waitForTimeout(300);
    await page.evaluate(() => {
      document.querySelector('#filter-sheet .chip[data-facet="sort"][data-value="SCORE_DESC"]').click();
      document.getElementById('filter-apply-btn').click();
    });
    await page.waitForTimeout(1000);
    const so = await page.evaluate(() => ({
      results: document.getElementById('search-results').classList.contains('visible'),
      cards: document.querySelectorAll('#search-grid .card[data-media-id]').length,
      chip: document.querySelector('#filter-active .recent-chip')?.textContent.trim(),
    }));
    check('a sort on its own browses everything by it', so.results && so.cards > 0 && /Top Rated/.test(so.chip || ''), JSON.stringify(so));

    // An explicit sort is not re-ranked by title.
    await type(page, 'show');
    await page.waitForTimeout(1200);
    const scores = await page.evaluate(() => [...document.querySelectorAll('#search-grid .card .card-facts')]
      .map((e) => parseFloat(e.textContent.match(/★\s*([\d.]+)/)?.[1])));
    check('Top Rated stays in score order with text typed', scores.length > 5 && scores.every((s, i) => !i || s <= scores[i - 1]),
      scores.slice(0, 12).join(' '));
    check('no page errors', page.errors.length === 0, page.errors.join(' | '));
    await ctx.close();
  }

  // ---- Counts belong to the current query ---------------------------------
  console.log('Search: counts, typing over a request, failures');
  {
    const { page, S, ctx } = await boot(b, {
      delay: (q, v) => (v.s === 'show' ? 1500 : v.s === 'fr' ? 600 : 0),
      fail: (q, v) => v.s === 'boom',
    });
    await type(page, 'show');
    await page.waitForTimeout(500);
    await type(page, 'show 1');
    await page.waitForTimeout(2500);
    const total = S.db.filter((m) => m.title.romaji.toLowerCase().includes('show 1')).length;
    const shown = await page.evaluate(() => document.getElementById('filter-result-count').textContent.trim());
    check('the count is the current query\'s, not a slower earlier one', shown === `${total} results`, `"${shown}" vs ${total}`);

    // Typing over a search in flight: no NoModificationAllowedError.
    await type(page, 'fr');
    await page.waitForTimeout(700);
    await type(page, 'fri');
    await page.waitForTimeout(1500);
    check('typing over a request in flight throws nothing', page.errors.length === 0, page.errors.join(' | '));

    // A failing query: one chain of attempts, an honest message, no stale count.
    const before = S.log.length;
    await type(page, 'boom');
    await page.waitForTimeout(9000);
    const boom = S.log.slice(before).filter((l) => l.v.s === 'boom').length;
    const f = await page.evaluate(() => ({
      text: document.querySelector('#search-grid .scroll-sentinel')?.textContent.replace(/\s+/g, ' ').trim(),
      count: document.getElementById('filter-result-count').textContent,
    }));
    check('a failed first page is not fetched a second time by itself', boom > 0 && boom <= 3, `${boom} requests`);
    check('it says "Couldn\'t load." (nothing loaded is not "more")', /Couldn.t load\. Retry/.test(f.text) && !/more/.test(f.text), f.text);
    check('no count from an earlier query over the failure', f.count === '', `"${f.count}"`);

    // Scroll resets for a new query.
    await type(page, 'show');
    await page.waitForTimeout(2500);
    await page.evaluate(() => { document.getElementById('content').scrollTop = 3000; });
    await type(page, 'show 2');
    await page.waitForTimeout(900);
    check('a new query starts at the top', await page.evaluate(() => document.getElementById('content').scrollTop) === 0);
    await ctx.close();
  }

  // ---- Recent searches ----------------------------------------------------
  console.log('Search: recent searches');
  {
    const { page, ctx } = await boot(b);
    await type(page, 'nar');
    await page.waitForTimeout(600);
    await type(page, 'naruto');
    await page.waitForTimeout(3500);
    const r1 = await page.evaluate(() => state.recentSearches.slice());
    check('a prefix typed on the way is not kept; the settled query is', r1.length === 1 && r1[0] === 'naruto', JSON.stringify(r1));
    await page.evaluate(() => document.getElementById('search-input').focus());
    await type(page, 'show 12');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    const r2 = await page.evaluate(() => ({ recent: state.recentSearches.slice(), focus: document.activeElement?.id }));
    check('Enter keeps the query at once and puts the keyboard away', r2.recent[0] === 'show 12' && r2.focus !== 'search-input', JSON.stringify(r2));
    // Back to the carousels: chips are buttons, × removes by keyboard too.
    await page.evaluate(() => document.getElementById('search-clear').click());
    await page.waitForTimeout(400);
    const chips = await page.evaluate(() => ({
      labels: [...document.querySelectorAll('#recent-chips .recent-chip-label')].map((e) => e.tagName),
      x: [...document.querySelectorAll('#recent-chips .recent-chip-x')].map((e) => e.getAttribute('aria-label')),
    }));
    check('recent chips are a query button and a labelled remove button',
      chips.labels.length === 2 && chips.labels.every((t) => t === 'BUTTON') && /Remove show 12/.test(chips.x[0] || ''), JSON.stringify(chips));
    await page.focus('#recent-chips .recent-chip-x');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(200);
    check('× removes from the keyboard', await page.evaluate(() => state.recentSearches.join()) === 'naruto');
    await ctx.close();
  }

  // ---- Cards from the keyboard, Top 100 -----------------------------------
  console.log('Search: cards and Top 100');
  {
    const { page, ctx } = await boot(b);
    const card = await page.evaluate(() => {
      const c = document.querySelector('#trending-row .card[data-media-id]');
      return c && { role: c.getAttribute('role'), tab: c.tabIndex };
    });
    check('a card is a focusable button', card?.role === 'button' && card.tab === 0, JSON.stringify(card));
    await page.focus('#trending-row .card[data-media-id]');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    check('Enter on a card opens the show', await page.evaluate(() => topPage()?.id === 'detail-overlay'));
    await page.evaluate(() => closeAllPages());
    await page.evaluate(() => document.getElementById('search-top-link').click());
    await page.waitForTimeout(800);
    await scrollToEnd(page, '#category-overlay .overlay-body', '#category-grid');
    const top = await page.evaluate(() => ({
      n: document.querySelectorAll('#category-grid .card[data-media-id]').length,
      end: document.querySelector('#category-grid .scroll-sentinel')?.textContent.trim(),
    }));
    check('Top 100 stops at 100', top.n === 100 && /end of list/.test(top.end), JSON.stringify(top));
    await ctx.close();
  }

  // ---- Seasonal grid ------------------------------------------------------
  console.log('Seasonal: the grid');
  {
    const { page, S, ctx } = await boot(b, { prefs: { landing: 'seasonal', seasonalView: 'grid' } });
    await scrollToEnd(page, '#content', '#seasonal-grid');
    await page.evaluate(() => { document.getElementById('content').scrollTop = 3000; });
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => ({ n: document.querySelectorAll('#seasonal-grid .card[data-media-id]').length,
      y: document.getElementById('content').scrollTop }));
    const reqs = S.log.length;
    await page.evaluate(() => switchTab('home'));
    await page.waitForTimeout(300);
    await page.evaluate(() => switchTab('seasonal'));
    await page.waitForTimeout(600);
    const after = await page.evaluate(() => ({ n: document.querySelectorAll('#seasonal-grid .card[data-media-id]').length,
      y: document.getElementById('content').scrollTop }));
    check('coming back keeps every page and the place', before.n > 25 && after.n === before.n && after.y === before.y,
      `${JSON.stringify(before)} → ${JSON.stringify(after)}`);
    // Re-picking the ticked sort changes nothing.
    await page.evaluate(() => document.getElementById('seasonal-sort-btn').click());
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector('#sort-list .sort-option[aria-pressed="true"]').click());
    await page.waitForTimeout(500);
    const same = await page.evaluate(() => document.querySelectorAll('#seasonal-grid .card[data-media-id]').length);
    check('re-picking the current sort keeps the grid', same === before.n && S.log.slice(reqs).filter((l) => /media\(season/.test(l.q)).length === 0,
      `${same} cards`);
    check('sort options are buttons', await page.evaluate(() => document.querySelector('#sort-list .sort-option')?.tagName === 'BUTTON'));

    // An empty season.
    // The picker goes one year past this one, whatever year the test runs in.
    await page.evaluate(() => { shownSeason.year = state.seasonYear + 1; shownSeason.season = 'FALL'; loadSeasonal(); });
    await page.waitForTimeout(300);
    const nextOff = await page.evaluate(() => document.getElementById('season-next').disabled);
    check('the next arrow stops at the last season the picker offers', nextOff);
    const far = await page.evaluate(() => { shownSeason.year = state.seasonYear + 5; loadSeasonal(); return shownSeason.year; });
    await page.waitForTimeout(800);
    const empty = await page.evaluate(() => document.querySelector('#seasonal-grid .scroll-sentinel .state-panel')?.textContent.trim());
    check('an empty season says so', (empty || '').includes(`Nothing listed for Fall ${far}`), empty);
    check('no page errors', page.errors.length === 0, page.errors.join(' | '));
    await ctx.close();
  }

  console.log('Seasonal: rate limit and failure');
  {
    const { page, ctx } = await boot(b, { prefs: { landing: 'seasonal', seasonalView: 'grid' }, settle: 3000,
      limit: (q) => /media\(season: \$season/.test(q) });
    const n = await page.evaluate(() => {
      const el = document.querySelector('#seasonal-grid > .api-wait');
      const r = el?.getBoundingClientRect();
      return el && { hidden: el.hidden, top: Math.round(r.top), text: el.textContent, vh: innerHeight };
    });
    check('the rate-limit note is on screen, above the placeholders', n && !n.hidden && n.top > 0 && n.top < n.vh && /limiting/.test(n.text),
      JSON.stringify(n));
    const live = await page.evaluate(() => document.getElementById('api-wait-live')?.textContent || '');
    await page.waitForTimeout(2100);
    const live2 = await page.evaluate(() => document.getElementById('api-wait-live')?.textContent || '');
    check('the countdown is announced once, not every second', /limiting/.test(live) && live === live2, `"${live}"`);
    await ctx.close();
  }
  {
    const { page, ctx } = await boot(b, { prefs: { landing: 'seasonal', seasonalView: 'grid' }, settle: 7000,
      fail: (q) => /media\(season: \$season/.test(q) });
    const t = await page.evaluate(() => document.querySelector('#seasonal-grid .scroll-sentinel')?.textContent.replace(/\s+/g, ' ').trim());
    check('a failed first page says "Couldn\'t load."', /^Couldn.t load\. Retry$/.test(t || ''), t);
    await ctx.close();
  }

  // ---- Schedule -----------------------------------------------------------
  console.log('Seasonal: the schedule');
  {
    const day = 86400;
    const mk = (i, at) => ({ id: 5000 + i, type: 'ANIME', title: { userPreferred: `Air ${i}`, english: `Air ${i}`, romaji: `Air ${i}` },
      coverImage: { large: IMG, color: '#335577' }, format: 'TV', episodes: 12, status: 'RELEASING',
      nextAiringEpisode: { airingAt: at, episode: 3, timeUntilAiring: at - NOW() }, mediaListEntry: null });
    const now = NOW();
    const airing = [mk(0, now - 1800), ...Array.from({ length: 14 }, (_, i) => mk(i + 1, now + 3600 + Math.floor(i / 2) * day))];
    // Signed in, but the account isn't known yet (first launch after OAuth).
    const { page, ctx } = await boot(b, { airing, watching: airing.slice(1, 6), viewerDelay: 1500, settle: 400,
      prefs: { landing: 'seasonal', seasonalView: 'schedule', scheduleScope: 'mine' } });
    const early = await page.evaluate(() => document.getElementById('schedule-days').textContent);
    check('a signed-in user waiting on their account isn\'t told to sign in', !/Sign in/i.test(early), early.trim().slice(0, 60));
    await page.waitForTimeout(2500);
    const drawn = await page.evaluate(() => document.querySelectorAll('#schedule-days .list-row-wrap').length);
    check('the schedule draws when the account arrives', drawn === 5, `${drawn} rows`);

    await page.evaluate(() => document.querySelector('#schedule-scope-seg [data-scope="all"]').click());
    await page.waitForTimeout(900);
    const all = await page.evaluate(() => ({
      ids: [...document.querySelectorAll('#schedule-days .list-row-wrap')].map((e) => +e.dataset.mediaId),
      pressed: document.querySelector('#schedule-scope-seg [data-scope="all"]').getAttribute('aria-pressed'),
    }));
    check('an episode that already aired is not listed', all.ids.length === 14 && !all.ids.includes(5000), `${all.ids.length} rows`);
    check('the scope switch says which is pressed', all.pressed === 'true');

    const chips = await page.evaluate(() => [...document.querySelectorAll('#day-rail .day-chip')].map((c) => c.dataset.day));
    const target = chips[chips.length - 2];
    await page.evaluate((d) => document.querySelector(`#day-rail .day-chip[data-day="${d}"]`).click(), target);
    await page.waitForTimeout(1500);
    const act = await page.evaluate(() => ({
      day: document.querySelector('#day-rail .day-chip.active')?.dataset.day,
      cur: document.querySelector('#day-rail .day-chip[aria-current="true"]')?.dataset.day,
      type: document.querySelector('#day-rail .day-chip')?.getAttribute('type'),
    }));
    check('the tapped day is the one highlighted after the scroll', act.day === target && act.cur === target, JSON.stringify(act));
    check('day chips are type=button', act.type === 'button');
    await page.evaluate(() => { document.getElementById('content').scrollTop = 0; });
    await page.waitForTimeout(500);
    await page.evaluate(() => { const c = document.getElementById('content'); c.scrollTop = c.scrollHeight; });
    await page.waitForTimeout(800);
    const last = await page.evaluate(() => document.querySelector('#day-rail .day-chip.active')?.dataset.day);
    check('scrolled to the bottom, the last day is active', last === chips[chips.length - 1], `${last} vs ${chips[chips.length - 1]}`);
    check('no page errors', page.errors.length === 0, page.errors.join(' | '));
    await ctx.close();
  }

  // Midnight passes with the app open; English day names on a German phone.
  {
    const start = new Date('2026-12-16T23:50:00Z').getTime();
    const mk = (i, at) => ({ id: 5100 + i, type: 'ANIME', title: { userPreferred: `Late ${i}`, english: `Late ${i}`, romaji: `Late ${i}` },
      coverImage: { large: IMG, color: '#335577' }, format: 'TV', episodes: 12, status: 'RELEASING',
      nextAiringEpisode: { airingAt: at, episode: 3, timeUntilAiring: 0 }, mediaListEntry: null });
    const t0 = Math.floor(start / 1000);
    const airing = [mk(0, t0 + 300), mk(1, t0 + 3 * 3600 + 600), mk(2, t0 + 26 * 3600)];
    const { page, ctx } = await boot(b, { airing, guest: true, clock: start, timezoneId: 'UTC', locale: 'de-DE',
      prefs: { landing: 'seasonal', seasonalView: 'schedule' } });
    // Classic writes "Today · Wednesday", New "Today, Wednesday".
    const sep = NEW ? ', ' : ' · ';
    const t1 = await page.evaluate(() => document.querySelector('#schedule-days .section-title')?.textContent);
    check('day names are English whatever the device locale', t1 === `Today${sep}Wednesday`, t1);
    await page.clock.fastForward('03:00:00');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(800);
    const t2 = await page.evaluate(() => ({
      title: document.querySelector('#schedule-days .section-title')?.textContent,
      ids: [...document.querySelectorAll('#schedule-days .list-row-wrap')].map((e) => +e.dataset.mediaId),
    }));
    check('after midnight, Today is the new day and last night\'s episode is gone',
      t2.title === `Today${sep}Thursday` && !t2.ids.includes(5100), JSON.stringify(t2));
    await ctx.close();
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close();
  process.exit(fails ? 1 : 0);
})();
