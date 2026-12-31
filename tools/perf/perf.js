// Times the app on a slowed-down phone profile, against stand-in data: an
// account with a few hundred shows, AniList 400ms away, the CPU 6x slower.
// For comparing two checkouts on the same machine; the numbers mean nothing
// on their own. (Real AniList can't be reached from Claude's cloud sessions.)
//
//   ROOT=$PWD PORT=8099 node tests/static.js &
//   node tools/perf/perf.js [runs]
//
// Env: UI_=classic  BASE=http://localhost:8099  CPU=6  LAG=400  SHOWS=600
//      PROFILE=<dir>  keeps a CPU profile of each step, for Chrome's DevTools
const { chromium } = require('playwright');
const fs = require('fs');
const zlib = require('zlib');
const env = process.env;
const RUNS = +(process.argv[2] || 5);
const BASE = env.BASE || 'http://localhost:8099';
const CPU = +(env.CPU || 6), LAG = +(env.LAG || 400), SHOWS = +(env.SHOWS || 600);
const ui = env.UI_ === 'classic' ? 'classic' : 'new';

// A cover-sized picture: 460x650 of noise-free stripes, a real decode.
function png(w, h, hue) {
  const crc = (b) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]); const o = Buffer.alloc(b.length + 8); o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc(b), b.length + 4); return o; };
  const ih = Buffer.alloc(13); ih.writeUInt32BE(w); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * (w * 3 + 1) + 1 + x * 3; raw[i] = (hue * 40 + x) & 255; raw[i + 1] = (y + hue * 70) & 255; raw[i + 2] = ((x * y) >> 6) & 255; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PICS = Array.from({ length: 6 }, (_, i) => png(460, 650, i));

const now = Math.floor(Date.now() / 1000);
const WORDS = 'Beyond Journey Diaries Season Kingdom Blade Silent Garden Night Academy Return Hero Alchemist Winter Dragon'.split(' ');
const title = (i) => `${WORDS[i % 15]} ${WORDS[(i * 7 + 3) % 15]}: ${WORDS[(i * 11 + 5) % 15]} ${i}`;
const status = (i) => (i % 20 === 0 ? 'CURRENT' : i % 20 < 4 ? 'PLANNING' : i % 20 === 4 ? 'PAUSED' : i % 20 === 5 ? 'DROPPED' : 'COMPLETED');
const entry = (i) => ({ id: 5000 + i, status: status(i), score: i % 11, progress: status(i) === 'CURRENT' ? i % 7 : 0 });
const url = (i, size) => `https://s4.anilist.co/file/anilistcdn/media/anime/cover/${size}/bx${1000 + i}-aBcDeFgHiJkL.png`;
const media = (i, withEntry = true) => ({
  id: 1000 + i, title: { userPreferred: title(i), english: title(i), romaji: title(i) },
  coverImage: { large: url(i, 'medium'), extraLarge: url(i, 'large'), color: ['#e4935d', '#5dade4', '#93e45d', '#e45d86'][i % 4] },
  averageScore: 60 + (i % 35), format: 'TV', episodes: 24, type: 'ANIME', season: 'FALL', seasonYear: 2023,
  status: i % 20 === 0 ? 'RELEASING' : 'FINISHED', genres: ['Action', 'Drama'], popularity: 5000 + i,
  nextAiringEpisode: i % 20 === 0 ? { airingAt: now + 5400 + i * 900, episode: 12, timeUntilAiring: 5400 } : null,
  startDate: { year: 2023, month: 10, day: 1 },
  ...(withEntry ? { mediaListEntry: i < SHOWS ? entry(i) : null } : {}),
});
const DESC = 'A long journey begins where another one ended. '.repeat(14);
function answer(q, v) {
  if (q.includes('Viewer')) return { Viewer: { id: 42, name: 'me', avatar: { large: url(1, 'medium'), medium: url(1, 'medium') }, unreadNotificationCount: 0, mediaListOptions: { scoreFormat: 'POINT_10' }, statistics: { anime: { count: SHOWS, minutesWatched: 9000, episodesWatched: 999, meanScore: 78, statuses: [], scores: [], genres: [], formats: [], releaseYears: [] } } } };
  if (q.includes('MediaListCollection')) {
    const inList = /status_in:\s*\[([A-Z_,\s]+)\]/.exec(q)?.[1].split(',').map((s) => s.trim());
    const by = {};
    for (let i = 0; i < SHOWS; i++) {
      const e = entry(i);
      if ((v.status && e.status !== v.status) || (inList && !inList.includes(e.status))) continue;
      const m = media(i);
      (by[e.status] = by[e.status] || []).push(/\bmedia\s*\{/.test(q)
        ? { ...e, mediaId: m.id, updatedAt: now - i, createdAt: now - i, startedAt: { year: 2023, month: 1, day: 1 }, media: m }
        : { ...e, mediaId: m.id });
    }
    return { MediaListCollection: { lists: Object.keys(by).map((s) => ({ name: s, status: s, isCustomList: false, entries: by[s] })) } };
  }
  if (q.includes('SaveMediaListEntry')) return { SaveMediaListEntry: { id: 5000 + v.mediaId - 1000, status: v.status || 'CURRENT', progress: v.progress || 0, score: 0 } };
  if (q.includes('characters(')) return { Media: { id: v.id,
    characters: { edges: Array.from({ length: 12 }, (_, i) => ({ role: 'MAIN', node: { id: i + 1, name: { full: 'Name ' + i, userPreferred: 'Name ' + i }, image: { large: url(i, 'medium'), medium: url(i, 'medium') } }, voiceActors: [] })) },
    relations: { edges: Array.from({ length: 6 }, (_, i) => ({ relationType: 'SEQUEL', node: media(700 + i) })) },
    recommendations: { edges: Array.from({ length: 12 }, (_, i) => ({ node: { rating: 9, mediaRecommendation: media(720 + i) } })) } } };
  const al = [...q.matchAll(/^\s*(\w+):\s*Page\(/gm)].map((m) => m[1]);
  if (al.length) return Object.fromEntries(al.map((a, k) => [a, { pageInfo: { hasNextPage: false, total: 40 }, media: Array.from({ length: 15 }, (_, i) => media(i + k * 15)) }]));
  if (/\bMedia\s*\(/.test(q)) return { Media: { ...media((v.id || 1000) - 1000), bannerImage: url(3, 'banner'), description: DESC, meanScore: 80, favourites: 100, duration: 24, studios: { nodes: [{ id: 1, name: 'Madhouse' }] }, tags: [], trailer: null, source: 'MANGA', externalLinks: [], synonyms: [], endDate: { year: 2024, month: 3, day: 1 } } };
  const page = v.page || 1;
  return { Page: { pageInfo: { hasNextPage: page < 4, total: 100 }, media: Array.from({ length: 25 }, (_, i) => media(i + page * 25)), activities: [], notifications: [], mediaList: [] } };
}

const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

(async () => {
  const b = await chromium.launch();
  const c = await b.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  let asked = [];
  await c.route(/anilist\.co/, async (r) => {
    const u = r.request().url();
    if (u.includes('s4.')) return r.fulfill({ status: 200, contentType: 'image/png', body: PICS[(+/bx(\d+)/.exec(u)?.[1] || 0) % 6] });
    const { query, variables } = JSON.parse(r.request().postData() || '{}');
    asked.push(query.replace(/\s+/g, ' ').slice(0, 70));
    await new Promise((f) => setTimeout(f, LAG));
    const body = JSON.stringify({ data: answer(query, variables || {}) });
    return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body }).catch(() => {});
  });
  await c.addInitScript((p) => {
    if (!localStorage.getItem('anilog-prefs')) localStorage.setItem('anilog-prefs', JSON.stringify(p));
    window.__long = []; window.__marks = {};
    new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push([e.startTime, e.duration]))).observe({ type: 'longtask', buffered: true });
    const seen = (k, sel) => { if (!window.__marks[k] && document.querySelector(sel)) window.__marks[k] = performance.now(); };
    new MutationObserver(() => {
      seen('content', '#today-body .deck-card:not(.skeleton), #my-list-grid > [data-media-id]');
    }).observe(document, { childList: true, subtree: true });
  }, { ui, theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK', listStatus: 'CURRENT', newSeen: true });

  const out = {};
  const add = (k, v) => { (out[k] = out[k] || []).push(v == null ? null : Math.round(v)); };
  let p, cdp;
  const open = async () => { p = await c.newPage(); cdp = await c.newCDPSession(p); await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU }); };
  const prof = async (name, run) => {
    if (!env.PROFILE) return run();
    fs.mkdirSync(env.PROFILE, { recursive: true });
    await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start');
    const r = await run();
    fs.writeFileSync(`${env.PROFILE}/${ui}-${name}.cpuprofile`, JSON.stringify((await cdp.send('Profiler.stop')).profile));
    return r;
  };
  // Runs `act` in the page: how long until `sel` is there and painted, and how
  // long the page was too busy to answer a finger over the next `settle` ms.
  const step = async (name, act, sel, settle = 900) => {
    asked = [];
    const r = await prof(name, () => p.evaluate(async ([src, sel, settle]) => {
      const t0 = performance.now(); window.__long.length = 0;
      (0, eval)(src);
      const frame = () => new Promise((f) => requestAnimationFrame(() => setTimeout(f)));
      let shown = null;
      while (performance.now() - t0 < 9000) { await frame(); if ([...document.querySelectorAll(sel)].some((e) => e.offsetParent)) { shown = performance.now() - t0; break; } }
      await new Promise((f) => setTimeout(f, settle));
      return { shown, busy: window.__long.reduce((a, [, d]) => a + d, 0), worst: Math.max(0, ...window.__long.map((x) => x[1])) };
    }, [act, sel, settle]));
    add(name + ' shown', r.shown); add(name + ' busy', r.busy); add(name + ' worst stall', r.worst);
  };
  const launch = async (name, wait = 3000) => {
    asked = [];
    await prof(name, async () => { await p.goto(BASE + '/index.html'); await p.waitForTimeout(wait); });
    const r = await p.evaluate(() => ({ fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime, content: window.__marks.content, busy: window.__long.reduce((a, [, d]) => a + d, 0), worst: Math.max(0, ...window.__long.map((x) => x[1])), store: (localStorage.getItem('anilog-cache-v1') || '').length }));
    add(name + ' first paint', r.fcp); add(name + ' shows on screen', r.content); add(name + ' busy', r.busy); add(name + ' worst stall', r.worst); add(name + ' cache KB', r.store / 1024); add(name + ' requests', asked.length);
    if (env.LOGQ) console.log(name, asked);
  };
  const scroll = async (name, sel) => {
    const r = await prof(name, () => p.evaluate(async (sel) => {
      const el = document.querySelector(sel); window.__long.length = 0;
      const gaps = []; let last = performance.now();
      for (let i = 0; i < 90; i++) { el.scrollTop += 120; await new Promise(requestAnimationFrame); const t = performance.now(); gaps.push(t - last); last = t; }
      gaps.sort((a, b) => a - b);
      return { p95: gaps[Math.floor(gaps.length * 0.95)], slow: gaps.filter((g) => g > 34).length, moved: el.scrollTop };
    }, sel));
    add(name + ' p95 frame', r.p95); add(name + ' slow frames /90', r.slow); add(name + ' distance', r.moved);
  };

  // Throwaway: installs the service worker, then fills the cache.
  await open(); await launch('first visit', 6000);
  for (let i = 0; i < RUNS; i++) {
    // Hours later: everything saved is shown at once and refreshed behind.
    await p.evaluate(() => {
      persistNow();
      const saved = JSON.parse(localStorage.getItem('anilog-cache-v1') || '{}');
      for (const k in saved) saved[k].exp -= 3 * 3600 * 1000;
      localStorage.setItem('anilog-cache-v1', JSON.stringify(saved));
    });
    await p.close(); await open(); await launch('open');
    if (ui === 'new') await step('library', "switchTab('home')", '#my-list-grid > [data-media-id]');
    await step('completed list', "state.listStatus='COMPLETED'; loadMyList()", '#my-list-grid[data-shape^="COMPLETED"] > [data-media-id]');
    await step('all list', "state.listStatus='ALL'; loadMyList()", '#my-list-grid[data-shape^="ALL"] > [data-media-id]', 1100);
    await scroll('scroll list', '#content');
    await step('all list again', "switchTab('profile'); switchTab('home')", '#my-list-grid > [data-media-id]', 900);
    if (ui === 'new') await step('list rows', "state.libView='list'; loadMyList()", '#my-list-grid.list-rows[data-shape] > .list-row-wrap', 900);
    await scroll('scroll rows', '#content');
    await step('airing', "switchTab('seasonal')", '#seasonal-grid [data-media-id]');
    await scroll('scroll airing', '#content');
    await step('discover', "switchTab('search')", '#tab-search .carousel [data-media-id]');
    await step('show', 'openMedia(1000)', '#detail-body .detail-top:not(.is-seed)', 1100);
    await step('back', 'closeAllPages()', '#content', 500);
    await step('home again', ui === 'new' ? "switchTab('today')" : "switchTab('home')", ui === 'new' ? '#today-body .deck-card' : '#my-list-grid > [data-media-id]');
    await step('log', ui === 'new' ? "document.querySelector('.deck-watched').click()" : "document.querySelector('#my-list-grid .list-row').focus(); document.querySelector('#my-list-grid .list-row').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))", '#content', 1100);
    // The next launch starts from the lists a person would have left it on.
    await p.evaluate(() => { state.listStatus = 'CURRENT'; state.libView = 'grid'; savePrefs(); });
    await p.waitForTimeout(1200);
  }
  const wide = Math.max(...Object.keys(out).map((k) => k.length));
  for (const k in out) console.log(k.padEnd(wide), String(med(out[k])).padStart(7), '  ', out[k].join(' '));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
