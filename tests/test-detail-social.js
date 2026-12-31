// The show page, the social side and people — what the second audit wave
// found, each kept fixed:
//
// Detail
//  - the instant (cached) header and the full one put everything in the same
//    place; a show nothing knows gets a header-shaped skeleton
//  - "Next episode in …" counts from airingAt and stays live; a stale copy
//    repaints when the refresh behind it lands
//  - a failed load leaves no skeleton and a real title, with Retry
//  - Rate: one save at a time, a failure says so, a show not on the list says
//    it will be added (as Planning), Clear only when there's a score, 8.5
//    lights 9; the pill repaints from the write itself
//  - an edit refreshes the header in place (Read more stays open)
//  - the synopsis decodes entities; relation cards use format labels
//  - share falls back to the clipboard when the sheet refuses
//  - controls are buttons
// Social
//  - AniList markdown: spoilers hidden behind a tap, links/images made safe,
//    long posts cut in the text with Show more, no "&am"
//  - messages render, and liking one works
//  - likes are instant, roll back on failure, and re-read when uncertain
//  - replies: instant, rolled back with a toast on failure
//  - the feed keeps its pages and your likes when you come back; Refresh
//  - the "everyone's activity" notice after a Retry fallback
// Notifications
//  - a failed load is an error with Retry, and the badge stays
//  - every kind renders, with the right words and a sensible target
//  - in-app alerts go through the service worker, tagged as push tags them,
//    and the first look only learns what's there
//  - the Allow prompt: a refusal removes it and says so
// People
//  - Following: a failure says so with Retry; loaded pages survive a revisit
//  - a profile opened by id only learns its name and labels scores right
const { chromium } = require('playwright');
const { makeState, handler, IMG } = require('./anilist-fake');
const { NEW } = require('./ui');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const NOW = () => Math.floor(Date.now() / 1000);

const node = (id, extra = {}) => ({ id, type: 'ANIME', format: 'TV', episodes: 12, averageScore: 75,
  title: { userPreferred: 'Show ' + id, english: 'Show ' + id, romaji: 'Show ' + id },
  coverImage: { large: IMG, extraLarge: IMG, color: '#336699' },
  season: 'FALL', seasonYear: 2022, startDate: { year: 2022, month: 10, day: 1 }, ...extra });
const below = (id) => ({ id,
  characters: { edges: [0, 1].map((i) => ({ role: 'MAIN',
    node: { id: id * 10 + i, name: { userPreferred: `Char ${id}-${i}` }, image: { large: IMG } },
    voiceActors: [{ id: 80 + i, name: { userPreferred: 'Voice ' + i }, image: { large: IMG }, languageV2: 'Japanese' }] })) },
  relations: { edges: [{ relationType: 'SEQUEL', node: node(id + 100, { format: 'TV_SHORT', episodes: 8 }) }] },
  recommendations: { edges: [{ node: { mediaRecommendation: node(id + 200) } }] },
});
const user = (id, name) => ({ id, name: name || 'friend' + id, avatar: { large: IMG, medium: IMG } });
const listAct = (id, extra = {}) => ({ id, type: 'ANIME_LIST', status: 'watched episode', progress: '3',
  createdAt: NOW() - 60, likeCount: 2, replyCount: 0, isLiked: false,
  user: user(7001), media: node(1003), replies: [], ...extra });

// test-nav's rich fake, plus overrides: ctl.custom(q, v) may answer first
// (an object → data, { __status } → an HTTP error, 'abort' → a dropped
// connection, undefined → fall through).
function rich(S, ctl) {
  const h = handler(S);
  return async (route) => {
    const u = route.request().url();
    if (!u.includes('graphql')) return h(route);
    const body = JSON.parse(route.request().postData() || '{}');
    const q = body.query || '', v = body.variables || {};
    (ctl.log = ctl.log || []).push({ q, v });
    const J = (d) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: d }) });
    if (ctl.delay) { const ms = ctl.delay(q, v); if (ms) await new Promise((r) => setTimeout(r, ms)); }
    if (ctl.custom) {
      const r = await ctl.custom(q, v);
      if (r === 'abort') return route.abort('connectionreset');
      if (r && r.__status) return route.fulfill({ status: r.__status, contentType: 'application/json',
        body: JSON.stringify({ errors: [{ message: 'no', status: r.__status }] }) });
      if (r !== undefined) return J(r);
    }
    if (q.includes('characters(') && q.includes('recommendations')) return J({ Media: below(v.id) });
    if (q.includes('mediaList(mediaId')) return J({ Page: { mediaList: [] } });
    if (/Activity\s*\(id/.test(q)) return J({ Activity: listAct(v.id) });
    if (q.includes('activities(')) return J({ Page: { pageInfo: { hasNextPage: false }, activities: [listAct(9001)] } });
    if (q.includes('notifications(')) return J({ Page: { notifications: [] } });
    if (q.includes('Media(id:') && q.includes('externalLinks')) {
      let got = null;
      await h({ request: () => route.request(), continue: () => route.continue(), fulfill: (r) => { got = r; return Promise.resolve(); } });
      const j = JSON.parse(got.body);
      if (j.data?.Media) {
        j.data.Media.description = ctl.description || 'A long synopsis. '.repeat(40);
        if (ctl.mediaPatch) Object.assign(j.data.Media, ctl.mediaPatch(v.id));
      }
      return route.fulfill({ ...got, body: JSON.stringify(j) });
    }
    return h(route);
  };
}

const BASE = { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK', listStatus: 'CURRENT' };
async function boot(b, ctl = {}, opts = {}) {
  const S = makeState();
  const context = await b.newContext({ viewport: { width: 393, height: 852 } });
  const page = await context.newPage();
  const prefs = { ...BASE, ...(opts.prefs || {}) };
  if (opts.guest) delete prefs.accessToken;
  await page.addInitScript((p) => {
    if (sessionStorage.getItem('seeded')) return;
    localStorage.setItem('anilog-prefs', JSON.stringify(p));
    sessionStorage.setItem('seeded', '1');
  }, prefs);
  if (opts.init) await page.addInitScript(opts.init);
  await page.route('**/*', rich(S, ctl));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto((process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html' + (opts.query || ''), { waitUntil: 'load' });
  await page.waitForTimeout(opts.wait || 2000);
  return { page, S, errors, context };
}
const wait = (page, ms = 600) => page.waitForTimeout(ms);
const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('.toast-msg')].map((t) => t.textContent));
const writes = (ctl, name) => (ctl.log || []).filter((r) => r.q.includes(name));

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  console.log('Detail: header, countdown, failure');
  {
    // Core delayed, so the instant header is up long enough to measure.
    const ctl = { delay: (q) => (q.includes('externalLinks') ? 1500 : 0) };
    const { page, errors } = await boot(b, ctl);
    const geo = () => page.evaluate(() => {
      const body = document.getElementById('detail-body');
      const top = body.getBoundingClientRect().top;
      const y = (sel) => { const el = body.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().top - top) : null; };
      return { title: y('.detail-title'), stats: y('.detail-stats'), airing: y('.detail-airing'), actions: y('.detail-actions'),
        seed: !!body.querySelector('.detail-top.is-seed') };
    });
    // On the list, so the cache has a card for it — but not its detail copy
    // (an idle prefetch may have fetched that).
    await page.evaluate(() => {
      Object.keys(cache).filter((k) => k.includes('externalLinks')).forEach((k) => { delete cache[k]; });
      openMedia(1001);
    });
    await wait(page, 400);
    const a = await geo();
    await wait(page, 1800);
    const z = await geo();
    check('the instant header is the seed', a.seed && !z.seed, JSON.stringify(a));
    check('next-episode line already in the instant header', a.airing !== null && a.airing === z.airing, `${a.airing} → ${z.airing}`);
    check('actions row does not move when the full copy lands', Math.abs(a.actions - z.actions) <= 2, `${a.actions} → ${z.actions}`);
    check('title does not move either', Math.abs(a.title - z.title) <= 2, `${a.title} → ${z.title}`);

    // Live countdown from airingAt.
    const before = await page.evaluate(() => document.querySelector('.detail-airing-text').textContent);
    await page.evaluate(() => { const real = Date.now; window.__realNow = real; Date.now = () => real.call(Date) + 3 * 3600 * 1000; tickAiringCountdowns(); });
    const after = await page.evaluate(() => { const t = document.querySelector('.detail-airing-text').textContent;
      Date.now = window.__realNow; return t; });
    check('countdown recounts from airingAt', before !== after && /Next episode 9 /.test(after), `${before} → ${after}`);

    // A show nothing has cached: header-shaped skeleton, then a failure.
    ctl.custom = (q, v) => (q.includes('externalLinks') && v.id === 4242 ? { __status: 500 } : undefined);
    ctl.delay = (q, v) => (v.id === 4242 ? 700 : 0);
    await page.evaluate(() => { openMedia(4242); });
    await wait(page, 150);
    const sk = await page.evaluate(() => ({
      banner: !!document.querySelector('#detail-body .detail-top .detail-banner'),
      cover: !!document.querySelector('#detail-body .detail-top .detail-cover.skeleton'),
      title: document.getElementById('detail-title').textContent }));
    check('uncached: header-shaped skeleton, title "Loading…"', sk.banner && sk.cover && sk.title === 'Loading…', JSON.stringify(sk));
    await wait(page, 6000);
    const f = await page.evaluate(() => ({
      skel: document.querySelectorAll('#detail-body .skeleton').length,
      retry: !!document.querySelector('#detail-body .state-panel .retry-btn'),
      title: document.getElementById('detail-title').textContent }));
    check('failure: no skeleton left, a title, Retry', f.skel === 0 && f.retry && f.title === 'Details', JSON.stringify(f));
    check('no page errors', !errors.length, errors.join(' | '));
    await page.context().close();
  }

  console.log('Detail: a stale copy repaints');
  {
    const ctl = {};
    const { page } = await boot(b, ctl);
    await page.evaluate(() => openMedia(1002));
    await wait(page, 1500);
    await page.evaluate(() => closeOverlay('detail-overlay'));
    ctl.mediaPatch = () => ({ averageScore: 95 });
    // Everything due for a refresh, as after a relaunch.
    await page.evaluate(() => { Object.keys(cache).forEach((k) => cacheExpires.set(k, 1)); });
    ctl.delay = (q) => (q.includes('externalLinks') ? 1200 : 0);
    await page.evaluate(() => openMedia(1002));
    await wait(page, 300);
    const first = await page.evaluate(() => document.querySelector('#detail-body .dstat strong').textContent);
    await wait(page, 2000);
    const later = await page.evaluate(() => document.querySelector('#detail-body .dstat strong').textContent);
    check('stale copy painted, then repainted from the refresh', first !== '9.5' && later === '9.5', `${first} → ${later}`);
    await page.context().close();
  }

  console.log('Detail: rate, refresh in place, synopsis, relations, share, buttons');
  {
    const ctl = { description: 'Desc &amp; <i>bold</i> &#039;quoted&#039;<br>Line two. ' + 'More text. '.repeat(40) };
    const { page, S, errors } = await boot(b, ctl);
    await page.evaluate(() => openMedia(1001));
    await wait(page, 1500);
    const syn = await page.evaluate(() => document.querySelector('#detail-body .detail-desc').textContent);
    check('synopsis entities decoded', syn.startsWith("Desc & bold 'quoted'\nLine two."), JSON.stringify(syn.slice(0, 40)));
    const rel = await page.evaluate(() => [...document.querySelectorAll('#detail-body [data-relations-carousel] .card-facts span')].map((e) => e.textContent));
    check('relation card shows "TV Short" and episodes under its title', rel.join() === 'TV Short,8 ep', rel.join());
    const tags = await page.evaluate(() => ['.genre-pill', '.detail-cover', '.character-card', '.sub-studio']
      .map((s) => document.querySelector('#detail-body ' + s)?.tagName).join());
    check('genre, cover, character, studio are buttons', tags === 'BUTTON,BUTTON,BUTTON,BUTTON', tags);

    // Read more stays open through an edit's refresh.
    await page.evaluate(() => document.querySelector('#detail-body .desc-toggle').click());
    S.entries.get(1001).progress = 5;
    await page.evaluate(() => refreshMediaPage(1001));
    await wait(page, 800);
    const open = await page.evaluate(() => !document.querySelector('#detail-body .detail-desc').classList.contains('collapsed'));
    check('refresh after an edit keeps Read more open', open);

    // Rate: one save at a time.
    ctl.delay = (q) => (q.includes('SaveMediaListEntry') ? 1200 : 0);
    await page.evaluate(() => document.getElementById('detail-score-pill').click());
    await wait(page, 300);
    const clearShown = await page.evaluate(() => !document.getElementById('rate-clear-btn').hidden);
    check('Clear score offered when there is a score', clearShown);
    for (const s of [9, 9, 5]) await page.evaluate((n) => document.querySelector(`#rate-grid .rate-btn[data-score="${n}"]`).click(), s);
    await wait(page, 1800);
    check('three taps, one write', writes(ctl, 'SaveMediaListEntry').length === 1, writes(ctl, 'SaveMediaListEntry').length);
    const pill = await page.evaluate(() => document.querySelector('#detail-score-pill strong').textContent);
    check('pill repaints from the write', pill === '9' && S.entries.get(1001).score === 9, pill);

    // A failed rating says so and leaves the modal usable.
    ctl.delay = () => 0;
    ctl.custom = (q) => (q.includes('SaveMediaListEntry') ? { __status: 400 } : undefined);
    await page.evaluate(() => document.getElementById('detail-score-pill').click());
    await wait(page, 300);
    await page.evaluate(() => document.querySelector('#rate-grid .rate-btn[data-score="3"]').click());
    await wait(page, 1500);
    const fr = await page.evaluate(() => ({ open: document.getElementById('rate-modal').classList.contains('visible'),
      enabled: !document.querySelector('#rate-grid .rate-btn').disabled }));
    const t = await toasts(page);
    check('failed rating: toast, modal still open and usable', fr.open && fr.enabled && t.some((x) => /Couldn't save your score/.test(x)), JSON.stringify({ ...fr, t }));
    await page.evaluate(() => closeRateModal());
    ctl.custom = undefined;

    // Decimal score lights the nearest button.
    await page.evaluate(() => openRateModal({ id: 1001, title: { userPreferred: 'x' }, mediaListEntry: { status: 'CURRENT', score: 8.5 } }));
    const cur = await page.evaluate(() => document.querySelector('#rate-grid .rate-btn.current')?.dataset.score);
    check('8.5 lights a button', cur === '9', cur);
    await page.evaluate(() => closeRateModal());

    // Not on the list: says it will be added, no Clear, adds as Planning.
    await page.evaluate(() => openMedia(1500));
    await wait(page, 1500);
    await page.evaluate(() => document.getElementById('detail-score-pill').click());
    await wait(page, 200);
    const nl = await page.evaluate(() => ({ hint: document.getElementById('rate-modal-hint').textContent,
      clear: document.getElementById('rate-clear-btn').hidden }));
    check('not on list: hint says Planning, no Clear', /Planning/.test(nl.hint) && nl.clear, JSON.stringify(nl));
    await page.evaluate(() => document.querySelector('#rate-grid .rate-btn[data-score="7"]').click());
    await wait(page, 1200);
    const added = S.entries.get(1500);
    const label = await page.evaluate(() => document.getElementById('detail-list-label')?.textContent);
    check('rated → added as Planning with the score, action row repaints', added?.status === 'PLANNING' && added?.score === 7 && label === 'Planning',
      JSON.stringify({ added, label }));

    // +1 to the last episode: Watching completes, a rewatch stays a rewatch.
    S.entries.get(1000).progress = 11; S.entries.get(1000).status = 'CURRENT';
    S.entries.get(1005).progress = 11; S.entries.get(1005).status = 'REPEATING';
    if (NEW) {
      // New only offers +1 for an episode that is out, and 12 isn't yet.
      await page.evaluate(() => openMedia(1000));
      await page.waitForFunction(() => document.querySelector('#detail-body .eps') && !document.querySelector('#detail-body .skeleton'), null, { timeout: 70000 });
      check('no +1 for an episode that isn\'t out', !(await page.$('#detail-plus-btn')));
      ctl.mediaPatch = () => ({ status: 'FINISHED', nextAiringEpisode: null });
    }
    for (const id of [1000, 1005]) {
      await page.evaluate((i) => { Object.keys(cache).filter((k) => k.includes('externalLinks')).forEach((k) => { delete cache[k]; }); openMedia(i); }, id);
      // Wait for the button, not a fixed time: by this point the session has
      // spent enough requests that the client may be pacing itself.
      await page.waitForSelector('#detail-plus-btn', { timeout: 70000 });
      await page.evaluate(() => document.getElementById('detail-plus-btn').click());
      await wait(page, 900);
    }
    if (NEW) ctl.mediaPatch = undefined;
    check('+1 to the end: Watching completes, Rewatching stays',
      S.entries.get(1000).status === 'COMPLETED' && S.entries.get(1005).status === 'REPEATING' && S.entries.get(1005).progress === 12,
      JSON.stringify([S.entries.get(1000), S.entries.get(1005)]));

    // Share: a refused sheet falls back to the clipboard.
    await page.evaluate(() => {
      navigator.share = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
      navigator.clipboard.writeText = () => Promise.resolve();
      document.getElementById('detail-share-btn').click();
    });
    await wait(page, 300);
    check('share refused → link copied', (await toasts(page)).some((x) => /Link copied/.test(x)));
    check('no page errors', !errors.length, errors.join(' | '));
    await page.context().close();
  }

  console.log('Social: markdown, messages, likes, replies');
  {
    const long = 'Intro ' + 'word '.repeat(80) + '& tail';
    const acts = [
      listAct(9101, { type: 'TEXT', text: 'Hi __there__ ~!the twist!~ [x](javascript:alert(1)) [ok](https://anilist.co) img220(https://i.example/a.png) ' + 'B'.repeat(160) }),
      listAct(9102, { type: 'TEXT', text: long }),
      listAct(9103, { status: 'read chapter', progress: '12', media: node(1004, { type: 'MANGA' }) }),
      listAct(9104, { createdAt: NOW() - 400 * 86400, likeCount: 12345 }),
    ];
    const ctl = { custom: (q, v) => {
      if (q.includes('activities(')) return { Page: { pageInfo: { hasNextPage: false }, activities: acts } };
      if (/Activity\s*\(id/.test(q) && v.id === 9200) return { Activity: { id: 9200, type: 'MESSAGE', message: 'Hello **you**', createdAt: NOW() - 30,
        likeCount: 0, replyCount: 0, isLiked: false, user: user(7006), replies: [] } };
      return undefined;
    } };
    const { page, errors } = await boot(b, ctl);
    await page.evaluate(() => switchTab('social'));
    await wait(page, 1500);
    const c1 = await page.evaluate(() => {
      const card = document.querySelector('.activity-card[data-activity-id="9101"]');
      const text = card.querySelector('.activity-text');
      return { visible: text.innerText, bold: !!text.querySelector('strong'), spoilerHidden: text.querySelector('.md-spoiler-body')?.hidden,
        hrefs: [...text.querySelectorAll('a')].map((a) => a.getAttribute('href')), img: !!text.querySelector('img') };
    });
    check('spoiler hidden, text not shown', c1.spoilerHidden === true && !c1.visible.includes('twist'), c1.visible.slice(0, 60));
    check('bold rendered, unsafe link dropped, image a link in the feed',
      c1.bold && !c1.hrefs.some((h) => /javascript/i.test(h)) && c1.hrefs.includes('https://anilist.co') && c1.hrefs.includes('https://i.example/a.png') && !c1.img,
      JSON.stringify(c1.hrefs));
    await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9101"] .md-spoiler-btn').click());
    const revealed = await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9101"] .activity-text').innerText);
    check('spoiler revealed by a tap', revealed.includes('the twist'));
    const wide = await page.evaluate(() => {
      const card = document.querySelector('.activity-card[data-activity-id="9101"]');
      return card.querySelector('.activity-text').scrollWidth <= card.querySelector('.activity-text').clientWidth + 1;
    });
    check('a long unbroken word wraps', wide);
    const c2 = await page.evaluate(() => {
      const card = document.querySelector('.activity-card[data-activity-id="9102"]');
      return { html: card.querySelector('.activity-text').innerHTML, more: !!card.querySelector('.md-more') };
    });
    check('long post cut in the text with Show more, no broken entity', c2.more && !/&am(?!p;)/.test(c2.html) && c2.html.endsWith('…'), c2.html.slice(-30));
    await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9102"] .md-more').click());
    const full = await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9102"] .activity-text').textContent);
    check('Show more shows it all', full.endsWith('& tail'));
    const manga = await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9103"] .activity-content').textContent);
    check('manga activity reads "Read chapter 12 of …"', /^Read chapter 12 of Show 1004/.test(manga.trim()), manga.trim());
    const old = await page.evaluate(() => ({ t: document.querySelector('.activity-card[data-activity-id="9104"] .activity-time').textContent,
      likes: document.querySelector('.activity-card[data-activity-id="9104"] .like-count').textContent,
      label: document.querySelector('.activity-card[data-activity-id="9104"] .like-btn').getAttribute('aria-label') }));
    check('a year-old post says "1y ago"; counts formatted', /1y ago/.test(old.t) && old.likes === '12.3K' && old.label === 'Like (12.3K)', JSON.stringify(old));
    const aria = await page.evaluate(() => {
      const card = document.querySelector('.activity-card[data-activity-id="9101"]');
      return { pressed: card.querySelector('.like-btn').getAttribute('aria-pressed'),
        reply: card.querySelector('.reply-toggle').getAttribute('aria-label'),
        input: card.querySelector('.activity-reply-input').getAttribute('aria-label'),
        avatar: card.querySelector('.activity-avatar').tagName, thumb: document.querySelector('button.activity-thumb')?.tagName,
        // Manga has no page here, so its cover links to AniList instead.
        manga: document.querySelector('.activity-card[data-activity-id="9103"] .activity-thumb')?.tagName };
    });
    check('like/replies labelled, reply input labelled, avatar and cover are buttons',
      aria.pressed === 'false' && aria.reply === 'Replies (0)' && aria.input === 'Reply' && aria.avatar === 'BUTTON' && aria.thumb === 'BUTTON' && aria.manga === 'A', JSON.stringify(aria));

    // Like: instant; then a failure rolls back with a toast.
    ctl.delay = (q) => (q.includes('ToggleLikeV2') ? 1200 : 0);
    const prev = ctl.custom;
    ctl.custom = (q, v) => (q.includes('ToggleLikeV2') ? { ToggleLikeV2: { id: v.id, likeCount: 3, isLiked: true } } : prev(q, v));
    await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9101"] .like-btn').click());
    await wait(page, 200);
    const during = await page.evaluate(() => { const b = document.querySelector('.activity-card[data-activity-id="9101"] .like-btn');
      return { liked: b.classList.contains('liked'), n: b.querySelector('.like-count').textContent, pressed: b.getAttribute('aria-pressed') }; });
    check('like shows at once', during.liked && during.n === '3' && during.pressed === 'true', JSON.stringify(during));
    await wait(page, 1300);
    ctl.delay = () => 0;
    ctl.custom = (q, v) => (q.includes('ToggleLikeV2') ? { __status: 400 } : prev(q, v));
    await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9102"] .like-btn').click());
    await wait(page, 1200);
    const back = await page.evaluate(() => { const b = document.querySelector('.activity-card[data-activity-id="9102"] .like-btn');
      return { liked: b.classList.contains('liked'), n: b.querySelector('.like-count').textContent }; });
    check('failed like rolls back, with a toast', !back.liked && back.n === '2' && (await toasts(page)).some((x) => /Couldn.t like/.test(x)), JSON.stringify(back));

    // Uncertain (dropped connection): read back, never toggled twice.
    let toggles = 0;
    ctl.custom = (q, v) => {
      if (q.includes('ToggleLikeV2')) { toggles++; return 'abort'; }
      if (/Activity\s*\(id/.test(q)) return { Activity: { id: v.id, likeCount: 7, isLiked: true } };
      return prev(q, v);
    };
    await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9104"] .like-btn').click());
    await wait(page, 2500);
    const unc = await page.evaluate(() => { const b = document.querySelector('.activity-card[data-activity-id="9104"] .like-btn');
      return { liked: b.classList.contains('liked'), n: b.querySelector('.like-count').textContent }; });
    check('uncertain like: sent once, state read back', toggles === 1 && unc.liked && unc.n === '7', JSON.stringify({ toggles, ...unc }));

    // Reply failure: pending reply removed, text back, toast.
    ctl.custom = (q, v) => (q.includes('SaveActivityReply') ? { __status: 400 } : prev(q, v));
    ctl.delay = (q) => (q.includes('SaveActivityReply') ? 700 : 0);
    await page.evaluate(() => {
      const card = document.querySelector('.activity-card[data-activity-id="9101"]');
      card.querySelector('.reply-toggle').click();
      card.querySelector('.activity-reply-input').value = 'my reply';
      card.querySelector('.activity-reply-send').click();
    });
    await wait(page, 100);
    const pend = await page.evaluate(() => document.querySelectorAll('.activity-card[data-activity-id="9101"] .activity-reply.is-pending').length);
    await wait(page, 1500);
    ctl.delay = () => 0;
    const rf = await page.evaluate(() => { const card = document.querySelector('.activity-card[data-activity-id="9101"]');
      return { replies: card.querySelectorAll('.activity-reply').length, input: card.querySelector('.activity-reply-input').value,
        count: card.querySelector('.reply-count').textContent }; });
    check('reply shows at once, then a failure takes it back', pend === 1 && rf.replies === 0 && rf.input === 'my reply' && rf.count === '0'
      && (await toasts(page)).some((x) => /Couldn.t post your reply/.test(x)), JSON.stringify(rf));
    ctl.custom = prev;

    // Back to the tab: same pages, your like still there, nothing refetched.
    const before = (ctl.log || []).filter((r) => r.q.includes('activities(')).length;
    await page.evaluate(() => switchTab('home'));
    await wait(page, 300);
    await page.evaluate(() => switchTab('social'));
    await wait(page, 600);
    const kept = await page.evaluate(() => document.querySelector('.activity-card[data-activity-id="9101"] .like-btn').classList.contains('liked'));
    const afterN = (ctl.log || []).filter((r) => r.q.includes('activities(')).length;
    check('returning keeps the feed and your like, no refetch', kept && afterN === before, `${before} → ${afterN}`);
    await page.evaluate(() => document.getElementById('social-refresh-btn').click());
    await wait(page, 1000);
    check('Refresh reloads from AniList', (ctl.log || []).filter((r) => r.q.includes('activities(')).length === afterN + 1);

    // A message: its text, and its like works.
    ctl.custom = (q, v) => (q.includes('ToggleLikeV2')
      ? (q.includes('MessageActivity') ? { ToggleLikeV2: { id: v.id, likeCount: 1, isLiked: true } } : { ToggleLikeV2: {} })
      : prev(q, v));
    await page.evaluate(() => openActivity(9200));
    await wait(page, 1200);
    const msg = await page.evaluate(() => document.querySelector('#activity-body .activity-text')?.innerHTML || '');
    check('a message renders its text', /Hello <strong>you<\/strong>/.test(msg), msg);
    await page.evaluate(() => document.querySelector('#activity-body .like-btn').click());
    await wait(page, 800);
    const ml = await page.evaluate(() => { const b = document.querySelector('#activity-body .like-btn');
      return { liked: b.classList.contains('liked'), n: b.querySelector('.like-count').textContent }; });
    check('liking a message works', ml.liked && ml.n === '1', JSON.stringify(ml));
    const openReplies = await page.evaluate(() => document.querySelector('#activity-body .activity-replies').classList.contains('open'));
    check('the activity page opens with replies showing', openReplies);
    check('no page errors', !errors.length, errors.join(' | '));
    await page.context().close();
  }

  console.log('Social: Retry that falls back says so');
  {
    let friendsCalls = 0;
    const ctl = { custom: (q) => {
      if (q.includes('isFollowing: true') && q.includes('activities(')) {
        friendsCalls++;
        return friendsCalls === 1 ? { __status: 400 } : { Page: { pageInfo: { hasNextPage: false }, activities: [] } };
      }
      return undefined;
    } };
    const { page } = await boot(b, ctl);
    await page.evaluate(() => switchTab('social'));
    await wait(page, 1500);
    const first = await page.evaluate(() => document.querySelector('#social-feed .scroll-sentinel')?.textContent || '');
    check('first-page failure says "Couldn\'t load." (not "more")', /Couldn.t load\./.test(first) && !/more/.test(first), first);
    await page.evaluate(() => document.querySelector('#social-feed .retry-btn').click());
    await wait(page, 1500);
    const n = await page.evaluate(() => ({ notice: !!document.querySelector('#social-feed .social-fallback-notice'),
      cards: document.querySelectorAll('#social-feed .activity-card').length }));
    check('after Retry falls back to everyone, the notice is there', n.notice && n.cards > 0, JSON.stringify(n));
    await page.context().close();
  }

  console.log('Notifications');
  {
    let fail = true;
    const items = [
      { __typename: 'ActivityReplyLikeNotification', id: 11, createdAt: NOW() - 50, context: ' liked your activity reply.', activityId: 9001, user: user(7002) },
      { __typename: 'ThreadCommentReplyNotification', id: 12, createdAt: NOW() - 60, context: ' replied', commentId: 55, thread: { id: 77, title: 'Best of <2026>' }, user: user(7003) },
      { __typename: 'MediaDeletionNotification', id: 13, createdAt: NOW() - 70, deletedMediaTitle: 'Gone Show' },
      { __typename: 'MediaMergeNotification', id: 14, createdAt: NOW() - 80, deletedMediaTitles: ['Old A'], media: node(1005) },
      { __typename: 'FollowingNotification', id: 15, createdAt: NOW() - 90, context: ' started following you.', user: user(7004) },
    ];
    const ctl = { custom: (q) => {
      if (q.includes('notifications(')) return fail ? { __status: 500 } : { Page: { notifications: items } };
      if (q.includes('unreadNotificationCount') && !q.includes('statistics')) return { Viewer: { unreadNotificationCount: 7 } };
      return undefined;
    } };
    const shown = [];
    const { page, errors, context } = await boot(b, ctl, { init: () => {
      window.__shown = [];
      const reg = { showNotification: (t, o) => { window.__shown.push({ t, tag: o.tag, body: o.body }); return Promise.resolve(); },
        pushManager: { getSubscription: () => Promise.resolve(null) } };
      try { Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(reg) }); } catch (e) {}
    } });
    await context.grantPermissions(['notifications']);
    await page.evaluate(() => setNotifBadge(7));
    await page.evaluate(() => openNotifications());
    await wait(page, 6000);
    const f = await page.evaluate(() => ({ text: document.getElementById('notif-body').textContent.trim().replace(/\s+/g, ' '),
      retry: !!document.querySelector('#notif-body .retry-btn'), badge: document.getElementById('notif-count-badge').hidden }));
    check('failure: error + Retry, badge kept', /Couldn't load notifications/.test(f.text) && f.retry && !f.badge, JSON.stringify(f));
    fail = false;
    await page.evaluate(() => document.querySelector('#notif-body .retry-btn').click());
    await wait(page, 1200);
    const rows = await page.evaluate(() => [...document.querySelectorAll('#notif-body .notif-item')].map((r) => ({
      tag: r.tagName, text: r.querySelector('.notif-text').textContent.trim(), href: r.getAttribute('href') })));
    check('reply like says "liked your reply"', rows[0]?.text === 'friend7002 liked your reply.' && rows[0].tag === 'BUTTON', JSON.stringify(rows[0]));
    check('thread reply: words, escaped title, link to the AniList thread',
      rows[1]?.tag === 'A' && rows[1].href === 'https://anilist.co/forum/thread/77/comment/55' && rows[1].text === 'friend7003 replied to your comment in Best of <2026>.',
      JSON.stringify(rows[1]));
    check('deleted show: plain text, not a button', rows[2]?.tag === 'DIV' && /Gone Show was removed/.test(rows[2].text), JSON.stringify(rows[2]));
    check('merge names both', /Old A merged into Show 1005/.test(rows[3]?.text || ''), rows[3]?.text);
    check('badge cleared only after a good load', await page.evaluate(() => document.getElementById('notif-count-badge').hidden));
    const bell = await page.evaluate(() => { setNotifBadge(3); return document.getElementById('notif-bell').getAttribute('aria-label'); });
    check('bell label carries the count', bell === 'Notifications, 3 unread', bell);

    // In-app alerts: the first look only learns; a new one alerts via the SW, tagged as push.
    await page.evaluate(() => { localStorage.removeItem('anilog-shown-notif-ids'); loadShownNotifIds(); });
    await page.evaluate(() => fetchAndSurfaceNewNotifs());
    const firstShown = await page.evaluate(() => window.__shown.length);
    items.unshift({ __typename: 'ActivityLikeNotification', id: 21, createdAt: NOW(), context: ' liked your activity.', activityId: 9001, user: user(7009, 'yuzu') });
    await page.evaluate(() => fetchAndSurfaceNewNotifs());
    const alerts = await page.evaluate(() => window.__shown);
    check('first look alerts nothing; a new one alerts once, via the worker, tagged like push',
      firstShown === 0 && alerts.length === 1 && alerts[0].tag === 'like-21' && alerts[0].body === 'yuzu liked your activity.', JSON.stringify(alerts));
    check('no page errors', !errors.length, errors.join(' | '));
    await page.context().close();
  }

  console.log('Notifications: the Allow prompt');
  {
    const { page } = await boot(b, {}, { init: () => {
      let perm = 'default';
      Object.defineProperty(Notification, 'permission', { get: () => perm });
      Notification.requestPermission = () => { perm = 'denied'; return Promise.resolve('denied'); };
    } });
    await page.evaluate(() => openNotifications());
    await wait(page, 1200);
    const had = await page.evaluate(() => !!document.getElementById('notif-perm-btn'));
    await page.evaluate(() => document.getElementById('notif-perm-btn').click());
    await wait(page, 300);
    const gone = await page.evaluate(() => !document.querySelector('.notif-perm-prompt'));
    check('refused: the prompt goes and the toast says why', had && gone && (await toasts(page)).some((x) => /blocked/.test(x)));
    await page.context().close();
  }

  console.log('People');
  {
    let fail = true;
    const ctl = { custom: (q, v) => {
      if (q.includes('following(') && !q.includes('$page')) {
        if (fail) return { __status: 500 };
        return { following: { pageInfo: { total: 60, hasNextPage: true }, following: Array.from({ length: 50 }, (_, i) => user(7000 + i)) },
          followers: { pageInfo: { total: 2, hasNextPage: false }, followers: [user(7100), user(7101)] } };
      }
      if (q.includes('following(') && q.includes('$page')) return { following: { pageInfo: { total: 60, hasNextPage: false },
        following: Array.from({ length: 10 }, (_, i) => user(7050 + i)) } };
      if (/User\s*\(/.test(q) && v.id === 7003) return { User: { id: 7003, name: 'haru_x', avatar: { large: IMG },
        statistics: { anime: { count: 3, minutesWatched: 100, meanScore: 70, episodesWatched: 9, statuses: [], scores: [], genres: [], formats: [], releaseYears: [] } } } };
      return undefined;
    } };
    const { page, errors } = await boot(b, ctl);
    await page.evaluate(() => { switchTab('profile'); });
    await wait(page, 5500);
    await page.evaluate(() => openFollowList('following'));
    await wait(page, 5500);
    const f = await page.evaluate(() => ({ retry: !!document.querySelector('#follow-list .state-panel .retry-btn'),
      skel: document.querySelectorAll('#follow-list .skeleton').length }));
    check('Following failure: message + Retry, no endless skeleton', f.retry && f.skel === 0, JSON.stringify(f));
    fail = false;
    await page.evaluate(() => document.querySelector('#follow-list .retry-btn').click());
    await wait(page, 1200);
    await page.evaluate(() => document.getElementById('follow-more').click());
    await wait(page, 1000);
    const n1 = await page.evaluate(() => document.querySelectorAll('#follow-list .follow-row').length);
    await page.evaluate(() => { closeOverlay('follow-overlay'); switchTab('home'); });
    await wait(page, 300);
    await page.evaluate(() => { switchTab('profile'); });
    await wait(page, 1200);
    await page.evaluate(() => openFollowList('following'));
    await wait(page, 600);
    const n2 = await page.evaluate(() => document.querySelectorAll('#follow-list .follow-row').length);
    check('loaded pages survive a revisit', n1 === 60 && n2 === 60, `${n1} → ${n2}`);
    await page.evaluate(() => closeOverlay('follow-overlay'));

    const t0 = await page.evaluate(() => { openUser(7003); return document.getElementById('user-title').textContent; });
    await wait(page, 1800);
    const u = await page.evaluate(() => ({ title: document.getElementById('user-title').textContent,
      scores: [...document.querySelectorAll('#user-list-rows .row-score-user')].map((e) => e.textContent),
      heading: document.querySelector('#user-body h3.section-title')?.textContent }));
    check('profile by id: "Profile", then the name', t0 === 'Profile' && u.title === 'haru_x', `${t0} → ${u.title}`);
    if (NEW) {
      // New draws their list as posters unless you chose rows. A poster's
      // score is theirs when it isn't marked as yours.
      const p = await page.evaluate(() => [...document.querySelectorAll('#user-list-rows .list-card .card-sub-score')]
        .map((e) => ({ text: e.textContent, you: e.classList.contains('is-you') })));
      check('their posters\' scores aren\'t marked as yours', p.length > 0 && p.every((s) => !s.you && !/\byou\b/.test(s.text)), JSON.stringify(p.slice(0, 2)));
      // Then the same page as rows, opened by id again.
      await page.evaluate(() => { closeOverlay('user-overlay'); state.libView = 'list'; });
      await wait(page, 400);
      await page.evaluate(() => openUser(7003));
      await wait(page, 1800);
      u.scores = await page.evaluate(() => [...document.querySelectorAll('#user-list-rows .row-score-user')].map((e) => e.textContent));
    }
    check('their scores are labelled theirs, not "you"', u.scores.length > 0 && u.scores.every((s) => !/ you$/.test(s)), u.scores.slice(0, 2).join());
    check('profile has a Statistics heading', u.heading === 'Statistics', u.heading);
    check('no page errors', !errors.length, errors.join(' | '));
    await page.context().close();
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
