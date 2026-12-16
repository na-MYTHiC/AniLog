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
const { chromium } = require('playwright');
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

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- list dropdown and counts ------------------------------------------------
  console.log('List dropdown');
  {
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
    const { page } = await boot(b, { listStatus: 'CURRENT' }, (h) => async (route) => {
      const q = JSON.parse(route.request().postData() || '{}').query || '';
      if (q.includes('isCustomList entries { mediaId status }')) return route.abort('failed');
      return h(route);
    });
    await page.waitForTimeout(3500);
    await page.evaluate(() => document.getElementById('list-status-btn').click());
    await page.waitForTimeout(400);
    const r = await page.evaluate(() => ({
      title: document.getElementById('list-status-count').textContent,
      sheetCounts: [...document.querySelectorAll('#sort-list .sort-option-count')].map(e => e.textContent),
      opts: document.querySelectorAll('#sort-list .sort-option').length,
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
    }));
    check('title shows no count rather than a wrong one', r.title === '', JSON.stringify(r.title));
    check('sheet lists every list without claiming zeros', r.opts === STATUSES.length + 1 && r.sheetCounts.length === 0,
      JSON.stringify(r.sheetCounts));
    check('the list itself still loads', r.rows > 0, `${r.rows} rows`);
    await page.close();
  }

  // ---- the Grid style ------------------------------------------------------------
  // Grid is the fifth List Style; the List bar has no view switch any more.
  console.log('Grid style');
  {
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
    await page.waitForTimeout(4000);
    const r = await page.evaluate(() => {
      const grid = document.getElementById('my-list-grid');
      const panel = grid.querySelector('.state-panel');
      return {
        text: grid.textContent.replace(/\s+/g, ' ').trim().slice(0, 50),
        retry: !!grid.querySelector('.retry-btn'),
        panelW: panel ? Math.round(panel.getBoundingClientRect().width) : 0,
        gridW: Math.round(grid.getBoundingClientRect().width),
      };
    });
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
      if (q.includes('MediaListCollection') && !v.status && !q.includes('status_in')) {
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
    const r = await page.evaluate(() => ({
      rows: document.querySelectorAll('#my-list-grid .list-row-wrap').length,
      ids: [...document.querySelectorAll('#my-list-grid .list-row-wrap')].map(w => w.dataset.mediaId),
      allChip: document.getElementById('list-status-count').textContent,
    }));
    const total = truth(S).ALL;
    check('All shows each show once', r.rows === total && new Set(r.ids).size === r.ids.length,
      `${r.rows} rows, ${new Set(r.ids).size} unique, server ${total}`);
    check('All count in the title agrees with the rows', r.allChip === String(r.rows), `title ${r.allChip} / rows ${r.rows}`);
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
    const g = await page.evaluate(async () => {
      const bellEl = document.getElementById('notif-bell');
      const bell = bellEl.getBoundingClientRect();
      const acts = document.getElementById('list-actions').getBoundingClientRect();
      const bar = document.querySelector('#tab-home .list-bar').getBoundingClientRect();
      const content = document.getElementById('content');
      content.scrollTop = 300;
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const after = bellEl.getBoundingClientRect();
      return {
        inBar: !!bellEl.closest('.list-bar'),
        gap: Math.round(bell.left - acts.right),
        dy: Math.round((acts.top + acts.height / 2) - (bell.top + bell.height / 2)),
        right: Math.round(bar.right - bell.right),
        scrolled: Math.round(bell.top - after.top), moved: content.scrollTop,
      };
    });
    check(`${w}px: bell sits in the bar, after the controls, on their centre line`,
      g.inBar && g.gap >= 4 && Math.abs(g.dy) <= 1 && g.right >= 14, JSON.stringify(g));
    check(`${w}px: bell scrolls with the list`, g.moved > 0 && g.scrolled === g.moved, JSON.stringify(g));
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
    check('back from another tab goes to the landing tab', d.tab === 'home' && d.armed, JSON.stringify(d));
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
      check('Escape with nothing open does nothing', h.open.length === 0 && h.tab === 'home' && !h.toast, JSON.stringify(h));
    }
    await page.close();
  }

  // ---- coming back is smooth --------------------------------------------------
  // Returning to List used to wipe it to skeletons and jump to the top.
  console.log('Returning to List');
  {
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
  {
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
      r.hs.every(h => Math.abs(h - r.expect) <= 1), `${JSON.stringify(r.hs)} expected ${r.expect}`);
    await page.close();
  }

  // ---- list styles ---------------------------------------------------------------
  console.log('List styles');
  const MARK = { classic: '.list-row-meta-sub', cards: '.lr-edge', ring: '.lr-ring', editorial: '.lr-big' };
  for (const style of ['classic', 'cards', 'ring', 'editorial']) {
    for (const tint of [false, true]) {
      const tag = `${style}${tint ? '+tint' : ''}`;
      const { page, seen } = await boot(b, { listStatus: 'CURRENT', listStyle: style, listTint: tint });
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
      }

      await page.close();
    }
  }

  // Grid with Cover Colours, laid out as a real grid. Layout, not just markup:
  // a grid card once collapsed into one 27px circle while a markup check passed.
  for (const tint of [false, true]) {
    const { page } = await boot(b, { listStatus: 'CURRENT', listStyle: 'grid', listTint: tint });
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
  {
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
  {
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
    const r = await page.evaluate(() => ({
      picker: getComputedStyle(document.getElementById('list-status-btn')).display,
      plain: getComputedStyle(document.getElementById('list-title-static')).display,
      actions: getComputedStyle(document.getElementById('list-actions')).display,
    }));
    check('a guest sees a plain "My List" title, no list controls',
      r.picker === 'none' && r.plain !== 'none' && r.actions === 'none', JSON.stringify(r));
    await page.close();
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close();
  process.exit(fails ? 1 : 0);
})();
