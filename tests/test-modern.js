// Classic's look (styles/modern.css), which New (styles/new.css) builds on.
// What is measured (contrast, widths, what a tap does) holds for both; checks
// of Classic's exact look have New's own beside them.
//
//  - preferences saved when there was a Classic / Modern switch still open in
//    it, whichever was chosen, and Settings no longer offers the switch
//  - every text token and accent clears WCAG AA on Modern's own surfaces, in
//    Light, Dark and AMOLED, for all 11 accents; the genre tag colours too
//  - the status-bar colour is Modern's background, not Classic's
//  - no tab scrolls sideways at 360px, 393px or 1440px
//  - at 1440px the nav is a sidebar on the left and pages open beside it
//  - the show page's properties: studio and genre in them open their pages
//  - "/" and Ctrl+K jump to Search and focus the field
//  - styles/modern.css is the current build of styles/modern.src.css
const { chromium } = require('playwright');
const { NEW, openLibrary, homeReady, skip } = require('./ui');
const fs = require('fs');
const path = require('path');
const { makeState, handler } = require('./anilist-fake');

const BASE = process.env.ANILOG_BASE || 'http://localhost:8099';
let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};

async function boot(b, prefs, size = [393, 852]) {
  const ctx = await b.newContext({ viewport: { width: size[0], height: size[1] } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((p) => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('anilog-prefs', JSON.stringify(p));
      sessionStorage.setItem('seeded', '1');
    }
  }, { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK', listStatus: 'CURRENT', ...prefs });
  await page.route('**/*', handler(makeState()));
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1800);
  return { page, errors, ctx };
}

const CONTRAST_FN = `
  window.__rgb = (c) => {
    const el = document.createElement('i'); el.style.color = c; document.body.appendChild(el);
    const m = getComputedStyle(el).color.match(/[\\d.]+/g).map(Number); el.remove();
    return m.slice(0, 3);
  };
  window.__lum = (c) => {
    const [r, g, b] = __rgb(c).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  window.__cr = (a, b) => { const x = __lum(a), y = __lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  window.__tok = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
`;

const overflowX = (page) => page.evaluate(() => {
  const c = document.getElementById('content');
  return { doc: document.documentElement.scrollWidth - window.innerWidth, content: c.scrollWidth - c.clientWidth };
});

// The same promises on the two things New draws: the log button logs, a second
// tap once caught up opens nothing it shouldn't, and the art opens the show.
async function postersAndDeck(page) {
  const opened = () => page.evaluate(() => !!document.querySelector('.overlay.visible'));
  await page.evaluate(() => closeAllPages());
  await page.waitForTimeout(500);
  await openLibrary(page, { view: 'grid' });
  const id = await page.evaluate(() => document.querySelector('#my-list-grid .poster-plus')?.closest('[data-media-id]').dataset.mediaId);
  const at = (i) => page.evaluate((x) => myListShown.get(+x).progress, i);
  const from = id ? await at(id) : -1;
  if (id) await page.click(`#my-list-grid .list-card[data-media-id="${id}"] .poster-plus`);
  await page.waitForTimeout(700);
  check('a poster with an episode waiting: + counts one and opens nothing', !!id && await at(id) === from + 1 && !(await opened()), `${id}: ${from}`);
  await page.click(`#my-list-grid .list-card[data-media-id="${id}"] .card-title`);
  await page.waitForTimeout(600);
  check('the rest of the poster opens the show', await opened());
  await page.evaluate(() => { closeAllPages(); switchTab('today'); });
  await page.waitForTimeout(1200);
  const card = await page.evaluate(() => document.querySelector('.deck-card .deck-watched')?.closest('.deck-card').dataset.mediaId);
  check("Home's card has a button to log it", !!card);
  const sel = `.deck-card[data-media-id="${card}"]`;
  const box = await page.locator(`${sel} .deck-watched`).boundingBox();
  check('the log button is on screen, clear of the bar, and big enough', await page.evaluate(({ x, y, s }) =>
    document.elementFromPoint(x, y)?.closest('.deck-watched') === document.querySelector(`${s} .deck-watched`), { x: box.x + box.width / 2, y: box.y + box.height / 2, s: sel })
    && box.height >= 44, JSON.stringify(box));
  for (let i = 0; i < 12 && await page.$(`${sel} .deck-watched`); i++) { await page.click(`${sel} .deck-watched`); await page.waitForTimeout(120); }
  check('caught up, the button is gone', !(await page.$(`${sel} .deck-watched`)) && !!(await page.$(sel)));
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(500);
  check('one tap too many does nothing', !(await opened()));
  await page.evaluate((s) => document.querySelector(`${s} .deck-art`).click(), sel);
  await page.waitForTimeout(600);
  check('the art opens the show', await opened());
}

// Each of New's tabs has something on it, and its last thing scrolls clear of
// the bar that floats over the page. Library is measured both ways it's drawn.
async function newTabFits(page, tab, w, bad) {
  const look = async (name) => {
    const r = await page.evaluate(async (t) => {
      const c = document.getElementById('content');
      const el = document.getElementById(`tab-${t}`);
      const seen = [...el.querySelectorAll('button, input, img, [data-media-id], .state-panel')].filter((x) => x.checkVisibility());
      c.scrollTop = c.scrollHeight;
      await new Promise((r) => setTimeout(r, 120));
      const end = Math.max(...seen.map((x) => x.getBoundingClientRect().bottom));
      const nav = document.querySelector('.bottombar').getBoundingClientRect();
      c.scrollTop = 0;
      return { n: seen.length, end: Math.round(end), nav: Math.round(nav.top), side: c.scrollWidth - c.clientWidth, floor: innerHeight };
    }, tab);
    // The fake has no friends' activity, so that side is only its buttons and
    // the line saying so.
    if (r.n < (tab === 'social' ? 3 : 4)) bad.push(`${name}: only ${r.n} things on it`);
    if (r.side > 0) bad.push(`${name}:${r.side}`);
    if (r.end > (w >= 1024 ? r.floor : r.nav)) bad.push(`${name}: ends at ${r.end}, under the bar at ${r.nav}`);
  };
  if (tab !== 'home') return look(tab);
  for (const view of ['list', 'grid']) {
    await openLibrary(page, { view });
    const n = await page.evaluate((v) => document.querySelectorAll(`#my-list-grid ${v === 'grid' ? '.list-card' : '.list-row'}`).length, view);
    if (!n) bad.push(`Library as ${view}: empty`);
    await look(`Library as ${view}`);
  }
}

// New lights Home and the show page with the cover's colour. The words that
// sit on it have to read whatever colour AniList sends.
async function coverLight(page) {
  const low = await page.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 1;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    const over = (base, top, alpha) => {
      cx.globalAlpha = 1; cx.fillStyle = base; cx.fillRect(0, 0, 1, 1);
      cx.globalAlpha = alpha; cx.fillStyle = top; cx.fillRect(0, 0, 1, 1);
      const d = cx.getImageData(0, 0, 1, 1).data;
      return `rgb(${d[0]},${d[1]},${d[2]})`;
    };
    const out = [];
    for (const theme of ['light', 'paper', 'dark', 'amoled']) {
      state.theme = theme; applyTheme();
      for (const c of ['#ffffff', '#000000', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#ff00ff', '#00ffff', '#808080', '#e41a1a', '#f1c9ae']) {
        const entry = { media: { coverImage: { color: c } } };
        setTodayAmbient(entry);
        const light = document.getElementById('today-ambient');
        light.style.transition = 'none';
        const seen = over(__tok('--bg'), getComputedStyle(light).backgroundColor, +getComputedStyle(light).opacity);
        const title = __cr(getComputedStyle(document.querySelector('#tab-today .list-bar-title')).color, seen);
        out.push({ n: `${theme} ${c}`, title, lit: seen !== over(__tok('--bg'), 'transparent', 1) });
      }
    }
    return { n: out.length, lit: out.filter((x) => x.lit).length, low: out.filter((x) => x.title < 4.5).map((x) => `${x.n}=${x.title.toFixed(2)}`) };
  });
  check("Home's title reads at 4.5:1 on the light of any cover", low.lit > 20 && low.low.length === 0, JSON.stringify(low));
}

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- build is current ------------------------------------------------------
  console.log('Build');
  {
    const root = path.join(__dirname, '..');
    const src = fs.readFileSync(path.join(root, 'styles/modern.src.css'), 'utf8');
    const out = fs.readFileSync(path.join(root, 'styles/modern.css'), 'utf8');
    const want = '/* GENERATED from styles/modern.src.css by tools/build-modern.sh — edit the source. */\n'
      + src.replace(/\$M/g, ':root[data-design="modern"]');
    check('styles/modern.css matches its source (run tools/build-modern.sh)', out === want);
    // @font-face can't be scoped; its descriptors are the only bare lines allowed.
    const unscoped = out.replace(/@font-face \{[^}]*\}/g, '').split('\n').filter(l => /^[.#a-z][^{]*\{/i.test(l) && !l.includes('data-design'));
    check('every top-level Modern rule is scoped to data-design', unscoped.length === 0, unscoped.slice(0, 3).join(' | '));
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    check('the service worker caches modern.css with the critical shell',
      /CRITICAL = SHELL\.slice\(0, (\d+)\)/.test(sw) && (() => {
        const n = +sw.match(/CRITICAL = SHELL\.slice\(0, (\d+)\)/)[1];
        const shell = sw.slice(sw.indexOf('const SHELL = ['), sw.indexOf('];', sw.indexOf('const SHELL = [')));
        const items = shell.match(/'[^']+'/g);
        return items.slice(0, n).includes("'./styles/modern.css'") && items[n - 1] === "'./manifest.json'";
      })());
  }

  // ---- old preferences --------------------------------------------------------
  console.log('Old preferences');
  const newLooks = [];
  for (const design of ['classic', 'modern', undefined]) {
    const { page, errors, ctx } = await boot(b, design ? { design } : {});
    const r = await page.evaluate(() => ({
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      font: getComputedStyle(document.body).fontFamily,
      meta: document.querySelector('meta[name="theme-color"]').content,
      rows: document.querySelectorAll('#my-list-grid .row-foot').length,
      seg: !!document.getElementById('design-seg'),
    }));
    if (NEW) {
      // Not New's exact colours: that they are New's, whatever was saved.
      const n = await page.evaluate(async () => {
        await document.fonts.ready;
        const family = getComputedStyle(document.documentElement).getPropertyValue('--font').split(',')[0].replace(/['"]/g, '').trim();
        return { ui: document.documentElement.dataset.ui, body: getComputedStyle(document.body).backgroundColor, family,
          loaded: [...document.fonts].some(f => f.family.replace(/['"]/g, '') === family && f.status === 'loaded') };
      });
      const home = await homeReady(page);
      await openLibrary(page);
      const rows = await page.evaluate(() => document.querySelectorAll('#my-list-grid .row-foot').length);
      newLooks.push(r.bg + n.body + r.font);
      check(`saved design "${design}": New's look, status bar included`, n.ui === 'new' && r.bg && r.bg !== '#131316' && r.meta === r.bg
        && r.font.replace(/['"]/g, '').startsWith(n.family) && n.family !== 'Figtree' && n.loaded && home && rows > 0, JSON.stringify({ ...r, ...n, home, rows }));
    } else {
      check(`saved design "${design}": the one look, status bar included`,
        r.bg === '#131316' && r.meta === '#131316' && r.font.startsWith('Figtree') && r.rows > 0, JSON.stringify(r));
    }
    check('Settings has no Design switch', !r.seg);
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }
  if (NEW) check('all three look the same', new Set(newLooks).size === 1, newLooks.join(' | '));

  // ---- contrast ---------------------------------------------------------------
  console.log('Contrast (Modern)');
  {
    const { page, errors, ctx } = await boot(b, {});
    await page.evaluate(CONTRAST_FN);
    const res = await page.evaluate(() => {
      const out = [];
      for (const theme of [...(UI_NEW ? ['paper'] : []), 'light', 'dark', 'amoled']) {
        for (const t of accentList(!UI_NEW)) {
          state.theme = theme; state.themeId = t.id; state.accent = t.color;
          applyTheme();
          const surf = ['--bg', '--surface', '--surface-2'].map(__tok);
          const min = (c) => Math.min(...surf.map(s => __cr(c, s)));
          out.push({ theme, id: t.id,
            text: min(__tok('--text')), dim: min(__tok('--text-dim')), faint: min(__tok('--text-faint')),
            danger: min(__tok('--danger')), warn: min(__tok('--warn')), success: min(__tok('--success')),
            accentText: min(__tok('--accent-text')), accentOn: __cr(__tok('--accent'), __tok('--accent-on')) });
        }
      }
      return out;
    });
    check('every theme and accent was measured', res.length >= 33 && res.every(r => Object.values(r).every(v => typeof v === 'string' || v > 0)), res.length);
    const short = (k) => res.filter(r => r[k] < 4.5).map(r => `${r.theme}/${r.id}=${r[k].toFixed(2)}`);
    for (const k of ['text', 'dim', 'faint', 'danger', 'warn', 'success', 'accentText', 'accentOn']) {
      const bad = short(k);
      check(`${k} reads at 4.5:1 on Modern's surfaces, every theme and accent`, bad.length === 0, bad.slice(0, 4).join(' | '));
    }
    if (NEW) await coverLight(page);
    // Genre tags: measured as drawn, on the show page, in each theme.
    for (const theme of [...(NEW ? ['paper'] : []), 'light', 'dark', 'amoled']) {
      await page.evaluate((th) => { state.theme = th; applyTheme(); }, theme);
      await page.evaluate(() => openMedia(1001));
      await page.waitForTimeout(1500);
      const worst = await page.evaluate(() => {
        const host = document.querySelector('#detail-overlay .detail-prop-tags');
        let min = 99;
        // Resolve colours through a canvas: color-mix() computes to color(srgb
        // 0-1 floats), which the rgb() parsing above would misread.
        const cv = document.createElement('canvas'); cv.width = cv.height = 1;
        const cx = cv.getContext('2d', { willReadFrequently: true });
        const px = (under, over) => {
          cx.clearRect(0, 0, 1, 1);
          cx.fillStyle = under; cx.fillRect(0, 0, 1, 1);
          if (over) { cx.fillStyle = over; cx.fillRect(0, 0, 1, 1); }
          const d = cx.getImageData(0, 0, 1, 1).data;
          return `rgb(${d[0]},${d[1]},${d[2]})`;
        };
        host.querySelectorAll('.genre-pill').forEach((pill) => {
          const cs = getComputedStyle(pill);
          const wash = px(__tok('--bg'), cs.backgroundColor);
          const ink = px(wash, cs.color);
          min = Math.min(min, __cr(ink, wash));
        });
        return min;
      });
      check(`${theme}: genre tags read at 4.5:1`, worst >= 4.5 && worst < 99, worst.toFixed(2));
      await page.evaluate(() => closeAllPages());
      await page.waitForTimeout(400);
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- layout at phone and desktop widths -----------------------------------
  console.log('Layout');
  for (const [w, h] of [[360, 740], [393, 852], [1440, 900]]) {
    const { page, errors, ctx } = await boot(b, { density: w === 360 ? 'spacious' : 'comfortable' }, [w, h]);
    const bad = [];
    if (NEW) check(`${w}px: Home fills in`, await homeReady(page));
    for (const tab of [...(NEW ? ['today'] : []), 'home', 'search', 'seasonal', 'social', 'profile']) {
      await page.evaluate((t) => switchTab(t), tab);
      await page.waitForTimeout(tab === 'social' ? 2200 : 1200);
      const o = await overflowX(page);
      if (o.doc > 0 || o.content > 0) bad.push(`${tab}:${o.doc}/${o.content}`);
      if (NEW) await newTabFits(page, tab, w, bad);
    }
    await page.evaluate(() => openMedia(1001));
    await page.waitForTimeout(1600);
    const o = await page.evaluate(() => { const b = document.getElementById('detail-body'); return b.scrollWidth - b.clientWidth; });
    if (o > 0) bad.push('detail:' + o);
    check(`${w}px: nothing scrolls sideways`, bad.length === 0, bad.join(' '));
    if (NEW) check(`${w}px: the show's own page was there to measure`, await page.evaluate(() => !!document.querySelector('#detail-body .eps .ep') && !!document.querySelector('#detail-body .detail-prop')));
    if (w >= 1024) {
      const g = await page.evaluate(() => {
        const nav = document.querySelector('.bottombar').getBoundingClientRect();
        const content = document.getElementById('content').getBoundingClientRect();
        const ov = document.getElementById('detail-overlay').getBoundingClientRect();
        const dir = getComputedStyle(document.querySelector('.bottombar')).flexDirection;
        return { navL: nav.left, navW: nav.width, navH: nav.height, dir, contentL: content.left, ovL: ov.left };
      });
      check('the nav is a full-height sidebar on the left', g.navL === 0 && g.dir === 'column' && g.navH >= h - 1 && g.navW >= 200, JSON.stringify(g));
      check('content sits right of the sidebar', g.contentL >= g.navW - 1, JSON.stringify(g));
      check('pages open beside the sidebar, not over it', g.ovL >= g.navW - 1, JSON.stringify(g));
      await page.evaluate((t) => { closeAllPages(); switchTab(t); }, NEW ? 'today' : 'home');   // where the bell is
      await page.waitForTimeout(500);
      await page.click('#notif-bell');
      await page.waitForTimeout(800);
      const nl = await page.evaluate(() => document.getElementById('notif-overlay').getBoundingClientRect().left);
      check('a page that lives outside the app frame also opens beside the sidebar', nl >= 200, nl);
    } else {
      const nav = await page.evaluate(() => getComputedStyle(document.querySelector('.bottombar')).flexDirection);
      check(`${w}px: the nav stays a bottom bar`, nav === 'row', nav);
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- density, card heights, nav highlight ---------------------------------
  console.log('Cards and nav');
  {
    const { page, errors, ctx } = await boot(b, { density: 'spacious' });
    if (NEW) {
      await openLibrary(page, { view: 'grid' });
      const lib = await page.evaluate(() => { const g = document.getElementById('my-list-grid');
        return { n: g.querySelectorAll('.list-card').length, cols: getComputedStyle(g).gridTemplateColumns.split(' ').length }; });
      check('Spacious posters in Library: two columns', lib.n > 0 && lib.cols === 2, JSON.stringify(lib));
      // Airing's season grid is the one Classic has; make sure it's the view up.
      await page.evaluate(() => { state.seasonalView = 'grid'; });
    }
    await page.evaluate(() => switchTab('seasonal'));
    await page.waitForTimeout(1500);
    const cols = await page.evaluate(() => getComputedStyle(document.getElementById('seasonal-grid')).gridTemplateColumns.split(' ').length);
    check('Spacious keeps two columns, not one poster per screen', cols === 2, cols);
    const pick = await page.evaluate(() => {
      const L = 'https://s4.anilist.co/large.jpg', XL = 'https://s4.anilist.co/xl.jpg';
      const spacious = coverImg(L, XL);
      state.density = 'comfortable'; const cozy = coverImg(L, XL);
      return { spacious: spacious.includes('xl.jpg'), cozy: cozy.includes('large.jpg') };
    });
    check('Spacious cards load the extraLarge cover; other densities keep large',
      pick.spacious && pick.cozy, JSON.stringify(pick));
    await page.evaluate(() => switchTab('search'));
    await page.waitForTimeout(1500);
    const box = await page.evaluate(() => {
      const c = document.querySelector('#tab-search .carousel .card');
      const cs = getComputedStyle(c);
      return { border: cs.borderTopWidth, bg: cs.backgroundColor };
    });
    const spot = await page.evaluate(() => ({ n: document.querySelectorAll('#trending-row .spotlight').length, others: document.querySelectorAll('#top-row .spotlight').length,
      facts: document.querySelectorAll('#tab-search .card-facts').length,
      font: document.fonts.check('600 16px Figtree') && [...document.fonts].some(f => f.family.includes('Figtree') && f.status === 'loaded') }));
    if (NEW) {
      spot.font = await page.evaluate(() => {
        const family = getComputedStyle(document.documentElement).getPropertyValue('--font').split(',')[0].replace(/['"]/g, '').trim();
        const names = [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/['"]/g, ''));
        return names.includes(family) && !names.includes('Figtree');
      });
    }
    check('Trending is banner cards; scores are text, not stickers on the art', spot.n > 0 && !spot.others && spot.facts > 0, JSON.stringify(spot));
    check('the bundled typeface loads', spot.font);
    check('Search cards are bare posters, not boxes', box.border === '0px' && /rgba\(0, 0, 0, 0\)|transparent/.test(box.bg), JSON.stringify(box));
    await page.evaluate(() => { switchTab('home'); state.listStyle = 'grid'; loadMyList(); });
    await page.waitForTimeout(1200);
    if (NEW) await page.evaluate(() => { state.listStatus = 'ALL'; return loadMyList(); });
    // New always draws the line, so there it also has to say something.
    const subs = await page.evaluate((isNew) => [...document.querySelectorAll('#my-list-grid .list-card')]
      .map(c => !!c.querySelector('.card-sub') && (!isNew || !!c.querySelector('.card-sub span')?.textContent.trim())), NEW);
    check('every My List grid card carries a line under its title', subs.length > 0 && subs.every(Boolean), JSON.stringify(subs));
    await page.evaluate(() => { state.listStyle = 'classic'; loadMyList(); switchTab('search'); });
    await page.waitForTimeout(800);
    const pill = await page.evaluate(() => {
      const btn = document.querySelector('.nav-btn.active');
      const before = getComputedStyle(btn, '::before');
      const r = btn.getBoundingClientRect();
      const label = btn.querySelector('span').getBoundingClientRect();
      const top = r.top + parseFloat(before.top), bottom = r.bottom - parseFloat(before.bottom);
      return { covers: top <= btn.querySelector('svg').getBoundingClientRect().top && bottom >= label.bottom, top, bottom, lb: label.bottom };
    });
    check('the active tab highlight covers the icon and its label', pill.covers, JSON.stringify(pill));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- list rows: the visible +1 -----------------------------------------------
  console.log('List rows');
  {
    const { page, errors, ctx } = await boot(b, {});
    await openLibrary(page);
    const read = () => page.evaluate(() => [...document.querySelectorAll('#my-list-grid .list-row-wrap')].map((w) => ({
      id: w.dataset.mediaId, count: w.querySelector('.row-count')?.textContent.trim(), plus: !!w.querySelector('button.row-plus'), done: !!w.querySelector('.row-plus.is-done') })));
    const before = await read();
    const t = before.find(r => r.plus);
    check('Watching rows carry a +1 or, caught up, a tick', before.length > 0 && !!t && before.every(r => r.plus !== r.done), JSON.stringify(before));
    const sel = `#my-list-grid .list-row-wrap[data-media-id="${t.id}"]`;
    const n = parseInt(t.count, 10);
    await page.click(`${sel} button.row-plus`);
    await page.waitForTimeout(900);
    const after = (await read()).find(r => r.id === t.id);
    check('+1 counts one episode', after && parseInt(after.count, 10) === n + 1, `${t.count} -> ${after?.count}`);
    check('+1 does not open the show', await page.evaluate(() => !document.querySelector('.overlay.visible')));
    // Up to date: the tick takes the button's place and swallows a stray tap.
    for (let i = 0; i < 12 && await page.$(`${sel} button.row-plus`); i++) {
      await page.click(`${sel} button.row-plus`);
      await page.waitForTimeout(120);
    }
    await page.waitForTimeout(700);
    if (NEW) check('caught up, the row has its tick', !!(await page.$(`${sel} .row-plus.is-done`)));
    if (await page.$(`${sel} .row-plus.is-done`)) await page.click(`${sel} .row-plus.is-done`);
    await page.waitForTimeout(400);
    check('a tap on the tick does nothing', await page.evaluate(() => !document.querySelector('.overlay.visible')));
    await page.click(`${sel} .list-row-title`);
    await page.waitForTimeout(600);
    check('the rest of the row still opens the show', await page.evaluate(() => document.getElementById('detail-overlay').classList.contains('visible')));
    if (NEW) await postersAndDeck(page);
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- show page --------------------------------------------------------------
  console.log('Show page');
  {
    const { page, errors, ctx } = await boot(b, {});
    await page.evaluate(() => openMedia(1001));
    await page.waitForTimeout(1800);
    const p = await page.evaluate(() => {
      const props = [...document.querySelectorAll('#detail-overlay .detail-prop-key')].map(e => e.textContent.trim());
      const y = (sel) => document.querySelector('#detail-overlay ' + sel)?.getBoundingClientRect();
      const bar = document.querySelector('#detail-overlay .overlay-header');
      return { props, 
        actionsAboveStats: y('.detail-actions').bottom <= y('.detail-stats').top, actionsBottom: y('.detail-actions').bottom,
        bannerTop: y('.detail-banner').top, over: document.getElementById('detail-overlay').classList.contains('header-over'),
        barBg: getComputedStyle(bar).backgroundColor };
    });
    if (NEW) {
      // Under the title on New, so Details only has what that line doesn't.
      const f = await page.evaluate(() => ({ sub: document.querySelector('#detail-body .detail-sub').textContent,
        genres: document.querySelectorAll('#detail-body [data-genre]').length }));
      check('the show\'s facts are on the page', ['Madhouse', 'Fall 2023', 'TV', '12 ep', 'Airing'].every((x) => f.sub.includes(x)) && f.genres > 0 && p.props.includes('Length'), JSON.stringify({ f, p: p.props }));
    } else check('properties list the show\'s facts', ['Format', 'Episodes', 'Status', 'Season', 'Studio', 'Genres'].every(k => p.props.includes(k)), p.props.join(','));
    check('the list buttons sit above the numbers, on the first screen', p.actionsAboveStats && p.actionsBottom < 800, JSON.stringify(p));
    check('the banner runs to the top of the screen under a clear header', p.bannerTop <= 0 && p.over, JSON.stringify(p));
    await page.evaluate(() => { const b = document.getElementById('detail-body'); b.style.paddingBottom = '900px'; b.scrollTop = 500; });
    await page.waitForTimeout(300);
    check('scrolled past the title, the header bar and its title come back', await page.evaluate(() => {
      const o = document.getElementById('detail-overlay');
      return !o.classList.contains('header-over') && getComputedStyle(o.querySelector('.overlay-title')).opacity === '1';
    }));
    await page.evaluate(() => { document.getElementById('detail-body').scrollTop = 0; });
    await page.waitForTimeout(200);
    check('and clears again at the top', await page.evaluate(() => document.getElementById('detail-overlay').classList.contains('header-over')));
    await page.click(NEW ? '#detail-overlay .sub-studio' : '#detail-overlay .detail-prop .sub-studio');
    await page.waitForTimeout(900);
    check('the Studio property opens the studio', await page.evaluate(() => document.getElementById('studio-overlay').classList.contains('visible')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    await page.click(NEW ? '#detail-overlay .detail-info .genre-pill' : '#detail-overlay .detail-prop .genre-pill');
    await page.waitForTimeout(900);
    check('a Genre property opens the genre', await page.evaluate(() => document.getElementById('genre-overlay').classList.contains('visible')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- quick search key --------------------------------------------------------
  console.log('Quick search');
  {
    const { page, errors, ctx } = await boot(b, {});
    await page.keyboard.press('/');
    await page.waitForTimeout(400);
    let r = await page.evaluate(() => [state.activeTab, document.activeElement?.id]);
    check('"/" opens Search with the field focused', r[0] === 'search' && r[1] === 'search-input', r.join(' '));
    await page.keyboard.type('ab/');
    check('"/" typed in the field stays in the field', await page.inputValue('#search-input') === 'ab/');
    if (NEW) {
      await openLibrary(page);
      await page.click('#lib-find');
      await page.keyboard.type('a/');
      check("and in Library's filter", await page.evaluate(() => state.activeTab === 'home' && document.getElementById('lib-find').value === 'a/'));
      await page.fill('#lib-find', '');
    }
    await page.evaluate(() => { document.activeElement.blur(); switchTab('profile'); openMedia(1001); });
    await page.waitForTimeout(1200);
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(600);
    r = await page.evaluate(() => [state.activeTab, document.activeElement?.id, !!document.querySelector('.overlay.visible')]);
    check('Ctrl+K from an open page closes it and focuses Search', r[0] === 'search' && r[1] === 'search-input' && !r[2], r.join(' '));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})();
