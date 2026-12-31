// The mobile contract. Every check here failed at least once on the way in,
// and none of them is visible in a desktop browser at 1280px — which is
// exactly why they need a test rather than a look.
//
//  - nothing paints outside the app frame at any phone width
//  - nothing you can tap is smaller than the documented floor
//  - no text field is under 16px (Safari zooms the page in on focus below it,
//    and leaves you zoomed)
//  - the `hidden` attribute actually hides, for every element that uses it
//  - index.html carries no inline style attributes
const { chromium } = require('playwright');
const { NEW } = require('./ui');
const fs = require('fs');
const path = require('path');
const { makeState, handler: base, IMG } = require('./anilist-fake');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};

// The fake has no activity feed, so Friends would be an empty page here.
const handler = (S) => { const h = base(S); return async (r) => {
  const u = r.request().url();
  if (u.startsWith('data:') || u.includes('//localhost:') || !/activities\s*\(/.test(r.request().postData() || '')) return h(r);
  return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: { Page: { pageInfo: { hasNextPage: false },
    activities: Array.from({ length: 6 }, (_, i) => ({ __typename: 'ListActivity', id: 9000 + i, type: 'ANIME_LIST', status: 'watched episode', progress: String(i + 1),
      createdAt: Math.floor(Date.now() / 1000) - i * 5400 - 300, likeCount: i, replyCount: i % 3, isLiked: i === 2,
      user: { id: 7000 + i, name: 'friend_with_a_long_name_' + i, avatar: { medium: IMG, large: IMG } },
      media: { id: 1000 + i, title: { userPreferred: 'A show whose title is long enough to wrap ' + i }, coverImage: { large: IMG }, type: 'ANIME' } })) } } }) });
}; };

// 44px is the floor for a standalone control. --tap-sm (36px) is the
// documented exception for chips and pills that sit several to a row, where
// 44 would force a wrap on a 360px screen; 40px is a segmented-control button
// inside its own 44px track.
const TAP_MIN = 36;
const TAPPABLE = [
  'button', 'a[href]', 'input', 'textarea', '[onclick]',
  '.chip', '.card', '.list-row', '.recent-chip', '.sort-option', '.theme-option',
  '.nav-btn', '.day-chip', '.stat-bar-row', '.season-chip', '.season-year',
  '.friend-avatar', '.genre-pill', '.dstat.score-clickable', '.section-link',
].join(', ');

// Phone sizes that matter: the narrowest Android still sold, the common
// iPhone, a Pixel, and the largest iPhone.
const SIZES = [[360, 800, 'android 360'], [393, 852, 'iPhone 16'], [412, 915, 'pixel'], [430, 932, 'iPhone Pro Max']];

const VIEWS = [
  // New opens on Home; Library is the list, drawn as posters or rows.
  ...(NEW ? [
    ['home', () => switchTab('today')],
    ['library, posters', () => { state.libView = 'grid'; syncLibraryView(); switchTab('home'); loadMyList(); }],
    ['library, rows', () => { state.libView = 'list'; syncLibraryView(); switchTab('home'); loadMyList(); }],
  ] : [['home', () => switchTab('home')]]),
  ['search',   () => switchTab('search')],
  ['seasonal', () => switchTab('seasonal')],
  ['schedule', () => { state.seasonalView = 'schedule'; switchTab('seasonal'); }],
  ['social',   () => switchTab('social')],
  ['profile',  () => switchTab('profile')],
  ['settings', () => { switchTab('profile'); document.getElementById('settings-btn').click(); }],
  ['follow list', () => { switchTab('profile'); setTimeout(() => openFollowList('following'), 600); }],
  ['detail',   () => openMedia(1000)],
  ['filters',  () => { switchTab('search'); setTimeout(() => document.getElementById('filter-btn').click(), 300); }],
  ['edit',     () => openListEditSheet({ id: 1000, title: { userPreferred: 'A' }, episodes: 12 },
                                       { id: 1, status: 'CURRENT', score: 8, progress: 3 })],
  ['season picker', () => { switchTab('seasonal'); setTimeout(() => openSeasonModal(), 300); }],
];

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- static: no inline styles in the markup --------------------------------
  console.log('Markup');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const inline = html.match(/ style="[^"]*"/g) || [];
  check('index.html has no inline style attributes', inline.length === 0,
    inline.slice(0, 3).join(' | '));

  // The notification badge is the status-bar glyph. Android masks it to a
  // silhouette through the alpha channel, so an icon with an opaque
  // background comes out as a solid white blob — which is what happened while
  // icon-192.png was being used for it.
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const badges = [...sw.matchAll(/badge:\s*'([^']+)'/g)].map(m => m[1]);
  check('every notification badge points at the dedicated badge asset',
    badges.length > 0 && badges.every(b => /badge-\d+\.png$/.test(b)),
    badges.join(' | '));
  // Decoded with zlib rather than an image library: the badge has to have a
  // transparent border, and the only thing that proves it is the pixels.
  const png = fs.readFileSync(path.join(__dirname, '..', 'assets', 'icons', 'badge-96.png'));
  const edgeAlpha = (() => {
    const zlib = require('zlib');
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
    if (png[25] !== 6) return null;                 // needs RGBA
    const chunks = [];
    for (let i = 8; i < png.length;) {
      const len = png.readUInt32BE(i);
      const type = png.toString('ascii', i + 4, i + 8);
      if (type === 'IDAT') chunks.push(png.subarray(i + 8, i + 8 + len));
      i += 12 + len;
    }
    const raw = zlib.inflateSync(Buffer.concat(chunks));
    const stride = w * 4 + 1;                       // +1 filter byte per row
    // Corner pixels only — enough to catch a full-bleed plate, and immune to
    // whatever row filters the encoder chose for the interior.
    const alphaAt = (x, y) => raw[y * stride + 1 + x * 4 + 3];
    return [alphaAt(0, 0), alphaAt(w - 1, 0), alphaAt(0, h - 1), alphaAt(w - 1, h - 1)];
  })();
  check('badge is RGBA with transparent corners (no background plate)',
    edgeAlpha !== null && edgeAlpha.every(a => a === 0), JSON.stringify(edgeAlpha));

  // ---- the launch ---------------------------------------------------------------
  // Android builds the installed app's launch screen from the manifest, then
  // fades it out over the first frame. A grey launch screen under an AMOLED
  // app, an icon with its own grey plate, and a first frame painted in the
  // default theme read as a grey box ghosting over the list.
  console.log('Launch');
  {
    const man = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    check('launch screen is black, matching AMOLED and the system opening animation',
      man.background_color === '#000000' && man.theme_color === '#000000', `${man.background_color} / ${man.theme_color}`);
    const any = man.icons.filter(i => i.purpose === 'any');
    check('launch icon is the plate-free one; the plated one is only maskable',
      any.length > 0 && any.every(i => /icon-any-/.test(i.src)) && man.icons.every(i => !/\bany maskable\b/.test(i.purpose || '')),
      JSON.stringify(man.icons.map(i => `${i.src}:${i.purpose}`)));
    // The glyph sits on black edge to edge: no transparent corners, no plate.
    const png = fs.readFileSync(path.join(__dirname, '..', 'assets', 'icons', 'icon-any-192.png'));
    check('launch icon file exists', png.length > 0);

    // The saved theme is on <html> before any app script has run.
    const page = await b.newPage({ viewport: { width: 393, height: 852 } });
    await page.addInitScript(() => localStorage.setItem('anilog-prefs', JSON.stringify({ theme: 'amoled', accessToken: null })));
    await page.route('**/scripts/*.js', async (route) => { await new Promise(r => setTimeout(r, 2500)); return route.continue(); });
    await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'commit' });
    await page.waitForTimeout(600);
    const early = await page.evaluate(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      meta: document.querySelector('meta[name="theme-color"]').content,
      appLoaded: typeof switchTab === 'function',
      bg: getComputedStyle(document.body).backgroundColor,
    }));
    check('first frame is already in your theme, before app.js loads',
      early.theme === 'amoled' && early.meta === '#000000' && !early.appLoaded && early.bg === 'rgb(0, 0, 0)', JSON.stringify(early));
    await page.close();
  }

  // ---- layout and targets ----------------------------------------------------
  for (const [w, h, name] of SIZES) {
    console.log(`${name} — ${w}x${h}`);
    const S = makeState();
    const page = await b.newPage({ viewport: { width: w, height: h } });
    await page.addInitScript((p) => localStorage.setItem('anilog-prefs', JSON.stringify(p)),
      { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK' });
    await page.route('**/*', handler(S));
    await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'load' });
    await page.waitForTimeout(2300);

    const overflow = [];
    const small = [];
    const bare = [];     // a view with nothing on it would pass anything
    for (const [vname, fn] of VIEWS) {
      await page.evaluate(fn);
      await page.waitForTimeout(1500);
      const r = await page.evaluate(({ TAP_MIN, TAPPABLE }) => {
        const out = { over: [], small: [], seen: 0 };
        const frame = document.querySelector('.app').getBoundingClientRect();
        const visible = (el, cs) =>
          cs.display !== 'none' && cs.visibility !== 'hidden' &&
          (el.offsetParent !== null || cs.position === 'fixed');
        // An element inside a horizontal scroller is MEANT to run past the
        // frame — that's what makes it scrollable.
        const inScroller = (el) => {
          for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
            const o = getComputedStyle(p).overflowX;
            if (o === 'auto' || o === 'scroll') return true;
          }
          return false;
        };
        document.querySelectorAll('.app *').forEach((el) => {
          const cs = getComputedStyle(el);
          if (!visible(el, cs)) return;
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) return;
          if ((r.right > frame.right + 1.5 || r.left < frame.left - 1.5) && !inScroller(el)) {
            out.over.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`);
          }
        });
        document.querySelectorAll(TAPPABLE).forEach((el) => {
          const cs = getComputedStyle(el);
          if (!visible(el, cs) || cs.pointerEvents === 'none') return;
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) return;
          if (!el.closest('.bottombar')) out.seen++;
          // A poster's name is a text link beside their avatar, which opens the
          // same person: the avatar is the target, and is measured itself.
          if (el.matches('.activity-user') && el.closest('.activity-card')?.querySelector('button.activity-avatar')) return;
          if (r.height < TAP_MIN - 0.5 || r.width < TAP_MIN - 0.5) {
            out.small.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 2).join('.')} ${Math.round(r.width)}x${Math.round(r.height)}`);
          }
        });
        return out;
      }, { TAP_MIN, TAPPABLE });
      if (r.seen < 3 || (vname.startsWith('library') && !await page.evaluate((s) => !!document.querySelector(s),
        vname.endsWith('rows') ? '#my-list-grid .list-row' : '#my-list-grid .list-card'))) bare.push(vname);
      r.over.forEach(x => overflow.push(`${vname}: ${x}`));
      r.small.forEach(x => small.push(`${vname}: ${x}`));
      await page.evaluate(() => { closeTopLayer(); closeTopLayer(); });
      await page.waitForTimeout(200);
    }
    check('every view had something on it', bare.length === 0, bare.join(', '));
    check('nothing paints outside the app frame', overflow.length === 0,
      [...new Set(overflow)].slice(0, 4).join(' | '));
    check(`every target is at least ${TAP_MIN}px`, small.length === 0,
      [...new Set(small)].slice(0, 6).join(' | '));
    await page.close();
  }

  // ---- text fields, hidden, and viewport units -------------------------------
  console.log('Mobile behaviour');
  {
    const S = makeState();
    const page = await b.newPage({ viewport: { width: 393, height: 852 } });
    await page.addInitScript((p) => localStorage.setItem('anilog-prefs', JSON.stringify(p)),
      { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK' });
    await page.route('**/*', handler(S));
    await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'load' });
    await page.waitForTimeout(2300);
    // Open every layer that owns a text field so none is measured while
    // display:none (where computed font-size still resolves, but let's be sure
    // they're all reachable).
    await page.evaluate(() => { switchTab('search'); });
    await page.waitForTimeout(800);
    await page.evaluate(() => { document.getElementById('filter-btn').click(); });
    await page.waitForTimeout(1200);

    const fields = await page.evaluate(() =>
      [...document.querySelectorAll('input[type="text"], input[type="search"], input:not([type]), input[type="number"], textarea')]
        .map(el => ({
          id: el.id || el.className,
          size: parseFloat(getComputedStyle(el).fontSize),
        })));
    const tooSmall = fields.filter(f => f.size < 16);
    check('no text field under 16px (iOS zooms below it)', tooSmall.length === 0,
      tooSmall.map(f => `${f.id}=${f.size}px`).join(' | ') || `${fields.length} fields checked`);

    // The `hidden` attribute has to win against the author display rules —
    // .seg, .sort-trigger, .season-nav-btn and .grid all declare their own.
    const hiddenWorks = await page.evaluate(() => {
      const probes = ['seg', 'sort-trigger', 'grid', 'chip', 'card', 'list-row', 'carousel'];
      return probes.map((cls) => {
        const el = document.createElement('div');
        el.className = cls;
        el.hidden = true;
        document.body.appendChild(el);
        const d = getComputedStyle(el).display;
        el.remove();
        return { cls, d };
      }).filter(x => x.d !== 'none');
    });
    check('[hidden] beats every component display rule', hiddenWorks.length === 0,
      JSON.stringify(hiddenWorks));

    // dvh, not vh: with a browser URL bar showing, a 100%-height app puts its
    // bottom nav below the fold.
    const css = await page.evaluate(async () => {
      const res = await fetch('./styles/base.css');
      return res.text();
    });
    check('app height uses dvh, not vh', !/height:\s*min\([^)]*100vh/.test(css) && /100dvh/.test(css));
    check('document blocks overscroll chaining', /overscroll-behavior:\s*none/.test(css));
    check('text autosizing pinned', /text-size-adjust:\s*100%/.test(css));

    // Horizontal rows scroll on the native momentum curve. Any snap type —
    // proximity included, with cards ~90px apart — turns a hard flick into a
    // short glide to the nearest card that stops dead on release.
    const snaps = await page.evaluate(async () => {
      switchTab('search');
      await new Promise(r => setTimeout(r, 600));
      const rows = [...document.querySelectorAll('.carousel, .character-row')];
      return { n: rows.length, snapping: rows.filter(r => getComputedStyle(r).scrollSnapType !== 'none').length };
    });
    check('carousels keep their momentum (no scroll snap)', snaps.n > 0 && snaps.snapping === 0, JSON.stringify(snaps));
    await page.evaluate(() => switchTab('home'));

    // A closed overlay is parked below the frame, and three of them live
    // outside .app where nothing clips them. On an iPhone home-screen app the
    // screen runs past the layout viewport, so "off-screen" was on screen: the
    // Activity header sat under the nav bar. Closed has to mean invisible.
    const ov = await page.evaluate(async () => {
      const shown = () => [...document.querySelectorAll('.overlay')]
        .filter(o => getComputedStyle(o).visibility !== 'hidden').map(o => o.id);
      const atRest = shown();
      const el = document.getElementById('activity-overlay');
      el.classList.add('visible');
      const open = getComputedStyle(el).visibility;
      el.classList.remove('visible');
      const sliding = getComputedStyle(el).visibility;   // still animating out
      await new Promise(r => setTimeout(r, 450));
      return { atRest, open, sliding, after: getComputedStyle(el).visibility };
    });
    check('every closed overlay is invisible, not just off-screen', ov.atRest.length === 0, JSON.stringify(ov.atRest));
    check('an overlay shows when opened, stays visible while sliding out, then hides',
      ov.open === 'visible' && ov.sliding === 'visible' && ov.after === 'hidden', JSON.stringify(ov));

    // Safari 26 tints the status bar from a fixed element at the top edge and
    // blurs the content under it when there isn't one.
    const scrim = await page.evaluate(() => {
      const el = document.querySelector('.status-scrim');
      const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      const bg = getComputedStyle(document.body).backgroundColor;
      return { pos: cs.position, top: r.top, w: r.width, h: r.height, bg: cs.backgroundColor, body: bg,
               under: +cs.zIndex < 100 };
    });
    check('a solid strip is pinned to the top edge in the page colour',
      scrim.pos === 'fixed' && scrim.top === 0 && scrim.w === 393 && scrim.h >= 1 && scrim.bg === scrim.body && scrim.under,
      JSON.stringify(scrim));

    await page.close();
  }

  {
    const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html', { waitUntil: 'load' });
    const d = await page.evaluate(() => getComputedStyle(document.querySelector('.status-scrim')).display);
    check('no status strip across a desktop window', d === 'none', d);
    await page.close();
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close();
  process.exit(fails ? 1 : 0);
})();
