// The data layer (scripts/api.js) under the conditions that broke it: slow and
// reordered responses, a connection that comes and goes, stalled bodies, a
// queue left behind by another account, and mutations that must not be sent
// twice. Every block is a bug that shipped.
const { chromium } = require('playwright');
const { makeState, handler } = require('./anilist-fake');
const { NEW, openLibrary, homeReady } = require('./ui');
const path = require('path');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const BASE = process.env.ANILOG_BASE || 'http://localhost:8099';
const PREFS = { theme: 'dark', themeId: 'iris', accessToken: 'TOK', user: { id: 42, name: 'me' } };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const parse = (r) => { const b = JSON.parse(r.request().postData() || '{}'); return { q: b.query || '', v: b.variables || {} }; };
const SAVE = `mutation ($mediaId: Int, $progress: Int) {
  SaveMediaListEntry(mediaId: $mediaId, progress: $progress) { id progress status }
}`;
const SCORE = `mutation ($mediaId: Int, $scoreRaw: Int) {
  SaveMediaListEntry(mediaId: $mediaId, scoreRaw: $scoreRaw) { id score(format: POINT_10) status progress }
}`;

// `ctl.intercept(route, q, v, entry)` may answer a request itself (return
// true); anything else goes to the fake. Every AniList request is logged.
async function boot(b, { rate, ls, prefs, settle } = {}) {
  const S = makeState();
  const page = await b.newPage({ viewport: { width: 412, height: 915 } });
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const log = [];
  const ctl = { intercept: null, log, errs, S, page };
  await page.addInitScript(({ p, rate, ls }) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('anilog-prefs', JSON.stringify(p));
      Object.entries(ls || {}).forEach(([k, v]) => localStorage.setItem(k, v));
      sessionStorage.setItem('seeded', '1');
    }
    if (rate) window.__ANILOG_RATE__ = rate;
  }, { p: prefs === undefined ? PREFS : prefs, rate: rate || null, ls: ls || null });
  const h = handler(S);
  await page.route('**/*', async (r) => {
    const u = r.request().url();
    if (u.startsWith('data:') || u.includes('//localhost:')) return r.continue();
    const { q, v } = parse(r);
    const entry = { t: Date.now(), q, v, auth: r.request().headers().authorization || '' };
    log.push(entry);
    if (ctl.intercept && await ctl.intercept(r, q, v, entry)) return;
    return h(r);
  });
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(settle ?? 2200);
  return ctl;
}
const saves = (log, mid) => log.filter(l => l.q.includes('SaveMediaListEntry') && (mid === undefined || l.v.mediaId === mid));
const fail500 = (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"errors":[{"message":"boom","status":500}],"data":null}' });

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- Writes for one show are sent in order --------------------------------
  console.log('Two fast swipes: the later value wins');
  {
    const c = await boot(b);
    let first = true;
    c.intercept = async (r, q) => {
      if (q.includes('SaveMediaListEntry') && first) { first = false; await sleep(1500); }
      return false;
    };
    await c.page.evaluate(async (m) => {
      const a = mutateList(m, { mediaId: 1005, progress: 6 });
      const b = mutateList(m, { mediaId: 1005, progress: 7 });
      await Promise.all([a, b]);
    }, SAVE);
    const sent = saves(c.log, 1005);
    check('the server ends at the last value', c.S.entries.get(1005).progress === 7, `server ${c.S.entries.get(1005).progress}`);
    check('the second write waited for the first', sent.length === 2 && sent[1].t - sent[0].t >= 1400, `${sent.map(s => s.v.progress)} gap ${sent[1] && sent[1].t - sent[0].t}ms`);
    await c.page.close();
  }

  // ---- The queue: newer supersedes older, coalesced, replayed with patches --
  console.log('Offline queue: superseded, coalesced, never replayed over a newer edit');
  {
    const c = await boot(b);
    let down = true;
    c.intercept = async (r, q) => { if (down && q.includes('mutation')) { await r.abort('internetdisconnected'); return true; } };
    const events = await c.page.evaluate(async (m) => {
      const ev = [];
      window.addEventListener('anilog-list-entry', (e) => ev.push(e.detail.source + ':' + e.detail.mediaId + ':' + e.detail.entry?.progress));
      window.__ev = ev;
      const r1 = await mutateList(m, { mediaId: 1001, progress: 7 });
      const r2 = await mutateList(m, { mediaId: 1001, progress: 9 });
      await mutateList(m, { mediaId: 1002, progress: 3 });
      return { r1, r2, queue: pendingWriteCount(), ev: ev.slice() };
    }, SAVE);
    check('a failed write is queued, with an honest message', events.r1.queued && /will retry|offline/.test(events.r1.message), events.r1.message);
    check('two edits to one show are one queued write', events.queue === 2, `queue ${events.queue}`);
    check('a queued write patches the caches at once', events.ev.includes('queued:1001:7') && events.ev.includes('queued:1001:9'), events.ev.join(' '));
    const listRow = await c.page.evaluate(() => {
      for (const k of Object.keys(cache)) if (k.includes('MediaListCollection')) {
        for (const l of cache[k].MediaListCollection.lists) for (const e of l.entries) if (e.media.id === 1001) return e.progress;
      }
      return null;
    });
    check('...including the cached list rows', listRow === 9, `row progress ${listRow}`);
    // Back online, but no `online` event (a flaky connection never fires one):
    // the next edit to the same show goes out merged, and nothing older follows it.
    down = false;
    const n0 = c.log.length;
    const r3 = await c.page.evaluate((m) => mutateList(m, { mediaId: 1001, progress: 10 }), SAVE);
    await c.page.waitForTimeout(1500);
    const after = saves(c.log.slice(n0), 1001).map(s => s.v.progress);
    check('the new edit goes out once, and no older one is replayed after it', r3.data && after.join() === '10', `sent ${after.join()}`);
    check('the server keeps the newest value', c.S.entries.get(1001).progress === 10, `server ${c.S.entries.get(1001).progress}`);
    check('the other show is replayed too', c.S.entries.get(1002).progress === 3 && await c.page.evaluate(() => pendingWriteCount()) === 0);
    const ev = await c.page.evaluate(() => window.__ev.join(' '));
    check('the replay patches caches like a live write', /replay:1002:3/.test(ev), ev);
    await c.page.close();
  }

  console.log('Rate 3 fails, then Clear succeeds: the server keeps the clear');
  {
    const c = await boot(b);
    let down = true;
    c.intercept = async (r, q) => { if (down && q.includes('mutation')) { await fail500(r); return true; } };
    await c.page.evaluate((m) => mutateList(m, { mediaId: 1003, scoreRaw: 30 }), SCORE);
    down = false;
    await c.page.evaluate((m) => mutateList(m, { mediaId: 1003, scoreRaw: 0 }), SCORE);
    await c.page.waitForTimeout(1500);
    check('score is 0 on the server', c.S.entries.get(1003).score === 0, `score ${c.S.entries.get(1003).score}`);
    await c.page.close();
  }

  console.log('A write that fails while online is retried on its own');
  {
    const c = await boot(b, { rate: { flushBaseMs: 1500 } });
    let down = true;
    c.intercept = async (r, q) => { if (down && q.includes('mutation')) { await fail500(r); return true; } };
    const r = await c.page.evaluate((m) => mutateList(m, { mediaId: 1004, progress: 11 }), SAVE);
    check('says it will retry, not that the device is offline', r.queued && !r.offline && /retry/.test(r.message), r.message);
    down = false;
    await c.page.waitForTimeout(4500);
    check('the timer replays it', c.S.entries.get(1004).progress === 11 && await c.page.evaluate(() => pendingWriteCount()) === 0,
      `server ${c.S.entries.get(1004).progress}`);
    await c.page.close();
  }

  // ---- Accounts --------------------------------------------------------------
  console.log('Queued writes belong to one account');
  {
    const other = JSON.stringify([{ kind: 'save', mediaId: 1006, query: SAVE, variables: { mediaId: 1006, progress: 11 },
      ts: Date.now(), acct: { t: 'someoneelse', u: 99 } }]);
    const c = await boot(b, { ls: { 'anilog-pending-writes': other } });
    await c.page.waitForTimeout(1500);
    check('another account\'s queued write is never sent', saves(c.log, 1006).length === 0, `${saves(c.log, 1006).length} sent`);
    check('...and is dropped', await c.page.evaluate(() => pendingWriteCount()) === 0);
    await c.page.close();
  }
  {
    const c = await boot(b);
    c.intercept = async (r, q) => { if (q.includes('mutation')) { await r.abort('internetdisconnected'); return true; } };
    await c.page.evaluate((m) => {
      localStorage.setItem('anilog-shown-notif-ids', '[1,2]');
      localStorage.setItem('anilog-push-relink', '1');
      return mutateList(m, { mediaId: 1007, progress: 4 });
    }, SAVE);
    await Promise.all([c.page.waitForNavigation({ waitUntil: 'load' }), c.page.evaluate(() => signOut())]);
    await c.page.waitForTimeout(800);
    const left = await c.page.evaluate(() => Object.keys(localStorage).sort());
    check('signOut clears the queue and every account-specific key', left.join() === 'anilog-prefs', left.join());
    check('nothing pending is shown to the guest', await c.page.evaluate(() => document.getElementById('pending-writes').hidden));
    await c.page.close();
  }

  console.log('Only a real auth failure signs out');
  {
    const c = await boot(b);
    c.intercept = async (r, q) => {
      if (q.includes('SaveMediaListEntry')) {
        await r.fulfill({ status: 400, contentType: 'application/json', body: '{"errors":[{"message":"Unauthorized.","status":401}],"data":null}' });
        return true;
      }
    };
    const r = await c.page.evaluate((m) => mutateList(m, { mediaId: 1008, progress: 2 }), SAVE);
    const tok = await c.page.evaluate(() => JSON.parse(localStorage.getItem('anilog-prefs')).accessToken);
    check('"Unauthorized." on a mutation is a refusal, not a dead session', tok === 'TOK' && !r.queued && !r.data, `token ${tok}`);
    c.intercept = async (r, q) => {
      if (q.includes('Viewer')) {
        await r.fulfill({ status: 400, contentType: 'application/json', body: '{"errors":[{"message":"Invalid token","status":400}],"data":null}' });
        return true;
      }
    };
    await Promise.all([c.page.waitForNavigation({ waitUntil: 'load', timeout: 8000 }).catch(() => {}),
      c.page.evaluate(() => fetchViewer({ fresh: true })).catch(() => {})]);
    await c.page.waitForTimeout(500);
    const tok2 = await c.page.evaluate(() => JSON.parse(localStorage.getItem('anilog-prefs') || '{}').accessToken);
    check('"Invalid token" on the Viewer signs out', !tok2, `token ${tok2}`);
    await c.page.close();
  }

  // ---- Non-idempotent mutations ---------------------------------------------
  console.log('A like or reply is never sent twice');
  {
    const c = await boot(b);
    let mode = '500';
    c.intercept = async (r, q) => {
      if (!q.includes('ToggleLikeV2')) return;
      if (mode === '500') { await fail500(r); return true; }
      if (mode === '429') { mode = 'ok'; await r.fulfill({ status: 429, headers: { 'Retry-After': '1', 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After' }, body: '{}' }); return true; }
      await r.fulfill({ status: 200, contentType: 'application/json', body: '{"data":{"ToggleLikeV2":{"id":1,"isLiked":true}}}' });
      return true;
    };
    const LIKE = 'mutation ($id: Int) { ToggleLikeV2(id: $id, type: ACTIVITY) { ... on ListActivity { id isLiked } } }';
    const r1 = await c.page.evaluate(async (m) => { const meta = {}; const d = await anilist(m, { id: 5 }, { meta }); return { d, meta }; }, LIKE);
    const n1 = c.log.filter(l => l.q.includes('ToggleLikeV2')).length;
    check('after a 5xx it is not re-sent', n1 === 1 && r1.d === null && r1.meta.uncertain === true, `${n1} sent, ${JSON.stringify(r1.meta)}`);
    mode = '429';
    const r2 = await c.page.evaluate(async (m) => anilist(m, { id: 6 }), LIKE);
    const n2 = c.log.filter(l => l.q.includes('ToggleLikeV2') && l.v.id === 6).length;
    check('a 429 (provably refused) is retried', n2 === 2 && !!r2?.ToggleLikeV2, `${n2} sent`);
    await c.page.close();
  }

  // ---- Reads ----------------------------------------------------------------
  console.log('cache: false is never read from or written to the cache');
  {
    const c = await boot(b);
    const r = await c.page.evaluate(async () => {
      const q = 'query { Viewer { unreadNotificationCount } }';
      await anilist(q, {}, { cache: false });
      await anilist(q, {}, { cache: false });
      return Object.keys(cache).filter(k => k.includes('unreadNotificationCount') && !k.includes('statistics')).length;
    });
    const n = c.log.filter(l => /^query \{ Viewer \{ unreadNotificationCount \} \}$/.test(l.q)).length;
    check('two calls, two requests, nothing cached', n === 2 && r === 0, `${n} requests, ${r} cached`);
    await c.page.close();
  }

  console.log('Every onFresh subscriber hears about the refresh');
  {
    const c = await boot(b);
    const r = await c.page.evaluate(async () => {
      const q = 'query ($x: Int) { Page(page: $x) { media { id } } }';
      await anilist(q, { x: 77 });
      const key = Object.keys(cache).find(k => k.includes('"x":77'));
      cacheExpires.set(key, 1);   // stale
      const got = [];
      const m1 = {}, m2 = {};
      await anilist(q, { x: 77 }, { meta: m1, onFresh: () => got.push('a') });
      await anilist(q, { x: 77 }, { meta: m2, onFresh: () => got.push('b') });
      await new Promise(r => setTimeout(r, 1500));
      return { got, k1: m1.kind, s1: m1.stale };
    });
    check('both callers repaint', r.got.sort().join() === 'a,b', r.got.join());
    check('the stale copy says it is stale', r.k1 === 'stale' && r.s1 === true, JSON.stringify(r));
    await c.page.close();
  }

  console.log('Joining a queued low-priority request promotes it');
  {
    // lowShare tiny: one request in the window and speculative work waits (and
    // is dropped after lowMaxWaitMs).
    const c = await boot(b, { rate: { lowShare: 0.01, lowMaxWaitMs: 1500 } });
    const r = await c.page.evaluate(async () => {
      const q = 'query ($x: Int) { Page(page: $x) { media { id } } }';
      const low = anilist(q, { x: 88 }, { priority: 'low' });
      const t0 = Date.now();
      const meta = {};
      const normal = await anilist(q, { x: 88 }, { meta });
      return { ok: !!normal?.Page, ms: Date.now() - t0, kind: meta.kind, low: !!(await low)?.Page };
    });
    check('the normal caller gets data, not null', r.ok && r.kind === 'ok', JSON.stringify(r));
    check('...and the low caller shares it', r.low);
    const alone = await c.page.evaluate(async () => {
      const meta = {};
      const d = await anilist('query ($x: Int) { Page(page: $x) { media { id } } }', { x: 89 }, { priority: 'low', meta });
      return { d, kind: meta.kind };
    });
    check('speculative work alone is still dropped when busy', alone.d === null && alone.kind === 'dropped', JSON.stringify(alone));
    await c.page.close();
  }

  console.log('Aborting one caller doesn\'t cancel another\'s request');
  {
    const c = await boot(b);
    c.intercept = async (r, q, v) => { if (v.x === 90) await sleep(600); return false; };
    const r = await c.page.evaluate(async () => {
      const q = 'query ($x: Int) { Page(page: $x) { media { id } } }';
      const ac = new AbortController();
      const mA = {}, mB = {};
      const a = anilist(q, { x: 90 }, { signal: ac.signal, meta: mA });
      const b = anilist(q, { x: 90 }, { meta: mB });
      ac.abort();
      return { a: await a, b: !!(await b)?.Page, kA: mA.kind, kB: mB.kind };
    });
    check('A gets null (aborted), B gets data with its own meta', r.a === null && r.kA === 'aborted' && r.b && r.kB === 'ok', JSON.stringify(r));
    await c.page.close();
  }

  console.log('A stalled body times out instead of holding a lane forever');
  {
    const c = await boot(b);
    const r = await c.page.evaluate(async () => {
      const real = window.fetch;
      window.fetch = (url, init) => {
        const v = JSON.parse(init.body).variables || {};
        if (v.stall === undefined) return real(url, init);
        // Headers now, half a body, then nothing — until the signal aborts.
        let ctl;
        const body = new ReadableStream({ start(c) { ctl = c; c.enqueue(new TextEncoder().encode('{"data":')); } });
        init.signal.addEventListener('abort', () => ctl.error(new DOMException('aborted', 'AbortError')));
        return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }));
      };
      const q = 'query ($stall: Int) { Page(page: $stall) { media { id } } }';
      for (let i = 0; i < 4; i++) anilist(q, { stall: i });
      await new Promise(r => setTimeout(r, 300));
      const t0 = Date.now();
      const d = await anilist('query ($x: Int) { Page(page: $x) { media { id } } }', { x: 91 });
      return { ok: !!d?.Page, ms: Date.now() - t0 };
    });
    check('a read behind four stalled responses still completes', r.ok && r.ms < 12000, `${r.ms}ms`);
    await c.page.close();
  }

  console.log('One dropped connection near the limit doesn\'t freeze writes');
  {
    const c = await boot(b, { rate: { nearShare: 0.01 } });
    let blip = true;
    c.intercept = async (r, q, v) => { if (blip && v.x === 92) { blip = false; await r.abort('failed'); return true; } };
    const r = await c.page.evaluate(async (m) => {
      const read = anilist('query ($x: Int) { Page(page: $x) { media { id } } }', { x: 92 });
      await new Promise(r => setTimeout(r, 300));
      const t0 = Date.now();
      const w = await mutateList(m, { mediaId: 1009, progress: 1 });
      const wMs = Date.now() - t0;
      const d = await read;
      return { wMs, wOk: !!w.data, readMs: Date.now() - t0, readOk: !!d?.Page };
    }, SAVE);
    check('the save goes straight out', r.wOk && r.wMs < 1500, `${r.wMs}ms`);
    check('the read waits a few seconds, not twenty', r.readOk && r.readMs < 8000, `${r.readMs}ms`);
    await c.page.close();
  }

  console.log('A read that crosses a write is not cached as fresh with the old value');
  {
    const c = await boot(b);
    c.intercept = async (r, q) => { if (q.includes('MediaListCollection') && c.slowList) await sleep(1200); return false; };
    c.slowList = true;
    const r = await c.page.evaluate(async (m) => {
      const q = 'query ($userId: Int) { MediaListCollection(userId: $userId, type: ANIME) { lists { entries { id status progress media { id } } } } }';
      const vars = { userId: 42 };
      const key = 'auth:' + q + JSON.stringify(vars);
      const read = anilist(q, vars, { fresh: true });
      await new Promise(r => setTimeout(r, 200));
      await mutateList(m, { mediaId: 1000, progress: 5 });
      await read;
      let progress = null;
      for (const l of cache[key].MediaListCollection.lists) for (const e of l.entries) if (e.media.id === 1000) progress = e.progress;
      return { progress, fresh: cacheExpires.get(key) > Date.now() };
    }, SAVE);
    check('the cached list holds the written value', r.progress === 5, JSON.stringify(r));
    check('...and is due for a refresh', r.fresh === false);
    await c.page.close();
  }

  console.log('A failure with a stale copy serves it, then retries quietly');
  {
    const c = await boot(b, { rate: { quietBaseMs: 1500 } });
    let down = true;
    c.intercept = async (r, q, v) => { if (down && v.x === 93) { await fail500(r); return true; } };
    const r = await c.page.evaluate(async () => {
      const q = 'query ($x: Int) { Page(page: $x) { media { id } } }';
      // A stale copy, as if from yesterday.
      const key = 'auth:' + q + JSON.stringify({ x: 93 });
      cache[key] = { Page: { media: [{ id: 1 }] } };
      cacheExpires.set(key, 1);
      window.__fresh = 0;
      const meta = {};
      const d = await anilist(q, { x: 93 }, { fresh: true, meta, onFresh: () => { window.__fresh += 1; } });
      return { ok: !!d?.Page, meta };
    });
    check('the stale copy is served, marked stale', r.ok && r.meta.stale === true && r.meta.kind === 'transient', JSON.stringify(r.meta));
    down = false;
    await c.page.waitForTimeout(3500);
    check('the quiet retry lands and calls onFresh', await c.page.evaluate(() => window.__fresh) === 1);
    await c.page.close();
  }

  console.log('Persisting is debounced');
  {
    const c = await boot(b);
    const r = await c.page.evaluate(async () => {
      let writes = 0;
      const orig = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (k === 'anilog-cache-v1') writes += 1; return orig.call(this, k, v); };
      for (let i = 0; i < 10; i++) await anilist('query ($x: Int) { Page(page: $x) { media { id } } }', { x: 200 + i });
      await new Promise(r => setTimeout(r, 1500));
      Storage.prototype.setItem = orig;
      const stored = Object.keys(JSON.parse(localStorage.getItem('anilog-cache-v1'))).filter(k => k.includes('"x":2')).length;
      return { writes, stored };
    });
    check('ten fetches, at most two rewrites, all persisted', r.writes <= 2 && r.stored === 10, JSON.stringify(r));
    await c.page.close();
  }

  console.log('Warm start with a stale list: My List repaints with the refresh');
  {
    const c = await boot(b, { prefs: { ...PREFS, listStatus: 'ALL', listSort: 'UPDATED_TIME_DESC' } });
    const deckIds = () => c.page.evaluate(() => [...document.querySelectorAll('#today-body .deck-card[data-media-id]')].map(e => e.dataset.mediaId));
    if (NEW) {
      const deck = await deckIds();
      check('Home starts with the two shows about to change', await homeReady(c.page) && deck.includes('1000') && deck.includes('1012'), deck.join());
    }
    await openLibrary(c.page);
    await c.page.waitForTimeout(1200);   // the persist write
    const saved = await c.page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('anilog-cache-v1')))
      .filter(k => k.includes('UPDATED_TIME_DESC')).length);
    check('the list was saved, to be stale next time', saved > 0, `${saved} saved`);
    // Last opened over 15 minutes ago...
    await c.page.evaluate(() => {
      const p = JSON.parse(localStorage.getItem('anilog-cache-v1'));
      Object.values(p).forEach((e) => { e.exp = 1; });
      localStorage.setItem('anilog-cache-v1', JSON.stringify(p));
    });
    // ...and meanwhile watched on another device.
    c.S.entries.get(1000).progress = 11;
    c.S.entries.delete(1012);
    await c.page.reload({ waitUntil: 'load' });
    await c.page.waitForTimeout(4000);
    if (NEW) {
      // New reopens on Home, whose own list was just as stale.
      const deck = await deckIds();
      check('Home repaints with the refresh', deck.length > 0 && !deck.includes('1000') && !deck.includes('1012'), deck.join());
    }
    await openLibrary(c.page, { settle: 2500 });
    const dom = await c.page.evaluate(() => {
      const rows = [...document.querySelectorAll('#my-list-grid .list-row-wrap')];
      return { has1012: rows.some(r => r.dataset.mediaId === '1012'),
        r1000: (rows.find(r => r.dataset.mediaId === '1000')?.textContent || '').replace(/\s+/g, ' ') };
    });
    check('the refreshed list is on screen', !dom.has1012 && /11\s*\/\s*12/.test(dom.r1000), JSON.stringify(dom).slice(0, 160));
    await c.page.close();
  }

  // ---- send-push -------------------------------------------------------------
  console.log('Push payloads are plain text');
  {
    const { toPayload } = require(path.join(__dirname, '..', 'tools', 'send-push.js'));
    const a = toPayload({ __typename: 'AiringNotification', id: 1, episode: 5, media: { id: 3, title: { english: 'Frieren: Beyond Journey&#39;s End' } } });
    const f = toPayload({ __typename: 'FollowingNotification', id: 2, user: { id: 1, name: 'Tom&amp;Jerry' } });
    const m = toPayload({ __typename: 'ActivityMessageNotification', id: 3, user: { id: 1, name: 'x' } });
    check('entities are decoded', a.body === "Episode 5 of Frieren: Beyond Journey's End just aired." && f.body === 'Tom&Jerry started following you.', `${a.body} | ${f.body}`);
    check('messages are pushed too', !!m && /message/.test(m.body));
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close(); process.exit(fails ? 1 : 0);
})();
