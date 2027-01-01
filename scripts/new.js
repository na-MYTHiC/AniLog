// AniLog — the New UI (Settings → Appearance → Design).
//
// Runs between render.js and app.js. With Classic chosen it only wires the
// Design switch. Otherwise it reshapes the page before app.js attaches to it,
// and supplies the screens Classic doesn't have:
//
//   Home      "Up next": a deck of episodes that are out and waiting, one
//             button to log each, then what airs next, then what to start
//   Library   every list, as posters or rows, with a filter
//   Discover  search, genres, trending
//   Airing    your week, or a whole season
//   You       profile and friends
//
// Data, writes, the page stack and every sheet are the app's own; the hooks
// back into them are marked UI_NEW in app.js and render.js. Look: new.src.css.

const UI_NEW = state.ui !== 'classic';
state.ui = UI_NEW ? 'new' : 'classic';
document.documentElement.setAttribute('data-ui', state.ui);

// The choice is read once at launch, so changing it reloads: the two UIs
// build different pages, and a reload can't leave half of one behind.
const REOPEN_KEY = 'anilog-reopen-settings';
syncSegState('ui-seg', 'ui', state.ui);
document.getElementById('ui-seg')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn || btn.dataset.ui === state.ui) return;
  state.ui = btn.dataset.ui;
  savePrefs();
  try { sessionStorage.setItem(REOPEN_KEY, '1'); } catch (_) {}
  location.reload();
});
window.addEventListener('load', () => {
  try {
    if (!sessionStorage.getItem(REOPEN_KEY)) return;
    sessionStorage.removeItem(REOPEN_KEY);
  } catch (_) { return; }
  openSettings();
});

// The tab a launch opens on and Back returns to. "Home" is My List on Classic.
function landingTab() {
  const t = state.landing || 'home';
  // Classic has three; anything New added opens its List.
  if (!UI_NEW) return ['search', 'seasonal'].includes(t) ? t : 'home';
  if (t === 'home') return state.hideHome ? 'home' : 'today';
  return t === 'library' ? 'home' : t;
}
function syncLanding() {
  const tab = landingTab();
  syncSegState('landing-seg', 'landing', UI_NEW && tab === 'home' ? 'library' : tab === 'today' ? 'home' : tab);
}
// With Home off, Library is the first tab and carries the bell.
function applyHomePage() {
  const off = !!state.hideHome;
  document.querySelector('.nav-btn[data-tab="today"]').hidden = off;
  document.querySelector('#landing-seg [data-landing="home"]').hidden = off;
  const bell = document.getElementById('notif-bell');
  if (off) document.getElementById('list-actions').after(bell);
  else document.querySelector('#tab-today .list-bar').appendChild(bell);
}
// The nav button that stands for a tab: Friends lives under You.
function navTabFor(tab) { return UI_NEW && tab === 'social' ? 'profile' : tab; }

const NEW_ICON = (d, size = 24, w = 2) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_CHECK = '<path d="M20 6L9 17l-5-5"/>';
const ICON_PLUS = '<path d="M12 5v14M5 12h14"/>';
const ICON_GRID = '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>';
const ICON_ROWS = '<rect x="4" y="5" width="4" height="5.5" rx="1"/><rect x="4" y="13.5" width="4" height="5.5" rx="1"/><path d="M12 7.7h8M12 16.2h8"/>';

// ============ SHELL ============
if (UI_NEW) buildNewShell();

function buildNewShell() {
  const $ = (id) => document.getElementById(id);
  const html = (el, where, markup) => el.insertAdjacentHTML(where, markup);

  // First run on New: Airing opens on your week.
  if (!state.newSeen) { state.newSeen = true; state.seasonalView = 'schedule'; }
  if (state.libView !== 'list') state.libView = 'grid';

  const nav = document.querySelector('.bottombar');
  nav.setAttribute('aria-label', 'Main');
  nav.innerHTML = [
    ['today', 'Home', '<path d="M4 10.5L12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="M10 11.2v5l4-2.5z" fill="currentColor"/>'],
    ['home', 'Library', '<rect x="3.5" y="4" width="4.5" height="16" rx="1.2"/><rect x="10" y="4" width="4.5" height="16" rx="1.2"/><path d="M17.2 5.2l3.6 14"/>'],
    ['search', 'Discover', '<circle cx="11" cy="11" r="6.5"/><path d="M20.5 20.5L16 16"/>'],
    ['seasonal', 'Airing', '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'],
    ['profile', 'You', '<circle cx="12" cy="8.2" r="3.9"/><path d="M4.5 20.2a7.5 7.5 0 0 1 15 0"/>'],
  ].map(([tab, label, d]) => `<button class="nav-btn" type="button" data-tab="${tab}">${NEW_ICON(d, 24, 1.9)}<span>${label}</span></button>`).join('');

  // Home.
  $('tab-home').classList.remove('active');
  html($('content'), 'afterbegin', `
    <section class="tab active" id="tab-today">
      <div class="ambient" id="today-ambient" aria-hidden="true"></div>
      <div class="list-bar"><h1 class="list-bar-title">Up next</h1></div>
      <div class="pending-writes" id="today-pending" role="status" hidden></div>
      <div id="today-body"></div>
    </section>`);

  // Library: the title is the title, and the lists are a row of tabs.
  const libBar = document.querySelector('#tab-home .list-bar');
  html(libBar, 'afterbegin', '<h1 class="list-bar-title lib-title">Library</h1>');
  html($('list-actions'), 'beforeend', '<button class="icon-btn" id="lib-view-btn" type="button"></button>');
  html(libBar, 'afterend', `
    <div class="lib-tools" id="lib-tools" hidden>
      <div class="lib-rail" id="lib-rail" role="group" aria-label="Lists"></div>
      <div class="search-field lib-find">
        ${NEW_ICON('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>', 18).replace('<svg', '<svg class="search-icon"')}
        <input type="search" class="search-input" id="lib-find" placeholder="Find in this list" aria-label="Find in this list" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false">
      </div>
    </div>`);
  html($('my-list-grid'), 'afterend', '<div class="state-panel" id="lib-none" role="status" hidden><p class="state-panel-text"></p></div>');

  // Discover.
  html($('tab-search'), 'afterbegin', '<div class="list-bar"><h1 class="list-bar-title">Discover</h1></div>');
  html($('search-pre'), 'afterbegin', `<div class="genre-rail" id="genre-rail" role="group" aria-label="Genres">${
    GENRE_OPTIONS.map((g) => `<button type="button" class="chip" data-genre="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join('')}</div>`);

  // Searching is its own screen: what you looked for before, and ways in
  // without a name. The magnifier becomes the way back.
  const field = $('search-input').closest('.search-field');
  html(field, 'afterbegin', `<button type="button" class="search-back" id="search-back" aria-label="Back to Discover">${NEW_ICON('<path d="M19 12H5M11 18l-6-6 6-6"/>', 20)}</button>`);
  html($('search-pre'), 'afterend', `<div class="search-ideas"><h2 class="section-title">Browse</h2><div class="idea-list">${
    searchIdeas().map((x, i) => `<button type="button" class="chip" data-idea="${i}">${x.label}</button>`).join('')}</div></div>`);
  html(document.querySelector('#tab-search .filter-bar'), 'beforeend', '<button type="button" class="result-sort" id="result-sort"></button>');
  document.querySelector('#tab-search .filter-bar').hidden = true;
  $('filter-active').after(document.querySelector('#tab-search .filter-bar'));
  $('recent-clear-all').textContent = 'Clear';

  // Sheets: the title on the left like every page's, what it can undo beside it.
  const head = (modal, extra) => {
    const h = document.querySelector(`#${modal} h3`);
    const box = document.createElement('div');
    box.className = 'sheet-head';
    h.replaceWith(box);
    box.append(h);
    if (extra) box.append(extra);
  };
  ['sort-modal', 'season-modal'].forEach((id) => head(id));
  $('filter-clear-btn').className = 'section-link';
  $('filter-clear-btn').textContent = 'Clear';
  head('filter-modal', $('filter-clear-btn'));
  const accent = document.createElement('strong');
  accent.id = 'accent-name';
  $('theme-modal-title').textContent = 'Accent';
  head('theme-modal', accent);
  html($('theme-list'), 'afterend', '<button type="button" class="btn-primary" id="accent-done">Done</button>');
  $('accent-done').addEventListener('click', () => closeThemeModal());

  // Airing: this week first, the season beside it.
  const seg = $('seasonal-view-seg');
  const week = seg.querySelector('[data-sview="schedule"]');
  week.textContent = 'This week';
  seg.querySelector('[data-sview="grid"]').textContent = 'Season';
  seg.prepend(week);
  // Whose shows sits beside the title, so the week has the width to itself.
  const scope = $('schedule-scope-seg');
  document.querySelector('.seasonal-bar .list-bar-actions').prepend(scope);
  scope.querySelector('[data-scope="mine"]').textContent = 'My list';
  scope.querySelector('[data-scope="all"]').textContent = 'All';

  // You: Profile and Friends are two sides of one place.
  document.querySelector('#tab-profile .list-bar-title').textContent = 'You';
  document.querySelector('#tab-social .list-bar-title').textContent = 'You';
  [['tab-profile', 'profile'], ['tab-social', 'social']].forEach(([id, on]) => {
    html(document.querySelector(`#${id} .list-bar`), 'afterend', `
      <div class="you-switch"><div class="seg" role="group" aria-label="You">
        ${[['profile', 'Profile'], ['social', 'Friends']].map(([t, l]) => `<button class="seg-btn${t === on ? ' active' : ''}" type="button" data-you="${t}" aria-pressed="${t === on}">${l}</button>`).join('')}
      </div></div>`);
  });

  // Your favourites come before your numbers, and light the page.
  html($('tab-profile'), 'afterbegin', '<div class="ambient" aria-hidden="true"></div>');
  $('profile-card').closest('section').insertBefore($('favourites-section'), $('stats-section'));

  // Settings: On / Off is a switch. The buttons behind it stay, and stay in
  // charge: the switch presses them and copies what they say.
  document.querySelectorAll('.seg[data-notif]').forEach((s) => {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'switch';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-label', s.getAttribute('aria-label'));
    const sync = () => sw.setAttribute('aria-checked', String(!!s.querySelector('[data-on="true"].active')));
    sw.addEventListener('click', () => s.querySelector('.seg-btn:not(.active)').click());
    new MutationObserver(sync).observe(s, { subtree: true, attributes: true, attributeFilter: ['class'] });
    sync();
    s.hidden = true;
    s.after(sw);
  });

  // The edit sheet: a score is one tap, not up to ten.
  html($('score-minus').closest('.progress-editor'), 'afterend', `<div class="edit-score" id="edit-score" role="group" aria-label="Your score">${
    Array.from({ length: 10 }, (_, i) => `<button type="button" class="rate-btn" data-score="${i + 1}" aria-pressed="false">${i + 1}</button>`).join('')}</div>`);
  $('edit-score').addEventListener('click', (e) => {
    const n = Number(e.target.closest('[data-score]')?.dataset.score);
    if (!n) return;
    const lit = e.target.closest('.active');
    scorePicked = true;
    stepScore(lit ? -10 : n - editingScore);   // the lit one again: no score
  });

  // Settings: names that match, and nothing that only Classic uses.
  const land = $('landing-seg');
  land.innerHTML = [['home', 'Home'], ['library', 'Library'], ['search', 'Discover'], ['seasonal', 'Airing'], ['profile', 'You'], ['social', 'Friends']]
    .map(([v, l]) => `<button class="seg-btn" type="button" data-landing="${v}">${l}</button>`).join('');
  land.setAttribute('aria-label', 'Startup page');
  const landRow = land.closest('.settings-row');
  landRow.querySelector('.settings-label').textContent = 'Startup page';
  landRow.querySelector('.settings-sub').textContent = 'What opens first, and where Back returns to';
  html(landRow, 'beforebegin', `
    <div class="settings-row">
      <div>
        <div class="settings-label">Home page</div>
        <div class="settings-sub">Up next, Coming up and your plans</div>
      </div>
      <button class="switch" id="home-switch" type="button" role="switch" aria-label="Home page" aria-checked="${!state.hideHome}"></button>
    </div>`);
  $('home-switch').addEventListener('click', () => {
    state.hideHome = !state.hideHome;
    savePrefs();
    $('home-switch').setAttribute('aria-checked', String(!state.hideHome));
    applyHomePage();
    syncLanding();
    if (state.hideHome && state.activeTab === 'today') switchTab(landingTab());
  });
  applyHomePage();

  // Off-white, beside Light.
  const light = document.querySelector('#theme-seg [data-theme="light"]');
  html(light, 'afterend', '<button class="seg-btn" type="button" data-theme="paper">Paper</button>');
  document.querySelector('#theme-seg [data-theme="amoled"]').textContent = 'Ink';   // saved as 'amoled'
  light.closest('.settings-row').querySelector('.settings-sub').textContent = 'Light, off-white, dark, or true black for OLED screens';

  const styleGroup = $('list-style-seg').closest('.settings-group');
  styleGroup.hidden = true;
  if (styleGroup.previousElementSibling?.matches('.section-header')) styleGroup.previousElementSibling.hidden = true;

  // ---- one-time wiring ----
  wireSearch();
  document.addEventListener('click', (e) => {
    const you = e.target.closest('[data-you]');
    if (you && you.dataset.you !== state.activeTab) switchTab(you.dataset.you);
  });
  $('genre-rail').addEventListener('click', (e) => {
    const g = e.target.closest('[data-genre]');
    if (g) openGenre(g.dataset.genre, 'ANIME');
  });
  $('lib-rail').addEventListener('click', (e) => {
    const b = e.target.closest('[data-status]');
    if (!b || b.dataset.status === state.listStatus) return;
    pickLibraryList(b.dataset.status);
  });
  $('lib-view-btn').addEventListener('click', () => {
    state.libView = state.libView === 'grid' ? 'list' : 'grid';
    savePrefs();
    syncLibraryView();
    if (state.user) loadMyList();
  });
  $('lib-find').addEventListener('input', filterLibrary);
  // Rows and posters are redrawn by loads and by writes, so the filter
  // follows the grid rather than each of its callers.
  new MutationObserver(filterLibrary).observe($('my-list-grid'), { childList: true });
  // Capture: the poster itself opens the show, from an inline handler.
  $('my-list-grid').addEventListener('click', (e) => {
    const plus = e.target.closest('.poster-plus');
    if (!plus) return;
    e.stopPropagation();
    const entry = myListShown.get(safeId(plus.closest('[data-media-id]').dataset.mediaId));
    if (entry) logEpisode(entry);
  }, true);
  wireToday();
  wireEpisodeStrip();
  syncLibraryView();
}

function syncLibraryView() {
  const b = document.getElementById('lib-view-btn');
  const grid = state.libView === 'grid';
  // The button shows what a tap gives you.
  b.innerHTML = NEW_ICON(grid ? ICON_ROWS : ICON_GRID, 22, 1.9);
  b.setAttribute('aria-label', grid ? 'Show as list' : 'Show as posters');
}

// ============ LIBRARY ============
// Every way to another list starts it fresh: from the top, with no filter left
// over to make it look empty.
function pickLibraryList(status) {
  state.listStatus = status;
  savePrefs();
  document.getElementById('lib-find').value = '';
  filterLibrary();
  tabScroll.home = 0;
  renderListTitle();
  if (state.activeTab !== 'home') switchTab('home');
  else if (state.user) loadMyList();
  paintLibraryRail();   // brings the chosen tab into view, now it can be measured
}

function paintLibraryRail() {
  const rail = document.getElementById('lib-rail');
  if (!rail) return;
  const focused = rail.contains(document.activeElement);
  const left = rail.scrollLeft;
  const drew = drawHtml(rail, LIST_STATUS_OPTIONS.map((o) => {
    const on = o.value === state.listStatus;
    const n = listCounts ? (listCounts[o.value] || 0) : null;
    return `<button type="button" class="chip${on ? ' active' : ''}" data-status="${o.value}" aria-pressed="${on}">${escapeHtml(o.label)}${
      n === null ? '' : `<span class="chip-n">${formatNum(n)}</span>`}</button>`;
  }).join(''));
  if (state.activeTab !== 'home') return;   // nothing to measure while it's hidden
  if (drew) rail.scrollLeft = left;
  const on = rail.querySelector('.active');
  if (on && (on.offsetLeft < rail.scrollLeft || on.offsetLeft + on.offsetWidth > rail.scrollLeft + rail.clientWidth)) {
    rail.scrollLeft = on.offsetLeft - 20;
  }
  if (focused) on?.focus({ preventScroll: true });
}

function filterLibrary() {
  const grid = document.getElementById('my-list-grid');
  const none = document.getElementById('lib-none');
  const raw = document.getElementById('lib-find').value.trim();
  const want = raw.toLowerCase();
  let shown = 0, total = 0;
  grid.querySelectorAll(':scope > [data-media-id]').forEach((el) => {
    const t = myListShown.get(safeId(el.dataset.mediaId))?.media?.title || {};
    const hit = !want || [t.english, t.romaji, t.userPreferred].some((s) => s && s.toLowerCase().includes(want));
    if (el.hidden === hit) el.hidden = !hit;
    total++;
    if (hit) shown++;
  });
  none.hidden = !want || !total || shown > 0;
  if (!none.hidden) none.firstElementChild.textContent = `Nothing in ${listStatusLabel(state.listStatus)} matches “${raw}”.`;
}

// A poster in Library. What's waiting is a + on the art, the same one-tap log
// as Home; where you are is a line under it. Without opts it's someone else's
// list: their progress and score, and nothing to log.
function renderPoster(entry, opts) {
  const m = entry?.media;
  if (!m) return '';
  const p = entryProgress(entry);
  const mine = !!opts;
  const waiting = mine && p.behind > 0;
  const started = p.progress > 0 || WATCHING_STATUSES.includes(entry.status);
  const plus = waiting && WATCHING_STATUSES.includes(entry.status)
    ? `<button type="button" class="poster-plus" aria-label="Mark episode ${p.progress + 1} watched">${NEW_ICON(ICON_PLUS, 20, 2.6)}</button>` : '';
  const left = waiting ? `<span class="card-behind">${p.behind} ready</span>`
    : entry.status === 'COMPLETED' ? (p.total ? `<span>${p.total} ep</span>` : '<span>Finished</span>')
      : started ? `<span>${p.progress}${p.total ? ` of ${p.total}` : ' watched'}</span>`
        : p.total ? `<span>${p.total} ep</span>` : '';
  const score = entry.score > 0 ? `<span class="card-sub-score${mine ? ' is-you' : ''}">★ ${escapeHtml(String(entry.score))}</span>` : '';
  return `
    <div class="card list-card" data-media-id="${safeId(m.id)}" role="button" tabindex="0" onclick="openMedia(${safeId(m.id)})">
      <div class="card-image" style="background-color:${safeColor(m.coverImage?.color)};">${coverImg(m.coverImage?.large, m.coverImage?.extraLarge)}${plus}</div>
      ${started && entry.status !== 'COMPLETED' ? `<div class="poster-bar"><i style="width:${p.progressPct.toFixed(1)}%"></i></div>` : ''}
      <div class="card-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>
      <div class="card-sub">${left}${score}</div>
      ${opts?.showStatus && LIST_STATUS_BADGES[entry.status] ? `<div class="card-status">${LIST_STATUS_BADGES[entry.status]}</div>` : ''}
    </div>`;
}

// ============ LOGGING ============
// Every +1 on New goes through here: the number moves at once, and the toast
// offers it back. Finishing a show has its own toast, from bumpProgress.
async function logEpisode(entry, wrap, opts) {
  const mid = entry.media.id;
  const ep = (_swipes.get(mid)?.cur.progress ?? entry.progress ?? 0) + 1;
  const finishing = autoListStatus(entry.status, ep, entry.media.episodes || 0) === 'COMPLETED';
  const total = entry.media.episodes || 0;
  if (total && ep > total) return;
  const saving = bumpProgress(entry, +1, wrap, opts);
  try { navigator.vibrate?.(12); } catch (e) { /* a phone without one */ }
  paintLogged(entry);
  clearLogToasts();
  if (!finishing) {
    showLogToast(`Episode ${ep} watched`, () => { bumpProgress(entry, -1, wrap, opts).then(() => paintLogged(entry)); paintLogged(entry); });
  }
  await saving;
  paintLogged(entry);
}

// A button that logs can be gone by the next tap: the score buttons, the
// artwork or the list button is under the finger instead. One tap too many in
// the same place does nothing until you've had time to see that.
if (UI_NEW) {
  const LOGS = '[data-log], .poster-plus, #detail-plus-btn';
  let last = null;
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const here = { x: e.clientX, y: e.clientY, t: Date.now() };
    const extra = last && here.t - last.t < 700 && Math.hypot(here.x - last.x, here.y - last.y) < 48;
    if (e.target.closest(LOGS)) { last = here; return; }
    if (!extra) { last = null; return; }
    last = here;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}

// One of these at a time: a run of taps shouldn't stack them up.
function clearLogToasts() {
  document.querySelectorAll('#toast-stack .toast.is-log').forEach((t) => t.remove());
}
function showLogToast(text, undo) {
  clearLogToasts();
  showToast(text, { actionLabel: 'Undo', onAction: undo });
  document.getElementById('toast-stack').lastElementChild?.classList.add('is-log');
}

// ============ ADD FROM A POSTER ============
// Any poster of a show that isn't on your list can go to Planning in one tap.
// It's there only where AniList said so (null); a card that doesn't know
// (undefined) has no button, and CSS hides it once the card has a list badge.
function cardSaveHtml(m) {
  if (!state.accessToken || m.mediaListEntry !== null) return '';
  return `<button type="button" class="card-save" data-save="${safeId(m.id)}" aria-label="Add ${escapeHtml(pickTitle(m.title) || 'this show')} to Planning">${NEW_ICON(ICON_PLUS, 18, 2.4)}</button>`;
}
async function saveFromCard(btn) {
  if (!state.user) return openSignInModal();
  const mediaId = safeId(btn.dataset.save);
  if (!mediaId || btn.disabled) return;
  const all = () => document.querySelectorAll(`.card-save[data-save="${mediaId}"]`);
  all().forEach((b) => { b.disabled = true; });
  repaintListBadges(mediaId, { status: 'PLANNING' });
  const res = await saveListEntry({ mediaId, status: 'PLANNING' });
  all().forEach((b) => { b.disabled = false; });
  if (res.queued) return showToast(res.message);
  const saved = res.data?.SaveMediaListEntry;
  if (!saved) { repaintListBadges(mediaId, null); return showToast("Couldn't add — try again"); }
  showLogToast('Added to Planning', async () => {
    const r = await mutateList('mutation ($id: Int) { DeleteMediaListEntry(id: $id) { deleted } }', { id: saved.id, __mediaId: mediaId });
    if (r.queued) showToast(r.message);
    else if (!r.data?.DeleteMediaListEntry?.deleted) showToast("Couldn't undo — try again");
  });
}
if (UI_NEW) {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('.card-save');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();   // the card under it opens the show
    saveFromCard(btn);
  }, true);
}

// ============ OPENING A SHOW ============
// The cover you tapped travels to its place on the show page, so you can see
// where you went. Only a picture moves: the page is already there under it.
// Posters only: a wide banner would land and then turn into a poster.
let tappedArt = null;
if (UI_NEW) {
  document.addEventListener('click', (e) => {
    const from = e.target.closest?.('.card, .list-row, .coming-row, .deck-card, .notif-item, .va-role-row');
    const img = from?.querySelector('.card-image img, .list-row-cover img, .coming-art img, .deck-art img, .notif-cover img, img.notif-cover, .va-role-cover img');
    tappedArt = img ? { img, at: performance.now() } : null;
  }, true);
}
function flyCover(body) {
  const from = tappedArt;
  tappedArt = null;
  const to = body.querySelector('.detail-cover');
  if (!from || !to || performance.now() - from.at > 500 || scrollBehavior() === 'auto' || !from.img.animate || !from.img.complete) return;
  const a = from.img.getBoundingClientRect();
  if (!a.width || a.width > a.height || a.bottom < 0 || a.top > innerHeight || a.right < 0 || a.left > innerWidth) return;
  const page = body.closest('.overlay');
  page.classList.add('is-flying');       // no scale while it opens, so the target holds still
  const b = to.getBoundingClientRect();
  const ghost = document.createElement('img');
  ghost.className = 'fly-cover';
  ghost.alt = '';
  ghost.src = from.img.currentSrc || from.img.src;
  document.body.append(ghost);
  const box = (r, radius) => ({ left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, borderRadius: radius });
  const round = getComputedStyle(from.img.parentElement).borderTopLeftRadius;
  const run = ghost.animate([box(a, round), box(b, getComputedStyle(to).borderTopLeftRadius)],
    { duration: 300, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' });
  const done = () => { ghost.remove(); page.classList.remove('is-flying'); };
  run.finished.then(done, done);
}

// Put an entry back as it was, and say so if that didn't work.
async function undoEntry(mediaId, was) {
  const res = await saveListEntry({ mediaId, ...was });
  if (res.queued) showToast(res.message);
  else if (!res.data?.SaveMediaListEntry) showToast("Couldn't undo — try again");
}

function paintLogged(entry) {
  const id = safeId(entry.media.id);
  const poster = document.querySelector(`#my-list-grid .list-card[data-media-id="${id}"]`);
  if (poster) {
    const hadFocus = poster.contains(document.activeElement);
    const tmp = document.createElement('div');
    tmp.innerHTML = renderPoster(entry, { showStatus: state.listStatus === 'ALL' });
    const next = tmp.firstElementChild;
    poster.replaceWith(next);
    if (hadFocus) (next.querySelector('.poster-plus') || next).focus({ preventScroll: true });
  }
  repaintDeckCard(entry);
}

// ============ HOME ============
let todayReq = 0;
let todayMode = '';
let deck = [];         // entries in the deck, in the order they're shown
let watching = [];     // everything you're watching
let deckAt = 0;
let todayHtml = '';    // what paintToday last drew

const PLANNING_QUERY = `query ($userId: Int, $status: MediaListStatus) {
  MediaListCollection(userId: $userId, type: ANIME, status: $status, sort: ADDED_TIME_DESC) {
    lists { entries { id status score(format: POINT_10) progress media { ${MEDIA_FRAGMENT} status } } }
  }
}`;

// The colour a cover lends the page: its hue, held to a lightness text can sit
// on in either theme.
function ambientColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return 'var(--bg)';
  const c = [0, 2, 4].map((i) => parseInt(m[1].substr(i, 2), 16));
  const lum = (0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2]) || 1;
  const light = isLightTheme();
  const out = light ? c.map((v) => 255 - (255 - v) * 0.34) : c.map((v) => v * Math.min(1, 78 / lum));
  return `rgb(${out.map((v) => Math.round(Math.max(0, Math.min(255, v)))).join(', ')})`;
}
function setTodayAmbient(entry) {
  lightTab('today', '--room', entry ? ambientColor(entry.media.coverImage?.color) : '');
}
// The strip under the status bar takes the colour too. Set on the two things
// that use it, not on the root: there, every element on the page has to be
// restyled for each card you swipe to.
function lightTab(tab, name, color) {
  document.querySelectorAll(`#tab-${tab} > .ambient, .status-scrim`).forEach((el) => {
    if (el.style.getPropertyValue(name) !== color) el.style.setProperty(name, color);
  });
}

// "Today", "Tomorrow", "Friday" for anything in the next week.
function dayName(at) {
  const day = scheduleWindow().findIndex((d) => at >= d.from && at < d.to);
  if (day === 0) return 'Today';
  if (day === 1) return 'Tomorrow';
  const d = new Date(at * 1000);
  return day > 1 ? dateFormat(APP_LOCALE, { weekday: 'long' }).format(d)
    : dateFormat(APP_LOCALE, { month: 'short', day: 'numeric' }).format(d);
}

async function loadToday(opts = {}) {
  const body = document.getElementById('today-body');
  if (!body) return;
  const mode = scheduleAuthState();
  if (mode !== todayMode) { todayMode = mode; body.dataset.state = ''; deck = []; watching = []; }
  if (mode === 'guest') return paintWelcome(body);
  if (mode === 'offline') {
    setTodayAmbient(null);
    body.dataset.state = 'offline';
    body.innerHTML = `<div class="state-panel" role="status"><p class="state-panel-text">You’re signed in, but AniList isn’t answering.</p>
      <button class="retry-btn" type="button">Try again</button></div>`;
    body.querySelector('.retry-btn').addEventListener('click', retryViewer);
    return;
  }
  if (body.dataset.state !== 'ready') {
    body.dataset.state = 'loading';
    body.innerHTML = `${apiWaitHtml()}<div class="deck"><div class="deck-card skeleton"></div><div class="deck-card skeleton"></div></div>`;
    paintApiWait();
  }
  if (!state.user) return;   // updateAuthUI calls back when the account lands
  const myReq = ++todayReq;
  const paint = (r) => { if (todayReq === myReq) paintToday(r); };
  paint(await anilist(WATCHING_QUERY, { userId: state.user.id }, { fresh: !!opts.fresh, onFresh: paint }));
  loadPlan();
}

function paintToday(result) {
  const body = document.getElementById('today-body');
  if (!result?.MediaListCollection) {
    if (body.dataset.state === 'ready') return;   // keep what's up
    body.dataset.state = 'failed';
    body.innerHTML = `<div class="state-panel" role="status"><p class="state-panel-text">Couldn't load what’s next.</p>
      <button class="retry-btn" type="button">Try again</button></div>`;
    body.querySelector('.retry-btn').addEventListener('click', () => loadToday({ fresh: true }));
    return;
  }
  const seen = new Set();
  watching = watchingEntries(result).map((e) => ({ ...e })).filter((e) => {
    if (seen.has(e.media.id)) return false;
    seen.add(e.media.id);
    const edit = recentListEdit(e.media.id);
    if (edit && !WATCHING_STATUSES.includes(edit.status)) return false;
    const w = _swipes.get(e.media.id);
    if (w) Object.assign(e, w.cur);
    return true;
  });
  const ready = watching.filter((e) => entryProgress(e).behind > 0);
  // Cards already in the deck hold their place while you're looking at it, a
  // just-finished one included; a repaint must not move the button under a
  // thumb. A new visit (see switchTab) starts from what's waiting.
  const byId = new Map(watching.map((e) => [e.media.id, e]));
  const kept = deck.map((d) => byId.get(d.media.id) || (d.logged ? d : null)).filter(Boolean);
  kept.forEach((e) => { const old = deck.find((d) => d.media.id === e.media.id); if (old?.logged) e.logged = true; });
  const inDeck = kept.filter((e) => e.logged || entryProgress(e).behind > 0);
  const ids = new Set(inDeck.map((e) => e.media.id));
  deck = [...inDeck, ...ready.filter((e) => !ids.has(e.media.id))];

  // Drawn from the saved copy, then again when AniList answers: usually the same
  // cards, so they stay as they are. A cover that failed to load is worth another go.
  const html = `
    ${deck.length ? deckHtml() : caughtUpHtml()}
    <div id="today-coming">${comingHtml()}</div>
    <div class="section" id="today-plan" hidden></div>`;
  const same = body.dataset.state === 'ready' && html === todayHtml && !body.querySelector('.deck-art:not(:has(img))');
  todayHtml = html;
  if (same) {   // the light still follows the theme
    deckAt = -1;
    syncDeck();
    if (!deck.length) setTodayAmbient(nextUp()[0] || null);
    return;
  }

  body.dataset.state = 'ready';
  const scroll = body.querySelector('.deck')?.scrollLeft || 0;
  const plan = document.getElementById('today-plan');
  body.innerHTML = html;
  if (plan) document.getElementById('today-plan').replaceWith(plan);
  const el = body.querySelector('.deck');
  if (el) { el.scrollLeft = scroll; el.addEventListener('scroll', onDeckScroll, { passive: true }); }
  deckAt = -1;
  syncDeck();
  if (!deck.length) setTodayAmbient(nextUp()[0] || null);
}

// ---- the deck ----
function deckHtml() {
  return `<div class="deck" role="group" aria-label="Ready to watch">${deck.map(deckCardHtml).join('')}</div>
    ${deck.length > 1 ? `<div class="queue" role="group" aria-label="Jump to a show">${deck.map(queueHtml).join('')}</div>` : ''}`;
}
function queueHtml(e) {
  const done = entryProgress(e).behind === 0;
  return `<button type="button" class="queue-btn${done ? ' is-done' : ''}" data-queue="${safeId(e.media.id)}" aria-label="${escapeHtml(pickTitle(e.media.title) || 'Show')}">
    ${coverImg(e.media.coverImage?.large)}${done ? NEW_ICON(ICON_CHECK, 20, 3) : ''}</button>`;
}

// The show after this one that still has something out.
function nextReady(e) {
  const i = deck.findIndex((d) => d.media.id === e.media.id);
  return [...deck.slice(i + 1), ...deck.slice(0, Math.max(0, i))].find((d) => d.status !== 'COMPLETED' && entryProgress(d).behind > 0);
}

// Where to watch it: the service you last opened from here, if it has the
// show, or the first one listed.
const WATCH_SITE_KEY = 'anilog-watch-site';
function watchPillHtml(m) {
  const links = watchLinks(m.externalLinks);
  let last = '';
  try { last = localStorage.getItem(WATCH_SITE_KEY) || ''; } catch (e) { /* no storage */ }
  const l = links.find((x) => x.site === last) || links[0];
  if (!l) return '';
  const site = escapeHtml(l.site || 'Watch');
  return `<a class="deck-play" href="${escapeHtml(safeHref(l.url))}" target="_blank" rel="noopener noreferrer" data-site="${site}" aria-label="Watch ${escapeHtml(pickTitle(m.title) || 'this show')} on ${site}">${NEW_ICON('<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>', 17, 1.6)}<span>${site}</span></a>`;
}
if (UI_NEW) {
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('.deck-play, .stream-btn');
    if (!a) return;
    try { localStorage.setItem(WATCH_SITE_KEY, a.dataset.site || a.textContent.trim()); } catch (err) { /* no storage */ }
  });
}

function deckCardHtml(e) {
  const m = e.media;
  const p = entryProgress(e);
  const title = escapeHtml(pickTitle(m.title) || 'Unknown');
  const id = safeId(m.id);
  const done = e.status === 'COMPLETED';
  let main, line, action;
  if (done) {
    main = '<div class="deck-word">Finished</div>';
    line = e.score > 0 ? `You gave it ${escapeHtml(String(e.score))}` : 'What did you think of it?';
    action = `<div class="deck-rate" role="group" aria-label="Your score">${Array.from({ length: 10 }, (_, i) =>
      `<button type="button" data-rate="${i + 1}" aria-pressed="${Math.round(e.score || 0) === i + 1}">${i + 1}</button>`).join('')}</div>`;
  } else if (p.behind === 0) {
    main = '<div class="deck-word">Caught up</div>';
    line = p.next ? `Episode ${safeId(p.next.episode)}, ${dayName(p.next.airingAt)} ${escapeHtml(formatClock(p.next.airingAt))}` : 'No new episode announced yet';
    const next = nextReady(e);
    action = next ? `<button type="button" class="deck-next" data-queue="${safeId(next.media.id)}">Next: ${escapeHtml(pickTitle(next.media.title) || 'the next show')}</button>` : '';
  } else {
    main = `<div class="deck-ep"><span>Episode</span><strong>${p.progress + 1}</strong><em>${
      p.behind === 1 ? (p.total === p.progress + 1 ? 'The last one' : 'Newest') : `${p.behind} ready`}</em></div>`;
    line = '';
    action = `<div class="deck-actions">
      <button type="button" class="deck-watched" data-log="${id}" aria-label="Mark episode ${p.progress + 1} of ${title} watched">${NEW_ICON(ICON_CHECK, 22, 2.8)}Watched</button>
      <button type="button" class="deck-more" data-edit="${id}" aria-label="Edit ${title}">${NEW_ICON('<path d="M5 12h.01M12 12h.01M19 12h.01"/>', 24, 3.2)}</button>
    </div>`;
  }
  return `<article class="deck-card${done || p.behind === 0 ? ' is-done' : ''}" data-media-id="${id}" style="background-color:${safeColor(m.coverImage?.color)}">
    <button type="button" class="deck-art" data-open="${id}" aria-label="Open ${title}">${coverImg(m.coverImage?.extraLarge || m.coverImage?.large)}</button>
    ${watchPillHtml(m)}
    <div class="deck-foot">
      <h2 class="deck-title">${title}</h2>
      ${main}
      ${line ? `<p class="deck-line">${line}</p>` : ''}
      <div class="deck-bar" aria-hidden="true"><i class="is-aired" style="width:${p.airedPct}%"></i><i style="width:${p.progressPct}%"></i></div>
      ${action}
    </div>
  </article>`;
}

function repaintDeckCard(entry) {
  const id = safeId(entry.media.id);
  const card = document.querySelector(`.deck-card[data-media-id="${id}"]`);
  const held = deck.find((e) => e.media.id === entry.media.id);
  if (!card || !held) return;
  todayHtml = '';   // no longer what was drawn
  held.logged = true;
  if (held !== entry) Object.assign(held, { progress: entry.progress, status: entry.status, score: entry.score });
  const w = watching.find((e) => e.media.id === entry.media.id);
  if (w && w !== entry) Object.assign(w, { progress: entry.progress, status: entry.status, score: entry.score });
  const tmp = document.createElement('div');
  tmp.innerHTML = deckCardHtml(held);
  const next = tmp.firstElementChild;
  const foot = card.querySelector('.deck-foot');
  const fresh = next.querySelector('.deck-foot');
  if (foot.innerHTML === fresh.innerHTML) return;
  const from = foot.querySelector('.deck-ep strong')?.textContent;
  const to = fresh.querySelector('.deck-ep strong')?.textContent;
  const hadFocus = foot.contains(document.activeElement);
  // Only the words change; the artwork stays the element it was.
  foot.replaceWith(fresh);
  card.className = next.className;
  if (from !== to) fresh.classList.add('is-new');
  if (hadFocus) (fresh.querySelector('.deck-watched, [data-rate]') || card.querySelector('.deck-art')).focus({ preventScroll: true });
  const q = document.querySelector(`.queue-btn[data-queue="${id}"]`);
  if (q) {
    const current = q.getAttribute('aria-current');
    tmp.innerHTML = queueHtml(held);
    if (current) tmp.firstElementChild.setAttribute('aria-current', current);
    q.replaceWith(tmp.firstElementChild);
  }
}

let deckFrame = 0;
function onDeckScroll() {
  if (deckFrame) return;
  deckFrame = requestAnimationFrame(() => { deckFrame = 0; syncDeck(); });
}
function syncDeck() {
  const el = document.querySelector('#today-body .deck');
  if (!el || !deck.length) return;
  const cards = el.querySelectorAll('.deck-card[data-media-id]');
  if (!cards.length) return;
  const step = cards.length > 1 ? cards[1].offsetLeft - cards[0].offsetLeft : el.clientWidth;
  // At the far end the last card is the one you reached, on a wide screen too.
  const atEnd = el.scrollLeft > 0 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
  const at = atEnd ? cards.length - 1 : Math.max(0, Math.min(cards.length - 1, Math.round(el.scrollLeft / (step || 1))));
  if (at === deckAt) return;
  deckAt = at;
  setTodayAmbient(deck[at]);
  const queue = document.querySelector('.queue');
  queue?.querySelectorAll('.queue-btn').forEach((b, i) => {
    if (i === at) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
  });
  const on = queue?.children[at];
  if (on && queue.scrollWidth > queue.clientWidth) queue.scrollTo({ left: on.offsetLeft - queue.clientWidth / 2 + 24, behavior: scrollBehavior() });
}

// ---- nothing waiting ----
function nextUp() {
  const now = Date.now() / 1000;
  return watching.filter((e) => e.media.nextAiringEpisode?.airingAt > now)
    .sort((a, b) => a.media.nextAiringEpisode.airingAt - b.media.nextAiringEpisode.airingAt);
}
function caughtUpHtml() {
  const next = nextUp()[0];
  if (!next) {
    return `<div class="today-empty">
      <h2>${watching.length ? 'You’re all caught up' : 'Nothing on the go'}</h2>
      <p>${watching.length ? 'No new episodes are scheduled for the shows you’re watching.' : 'Shows you start watching wait here, one tap from being logged.'}</p>
      <button type="button" class="btn-primary" data-go="search">Find something to watch</button></div>`;
  }
  const m = next.media, a = m.nextAiringEpisode;
  return `<div class="deck is-single"><article class="deck-card is-done" data-media-id="${safeId(m.id)}" style="background-color:${safeColor(m.coverImage?.color)}">
    <button type="button" class="deck-art" data-open="${safeId(m.id)}" aria-label="Open ${escapeHtml(pickTitle(m.title) || 'show')}">${coverImg(m.coverImage?.extraLarge || m.coverImage?.large)}</button>
    <div class="deck-foot"><h2 class="deck-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</h2>
      <div class="deck-word">${dayName(a.airingAt)}, ${escapeHtml(formatClock(a.airingAt))}</div>
      <p class="deck-line">You’re caught up. Episode ${safeId(a.episode)} is next.</p></div></article></div>`;
}

// ---- coming up ----
function comingHtml() {
  const rows = nextUp().slice(0, 5);
  if (!rows.length) return '';
  return `<div class="section">
    <div class="section-header"><h2 class="section-title">Coming up</h2><button class="section-link" type="button" data-week>Full week</button></div>
    <div class="coming">${rows.map((e) => {
      const m = e.media, a = m.nextAiringEpisode;
      return `<button type="button" class="coming-row" data-open="${safeId(m.id)}">
        <span class="coming-art" style="background-color:${safeColor(m.coverImage?.color)}">${coverImg(m.coverImage?.large)}</span>
        <span class="coming-text"><strong>${escapeHtml(pickTitle(m.title) || 'Unknown')}</strong><span>Episode ${safeId(a.episode)}</span></span>
        <span class="coming-when"><strong>${escapeHtml(formatClock(a.airingAt))}</strong><span>${dayName(a.airingAt)}</span></span>
      </button>`;
    }).join('')}</div></div>`;
}

// ---- start something ---- your Planning list, what's already out first.
// Asked for again after something is planned, after a failure, and when it's
// old: not on every visit, which would hold up the show you open next.
let planAt = 0;
async function loadPlan() {
  if (!state.user) return;
  if (document.getElementById('today-plan')?.dataset.ids !== undefined && Date.now() - planAt < CACHE_TTL_MS) return;
  const paint = (r) => {
    const el = document.getElementById('today-plan');
    if (!el || !r?.MediaListCollection) return;
    planAt = Date.now();
    const seen = new Set();   // a show can be on a custom list as well
    const list = (r.MediaListCollection.lists || []).flatMap((l) => l.entries || [])
      .filter((e) => e?.media && e.status !== null && !seen.has(e.media.id) && seen.add(e.media.id) && (recentListEdit(e.media.id)?.status || 'PLANNING') === 'PLANNING' && airedCount(e.media) > 0).slice(0, 12);
    el.hidden = !list.length;
    const html = list.length ? `<div class="section-header"><h2 class="section-title">Start from your plans</h2><button class="section-link" type="button" data-plans>See all</button></div>
      <div class="carousel">${list.map((e) => renderCard({ ...e.media, mediaListEntry: undefined })).join('')}</div>` : '';
    const ids = list.map((e) => e.media.id).join();
    if (el.dataset.ids === ids && el.querySelectorAll('.card').length === list.length) return;   // stays where you scrolled it
    el.dataset.ids = ids;
    el.innerHTML = html;
  };
  paint(await anilist(PLANNING_QUERY, { userId: state.user.id, status: 'PLANNING' }, { priority: 'low', onFresh: paint }));
}

// ---- signed out ----
async function paintWelcome(body) {
  setTodayAmbient(null);
  if (body.dataset.state === 'guest') return;
  body.dataset.state = 'guest';
  body.innerHTML = `<div class="welcome">
    <div class="welcome-art" aria-hidden="true"></div>
    <h2>Never lose your place in an anime again</h2>
    <p>AniLog shows the next episode of everything you’re watching and logs it in one tap. It works with your AniList account.</p>
    <button type="button" class="btn-primary" data-signin>Sign in with AniList</button>
    <button type="button" class="btn-secondary" data-go="search">Look around first</button>
  </div>`;
  // Discover's own trending request, so opening Discover next costs nothing.
  const g = SEARCH_ROW_GROUPS[0];
  const data = await anilist(g.query, g.vars, { priority: 'low' });
  const art = body.querySelector('.welcome-art');
  if (art) art.innerHTML = (data?.trending?.media || []).slice(0, 9).map((m) => coverImg(m?.coverImage?.large)).join('');
}

function wireToday() {
  document.getElementById('tab-today').addEventListener('click', (e) => {
    const t = e.target.closest('button, .card');
    if (!t) return;
    const d = t.dataset;
    const find = (id) => deck.find((x) => x.media.id === safeId(id));
    if (d.log) { const en = find(d.log); if (en) logEpisode(en); }
    else if (d.edit) { const en = find(d.edit); if (en) openListEditSheet(en.media, en); }
    else if (d.open) openMedia(d.open);
    else if (d.queue) {
      const i = deck.findIndex((x) => x.media.id === safeId(d.queue));
      const el = document.querySelector('#today-body .deck');
      const c = el?.children[i];
      if (c) el.scrollTo({ left: c.offsetLeft - el.children[0].offsetLeft, behavior: scrollBehavior() });
    } else if (d.rate) rateFromDeck(t);
    else if (d.go) switchTab(d.go);
    else if ('signin' in d) signIn();
    else if ('week' in d) { state.seasonalView = 'schedule'; savePrefs(); switchTab('seasonal'); }
    else if ('plans' in d) pickLibraryList('PLANNING');
  });
  // A write made anywhere else: the edit sheet, the show page, a queued one
  // syncing. A card in the deck is redrawn where it is.
  window.addEventListener('anilog-list-entry', (e) => {
    const { mediaId, entry } = e.detail || {};
    if (!mediaId) return;
    if (entry?.status === 'PLANNING') planAt = 0;
    // Started, or taken off the list: it leaves the plans.
    if (entry?.status !== 'PLANNING') {
      document.querySelector(`#today-plan .card[data-media-id="${safeId(mediaId)}"]`)?.remove();
      const plan = document.getElementById('today-plan');
      if (plan && !plan.querySelector('.card')) plan.hidden = true;
    }
    if (_swipes.has(mediaId)) return;
    const held = deck.find((x) => x.media.id === mediaId);
    if (held && entry && (WATCHING_STATUSES.includes(entry.status) || entry.status === 'COMPLETED')) {
      ['progress', 'status', 'score'].forEach((k) => { if (entry[k] !== undefined) held[k] = entry[k]; });
      repaintDeckCard(held);
    } else {
      deck = deck.filter((x) => x.media.id !== mediaId);
      if (state.user && state.activeTab === 'today') loadToday();
    }
  });
  // Episodes go out while the app is open: count again on coming back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.activeTab === 'today' && state.user) loadToday();
  });
}

async function rateFromDeck(btn) {
  const held = deck.find((x) => x.media.id === safeId(btn.closest('[data-media-id]').dataset.mediaId));
  if (!held) return;
  const n = parseInt(btn.dataset.rate, 10);
  const before = held.score;
  held.score = n;
  repaintDeckCard(held);
  // scoreRaw: see saveScore.
  const res = await mutateList(`mutation ($mediaId: Int, $scoreRaw: Int) {
    SaveMediaListEntry(mediaId: $mediaId, scoreRaw: $scoreRaw) { id score(format: POINT_10) status progress }
  }`, { mediaId: held.media.id, scoreRaw: n * 10 });
  if (res.queued) showToast(res.message || 'Saved offline — will sync when you reconnect');
  else if (!res.data?.SaveMediaListEntry) { held.score = before; repaintDeckCard(held); showToast("Couldn't save your score — try again"); }
}

// ============ SHOW PAGE: EPISODES ============
// Every episode as a number to tap. Tapping one marks everything up to it,
// which is how you catch a show up after a binge; tapping the last one you
// watched takes it back.
//
// A long show comes a hundred at a time, with a row of ranges to move between
// them; it opens on the one you're in.
const EP_BLOCK = 100;
const EP_WHOLE = 150;   // up to this many, all of them at once
function episodeStripHtml(m, block) {
  const at = m.mediaListEntry?.progress || 0;
  const aired = Math.max(airedCount(m), at);   // whatever you've watched is out
  const total = Math.max(m.episodes || 0, aired);
  if (!total || total === 1) return '';
  const blocks = total > EP_WHOLE ? Math.ceil(total / EP_BLOCK) : 1;
  const cur = Math.max(0, Math.min(blocks - 1, block ?? Math.floor(at / EP_BLOCK)));
  const from = cur * EP_BLOCK + 1;
  const to = blocks === 1 ? total : Math.min(total, from + EP_BLOCK - 1);
  const cells = [];
  for (let n = from; n <= to; n++) {
    const cls = n <= at ? 'is-seen' : n > aired ? 'is-later' : n === at + 1 ? 'is-next' : '';
    cells.push(`<button type="button" class="ep ${cls}" data-ep="${n}"${n > aired ? ' disabled' : ''} aria-label="Episode ${n}${
      n <= at ? ', watched' : n > aired ? ', not out yet' : ''}">${n}</button>`);
  }
  return `<div class="eps"><div class="eps-head"><h3>Episodes</h3><span>${at ? `${at}${m.episodes ? ` of ${m.episodes}` : ''} watched` : `${aired} out`}</span></div>
    ${blocks > 1 ? `<div class="eps-ranges" role="group" aria-label="Episode range">${Array.from({ length: blocks }, (_, i) =>
      `<button type="button" class="ep-range" data-block="${i}" aria-pressed="${i === cur}">${i * EP_BLOCK + 1}–${Math.min(total, (i + 1) * EP_BLOCK)}</button>`).join('')}</div>` : ''}
    <div class="eps-row" data-at="${at}">${cells.join('')}</div></div>`;
}
function centreEpisodes(root) {
  root.querySelectorAll('.eps-row').forEach((row) => {
    const at = +row.dataset.at;
    const c = row.querySelector('.is-next') || row.querySelector(`[data-ep="${at}"]`);
    if (c) row.scrollLeft = c.offsetLeft - row.clientWidth / 2 + c.offsetWidth / 2;
  });
  root.querySelectorAll('.eps-ranges').forEach((row) => {
    const c = row.querySelector('[aria-pressed="true"]');
    if (c) row.scrollLeft = c.offsetLeft - row.clientWidth / 2 + c.offsetWidth / 2;
  });
}
function wireEpisodeStrip() {
  const overlay = document.getElementById('detail-overlay');
  // Heads are redrawn whole after every write: bring the new strip to where
  // you are.
  new MutationObserver((ms) => {
    if (ms.some((x) => [...x.addedNodes].some((n) => n.nodeType === 1 && (n.matches('.detail-top') || n.querySelector?.('.eps-row'))))) centreEpisodes(overlay);
  }).observe(overlay, { childList: true, subtree: true });
  overlay.addEventListener('click', async (e) => {
    const range = e.target.closest('.ep-range');
    if (range) {
      const show = detailMediaOf(range);
      const tmp = document.createElement('div');
      tmp.innerHTML = show ? episodeStripHtml(show, +range.dataset.block) : '';
      if (!tmp.firstElementChild) return;
      const block = range.dataset.block;
      const eps = tmp.firstElementChild;
      range.closest('.eps').replaceWith(eps);
      centreEpisodes(eps);
      eps.querySelector(`[data-block="${block}"]`)?.focus({ preventScroll: true });
      return;
    }
    const b = e.target.closest('.ep');
    if (!b) return;
    if (!state.user) return openSignInModal();
    const m = detailMediaOf(b) || await detailLoaded(b.closest('.overlay-body'));
    if (!m) return;
    const entry = m.mediaListEntry;
    const at = entry?.progress || 0;
    const n = parseInt(b.dataset.ep, 10);
    await setEpisode(m, entry, n === at ? n - 1 : n);
  });
}
// The numbers are up before the show itself has loaded, and a tap on one waits
// for it: until then the app can't tell watching from rewatching.
async function detailLoaded(body) {
  const req = detailReqOf.get(body);
  for (let i = 0; i < 150; i++) {
    await new Promise((done) => setTimeout(done, 100));
    if (detailReqOf.get(body) !== req) return null;   // another show by now
    if (detailPageMedia.get(body)) return detailPageMedia.get(body);
  }
  return null;
}
const settingEpisode = new Set();   // shows with a save on its way
async function setEpisode(m, entry, n) {
  if (settingEpisode.has(m.id)) return;
  settingEpisode.add(m.id);
  clearLogToasts();
  const before = entry ? { progress: entry.progress || 0, status: entry.status } : null;
  // Tapping an episode of a finished show, or one you only planned, is
  // watching it.
  const from = !entry || entry.status === 'PLANNING' || (entry.status === 'COMPLETED' && n < (m.episodes || 0)) ? 'CURRENT' : entry.status;
  const status = autoListStatus(from, n, m.episodes || 0);
  // Only this show's page: another may be open by the time a save fails.
  const paint = (to) => document.querySelectorAll('#detail-body .ep').forEach((el) => {
    if (detailMediaOf(el)?.id === m.id) el.classList.toggle('is-seen', +el.dataset.ep <= to);
  });
  paint(n);
  const vars = { mediaId: m.id, progress: n };
  if (status !== entry?.status) vars.status = status;
  try {
    const res = await saveListEntry(vars);
    if (!res.queued && !res.data?.SaveMediaListEntry) {
      paint(before?.progress || 0);
      showToast("Couldn't save — try again");
      return;
    }
    if (res.queued) { showToast(res.message); return; }
    const said = status === 'COMPLETED' ? 'Marked Completed' : !before ? 'Added to Watching' : n > before.progress ? `Watched up to episode ${n}` : `Back to episode ${n}`;
    if (before) showLogToast(said, () => undoEntry(m.id, before));
    else showToast(said);
  } finally { settingEpisode.delete(m.id); }
}

// ============ SHOW PAGE: THE REST ============
// The next episode, said by its number. Only while it's out: with a countdown
// showing, the one after the last aired can't have been watched. (The edit
// sheet still takes any number.)
function newDetailPlus(m, room) {
  if (!room) return '';
  const next = (m.mediaListEntry?.progress || 0) + 1;
  const known = m.status === 'NOT_YET_RELEASED' || Number.isFinite(m.nextAiringEpisode?.episode) || m.episodes;
  if (known && next > airedCount(m)) return '';
  return `<button class="btn-secondary detail-plus" id="detail-plus-btn" type="button" aria-label="Mark episode ${next} watched">${NEW_ICON(ICON_CHECK, 18, 2.8)}Ep ${next}</button>`;
}

// Genres, then only what the top of the page doesn't already say.
function newDetailFacts(m) {
  const genres = (m.genres || []).map((g) => `<button type="button" class="genre-pill btn-bare" data-genre="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join('');
  const date = (d) => {
    if (!d?.year) return '';
    if (!d.month) return String(safeId(d.year));
    return new Date(d.year, d.month - 1, d.day || 1).toLocaleDateString(APP_LOCALE,
      { year: 'numeric', month: 'short', ...(d.day ? { day: 'numeric' } : {}) });
  };
  const start = date(m.startDate), end = date(m.endDate);
  const row = (k, v) => (v ? `<div class="detail-prop"><span class="detail-prop-key">${k}</span><span class="detail-prop-val">${escapeHtml(v)}</span></div>` : '');
  const facts = [
    row('Length', Number(m.duration) > 0 ? `${safeId(m.duration)} min${m.episodes === 1 ? '' : ' an episode'}` : ''),
    start === end ? row(m.status === 'NOT_YET_RELEASED' ? 'Starts' : 'Released', start)
      : row(m.status === 'NOT_YET_RELEASED' ? 'Starts' : 'Started', start) + row(m.status === 'FINISHED' || m.status === 'CANCELLED' ? 'Ended' : 'Ends', end),
  ].join('');
  if (!genres && !facts) return '';
  return `<div class="detail-section detail-info">${genres ? `<div class="detail-prop-tags">${genres}</div>` : ''}${facts ? `<div class="detail-props">${facts}</div>` : ''}</div>`;
}

// Under a friend's name: their score, or how far they are.
function friendNote(e, status) {
  const said = e.score > 0 ? `★ ${e.score}` : WATCHING_STATUSES.includes(e.status) && e.progress > 0 ? `Ep ${e.progress}` : status || '';
  return said ? `<span class="friend-avatar-note">${escapeHtml(String(said))}</span>` : '';
}

// ============ DISCOVER ============
// What tells two results with the same name apart.
function cardKind(m) {
  const fmt = m.format && m.format !== 'TV' ? FORMAT_OPTIONS.find((o) => o.value === m.format)?.label : '';
  return escapeHtml([fmt, safeId(m.seasonYear) || ''].filter(Boolean).join(' '));
}

// ============ AIRING ============
// The week as a week: seven days across, the empty ones there but quiet.
function weekRailHtml(days, byDay) {
  let first = true;
  return days.map((d, i) => {
    const n = byDay[i].length;
    const date = new Date(d.from * 1000).getDate();
    const inner = `<span>${escapeHtml(d.chip)}</span><strong>${date}</strong><i aria-hidden="true">${n || ''}</i>`;
    if (!n) return `<div class="day-cell is-empty" aria-hidden="true">${inner}</div>`;
    const on = first;
    first = false;
    return `<button type="button" class="day-cell day-chip${on ? ' active' : ''}" data-day="${i}"${on ? ' aria-current="true"' : ''}
      aria-label="${escapeHtml(d.title)}, ${n} ${n === 1 ? 'episode' : 'episodes'}">${inner}</button>`;
  }).join('');
}

// Airing in the next few hours: how long that is.
function soonLabel(at) {
  const mins = Math.round((at * 1000 - Date.now()) / 60000);
  if (mins < 1 || mins > 12 * 60) return '';
  const h = Math.floor(mins / 60);
  return `<span>in ${h ? `${h}h` : ''}${h && mins % 60 ? ' ' : ''}${mins % 60 ? `${mins % 60}m` : ''}</span>`;
}

// ============ YOU, AND OTHER PEOPLE ============
let youColor = null;
function lightYou(m) {
  youColor = m?.coverImage?.color;
  lightTab('profile', '--you-room', ambientColor(youColor));
}
// The light is mixed for the theme, so a new theme mixes it again.
if (UI_NEW) {
  new MutationObserver(() => { if (youColor) lightYou({ coverImage: { color: youColor } }); })
    .observe(document.documentElement, { attributeFilter: ['data-theme'] });
}
// A status in the statistics opens that list: yours in Library, theirs here.
function legendButton(r) {
  return `<button type="button" class="stat-legend-row" data-list-status="${r.st}">
      <i class="stat-dot" data-status="${r.st}"></i><span>${escapeHtml(listStatusLabel(r.st))}</span><strong>${formatNum(r.count)}</strong>
    </button>`;
}
// Someone else's page is their list; their numbers are the other side of it.
function dressUserPage(body) {
  body.dataset.show = 'list';
  body.querySelector('#user-hero').insertAdjacentHTML('afterend', `<div class="you-switch"><div class="seg" role="group" aria-label="Show">
    <button class="seg-btn active" type="button" data-user-show="list" aria-pressed="true">List</button>
    <button class="seg-btn" type="button" data-user-show="stats" aria-pressed="false">Statistics</button></div></div>`);
}
function showUserSide(body, side) {
  body.dataset.show = side;
  syncSegButtons(body.querySelectorAll('[data-user-show]'), (b) => b.dataset.userShow === side);
}
if (UI_NEW) {
  document.addEventListener('click', (e) => {
    const side = e.target.closest('[data-user-show]');
    if (side) return showUserSide(side.closest('.overlay-body'), side.dataset.userShow);
    const st = e.target.closest('[data-list-status]');
    if (!st) return;
    const theirs = st.closest('#user-overlay .overlay-body');
    if (theirs) {
      userProfileState.status = st.dataset.listStatus;
      renderUserListTitle();
      loadUserList();
      showUserSide(theirs, 'list');
      theirs.scrollTop = 0;
      return;
    }
    pickLibraryList(st.dataset.listStatus);
  });
}

// ============ NOTIFICATIONS ============
// "Episode 8 is out" under the show's name: the name is what you scan for.
function airedNotifText(n) {
  if ((n.__typename || n.type) !== 'AiringNotification' || !n.media) return '';
  return `<strong>${escapeHtml(pickTitle(n.media.title) || 'Unknown')}</strong><span class="notif-sub">Episode ${safeId(n.episode)} is out</span>`;
}
function dayGroups() {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const back = (days) => { const d = new Date(midnight); d.setDate(d.getDate() - days); return d.getTime() / 1000; };
  return [['Today', back(0)], ['Yesterday', back(1)], ['This week', back(6)], ['Earlier', -Infinity]].map(([name, from]) => ({ name, from, rows: '' }));
}
function notifDaysHtml(items) {
  const groups = dayGroups();
  items.forEach((n, i) => { groups.find((g) => (n.createdAt || 0) >= g.from).rows += renderNotifRow(n, i); });
  return groups.filter((g) => g.rows).map((g) => `<section class="notif-day"><h3 class="section-title">${g.name}</h3><div class="notif-list">${g.rows}</div></section>`).join('');
}

// ============ FRIENDS ============
// The show leads, as everywhere else: its cover with their face on it, its
// name, then what they did. A post has no show, so there the face leads.
// The parts come from renderActivity, which also draws the single post's page.
function activityRowHtml(act, a) {
  const id = safeId(act.id);
  const face = `<button type="button" class="activity-avatar user-tap btn-bare" ${a.userAttrs} aria-label="${escapeHtml(a.name)}"><span>${coverImg(a.avatar)}</span></button>`;
  const icon = (d, on) => NEW_ICON(d, 20, 1.9).replace('fill="none"', `fill="${on ? 'currentColor' : 'none'}"`);
  return `
    <div class="activity-card${a.thumb ? ' has-show' : ''}" data-activity-id="${id}" data-at="${safeId(act.createdAt)}">
      <div class="act-art">${a.thumb}${face}</div>
      <div class="activity-body">
        <div class="activity-meta-row">
          <button type="button" class="activity-user user-tap btn-bare" ${a.userAttrs}>${escapeHtml(a.name)}</button>
          <span class="activity-time">${a.time}</span>
        </div>
        ${a.isText ? a.contentInner : activityLineHtml(act)}
      </div>
      <div class="activity-footer">
        <button type="button" class="activity-action-btn like-btn${a.liked ? ' liked' : ''}" data-activity-id="${id}" data-count="${a.likes}" aria-pressed="${a.liked}" aria-label="${likeLabel(a.likes)}">
          ${icon(HEART_PATH, a.liked)}<span class="like-count">${formatNum(a.likes)}</span></button>
        <button type="button" class="activity-action-btn reply-toggle" data-activity-id="${id}" data-count="${a.replies}" aria-expanded="${a.full}" aria-label="${repliesLabel(a.replies)}">
          ${icon(REPLY_PATH)}<span class="reply-count">${formatNum(a.replies)}</span></button>
      </div>
      <div class="activity-replies${a.full ? ' open' : ''}" data-activity-id="${id}"${a.replyData}>
        ${a.replyList}
        <form class="activity-reply-form" data-activity-id="${id}">
          <input class="activity-reply-input" type="text" placeholder="Reply to ${escapeHtml(a.name)}" aria-label="Reply" maxlength="500" enterkeyhint="send" autocomplete="off" />
          <button class="activity-reply-send" type="submit" aria-label="Send">${NEW_ICON('<path d="M12 19V5M6 11l6-6 6 6"/>', 20, 2.4)}</button>
        </form>
      </div>
    </div>`;
}
// Read aloud it's a sentence ("Watched episode 7 of Frieren"); drawn, the name
// is on top.
function activityLineHtml(act) {
  const of = /(episode|chapter)$/i.test(act.status || '') && act.progress ? ' of ' : ' ';
  return `<div class="activity-content"><span>${activityActionText(act)}<span class="sr-only">${of}</span></span>${
    act.media ? `<strong>${escapeHtml(pickTitle(act.media.title) || 'Unknown')}</strong>` : ''}</div>`;
}
// Pages are appended as you scroll, so the headings are put between rows that
// are already there.
function markFeedDays(feed) {
  const groups = dayGroups();
  let last = '';
  [...feed.children].forEach((el) => {
    if (el.matches('.act-day')) { last = el.textContent; return; }
    if (!el.matches('.activity-card[data-at]')) return;
    const name = groups.find((g) => +el.dataset.at >= g.from).name;
    if (name === last) return;
    last = name;
    el.insertAdjacentHTML('beforebegin', `<h2 class="section-title act-day">${name}</h2>`);
  });
}

// ============ SEARCH ============
// Ways in when you don't have a name in mind: each is a set of filters.
function searchIdeas() {
  return [
    { label: 'Airing now', f: { status: 'RELEASING' } },
    { label: 'Coming soon', f: { status: 'NOT_YET_RELEASED' } },
    { label: 'Movies', f: { formats: ['MOVIE'] } },
    { label: 'Scored 80+', f: { minScore: 80 } },
    { label: `New in ${state.seasonYear}`, f: { year: state.seasonYear } },
    { label: 'Trending', f: { sort: 'TRENDING_DESC' } },
  ];
}
function wireSearch() {
  const $ = (id) => document.getElementById(id);
  const tab = $('tab-search');
  $('search-input').addEventListener('focus', () => {
    if (tab.classList.contains('is-searching')) return;
    tab.classList.add('is-searching');
    if (!$('search-results').classList.contains('visible')) $('content').scrollTop = 0;
  });
  $('search-back').addEventListener('click', leaveSearch);
  tab.querySelector('.idea-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-idea]');
    if (!b) return;
    Object.assign(searchFilters, blankFilters(), searchIdeas()[+b.dataset.idea].f);
    tab.classList.remove('is-searching');
    applyFilters();
  });
  $('result-sort').addEventListener('click', () => openSortModal(searchFilters.sort, (v) => {
    if (v === searchFilters.sort) return;
    searchFilters.sort = v;
    applyFilters();
  }, 'Sort by'));
  $('filter-sheet').addEventListener('focusin', (e) => {
    // The keyboard takes half the screen: the tags go to the top of the rest.
    if (e.target.id === 'filter-tag-search') e.target.closest('.filter-section').scrollIntoView({ block: 'start' });
  });
}
// Out of searching, back to Discover (or to what your filters show). Back does
// this before it leaves the page.
function leaveSearch() {
  const tab = document.getElementById('tab-search');
  if (state.activeTab !== 'search' || !(tab.classList.contains('is-searching') || searchInput.value)) return false;
  tab.classList.remove('is-searching');
  searchInput.value = '';
  searchClear.classList.remove('visible');
  searchInput.blur();
  applyFilters();
  return true;
}
// The line over the results: how many, and in what order.
function paintResultSort(total) {
  const b = document.getElementById('result-sort');
  b.closest('.filter-bar').hidden = !searchResults.classList.contains('visible');
  b.hidden = total === 0;
  if (total === 0) document.getElementById('filter-result-count').textContent = '';
  const label = labelForSort(searchFilters.sort);
  b.innerHTML = `${escapeHtml(label)}${NEW_ICON('<path d="M6 9l6 6 6-6"/>', 16, 2.2)}`;
  b.setAttribute('aria-label', `Sort: ${label}`);
}
function noResultsText() {
  const narrowed = filterCount() - (searchFilters.sort !== DEFAULT_SEARCH_SORT ? 1 : 0) > 0;
  if (!searchQuery) return 'Nothing matches these filters.';
  return narrowed ? `Nothing called “${searchQuery}” matches these filters.`
    : `Nothing called “${searchQuery}”. Check the spelling, or try its Japanese title.`;
}
// The sheet in the order you narrow things down; years run sideways.
const FILTER_ORDER = ['genres', 'formats', 'status', 'season', 'year', 'minScore', 'sort', 'tags'];
function dressFilterSheet(sheet) {
  FILTER_ORDER.forEach((k) => sheet.append(sheet.querySelector(`[data-section="${k}"]`)));
  sheet.scrollTop = 0;
  const years = sheet.querySelector('[data-section="year"] .filter-chips');
  const on = years.querySelector('.active');
  if (on) years.scrollLeft = on.offsetLeft - years.clientWidth / 2 + on.offsetWidth / 2;
}

// ============ SHEETS ============
// What an order means, beside its name.
const SORT_HINTS = {
  POPULARITY_DESC: 'Most members first', SCORE_DESC: 'Highest average first',
  TRENDING_DESC: 'Most active now', START_DATE_DESC: 'Latest release first',
  MEDIA_AVERAGE_SCORE_DESC: 'Highest average first', MEDIA_TITLE_ROMAJI: 'A to Z',
  PROGRESS_DESC: 'Most episodes first', UPDATED_TIME_DESC: 'Latest change first',
  STARTED_ON_DESC: 'Latest start first', MEDIA_POPULARITY_DESC: 'Most members first',
  ADDED_TIME_DESC: 'Latest addition first',
};
function sortHintHtml(value) {
  const hint = SORT_HINTS[value];
  return hint ? `<span class="sort-option-hint">${hint}</span>` : '';
}
// Trying accents on: the whole app behind the sheet changes with each tap, and
// so do the name and the button in it.
function paintAccentSheet() {
  const on = findAccent(state.themeId, false);
  document.getElementById('accent-name').textContent = on?.name || '';
  document.querySelectorAll('#theme-list .theme-option').forEach((b) => {
    const is = b.dataset.themeId === on?.id;
    b.classList.toggle('active', is);
    b.setAttribute('aria-pressed', String(is));
  });
}
// A 9.5 set on AniList's own site reads as 9.5, with no button lit, until one
// is tapped.
let scorePicked = false;
function paintEditScore() {
  const was = editingEntry?.score || 0;
  const part = !scorePicked && was % 1 !== 0;
  if (part) document.getElementById('list-edit-score').textContent = was;
  syncSegButtons(document.querySelectorAll('#edit-score [data-score]'), (b) => !part && +b.dataset.score === editingScore);
}

// ============ PAGES THAT LIST SHOWS ============
// Lit like Home and the show page, by the first cover on them.
function lightPage(id, color) {
  const el = document.getElementById(id);
  const to = color ? ambientColor(color) : 'var(--bg)';
  if (el && el.style.getPropertyValue('--ambient') !== to) el.style.setProperty('--ambient', to);
}
function markScrolled(body) {
  const past = body.scrollTop > 90;
  const page = body.closest('.overlay');
  if (page.classList.contains('is-scrolled') !== past) page.classList.toggle('is-scrolled', past);
}
if (UI_NEW) {
  ['category-overlay', 'genre-overlay', 'studio-overlay', 'character-overlay', 'staff-overlay', 'user-overlay'].forEach((id) => {
    const el = document.getElementById(id);
    new MutationObserver(() => {
      markScrolled(el.querySelector('.overlay-body'));
      const art = el.querySelector('[data-tint], .card[data-media-id] .card-image, .va-role-cover, .list-row-cover[style]');
      const hex = /#[0-9a-f]{6}\b/i.exec(art?.dataset.tint || art?.getAttribute('style') || '')?.[0];
      if (hex || !el.querySelector('.skeleton')) lightPage(id, hex);
    }).observe(el, { childList: true, subtree: true });
  });
  // The name is in the page, large; the header takes it over once it's gone.
  document.addEventListener('scroll', (e) => {
    if (e.target.classList?.contains('overlay-body')) markScrolled(e.target);
  }, { capture: true, passive: true });
}
