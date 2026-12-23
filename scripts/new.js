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
  return UI_NEW && t === 'home' ? 'today' : t;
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
      <div id="today-body"></div>
    </section>`);
  document.querySelector('#tab-today .list-bar').appendChild($('notif-bell'));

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

  // Airing: this week first, the season beside it.
  const seg = $('seasonal-view-seg');
  const week = seg.querySelector('[data-sview="schedule"]');
  week.textContent = 'This week';
  seg.querySelector('[data-sview="grid"]').textContent = 'Season';
  seg.prepend(week);

  // You: Profile and Friends are two sides of one place.
  document.querySelector('#tab-profile .list-bar-title').textContent = 'You';
  document.querySelector('#tab-social .list-bar-title').textContent = 'You';
  [['tab-profile', 'profile'], ['tab-social', 'social']].forEach(([id, on]) => {
    html(document.querySelector(`#${id} .list-bar`), 'afterend', `
      <div class="you-switch"><div class="seg" role="group" aria-label="You">
        ${[['profile', 'Profile'], ['social', 'Friends']].map(([t, l]) => `<button class="seg-btn${t === on ? ' active' : ''}" type="button" data-you="${t}" aria-pressed="${t === on}">${l}</button>`).join('')}
      </div></div>`);
  });

  // Settings: names that match, and nothing that only Classic uses.
  const land = $('landing-seg');
  land.querySelector('[data-landing="home"]').textContent = 'Home';
  land.querySelector('[data-landing="search"]').textContent = 'Discover';
  land.querySelector('[data-landing="seasonal"]').textContent = 'Airing';
  const styleGroup = $('list-style-seg').closest('.settings-group');
  styleGroup.hidden = true;
  if (styleGroup.previousElementSibling?.matches('.section-header')) styleGroup.previousElementSibling.hidden = true;

  // ---- one-time wiring ----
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
    state.listStatus = b.dataset.status;
    savePrefs();
    $('lib-find').value = '';
    renderListTitle();
    if (state.user) loadMyList();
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
function paintLibraryRail() {
  const rail = document.getElementById('lib-rail');
  if (!rail) return;
  const focused = rail.contains(document.activeElement);
  const left = rail.scrollLeft;
  rail.innerHTML = LIST_STATUS_OPTIONS.map((o) => {
    const on = o.value === state.listStatus;
    const n = listCounts ? (listCounts[o.value] || 0) : null;
    return `<button type="button" class="chip${on ? ' active' : ''}" data-status="${o.value}" aria-pressed="${on}">${escapeHtml(o.label)}${
      n === null ? '' : `<span class="chip-n">${formatNum(n)}</span>`}</button>`;
  }).join('');
  rail.scrollLeft = left;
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
      : started ? `<span>${p.progress} of ${p.total || '?'}</span>`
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
async function logEpisode(entry) {
  const mid = entry.media.id;
  const ep = (_swipes.get(mid)?.cur.progress ?? entry.progress ?? 0) + 1;
  const finishing = autoListStatus(entry.status, ep, entry.media.episodes || 0) === 'COMPLETED';
  const saving = bumpProgress(entry, +1);
  paintLogged(entry);
  // One of these at a time: a run of taps shouldn't stack them up.
  document.querySelectorAll('#toast-stack .toast.is-log').forEach((t) => t.remove());
  if (!finishing) {
    showToast(`Episode ${ep} watched`, { actionLabel: 'Undo', onAction: () => { bumpProgress(entry, -1).then(() => paintLogged(entry)); paintLogged(entry); } });
    document.getElementById('toast-stack').lastElementChild?.classList.add('is-log');
  }
  await saving;
  paintLogged(entry);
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
  const light = state.theme === 'light';
  const out = light ? c.map((v) => 255 - (255 - v) * 0.34) : c.map((v) => v * Math.min(1, 78 / lum));
  return `rgb(${out.map((v) => Math.round(Math.max(0, Math.min(255, v)))).join(', ')})`;
}
function setTodayAmbient(entry) {
  // On the root: the strip under the status bar takes it too.
  const root = document.documentElement.style;
  if (entry) root.setProperty('--room', ambientColor(entry.media.coverImage?.color));
  else root.removeProperty('--room');
}

// "Today", "Tomorrow", "Friday" for anything in the next week.
function dayName(at) {
  const day = scheduleWindow().findIndex((d) => at >= d.from && at < d.to);
  if (day === 0) return 'Today';
  if (day === 1) return 'Tomorrow';
  const d = new Date(at * 1000);
  return day > 1 ? d.toLocaleDateString(APP_LOCALE, { weekday: 'long' })
    : d.toLocaleDateString(APP_LOCALE, { month: 'short', day: 'numeric' });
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

  body.dataset.state = 'ready';
  const scroll = body.querySelector('.deck')?.scrollLeft || 0;
  const plan = document.getElementById('today-plan');
  body.innerHTML = `
    ${deck.length ? deckHtml() : caughtUpHtml()}
    <div id="today-coming">${comingHtml()}</div>
    <div class="section" id="today-plan" hidden></div>`;
  if (plan) document.getElementById('today-plan').replaceWith(plan);
  const el = body.querySelector('.deck');
  if (el) { el.scrollLeft = scroll; el.addEventListener('scroll', onDeckScroll, { passive: true }); }
  deckAt = -1;
  syncDeck();
  if (!deck.length) setTodayAmbient(nextUp()[0] || null);
  if (!plan) loadPlan();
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
    action = '';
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
async function loadPlan() {
  if (!state.user) return;
  const paint = (r) => {
    const el = document.getElementById('today-plan');
    if (!el || !r?.MediaListCollection) return;
    const list = (r.MediaListCollection.lists || []).flatMap((l) => l.entries || [])
      .filter((e) => e?.media && (recentListEdit(e.media.id)?.status || 'PLANNING') === 'PLANNING' && airedCount(e.media) > 0).slice(0, 12);
    el.hidden = !list.length;
    el.innerHTML = list.length ? `<div class="section-header"><h2 class="section-title">Start from your plans</h2><button class="section-link" type="button" data-plans>See all</button></div>
      <div class="carousel">${list.map((e) => renderCard({ ...e.media, mediaListEntry: null })).join('')}</div>` : '';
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
    else if ('plans' in d) { state.listStatus = 'PLANNING'; savePrefs(); renderListTitle(); switchTab('home'); }
  });
  // A write made anywhere else: the edit sheet, the show page, a queued one
  // syncing. A card in the deck is redrawn where it is.
  window.addEventListener('anilog-list-entry', (e) => {
    const { mediaId, entry } = e.detail || {};
    if (!mediaId) return;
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
const EP_WINDOW = 40;   // either side of where you are, for the thousand-episode shows
function episodeStripHtml(m) {
  const aired = airedCount(m);
  const total = Math.max(m.episodes || 0, aired);
  if (!total || total === 1) return '';
  const at = m.mediaListEntry?.progress || 0;
  const from = Math.max(1, at - EP_WINDOW);
  const to = Math.min(total, at + EP_WINDOW);
  const cells = [];
  for (let n = from; n <= to; n++) {
    const cls = n <= at ? 'is-seen' : n > aired ? 'is-later' : n === at + 1 ? 'is-next' : '';
    cells.push(`<button type="button" class="ep ${cls}" data-ep="${n}"${n > aired ? ' disabled' : ''} aria-label="Episode ${n}${
      n <= at ? ', watched' : n > aired ? ', not out yet' : ''}">${n}</button>`);
  }
  return `<div class="eps"><div class="eps-head"><h3>Episodes</h3><span>${at ? `${at} of ${m.episodes || '?'} watched` : `${aired} out`}</span></div>
    <div class="eps-row" data-at="${at}">${cells.join('')}</div></div>`;
}
function centreEpisodes(root) {
  root.querySelectorAll('.eps-row').forEach((row) => {
    const c = row.querySelector('.is-next') || [...row.querySelectorAll('.is-seen')].pop();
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
    const b = e.target.closest('.ep');
    if (!b) return;
    if (!state.user) return openSignInModal();
    const m = detailMediaOf(b);
    if (!m) return;
    const entry = m.mediaListEntry;
    const at = entry?.progress || 0;
    const n = parseInt(b.dataset.ep, 10);
    await setEpisode(m, entry, n === at ? n - 1 : n);
  });
}
let settingEpisode = false;
async function setEpisode(m, entry, n) {
  if (settingEpisode) return;
  settingEpisode = true;
  const before = entry ? { progress: entry.progress || 0, status: entry.status } : null;
  // Tapping an episode of a finished show, or one you only planned, is
  // watching it.
  const from = !entry || entry.status === 'PLANNING' || (entry.status === 'COMPLETED' && n < (m.episodes || 0)) ? 'CURRENT' : entry.status;
  const status = autoListStatus(from, n, m.episodes || 0);
  document.querySelectorAll('#detail-body .ep').forEach((el) => el.classList.toggle('is-seen', +el.dataset.ep <= n));
  const vars = { mediaId: m.id, progress: n };
  if (status !== entry?.status) vars.status = status;
  try {
    const res = await saveListEntry(vars);
    if (!res.queued && !res.data?.SaveMediaListEntry) {
      document.querySelectorAll('#detail-body .ep').forEach((el) => el.classList.toggle('is-seen', +el.dataset.ep <= (before?.progress || 0)));
      showToast("Couldn't save — try again");
      return;
    }
    if (res.queued) { showToast(res.message); return; }
    const said = status === 'COMPLETED' ? 'Marked Completed' : !before ? 'Added to Watching' : n > before.progress ? `Watched up to episode ${n}` : `Back to episode ${n}`;
    showToast(said, before ? { actionLabel: 'Undo', onAction: () => saveListEntry({ mediaId: m.id, ...before }) } : {});
  } finally { settingEpisode = false; }
}
