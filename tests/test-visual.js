// The visual contract: contrast, theme isolation, safe areas and the layouts
// that broke at real phone sizes. Each of these shipped wrong once and none of
// them throws an error — a grey that's too faint, a button repainted by its own
// data attribute, a Send button cut off by the card it sits in — so only a
// measurement catches them.
//
//  - every text token, every accent, every meaning colour clears WCAG AA
//    (4.5:1) on every surface, in Light, Dark and AMOLED, for all 11 accents
//  - text on an accent fill clears 4.5:1
//  - Snow is distinct from body text and from the Planning grey
//  - the Theme / Density segment buttons are drawn in the current theme, not
//    in the theme their data attribute names
//  - overlay headers clear the iPhone status bar
//  - Spacious at 360px: list-row meta isn't cut off
//  - the Social reply form keeps Send inside the card
//  - the filter button is as tall as the search field beside it
//  - toasts don't cover the update banner or an open sheet's buttons
//  - histogram labels sit under their bars
//  - index.html: every icon-only button and every dialog has a name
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
  const S = makeState();
  const page = await b.newPage({ viewport: { width: size[0], height: size[1] } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((p) => localStorage.setItem('anilog-prefs', JSON.stringify(p)),
    { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK', listStatus: 'CURRENT', ...prefs });
  await page.route('**/*', handler(S));
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1800);
  return { page, errors };
}

// WCAG 2 contrast, computed in the page from the resolved custom properties.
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

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  // ---- contrast, per theme and accent --------------------------------------
  console.log('Contrast');
  {
    const { page, errors } = await boot(b, {});
    await page.evaluate(CONTRAST_FN);
    const res = await page.evaluate(() => {
      const out = [];
      const ids = THEMES.map(t => t.id);
      for (const theme of ['light', 'dark', 'amoled']) {
        for (const id of ids) {
          state.theme = theme; state.themeId = id; state.accent = THEMES.find(t => t.id === id).color;
          applyTheme();
          const surf = ['--bg', '--surface', '--surface-2'].map(__tok);
          const min = (c) => Math.min(...surf.map(s => __cr(c, s)));
          const row = { theme, id,
            text: min(__tok('--text')), dim: min(__tok('--text-dim')), faint: min(__tok('--text-faint')),
            accentText: min(__tok('--accent-text')), accentOn: __cr(__tok('--accent'), __tok('--accent-on')),
            danger: min(__tok('--danger')), warn: min(__tok('--warn')), success: min(__tok('--success')),
            badge: __cr(__tok('--badge'), '#ffffff'), fill: min(__tok('--accent')),
            accent: __tok('--accent-text'), planning: __tok('--st-planning'), body: __tok('--text') };
          out.push(row);
        }
      }
      return out;
    });
    const short = (k, floor) => res.filter(r => r[k] < floor).map(r => `${r.theme}/${r.id}=${r[k].toFixed(2)}`);
    for (const [k, label] of [['text', 'body text'], ['dim', '--text-dim'], ['faint', '--text-faint'],
      ['danger', '--danger'], ['warn', '--warn'], ['success', '--success']]) {
      const bad = short(k, 4.5);
      check(`${label} reads at 4.5:1 on every surface, every theme`, bad.length === 0, bad.slice(0, 4).join(' | '));
    }
    let bad = short('accentText', 4.5);
    check(`every accent, as text, reads at 4.5:1 on every surface (${res.length} theme × accent pairs)`, bad.length === 0, bad.slice(0, 6).join(' | '));
    bad = short('accentOn', 4.5);
    check('text on every accent fill reads at 4.5:1', bad.length === 0, bad.slice(0, 6).join(' | '));
    bad = short('badge', 4.5);
    check('the notification badge reads at 4.5:1', bad.length === 0, bad.join(' | '));
    bad = short('fill', 3);
    check('every accent fill (bars, rings) stands out at 3:1 from every surface', bad.length === 0, bad.slice(0, 6).join(' | '));
    const pal = await page.evaluate(() => {
      const lab = (h) => {
        const [r, g, b] = [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
          s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
        return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
      };
      const hue = (t) => { const [, a, b] = lab(t.color); return (Math.atan2(b, a) * 180 / Math.PI + 350) % 360; };
      const ordered = (list) => list.every((t, i) => !i || hue(t) >= hue(list[i - 1]) - 0.5);
      let near = [Infinity];
      THEMES.forEach((x, i) => THEMES.slice(0, i).forEach((y) => {
        const p = lab(x.color), q = lab(y.color), d = 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (d < near[0]) near = [d, y.id, x.id];
      }));
      const ids = THEMES.map(t => t.id);
      return { near, ordered: ordered(THEMES.filter(t => !t.soft)) && ordered(THEMES.filter(t => t.soft)), n: ids.length, unique: new Set(ids).size,
        kept: ['iris', 'sakura', 'midnight', 'forest', 'sunset', 'ember', 'solstice', 'lavender', 'ocean', 'crimson', 'snow'].every(id => ids.includes(id)) };
    });
    check('accents run in rainbow order', pal.ordered);
    check('no two accents look alike', pal.near[0] >= 5, pal.near.join(' '));
    check('ids are unique and every accent someone may have saved still exists', pal.unique === pal.n && pal.kept);
    const snow = res.filter(r => r.id === 'snow');
    const same = (a, c) => a.toLowerCase() === c.toLowerCase();
    check('Snow is not the Planning grey, nor body text, on any theme',
      snow.every(r => !same(r.accent, r.planning) && !same(r.accent, r.body)),
      JSON.stringify(snow.map(r => [r.theme, r.accent])));
    check('no page errors while switching themes', errors.length === 0, errors.join(' | '));
    await page.close();
  }

  // ---- theme / density buttons stay in the current theme --------------------
  console.log('Settings segments');
  for (const theme of ['dark', 'light', 'amoled']) {
    const { page } = await boot(b, { theme });
    const r = await page.evaluate(async () => {
      switchTab('profile');
      document.getElementById('settings-btn').click();
      await new Promise(r => setTimeout(r, 500));
      const look = (sel) => [...document.querySelectorAll(sel + ' .seg-btn:not(.active)')]
        .map(e => getComputedStyle(e).color + '|' + getComputedStyle(e).colorScheme);
      const gut = [...document.querySelectorAll('#density-seg .seg-btn')].map(e => getComputedStyle(e).getPropertyValue('--gutter').trim());
      return { theme: look('#theme-seg'), density: look('#density-seg'), gut };
    });
    check(`${theme}: the theme buttons share one colour`, new Set(r.theme).size === 1, r.theme.join(' / '));
    check(`${theme}: the density buttons share one colour and gutter`,
      new Set(r.density).size === 1 && new Set(r.gut).size === 1, r.density.concat(r.gut).join(' / '));
    await page.close();
  }

  // ---- iPhone safe areas -----------------------------------------------------
  console.log('Safe areas');
  {
    const { page } = await boot(b, {});
    const cdp = await page.context().newCDPSession(page);
    let supported = true;
    try {
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59, bottom: 34, left: 0, right: 0 } });
    } catch (e) { supported = false; }
    if (!supported) {
      console.log('  skip  safe-area override not supported by this Chromium');
    } else {
      await page.waitForTimeout(300);
      const r = await page.evaluate(async () => {
        const out = {};
        for (const [name, open] of [['settings', () => { switchTab('profile'); document.getElementById('settings-btn').click(); }],
                                    ['detail', () => openMedia(1000)],
                                    ['notifications', () => openNotifications()]]) {
          open();
          await new Promise(r => setTimeout(r, 700));
          const ov = [...document.querySelectorAll('.overlay.visible')].pop();
          const back = ov.querySelector('.back-btn').getBoundingClientRect();
          out[name] = { backTop: Math.round(back.top), pad: getComputedStyle(ov.querySelector('.overlay-header')).paddingTop };
          closeTopLayer();
          await new Promise(r => setTimeout(r, 450));
        }
        return out;
      });
      check('overlay headers clear the status bar (back button below the 59px inset)',
        Object.values(r).every(x => x.backTop >= 59), JSON.stringify(r));
    }
    await page.close();
  }

  // ---- Spacious at 360px: the end of the row survives ------------------------
  console.log('Layout');
  {
    const { page } = await boot(b, { density: 'spacious', listStyle: 'classic' }, [360, 740]);
    // My List, then the schedule, whose rows carry the longest meta line
    // ("12:23 PM · Ep 9 · 3 behind").
    const measure = (sel) => page.evaluate((sel) => {
      const metas = [...document.querySelectorAll(sel + ' .list-row-meta')];
      const clipped = metas.filter(m => m.scrollHeight > m.clientHeight + 1 || m.scrollWidth > m.clientWidth + 1);
      const behind = [...document.querySelectorAll(sel + ' .behind')].filter(el => {
        const r = el.getBoundingClientRect(), row = el.closest('.list-row-body').getBoundingClientRect();
        return r.right > row.right + 1 || r.width === 0;
      });
      return { n: metas.length, clipped: clipped.map(m => m.textContent.trim()), behind: behind.length };
    }, sel);
    const list = await measure('#my-list-grid');
    await page.evaluate(() => { state.seasonalView = 'schedule'; state.scheduleScope = 'mine'; switchTab('seasonal'); });
    await page.waitForTimeout(1500);
    const sched = await measure('#schedule-days');
    const r = { n: list.n + sched.n, clipped: list.clipped.concat(sched.clipped), behind: list.behind + sched.behind };
    check('Spacious 360: no list-row meta is cut off', r.n > 0 && r.clipped.length === 0 && r.behind === 0, JSON.stringify(r));
    await page.close();
  }
  {
    // The reply form, at the narrowest phone and the largest.
    for (const w of [360, 430]) {
      const { page } = await boot(b, {}, [w, 800]);
      const r = await page.evaluate(async () => {
        switchTab('social');
        await new Promise(r => setTimeout(r, 300));
        const act = { id: 1, type: 'ANIME_LIST', status: 'watched episode', progress: '3', createdAt: Math.floor(Date.now() / 1000) - 60,
          user: { id: 7, name: 'AVeryLongUsernameThatGoesOnAndOn', avatar: { large: '' } },
          media: { id: 1000, title: { userPreferred: 'A show with a long enough title to wrap' }, coverImage: { large: '', color: '#445566' } },
          likeCount: 2, replyCount: 0, isLiked: false, replies: [] };
        const host = document.getElementById('social-feed');
        host.innerHTML = typeof renderActivity === 'function' ? renderActivity(act) : '';
        const card = host.querySelector('.activity-card');
        card.querySelector('.activity-replies').classList.add('open');
        await new Promise(r => setTimeout(r, 100));
        const c = card.getBoundingClientRect();
        const send = card.querySelector('.activity-reply-send').getBoundingClientRect();
        const btns = [...card.querySelectorAll('.activity-action-btn')].map(e => e.getBoundingClientRect()).map(r => [Math.round(r.width), Math.round(r.height)]);
        const time = card.querySelector('.activity-time').getBoundingClientRect();
        return { card: Math.round(c.right), send: Math.round(send.right), sendW: Math.round(send.width), btns, timeH: Math.round(time.height) };
      });
      check(`${w}px: Send sits inside the activity card`, r.send <= r.card && r.sendW > 30, JSON.stringify(r));
      check(`${w}px: like / reply buttons are at least 36px`, r.btns.every(([bw, bh]) => bw >= 36 && bh >= 36), JSON.stringify(r.btns));
      check(`${w}px: a long name leaves the time on one line`, r.timeH < 24, String(r.timeH));
      await page.close();
    }
  }
  {
    const { page } = await boot(b, {});
    const r = await page.evaluate(async () => {
      switchTab('search');
      await new Promise(r => setTimeout(r, 400));
      const f = document.getElementById('filter-btn').getBoundingClientRect();
      const i = document.getElementById('search-input').getBoundingClientRect();
      return { btn: [Math.round(f.top), Math.round(f.height)], input: [Math.round(i.top), Math.round(i.height)],
        radius: [getComputedStyle(document.getElementById('filter-btn')).borderRadius, getComputedStyle(document.getElementById('search-input')).borderRadius] };
    });
    check('filter button lines up with the search field (top, height, both fully round)',
      r.btn[0] === r.input[0] && r.btn[1] === r.input[1] && r.radius.every((c) => c.endsWith('%') ? parseFloat(c) >= 50 : parseFloat(c) >= r.btn[1] / 2), JSON.stringify(r));

    // Histogram: "5" under the fifth bar.
    const h = await page.evaluate(async () => {
      switchTab('profile');
      await new Promise(r => setTimeout(r, 1200));
      const cols = [...document.querySelectorAll('.stat-hist-col')].map(e => e.getBoundingClientRect());
      const labels = [...document.querySelectorAll('.stat-hist-axis > *')].map(e => e.getBoundingClientRect());
      if (cols.length !== 10 || labels.length < 3) return { cols: cols.length, labels: labels.length };
      const mid = (r) => r.left + r.width / 2;
      return { d1: Math.abs(mid(labels[0]) - mid(cols[0])), d5: Math.abs(mid(labels[1]) - mid(cols[4])),
        d10: Math.abs(mid(labels[labels.length - 1]) - mid(cols[9])) };
    });
    check('score histogram labels sit under bars 1, 5 and 10',
      h.d1 !== undefined && h.d1 < 2 && h.d5 < 2 && h.d10 < 2, JSON.stringify(h));

    // Toasts: above the update banner, and off an open sheet's buttons.
    const t = await page.evaluate(async () => {
      switchTab('home');
      window.anilogShowUpdateBanner();
      showToast('Something happened');
      await new Promise(r => setTimeout(r, 400));
      const banner = document.getElementById('update-banner').getBoundingClientRect();
      const toast = document.querySelector('.toast.in').getBoundingClientRect();
      const overBanner = toast.bottom > banner.top + 1;
      document.getElementById('update-banner').hidden = true;
      openListEditSheet({ id: 1000, title: { userPreferred: 'A' }, episodes: 12 }, { id: 1, status: 'CURRENT', score: 8, progress: 3 });
      await new Promise(r => setTimeout(r, 400));
      showToast('Saved');
      await new Promise(r => setTimeout(r, 400));
      const save = document.getElementById('list-edit-save-btn').getBoundingClientRect();
      const hit = document.elementFromPoint(save.left + save.width / 2, save.top + save.height / 2);
      const toasts = [...document.querySelectorAll('.toast.in')].map(e => e.getBoundingClientRect());
      const coversSave = toasts.some(r => r.bottom > save.top && r.top < save.bottom);
      closeListEditSheet();
      return { overBanner, coversSave, saveHit: hit && hit.id };
    });
    check('a toast stacks above the update banner instead of covering it', !t.overBanner, JSON.stringify(t));
    check('with a sheet open, toasts stay off its buttons and Save takes the tap',
      !t.coversSave && t.saveHit === 'list-edit-save-btn', JSON.stringify(t));

    // Keyboard focus is visible.
    await page.evaluate(() => switchTab('profile'));
    await page.waitForTimeout(300);
    await page.focus('#settings-btn');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const ring = await page.evaluate(() => {
      const a = document.activeElement;
      const cs = getComputedStyle(a);
      return { id: a.id, style: cs.outlineStyle, w: cs.outlineWidth };
    });
    check('keyboard focus draws a ring', ring.style !== 'none' && parseFloat(ring.w) >= 2, JSON.stringify(ring));
    await page.close();
  }

  // ---- static accessibility of the markup ------------------------------------
  console.log('Markup');
  {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const page = await b.newPage();
    await page.setContent(html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<link[^>]+>/g, ''));
    const r = await page.evaluate(() => {
      const name = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim();
      const unnamed = [...document.querySelectorAll('button')].filter(b => !name(b)).map(b => b.id || b.className);
      const dialogs = [...document.querySelectorAll('[role="dialog"]')];
      const unnamedDialogs = dialogs.filter(d => {
        if (d.getAttribute('aria-label')) return false;
        const id = d.getAttribute('aria-labelledby');
        return !id || !document.getElementById(id) || !document.getElementById(id).textContent.trim();
      }).map(d => d.id);
      const notModal = dialogs.filter(d => d.getAttribute('aria-modal') !== 'true').map(d => d.id);
      const untyped = [...document.querySelectorAll('button:not([type])')].map(b => b.id || b.className);
      const hrefless = [...document.querySelectorAll('a:not([href])')].map(a => a.id || a.className);
      // A sheet's backdrop closes it on a click outside — that one isn't a control.
      const divButtons = [...document.querySelectorAll('div[onclick]:not(.modal-backdrop), div.chip, [role="button"]:not(button)')].map(e => e.id || e.className);
      return { unnamed, unnamedDialogs, notModal, untyped, hrefless, divButtons, n: dialogs.length };
    });
    check('every button has a name (icon-only ones carry aria-label)', r.unnamed.length === 0, r.unnamed.join(' | '));
    check(`every dialog is named and modal (${r.n})`, r.unnamedDialogs.length === 0 && r.notModal.length === 0,
      r.unnamedDialogs.concat(r.notModal).join(' | '));
    check('every button declares its type', r.untyped.length === 0, r.untyped.slice(0, 5).join(' | '));
    check('no href-less links or div buttons in the markup', r.hrefless.length === 0 && r.divButtons.length === 0,
      r.hrefless.concat(r.divButtons).join(' | '));
    await page.close();

    const noComments = (f) => fs.readFileSync(path.join(__dirname, '..', 'styles', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const css = noComments('app.css') + noComments('base.css');
    // Unscoped, [data-theme="light"] also matches the Settings button that
    // carries data-theme="light"; same for density.
    const unscoped = css.match(/(^|[\s,}])\[data-(theme|density)=/gm) || [];
    check('theme and density selectors are scoped to :root', unscoped.length === 0, unscoped.slice(0, 3).join(' | '));
    const imp = (noComments('app.css').match(/!important/g) || []).length;
    check('app.css carries no !important', imp === 0, String(imp));
    const loose = css.match(/font-size:\s*\d+(\.\d+)?px/g) || [];
    check('font sizes come from the type scale', loose.length === 0, loose.slice(0, 4).join(' | '));
  }

  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  await b.close();
  process.exit(fails ? 1 : 0);
})();
