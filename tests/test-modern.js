// The Modern design (styles/modern.css, Settings → Appearance → Design).
//
//  - Classic is untouched: no Modern rule applies, the show page has no
//    property list, and the quick-search key does nothing
//  - the Design switch flips the page, saves, and a reload paints Modern from
//    the first frame (the inline script sets data-design before any CSS runs)
//  - every text token and accent clears WCAG AA on Modern's own surfaces, in
//    Light, Dark and AMOLED, for all 11 accents; the genre tag colours too
//  - the status-bar colour is Modern's background, not Classic's
//  - no tab scrolls sideways at 360px, 393px or 1440px
//  - at 1440px the nav is a sidebar on the left and pages open beside it
//  - the show page's properties: studio and genre in them open their pages
//  - "/" and Ctrl+K jump to Search and focus the field
//  - styles/modern.css is the current build of styles/modern.src.css
const { chromium } = require('playwright');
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

  // ---- Classic stays Classic -------------------------------------------------
  console.log('Classic');
  {
    const { page, errors, ctx } = await boot(b, {});
    const r = await page.evaluate(() => ({
      attr: document.documentElement.getAttribute('data-design'),
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      font: getComputedStyle(document.body).fontFamily,
    }));
    check('default design is Classic', r.attr === 'classic', r.attr);
    check('Classic keeps its own background', r.bg === '#0d0d12', r.bg);
    check('Classic keeps its own font stack', r.font.startsWith('-apple-system'), r.font);
    await page.evaluate(() => openMedia(1001));
    await page.waitForTimeout(1800);
    check('Classic show page has no property list', await page.$('#detail-overlay .detail-props') === null);
    await page.evaluate(() => closeAllPages());
    await page.waitForTimeout(400);
    await page.keyboard.press('/');
    await page.waitForTimeout(300);
    check('"/" does nothing on Classic', await page.evaluate(() => state.activeTab) === 'home');
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- the switch -----------------------------------------------------------
  console.log('Switching');
  {
    const { page, errors, ctx } = await boot(b, {});
    await page.evaluate(() => openSettings());
    await page.waitForTimeout(500);
    const seg = await page.$$eval('#design-seg .seg-btn', els => els.map(e => [e.dataset.design, e.getAttribute('aria-pressed')]));
    check('Settings shows Classic / Modern with Classic pressed', JSON.stringify(seg) === '[["classic","true"],["modern","false"]]', JSON.stringify(seg));
    await page.click('#design-seg [data-design="modern"]');
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => ({
      attr: document.documentElement.getAttribute('data-design'),
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      saved: JSON.parse(localStorage.getItem('anilog-prefs')).design,
      meta: document.querySelector('meta[name="theme-color"]').content,
      pressed: document.querySelector('#design-seg [data-design="modern"]').getAttribute('aria-pressed'),
    }));
    check('tapping Modern switches the page', r.attr === 'modern' && r.bg === '#131316', `${r.attr} ${r.bg}`);
    check('the choice is saved', r.saved === 'modern', r.saved);
    check('the status-bar colour follows Modern', r.meta === '#131316', r.meta);
    check('Modern shows as pressed', r.pressed === 'true');
    // Reload: the inline head script must set the attribute before first paint.
    const firstPaint = [];
    await page.exposeFunction('__note', (v) => firstPaint.push(v));
    await page.addInitScript(() => {
      document.addEventListener('readystatechange', () => {
        if (document.readyState === 'interactive') window.__note(document.documentElement.getAttribute('data-design'));
      }, { once: true });
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForTimeout(800);
    check('after a reload Modern is set before the scripts run', firstPaint[0] === 'modern', firstPaint.join(','));
    // And back.
    await page.evaluate(() => openSettings());
    await page.waitForTimeout(400);
    await page.click('#design-seg [data-design="classic"]');
    await page.waitForTimeout(300);
    const back = await page.evaluate(() => [document.documentElement.getAttribute('data-design'),
      getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()]);
    check('switching back restores Classic', back[0] === 'classic' && back[1] === '#0d0d12', back.join(' '));
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- contrast ---------------------------------------------------------------
  console.log('Contrast (Modern)');
  {
    const { page, errors, ctx } = await boot(b, { design: 'modern' });
    await page.evaluate(CONTRAST_FN);
    const res = await page.evaluate(() => {
      const out = [];
      for (const theme of ['light', 'dark', 'amoled']) {
        for (const t of THEMES) {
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
    const short = (k) => res.filter(r => r[k] < 4.5).map(r => `${r.theme}/${r.id}=${r[k].toFixed(2)}`);
    for (const k of ['text', 'dim', 'faint', 'danger', 'warn', 'success', 'accentText', 'accentOn']) {
      const bad = short(k);
      check(`${k} reads at 4.5:1 on Modern's surfaces, every theme and accent`, bad.length === 0, bad.slice(0, 4).join(' | '));
    }
    // Genre tags: measured as drawn, on the show page, in each theme.
    for (const theme of ['light', 'dark', 'amoled']) {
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
    const { page, errors, ctx } = await boot(b, { design: 'modern', density: w === 360 ? 'spacious' : 'comfortable' }, [w, h]);
    const bad = [];
    for (const tab of ['home', 'search', 'seasonal', 'social', 'profile']) {
      await page.evaluate((t) => switchTab(t), tab);
      await page.waitForTimeout(tab === 'social' ? 2200 : 1200);
      const o = await overflowX(page);
      if (o.doc > 0 || o.content > 0) bad.push(`${tab}:${o.doc}/${o.content}`);
    }
    await page.evaluate(() => openMedia(1001));
    await page.waitForTimeout(1600);
    const o = await page.evaluate(() => { const b = document.getElementById('detail-body'); return b.scrollWidth - b.clientWidth; });
    if (o > 0) bad.push('detail:' + o);
    check(`${w}px: nothing scrolls sideways`, bad.length === 0, bad.join(' '));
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
      await page.evaluate(() => { closeAllPages(); switchTab('home'); });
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
    const { page, errors, ctx } = await boot(b, { design: 'modern', density: 'spacious' });
    await page.evaluate(() => switchTab('seasonal'));
    await page.waitForTimeout(1500);
    const cols = await page.evaluate(() => getComputedStyle(document.getElementById('seasonal-grid')).gridTemplateColumns.split(' ').length);
    check('Spacious keeps two columns, not one poster per screen', cols === 2, cols);
    const pick = await page.evaluate(() => {
      const L = 'https://s4.anilist.co/large.jpg', XL = 'https://s4.anilist.co/xl.jpg';
      const spacious = coverImg(L, XL);
      state.density = 'comfortable'; const cozy = coverImg(L, XL);
      state.design = 'classic'; state.density = 'spacious'; const classic = coverImg(L, XL);
      state.design = 'modern';
      return { spacious: spacious.includes('xl.jpg'), cozy: cozy.includes('large.jpg'), classic: classic.includes('large.jpg') };
    });
    check('Spacious cards load the extraLarge cover; other densities and Classic keep large',
      pick.spacious && pick.cozy && pick.classic, JSON.stringify(pick));
    await page.evaluate(() => switchTab('search'));
    await page.waitForTimeout(1500);
    const box = await page.evaluate(() => {
      const c = document.querySelector('#tab-search .carousel .card');
      const cs = getComputedStyle(c);
      return { border: cs.borderTopWidth, bg: cs.backgroundColor };
    });
    const spot = await page.evaluate(() => ({ n: document.querySelectorAll('#trending-row .spotlight').length, others: document.querySelectorAll('#top-row .spotlight').length,
      score: document.querySelectorAll('#tab-search .card-score').length, facts: document.querySelectorAll('#tab-search .card-facts').length,
      font: document.fonts.check('600 16px Figtree') && [...document.fonts].some(f => f.family.includes('Figtree') && f.status === 'loaded') }));
    check('Trending is banner cards; scores are text, not stickers on the art', spot.n > 0 && !spot.others && !spot.score && spot.facts > 0, JSON.stringify(spot));
    check('the bundled typeface loads', spot.font);
    check('Search cards are bare posters, not boxes', box.border === '0px' && /rgba\(0, 0, 0, 0\)|transparent/.test(box.bg), JSON.stringify(box));
    await page.evaluate(() => { switchTab('home'); state.listStyle = 'grid'; loadMyList(); });
    await page.waitForTimeout(1200);
    const subs = await page.evaluate(() => [...document.querySelectorAll('#my-list-grid .list-card')]
      .map(c => !!c.querySelector('.card-sub')));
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
    const { page, errors, ctx } = await boot(b, { design: 'modern' });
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
    if (await page.$(`${sel} .row-plus.is-done`)) await page.click(`${sel} .row-plus.is-done`);
    await page.waitForTimeout(400);
    check('a tap on the tick does nothing', await page.evaluate(() => !document.querySelector('.overlay.visible')));
    await page.click(`${sel} .list-row-title`);
    await page.waitForTimeout(600);
    check('the rest of the row still opens the show', await page.evaluate(() => document.getElementById('detail-overlay').classList.contains('visible')));
    // Switching design redraws rows and cards already on screen.
    await page.evaluate(() => { closeAllPages(); openSettings(); });
    await page.waitForTimeout(500);
    await page.click('#design-seg [data-design="classic"]');
    await page.waitForTimeout(900);
    check('switching to Classic redraws the list without Modern\'s parts', await page.evaluate(() =>
      !!document.querySelector('#my-list-grid .list-row') && !document.querySelector('#my-list-grid .row-plus, #my-list-grid .row-foot')));
    for (const tab of ['seasonal', 'search', 'profile']) {
      await page.evaluate((t) => { closeAllPages(); switchTab(t); }, tab);
      await page.waitForTimeout(1200);
      check(`and ${tab}'s cards are Classic's when it is next shown`, await page.evaluate((t) =>
        !!document.querySelector(`#tab-${t} .card`) && !document.querySelector(`#tab-${t} .card-facts, #tab-${t} .spotlight`), tab));
    }
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- show page --------------------------------------------------------------
  console.log('Show page');
  {
    const { page, errors, ctx } = await boot(b, { design: 'modern' });
    await page.evaluate(() => openMedia(1001));
    await page.waitForTimeout(1800);
    const p = await page.evaluate(() => {
      const props = [...document.querySelectorAll('#detail-overlay .detail-prop-key')].map(e => e.textContent.trim());
      const y = (sel) => document.querySelector('#detail-overlay ' + sel)?.getBoundingClientRect();
      const bar = document.querySelector('#detail-overlay .overlay-header');
      const gs = document.querySelector('#detail-overlay .detail-genres');
      return { props, genresShown: !!gs && getComputedStyle(gs).display !== 'none',
        actionsAboveStats: y('.detail-actions').bottom <= y('.detail-stats').top, actionsBottom: y('.detail-actions').bottom,
        bannerTop: y('.detail-banner').top, over: document.getElementById('detail-overlay').classList.contains('header-over'),
        barBg: getComputedStyle(bar).backgroundColor };
    });
    check('properties list the show\'s facts', ['Format', 'Episodes', 'Status', 'Season', 'Studio', 'Genres'].every(k => p.props.includes(k)), p.props.join(','));
    check('the separate Genres section gives way to them', !p.genresShown, JSON.stringify(p));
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
    await page.click('#detail-overlay .detail-prop .sub-studio');
    await page.waitForTimeout(900);
    check('the Studio property opens the studio', await page.evaluate(() => document.getElementById('studio-overlay').classList.contains('visible')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    await page.click('#detail-overlay .detail-prop .genre-pill');
    await page.waitForTimeout(900);
    check('a Genre property opens the genre', await page.evaluate(() => document.getElementById('genre-overlay').classList.contains('visible')));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(500);
    // Switching design with the page open redraws it.
    await page.evaluate(() => { state.design = 'classic'; applyDesign(); detailBodies().forEach(repaintDetailHead); });
    check('switching to Classic with a show open drops the properties', await page.$('#detail-overlay .detail-props') === null);
    check('no page errors', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ---- quick search key --------------------------------------------------------
  console.log('Quick search');
  {
    const { page, errors, ctx } = await boot(b, { design: 'modern' });
    await page.keyboard.press('/');
    await page.waitForTimeout(400);
    let r = await page.evaluate(() => [state.activeTab, document.activeElement?.id]);
    check('"/" opens Search with the field focused', r[0] === 'search' && r[1] === 'search-input', r.join(' '));
    await page.keyboard.type('ab/');
    check('"/" typed in the field stays in the field', await page.inputValue('#search-input') === 'ab/');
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
