// The Home tab: the list dropdown in the bar title, the list/grid switch, sort,
// the bar sharing its corner with the floating bell, and the four list styles
// with the Cover Colours tint.
//
// What this guards:
//  - the counts are the server's truth, and a FAILED count is not a zero
//  - the list dropdown switches with one list request and no sideways scroll
//  - grid view renders cards, survives a reload, and its retry panel spans
//    the whole grid instead of one cell
//  - every style renders in list and grid, with and without the tint, and a
//    swipe still writes +1 and repaints in the SAME style
//  - a cover colour that isn't a hex colour can't inject CSS
//  - All excludes custom lists (they repeat entries already under a status)
//  - the bar's controls never slide under the bell
//  - one-line titles keep every row the same height
//
// On New the same list is Library: tabs instead of the dropdown, posters or
// rows instead of the five styles. Its bell is on Home, where Back lands.
const { chromium } = require('playwright');
const { NEW, openLibrary, homeReady, skip } = require('./ui');
const { makeState, handler, STATUSES } = require('./anilist-fake');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const BASE = { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK' };

async function boot(b, prefs = {}, wrap) {
  const S = makeState();
  const page = await b.newPage({ viewport: { width: 393, height: 852 } });
  // Seed once per tab. addInitScript runs on EVERY navigation, so a plain
  // setItem here would overwrite whatever the app saved and make a reload
  // test meaningless. sessionStorage survives the reload; a fresh tab doesn't.
  await page.addInitScript((p) => {
    if (sessionStorage.getItem('seeded')) return;
    localStorage.setItem('anilog-prefs', JSON.stringify(p));
    sessionStorage.setItem('seeded', '1');
  }, { ...BASE, ...prefs });
  const seen = [];
  const h = handler(S, { onRequest: (q, v) => seen.push({ q, v }) });
  await page.route('**/*', wrap ? wrap(h, S) : h);
  await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(2600);
  return { page, S, seen };
}

// Server truth, from the fake's own state.
const truth = (S) => {
  const c = {}; let total = 0;
  for (const e of S.entries.values()) { c[e.status] = (c[e.status] || 0) + 1; total++; }
  c.ALL = total;
  return c;
};
// What New's Home should have waiting: watching, with fewer than the fake's
// eight aired episodes seen.
const waiting = (S) => [...S.entries].filter(([, e]) => ['CURRENT', 'REPEATING'].includes(e.status) && e.progress < 8)
  .map(([id]) => id).sort().join();
const LANDING = NEW ? 'today' : 'home';

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- list dropdown and counts ------------------------------------------------
  console.log(NEW ? 'List tabs' : 'List dropdown');
  if (NEW) {
    const { page, S, seen } = await boot(b, { listStatus: 'CURRENT' });
    const t = truth(S);
    check('Home has what is waiting', await homeReady(page) && await page.evaluate(() =>
      [...document.querySelectorAll('.deck-card')].map(c => +c.dataset.mediaId).sort().join()) === waiting(S), waiting(S));
    await openLibrary(page, { settle: 2000 });
    const look = () => page.evaluate(() => {
      const rail = document.getElementById('lib-rail');
      const box = rail.getBoundingClientRect();
      const on = rail.querySelector('.active')?.getBoundingClientRect();
      const content = document.getElementById('content');
      return {
        status: state.listStatus,
        tabs: [...rail.querySelectorAll('[data-status]')].map(c => ({ v: c.dataset.status,
          n: c.querySelector('.chip-n')?.textContent ?? null, on: c.getAttribute('aria-pressed') === 'true' })),
        seen: !!on && on.left >= box.left - 1 && on.right <= box.right + 1,
        wide: content.scrollWidth - content.clientWidth,
        rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
        picker: document.getElementById('list-status-btn').checkVisibility(),
      };
    });
    const l = await look();
    check('every list is a tab', l.tabs.length === STATUSES.length + 1
      && [...STATUSES, 'ALL'].every(v => l.tabs.some(o => o.v === v)), l.tabs.map(o => o.v).join());
    check('each tab shows its server count', l.tabs.length > 0 && l.tabs.every(o => o.n === String(t[o.v] || 0)),
      l.tabs.map(o => `${o.v}=${o.n}/${t[o.v] || 0}`).join(' '));
    check('the current list is the pressed tab, and the only picker', l.tabs.filter(o => o.on).map(o => o.v).join() === 'CURRENT'
      && !l.picker, JSON.stringify(l));
    check('rows are the current list', l.rows === t.CURRENT, `${l.rows} rows, server has ${t.CURRENT}`);

    // The last tab starts off the side of the screen; picked, it must be on it.
    for (const v of ['COMPLETED', 'ALL']) {
      seen.length = 0;
      if (v === 'ALL') check('(ALL\'s tab was off the side)', await page.evaluate(() => document.querySelector('#lib-rail [data-status="ALL"]')
        .getBoundingClientRect().left > document.getElementById('lib-rail').getBoundingClientRect().right - 10));
      await page.evaluate((v) => document.querySelector(`#lib-rail [data-status="${v}"]`).click(), v);
      await page.waitForTimeout(1200);
      const a = await look();
      check(`picking ${v} switches to it`, a.status === v && a.tabs.filter(o => o.on).map(o => o.v).join() === v, a.status);
      check(`${v}: rows are the picked list`, a.rows === t[v], `${a.rows} rows, server has ${t[v]}`);
      check(`${v}: its tab is in view, and only the tabs scroll sideways`, a.seen && a.wide <= 0, `in view ${a.seen}, page +${a.wide}px`);
      const reqs = seen.filter(r => r.q.includes('MediaListCollection') && r.q.includes('progress')
        && (v === 'ALL' ? !r.v.status && !r.q.includes('status_in') : r.v.status === v)).length;
      check(`${v}: switching is one list request`, reqs === 1, `${reqs}`);
    }
    await page.close();
  } else {
    const { page, S, seen } = await boot(b, { listStatus: 'CURRENT' });
    const t = truth(S);
    await page.waitForTimeout(800);   // the counts are on the low-priority lane
    const title = await page.evaluate(() => ({
      label: document.getElementById('list-status-label').textContent,
      count: document.getElementById('list-status-count').textContent,
      shown: getComputedStyle(document.getElementById('list-status-btn')).display !== 'none',
      rail: !!document.getElementById('status-rail'),
    }));
    check('title is the list name and its count', title.shown && title.label === 'Watching'
      && title.count === String(t.CURRENT), JSON.stringify(title));
    check('no sideways-scrolling rail any more', !title.rail);

    await page.evaluate(() => document.getElementById('list-status-btn').click());
    await page.waitForTimeout(400);
    const sheet = await page.evaluate(() => ({
      open: document.getElementById('sort-modal').classList.contains('visible'),
      title: document.getElementById('sort-modal-title').textContent,
      opts: [...document.querySelectorAll('#sort-list .sort-option')].map(o => ({
        v: o.dataset.value,
        n: o.querySelector('.sort-option-count')?.textContent ?? null,
        on: !!o.querySelector('.sort-option-check'),
      })),
    }));
    check('dropdown opens the list sheet', sheet.open && sheet.title === 'My List', JSON.stringify(sheet.title));
    check('every list is in the sheet, all visible at once', sheet.opts.length === STATUSES.length + 1,
      sheet.opts.map(o => o.v).join(','));
    check('each list shows its server count', sheet.opts.every(o => o.n === String(t[o.v] || 0)),
      sheet.opts.map(o => `${o.v}=${o.n}/${t[o.v] || 0}`).join(' '));
    check('current list is ticked', sheet.opts.filter(o => o.on).map(o => o.v).join() === 'CURRENT');

    seen.length = 0;
    await page.evaluate(() => document.querySelector('#sort-list .sort-option[data-value="COMPLETED"]').click());
    await page.waitForTimeout(1200);
    const after = await page.evaluate(() => ({
      status: state.listStatus,
      label: document.getElementById('list-status-label').textContent,
      count: document.getElementById('list-status-count').textContent,
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      sheetOpen: document.getElementById('sort-modal').classList.contains('visible'),
    }));
    check('picking a list switches to it and closes the sheet', after.status === 'COMPLETED'
      && after.label === 'Completed' && !after.sheetOpen, JSON.stringify(after));
    check('title count follows', after.count === String(t.COMPLETED), `${after.count} / ${t.COMPLETED}`);
    check('rows are the picked list', after.rows === t.COMPLETED, `${after.rows} rows, server has ${t.COMPLETED}`);
    const listReqs = seen.filter(r => r.q.includes('MediaListCollection') && r.v.status === 'COMPLETED').length;
    check('switching is one list request', listReqs === 1, `${listReqs}`);
    await page.close();
  }

  // ---- a failed count is not zero ------------------------------------------
  console.log('Counts fail');
  {
    let refused = 0;
    const { page } = await boot(b, { listStatus: 'CURRENT' }, (h) => async (route) => {
      const q = JSON.parse(route.request().postData() || '{}').query || '';
      if (q.includes('isCustomList entries { mediaId status }')) { refused++; return route.abort('failed'); }
      return h(route);
    });
    await openLibrary(page);
    await page.waitForTimeout(3500);
    if (!NEW) await page.evaluate(() => document.getElementById('list-status-btn').click());
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => ({
      title: document.getElementById('list-status-count').textContent,
      sheetCounts: [...document.querySelectorAll('#sort-list .sort-option-count')].map(e => e.textContent),
      opts: document.querySelectorAll('#sort-list .sort-option').length,
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      tabs: document.querySelectorAll('#lib-rail [data-status]').length,
      tabCounts: [...document.querySelectorAll('#lib-rail .chip-n')].map(e => e.textContent),
    }));
    if (NEW) {
      check('tabs name every list without claiming zeros', refused > 0 && r.tabs === STATUSES.length + 1 && r.tabCounts.length === 0,
        `${refused} refused, ${r.tabs} tabs, counts ${JSON.stringify(r.tabCounts)}`);
    } else {
      check('title shows no count rather than a wrong one', r.title === '', JSON.stringify(r.title));
      check('sheet lists every list without claiming zeros', r.opts === STATUSES.length + 1 && r.sheetCounts.length === 0,
        JSON.stringify(r.sheetCounts));
    }
    check('the list itself still loads', r.rows > 0, `${r.rows} rows`);
    await page.close();
  }

  // ---- the Grid style ------------------------------------------------------------
  // Grid is the fifth List Style; the List bar has no view switch any more.
  // New has two views, posters and rows, and the switch between them is there.
  console.log(NEW ? 'Posters and rows' : 'Grid style');
  if (NEW) {
    const { page, S } = await boot(b, { listStatus: 'CURRENT', libView: 'list' });
    // By the nav button alone: openLibrary would set the view being tested.
    const toLibrary = async () => { await page.click('.nav-btn[data-tab="home"]'); await page.waitForTimeout(1200); };
    const look = () => page.evaluate(() => ({
      view: state.libView, saved: JSON.parse(localStorage.getItem('anilog-prefs')).libView,
      cards: document.querySelectorAll('#my-list-grid .list-card').length,
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      swipe: document.querySelectorAll('#my-list-grid .list-row-action-add').length,
      cls: document.getElementById('my-list-grid').className,
      says: document.getElementById('lib-view-btn').getAttribute('aria-label'),
    }));
    await toLibrary();
    const rows = await look();
    const watching = truth(S).CURRENT;
    check('opens as the saved view, rows', rows.rows === watching && rows.cards === 0, JSON.stringify(rows));
    check('the bar has sort and the view switch', await page.evaluate(() =>
      [...document.querySelectorAll('#list-actions > *')].filter(e => e.checkVisibility()).map(e => e.id).join()) === 'list-sort-btn,lib-view-btn');
    await page.click('#lib-view-btn');
    await page.waitForTimeout(900);
    const g = await look();
    check('the switch renders a poster per entry and no rows', g.cards === watching && g.rows === 0, JSON.stringify(g));
    check('posters use the list-grid columns', /\blist-grid\b/.test(g.cls) && /\blst-grid\b/.test(g.cls), g.cls);
    check('the switch now offers the other view, and is saved', g.says && g.says !== rows.says && g.saved === 'grid', JSON.stringify(g));
    // Each poster against the server: how many are ready, or how far you are.
    const posters = await page.evaluate(() => [...document.querySelectorAll('#my-list-grid .list-card')].map(c => ({
      id: +c.dataset.mediaId, text: c.querySelector('.card-sub').textContent,
      fill: Math.round(c.querySelector('.poster-bar i')?.getBoundingClientRect().width ?? -1),
      full: Math.round(c.querySelector('.poster-bar')?.getBoundingClientRect().width ?? 0) })));
    check('posters say how many episodes are ready', posters.length === watching
      && posters.every(c => new RegExp(`^${8 - S.entries.get(c.id).progress}\\b`).test(c.text)), JSON.stringify(posters));
    check('progress fills paint as far as you are', posters.some(c => c.fill > 0) && posters.every(c => c.full > 0
      && Math.abs(c.fill - c.full * S.entries.get(c.id).progress / 12) <= 1), JSON.stringify(posters));

    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(2600);
    await toLibrary();
    const re = await look();
    check('posters persist across reload', re.view === 'grid' && re.cards === watching && re.rows === 0, JSON.stringify(re));
    await page.click('#lib-view-btn');
    await page.waitForTimeout(900);
    const back = await look();
    check('the switch brings rows back with swipe targets', back.rows === watching && back.swipe === back.rows && back.cards === 0,
      JSON.stringify(back));
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(2600);
    await toLibrary();
    const again = await look();
    check('and rows persist too', again.view === 'list' && again.rows === watching && again.cards === 0, JSON.stringify(again));
    await page.close();
  } else {
    const { page, S } = await boot(b, { listStatus: 'CURRENT', listStyle: 'classic' });
    const bar = await page.evaluate(() => ({
      seg: !!document.getElementById('list-view-seg'),
      actions: [...document.querySelectorAll('#list-actions > *')].map(e => e.id),
    }));
    check('the List bar has no list/grid switch, just sort', !bar.seg && bar.actions.join() === 'list-sort-btn', JSON.stringify(bar));
    await page.evaluate(() => { switchTab('profile'); document.querySelector('#list-style-seg [data-style="grid"]').click(); switchTab('home'); });
    await page.waitForTimeout(900);
    const g = await page.evaluate(() => ({
      cards: document.querySelectorAll('#my-list-grid .list-card').length,
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      cls: document.getElementById('my-list-grid').className,
      progress: [...document.querySelectorAll('#my-list-grid .card-progress-n')].map(e => e.textContent),
      fills: [...document.querySelectorAll('#my-list-grid .card-progress-track i')]
        .map(e => Math.round(e.getBoundingClientRect().width)),
    }));
    const watching = truth(S).CURRENT;
    check('Grid renders a card per entry and no rows', g.cards === watching && g.rows === 0,
      `${g.cards} cards / ${g.rows} rows (server ${watching})`);
    check('grid uses the list-grid columns', /\blist-grid\b/.test(g.cls) && /\blst-grid\b/.test(g.cls), g.cls);
    check('cards show progress as a fraction', g.progress.length > 0 && g.progress.every(p => /^\d+\/(\d+|\?)$/.test(p)),
      JSON.stringify(g.progress));
    check('progress fills actually paint', g.fills.some(w => w > 0), JSON.stringify(g.fills));

    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(2600);
    const reloaded = await page.evaluate(() => ({
      style: state.listStyle,
      cards: document.querySelectorAll('#my-list-grid .list-card').length,
    }));
    check('Grid persists across reload', reloaded.style === 'grid' && reloaded.cards > 0, JSON.stringify(reloaded));

    await page.evaluate(() => document.querySelector('#list-style-seg [data-style="classic"]').click());
    await page.waitForTimeout(900);
    const back = await page.evaluate(() => ({
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      swipe: document.querySelectorAll('#my-list-grid .list-row-action-add').length,
      cards: document.querySelectorAll('#my-list-grid .list-card').length,
    }));
    check('a row style brings rows back with swipe targets', back.rows > 0 && back.swipe === back.rows && back.cards === 0,
      JSON.stringify(back));
    await page.close();
  }

  // Someone who had the old grid switch on lands on the Grid style.
  {
    const { page } = await boot(b, { listStatus: 'CURRENT', listView: 'grid', listStyle: 'ring' });
    if (NEW) { await page.click('.nav-btn[data-tab="home"]'); await page.waitForTimeout(1200); }
    const m = await page.evaluate(() => ({ style: state.listStyle, view: 'listView' in state,
      cards: document.querySelectorAll('#my-list-grid .list-card').length }));
    check('the old grid switch migrates to the Grid style', m.style === 'grid' && !m.view && m.cards > 0, JSON.stringify(m));
    await page.close();
  }

  // ---- grid failure panel spans the grid -----------------------------------
  console.log('Grid fails');
  {
    const { page } = await boot(b, { listStatus: 'CURRENT', listStyle: 'grid' }, (h) => async (route) => {
      const q = JSON.parse(route.request().postData() || '{}').query || '';
      if (q.includes('MediaListCollection') && q.includes('progress media')) return route.abort('failed');
      return h(route);
    });
    await openLibrary(page, { view: 'grid' });
    await page.waitForTimeout(4000);
    const r = await page.evaluate(() => {
      const grid = document.getElementById('my-list-grid');
      const panel = grid.querySelector('.state-panel');
      return {
        text: grid.textContent.replace(/\s+/g, ' ').trim().slice(0, 50),
        retry: !!grid.querySelector('.retry-btn'),
        panelW: panel ? Math.round(panel.getBoundingClientRect().width) : 0,
        gridW: Math.round(grid.getBoundingClientRect().width),
        asGrid: grid.classList.contains('list-grid'),
      };
    });
    if (NEW) check('it is the posters that failed', r.asGrid);
    check('failure says so with a retry', /Couldn.t load/.test(r.text) && r.retry, r.text);
    check('failure panel spans the whole grid, not one cell', r.panelW > r.gridW * 0.8, `${r.panelW}/${r.gridW}px`);
    await page.close();
  }

  // ---- All skips custom lists ------------------------------------------------
  console.log('All and custom lists');
  {
    // AniList returns custom lists alongside status lists when no status is
    // given; this fake adds one that repeats two entries.
    const { page, S } = await boot(b, { listStatus: 'ALL' }, (h, S) => async (route) => {
      const body = JSON.parse(route.request().postData() || '{}');
      const q = body.query || '', v = body.variables || {};
      // New's Home asks by status_in, and gets the custom list with it.
      if (q.includes('MediaListCollection') && !v.status && (NEW || !q.includes('status_in'))) {
        const orig = route.fulfill.bind(route);
        route.fulfill = async (opts) => {
          const json = JSON.parse(opts.body);
          const lists = json.data?.MediaListCollection?.lists || [];
          const dup = lists.flatMap(l => l.entries).slice(0, 2);
          lists.push({ name: 'Favourites', isCustomList: true, status: null, entries: dup });
          return orig({ ...opts, body: JSON.stringify(json) });
        };
      }
      return h(route);
    });
    if (NEW) {
      const ids = await page.evaluate(() => [...document.querySelectorAll('.deck-card')].map(c => +c.dataset.mediaId).sort().join());
      check('Home shows each show once', ids !== '' && ids === waiting(S), `${ids} / ${waiting(S)}`);
    }
    await openLibrary(page, { settle: 2000 });
    const r = await page.evaluate((sel) => ({
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      ids: [...document.querySelectorAll('#my-list-grid .list-row-wrap')].map(w => w.dataset.mediaId),
      allChip: document.querySelector(sel)?.textContent,
    }), NEW ? '#lib-rail [data-status="ALL"] .chip-n' : '#list-status-count');
    const total = truth(S).ALL;
    check('All shows each show once', r.rows === total && new Set(r.ids).size === r.ids.length,
      `${r.rows} rows, ${new Set(r.ids).size} unique, server ${total}`);
    check('All count in the title agrees with the rows', r.allChip === String(r.rows), `title ${r.allChip} / rows ${r.rows}`);
    if (NEW) {
      await openLibrary(page, { view: 'grid' });
      const ids = await page.evaluate(() => [...document.querySelectorAll('#my-list-grid .list-card')].map(c => c.dataset.mediaId));
      check('All as posters shows each show once', ids.length === total && new Set(ids).size === total, `${ids.length} posters, server ${total}`);
    }
    await page.close();
  }

  // ---- the bar and the bell --------------------------------------------------
  // The bell is the bar's last control: on its centre line, inside the gutter,
  // and scrolling away with it rather than floating over the list.
  console.log('Bar and bell');
  for (const [w, density] of [[360, 'compact'], [393, 'comfortable'], [430, 'spacious']]) {
    const S = makeState();
    const page = await b.newPage({ viewport: { width: w, height: 860 } });
    await page.addInitScript((p) => localStorage.setItem('anilog-prefs', JSON.stringify(p)), { ...BASE, density, listStatus: 'ALL' });
    await page.route('**/*', handler(S));
    await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'load' });
    await page.waitForTimeout(2400);
    // New keeps the bell on Home, beside the title; there are no controls there.
    const g = await page.evaluate(async (NEW) => {
      const bellEl = document.getElementById('notif-bell');
      const bell = bellEl.getBoundingClientRect();
      const acts = (NEW ? document.querySelector('#tab-today .list-bar-title') : document.getElementById('list-actions')).getBoundingClientRect();
      const bar = document.querySelector(NEW ? '#tab-today .list-bar' : '#tab-home .list-bar').getBoundingClientRect();
      const content = document.getElementById('content');
      content.scrollTop = 300;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const after = bellEl.getBoundingClientRect();
      return {
        inBar: !!bellEl.closest(NEW ? '#tab-today .list-bar' : '.list-bar') && bell.width > 0,
        gap: Math.round(bell.left - acts.right),
        dy: Math.round((acts.top + acts.height / 2) - (bell.top + bell.height / 2)),
        // New lines the icon up with the page's edge, so its tap area may sit
        // in the gutter: measure the icon.
        right: Math.round(bar.right - (NEW ? bellEl.querySelector('svg').getBoundingClientRect() : bell).right),
        scrolled: Math.round(bell.top - after.top), moved: content.scrollTop,
      };
    }, NEW);
    check(`${w}px: bell sits in the bar, after the controls, on their centre line`,
      g.inBar && g.gap >= 4 && Math.abs(g.dy) <= 1 && g.right >= 14, JSON.stringify(g));
    check(`${w}px: bell scrolls with the list`, g.moved > 0 && g.scrolled === g.moved, JSON.stringify(g));
    if (NEW) {
      await openLibrary(page);
      const l = await page.evaluate(() => {
        const box = (e) => e.getBoundingClientRect();
        const bar = box(document.querySelector('#tab-home .list-bar'));
        const title = box(document.querySelector('#tab-home .lib-title'));
        const acts = box(document.getElementById('list-actions'));
        return { shown: acts.width > 0, gap: Math.round(acts.left - title.right), right: Math.round(bar.right - acts.right),
          dy: Math.round((acts.top + acts.height / 2) - (title.top + title.height / 2)) };
      });
      check(`${w}px: Library's controls sit in its bar, after the title, on its centre line`,
        l.shown && l.gap >= 0 && l.right >= 14 && Math.abs(l.dy) <= 1, JSON.stringify(l));
    }
    await page.close();
  }

  // ---- the back gesture --------------------------------------------------------
  // One page, so back used to close the app. It now walks back through what's
  // open: the top layer, then the landing tab, then asks before leaving.
  // Run twice: with a CloseWatcher (Chrome on Android), where back must not
  // navigate at all — a history back makes Chrome slide in a stale screenshot
  // of this page first — and without one, on the history-entry fallback.
  for (const watcher of [true, false]) {
    console.log(`Back gesture (${watcher ? 'CloseWatcher' : 'history fallback'})`);
    const S = makeState();
    const page = await b.newPage({ viewport: { width: 393, height: 852 } });
    await page.addInitScript(({ p, watcher }) => {
      if (!watcher) delete window.CloseWatcher;
      window.__entriesAtLoad = history.length;   // before any app script runs
      localStorage.setItem('anilog-prefs', JSON.stringify(p));
    }, { p: BASE, watcher });
    await page.route('**/*', handler(S));
    await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'load' });
    await page.waitForTimeout(2400);
    await page.mouse.click(200, 400);           // a real gesture, as on a phone
    // The system back: a close request on the watcher, or a history back.
    const back = async () => {
      await page.evaluate(() => HAS_CLOSE_WATCHER ? backWatcher.requestClose() : history.back());
      await page.waitForTimeout(350);
    };
    const snap = () => page.evaluate(() => ({
      tab: state.activeTab,
      open: [...document.querySelectorAll('.overlay.visible, .modal-backdrop.visible')].map(e => e.id),
      armed: HAS_CLOSE_WATCHER ? !!backWatcher : !!(history.state && history.state.anilogTrap),
      pushed: history.length - window.__entriesAtLoad,
      toast: [...document.querySelectorAll('.toast-msg')].map(e => e.textContent).join('|'),
    }));
    check('uses the CloseWatcher when there is one', await page.evaluate(() => HAS_CLOSE_WATCHER) === watcher);
    await page.evaluate(() => { switchTab('search'); openMedia(1000); });
    await page.waitForTimeout(500);
    await page.evaluate(() => openSortModal('POPULARITY_DESC', () => {}));
    await page.waitForTimeout(300);
    const url = page.url();
    await back(); const a = await snap();
    check('back closes the sheet on top, leaving the page under it', a.open.join() === 'detail-overlay' && a.armed, JSON.stringify(a));
    await back(); const c = await snap();
    check('back closes the detail page', c.open.length === 0 && c.tab === 'search' && c.armed, JSON.stringify(c));
    await back(); const d = await snap();
    check('back from another tab goes to the landing tab', d.tab === LANDING && d.armed, JSON.stringify(d));
    await back(); const e = await snap();
    check('back on the landing tab asks first instead of closing', /again to close/.test(e.toast) && page.url() === url, JSON.stringify(e));
    await page.waitForTimeout(2200);
    const f = await snap();
    check('and re-arms once the prompt has gone', f.armed, JSON.stringify(f));
    if (watcher) {
      check('no history entries pushed, so Chrome has nothing to animate', f.pushed === 0, `pushed ${f.pushed}`);
      // Escape goes through the same watcher on a desktop keyboard; it must
      // close one layer, not two, and never switch tabs.
      await page.evaluate(() => { openMedia(1000); });
      await page.waitForTimeout(500);
      await page.evaluate(() => openSortModal('POPULARITY_DESC', () => {}));
      await page.waitForTimeout(300);
      await page.keyboard.press('Escape'); await page.waitForTimeout(350);
      const g = await snap();
      check('Escape closes only the top layer', g.open.join() === 'detail-overlay', JSON.stringify(g));
      await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.waitForTimeout(350);
      const h = await snap();
      check('Escape with nothing open does nothing', h.open.length === 0 && h.tab === LANDING && !h.toast, JSON.stringify(h));
    }
    await page.close();
  }

  // ---- coming back is smooth --------------------------------------------------
  // Returning to List used to wipe it to skeletons and jump to the top.
  // On New Back lands on Home, so Library is come back to by its button.
  console.log(NEW ? 'Returning to Home and Library' : 'Returning to List');
  if (NEW) {
    const { page } = await boot(b, { listStatus: 'ALL' });
    for (const [name, tab, box, view] of [['Home', 'today', 'today-body'], ['Library as rows', 'home', 'my-list-grid', 'list'],
      ['Library as posters', 'home', 'my-list-grid', 'grid']]) {
      if (view) await openLibrary(page, { view });
      const r = await page.evaluate(async ([tab, box]) => {
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const content = document.getElementById('content');
        const el = document.getElementById(box);
        content.scrollTop = 300;
        const before = content.scrollTop;
        document.querySelector('.nav-btn[data-tab="search"]').click(); await wait(300);
        let skeleton = false;
        const mo = new MutationObserver(() => { if (el.querySelector('.skeleton')) skeleton = true; });
        mo.observe(el, { childList: true, subtree: true });
        HAS_CLOSE_WATCHER ? backWatcher.requestClose() : history.back();
        await wait(600);
        const landed = state.activeTab;
        if (tab !== landed) { document.querySelector(`.nav-btn[data-tab="${tab}"]`).click(); await wait(600); }
        mo.disconnect();
        const restored = content.scrollTop, at = state.activeTab;
        let reloaded = false;
        const mo2 = new MutationObserver(() => { reloaded = true; });
        mo2.observe(el, { childList: true });
        document.querySelector(`.nav-btn[data-tab="${tab}"]`).click(); await wait(900);
        mo2.disconnect();
        return { before, restored, landed, at, skeleton, items: el.querySelectorAll('[data-media-id]').length, top: content.scrollTop, reloaded };
      }, [tab, box]);
      check(`back to ${name} keeps your place`, r.landed === 'today' && r.at === tab && r.before > 0
        && Math.abs(r.restored - r.before) <= 1, JSON.stringify(r));
      check(`back to ${name} doesn't flash placeholders over what you left`, r.items > 0 && !r.skeleton, JSON.stringify(r));
      check(`retapping scrolls ${name} to the top without reloading it`, r.top === 0 && !r.reloaded, JSON.stringify(r));
    }
    await page.close();
  } else {
    const { page } = await boot(b, { listStatus: 'ALL' });
    const r = await page.evaluate(async () => {
      const wait = (ms) => new Promise(r => setTimeout(r, ms));
      const content = document.getElementById('content');
      const grid = document.getElementById('my-list-grid');
      content.scrollTop = 400;
      const before = content.scrollTop;
      switchTab('search'); await wait(300);
      let skeleton = false;
      const mo = new MutationObserver(() => { if (grid.querySelector('.skeleton')) skeleton = true; });
      mo.observe(grid, { childList: true, subtree: true });
      HAS_CLOSE_WATCHER ? backWatcher.requestClose() : history.back();
      await wait(600);                      // the back gesture, to the landing tab
      mo.disconnect();
      const restored = content.scrollTop;
      const tab = state.activeTab;
      // Retapping the tab you're on: to the top, no reload.
      let reloaded = false;
      const mo2 = new MutationObserver(() => { reloaded = true; });
      mo2.observe(grid, { childList: true });
      document.querySelector('.nav-btn[data-tab="home"]').click(); await wait(900);
      mo2.disconnect();
      return { before, restored, tab, skeleton, top: content.scrollTop, reloaded };
    });
    check('back to List keeps your place', r.tab === 'home' && r.before > 0 && Math.abs(r.restored - r.before) <= 1, JSON.stringify(r));
    check('back to List doesn\'t flash placeholders over the list you left', !r.skeleton, JSON.stringify(r));
    check('retapping List scrolls to the top without reloading it', r.top === 0 && !r.reloaded, JSON.stringify(r));
    await page.close();
  }

  // ---- the tab is called List --------------------------------------------------
  if (NEW) {
    // Settings' opening-tab choices use the names on the nav.
    const { page } = await boot(b, {});
    const t = await page.evaluate(() => ({
      nav: [...document.querySelectorAll('.nav-btn')].map(n => n.textContent.trim()),
      landing: [...document.querySelectorAll('[data-landing]')].map(l => {
        const tab = { home: 'today', library: 'home' }[l.dataset.landing] || l.dataset.landing;
        return [l.textContent.trim(), document.querySelector(tab === 'social' ? '[data-you="social"]' : `.nav-btn[data-tab="${tab}"]`)?.textContent.trim()];
      }),
    }));
    check('every tab has its own name', t.nav.length === 5 && t.nav.every(Boolean) && new Set(t.nav).size === 5, t.nav.join());
    check('Settings calls each tab what the nav does', t.landing.length > 0 && t.landing.every(([a, n]) => a && a === n), JSON.stringify(t.landing));
    await page.close();
  } else {
    const { page } = await boot(b, {});
    const t = await page.evaluate(() => {
      const n = document.querySelector('.nav-btn[data-tab="home"]');
      return { label: n.textContent.trim(), aria: n.getAttribute('aria-label'),
               landing: document.querySelector('[data-landing="home"]').textContent.trim() };
    });
    check('first tab reads List everywhere', t.label === 'List' && t.aria === 'List' && t.landing === 'List', JSON.stringify(t));
    await page.close();
  }

  // ---- row rhythm --------------------------------------------------------------
  console.log('Row rhythm');
  {
    const { page } = await boot(b, { listStatus: 'ALL' });
    await openLibrary(page);
    const r = await page.evaluate(() => {
      // A title long enough to wrap twice at this width.
      const t = document.querySelector('#my-list-grid .list-row-title');
      t.textContent = 'An Extremely Long Light Novel Adaptation Title That Goes On: Season Two Part Three';
      const hs = [...document.querySelectorAll('#my-list-grid .list-row')].slice(0, 6)
        .map(e => Math.round(e.getBoundingClientRect().height));
      const cs = getComputedStyle(document.documentElement);
      const expect = parseFloat(cs.getPropertyValue('--row-cover-h')) + 2 * parseFloat(cs.getPropertyValue('--row-pad-y'));
      return { hs, expect };
    });
    check('every row is cover + padding tall, long title or not',
      (!NEW || r.hs.length === 6) && r.hs.every(h => Math.abs(h - r.expect) <= 1), `${JSON.stringify(r.hs)} expected ${r.expect}`);
    await page.close();
  }

  // ---- list styles ---------------------------------------------------------------
  console.log('List styles');
  const MARK = { classic: '.row-foot', cards: '.lr-edge', ring: '.lr-ring', editorial: '.lr-big' };
  if (NEW) {
    for (const style of ['cards', 'ring', 'editorial']) skip(`${style} rows`, 'Library has one row design, and List style is not in its Settings');
    // Someone arriving from Classic with one of those saved.
    const { page } = await boot(b, { listStatus: 'CURRENT', listStyle: 'ring', libView: 'list' });
    await openLibrary(page);
    const l = await page.evaluate(() => ({ rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      plain: document.querySelectorAll('#my-list-grid .row-foot').length, ring: document.querySelectorAll('#my-list-grid .lr-ring').length,
      cls: document.getElementById('my-list-grid').className, style: state.listStyle }));
    check('a style saved on Classic is kept for it, and not used here', l.rows > 0 && l.plain === l.rows && l.ring === 0
      && !/lst-ring/.test(l.cls) && l.style === 'ring', JSON.stringify(l));
    await page.close();
  }
  if (NEW) {
    // Cover colours saved on Classic: either Library ignores it, or there is
    // somewhere on New to turn it off.
    const drawn = async (tint) => {
      const { page } = await boot(b, { listStatus: 'CURRENT', listTint: tint });
      await openLibrary(page);
      const r = await page.evaluate(() => { const row = document.querySelector('#my-list-grid .list-row'); return row && {
        bg: getComputedStyle(row).backgroundImage, accent: getComputedStyle(row).getPropertyValue('--row-accent').trim() }; });
      await page.evaluate(() => openSettings());
      await page.waitForTimeout(500);
      const canChange = await page.evaluate(() => document.getElementById('list-tint-seg').checkVisibility());
      await page.close();
      return { r, canChange };
    };
    const off = await drawn(false), on = await drawn(true);
    check('cover colours saved on Classic aren\'t stuck on', !!off.r && !!on.r
      && (on.canChange || JSON.stringify(on.r) === JSON.stringify(off.r)), `off ${JSON.stringify(off.r)} / on ${JSON.stringify(on)}`);
  }
  for (const style of NEW ? ['classic'] : ['classic', 'cards', 'ring', 'editorial']) {
    for (const tint of NEW ? [false] : [false, true]) {
      const tag = `${NEW ? 'rows' : style}${tint ? '+tint' : ''}`;
      const { page, seen } = await boot(b, { listStatus: 'CURRENT', listStyle: style, listTint: tint });
      await openLibrary(page);
      const l = await page.evaluate(([mark]) => {
        const g = document.getElementById('my-list-grid');
        const wraps = [...g.querySelectorAll('.list-row-wrap')];
        const frame = document.querySelector('.app').getBoundingClientRect();
        const spill = [...g.querySelectorAll('*')].filter(e => {
          const r = e.getBoundingClientRect();
          return r.width && (r.right > frame.right + 1 || r.left < frame.left - 1);
        }).length;
        const w0 = wraps[0];
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
        const rowAccent = w0 ? getComputedStyle(w0).getPropertyValue('--row-accent').trim() : '';
        return {
          cls: g.className, rows: wraps.length,
          marked: wraps.filter(w => w.querySelector(mark)).length,
          swipeTargets: wraps.filter(w => w.querySelector('.list-row-action-add')).length,
          tinted: wraps.every(w => /^--tint:\s*(#[0-9a-f]{3,8}|var\(--accent\))/i.test(w.getAttribute('style') || '')),
          rowAccent, accent, spill,
        };
      }, [MARK[style]]);
      check(`${tag}: list renders in its style`, l.rows > 0 && l.marked === l.rows
        && new RegExp(`\\blst-${style}\\b`).test(l.cls) && /\blst-tint\b/.test(l.cls) === tint,
        `${l.marked}/${l.rows} · ${l.cls}`);
      check(`${tag}: nothing spills off the screen`, l.spill === 0, `${l.spill} elements`);
      if (style !== 'classic') check(`${tag}: every row keeps its swipe targets`, l.swipeTargets === l.rows);
      check(`${tag}: tint ${tint ? 'replaces' : 'leaves'} the theme accent`,
        tint ? (l.rowAccent && l.rowAccent !== l.accent) : !l.rowAccent, `row-accent="${l.rowAccent}"`);

      // A real swipe: +1 written once, and the row repainted in the same style.
      if (!tint) {
        const box = await page.evaluate(() => {
          const r = document.querySelector('#my-list-grid .list-row').getBoundingClientRect();
          return { x: r.left + r.width * 0.75, y: r.top + r.height / 2,
                   id: +document.querySelector('#my-list-grid .list-row-wrap').dataset.mediaId };
        });
        const before = await page.evaluate((id) => {
          for (const g of Object.values(cache)) {
            const e = (g?.MediaListCollection?.lists || []).flatMap(l => l.entries || []).find(x => x.media?.id === id);
            if (e) return e.progress;
          }
          return null;
        }, box.id);
        seen.length = 0;
        await page.mouse.move(box.x, box.y);
        await page.mouse.down();
        await page.mouse.move(box.x - 130, box.y, { steps: 10 });
        await page.mouse.up();
        await page.waitForTimeout(1000);
        const muts = seen.filter(r => r.q.includes('SaveMediaListEntry'));
        const kept = await page.evaluate(([id, mark]) =>
          !!document.querySelector(`#my-list-grid .list-row-wrap[data-media-id="${id}"] ${mark}`), [box.id, MARK[style]]);
        check(`${tag}: swipe writes +1 once`, muts.length === 1 && muts[0].v.mediaId === box.id
          && muts[0].v.progress === (before || 0) + 1, JSON.stringify(muts.map(m => m.v)));
        check(`${tag}: the repainted row keeps its style`, kept);
        if (NEW) {
          await page.evaluate(() => switchTab('today'));
          await page.waitForTimeout(800);
          const ep = await page.evaluate((id) => document.querySelector(`.deck-card[data-media-id="${id}"] .deck-ep strong`)?.textContent, box.id);
          check(`${tag}: Home has the next episode after a swipe here`, ep === String((before || 0) + 2), `Episode ${ep}`);
        }
      }

      await page.close();
    }
  }

  // Grid with Cover Colours, laid out as a real grid. Layout, not just markup:
  // a grid card once collapsed into one 27px circle while a markup check passed.
  if (NEW) skip('grid+tint', 'posters have no tinted version');
  for (const tint of NEW ? [false] : [false, true]) {
    const { page } = await boot(b, { listStatus: NEW ? 'ALL' : 'CURRENT', listStyle: 'grid', listTint: tint });
    await openLibrary(page, { view: 'grid' });
    const gr = await page.evaluate(() => {
      const g = document.getElementById('my-list-grid');
      const cols = getComputedStyle(g).gridTemplateColumns.split(' ').length;
      const gw = g.getBoundingClientRect().width;
      const cards = [...g.querySelectorAll('.list-card')];
      const boxes = cards.map(c => c.getBoundingClientRect());
      const tops = new Set(boxes.map(r => Math.round(r.top)));
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      return {
        n: cards.length, cols, rows: tops.size, cls: g.className,
        sized: boxes.filter(r => r.width >= gw / cols * 0.7 && r.height >= r.width).length,
        rowAccent: cards[0] ? getComputedStyle(cards[0]).getPropertyValue('--row-accent').trim() : '', accent,
      };
    });
    const tag = `grid${tint ? '+tint' : ''}`;
    check(`${tag}: every card is laid out as a real grid cell`,
      gr.n > 0 && gr.sized === gr.n && gr.rows === Math.ceil(gr.n / gr.cols), JSON.stringify(gr));
    check(`${tag}: tint ${tint ? 'replaces' : 'leaves'} the theme accent`,
      tint ? (gr.rowAccent && gr.rowAccent !== gr.accent) : !gr.rowAccent, `row-accent="${gr.rowAccent}"`);
    await page.close();
  }

  // ---- settings drive it live ----------------------------------------------------
  console.log('Settings');
  if (NEW) {
    skip('choosing a list style or cover colours', 'neither is in New\'s Settings; its own switch is tested above');
    const { page } = await boot(b, { listStatus: 'CURRENT' });
    await page.evaluate(() => openSettings());
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const shown = (sel) => !!document.querySelector(sel)?.checkVisibility();
      return { open: shown('#density-seg'), style: shown('#list-style-seg'), tint: shown('#list-tint-seg'),
        // A heading with nothing under it would say something is missing.
        bare: [...document.querySelectorAll('#settings-overlay .section-header')].filter(h => h.checkVisibility()
          && !h.nextElementSibling?.checkVisibility()).map(h => h.textContent.trim()) };
    });
    check('Settings leaves out what only Classic uses, heading and all', r.open && !r.style && !r.tint && r.bare.length === 0, JSON.stringify(r));
    await page.close();
  } else {
    const { page } = await boot(b, { listStatus: 'CURRENT' });
    await page.evaluate(() => switchTab('profile'));
    await page.waitForTimeout(400);
    const rows = await page.evaluate(() => ({
      style: !!document.querySelector('#list-style-seg'),
      tint: !!document.querySelector('#list-tint-seg'),
      // Both live in Appearance, after Density.
      order: [...document.querySelectorAll('#settings-overlay .settings-label')].map(e => e.textContent.trim()),
    }));
    const iStyle = rows.order.indexOf('List style');
    check('List style and Cover colours sit together in Settings',
      rows.style && rows.tint && iStyle >= 0 && rows.order[iStyle + 1] === 'Cover colours',
      rows.order.join(' → '));
    await page.evaluate(() => document.querySelector('#list-style-seg [data-style="editorial"]').click());
    await page.waitForTimeout(800);
    await page.evaluate(() => document.querySelector('#list-tint-seg [data-tint="on"]').click());
    await page.waitForTimeout(200);
    const live = await page.evaluate(() => ({
      cls: document.getElementById('my-list-grid').className,
      big: document.querySelectorAll('#my-list-grid .lr-big').length,
      saved: JSON.parse(localStorage.getItem('anilog-prefs')),
    }));
    check('choosing a style repaints My List straight away', /\blst-editorial\b/.test(live.cls) && live.big > 0, live.cls);
    check('the tint switch applies without a rebuild', /\blst-tint\b/.test(live.cls));
    check('both are saved', live.saved.listStyle === 'editorial' && live.saved.listTint === true,
      JSON.stringify({ s: live.saved.listStyle, t: live.saved.listTint }));
    await page.close();
  }

  // ---- a cover colour can't inject CSS -------------------------------------------
  console.log('Tint safety');
  if (NEW) {
    const { page } = await boot(b, {});
    const r = await page.evaluate(() => {
      const evil = { id: 5, title: { userPreferred: 'X' }, episodes: 12, status: 'RELEASING',
        nextAiringEpisode: { airingAt: Date.now() / 1000 + 5400, episode: 9, timeUntilAiring: 5400 },
        coverImage: { large: '', color: '#fff;background:url(https://evil.example/x)' } };
      const entry = (progress) => ({ id: 1, status: 'CURRENT', progress, score: 0, media: evil });
      watching = [entry(8)];
      const drawn = { row: renderListEntryRow(entry(1), myListOpts()), poster: renderListCard(entry(1), myListOpts()),
        card: deckCardHtml(entry(1)), caughtUp: caughtUpHtml(), coming: comingHtml() };
      const out = {};
      for (const [k, html] of Object.entries(drawn)) {
        const el = document.createElement('div');
        el.innerHTML = html;
        out[k] = [...el.querySelectorAll('[style*="color"], [style*="--tint"]')].map(e => e.getAttribute('style'));
      }
      out.room = [ambientColor(evil.coverImage.color)];
      return out;
    });
    for (const [k, styles] of Object.entries(r)) {
      check(`a non-hex cover colour can't add CSS: ${k}`, styles.length > 0 && styles.every(st => !/url\(|evil|#fff/.test(st)), JSON.stringify(styles));
    }
    await page.close();
  } else {
    const { page } = await boot(b, {});
    const r = await page.evaluate(() => {
      const evil = { id: 5, title: { userPreferred: 'X' }, episodes: 12,
        coverImage: { large: '', color: '#fff;background:url(https://evil.example/x)' } };
      const html = renderListEntryRow({ id: 1, status: 'CURRENT', progress: 1, score: 0, media: evil }, { style: 'cards' })
        + renderListCard({ id: 1, status: 'CURRENT', progress: 1, score: 0, media: evil }, { style: 'ring' });
      const el = document.createElement('div');
      el.innerHTML = html;
      return [...el.querySelectorAll('[style*="--tint"]')].map(e => e.getAttribute('style'));
    });
    check('a non-hex cover colour falls back to the accent', r.length === 2
      && r.every(st => st.includes('--tint:var(--accent)') && !st.includes('url(')), JSON.stringify(r));
    await page.close();
  }

  // ---- guest -------------------------------------------------------------------
  console.log('Signed out');
  {
    const { page } = await boot(b, { accessToken: null });
    if (NEW) {
      check('a guest\'s Home offers a way in, and nothing to log', await page.evaluate(() => state.activeTab === 'today'
        && document.querySelector('#today-body [data-signin]')?.checkVisibility() && !document.querySelector('.deck-card')));
      await page.click('.nav-btn[data-tab="home"]');
      await page.waitForTimeout(400);
      const l = await page.evaluate(() => {
        const shown = (sel) => [...document.querySelectorAll(sel)].filter(e => e.checkVisibility()).length;
        return { titles: shown('#tab-home .list-bar-title'), picker: shown('#list-status-btn'), actions: shown('#list-actions'),
          tools: shown('#lib-tools'), signin: shown('#home-empty') };
      });
      check('a guest\'s Library is a title and a way in, no list controls', l.titles === 1 && !l.picker && !l.actions && !l.tools && l.signin === 1,
        JSON.stringify(l));
    }
    const r = await page.evaluate(() => ({
      picker: getComputedStyle(document.getElementById('list-status-btn')).display,
      plain: getComputedStyle(document.getElementById('list-title-static')).display,
      actions: getComputedStyle(document.getElementById('list-actions')).display,
    }));
    if (!NEW) check('a guest sees a plain "My List" title, no list controls',
      r.picker === 'none' && r.plain !== 'none' && r.actions === 'none', JSON.stringify(r));
    await page.close();
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close();
  process.exit(fails ? 1 : 0);
})();
