// Hostile data from AniList can't run script or restyle the app.
//
// Everything AniList returns — and much of it is written by other users —
// ends up in markup: names and titles in text, cover colours and image URLs in
// style attributes, links in href, a trailer id in an iframe URL. Escaping for
// HTML isn't enough in a style or an href, so this feeds a fake whose every
// colour, image, title, name and link is an attack, through every screen:
//
//   - no payload runs (each one pushes to window.__xss)
//   - no injected attribute exists (on*, or the x / data-x a breakout adds)
//   - no injected declaration applies (lime backgrounds or outlines) and no
//     URL smuggled out of a url() is ever requested
//   - no javascript: href or src, and the trailer iframe is only ever the
//     embed URL for a valid id
const { chromium } = require('playwright');
const { makeState, handler, IMG } = require('./anilist-fake');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};

// ---- the payloads --------------------------------------------------------------
const XSS = (tag) => `<img src=x onerror="window.__xss.push('${tag}')">`;
const COLORS = [
  'red;background:url(https://evil.example/inject-color)',
  `#000"><img src=x onerror="window.__xss.push('color')">`,
  '#fff;outline:9px solid lime',
  `red" onmouseover="window.__xss.push('colorattr')" x="`,
];
const IMGS = [
  "https://evil.example/a.png');background:lime;x:url('",
  'https://evil.example/b.png");background:url(https://evil.example/inject-img);x:url("',
  "javascript:window.__xss.push('jsimg')",
  `x" onerror="window.__xss.push('imgattr')" data-x="`,
  "https://evil.example/c.png\\');background:lime;x:url(\\'",
  "https://evil.example/d.png&#39;);background:lime;x:url(&#39;",
  IMG,
];
let n = 0;
const TEXT_KEYS = new Set(['userPreferred', 'english', 'romaji', 'name', 'description', 'text', 'message', 'context', 'languageV2']);
const IMG_KEYS = new Set(['large', 'medium', 'extraLarge', 'bannerImage', 'thumbnail', 'icon']);
function poison(o, key) {
  if (Array.isArray(o)) return o.map((x) => poison(x, key));
  if (o && typeof o === 'object') {
    const r = {};
    for (const [k, v] of Object.entries(o)) r[k] = poison(v, k);
    return r;
  }
  if (typeof o !== 'string') return o;
  if (key === 'color') return COLORS[n++ % COLORS.length];
  if (IMG_KEYS.has(key)) return IMGS[n++ % IMGS.length];
  if (key === 'genres') return `${o} ${XSS('genre')}`;
  if (TEXT_KEYS.has(key)) return `${o} ${XSS(key)}`;
  return o;
}

const node = (id, extra = {}) => ({ id, type: 'ANIME', format: `TV ${XSS('format')}`, episodes: 12,
  title: { userPreferred: 'Show ' + id, english: 'Show ' + id, romaji: 'Show ' + id },
  coverImage: { large: IMG, extraLarge: IMG, color: '#336699' }, averageScore: 75,
  season: 'FALL', seasonYear: 2022, startDate: { year: 2022, month: 10, day: 1 }, ...extra });
const user = (id) => ({ id, name: 'user' + id, avatar: { large: IMG, medium: IMG } });
const below = (id) => ({ id,
  characters: { edges: [0, 1].map((i) => ({ role: 'MAIN',
    node: { id: 50 + i, name: { userPreferred: 'Character ' + i }, image: { large: IMG } },
    voiceActors: [{ id: 80 + i, name: { userPreferred: 'Voice ' + i }, image: { large: IMG }, languageV2: 'Japanese' }] })) },
  relations: { edges: [{ relationType: 'SEQUEL', node: node(id + 100) }] },
  recommendations: { edges: [0, 1, 2].map((i) => ({ node: { mediaRecommendation: node(2000 + i) } })) },
});
const listAct = (id) => ({ id, type: 'ANIME_LIST', createdAt: Math.floor(Date.now() / 1000) - 60,
  status: `${XSS('status')} watched episode`, progress: `3 ${XSS('progress')}`,
  likeCount: 1, replyCount: 1, isLiked: false, user: user(7001), media: node(1003),
  replies: [{ id: 1, text: 'reply', createdAt: 1, user: user(7002) }] });
const textAct = (id) => ({ id, type: 'TEXT', createdAt: Math.floor(Date.now() / 1000) - 90, text: 'hello',
  likeCount: 0, replyCount: 0, isLiked: false, user: user(7003), replies: [] });
const plainAct = (id) => ({ ...listAct(id), status: XSS('status2') });

function hostile(S, requests) {
  const h = handler(S);
  return async (route) => {
    const u = route.request().url();
    if (u.includes('evil.example')) { requests.push(u); return route.fulfill({ status: 404, body: '' }); }
    if (/youtube|ytimg|dailymotion/.test(u)) { requests.push(u); return route.abort(); }
    if (!u.includes('graphql')) return h(route);
    const body = JSON.parse(route.request().postData() || '{}');
    const q = body.query || '', v = body.variables || {};
    const J = (d) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: poison(d) }) });

    if (q.includes('characters(') && q.includes('recommendations')) return J({ Media: below(v.id) });
    if (q.includes('mediaList(mediaId')) return J({ Page: { mediaList: [1, 2].map((i) => ({ userId: 7000 + i,
      status: 'CURRENT', score: 8, progress: 3, user: user(7000 + i) })) } });
    if (/Staff\s*\(/.test(q) && q.includes('characterMedia')) return J({ Staff: { characterMedia: {
      pageInfo: { hasNextPage: false }, edges: [1, 2].map((i) => ({ characterRole: `MAIN ${XSS('role')}`,
        characters: [{ id: 60 + i, name: { userPreferred: 'Role ' + i }, image: { large: IMG } }], node: node(3000 + i) })) } } });
    if (/Staff\s*\(/.test(q)) return J({ Staff: { name: { userPreferred: 'Voice X' }, image: { large: IMG },
      languageV2: 'Japanese', primaryOccupations: [XSS('occupation')] } });
    if (q.includes('activities(')) return J({ Page: { pageInfo: { hasNextPage: false },
      activities: [listAct(9001), textAct(9002), plainAct(9003)] } });
    if (/Activity\s*\(id/.test(q)) return J({ Activity: listAct(v.id || 9001) });
    if (q.includes('notifications(')) return J({ Page: { notifications: [
      { __typename: 'AiringNotification', id: 1, episode: `4 ${XSS('episode')}`, createdAt: 1, media: node(1004) },
      { __typename: 'FollowingNotification', id: 2, context: ' followed you', createdAt: 1, user: user(7004) },
      { __typename: 'ActivityLikeNotification', id: 3, activityId: 9001, createdAt: 1, user: user(7005) },
    ] } });

    // Everything else from the plain fake, then poisoned on the way out.
    let got = null;
    await h({ request: () => route.request(), continue: () => route.continue(),
      fulfill: (r) => { got = r; return Promise.resolve(); } });
    if (!got) return;
    const j = JSON.parse(got.body);
    const m = j.data?.Media;
    if (m && q.includes('externalLinks')) {
      // Show 1000: a trailer id built to break out of the iframe URL. Every
      // other show: a real-looking id with a hostile thumbnail.
      m.trailer = m.id === 1000
        ? { id: `abc" onload="window.__xss.push('trailer')" x="`, site: 'youtube', thumbnail: IMG }
        : { id: 'dQw4w9WgXcQ', site: 'youtube', thumbnail: IMG };
      m.description = `Story ${XSS('desc')}`;
      m.externalLinks = [
        { id: 1, type: 'STREAMING', site: 'Crunchyroll', url: "javascript:window.__xss.push('stream')", color: '#F88C00', icon: IMG },
        { id: 2, type: 'STREAMING', site: 'Netflix', url: 'https://www.netflix.com/x', color: '#E50914;background:lime', icon: "javascript:window.__xss.push('icon')" },
        { id: 3, type: 'STREAMING', site: 'Hulu', url: `data:text/html,<script>parent.__xss.push('data')</script>`, color: '#00ff00', icon: IMG },
      ];
    }
    return route.fulfill({ ...got, body: JSON.stringify({ data: poison(j.data) }) });
  };
}

const BASE = { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK' };
async function boot(b, prefs = {}) {
  const S = makeState();
  const requests = [];
  const page = await b.newPage({ viewport: { width: 393, height: 852 } });
  await page.addInitScript((p) => {
    window.__xss = [];
    if (window.top !== window) return;   // the trailer iframe
    if (sessionStorage.getItem('seeded')) return;
    localStorage.setItem('anilog-prefs', JSON.stringify(p));
    sessionStorage.setItem('seeded', '1');
  }, { ...BASE, ...prefs });
  await page.route('**/*', hostile(S, requests));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto((process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(2200);
  return { page, requests, errors };
}

// Every inline handler the app writes itself. Anything else is injected.
const OWN_HANDLER = /^(this\.remove\(\)|openMedia\(\d+\)|signIn\(\)|if\s*\(event\.target===this\)\s*\w+\(\)|\w+\('[\w-]+'\)|\w+\(\)|[\w.]+\([\w'",\s-]*\);?)$/;

async function audit(page, requests, where) {
  await page.waitForTimeout(500);
  const r = await page.evaluate((own) => {
    const re = new RegExp(own);
    const bad = [];
    for (const el of document.querySelectorAll('*')) {
      if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;   // the app's own SVG icons
      for (const a of el.attributes) {
        const nm = a.name.toLowerCase();
        if (nm === 'x' || nm === 'data-x') bad.push(`${el.tagName.toLowerCase()}[${nm}]`);
        if (nm.startsWith('on') && !re.test(a.value.trim())) bad.push(`${el.tagName.toLowerCase()}[${nm}="${a.value.slice(0, 50)}"]`);
        if ((nm === 'href' || nm === 'src') && /^\s*(javascript|vbscript|data:text)/i.test(a.value)) bad.push(`${el.tagName.toLowerCase()}[${nm}="${a.value.slice(0, 30)}"]`);
      }
      if (el.tagName === 'IMG' && el.getAttribute('src') === 'x') bad.push('img[src=x]');
      const cs = getComputedStyle(el);
      if (cs.backgroundColor === 'rgb(0, 255, 0)') bad.push(`lime background on .${el.className}`);
      if (cs.outlineStyle !== 'none' && cs.outlineColor === 'rgb(0, 255, 0)') bad.push(`lime outline on .${el.className}`);
    }
    const frames = [...document.querySelectorAll('iframe')].map((f) => f.getAttribute('src'));
    return { xss: window.__xss.slice(), bad: [...new Set(bad)].slice(0, 8), frames };
  }, OWN_HANDLER.source);
  const smuggled = requests.filter((u) => { try { return new URL(u).pathname.startsWith('/inject'); } catch (e) { return false; } });
  check(`${where}: no payload ran`, r.xss.length === 0, JSON.stringify(r.xss));
  check(`${where}: nothing injected`, r.bad.length === 0, JSON.stringify(r.bad));
  check(`${where}: no URL smuggled out of a url()`, smuggled.length === 0, JSON.stringify(smuggled.slice(0, 3)));
  return r;
}

const settle = (page, ms = 700) => page.waitForTimeout(ms);

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  console.log('My List, every style');
  for (const style of ['classic', 'cards', 'ring', 'editorial', 'grid']) {
    for (const tint of [false, true]) {
      const { page, requests } = await boot(b, { listStatus: 'CURRENT', listStyle: style, listTint: tint });
      const rows = await page.evaluate(() => document.querySelectorAll('#my-list-grid [data-media-id]').length);
      check(`${style}${tint ? '+tint' : ''}: the list rendered`, rows > 0, `${rows} rows`);
      await audit(page, requests, `${style}${tint ? '+tint' : ''}`);
      await page.close();
    }
  }

  console.log('Search, Seasonal, Schedule, Profile');
  {
    const { page, requests, errors } = await boot(b, { listStatus: 'CURRENT' });
    await page.evaluate(() => switchTab('search'));
    await settle(page, 1200);
    await audit(page, requests, 'search carousels');
    await page.evaluate(() => {
      const i = document.getElementById('search-input');
      i.value = 'anime';
      i.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(page, 1500);
    await audit(page, requests, 'search results');
    await page.evaluate(() => openCategory('SCORE_DESC', 'ANIME', 'Top 100', { noSort: true }));
    await settle(page, 1000);
    await audit(page, requests, 'category');
    await page.evaluate(() => { closeAllPages(); switchTab('seasonal'); });
    await settle(page, 1200);
    await audit(page, requests, 'seasonal grid');
    await page.evaluate(() => document.querySelector('[data-sview="schedule"]')?.click());
    await settle(page, 1200);
    await audit(page, requests, 'schedule');
    await page.evaluate(() => switchTab('profile'));
    await settle(page, 1200);
    await audit(page, requests, 'profile');
    await page.evaluate(() => openFollowList('following'));
    await settle(page, 600);
    await audit(page, requests, 'following list');
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('Detail and everything reachable from it');
  {
    const { page, requests, errors } = await boot(b, { listStatus: 'CURRENT' });
    await page.evaluate(() => openMedia(1000));
    await settle(page, 1500);
    const d = await audit(page, requests, 'detail (hostile trailer id)');
    const t = await page.evaluate(() => ({
      trailer: !!document.querySelector('#detail-body .trailer-frame'),
      links: [...document.querySelectorAll('#detail-body .stream-btn')].map((a) => ({ href: a.getAttribute('href'), rel: a.rel })),
      sections: ['data-relations-section', 'data-recs-section', 'data-chars-section']
        .map((s) => !document.querySelector(`#detail-body [${s}]`).hidden),
    }));
    check('a trailer id that isn\'t a video id renders no trailer', !t.trailer && d.frames.length === 0, JSON.stringify(d.frames));
    check('only the http(s) streaming link survives, noopener', t.links.length === 1
      && t.links[0].href === 'https://www.netflix.com/x' && /noopener/.test(t.links[0].rel), JSON.stringify(t.links));
    check('relations, recommendations and characters rendered', t.sections.every(Boolean), JSON.stringify(t.sections));

    await page.evaluate(() => openMedia(1001));
    await settle(page, 1500);
    await page.evaluate(() => document.querySelector('#detail-body .trailer-frame')?.click());
    await settle(page, 400);
    const d2 = await audit(page, requests, 'detail (trailer playing)');
    check('a valid trailer plays from the embed URL', d2.frames.length === 1
      && d2.frames[0].startsWith('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?'), JSON.stringify(d2.frames));

    await page.evaluate(() => document.querySelector('#detail-body .character-card')?.click());
    await settle(page, 500);
    await audit(page, requests, 'character');
    await page.evaluate(() => document.querySelector('#character-body .va-row')?.click());
    await settle(page, 1200);
    const roles = await page.evaluate(() => document.querySelectorAll('#staff-grid .va-role-row').length);
    check('voice actor roles rendered', roles === 2, `${roles} roles`);
    await audit(page, requests, 'voice actor');
    await page.evaluate(() => openStudio(1, 'Madhouse'));
    await settle(page, 1000);
    await audit(page, requests, 'studio');
    await page.evaluate(() => openGenre('Action', 'ANIME'));
    await settle(page, 1000);
    await audit(page, requests, 'genre');
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('People and the social side');
  {
    const { page, requests, errors } = await boot(b, { listStatus: 'CURRENT' });
    await page.evaluate(() => openMedia(1002));
    await settle(page, 1800);
    const friends = await page.evaluate(() => document.querySelectorAll('#detail-friends .friend-avatar').length);
    check('friends row rendered', friends === 2, `${friends}`);
    await audit(page, requests, 'detail friends');
    await page.evaluate(() => document.querySelector('#detail-friends .friend-avatar')?.click());
    await settle(page, 1500);
    await audit(page, requests, 'user profile');
    await page.evaluate(() => { closeAllPages(); switchTab('social'); });
    await settle(page, 1500);
    const cards = await page.evaluate(() => document.querySelectorAll('#social-feed .activity-card').length);
    check('social feed rendered', cards === 3, `${cards}`);
    await page.evaluate(() => document.querySelector('#social-feed .reply-toggle')?.click());
    await settle(page, 300);
    await audit(page, requests, 'social feed');
    await page.evaluate(() => openActivity(9001));
    await settle(page, 1000);
    await audit(page, requests, 'single activity');
    await page.evaluate(() => { closeAllPages(); openNotifications(); });
    await settle(page, 1200);
    const notifs = await page.evaluate(() => document.querySelectorAll('#notif-body .notif-item').length);
    check('notifications rendered', notifs === 3, `${notifs}`);
    await audit(page, requests, 'notifications');
    check('no page errors', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  console.log('The helpers themselves');
  {
    const { page } = await boot(b, { accessToken: null });
    const r = await page.evaluate(() => ({
      colours: [safeColor('#abc'), safeColor('red;x:y'), safeColor('#12345g'), safeTint('nope')],
      css: [cssUrl("https://a.example/x.png');background:lime"), cssUrl('javascript:alert(1)'), cssUrl('http://a.example/x'),
        cssUrl('https://a.example/a b\n"c"\\d'), cssUrl('data:image/png;base64,AAA=')],
      hrefs: [safeHref('https://a.example'), safeHref('http://a.example'), safeHref('javascript:alert(1)'),
        safeHref(' javascript:alert(1)'), safeHref('data:text/html,x'), safeHref('/relative')],
      ids: [safeId(12), safeId('12'), safeId('1);alert(1'), safeId('x'), safeId(-3)],
    }));
    check('safeColor keeps hex, drops anything else', JSON.stringify(r.colours)
      === JSON.stringify(['#abc', 'var(--surface-2)', 'var(--surface-2)', 'var(--accent)']), JSON.stringify(r.colours));
    check('cssUrl encodes every breakout character and refuses other schemes',
      r.css[0] === 'url("https://a.example/x.png%27%29;background:lime")' && r.css[1] === 'none' && r.css[2] === 'none'
      && r.css[3] === 'url("https://a.example/a%20b%0A%22c%22%5Cd")' && r.css[4] === 'url("data:image/png;base64,AAA=")',
      JSON.stringify(r.css));
    check('safeHref allows http(s) only', JSON.stringify(r.hrefs)
      === JSON.stringify(['https://a.example', 'http://a.example', '', '', '', '']), JSON.stringify(r.hrefs));
    check('safeId gives a number or 0', JSON.stringify(r.ids) === JSON.stringify([12, 12, 1, 0, 0]), JSON.stringify(r.ids));
    await page.close();
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
