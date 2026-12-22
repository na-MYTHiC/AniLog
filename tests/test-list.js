// My List editing: swipes, the edit sheet, Undo, the All list, and the
// keyboard. Every check here is a bug that shipped.
//
// What this guards:
//  - two fast swipes on a slow connection end where the row says (7, not 6)
//  - a rejected swipe reverts AND says so; a queued one says so too, and the
//    pending line shows on Home
//  - a swipe that completes a show offers Undo, and only Watching auto-completes
//  - Editorial's "behind" bar follows a swipe (it's a class on the row)
//  - Undo after Remove puts the entry back everywhere, detail page included
//  - Save can't be sent twice, says "Saving…", and a slow save never reopens
//    a show the user has left
//  - a new entry always has a status; Completed fills in the last episode;
//    the episode field can be cleared while typing
//  - All is sorted across lists, and names each row's list
//  - counts: 0 (not blank) for an empty list, and follow a status change at once
//  - "behind" is for shows you're watching, not Planning
//  - rows are buttons: Enter opens, arrows do ±1; status chips are aria-pressed
//  - a write from elsewhere (the detail page) repaints the row on screen
//  - the bell with a token but no Viewer doesn't ask to sign in again
const { chromium } = require('playwright');
const { makeState, handler } = require('./anilist-fake');

let fails = 0;
const check = (n, ok, d) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${n}${d !== undefined ? '  ' + d : ''}`);
};
const BASE = { theme: 'dark', density: 'comfortable', themeId: 'iris', accent: '#7c5cff', accessToken: 'TOK' };
const URL = (process.env.ANILOG_BASE || 'http://localhost:8099') + '/index.html';

// The fake, with knobs for writes: ctl.delay(n) → ms for the n-th mutation,
// ctl.reject (400), ctl.abort (network gone), ctl.viewerFails.
async function boot(b, prefs = {}, setup) {
  const S = makeState();
  if (setup) setup(S);
  const ctl = { muts: [], delay: null, reject: false, abort: false, viewerFails: false };
  const page = await b.newPage({ viewport: { width: 393, height: 852 } });
  await page.addInitScript((p) => {
    if (sessionStorage.getItem('seeded')) return;
    localStorage.setItem('anilog-prefs', JSON.stringify(p));
    sessionStorage.setItem('seeded', '1');
  }, { ...BASE, ...prefs });
  const h = handler(S);
  await page.route('**/*', async (route) => {
    const u = route.request().url();
    if (!u.includes('graphql')) return h(route);
    const body = JSON.parse(route.request().postData() || '{}');
    const q = body.query || '';
    if (ctl.viewerFails && q.includes('Viewer')) return route.abort('failed');
    if (q.trim().startsWith('mutation')) {
      const n = ctl.muts.push(body.variables || {});
      const ms = ctl.delay ? ctl.delay(n) : 0;
      if (ms) await new Promise((r) => setTimeout(r, ms));
      if (ctl.abort) return route.abort('internetdisconnected');
      if (ctl.reject) {
        return route.fulfill({ status: 400, contentType: 'application/json',
          body: JSON.stringify({ errors: [{ message: 'validation', status: 400 }], data: null }) });
      }
    }
    return h(route);
  });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForTimeout(2600);
  return { page, S, ctl, errs };
}

const rowSel = (id) => `#my-list-grid .list-row-wrap[data-media-id="${id}"] .list-row`;
async function swipe(page, id, dx) {
  const box = await page.locator(rowSel(id)).first().boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y);
  await page.mouse.up();
}
const rowText = (page, id) => page.evaluate((s) => document.querySelector(s)?.innerText.replace(/\s+/g, ' ') || '', rowSel(id));
const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.innerText.replace(/\s+/g, ' ')));

(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });

  console.log('Swipes');
  {
    // 1000 is Watching at 5/12; the first write is slow, the second fast.
    const { page, S, ctl, errs } = await boot(b, { listStatus: 'CURRENT', listSort: 'UPDATED_TIME_DESC' },
      (S) => { S.entries.get(1000).progress = 5; });
    ctl.delay = (n) => (n === 1 ? 1500 : 100);
    await swipe(page, 1000, -120);
    await page.waitForTimeout(60);
    await swipe(page, 1000, -120);
    await page.waitForTimeout(250);
    check('both swipes show at once', /\b7 \/ 12\b/.test(await rowText(page, 1000)), await rowText(page, 1000));
    await page.waitForTimeout(2600);
    check('the server ends where the row says', S.entries.get(1000).progress === 7
      && /\b7 \/ 12\b/.test(await rowText(page, 1000)), `server ${S.entries.get(1000).progress}, row ${await rowText(page, 1000)}`);
    check('two swipes, at most two writes, in order', ctl.muts.length <= 2
      && ctl.muts[ctl.muts.length - 1].progress === 7, JSON.stringify(ctl.muts));

    // Rejected: back to the confirmed value, and a toast says so.
    ctl.delay = null; ctl.reject = true; ctl.muts.length = 0;
    await swipe(page, 1000, -120);
    await page.waitForTimeout(1200);
    check('a rejected swipe reverts', /\b7 \/ 12\b/.test(await rowText(page, 1000)), await rowText(page, 1000));
    check('…and says so', (await toasts(page)).some((t) => /Couldn.t save/.test(t)), JSON.stringify(await toasts(page)));

    // Queued: the row keeps the value, the toast is mutateList's message, and
    // Home shows the pending line.
    ctl.reject = false; ctl.abort = true;
    await swipe(page, 1000, -120);
    await page.waitForTimeout(2500);
    const q = await page.evaluate(() => ({
      pending: !document.getElementById('home-pending').hidden && document.getElementById('home-pending').textContent,
    }));
    check('a queued swipe keeps its value', /\b8 \/ 12\b/.test(await rowText(page, 1000)), await rowText(page, 1000));
    check('…and tells the user it will sync', (await toasts(page)).some((t) => /will (sync|retry)/.test(t)), JSON.stringify(await toasts(page)));
    check('the pending line shows on Home', /1 change waiting to sync/.test(q.pending || ''), JSON.stringify(q));
    ctl.abort = false;
    await page.evaluate(() => flushPendingWrites());
    await page.waitForTimeout(800);
    check('it syncs once back', S.entries.get(1000).progress === 8, JSON.stringify(S.entries.get(1000)));
    check('no page errors', errs.length === 0, errs.join(' | '));
    await page.close();
  }

  console.log('Completing by swipe');
  {
    const { page, S } = await boot(b, { listStatus: 'CURRENT', listSort: 'UPDATED_TIME_DESC' },
      (S) => { S.entries.get(1000).progress = 11; S.entries.get(1003).progress = 11; });
    await swipe(page, 1000, -120);
    await page.waitForTimeout(1200);
    const t = await toasts(page);
    check('completing offers Undo', S.entries.get(1000).status === 'COMPLETED'
      && t.some((x) => /marked Completed.*Undo/.test(x)), JSON.stringify(t));
    check('the row leaves Watching', !(await page.$(rowSel(1000))));
    await page.evaluate(() => [...document.querySelectorAll('.toast-action')].find((x) => x.textContent === 'Undo')?.click());
    await page.waitForTimeout(1200);
    check('Undo puts it back in Watching at 11', S.entries.get(1000).status === 'CURRENT' && S.entries.get(1000).progress === 11
      && !!(await page.$(rowSel(1000))), JSON.stringify(S.entries.get(1000)));
    // Paused at the last episode stays Paused (as the edit sheet already did).
    await page.evaluate(() => { state.listStatus = 'PAUSED'; loadMyList(); });
    await page.waitForTimeout(1200);
    await swipe(page, 1003, -120);
    await page.waitForTimeout(1000);
    check('a Paused show is not auto-completed', S.entries.get(1003).status === 'PAUSED'
      && S.entries.get(1003).progress === 12, JSON.stringify(S.entries.get(1003)));
    await page.close();
  }

  console.log('Editorial accent bar');
  {
    const { page } = await boot(b, { listStatus: 'CURRENT', listStyle: 'editorial', listSort: 'UPDATED_TIME_DESC' },
      (S) => { S.entries.get(1000).progress = 7; });   // 8 aired
    const cls = () => page.evaluate((s) => document.querySelector(s).className, rowSel(1000));
    const before = await cls();
    await swipe(page, 1000, -120);
    await page.waitForTimeout(900);
    const after = await cls();
    check('caught up → the behind bar goes', /is-behind/.test(before) && !/is-behind/.test(after), `${before} → ${after}`);
    await swipe(page, 1000, 120);
    await page.waitForTimeout(900);
    check('behind again → it comes back', /is-behind/.test(await cls()), await cls());
    await page.close();
  }

  console.log('Edit sheet');
  {
    const { page, S, ctl } = await boot(b, { listStatus: 'CURRENT' });
    // Double Save on a slow connection: one mutation, a pending state.
    await page.evaluate(() => openMedia(1000));
    await page.waitForTimeout(1500);
    await page.evaluate(() => document.getElementById('detail-list-btn').click());
    await page.waitForTimeout(300);
    ctl.delay = () => 1200;
    await page.evaluate(() => { const s = document.getElementById('list-edit-save-btn'); s.click(); s.click(); });
    await page.waitForTimeout(150);
    const busy = await page.evaluate(() => {
      const s = document.getElementById('list-edit-save-btn');
      return { disabled: s.disabled, text: s.textContent, remove: document.getElementById('list-edit-remove-btn').disabled };
    });
    check('Save shows it is saving and is disabled', busy.disabled && busy.text === 'Saving…' && busy.remove, JSON.stringify(busy));
    await page.waitForTimeout(1600);
    check('two taps send one mutation', ctl.muts.length === 1, JSON.stringify(ctl.muts));
    check('the sheet closes when it lands', !(await page.evaluate(() => document.getElementById('list-edit-modal').classList.contains('visible'))));

    // A slow save after the user left the show doesn't bring it back.
    await page.evaluate(() => document.getElementById('detail-list-btn').click());
    await page.waitForTimeout(300);
    ctl.delay = () => 1500; ctl.muts.length = 0;
    await page.evaluate(() => document.getElementById('list-edit-save-btn').click());
    await page.waitForTimeout(100);
    await page.evaluate(() => { closeListEditSheet(); closeAllPages(); switchTab('seasonal'); });
    await page.waitForTimeout(2200);
    check('a slow save never reopens a show the user left', await page.evaluate(() =>
      !document.getElementById('detail-overlay').classList.contains('visible') && state.activeTab === 'seasonal'));
    ctl.delay = null;
    await page.evaluate(() => switchTab('home'));
    await page.waitForTimeout(600);

    // Remove: no native confirm, Undo restores everywhere.
    let dialogs = 0;
    page.on('dialog', (d) => { dialogs++; d.dismiss(); });
    await page.evaluate(() => openMedia(1006));
    await page.waitForTimeout(1500);
    await page.evaluate(() => document.getElementById('detail-list-btn').click());
    await page.waitForTimeout(300);
    await page.evaluate(() => document.getElementById('list-edit-remove-btn').click());
    await page.waitForTimeout(900);
    check('Remove asks no native confirm', dialogs === 0 && !S.entries.has(1006));
    await page.evaluate(() => [...document.querySelectorAll('.toast-action')].find((x) => x.textContent === 'Undo')?.click());
    await page.waitForTimeout(1500);
    const detail = await page.evaluate(() => document.querySelector('#detail-body .detail-actions')?.innerText.replace(/\s+/g, ' '));
    check('Undo restores the entry on the server', S.entries.get(1006)?.status === 'CURRENT' && S.entries.get(1006)?.progress === 6,
      JSON.stringify(S.entries.get(1006)));
    check('…and the detail page shows it on the list again', !/Add to list/i.test(detail || '') && /6\/12/.test(detail || ''), detail);
    await page.evaluate(() => closeAllPages());
    await page.waitForTimeout(800);
    check('…and the row is back in Watching', !!(await page.$(rowSel(1006))));

    // A new entry: Planning by default, Watching once episodes are entered,
    // and the episode field can be cleared while typing.
    ctl.muts.length = 0;
    await page.evaluate(() => addToList({ id: 1020, title: { romaji: 'New' }, episodes: 12 }));
    await page.waitForTimeout(300);
    const chips = () => page.evaluate(() => [...document.querySelectorAll('#list-edit-status .chip')]
      .filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.dataset.status).join());
    check('a new entry starts on Planning (aria-pressed)', await chips() === 'PLANNING', await chips());
    await page.fill('#list-edit-progress', '');
    check('the episode field can be emptied', await page.inputValue('#list-edit-progress') === '');
    await page.type('#list-edit-progress', '7');
    check('typing after clearing gives 7, not 07', await page.inputValue('#list-edit-progress') === '7');
    check('episodes entered → suggests Watching', await chips() === 'CURRENT', await chips());
    await page.evaluate(() => document.querySelector('#list-edit-status .chip[data-status="COMPLETED"]').click());
    check('Completed fills in the last episode', await page.inputValue('#list-edit-progress') === '12');
    await page.evaluate(() => document.querySelector('#list-edit-status .chip[data-status="PAUSED"]').click());
    await page.fill('#list-edit-progress', '3');
    check('a picked status sticks', await chips() === 'PAUSED', await chips());
    await page.evaluate(() => document.getElementById('list-edit-save-btn').click());
    await page.waitForTimeout(900);
    check('the add is saved with a status', ctl.muts[0]?.status === 'PAUSED' && ctl.muts[0]?.progress === 3, JSON.stringify(ctl.muts));
    await page.close();
  }

  console.log('All list');
  {
    const { page } = await boot(b, { listStatus: 'ALL', listSort: 'PROGRESS_DESC' });
    const prog = await page.evaluate(() => [...document.querySelectorAll('#my-list-grid .row-count strong')].map((s) => +s.textContent));
    check('All + Progress is sorted across lists', prog.length === 14 && prog.every((v, i) => !i || prog[i - 1] >= v), prog.join(','));
    const tags = await page.evaluate(() => [...document.querySelectorAll('#my-list-grid .lr-status')].map((s) => s.textContent));
    check('each row in All names its list', tags.length === 14 && tags.includes('Completed') && tags.includes('Planning'), tags.slice(0, 6).join(','));
    await page.evaluate(() => { state.listSort = 'MEDIA_TITLE_ROMAJI'; loadMyList(); });
    await page.waitForTimeout(1200);
    const titles = await page.evaluate(() => [...document.querySelectorAll('#my-list-grid .list-row-title')].map((s) => s.textContent.toLowerCase()));
    check('All + Title is one A–Z', titles.length === 14 && titles.every((v, i) => !i || titles[i - 1].localeCompare(v) <= 0), titles.slice(0, 5).join(','));
    await page.close();
  }

  console.log('Counts and rows');
  {
    const { page, S } = await boot(b, { listStatus: 'CURRENT' }, (S) => {
      for (const [mid, e] of S.entries) if (e.status === 'PAUSED') S.entries.delete(mid);
    });
    await page.waitForTimeout(800);
    await page.evaluate(() => { state.listStatus = 'PAUSED'; renderListTitle(); loadMyList(); });
    await page.waitForTimeout(1200);
    const c = await page.evaluate(() => ({
      count: document.getElementById('list-status-count').textContent,
      panel: !!document.querySelector('#my-list-grid .state-panel'),
      inline: !!document.querySelector('#my-list-grid [style]'),
    }));
    check('an empty list counts 0, not blank', c.count === '0', JSON.stringify(c));
    check('the empty list is a state panel, no inline style', c.panel && !c.inline, JSON.stringify(c));

    await page.evaluate(() => { state.listStatus = 'CURRENT'; renderListTitle(); loadMyList(); });
    await page.waitForTimeout(1200);
    const before = await page.evaluate(() => ({ ...listCounts }));
    // A write from elsewhere (as the detail page does it): Watching → Paused.
    await page.evaluate(() => saveListEntry({ mediaId: 1006, status: 'PAUSED' }));
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => ({
      counts: { ...listCounts },
      title: document.getElementById('list-status-count').textContent,
      row: !!document.querySelector('#my-list-grid .list-row-wrap[data-media-id="1006"]'),
    }));
    check('counts follow a status change at once', after.counts.CURRENT === before.CURRENT - 1
      && after.counts.PAUSED === (before.PAUSED || 0) + 1 && after.title === String(before.CURRENT - 1), JSON.stringify({ before, after }));
    check('…and the row leaves Watching', !after.row);

    // A progress write from elsewhere repaints the row on screen.
    await page.evaluate(() => saveListEntry({ mediaId: 1000, progress: 4 }));
    await page.waitForTimeout(300);
    check('a write from the detail page repaints the row', /\b4 \/ 12\b/.test(await rowText(page, 1000)), await rowText(page, 1000));

    // Planning shows no "behind".
    await page.evaluate(() => { state.listStatus = 'PLANNING'; loadMyList(); });
    await page.waitForTimeout(1200);
    check('Planning rows show no "behind"', await page.evaluate(() =>
      document.querySelectorAll('#my-list-grid .list-row-wrap').length > 0 && !document.querySelector('#my-list-grid .behind')));
    await page.close();
  }

  console.log('Keyboard and screen readers');
  {
    const { page, S } = await boot(b, { listStatus: 'CURRENT', listSort: 'UPDATED_TIME_DESC' });
    const a = await page.evaluate(() => {
      const r = document.querySelector('#my-list-grid .list-row');
      return { role: r.getAttribute('role'), tab: r.tabIndex,
        hidden: document.querySelector('#my-list-grid .list-row-action').getAttribute('aria-hidden') };
    });
    check('a row is a focusable button', a.role === 'button' && a.tab === 0 && a.hidden === 'true', JSON.stringify(a));
    await page.focus(rowSel(1000));
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(800);
    check('→ on a focused row is +1', S.entries.get(1000).progress === 1, JSON.stringify(S.entries.get(1000)));
    await page.focus(rowSel(1000));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);
    check('Enter opens the show', await page.evaluate(() => topPage()?.id === 'detail-overlay' && topPage()?.key === 1000));
    await page.evaluate(() => { closeAllPages(); state.listStyle = 'grid'; loadMyList(); });
    await page.waitForTimeout(1000);
    const card = await page.evaluate(() => {
      const c = document.querySelector('#my-list-grid .list-card');
      return { role: c.getAttribute('role'), tab: c.tabIndex, id: +c.dataset.mediaId };
    });
    check('a grid card is a focusable button', card.role === 'button' && card.tab === 0, JSON.stringify(card));
    await page.focus(`#my-list-grid .list-card[data-media-id="${card.id}"]`);
    await page.keyboard.press(' ');
    await page.waitForTimeout(800);
    check('Space opens it', await page.evaluate((id) => topPage()?.key === id, card.id));
    await page.close();
  }

  console.log('Bell without a Viewer');
  {
    const { page, ctl } = await boot(b, { listStatus: 'CURRENT' });
    ctl.viewerFails = true;
    await page.evaluate(() => { state.user = null; onNotifBellTap(); });
    await page.waitForTimeout(300);
    check('the bell does not ask a signed-in user to sign in', !(await page.evaluate(() =>
      document.getElementById('signin-modal').classList.contains('visible'))));
    await page.close();
  }

  await b.close();
  console.log(fails ? `\n${fails} FAILURE(S)` : '\nALL PASS');
  process.exit(fails ? 1 : 0);
})();
