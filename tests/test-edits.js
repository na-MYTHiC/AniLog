// Edits, other people's lists, and the clock. Every check is a bug that
// shipped; all of them were found by using the app with a fake AniList that
// answers only what a query asks for, as the real one does.
//
//  - an edit never forgets your progress or score because some other screen
//    holds a shorter copy of the show, and never picks up a friend's
//  - a friend's list and count don't change when yours do
//  - Remove then Undo brings back dates, notes, rewatches, private, lists
//  - the edit sheet saves only what you changed in it
//  - Airing drops a show you've just removed
//  - a show hidden from the status lists is still in All and the counts
//  - an episode is out the moment it airs, on Home, Library and the show page
//  - "in 3h" counts from now, and Tomorrow becomes Today at midnight
//  - each day of the week starts at its own midnight where clocks change
//  - an edit on its way when the app closes isn't lost, nor are edits waiting
//    when AniList ends the session, when a second window is open, or behind
//    one it won't take
//  - a show removed offline stays removed after a relaunch, and a removal whose
//    reply was lost isn't called a failure
//  - emoji in posts; the trailer stops when you leave; manga isn't a show
const { chromium } = require('playwright');
const { NEW, openLibrary, skip } = require('./ui');
const { makeState, handler, IMG } = require('./anilist-fake');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const URL = (process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html';
const j = JSON.stringify;

// o.custom(q, v): an answer of its own, or undefined for the fake's.
async function boot(b, o = {}) {
  const S = makeState();
  S.entries.clear();
  (o.entries || [['CURRENT', 5, 8], ['CURRENT', 7, 7], ['COMPLETED', 12, 9], ['PLANNING', 0, 0]])
    .forEach(([status, progress, score], i) => S.entries.set(1000 + i, { id: 500 + i, status, progress, score }));
  const ctl = { muts: [], delay: 0, down: false };
  const c = await b.newContext({ viewport: { width: 393, height: 852 }, serviceWorkers: 'block', timezoneId: o.tz || 'UTC', locale: 'en-US' });
  const page = await c.newPage();
  if (o.at) await page.clock.install({ time: new Date(o.at) });
  await page.addInitScript((p) => {
    if (window.top !== window || sessionStorage.getItem('seeded')) return;
    localStorage.setItem('anilog-prefs', JSON.stringify(p));
    sessionStorage.setItem('seeded', '1');
  },
    { theme: 'dark', accessToken: 'TOK', ...(o.prefs || {}) });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  const h = handler(S);
  await page.route('**/*', async (r) => {
    if (!r.request().url().includes('graphql')) return r.request().url().includes('localhost') ? r.continue() : r.abort();
    const { query: q, variables: v = {} } = JSON.parse(r.request().postData() || '{}');
    if (q.trim().startsWith('mutation')) {
      ctl.muts.push(v);
      if (ctl.delay) await new Promise((z) => setTimeout(z, ctl.delay));
      if (ctl.down === 'offline') return r.abort('internetdisconnected');
      if (ctl.down) return r.fulfill({ status: 500, contentType: 'application/json', body: '{"errors":[{"message":"x","status":500}],"data":null}' });
    }
    const own = o.custom && o.custom(q, v, S);
    return own ? r.fulfill({ contentType: 'application/json', body: j({ data: own }) }) : h(r);
  });
  await page.goto(URL);
  await page.waitForTimeout(1800);
  const wait = (ms) => page.waitForTimeout(ms);
  return {
    page, S, ctl, wait,
    show: async (id) => { await page.evaluate((i) => openMedia(i), id); await wait(900); },
    tab: async (t) => { await page.evaluate((x) => { closeAllPages(); switchTab(x); }, t); await wait(900); },
    sheet: async () => { await page.click('#detail-list-btn'); await wait(250); },
    save: async () => { await page.click('#list-edit-save-btn'); await wait(700); },
    score: async (n) => page.evaluate((x) => { while (editingScore < x) stepScore(1); if (UI_NEW) scorePicked = true; }, n),
    undo: async () => { await page.evaluate(() => [...document.querySelectorAll('.toast-action')].filter((x) => x.textContent === 'Undo').pop()?.click()); await wait(700); },
    // The page's own idea of your entry, and what it says.
    mine: () => page.evaluate(() => { const e = detailPageMedia.get(document.getElementById('detail-body')).mediaListEntry; return [e?.status, e?.progress, e?.score].join(); }),
    away: async (t) => {
      const flip = (hidden) => page.evaluate((x) => {
        if (x) Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); else delete document.visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
      await flip(true); await page.clock.fastForward(t); await flip(false); await wait(900);
    },
    done: async (name) => { check(`no page errors (${name})`, !errs.length, errs.join('; ')); await c.close(); },
  };
}

const show = (id, over = {}) => ({ id, type: 'ANIME', title: { userPreferred: `Anime ${id - 1000}`, english: `Anime ${id - 1000}`, romaji: `Anime ${id - 1000}` },
  coverImage: { large: IMG, extraLarge: IMG, color: '#7c5cff' }, averageScore: 70, format: 'TV', episodes: 12, status: 'RELEASING', nextAiringEpisode: null, popularity: 5, ...over });

// Several launches of one browser, sharing its storage. `answer` stands in for
// AniList's reply; it returns true when it has dealt with the request.
async function several(t) {
  let page = t.page;
  const c = page.context();
  const w = {
    answer: null,
    isWrite: (q) => q.trim().startsWith('mutation'),
    page: () => page,
    settle: (x) => x.waitForTimeout(2000),
    relaunch: async (between) => {
      await page.close();
      if (between) between();
      page = await c.newPage();
      await page.goto(URL);
      await w.settle(page);
      return page;
    },
  };
  const h = handler(t.S);
  await c.route('**/*', async (r) => {
    if (!r.request().url().includes('graphql')) return r.continue();
    const { query: q, variables: v = {} } = JSON.parse(r.request().postData() || '{}');
    if (w.answer && await w.answer(r, q, v)) return undefined;
    return h(r);
  });
  await page.unrouteAll();
  return w;
}

const parts = {
  async edits(b) {
    const t = await boot(b);
    await t.tab('search');                       // cards that hold only { status }
    await t.show(1000);
    await t.page.click('#detail-plus-btn'); await t.wait(700);
    check('+1 keeps your score on the page', await t.mine() === 'CURRENT,6,8', await t.mine());
    t.ctl.down = true;
    await t.sheet(); await t.score(9); await t.page.click('#list-edit-save-btn'); await t.wait(9000);
    check('a rating waiting to sync keeps your progress', await t.mine() === 'CURRENT,6,9', await t.mine());
    t.ctl.down = false;
    await t.page.click('#detail-plus-btn'); await t.wait(1500);
    const e = t.S.entries.get(1000);
    check('…and the next +1 goes on from there', e.progress === 7 && e.score === 9, j(e));

    // The sheet, opened before a +1 has landed.
    t.ctl.delay = 900;
    await t.page.click('#detail-plus-btn'); await t.wait(100);
    await t.sheet(); await t.wait(1000);
    t.ctl.delay = 0;
    await t.score(10); await t.save();
    check('rating in a sheet opened mid-save keeps the episode', e.progress === 8 && e.score === 10, j(e));
    t.ctl.muts.length = 0;
    await t.sheet(); await t.save();
    check('Save with nothing changed sends nothing and closes', !t.ctl.muts.length
      && !(await t.page.evaluate(() => document.getElementById('list-edit-modal').classList.contains('visible'))), j(t.ctl.muts));

    const chip = (s) => t.page.click(`#list-edit-status .chip[data-status="${s}"]`);
    await t.sheet(); await chip('COMPLETED'); await chip('CURRENT');
    check('Completed by mistake, then Watching: the episode comes back', await t.page.inputValue('#list-edit-progress') === '8', await t.page.inputValue('#list-edit-progress'));
    await t.save();
    check('…and it stays in Watching', e.status === 'CURRENT' && e.progress === 8, j(e));
    await t.show(1002); await t.sheet(); await chip('CURRENT'); await t.save();
    check('a finished show put back in Watching goes there', t.S.entries.get(1002).status === 'CURRENT', j(t.S.entries.get(1002)));
    await t.done('edits');
  },

  async remove(b) {
    const t = await boot(b);
    const was = { notes: 'with Sam', private: true, repeat: 2, startedAt: { year: 2024, month: 3, day: 9 }, customLists: ['Favourites'] };
    Object.assign(t.S.entries.get(1000), was);
    await t.show(1000); await t.sheet();
    await t.page.click('#list-edit-remove-btn'); await t.wait(700);
    check('Remove removes', !t.S.entries.has(1000));
    await t.undo();
    const back = t.S.entries.get(1000) || {};
    check('Undo brings back what lists never show', Object.keys(was).every((k) => j(back[k]) === j(was[k])), j(back));
    check('…with the status, episode and score', back.status === 'CURRENT' && back.progress === 5 && back.score === 8, j(back));

    // Offline: the entry on AniList was never touched, so nothing to rebuild.
    await t.page.context().setOffline(true);
    t.ctl.down = 'offline';
    const id = back.id;
    await t.sheet(); await t.page.click('#list-edit-remove-btn'); await t.wait(2500);
    await t.undo(); await t.wait(500);
    t.ctl.down = false; await t.page.context().setOffline(false); await t.wait(2500);
    const kept = t.S.entries.get(1000) || {};
    check('removed and undone offline: the same entry, whole', kept.id === id && kept.notes === 'with Sam', j(kept));

    await t.page.evaluate(() => { state.seasonalView = 'schedule'; }); await t.tab('seasonal');
    const row = () => t.page.locator('#schedule-days .list-row-wrap[data-media-id="1000"]').count();
    const before = await row();
    await t.show(1000); await t.sheet(); await t.page.click('#list-edit-remove-btn'); await t.wait(700);
    await t.page.evaluate(() => closeAllPages()); await t.wait(500);
    check('Airing drops a show you just removed', before === 1 && await row() === 0, `${before} → ${await row()}`);
    await t.done('remove');
  },

  async friends(b) {
    const theirs = { id: 88, status: 'CURRENT', score: 10, progress: 9, media: show(1000) };
    const post = (id, over) => ({ id, type: 'TEXT', createdAt: 1700000000, likeCount: 0, replyCount: 0, isLiked: false, user: { id: 77, name: 'haru', avatar: null }, replies: [], ...over });
    let page2 = 0;
    const t = await boot(b, { custom: (q, v) => {
      if (q.includes('MediaListCollection') && v.userId === 77) {
        return { MediaListCollection: { lists: [{ isCustomList: false, entries: [q.includes('mediaId') ? { mediaId: 1000, status: 'CURRENT' } : theirs] }] } };
      }
      if (q.includes('activities(')) {
        if (v.page > 1) page2 += 1;
        return { Page: { pageInfo: { hasNextPage: v.page < 2 }, activities: v.page > 1
          ? [post(1, { text: 'again' }), post(3, { text: 'new' })]
          : [post(1, { text: 'Loved it &#128557; &amp; more &lt;b&gt;' }),
            post(2, { type: 'MANGA_LIST', status: 'read chapter', progress: '35', media: { id: 5000, type: 'MANGA', title: { romaji: 'A manga' }, coverImage: {} } })] } };
      }
    } });
    await t.show(1000);
    await t.page.evaluate(() => openUser(77, 'haru')); await t.wait(1200);
    const row = () => t.page.evaluate(() => document.querySelector('#user-list-rows [data-media-id="1000"]').innerText.replace(/\s+/g, ' '));
    const was = await row();
    await t.page.evaluate(() => closePage('user-overlay')); await t.wait(500);
    await t.page.click('#detail-plus-btn'); await t.wait(700);
    check('a friend’s score doesn’t become yours', await t.mine() === 'CURRENT,6,8', await t.mine());
    await t.page.evaluate(() => openUser(77, 'haru')); await t.wait(1200);
    check('…nor your episode theirs', await row() === was, `${was} → ${await row()}`);
    const count = await t.page.evaluate(() => userProfileState.counts?.CURRENT);
    check('their count is theirs', count === 1, count);

    await t.tab('social'); await t.wait(600);
    const feed = await t.page.evaluate(() => ({ text: document.querySelector('.activity-text').innerText,
      ids: [...document.querySelectorAll('#social-feed .activity-card[data-activity-id]')].map((c) => c.dataset.activityId).join(),
      manga: document.querySelector('[data-activity-id="2"] .activity-thumb')?.getAttribute('href') }));
    check('emoji and entities in a post read as written', feed.text === 'Loved it 😭 & more <b>', feed.text);
    check('a post that slid to the next page isn’t shown twice', page2 > 0 && feed.ids === '1,2,3', feed.ids);
    check('a manga opens on AniList, not as a show', feed.manga === 'https://anilist.co/manga/5000', feed.manga);
    check('a reply’s emoji is sent in the form AniList keeps', await t.page.evaluate(() => encodeEmoji('hi 😂!')) === 'hi &#128514;!');
    await t.done('friends');
  },

  async lists(b) {
    const T = (en, ro) => ({ userPreferred: ro, english: en, romaji: ro });
    const e = (id, title) => ({ id: id - 500, mediaId: id, status: 'CURRENT', score: 0, progress: 1, media: show(id, { title }) });
    const a = e(1001, T('Attack on Titan', 'Shingeki')), z = e(1002, T('Bleach', 'Bleach')), hid = e(1003, T('Your Lie in April', 'Aoi'));
    const t = await boot(b, { prefs: { listStatus: 'ALL', listSort: 'MEDIA_TITLE_ROMAJI' }, custom: (q) => (q.includes('MediaListCollection')
      ? { MediaListCollection: { lists: [{ isCustomList: false, entries: [z, a] }, { isCustomList: true, entries: [a, hid] }] } } : undefined) });
    await openLibrary(t.page);
    const rows = () => t.page.evaluate(() => [...document.querySelectorAll('#my-list-grid .list-row-title')].map((x) => x.textContent.trim()).join('|'));
    check('All: each show once, the hidden one too, by the title shown', await rows() === 'Attack on Titan|Bleach|Your Lie in April', await rows());
    check('…and counted', await t.page.evaluate(() => listCounts?.ALL) === 3, await t.page.evaluate(() => listCounts?.ALL));
    await t.page.evaluate(() => { state.listStatus = 'CURRENT'; loadMyList(); }); await t.wait(900);
    check('one status: the same', await rows() === 'Attack on Titan|Bleach|Your Lie in April', await rows());

    // Statistics → a format, with an old search still typed.
    await t.tab('search'); await t.page.fill('#search-input', 'frieren'); await t.wait(900);
    const box = await t.page.evaluate(() => {
      const r = document.createElement('button'); r.className = 'stat-bar-row'; r.dataset.statKind = 'format'; r.dataset.statValue = 'TV';
      onStatRowClick({ target: r }); return document.getElementById('search-input').value + '/' + searchQuery + '/' + searchFilters.formats;
    });
    check('a format from Statistics doesn’t keep the old search', box === '//TV', box);
    await t.done('lists');
  },

  async sync(b) {
    const t = await boot(b, { prefs: { user: { id: 42, name: 'me' } } });
    const w = await several(t);
    const { isWrite } = w;
    let p = w.page();
    const relaunch = async (f) => { p = await w.relaunch(f); };
    const save = (page, id, progress) => page.evaluate(([i, n]) => { saveListEntry({ mediaId: i, progress: n }); }, [id, progress]);
    const at = (id) => t.S.entries.get(id)?.progress;

    w.answer = (r, q) => isWrite(q);                 // a connection that hangs
    await save(p, 1000, 6); await p.waitForTimeout(300);
    await relaunch(() => { w.answer = null; });
    check('closed while a save was on its way: it goes out next launch', at(1000) === 6, at(1000));
    w.answer = (r, q) => isWrite(q);
    await p.evaluate(() => { const e = { id: 501, status: 'CURRENT', progress: 7, media: { id: 1001, title: {}, episodes: 12 } }; bumpProgress(e, 1); bumpProgress(e, 1); bumpProgress(e, 1); });
    await p.waitForTimeout(300);
    await relaunch(() => { w.answer = null; });
    check('…and quick taps after it too', at(1001) === 10, at(1001));

    const down = async (r, q) => { if (isWrite(q)) { await r.abort('internetdisconnected'); return true; } return false; };
    w.answer = down;
    await save(p, 1000, 7); await p.waitForTimeout(2500);
    w.answer = async (r) => { await r.fulfill({ status: 400, contentType: 'application/json', body: '{"errors":[{"message":"Invalid token","status":400}],"data":null}' }); return true; };
    await relaunch();
    const out = await p.evaluate(() => [state.accessToken, document.getElementById('toast-stack').innerText.replace(/\s+/g, ' ')]);
    check('AniList ended the session: the app says so', !out[0] && /signed you out.*1 waiting change/.test(out[1]), j(out));
    w.answer = null;
    await p.goto(`${URL}?x#access_token=NEW`); await w.settle(p); await p.waitForTimeout(800);
    check('…and signing back in sends what was waiting', at(1000) === 7, at(1000));

    // One the server chokes on doesn't hold up the others.
    w.answer = down;
    await save(p, 1000, 8); await p.waitForTimeout(200); await save(p, 1001, 11); await p.waitForTimeout(2500);
    w.answer = async (r, q, v) => { if (!isWrite(q) || v.mediaId !== 1000) return false; await r.fulfill({ status: 500, contentType: 'application/json', body: '{"errors":[{"message":"x","status":500}],"data":null}' }); return true; };
    await p.evaluate(() => { flushPendingWrites(); }); await p.waitForTimeout(8000);
    check('one change AniList chokes on doesn’t block the rest', at(1001) === 11 && at(1000) === 7, `${at(1001)}, ${at(1000)}`);
    w.answer = null; await p.evaluate(() => flushPendingWrites()); await p.waitForTimeout(1500);

    // A second window.
    const q = await p.context().newPage(); await q.goto(URL); await w.settle(q);
    w.answer = down;
    await save(p, 1000, 9); await save(q, 1001, 12); await p.waitForTimeout(2500);
    const stored = await p.evaluate(() => JSON.parse(localStorage.getItem('anilog-pending-writes') || '[]').map((w) => w.mediaId).sort().join());
    check('two windows keep each other’s waiting changes', stored === '1000,1001', stored);
    w.answer = null;
    await p.evaluate(() => flushPendingWrites()); await p.waitForTimeout(1200);
    await save(p, 1000, 10); await p.waitForTimeout(600);
    await q.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); }); await p.waitForTimeout(1200);
    check('…and an old one isn’t sent over a newer', at(1000) === 10 && at(1001) === 12, `${at(1000)}, ${at(1001)}`);
    await p.context().close();
  },

  async gone(b) {
    const t = await boot(b, { prefs: { user: { id: 42, name: 'me' } } });
    const w = await several(t);
    const { isWrite } = w;
    let p = w.page();
    const relaunch = async (f) => { p = await w.relaunch(f); };
    const down = async (r, q) => { if (isWrite(q)) { await r.abort('internetdisconnected'); return true; } return false; };

    // Removed: offline, then relaunched; and with the reply lost.
    const remove = (id) => p.evaluate(async (i) => { const e = _cachedEntry(i); openListEditSheet({ id: i, title: { romaji: 'x' }, episodes: 12 }, e); await removeFromList(); return document.getElementById('toast-stack').innerText; }, id);
    await p.evaluate(() => switchTab('home')); await p.waitForTimeout(900);
    w.answer = down;
    await remove(1000);
    await relaunch(() => { w.answer = async (r) => { await r.abort('internetdisconnected'); return true; }; });
    await openLibrary(p); await p.evaluate(() => { switchTab('home'); state.listStatus = 'CURRENT'; loadMyList(); }); await p.waitForTimeout(900);
    check('removed offline, relaunched offline: still gone', await p.locator('#my-list-grid [data-media-id="1000"]').count() === 0);
    await relaunch(() => { w.answer = null; });
    check('…and gone from AniList once online', !t.S.entries.has(1000));
    let n = 0;
    w.answer = async (r, s) => { if (!s.includes('DeleteMediaListEntry')) return false; n += 1;
      if (n === 1) { t.S.entries.delete(1003); await r.abort('connectionreset'); } else await r.fulfill({ status: 404, contentType: 'application/json', body: '{"errors":[{"message":"Not Found.","status":404}],"data":null}' });
      return true; };
    await p.evaluate(() => openMedia(1003)); await p.waitForTimeout(900);
    const said = await p.evaluate(async () => { openListEditSheet(currentMedia, currentMedia.mediaListEntry); await removeFromList(); return document.getElementById('toast-stack').innerText; });
    check('a removal whose first reply was lost isn’t a failure', n === 2 && /Removed/.test(said) && !/Couldn/.test(said), `${n} ${said.replace(/\s+/g, ' ')}`);
    await p.context().close();
  },

  async clock(b) {
    const at = (s) => Math.floor(new Date(s).getTime() / 1000);
    // Two shows; what AniList says next moves on as each one airs.
    const eps = { 1000: [['2026-12-31T23:30:00Z', 9], ['2027-01-07T23:30:00Z', 10]], 1001: [['2027-01-01T07:30:00Z', 4]] };
    let now = null;
    const next = (id) => { const n = eps[id]?.find(([w]) => at(w) > now()); return n ? { airingAt: at(n[0]), episode: n[1], timeUntilAiring: at(n[0]) - now() } : null; };
    const watching = () => ({ MediaListCollection: { lists: [{ isCustomList: false, entries: [1000, 1001].map((id) => ({
      id: id - 500, mediaId: id, status: 'CURRENT', score: 0, progress: id === 1000 ? 8 : 3, media: show(id, { nextAiringEpisode: next(id) }) })) }] } });
    let clock = 0;
    now = () => clock;
    clock = at('2026-12-31T23:20:00Z');
    const t = await boot(b, { at: '2026-12-31T23:20:00Z', custom: (q, v) => {
      if (q.includes('MediaListCollection')) return watching();
      if (/Media\(id/.test(q) && q.includes('externalLinks')) {
        return { Media: show(v.id, { nextAiringEpisode: next(v.id), mediaListEntry: { id: 500, status: 'CURRENT', progress: 8, score: 0 },
          genres: [], studios: { nodes: [] }, externalLinks: [], trailer: { id: 'dQw4w9WgXcQ', site: 'youtube', thumbnail: null } }) };
      }
    } });
    await t.show(1000);
    // Still open when it airs. (New's button names the episode, and is there
    // only while one is out.)
    clock = at('2026-12-31T23:32:00Z'); await t.page.clock.runFor(12 * 60 * 1000); await t.wait(600);
    const line = await t.page.innerText('.detail-airing-text');
    check('the show page says an episode is out when it airs', /9 is out/.test(line), line);
    if (NEW) check('…and offers it', /9/.test(await t.page.innerText('#detail-plus-btn').catch(() => '')));
    await t.page.click('.trailer-play'); await t.wait(300);
    const playing = await t.page.locator('iframe').count();
    await t.page.evaluate(() => closePage('detail-overlay')); await t.wait(300);
    check('Back stops the trailer', playing === 1 && await t.page.locator('iframe').count() === 0 && await t.page.locator('.trailer-play').count() === 1);
    if (NEW) {
      const home = () => t.page.innerText('#today-body');
      await t.tab('today');
      check('Home has it ready', /Anime 0/.test(await home()) && await t.page.locator('.deck-card[data-media-id="1000"] .deck-watched').count() === 1);
      check('…and the other is Tomorrow', /Tomorrow/.test(await home()));
      clock = at('2027-01-01T00:10:00Z'); await t.page.clock.runFor(40 * 60 * 1000); await t.wait(900);
      check('at midnight, still open, Tomorrow is Today', !/Tomorrow/.test(await home()) && /Today/.test(await home()), (await home()).replace(/\s+/g, ' ').slice(-120));
    } else skip('Home as episodes air', 'Home is New’s');
    await openLibrary(t.page);
    if (!NEW) await t.tab('home');
    const row = () => t.page.evaluate(() => document.querySelector('#my-list-grid [data-media-id="1001"]').innerText.replace(/\s+/g, ' '));
    const a = await row();
    clock += 5 * 3600; await t.away(5 * 3600 * 1000);
    const c = await row();
    const hours = (s) => Number(/in (\d+)h/.exec(s)?.[1]);
    check('a list row’s countdown is right after hours away', [5, 6].includes(hours(a) - hours(c)), `${a} → ${c}`);
    await t.done('clock');

    const s = await boot(b, { at: '2026-09-03T15:00:00Z', tz: 'America/Santiago' });
    const days = await s.page.evaluate(() => scheduleWindow().map((d) => [new Date(d.from * 1000).getHours(), d.to - d.from]));
    const joined = await s.page.evaluate(() => { const w = scheduleWindow(); return w.every((d, i) => !i || d.from === w[i - 1].to); });
    check('days start at midnight where the clocks change', joined && days.filter(([h]) => h !== 0).length === 1, j(days.map(([h]) => h)));
    await s.done('time zones');
  },
};

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(parts);
  for (const n of names) {
    console.log(n);
    try { await parts[n](b); } catch (e) { check(`${n} ran to the end`, false, e.stack.split('\n').slice(0, 8).join(' ')); }
  }
  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall ok');
  process.exit(fails ? 1 : 0);
})();
