// Pages stack: whatever is opened from inside a page shows on top of it, and
// Back returns to exactly the page before — its content, scroll and state.
//
// What this guards:
//  - a show opened from a friend's profile, an activity or Top 100 is the
//    page on top (it used to open underneath, or close the list it came from)
//  - show → relation → recommendation → Back → Back walks back through each
//    show, and the first is the same page (scroll, Read more, its characters)
//  - Back by button, Escape and the system gesture all pop one page
//  - a browse overlay (Top 100, a genre) keeps its loaded cards and scroll
//  - a friend's statistic jumps to Search with every page out of the way
//  - the voice-actor page lists roles; a slow first person can't land on the
//    second; a failed load says so, with Retry
//  - below-the-fold data isn't written into the cached core response
const { chromium } = require('playwright');
const { makeState, handler, IMG } = require('./anilist-fake');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};

const node = (id) => ({ id, type: 'ANIME', format: 'TV', episodes: 12, averageScore: 75,
  title: { userPreferred: 'Show ' + id, english: 'Show ' + id, romaji: 'Show ' + id },
  coverImage: { large: IMG, extraLarge: IMG, color: '#336699' },
  season: 'FALL', seasonYear: 2022, startDate: { year: 2022, month: 10, day: 1 } });
const below = (id) => ({ id,
  characters: { edges: [0, 1, 2].map((i) => ({ role: 'MAIN',
    node: { id: id * 10 + i, name: { userPreferred: `Char ${id}-${i}` }, image: { large: IMG } },
    voiceActors: [{ id: 80 + i, name: { userPreferred: 'Voice ' + i }, image: { large: IMG }, languageV2: 'Japanese' }] })) },
  relations: { edges: [{ relationType: 'SEQUEL', node: node(id + 100) }] },
  recommendations: { edges: [0, 1, 2].map((i) => ({ node: { mediaRecommendation: node(id + 200 + i) } })) },
});
const user = (id) => ({ id, name: 'friend' + id, avatar: { large: IMG, medium: IMG } });
const act = (id) => ({ id, type: 'ANIME_LIST', status: 'watched episode', progress: '3',
  createdAt: Math.floor(Date.now() / 1000) - 60, likeCount: 0, replyCount: 0, isLiked: false,
  user: user(7001), media: node(1003), replies: [] });

function rich(S, ctl) {
  const h = handler(S);
  return async (route) => {
    const u = route.request().url();
    if (!u.includes('graphql')) return h(route);
    const body = JSON.parse(route.request().postData() || '{}');
    const q = body.query || '', v = body.variables || {};
    const J = (d) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: d }) });
    if (ctl.delay) { const ms = ctl.delay(q, v); if (ms) await new Promise((r) => setTimeout(r, ms)); }
    if (ctl.fail && ctl.fail(q, v)) return route.fulfill({ status: 400, contentType: 'application/json', body: '{"errors":[{"message":"no","status":400}]}' });
    if (q.includes('characters(') && q.includes('recommendations')) return J({ Media: below(v.id) });
    if (q.includes('mediaList(mediaId')) return J({ Page: { mediaList: [1, 2].map((i) => ({ userId: 7000 + i,
      status: 'CURRENT', score: 8, progress: 3, user: user(7000 + i) })) } });
    if (/Staff\s*\(/.test(q) && q.includes('characterMedia')) return J({ Staff: { characterMedia: {
      pageInfo: { hasNextPage: false }, edges: [1, 2, 3].map((i) => ({ characterRole: 'MAIN',
        characters: [{ id: 60 + i, name: { userPreferred: `Role ${v.id}-${i}` }, image: { large: IMG } }], node: node(3000 + i) })) } } });
    if (/Staff\s*\(/.test(q)) return J({ Staff: { name: { userPreferred: 'Staff #' + v.id }, image: { large: IMG },
      languageV2: 'Japanese', primaryOccupations: ['Voice Actor'] } });
    if (/Activity\s*\(id/.test(q)) return J({ Activity: act(v.id) });
    if (q.includes('activities(')) return J({ Page: { pageInfo: { hasNextPage: false }, activities: [act(9001)] } });
    if (q.includes('notifications(')) return J({ Page: { notifications: [
      { __typename: 'AiringNotification', id: 1, episode: 4, createdAt: 1, media: node(1004) }] } });
    // Long synopsis, so Read more has something to keep.
    if (q.includes('Media(id:') && q.includes('externalLinks')) {
      let got = null;
      await h({ request: () => route.request(), continue: () => route.continue(), fulfill: (r) => { got = r; return Promise.resolve(); } });
      const j = JSON.parse(got.body);
      if (j.data?.Media) {
        j.data.Media.description = 'A long synopsis. '.repeat(40);
        j.data.Media.title = node(v.id).title;
      }
      return route.fulfill({ ...got, body: JSON.stringify(j) });
    }
    return h(route);
  };
}

const BASE = { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK', listStatus: 'CURRENT' };
async function boot(b, ctl = {}, prefs = {}) {
  const S = makeState();
  const page = await b.newPage({ viewport: { width: 393, height: 852 } });
  await page.addInitScript((p) => {
    if (sessionStorage.getItem('seeded')) return;
    localStorage.setItem('anilog-prefs', JSON.stringify(p));
    sessionStorage.setItem('seeded', '1');
  }, { ...BASE, ...prefs });
  await page.route('**/*', rich(S, ctl));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto((process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(2200);
  // A real gesture, so the back watcher is trusted: the tab you're on, which
  // opens nothing.
  const nav = await page.evaluate(() => {
    const r = document.querySelector('.nav-btn[data-tab="home"]').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(nav.x, nav.y);
  return { page, S, errors };
}

const wait = (page, ms = 600) => page.waitForTimeout(ms);
// What's on screen: the visible overlays in paint order, and who owns the
// middle of the screen.
const snap = (page) => page.evaluate(() => {
  const vis = [...document.querySelectorAll('.overlay.visible')]
    .sort((a, b) => (+getComputedStyle(a).zIndex) - (+getComputedStyle(b).zIndex));
  const hit = document.elementFromPoint(200, 500)?.closest('.overlay');
  return {
    open: vis.map((e) => e.id),
    top: hit ? hit.id : '',
    title: document.getElementById('detail-title').textContent,
    tab: state.activeTab,
    stack: pageStack.map((e) => `${e.id.replace('-overlay', '')}:${e.key ?? ''}`),
  };
});

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  console.log('Show → relation → recommendation, and back');
  {
    const { page, errors } = await boot(b);
    await page.evaluate(() => { switchTab('search'); openMedia(1000); });
    await wait(page, 1200);
    // Leave the first page in a state worth keeping: synopsis open, scrolled.
    await page.evaluate(() => {
      document.querySelector('#detail-body .desc-toggle').click();
      document.getElementById('detail-body').scrollTop = 420;
    });
    const a = await page.evaluate(() => document.getElementById('detail-body').scrollTop);
    await page.evaluate(() => document.querySelector('#detail-body [data-relations-carousel] .card').click());
    await wait(page, 1200);
    let s = await snap(page);
    check('a relation opens as a new page on top', s.title === 'Show 1100' && s.top === 'detail-overlay'
      && s.stack.join() === 'detail:1000,detail:1100', JSON.stringify(s));
    check('the new page starts at the top', await page.evaluate(() => document.getElementById('detail-body').scrollTop) === 0);
    await page.evaluate(() => document.querySelector('#detail-body [data-recs-carousel] .card').click());
    await wait(page, 1200);
    s = await snap(page);
    check('a recommendation stacks a third page', s.title === 'Show 1300' && s.stack.length === 3, JSON.stringify(s));

    await page.evaluate(() => document.querySelector('#detail-overlay .back-btn').click());
    await wait(page, 400);
    s = await snap(page);
    check('Back (button) returns to the relation', s.title === 'Show 1100' && s.stack.length === 2, JSON.stringify(s));
    await page.keyboard.press('Escape');
    await wait(page, 400);
    s = await snap(page);
    const first = await page.evaluate(() => ({
      scroll: document.getElementById('detail-body').scrollTop,
      open: !document.querySelector('#detail-body .detail-desc').classList.contains('collapsed'),
      current: currentMedia?.id,
      chars: [...document.querySelectorAll('#detail-body .character-card .character-name')].map((e) => e.textContent),
    }));
    check('Escape returns to the first show, as it was left', s.title === 'Show 1000' && s.stack.length === 1
      && Math.abs(first.scroll - a) <= 1 && first.open && first.current === 1000, JSON.stringify({ s, first, a }));
    // Its characters still belong to it: the tap opens this show's character.
    await page.evaluate(() => document.querySelector('#detail-body .character-card').click());
    await wait(page, 400);
    const ch = await page.evaluate(() => document.getElementById('character-title').textContent);
    check('a character tap on the restored page opens its own character', ch === 'Char 1000-0', ch);
    await page.evaluate(() => backWatcher.requestClose());
    await wait(page, 400);
    await page.evaluate(() => backWatcher.requestClose());
    await wait(page, 400);
    s = await snap(page);
    check('the back gesture pops the character, then the show', s.open.length === 0 && s.tab === 'search', JSON.stringify(s));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('Opened from a profile, an activity, notifications');
  {
    const { page, errors } = await boot(b);
    await page.evaluate(() => openUser(7001, 'friend7001'));
    await wait(page, 1200);
    await page.evaluate(() => document.querySelector('#user-list-rows [data-media-id]').click());
    await wait(page, 1000);
    let s = await snap(page);
    check('a show in a friend\'s list opens on top of the profile', s.top === 'detail-overlay'
      && s.open.join() === 'user-overlay,detail-overlay', JSON.stringify(s));
    await page.keyboard.press('Escape');
    await wait(page, 400);
    s = await snap(page);
    const rows = await page.evaluate(() => document.querySelectorAll('#user-list-rows [data-media-id]').length);
    check('Back returns to the friend\'s list, still loaded', s.top === 'user-overlay' && rows > 0, JSON.stringify({ s, rows }));

    await page.evaluate(() => { closeAllPages(); openActivity(9001); });
    await wait(page, 800);
    await page.evaluate(() => document.querySelector('#activity-body .activity-thumb').click());
    await wait(page, 800);
    s = await snap(page);
    check('a show tapped in an activity opens on top of it', s.top === 'detail-overlay', JSON.stringify(s));
    await page.keyboard.press('Escape');
    await wait(page, 400);
    await page.evaluate(() => document.querySelector('#activity-body .activity-avatar').click());
    await wait(page, 800);
    s = await snap(page);
    check('a person tapped in an activity opens on top of it', s.top === 'user-overlay'
      && s.stack.join() === 'activity:9001,user:7001', JSON.stringify(s));

    await page.evaluate(() => { closeAllPages(); openNotifications(); });
    await wait(page, 800);
    await page.evaluate(() => document.querySelector('#notif-body .notif-item').click());
    await wait(page, 800);
    s = await snap(page);
    check('a notification opens its show above the list', s.top === 'detail-overlay'
      && s.stack.join() === 'notif:,detail:1004', JSON.stringify(s));
    await page.keyboard.press('Escape');
    await wait(page, 400);
    s = await snap(page);
    check('Back returns to the notifications', s.top === 'notif-overlay', JSON.stringify(s));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('Show → friend → their show → back, back');
  {
    const { page, errors } = await boot(b);
    await page.evaluate(() => openMedia(1001));
    await wait(page, 1500);
    await page.evaluate(() => document.querySelector('#detail-friends .friend-avatar').click());
    await wait(page, 1000);
    let s = await snap(page);
    check('a friend opens above the show', s.top === 'user-overlay', JSON.stringify(s));
    await page.evaluate(() => [...document.querySelectorAll('#user-list-rows [data-media-id]')]
      .find((e) => e.dataset.mediaId !== '1001').click());
    await wait(page, 1000);
    s = await snap(page);
    check('their show opens above them', s.top === 'detail-overlay' && s.stack.length === 3 && s.title !== 'Show 1001', JSON.stringify(s));
    await page.keyboard.press('Escape');
    await wait(page, 400);
    s = await snap(page);
    check('Back: the friend again', s.top === 'user-overlay' && s.stack.length === 2, JSON.stringify(s));
    await page.keyboard.press('Escape');
    await wait(page, 400);
    s = await snap(page);
    const friends = await page.evaluate(() => document.querySelectorAll('#detail-friends .friend-avatar').length);
    check('Back: the first show, friends row and all', s.top === 'detail-overlay' && s.title === 'Show 1001'
      && friends === 2 && s.stack.join() === 'detail:1001', JSON.stringify({ s, friends }));

    // A friend's statistic leaves every page for Search.
    await page.evaluate(() => document.querySelector('#detail-friends .friend-avatar').click());
    await wait(page, 1200);
    await page.evaluate(() => document.querySelector('#ustats-body [data-stat-kind="format"]').click());
    await wait(page, 600);
    s = await snap(page);
    check('a friend\'s statistic opens Search with no page over it', s.tab === 'search' && s.open.length === 0
      && s.stack.length === 0, JSON.stringify(s));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('Browse overlays keep their place');
  {
    const { page, errors } = await boot(b);
    await page.evaluate(() => { switchTab('search'); openCategory('SCORE_DESC', 'ANIME', 'Top 100', { noSort: true }); });
    await wait(page, 1200);
    await page.evaluate(() => { document.querySelector('#category-overlay .overlay-body').scrollTop = 300; });
    const before = await page.evaluate(() => ({
      n: document.querySelectorAll('#category-grid .card').length,
      y: document.querySelector('#category-overlay .overlay-body').scrollTop,
    }));
    await page.evaluate(() => document.querySelectorAll('#category-grid .card')[5].click());
    await wait(page, 1000);
    let s = await snap(page);
    check('a show from Top 100 opens above it, Top 100 stays open', s.top === 'detail-overlay'
      && s.open.join() === 'category-overlay,detail-overlay', JSON.stringify(s));
    await page.keyboard.press('Escape');
    await wait(page, 400);
    const after = await page.evaluate(() => ({
      n: document.querySelectorAll('#category-grid .card').length,
      y: document.querySelector('#category-overlay .overlay-body').scrollTop,
      top: document.elementFromPoint(200, 500)?.closest('.overlay')?.id,
    }));
    check('Back returns to Top 100 with its cards and scroll', after.top === 'category-overlay'
      && after.n === before.n && Math.abs(after.y - before.y) <= 1 && before.y > 0, JSON.stringify({ before, after }));

    // Genre → show → another genre → back, back: the first genre as it was.
    await page.evaluate(() => { closeAllPages(); openGenre('Action', 'ANIME'); });
    await wait(page, 1200);
    await page.evaluate(() => { document.querySelector('#genre-overlay .overlay-body').scrollTop = 200; });
    await page.evaluate(() => document.querySelector('#genre-grid .card').click());
    await wait(page, 1200);
    await page.evaluate(() => openGenre('Drama', 'ANIME'));
    await wait(page, 1200);
    s = await snap(page);
    check('a second genre opens above the show', s.top === 'genre-overlay'
      && s.stack.join() === 'genre:Action:ANIME,detail:1000,genre:Drama:ANIME', JSON.stringify(s));
    // The sort button belongs to whichever genre is up.
    await page.evaluate(() => document.getElementById('genre-sort-btn').click());
    await wait(page, 300);
    const sortOpen = await page.evaluate(() => document.getElementById('sort-modal').classList.contains('visible'));
    check('the new page\'s sort button works', sortOpen);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await wait(page, 300);
    await page.keyboard.press('Escape');
    await wait(page, 400);
    const g = await page.evaluate(() => ({
      title: document.getElementById('genre-title').textContent,
      state: genreState.genre,
      n: document.querySelectorAll('#genre-grid .card').length,
      y: document.querySelector('#genre-overlay .overlay-body').scrollTop,
      stack: pageStack.map((e) => e.id),
    }));
    check('Back, Back: the first genre with its cards and scroll', g.title === 'Action' && g.state === 'Action'
      && g.n > 0 && g.y === 200 && g.stack.join() === 'genre-overlay', JSON.stringify(g));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('Voice actor');
  {
    const ctl = {};
    const { page, errors } = await boot(b, ctl);
    await page.evaluate(() => openMedia(1000));
    await wait(page, 1200);
    await page.evaluate(() => document.querySelector('#detail-body .character-card').click());
    await wait(page, 300);
    await page.evaluate(() => document.querySelector('#character-body .va-row').click());
    await wait(page, 1000);
    const r = await page.evaluate(() => ({
      roles: [...document.querySelectorAll('#staff-grid .va-role-row .va-role-name')].map((e) => e.textContent),
      hero: document.querySelector('#staff-hero .staff-hero-name')?.textContent,
    }));
    check('the voice actor lists their roles', r.roles.length === 3 && r.hero === 'Staff #80', JSON.stringify(r));
    await page.evaluate(() => document.querySelector('#staff-grid .va-role-row').click());
    await wait(page, 1000);
    let s = await snap(page);
    check('a role opens its show on top', s.title === 'Show 3001' && s.top === 'detail-overlay', JSON.stringify(s));

    // A slow first person mustn't land on the second.
    ctl.delay = (q, v) => (/Staff\s*\(/.test(q) && !q.includes('characterMedia') && v.id === 90 ? 1500 : 0);
    await page.evaluate(() => { closeAllPages(); openVA(90, 'Slow'); });
    await wait(page, 200);
    await page.evaluate(() => { closeAllPages(); openVA(91, 'Fast'); });
    await wait(page, 2200);
    const hero = await page.evaluate(() => document.querySelector('#staff-hero .staff-hero-name')?.textContent);
    check('opening two people quickly shows the second', hero === 'Staff #91', hero);

    ctl.delay = null;
    ctl.fail = (q, v) => /Staff\s*\(/.test(q) && !q.includes('characterMedia') && v.id === 92;
    await page.evaluate(() => { closeAllPages(); openVA(92, 'Broken'); });
    await wait(page, 4000);
    const f = await page.evaluate(() => ({
      skel: !!document.querySelector('#staff-hero .skeleton'),
      name: document.querySelector('#staff-hero .staff-hero-name')?.textContent,
      retry: !!document.querySelector('#staff-hero .retry-btn'),
    }));
    check('a failed load says so, names the person, offers Retry', !f.skel && f.name === 'Broken' && f.retry, JSON.stringify(f));
    ctl.fail = null;
    await page.evaluate(() => document.querySelector('#staff-hero .retry-btn').click());
    await wait(page, 800);
    const rh = await page.evaluate(() => document.querySelector('#staff-hero .staff-hero-name')?.textContent);
    check('Retry loads them', rh === 'Staff #92', rh);
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('The cache stays as AniList sent it');
  {
    const { page } = await boot(b);
    await page.evaluate(() => openMedia(1000));
    await wait(page, 1500);
    const r = await page.evaluate(() => {
      const cores = Object.entries(cache).filter(([k, v]) => k.includes('externalLinks') && v?.Media?.id === 1000);
      return {
        cores: cores.length,
        polluted: cores.some(([, v]) => 'characters' in v.Media || 'recommendations' in v.Media),
        page: !!currentMedia?.characters,
      };
    });
    check('the cached core response has no below-the-fold data', r.cores === 1 && !r.polluted && r.page, JSON.stringify(r));
    await page.close();
  }

  console.log('A slow save doesn\'t reopen a page you left');
  {
    const ctl = {};
    const { page } = await boot(b, ctl);
    await page.evaluate(() => openMedia(1000));
    await wait(page, 1200);
    ctl.delay = (q) => (q.includes('SaveMediaListEntry') ? 1500 : 0);
    await page.evaluate(() => { document.getElementById('detail-score-pill').click(); });
    await wait(page, 300);
    await page.evaluate(() => document.querySelector('#rate-modal .rate-btn').click());
    await wait(page, 200);
    await page.evaluate(() => { closeRateModal(); closePage('detail-overlay'); });
    await wait(page, 2000);
    const s = await snap(page);
    check('the show stays closed', s.open.length === 0, JSON.stringify(s));
    await page.close();
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
