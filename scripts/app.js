// AniLog — application UI.
// All tabs, overlays, modals, detail views, swipe handling, and boot calls.
// Depends on: config.js (constants), state.js (state, cache, runtime vars),
//             api.js (anilist client, auth), render.js (helpers, renderers).

// ============ TOAST ============
// Lightweight transient banner. showToast('Link copied') or
// showToast('Removed', { actionLabel: 'Undo', onAction: () => restore() }).
function showToast(message, opts = {}) {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const toast = document.createElement('div');
  toast.className = 'toast';
  const msg = document.createElement('span');
  msg.className = 'toast-msg';
  msg.textContent = message;
  toast.appendChild(msg);
  if (opts.actionLabel && typeof opts.onAction === 'function') {
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.textContent = opts.actionLabel;
    btn.addEventListener('click', () => {
      opts.onAction();
      hide();
    });
    toast.appendChild(btn);
  }
  stack.appendChild(toast);
  // Trigger transition on next frame so the in-class actually animates
  requestAnimationFrame(() => toast.classList.add('in'));
  const duration = opts.duration ?? (opts.actionLabel ? 6000 : 2500);
  const hideTimer = setTimeout(hide, duration);
  function hide() {
    clearTimeout(hideTimer);
    toast.classList.remove('in');
    toast.classList.add('out');
    setTimeout(() => toast.remove(), 250);
  }
}
window.showToast = showToast;

// ============ SHARE ============
// Opens the OS native share sheet with the AniList anime URL where available.
// Falls back to copying the URL to the clipboard where there's no Web Share,
// and where the share sheet refuses (anything but the user dismissing it).
function shareMedia(mediaId, title) {
  const url = `https://anilist.co/anime/${safeId(mediaId)}`;
  const label = title || 'this anime';
  const copy = () => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(
        () => showToast('Link copied to clipboard'),
        () => prompt('Copy this link:', url)
      );
      return;
    }
    prompt('Copy this link:', url);
  };
  if (navigator.share) {
    navigator.share({
      title: label,
      text: `Check out ${label} on AniList`,
      url,
    }).catch((e) => { if (e?.name !== 'AbortError') copy(); });
    return;
  }
  copy();
}
window.shareMedia = shareMedia;

// ============ USER PROFILE OVERLAY ============
// Someone else's profile — opened from Social, a show's Friends row, a
// notification, or Profile → Following. Their statistics, then their list,
// and the list works like yours: the same bar (the list's name as a dropdown,
// with counts; sort beside it), drawn in your List Style. Read-only: no swipe
// targets, and their scores say whose they are.
let userProfileState = {
  id: null,
  name: '',
  status: 'CURRENT',
  sort: 'MEDIA_AVERAGE_SCORE_DESC',
  counts: null,
  reqId: 0,
  listReqId: 0,
};

const SORT_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="6" y1="12" x2="18" y2="12"/><line x1="9" y1="18" x2="15" y2="18"/></svg>';
const CARET_ICON = '<svg class="list-title-caret" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

// userName may be missing (a push tapped from a cold start carries only the
// id): the page says "Profile" and their scores say "theirs" until the
// profile request brings the name.
async function openUser(userId, userName) {
  userId = safeId(userId);
  if (!userId) return;
  // A new page above whatever opened it (see PAGE STACK). Before anything
  // below touches #user-body: a new page gets a fresh one.
  if (!openPage('user-overlay', userId)) document.getElementById('user-body').scrollTop = 0;
  userProfileState.id = userId;
  userProfileState.name = userName || '';
  userProfileState.status = 'CURRENT';
  userProfileState.sort = 'MEDIA_AVERAGE_SCORE_DESC';
  userProfileState.counts = null;
  const body = document.getElementById('user-body');
  document.getElementById('user-title').textContent = userName || 'Profile';

  // The list bar goes up straight away; only the hero and stats wait on the
  // profile request, and the list loads alongside it rather than after.
  body.innerHTML = `
    <div class="user-hero" id="user-hero">
      <div class="user-hero-avatar skeleton"></div>
      <div class="user-hero-info">
        <div class="skeleton skel-line-lg"></div>
        <div class="skeleton skel-line-sm"></div>
      </div>
    </div>
    <div id="ustats-section">
      <div class="section-header section-header-spaced"><h3 class="section-title">Statistics</h3></div>
      <div class="settings-group stats-group user-stats" id="ustats-body">${statsSkeleton()}</div>
    </div>
    <div class="list-bar user-list-bar">
      <button class="list-bar-title list-title-btn" id="user-status-btn" type="button" aria-haspopup="dialog">
        <span class="list-title-label" id="user-status-label">${escapeHtml(listStatusLabel(userProfileState.status))}</span>
        <span class="list-title-count" id="user-status-count"></span>
        ${CARET_ICON}
      </button>
      <div class="list-bar-actions">
        <button class="icon-btn" id="user-sort-btn" type="button" aria-label="Sort: ${escapeHtml(listSortLabel(userProfileState.sort))}">${SORT_ICON}</button>
      </div>
    </div>
    <div id="user-list-rows"></div>
  `;

  document.getElementById('user-status-btn').addEventListener('click', () => {
    const c = userProfileState.counts;
    const options = LIST_STATUS_OPTIONS.map((o) => ({ ...o, count: c ? formatNum(c[o.value] || 0) : null }));
    openSortModal(userProfileState.status, (v) => {
      userProfileState.status = v;
      renderUserListTitle();
      loadUserList();
    }, userListTitle('List'), options);
  });
  document.getElementById('user-sort-btn').addEventListener('click', () => {
    openSortModal(userProfileState.sort, (v) => {
      userProfileState.sort = v;
      document.getElementById('user-sort-btn')?.setAttribute('aria-label', `Sort: ${listSortLabel(v)}`);
      loadUserList();
    }, `Sort ${userListTitle('List')}`, LIST_SORT_OPTIONS);
  });
  document.getElementById('ustats-body').addEventListener('click', onStatRowClick);
  if (UI_NEW) dressUserPage(body);

  loadUserProfile();
  loadUserCounts();
  loadUserList();
}

// "haru's List", or just "List" while the name is still unknown.
function userListTitle(what) {
  return userProfileState.name ? `${userProfileState.name}'s ${what}` : what;
}

function renderUserListTitle() {
  const label = document.getElementById('user-status-label');
  const count = document.getElementById('user-status-count');
  if (label) label.textContent = listStatusLabel(userProfileState.status);
  const n = userProfileState.counts?.[userProfileState.status];
  if (count) count.textContent = n === null || n === undefined ? '' : formatNum(n);
}

async function loadUserCounts() {
  const id = userProfileState.id;
  const data = await anilist(LIST_COUNTS_QUERY, { userId: id }, { priority: 'low' });
  // A failed count stays blank rather than reading as zero, as on My List.
  if (userProfileState.id !== id || !data?.MediaListCollection) return;
  userProfileState.counts = countByStatus(data, false);
  renderUserListTitle();
}

// opts.fresh: from a Retry tap — skip the cache, go to the network.
async function loadUserProfile(opts = {}) {
  const myReq = ++userProfileState.reqId;
  const q = `query ($id: Int) {
    User(id: $id) {
      id name
      avatar { large medium }
      mediaListOptions { scoreFormat }
      statistics { anime { ${VIEWER_STATS_FIELDS} } }
    }
  }`;
  const data = await anilist(q, { id: userProfileState.id }, { fresh: !!opts.fresh });
  if (myReq !== userProfileState.reqId) return;
  const u = data?.User;
  const hero = document.getElementById('user-hero');
  const stats = document.getElementById('ustats-body');
  const statsSection = document.getElementById('ustats-section');
  if (!hero || !stats) return;
  if (!u) {
    hero.innerHTML = `<div class="state-panel" role="status">
      <p class="state-panel-text">Couldn't load this profile.</p>
      <button class="retry-btn" type="button">Retry</button></div>`;
    hero.querySelector('.retry-btn')?.addEventListener('click', () => loadUserProfile({ fresh: true }));
    if (statsSection) statsSection.hidden = true;
    return;
  }
  if (u.name && !userProfileState.name) learnUserName(u.name);
  const s = u.statistics?.anime;
  const avatar = u.avatar?.large || u.avatar?.medium || '';
  hero.innerHTML = `
    <div class="user-hero-avatar"${bgImageAttr(avatar)}></div>
    <div class="user-hero-info">
      <div class="user-hero-name">${escapeHtml(u.name)}</div>
      <div class="user-hero-stats">
        <strong>${formatNum(s?.count || 0)}</strong> anime · <strong>${formatWatchTime(s?.minutesWatched)}</strong> watched
      </div>
    </div>`;
  if (statsSection) statsSection.hidden = !s;
  if (s) {
    stats.innerHTML = statsHtml(s, 'Scores', u.mediaListOptions?.scoreFormat);
  }
}

// The profile arrived with a name the page didn't have (see openUser).
function learnUserName(name) {
  userProfileState.name = name;
  document.getElementById('user-title').textContent = name;
  document.querySelectorAll('#user-list-rows .row-score-user').forEach((el) => {
    el.textContent = el.textContent.replace(/ theirs$/, ` ${name}`);
  });
}

const _dateNum = (d) => (d?.year || 0) * 10000 + (d?.month || 0) * 100 + (d?.day || 0);
const USER_ALL_SORTS = {
  PROGRESS_DESC: (a, b) => (b.progress || 0) - (a.progress || 0),
  UPDATED_TIME_DESC: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
  ADDED_TIME_DESC: (a, b) => (b.createdAt || 0) - (a.createdAt || 0),
  STARTED_ON_DESC: (a, b) => _dateNum(b.startedAt) - _dateNum(a.startedAt),
  MEDIA_POPULARITY_DESC: (a, b) => (b.media?.popularity || 0) - (a.media?.popularity || 0),
};

async function loadUserList(opts = {}) {
  const myReq = ++userProfileState.listReqId;
  const rows = document.getElementById('user-list-rows');
  if (!rows) return;
  const asGrid = currentListStyle() === 'grid';
  rows.className = myListClass(asGrid) + ' user-list-rows';
  if (asGrid) skeletonFill(rows, 9);
  else skeletonFillRows(rows, 5);

  const mediaShape = `
    id
    title { userPreferred english romaji }
    coverImage { large color }
    averageScore
    format
    episodes
    status
    nextAiringEpisode { airingAt episode timeUntilAiring }
  `;
  const isAll = userProfileState.status === 'ALL';
  // "All" comes back as one list per status, each sorted on its own; the
  // fields here let the merged list be sorted as one (USER_ALL_SORTS).
  const q = isAll
    ? `query ($userId: Int, $sort: [MediaListSort]) {
        MediaListCollection(userId: $userId, type: ANIME, sort: $sort) {
          lists { isCustomList entries { id status score(format: POINT_10) progress updatedAt createdAt
            startedAt { year month day } media { ${mediaShape} popularity } } }
        }
      }`
    : `query ($userId: Int, $status: MediaListStatus, $sort: [MediaListSort]) {
        MediaListCollection(userId: $userId, type: ANIME, status: $status, sort: $sort) {
          lists { entries { id status score(format: POINT_10) progress media { ${mediaShape} } } }
        }
      }`;
  const isClientScoreSort = userProfileState.sort === 'MEDIA_AVERAGE_SCORE_DESC';
  const apiSort = isClientScoreSort ? 'UPDATED_TIME_DESC' : userProfileState.sort;
  const vars = isAll
    ? { userId: userProfileState.id, sort: [apiSort] }
    : { userId: userProfileState.id, status: userProfileState.status, sort: [apiSort] };

  const data = await anilist(q, vars, { fresh: !!opts.fresh });
  if (myReq !== userProfileState.listReqId) return;
  // Same distinction loadMyList needed: a failed request is not an empty list.
  if (!data || !data.MediaListCollection) {
    rows.innerHTML = `<div class="state-panel" role="status">
      <p class="state-panel-text">Couldn't load this list.</p>
      <button class="retry-btn" type="button">Retry</button>
    </div>`;
    rows.querySelector('.retry-btn')?.addEventListener('click', () => loadUserList({ fresh: true }));
    return;
  }
  let entries = distinctEntries(data);
  if (isClientScoreSort) {
    entries = entries.slice().sort((a, b) => (b.media?.averageScore || 0) - (a.media?.averageScore || 0));
  } else if (apiSort === 'MEDIA_TITLE_ROMAJI') {
    entries = sortListEntries(entries, apiSort);
  } else if (isAll && USER_ALL_SORTS[apiSort]) {
    entries = entries.slice().sort(USER_ALL_SORTS[apiSort]);
  }
  if (!entries.length) {
    const whose = userProfileState.name ? `${escapeHtml(userProfileState.name)}'s` : 'This';
    rows.innerHTML = `<div class="state-panel" role="status"><p class="state-panel-text">
      ${whose} <strong>${escapeHtml(listStatusLabel(userProfileState.status))}</strong> list is empty.
    </p></div>`;
    return;
  }
  if (asGrid) {
    rows.innerHTML = entries.map((e) => renderListCard(e)).join('');
    return;
  }
  const o = { ...myListOpts(), readonly: true, scoreBy: userProfileState.name || 'theirs' };
  rows.innerHTML = entries.map((e) => renderListEntryRow(e, o)).join('');
  Array.from(rows.children).forEach((wrap) => {
    const mediaId = parseInt(wrap.dataset.mediaId, 10);
    if (!isNaN(mediaId)) wrap.addEventListener('click', () => openMedia(mediaId));
  });
}

// ============ IMAGE LIGHTBOX ============
// Opens a fullscreen viewer for a cover / large image. Backdrop click,
// X button, and Escape all dismiss.
function openLightbox(src) {
  if (!src) return;
  const box = document.getElementById('lightbox');
  const img = document.getElementById('lightbox-img');
  if (!box || !img) return;
  img.src = src;
  box.classList.add('visible');
  box.setAttribute('aria-hidden', 'false');
}
function closeLightbox() {
  const box = document.getElementById('lightbox');
  if (!box) return;
  box.classList.remove('visible');
  box.setAttribute('aria-hidden', 'true');
  // Delay clearing the src so the shrink animation still shows the image
  setTimeout(() => {
    const img = document.getElementById('lightbox-img');
    if (img && !box.classList.contains('visible')) img.src = '';
  }, 250);
}
(function wireLightbox() {
  const box = document.getElementById('lightbox');
  const closeBtn = document.getElementById('lightbox-close');
  if (!box || !closeBtn) return;
  // Click the backdrop (but not the image) to dismiss
  box.addEventListener('click', (e) => {
    if (e.target === box) closeLightbox();
  });
  closeBtn.addEventListener('click', closeLightbox);
  // Escape is handled centrally by closeTopLayer() — a lightbox-specific
  // listener here would fire alongside it and dismiss two layers at once.
})();

// ============ TRAILER ============
// AniList's externalLinks includes STREAMING, INFO, and SOCIAL entries.
// We only surface STREAMING here — INFO/SOCIAL links (Twitter, official
// site, AniDB) aren't "watch it here" links. Additionally we whitelist to
// services that legally stream anime in the US: shows also list Wakanim
// (EU), Bilibili (Asia), ADN (France), etc. that would 404 or block a US
// visitor. De-dupe by service so Crunchyroll sub + dub only shows once.
const US_STREAMING_SITES = new Set([
  'crunchyroll',
  'netflix',
  'hulu',
  'amazon prime video',
  'amazon',
  'prime video',
  'disney plus',
  'disney+',
  'hidive',
  'max',
  'hbo max',
  'tubi',
  'apple tv',
  'apple tv+',
  'peacock',
]);
// The services worth a link, one each.
function watchLinks(links) {
  // http(s) only: a javascript: or data: link is perfectly well-escaped
  // HTML, and escaping is all the href would otherwise get.
  const streaming = (links || []).filter((l) => {
    if (!l || l.type !== 'STREAMING' || !safeHref(l.url)) return false;
    const key = (l.site || '').toLowerCase().trim();
    return US_STREAMING_SITES.has(key);
  });
  const seen = new Set();
  return streaming.filter((l) => {
    const key = (l.site || l.url).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function renderStreamingSection(links) {
  const unique = watchLinks(links);
  if (!unique.length) return '';
  const buttons = unique.map((l) => {
    const site = escapeHtml(l.site || 'Watch');
    const color = safeColor(l.color, '');
    const iconSrc = safeImageUrl(l.icon);
    const icon = iconSrc ? `<img class="stream-icon" src="${escapeHtml(iconSrc)}" alt="" loading="lazy" onerror="this.remove()"/>` : '';
    const style = color ? ` style="--stream-color: ${color};"` : '';
    return `<a class="stream-btn" href="${escapeHtml(safeHref(l.url))}" target="_blank" rel="noopener noreferrer"${style}>${icon}<span>${site}</span></a>`;
  }).join('');
  return `
    <div class="detail-section">
      <h4>Watch on</h4>
      <div class="stream-row">${buttons}</div>
    </div>
  `;
}

// AniList returns one trailer per show with { id, site, thumbnail }. site is
// typically "youtube" (most common) or "dailymotion". Render a clickable
// thumbnail; tapping it loads the actual iframe (lazy-load keeps the page
// snappy even when scrolling past the trailer section).
//
// The id ends up in an iframe URL, so it must look like a real video id — a
// moderated field is still one an attacker could reach. Anything else and
// there is simply no trailer.
const TRAILER_ID = { youtube: /^[\w-]{6,20}$/, dailymotion: /^[a-zA-Z0-9]{5,20}$/ };
function trailerEmbedUrl(site, id) {
  if (!TRAILER_ID[site]?.test(id || '')) return '';
  if (site === 'youtube') {
    return `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0&modestbranding=1&hl=en&cc_lang_pref=en&cc_load_policy=1`;
  }
  return `https://www.dailymotion.com/embed/video/${id}?autoplay=1`;
}

function renderTrailerSection(trailer) {
  if (!trailer?.id || !trailer?.site) return '';
  const id = String(trailer.id);
  const site = String(trailer.site).toLowerCase();
  if (!trailerEmbedUrl(site, id)) return '';
  const thumb = trailer.thumbnail
    || (site === 'youtube' ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : '');
  return `
    <div class="detail-section">
      <h4>Trailer</h4>
      <div class="trailer-frame" data-trailer-site="${site}" data-trailer-id="${id}" data-thumb="${escapeHtml(thumb)}">
        <div class="trailer-thumb"${bgImageAttr(thumb)}></div>
        <button class="trailer-play" type="button" aria-label="Play trailer">
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
        </button>
      </div>
    </div>
  `;
}

// Lazy-load the YouTube/Dailymotion iframe on first click so the page itself
// doesn't drag in 100+ KB of player chrome just because the user opened a
// detail page they may scroll past. Wired once, on the overlay (see the
// detail page's onPageClick handlers).
function playTrailer(frame) {
  if (frame.querySelector('iframe')) return;
  // Re-validated here: dataset hands back the decoded value, whatever the
  // markup said.
  const src = trailerEmbedUrl(frame.dataset.trailerSite, frame.dataset.trailerId);
  if (!src) return;
  const iframe = document.createElement('iframe');
  iframe.src = src;
  iframe.title = 'Trailer';
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  frame.replaceChildren(iframe);
}

// Leaving the page stops it: closed or covered, the player used to go on
// talking. Back to the thumbnail, so there's a play button on return.
function stopTrailers(root) {
  root?.querySelectorAll('.trailer-frame').forEach((frame) => {
    if (!frame.querySelector('iframe')) return;
    const tmp = document.createElement('div');
    tmp.innerHTML = renderTrailerSection({ id: frame.dataset.trailerId, site: frame.dataset.trailerSite, thumbnail: frame.dataset.thumb });
    const fresh = tmp.querySelector('.trailer-frame');
    if (fresh) frame.replaceWith(fresh);
  });
}

// ============ THEME PICKER (dropdown row + modal list) ============
// The colour each swatch shows is the one the theme actually applies, so on
// Light it's the deeper lightColor — Snow's pale blue swatch used to sit next
// to every control turning slate.
function themeSwatchColor(t) {
  return t ? accentFace(t) : state.accent;
}

function openThemeModal() {
  buildThemeList();
  if (UI_NEW) paintAccentSheet();
  document.getElementById('theme-modal').classList.add('visible');
  // On a short screen the grid scrolls: start with the chosen one in view.
  // By hand, because scrollIntoView also scrolls every ancestor that can.
  const list = document.getElementById('theme-list');
  const opt = list.querySelector('.theme-option.active');
  if (opt) {
    const below = opt.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom;
    if (below > 0) list.scrollTop += below + 8;
  }
}
function closeThemeModal() {
  document.getElementById('theme-modal').classList.remove('visible');
}

function buildThemeList() {
  const list = document.getElementById('theme-list');
  const current = findAccent(state.themeId, !UI_NEW)?.id;
  const check = '<svg class="theme-option-check" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
  const option = (t) => {
    const on = t.id === current;
    return `
    <button class="theme-option${on ? ' active' : ''}" type="button" data-theme-id="${escapeHtml(t.id)}" aria-pressed="${on}">
      <span class="theme-option-swatch" style="--swatch:${escapeHtml(safeColor(themeSwatchColor(t)))}">${on ? check : ''}</span>
      <span class="theme-option-name">${escapeHtml(t.name)}</span>
    </button>`;
  };
  const group = (label, themes) => `
    <div class="theme-group" role="group" aria-label="${label}">${themes.map(option).join('')}</div>`;
  const all = accentList(!UI_NEW);
  list.innerHTML = UI_NEW ? group('Accents', all) : group('Bright', all.filter(t => !t.soft))
    + '<div class="theme-group-label" aria-hidden="true">Soft</div>' + group('Soft', all.filter(t => t.soft));
}
// Delegated: the list is rebuilt on every open.
document.getElementById('theme-list')?.addEventListener('click', (e) => {
  const opt = e.target.closest('.theme-option');
  if (opt) selectTheme(opt.dataset.themeId);
});

function selectTheme(id) {
  const theme = THEMES.find(t => t.id === id);
  if (!theme) return;
  state.themeId = id;
  state.accent = theme.color;
  applyTheme();
  updateThemeStripUI();
  savePrefs();
  // New's sheet stays up, so the next colour is one tap away too.
  if (UI_NEW) paintAccentSheet();
  else closeThemeModal();
}

// Reflects the active preset on the settings row swatch + label. Also run on
// a theme change, since Light swaps every swatch to its lightColor.
function updateThemeStripUI() {
  const triggerSwatch = document.getElementById('theme-trigger-swatch');
  const active = findAccent(state.themeId, !UI_NEW);
  if (triggerSwatch) triggerSwatch.style.setProperty('--swatch', safeColor(themeSwatchColor(active)));
  document.getElementById('theme-name').textContent = active?.name || 'Iris';
}
updateThemeStripUI();

document.getElementById('theme-picker-row').addEventListener('click', openThemeModal);

// Sync other segmented controls to saved state
syncSegState('theme-seg', 'theme', !UI_NEW && isLightTheme() ? 'light' : state.theme);
syncSegState('density-seg', 'density', state.density);
syncSegState('list-style-seg', 'style', LIST_STYLES.includes(state.listStyle) ? state.listStyle : 'classic');
syncSegState('list-tint-seg', 'tint', state.listTint ? 'on' : 'off');
syncLanding();
syncSegState('lang-seg', 'lang', state.preferEnglish ? 'english' : 'romaji');
syncSegState('relations-seg', 'relations', state.strictRelations ? 'strict' : 'all');
syncSegState('rotation-seg', 'rotation', state.allowRotation ? 'auto' : 'locked');
applyOrientation();
Object.entries(state.notifs).forEach(([key, on]) => {
  const seg = document.querySelector(`.seg[data-notif="${key}"]`);
  if (seg) syncSegButtons(seg.querySelectorAll('.seg-btn'), (b) => (b.dataset.on === 'true') === on);
});

// ============ TAB SWITCHING ============
// Every tab shares one scroller (#content), so each one's position is kept
// here and put back on return — coming back to List (by tap or by the back
// gesture) used to jump to the top. Retapping the tab you're on scrolls it to
// the top instead, the way native tab bars do, rather than reloading it.
const tabScroll = {};
let tabsBooted = false;
function switchTab(tab) {
  const content = document.getElementById('content');
  // A landing tab saved by an older build that no longer exists.
  if (!document.getElementById('tab-' + tab) || (tab === 'today' && state.hideHome)) tab = 'home';
  if (tabsBooted && tab === state.activeTab) {
    if (UI_NEW && tab === 'search' && content.scrollTop < 2 && leaveSearch()) return;
    content.scrollTo({ top: 0, behavior: scrollBehavior() });
    return;
  }
  if (tabsBooted) tabScroll[state.activeTab] = content.scrollTop;
  tabsBooted = true;
  state.activeTab = tab;
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + tab));
  document.documentElement.dataset.screen = tab;   // New lights the status bar from it
  // aria-current as well as the class, so the selected tab isn't conveyed by
  // colour alone.
  document.querySelectorAll('.nav-btn').forEach((b) => {
    const on = b.dataset.tab === navTabFor(tab);
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  content.scrollTop = tabScroll[tab] || 0;

  // An empty search isn't kept: Discover is what you come back to.
  if (UI_NEW && !searchInput.value) document.getElementById('tab-search').classList.remove('is-searching');
  if (tab === 'search') loadSearchTab();
  if (tab === 'seasonal') loadSeasonal();
  if (tab === 'social') loadSocial();
  if (tab === 'profile' && state.user) { loadProfileStats(); loadFollowing(); }
  if (tab === 'home' && state.user) loadMyList();
  // A new visit to New's Home starts from what's waiting now.
  if (tab === 'today') { deck = deck.filter((e) => !e.logged); loadToday(); }
}

document.querySelectorAll('.nav-btn').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ============ SEARCH TAB ============
// Genre carousels shown on the pre-search screen.
const SEARCH_GENRES = ['Action', 'Romance', 'Comedy', 'Drama', 'Fantasy', 'Slice of Life'];

// "See all" — these sit in the tab itself, so they're wired once. Trending,
// Top and Popular skip the sort UI (the entry IS the sort); a genre opens the
// genre browser, which keeps its sort.
document.getElementById('search-trending-link').addEventListener('click',
  () => openCategory('TRENDING_DESC', 'ANIME', 'Trending Now', { noSort: true }));
document.getElementById('search-top-link').addEventListener('click',
  () => openCategory('SCORE_DESC', 'ANIME', 'Top 100', { noSort: true, limit: 100 }));
document.getElementById('search-popular-link').addEventListener('click',
  () => openCategory('POPULARITY_DESC', 'ANIME', 'All-Time Popular', { noSort: true }));
document.querySelectorAll('[data-genre-link]').forEach((a) => {
  a.addEventListener('click', () => openGenre(a.dataset.genreLink, 'ANIME'));
});

// These nine carousels used to be nine separate requests fired back to back,
// which is a good way to trip AniList's rate limiter. GraphQL aliases let one
// request carry several rows, so it's two requests — sent together, not one
// after the other, and each retried on its own: a failed genre row used to
// re-fetch the trending rows with it.
//
// Genre aliases are index-based: they must be valid GraphQL names, and "Slice
// of Life" isn't one.
const SEARCH_ROW_GROUPS = [
  {
    rows: [
      // The banner is for the spotlight cards.
      { sel: '#trending-row', alias: 'trending', sort: 'TRENDING_DESC', extra: 'bannerImage' },
      { sel: '#top-row',      alias: 'top',      sort: 'SCORE_DESC' },
      { sel: '#popular-row',  alias: 'popular',  sort: 'POPULARITY_DESC' },
    ],
    vars: {},
  },
  {
    rows: SEARCH_GENRES.map((g, i) => ({ sel: `[data-genre-row="${g}"]`, alias: `g${i}`, genre: g })),
    vars: Object.fromEntries(SEARCH_GENRES.map((g, i) => [`g${i}`, g])),
  },
].map((group) => ({
  ...group,
  pending: null,
  query: group.rows[0].genre
    ? `query (${group.rows.map((r) => `$${r.alias}: String`).join(', ')}) {
      ${group.rows.map((r) => `${r.alias}: Page(perPage: 12) {
        media(genre: $${r.alias}, sort: POPULARITY_DESC, type: ANIME, isAdult: false) { ${MEDIA_FRAGMENT} }
      }`).join('\n')}
    }`
    : `query {
      ${group.rows.map((r) => `${r.alias}: Page(perPage: 12) {
        media(sort: ${r.sort}, type: ANIME, isAdult: false) { ${MEDIA_FRAGMENT} ${r.extra || ''} }
      }`).join('\n')}
    }`,
}));

// One load per group at a time: a Retry pressed on three failed rows of the
// same group (or by retryVisibleFailures) is one request, not three.
function loadSearchRowGroup(group, opts = {}) {
  if (group.pending) return group.pending;
  const els = group.rows.map((r) => document.querySelector(r.sel));
  els.forEach((el) => { if (el && !el.children.length) skeletonFill(el, 6); });
  group.pending = (async () => {
    const data = await anilist(group.query, group.vars, { fresh: !!opts.fresh });
    group.pending = null;
    group.rows.forEach((r, i) => renderCarouselInto(els[i], data?.[r.alias]?.media,
      () => loadSearchRowGroup(group, { fresh: true })));
  })();
  return group.pending;
}

async function loadSearchTab(opts = {}) {
  // Hidden unless these rows are waiting on AniList's rate limit.
  const pre = document.getElementById('search-pre');
  if (pre && !pre.querySelector(':scope > .api-wait')) pre.insertAdjacentHTML('afterbegin', apiWaitHtml());
  paintApiWait();
  await Promise.all(SEARCH_ROW_GROUPS.map((g) => loadSearchRowGroup(g, opts)));
  if (!SEARCH_ROW_GROUPS.some((g) => g.pending)) pre?.querySelector(':scope > .api-wait')?.remove();
}


// Search input
const searchInput = document.getElementById('search-input');
const searchClear = document.getElementById('search-clear');
const searchPre = document.getElementById('search-pre');
const searchResults = document.getElementById('search-results');
const searchGrid = document.getElementById('search-grid');
let searchTimer = null;
// ~350ms: long enough that a word typed at normal speed is one request, not
// one per keystroke ("frie" was four, out of a budget of thirty a minute).
const SEARCH_DEBOUNCE_MS = 350;
// The placeholders are up for text that hasn't been searched yet. One set per
// burst of typing: rebuilding the grid on every keystroke detached the
// scroller's sentinel under a request still in flight, which threw
// (NoModificationAllowedError) and marked the next search as failed.
let searchHeld = false;

function holdSearch() {
  if (searchHeld) return;
  searchHeld = true;
  // cancel() also abandons a request still out for the previous text, so its
  // page can't land under the new query.
  if (searchScroller) searchScroller.cancel();
  else skeletonFill(searchGrid, 12);
}

// The two screens of the tab: carousels, or results. Results show whenever
// there's text or a filter — filters work without text, as a browse of
// everything that matches.
function showSearchScreen(results) {
  const was = searchResults.classList.contains('visible');
  searchPre.classList.toggle('hidden', results);
  searchResults.classList.toggle('visible', results);
  if (!results) {
    clearTimeout(searchTimer);
    searchTimer = null;
    searchQuery = '';
    showResultTotal(null);
    if (searchScroller) { searchScroller.cancel(); searchHeld = true; }
  }
  // A different screen starts at its top, not wherever the last one was.
  if (was !== results) document.getElementById('content').scrollTop = 0;
  renderRecentSearches();
}

searchInput.addEventListener('input', () => {
  const v = searchInput.value.trim();
  searchClear.classList.toggle('visible', v.length > 0);
  clearTimeout(searchTimer);
  clearTimeout(recentTimer);
  // An empty box is only "back to the carousels" when nothing else is
  // narrowing the results. With a filter set, clearing the text leaves you
  // browsing that filter rather than throwing the selection away.
  if (!v && filterCount() === 0) { showSearchScreen(false); return; }
  showSearchScreen(true);
  // The count on the bar belongs to the results under it; these are gone.
  showResultTotal(null);
  holdSearch();
  searchTimer = setTimeout(() => doSearch(v), SEARCH_DEBOUNCE_MS);
});

// Enter searches now rather than after the debounce, puts the keyboard away
// (it covered the results), and counts as meaning it: the query is kept in
// Recent.
searchInput.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const v = searchInput.value.trim();
  if (searchTimer) doSearch(v, { commit: true });
  else commitRecentSearch();
  searchInput.blur();
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.classList.remove('visible');
  applyFilters();
  searchInput.focus();
});

let searchScroller = null;
// Read by the scroller's fetcher so each page uses the CURRENT query — the
// closure is created once but the search text changes on every keystroke.
let searchQuery = '';
let searchRun = 0;
// The sort the API's order is left alone for. Under it, results are re-ranked
// so the title you typed comes first (rankSearchResults); a sort you picked
// yourself is the order you get.
const DEFAULT_SEARCH_SORT = 'POPULARITY_DESC';

// opts.commit: the user said this is the search (Enter) — remember it now.
async function doSearch(query, opts = {}) {
  clearTimeout(searchTimer);
  searchTimer = null;
  clearTimeout(recentTimer);
  searchHeld = false;
  const run = ++searchRun;
  searchQuery = query;
  // A new query (or filter set) starts at the top: below the fold, the best
  // matches and the count were out of sight, and the extra pages it pulled in
  // cost requests.
  if (!opts.keepScroll) document.getElementById('content').scrollTop = 0;

  if (!searchScroller) {
    // Search lives in the main tab area, so #content is the scroll root
    // (unlike the Genre/Studio/Staff overlays, which scroll .overlay-body).
    const scrollEl = document.getElementById('content');
    searchScroller = setupInfiniteScroll(searchGrid, scrollEl, async (page, ctx) => {
      const term = searchQuery;
      const sort = searchFilters.sort;
      const f = mediaFilterArgs(searchFilters, term);
      const q = `query ($page: Int${f.defs.length ? ', ' + f.defs.join(', ') : ''}) {
        Page(page: $page, perPage: 30) {
          pageInfo { hasNextPage total }
          media(type: ANIME, isAdult: false, sort: [${sort}]${f.args.length ? ', ' + f.args.join(', ') : ''}) {
            ${MEDIA_FRAGMENT}
          }
        }
      }`;
      const data = await anilist(q, { page, ...f.vars }, ctx);
      // Superseded by newer text: whatever came back belongs to that, and the
      // scroller drops it — so must the count.
      if (ctx.signal?.aborted) return null;
      // null means the request failed; returning an empty page here would
      // render as "no results" instead of an error the user can retry.
      if (!data) {
        if (page === 1) showResultTotal(null);
        return null;
      }
      // The total rides along on the query that was happening anyway, so the
      // count on the bar costs nothing extra.
      if (page === 1) showResultTotal(data.Page?.pageInfo?.total);
      const items = data.Page?.media || [];
      return {
        items: sort === DEFAULT_SEARCH_SORT ? rankSearchResults(items, term) : items,
        hasMore: data?.Page?.pageInfo?.hasNextPage || false,
      };
    }, null, null, (el) => skeletonFill(el, 12), UI_NEW ? noResultsText : 'No results.');
  }

  showResultTotal(null);
  await searchScroller.reload();
  // A newer keystroke may have started another search while we awaited.
  if (run !== searchRun) return;
  if (!query || !searchGrid.querySelector('.card[data-media-id]')) return;
  // Recent keeps what you searched for, not every prefix on the way there
  // ("nar" on the way to "naruto" filled the eight slots). Enter or opening
  // a result keeps it at once; otherwise it has to sit unchanged a while.
  if (opts.commit) saveRecentSearch(query);
  else recentTimer = setTimeout(() => saveRecentSearch(query), RECENT_SETTLE_MS);
}

// Opening a result is the surest sign the query was the one you meant.
searchGrid.addEventListener('click', (e) => {
  if (e.target.closest('.card[data-media-id]')) commitRecentSearch();
});

// ============ SEARCH FILTERS ============
// One trigger and a row of removable chips, rather than a row of per-facet
// dropdowns. The count on the trigger is the part that matters: combinable
// filters fail by being forgotten, and a forgotten filter is indistinguishable
// from a broken app.
//
// The sheet edits a draft. The bar, its count and the results only ever show
// what was applied: "Show results" applies the draft, and every other way out
// (the backdrop, Escape, Back) drops it. Live edits used to fill in the bar
// for a selection whose results never ran.
//
// Deliberately not persisted. A filter still set from last week would be the
// same bug wearing a hat.
function blankFilters() {
  return {
    genres: [], tags: [], formats: [],
    year: null, season: null, status: null, minScore: 0,
    sort: DEFAULT_SEARCH_SORT,
  };
}
function copyFilters(f) {
  return { ...f, genres: [...f.genres], tags: [...f.tags], formats: [...f.formats] };
}
// Applied. Mutated in place (Profile's statistics set one before applying).
const searchFilters = blankFilters();
// The sheet's working copy while it's open; null otherwise.
let filterDraft = null;

// A sort you picked counts: with no text and no other filter it's still a
// browse (everything, by that order), and the bar has to say it's on.
function filterCount(f = searchFilters) {
  return f.genres.length + f.tags.length + f.formats.length
    + (f.year ? 1 : 0) + (f.season ? 1 : 0)
    + (f.status ? 1 : 0) + (f.minScore ? 1 : 0)
    + (f.sort !== DEFAULT_SEARCH_SORT ? 1 : 0);
}

// Builds the variable definitions, the media() arguments and the variables for
// whatever is set. Everything goes through GraphQL variables rather than being
// interpolated, so a genre or tag name can't reach the query text.
function mediaFilterArgs(f, text) {
  const defs = [], args = [], vars = {};
  const add = (def, arg, name, value) => { defs.push(def); args.push(arg); vars[name] = value; };
  const q = (text || '').trim();
  if (q) add('$s: String', 'search: $s', 's', q);
  if (f.genres.length) add('$genres: [String]', 'genre_in: $genres', 'genres', f.genres);
  if (f.tags.length) add('$tags: [String]', 'tag_in: $tags', 'tags', f.tags);
  if (f.formats.length) add('$formats: [MediaFormat]', 'format_in: $formats', 'formats', f.formats);
  if (f.year) add('$year: Int', 'seasonYear: $year', 'year', f.year);
  if (f.season) add('$season: MediaSeason', 'season: $season', 'season', f.season);
  if (f.status) add('$status: MediaStatus', 'status: $status', 'status', f.status);
  // averageScore_greater is strict, so "60+" asks for more than 59.
  if (f.minScore) add('$minScore: Int', 'averageScore_greater: $minScore', 'minScore', f.minScore - 1);
  return { defs, args, vars };
}

// AniList answers 5000 when it hasn't counted.
const knownTotal = (n) => Number.isFinite(n) && n < 5000;
function showResultTotal(total) {
  const el = document.getElementById('filter-result-count');
  if (!el) return;
  el.textContent = knownTotal(total)
    ? `${formatNum(total)} ${total === 1 ? 'result' : 'results'}`
    : '';
  if (UI_NEW) paintResultSort(total);
}

// Every chip in the sheet and on the bar is described by one of these, so a
// facet is declared once and the sheet, the chip row and the clear-all all
// read the same list.
function filterFacets() {
  return [
    { key: 'genres',  label: 'Genres',    multi: true,
      options: GENRE_OPTIONS.map(g => ({ value: g, label: g })) },
    { key: 'formats', label: 'Format',    multi: true,
      options: FORMAT_OPTIONS },
    { key: 'status',  label: 'Status',    multi: false,
      options: AIRING_STATUS_OPTIONS },
    { key: 'season',  label: 'Season',    multi: false,
      options: SEASONS_ORDER.map(s => ({ value: s, label: capitalize(s) })) },
    { key: 'year',    label: 'Year',      multi: false, scroll: true,
      options: filterYears().map(y => ({ value: y, label: String(y) })) },
    { key: 'minScore', label: 'Min score', multi: false, blank: 0,
      options: MIN_SCORE_OPTIONS },
    { key: 'tags',    label: 'Tags',      multi: true, scroll: true, search: true,
      options: null },   // filled from MediaTagCollection on first open
    { key: 'sort',     label: 'Sort',     multi: false, blank: DEFAULT_SEARCH_SORT, chipPrefix: 'Sort: ',
      options: MEDIA_SORT_OPTIONS },
  ];
}

function filterYears() {
  const years = [];
  for (let y = state.seasonYear + 1; y >= FILTER_YEAR_MIN; y--) years.push(y);
  return years;
}

const facetBlank = (f) => (Object.prototype.hasOwnProperty.call(f, 'blank') ? f.blank : null);
function facetIsSet(f, filters = searchFilters) {
  const v = filters[f.key];
  if (f.multi) return v.length > 0;
  return v !== facetBlank(f);
}

// ---- The bar ----
const CHIP_X_SVG = '<svg width="10" height="10" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>';

function renderFilterBar() {
  const n = filterCount();
  const btn = document.getElementById('filter-btn');
  const count = document.getElementById('filter-count');
  const active = document.getElementById('filter-active');
  if (!btn || !count || !active) return;
  btn.classList.toggle('on', n > 0);
  // The badge is drawn for the eye; the label carries the same number.
  btn.setAttribute('aria-label', n ? `Filters (${n} active)` : 'Filters');
  count.hidden = n === 0;
  count.textContent = n ? String(n) : '';

  // Chips for what's set, each a button that removes itself. Same component
  // as the recent searches so the two read as one idea.
  const chips = [];
  filterFacets().forEach((f) => {
    if (!facetIsSet(f)) return;
    const values = f.multi ? searchFilters[f.key] : [searchFilters[f.key]];
    values.forEach((v) => {
      const label = (f.chipPrefix || '')
        + (f.options?.find(o => String(o.value) === String(v))?.label ?? String(v));
      chips.push(`<button type="button" class="recent-chip" data-facet="${f.key}" data-value="${escapeHtml(String(v))}"
        aria-label="Remove filter: ${escapeHtml(label)}"><span class="recent-chip-label">${escapeHtml(label)}</span><span class="recent-chip-x">${CHIP_X_SVG}</span></button>`);
    });
  });
  active.hidden = chips.length === 0;
  active.innerHTML = chips.length
    ? chips.join('') + '<button type="button" class="recent-clear" id="filter-chip-clear">Clear all</button>'
    : '';
}

document.getElementById('filter-active')?.addEventListener('click', (e) => {
  if (e.target.closest('#filter-chip-clear')) { clearFilters(); return; }
  const chip = e.target.closest('.recent-chip');
  if (!chip) return;
  const f = filterFacets().find(x => x.key === chip.dataset.facet);
  if (!f) return;
  if (f.multi) {
    searchFilters[f.key] = searchFilters[f.key].filter(v => String(v) !== chip.dataset.value);
  } else {
    searchFilters[f.key] = facetBlank(f);
  }
  applyFilters();
});

function clearFilters() {
  Object.assign(searchFilters, blankFilters());
  applyFilters();
}

// Shows what's applied: the bar, then whichever screen it calls for.
function applyFilters() {
  renderFilterBar();
  const text = searchInput.value.trim();
  if (!text && filterCount() === 0) { showSearchScreen(false); return; }
  showSearchScreen(true);
  doSearch(text);
}

// The language toggle: titles are picked at render time, so everything on
// screen is redrawn — from cache, keeping the place on the page.
function refreshSearchTitles() {
  loadSearchTab();
  if (searchResults.classList.contains('visible') && !searchHeld) doSearch(searchQuery, { keepScroll: true });
}

// ---- The sheet ----
let filterTagsLoaded = false;
let filterTagSearch = '';

function filterChipHtml(f, o, on) {
  return `<button class="chip${on ? ' active' : ''}" type="button" aria-pressed="${on}"
    data-facet="${f.key}" data-value="${escapeHtml(String(o.value))}">${escapeHtml(o.label)}</button>`;
}
function facetHas(f, value, filters) {
  return f.multi
    ? filters[f.key].some(v => String(v) === String(value))
    : String(filters[f.key]) === String(value);
}

// Built once per opening (and on Clear all). A tap changes the chips it
// affects in place: rebuilding the lot reset the Year list to the top and
// took focus — and a phone's keyboard — away from the tag search.
function renderFilterSheet() {
  const sheet = document.getElementById('filter-sheet');
  if (!sheet || !filterDraft) return;
  sheet.innerHTML = filterFacets().map((f) => {
    const opts = f.key === 'tags' ? visibleTagOptions() : f.options;
    const chips = (opts || []).map((o) => filterChipHtml(f, o, facetHas(f, o.value, filterDraft))).join('');
    return `
      <div class="filter-section" data-section="${f.key}">
        <span class="field-label">${escapeHtml(f.label)}</span>
        ${f.search ? `<input class="filter-search" id="filter-tag-search" type="search"
            placeholder="Search tags…" aria-label="Search tags" value="${escapeHtml(filterTagSearch)}">` : ''}
        <div class="filter-chips${f.scroll ? ' scroll' : ''}">${
          chips || '<span class="muted-note">Nothing to show.</span>'
        }</div>
      </div>`;
  }).join('');
  if (UI_NEW) dressFilterSheet(sheet);
}

// AniList carries several hundred tags. The sheet shows a slice of them until
// you type — rendering the lot would put a few hundred nodes in a 124px box
// for no benefit — and selected ones are pinned to the front so a tag you set
// can always be unset without searching for it again.
const FILTER_TAG_PREVIEW = 36;
let filterTags = [];

function visibleTagOptions() {
  const chosenTags = filterDraft ? filterDraft.tags : searchFilters.tags;
  const term = filterTagSearch.trim().toLowerCase();
  const chosen = chosenTags.map(t => ({ value: t, label: t }));
  const pool = filterTags
    .filter(t => !chosenTags.includes(t))
    .filter(t => !term || t.toLowerCase().includes(term))
    .slice(0, term ? 60 : FILTER_TAG_PREVIEW)
    .map(t => ({ value: t, label: t }));
  return [...chosen, ...pool];
}

// Repaints only the tag chips, so the search field keeps focus.
function renderTagChips() {
  const box = document.querySelector('#filter-sheet [data-section="tags"] .filter-chips');
  if (!box || !filterDraft) return;
  const f = filterFacets().find(x => x.key === 'tags');
  box.innerHTML = visibleTagOptions().map((o) => filterChipHtml(f, o, filterDraft.tags.includes(o.value))).join('')
    || `<span class="muted-note">${filterTagSearch.trim() ? 'No matching tags.' : 'Nothing to show.'}</span>`;
}

async function loadFilterTags() {
  if (filterTagsLoaded) return;
  filterTagsLoaded = true;
  const data = await anilist(`query { MediaTagCollection { name isAdult isGeneralSpoiler } }`, {}, {
    priority: 'low',
  });
  // A failed tag list leaves the section empty rather than blocking the sheet;
  // the next open tries again.
  if (!data?.MediaTagCollection) { filterTagsLoaded = false; return; }
  filterTags = data.MediaTagCollection
    .filter(t => t && !t.isAdult && !t.isGeneralSpoiler && t.name)
    .map(t => t.name)
    .sort((a, b) => a.localeCompare(b));
  renderTagChips();
}

document.getElementById('filter-sheet')?.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip || !filterDraft) return;
  const f = filterFacets().find(x => x.key === chip.dataset.facet);
  if (!f) return;
  const raw = chip.dataset.value;
  if (f.multi) {
    const list = filterDraft[f.key];
    const i = list.findIndex(v => String(v) === raw);
    if (i >= 0) list.splice(i, 1); else list.push(raw);
  } else {
    // Tapping the current value clears it, so every single-choice row can be
    // undone without hunting for an "Any" chip that only some rows have.
    const next = f.key === 'year' || f.key === 'minScore' ? parseInt(raw, 10) : raw;
    filterDraft[f.key] = String(filterDraft[f.key]) === raw ? facetBlank(f) : next;
  }
  chip.closest('.filter-chips')?.querySelectorAll('.chip').forEach((c) => {
    const on = facetHas(f, c.dataset.value, filterDraft);
    c.classList.toggle('active', on);
    c.setAttribute('aria-pressed', String(on));
  });
  queueFilterPreview();
});

document.getElementById('filter-sheet')?.addEventListener('input', (e) => {
  if (e.target.id !== 'filter-tag-search') return;
  filterTagSearch = e.target.value;
  renderTagChips();
});

// The live count on the apply button. This is what makes the sheet feel
// answerable instead of blind — and it's one perPage:1 request on the low
// priority lane, debounced, so a run of chip taps costs one call. It counts
// the draft with the text that's in the box now.
let filterPreviewTimer = null;
// The preview still waiting for budget when the selection changes again is
// cancelled, so a run of taps never queues a run of counts.
let filterPreviewCtrl = null;
function stopFilterPreview() {
  clearTimeout(filterPreviewTimer);
  if (filterPreviewCtrl) { filterPreviewCtrl.abort(); filterPreviewCtrl = null; }
}
function queueFilterPreview() {
  stopFilterPreview();
  const btn = document.getElementById('filter-apply-btn');
  if (btn) btn.textContent = 'Show results';
  filterPreviewTimer = setTimeout(previewFilterCount, 420);
}

async function previewFilterCount() {
  const btn = document.getElementById('filter-apply-btn');
  if (!btn || !filterDraft) return;
  const f = mediaFilterArgs(filterDraft, searchInput.value);
  const q = `query (${['$page: Int', ...f.defs].join(', ')}) {
    Page(page: $page, perPage: 1) {
      pageInfo { total }
      media(type: ANIME, isAdult: false${f.args.length ? ', ' + f.args.join(', ') : ''}) { id }
    }
  }`;
  if (filterPreviewCtrl) filterPreviewCtrl.abort();
  const ctrl = filterPreviewCtrl = new AbortController();
  const data = await anilist(q, { page: 1, ...f.vars }, { priority: 'low', signal: ctrl.signal });
  // Superseded by a later tap, or the sheet was closed meanwhile.
  if (ctrl.signal.aborted || !filterDraft) return;
  const total = data?.Page?.pageInfo?.total;
  btn.textContent = knownTotal(total)
    ? `Show ${formatNum(total)} ${total === 1 ? 'result' : 'results'}`
    : 'Show results';
}


function openFilterModal() {
  filterDraft = copyFilters(searchFilters);
  document.getElementById('filter-modal').classList.add('visible');
  renderFilterSheet();
  loadFilterTags();
  queueFilterPreview();
}
// Every way out except "Show results": the draft goes, nothing changes.
function closeFilterModal() {
  document.getElementById('filter-modal').classList.remove('visible');
  filterDraft = null;
  stopFilterPreview();
}
window.closeFilterModal = closeFilterModal;

document.getElementById('filter-btn')?.addEventListener('click', openFilterModal);
// Clears the draft; "Show results" applies it like any other change.
document.getElementById('filter-clear-btn')?.addEventListener('click', () => {
  if (!filterDraft) return;
  filterDraft = blankFilters();
  filterTagSearch = '';
  renderFilterSheet();
  queueFilterPreview();
});
document.getElementById('filter-apply-btn')?.addEventListener('click', () => {
  if (filterDraft) Object.assign(searchFilters, copyFilters(filterDraft));
  closeFilterModal();
  applyFilters();
});

// AniList ranks `search` hits across every title variant and synonym, so a
// show matching only its romaji title can outrank one whose English title is
// what you actually typed. Re-rank each page so English matches surface
// first. Sort is stable in every engine we target, so within a tier the
// API's popularity order is preserved. Only under the default sort — see
// DEFAULT_SEARCH_SORT.
function rankSearchResults(items, term) {
  const t = (term || '').trim().toLowerCase();
  if (!t) return items;
  const tier = (m) => {
    const en = (m?.title?.english || '').toLowerCase();
    const ro = (m?.title?.romaji || '').toLowerCase();
    if (en === t) return 0;
    if (en.startsWith(t)) return 1;
    if (ro === t) return 2;
    if (ro.startsWith(t)) return 3;
    if (en.includes(t)) return 4;
    if (ro.includes(t)) return 5;
    return 6;   // matched on a synonym or native title
  };
  return items
    .map((m, i) => ({ m, i, tier: tier(m) }))
    .sort((a, b) => a.tier - b.tier || a.i - b.i)
    .map((x) => x.m);
}

// ============ RECENT SEARCHES ============
// How long a search has to stand, unchanged and with results, before it's
// kept without an Enter or a tap on a result.
const RECENT_SETTLE_MS = 2500;
let recentTimer = null;
const RECENT_MAX = 8;
const RECENT_MAX_LEN = 100;   // past this it's a paste, not a search

function saveRecentSearch(query) {
  clearTimeout(recentTimer);
  const q = (query || '').trim();
  if (q.length < 2 || q.length > RECENT_MAX_LEN) return;
  state.recentSearches = [q, ...(state.recentSearches || []).filter(s => s.toLowerCase() !== q.toLowerCase())].slice(0, RECENT_MAX);
  savePrefs();
  renderRecentSearches();
}

// Keep the search on screen now, if it has results.
function commitRecentSearch() {
  if (searchQuery && searchGrid.querySelector('.card[data-media-id]')) saveRecentSearch(searchQuery);
}

// Only on the carousel screen. Over results they were a second block of chips
// with a second "Clear all" under the filter chips' own.
function renderRecentSearches() {
  const wrap = document.getElementById('recent-searches');
  const chipsWrap = document.getElementById('recent-chips');
  const recent = state.recentSearches || [];
  const busy = searchInput.value.trim().length > 0 || searchResults.classList.contains('visible');
  if (recent.length === 0 || busy) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  // Two buttons per chip: the query, and its remove. Not one nested in the
  // other, which is invalid and unreachable by keyboard.
  chipsWrap.innerHTML = recent.map((q, idx) => `
    <span class="recent-chip">
      <button type="button" class="recent-chip-label" data-query="${escapeHtml(q)}">${escapeHtml(q)}</button>
      <button type="button" class="recent-chip-x" data-idx="${idx}" aria-label="Remove ${escapeHtml(q)} from recent searches">${CHIP_X_SVG}</button>
    </span>
  `).join('');
}

document.getElementById('recent-chips').addEventListener('click', (e) => {
  const x = e.target.closest('.recent-chip-x');
  if (x) {
    state.recentSearches.splice(parseInt(x.dataset.idx, 10), 1);
    savePrefs();
    renderRecentSearches();
    // The chip under focus is gone; keep the keyboard in the block.
    (document.querySelector('#recent-chips .recent-chip-label') || searchInput).focus();
    return;
  }
  const label = e.target.closest('.recent-chip-label');
  if (!label) return;
  searchInput.value = label.dataset.query;
  searchInput.dispatchEvent(new Event('input'));
  // A query picked from Recent was meant: run it now and keep it on top.
  doSearch(label.dataset.query, { commit: true });
});

document.getElementById('recent-clear-all').addEventListener('click', () => {
  state.recentSearches = [];
  savePrefs();
  renderRecentSearches();
});

// Initial render of recent searches on boot
renderRecentSearches();
renderFilterBar();

// ============ QUICK SEARCH KEY ============
// "/" or Ctrl/Cmd+K jumps to Search from anywhere, the way
// desktop tools open their quick-find. Not while typing in a field, and not
// with a sheet open (Escape closes that first).
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.altKey) return;
  const cmdK = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k';
  const slash = e.key === '/' && !e.ctrlKey && !e.metaKey;
  if (!cmdK && !slash) return;
  const t = e.target;
  if (slash && t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (document.querySelector('.modal-backdrop.visible, .lightbox.visible')) return;
  e.preventDefault();
  // Settle the layers now rather than on the observer's microtask: until it
  // runs the tab content is still inert, and it would hand focus back to
  // whatever opened the page.
  if (topPage()) { closeAllPages(); syncLayers(); }
  if (state.activeTab !== 'search') switchTab('search');
  const input = document.getElementById('search-input');
  input?.focus();
  input?.select();
});

// ============ CARD KEYS ============
// Show cards (renderCard) are role="button" divs: Enter and Space open them,
// as they would a real button. Skipped when something else already handled
// the key.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || (e.key !== 'Enter' && e.key !== ' ')) return;
  const card = e.target.closest?.('.card[role="button"]');
  if (!card || card !== e.target) return;
  e.preventDefault();
  card.click();
});

// ============ SEASONAL TAB ============
// The season the grid shows. Not to be confused with state.seasonalView,
// which is WHICH of the tab's two views is up (grid or schedule). Starts at
// the current season on every launch; only the view and sort persist.
const shownSeason = { season: state.season, year: state.seasonYear };

// AniList has scattered entries earlier than this, but seasonYear only
// became meaningful once seasonal broadcasting was tracked properly; a list
// stretching to 1917 would be mostly empty results to scroll past.
const SEASON_PICKER_MIN_YEAR = 1960;

// Seasons as one number, so stepping and bounds are arithmetic. The arrows
// and the picker share the range: from Winter of the first picker year to
// Fall of next year (autumn is when the following winter gets announced). The
// arrows used to walk on forever in both directions, to seasons the picker
// couldn't show.
const seasonIndex = (season, year) => year * 4 + SEASONS_ORDER.indexOf(season);
function seasonBounds() {
  return { min: seasonIndex('WINTER', SEASON_PICKER_MIN_YEAR), max: seasonIndex('FALL', state.seasonYear + 1) };
}

function shiftSeason(direction) {
  const { min, max } = seasonBounds();
  const i = seasonIndex(shownSeason.season, shownSeason.year) + (direction === 'next' ? 1 : -1);
  const at = Math.min(max, Math.max(min, i));
  shownSeason.year = Math.floor(at / 4);
  shownSeason.season = SEASONS_ORDER[at % 4];
}

function updateSeasonalHeader() {
  const sub = document.getElementById('seasonal-sub');
  const picker = document.getElementById('seasonal-picker-btn');
  const caret = picker?.querySelector('.seasonal-title-caret');
  const pickHint = picker?.querySelector('.sr-only');
  const prev = document.getElementById('season-prev');
  const next = document.getElementById('season-next');
  const inSchedule = state.seasonalView === 'schedule';

  // The season controls are hidden rather than disabled in schedule mode: a
  // rolling seven-day window has no season to step through, and leaving two
  // dead arrows and a dead caret on screen would just invite taps.
  prev.hidden = inSchedule;
  next.hidden = inSchedule;
  // toggleAttribute, not .hidden: `hidden` is an HTMLElement property and the
  // caret is an <svg>, so assigning to it sets a JS expando and leaves the
  // caret on screen. The [hidden] rule matches the ATTRIBUTE, so this works
  // for both kinds of element.
  if (caret) caret.toggleAttribute('hidden', inSchedule);
  if (pickHint) pickHint.hidden = inSchedule;
  if (picker) picker.disabled = inSchedule;

  if (inSchedule) {
    document.getElementById('seasonal-title').textContent = UI_NEW ? 'Airing' : 'This Week';
    // A guest sees everything airing (see scheduleScope); the line at the end
    // of the row is the way to their own list instead.
    sub.innerHTML = state.accessToken ? ''
      : '<button type="button" class="back-to-current" data-action="signin">Sign in for your list</button>';
    return;
  }

  document.getElementById('seasonal-title').textContent = `${capitalize(shownSeason.season)} ${shownSeason.year}`;
  const at = seasonIndex(shownSeason.season, shownSeason.year);
  const { min, max } = seasonBounds();
  prev.disabled = at <= min;
  next.disabled = at >= max;
  const isCurrent = shownSeason.season === state.season && shownSeason.year === state.seasonYear;
  sub.innerHTML = isCurrent ? ''
    : '<button type="button" class="back-to-current" data-action="current">Back to current</button>';
}

document.getElementById('seasonal-sub')?.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  if (btn.dataset.action === 'signin') { openSignInModal(); return; }
  shownSeason.season = state.season;
  shownSeason.year = state.seasonYear;
  loadSeasonal();
});

let seasonalScroller = null;
let seasonStepTimer = null;   // see stepSeason
// What the grid on screen was loaded for. Coming back to the tab used to
// rebuild it from page 1 every time — from cache, so no request, but the
// pages past the first were dropped and the scroll position went with them.
// It reloads only when this changes: another season, sort or title language.
let seasonalGridKey = '';
const seasonalKey = () => [shownSeason.season, shownSeason.year, state.seasonalSort,
  state.preferEnglish ? 'en' : 'native'].join('|');

// opts.priority 'low': the idle preload, which is a guess and must not take
// budget from anything the user is waiting on. opts.force: reload even if
// nothing changed.
async function loadSeasonal(opts = {}) {
  clearTimeout(seasonStepTimer);
  checkCalendarRollover({ redraw: false });
  updateSeasonalHeader();
  applySeasonalView();
  if (state.seasonalView === 'schedule') return loadSchedule(opts);
  // A speculative load doesn't count as the grid being shown: the first real
  // visit loads again (from cache, normally instantly) at normal priority,
  // rather than waiting on a request the budget may have parked.
  const key = seasonalKey() + (opts.priority ? '|speculative' : '');
  if (!opts.force && seasonalScroller && key === seasonalGridKey && !seasonalScroller.failed) return;
  seasonalGridKey = key;
  if (!seasonalScroller) {
    const grid = document.getElementById('seasonal-grid');
    const scrollEl = document.getElementById('content');
    seasonalScroller = setupInfiniteScroll(grid, scrollEl, async (page, ctx) => {
      const q = `query ($page: Int, $season: MediaSeason, $year: Int, $sort: [MediaSort]) {
        Page(page: $page, perPage: 25) {
          pageInfo { hasNextPage }
          media(season: $season, seasonYear: $year, type: ANIME, sort: $sort, isAdult: false) { ${MEDIA_FRAGMENT} }
        }
      }`;
      const data = await anilist(q, {
        page,
        season: shownSeason.season,
        year: shownSeason.year,
        sort: [state.seasonalSort],
      }, ctx);
      // null means the request failed; returning an empty page here would
      // render as "no results" instead of an error the user can retry.
      if (!data) return null;
      return {
        items: data?.Page?.media || [],
        hasMore: data?.Page?.pageInfo?.hasNextPage || false,
      };
    }, null, null, (el) => skeletonFill(el, 12),
    () => `Nothing listed for ${capitalize(shownSeason.season)} ${shownSeason.year}.`);
  }
  // Another season or order starts at its top.
  if (!opts.priority && state.activeTab === 'seasonal') document.getElementById('content').scrollTop = 0;
  await seasonalScroller.reload(opts.priority ? { priority: opts.priority } : undefined);
}

// Stepping through the seasons: the header follows every tap at once, but the
// grid only loads for the season you stop on. Tapping through five seasons
// used to cost five requests — a sixth of the minute's budget — for four
// grids nobody saw. The placeholders go up straight away, and whatever the
// previous tap left waiting for budget is cancelled.
const SEASON_STEP_DEBOUNCE_MS = 350;
function stepSeason(direction) {
  shiftSeason(direction);
  updateSeasonalHeader();
  if (seasonalScroller) seasonalScroller.cancel();
  seasonalGridKey = '';   // the grid is placeholders now, whatever season lands
  clearTimeout(seasonStepTimer);
  seasonStepTimer = setTimeout(() => { seasonStepTimer = null; loadSeasonal(); }, SEASON_STEP_DEBOUNCE_MS);
}
document.getElementById('season-prev').addEventListener('click', () => stepSeason('prev'));
document.getElementById('season-next').addEventListener('click', () => stepSeason('next'));

// ---- The date moving under an open app ----
// state.js works out the current season at launch, and the schedule's "Today"
// when it paints. An installed app stays open for days: resumed the next
// morning it still said "Today · Thursday" on a Friday and listed last night's
// episodes as coming up, and resumed into January it still called Fall the
// current season. Checked on the way back to the foreground, at local
// midnight, and on entering the tab.
let calendarDay = new Date().toDateString();
// opts.redraw false: the caller is about to draw the tab anyway.
function checkCalendarRollover(opts = {}) {
  const today = new Date().toDateString();
  if (today === calendarDay) return false;
  calendarDay = today;
  const was = { season: state.season, year: state.seasonYear };
  setCurrentSeason();
  // Someone looking at "the current season" keeps looking at it; someone who
  // stepped to another one stays where they went.
  if (shownSeason.season === was.season && shownSeason.year === was.year) {
    shownSeason.season = state.season;
    shownSeason.year = state.seasonYear;
  }
  if (opts.redraw !== false && state.activeTab === 'seasonal') loadSeasonal();
  // Home says Today and Tomorrow too.
  if (opts.redraw !== false && UI_NEW && state.activeTab === 'today' && state.user) loadToday();
  return true;
}
// "in 3h" on a schedule or a list row is as old as its last paint. Back in the
// foreground both are redrawn, from cache while it's fresh.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || checkCalendarRollover()) return;
  if (state.activeTab === 'seasonal' && state.seasonalView === 'schedule') loadSchedule();
  else if (state.activeTab === 'home' && !_swipes.size) loadMyList();
});
// And an episode that goes out while Home is on screen joins the deck.
let airedCheck = Date.now() / 1000;
setInterval(() => {
  const now = Date.now() / 1000;
  const since = airedCheck;
  airedCheck = now;
  if (!UI_NEW || state.activeTab !== 'today' || !state.user || document.visibilityState !== 'visible') return;
  if (watching.some((e) => e.media.nextAiringEpisode?.airingAt > since && e.media.nextAiringEpisode.airingAt <= now)) loadToday();
}, 30 * 1000);
(function armMidnight() {
  const now = new Date();
  const next = new Date(now);
  next.setHours(24, 0, 1, 0);
  setTimeout(() => { checkCalendarRollover(); armMidnight(); }, next - now);
})();

// ============ WEEKLY SCHEDULE ============
// Lives on the Seasonal tab rather than in a sixth nav slot: that tab's icon
// is already a calendar, and five slots at 24px is as many as a phone frame
// takes. One control row serves both views — the switch stays put and the
// control beside it changes to whichever one applies.
//
// The window is the next seven days, built from each show's nextAiringEpisode.
// That means every weekly show appears exactly once (a Monday show seen on
// Tuesday is six days out, still inside), and it costs no schedule query of
// its own — "My List" reuses the Up Next response, and "All airing" is one
// request for the currently-releasing shows.
//
// Today holds what is still to come today, not what already went out:
// nextAiringEpisode is in the future when it's fetched, and a copy served
// from cache is trimmed to the same rule (airingItemsFrom).

// Whose shows. A guest has no list, so "My List" would offer a choice between
// nothing and everything: they get All airing, without the switch, and a way
// to sign in at the end of the row.
function scheduleScope() {
  return state.accessToken ? (state.scheduleScope || 'mine') : 'all';
}

function applySeasonalView() {
  const inSchedule = state.seasonalView === 'schedule';
  document.getElementById('seasonal-grid').hidden = inSchedule;
  document.getElementById('seasonal-schedule').hidden = !inSchedule;
  document.getElementById('seasonal-sort-btn').hidden = inSchedule;
  document.getElementById('schedule-scope-seg').hidden = !inSchedule || !state.accessToken;
  syncSegState('seasonal-view-seg', 'sview', inSchedule ? 'schedule' : 'grid');
  syncSegState('schedule-scope-seg', 'scope', scheduleScope());
}

document.getElementById('seasonal-view-seg')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn || state.seasonalView === btn.dataset.sview) return;
  state.seasonalView = btn.dataset.sview;
  savePrefs();
  document.getElementById('content').scrollTop = 0;
  // Back to a grid that was never left half-loaded: it's kept as it was, at
  // the top.
  loadSeasonal();
});

document.getElementById('schedule-scope-seg')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn || state.scheduleScope === btn.dataset.scope) return;
  state.scheduleScope = btn.dataset.scope;
  savePrefs();
  syncSegState('schedule-scope-seg', 'scope', state.scheduleScope);
  document.getElementById('content').scrollTop = 0;
  loadSchedule();
});

// Normalises both sources into the same shape: an airing slot with the media,
// the viewer's entry for it when there is one, and when it goes out. Anything
// already aired is dropped — a cached copy (the 15-minute cache, the offline
// copy) still carries episodes that went out since it was fetched.
function airingItemsFrom(mediaList, entryFor) {
  const days = scheduleWindow();
  const from = Math.max(days[0].from, Math.floor(Date.now() / 1000));
  const to = days[6].to;
  const seen = new Set();
  const out = [];
  (mediaList || []).forEach((m) => {
    const at = m?.nextAiringEpisode?.airingAt;
    if (!at || at < from || at >= to) return;
    if (seen.has(m.id)) return;
    seen.add(m.id);
    out.push({
      media: m,
      entry: entryFor ? entryFor(m) : null,
      airingAt: at,
      episode: m.nextAiringEpisode.episode,
    });
  });
  return out.sort((a, b) => a.airingAt - b.airingAt);
}

// The 100 most popular currently-releasing anime, as two aliased pages in one
// round trip. No season filter: long-runners like One Piece carry the
// seasonYear they started in, so filtering by season would drop exactly the
// shows people most expect on a schedule. Signed in, your own Watching list
// is merged in: a less popular show you follow is "airing" too, and All
// airing listed fewer of your shows than My List.
const ALL_AIRING_QUERY = `query {
  ${[1, 2].map(p => `p${p}: Page(page: ${p}, perPage: 50) {
    media(status: RELEASING, type: ANIME, sort: POPULARITY_DESC, isAdult: false) { ${SCHEDULE_MEDIA_FIELDS} }
  }`).join('\n  ')}
}`;

let scheduleReqId = 0;
// Which account state the schedule on screen was drawn for; see
// syncScheduleAuth.
let scheduleAuth = '';
function scheduleAuthState() {
  if (!state.accessToken) return 'guest';
  if (state.user) return `user:${state.user.id}`;
  return window.__anilogViewerFailed ? 'offline' : 'waiting';
}

// opts.fresh: past the cache (Retry). opts.priority: 'low' from the idle
// preload, carried to every request.
async function loadSchedule(opts = {}) {
  const myReq = ++scheduleReqId;
  const body = document.getElementById('schedule-days');
  const rail = document.getElementById('day-rail');
  if (!body || !rail) return;
  const scope = scheduleScope();
  scheduleAuth = scheduleAuthState();
  const reqOpts = (extra) => ({ fresh: !!opts.fresh, ...(opts.priority ? { priority: opts.priority } : {}), ...extra });

  if (scope === 'mine' && !state.user) {
    rail.innerHTML = '';
    // A token whose account didn't load is a connection problem, not a
    // signed-out user: telling them to sign in sent them to redo OAuth,
    // which can't fix an unreachable API.
    if (scheduleAuth === 'offline') {
      body.innerHTML = `<div class="state-panel" role="status">
        <p class="state-panel-text">Couldn't reach AniList to load your list.</p>
        <button class="retry-btn" type="button">Retry</button>
      </div>`;
      body.querySelector('.retry-btn').addEventListener('click', () => fetchViewer({ fresh: true }));
      return;
    }
    // Still finding out who you are: placeholders, and syncScheduleAuth
    // draws the schedule when the account arrives.
    skeletonFillRows(body, 5);
    return;
  }

  if (!body.querySelector('.list-row-wrap')) {
    skeletonFillRows(body, 5);
    body.insertAdjacentHTML('afterbegin', apiWaitHtml());
    paintApiWait();
  }

  if (scope === 'mine') {
    const paint = (result) => {
      if (scheduleReqId !== myReq) return;
      if (!result?.MediaListCollection) return paintSchedule(null);
      // Index once. Walking the list per media turned this into an O(n²) pass
      // over a few hundred entries for no reason.
      const byId = scheduleWatching = watchingNow(result);
      paintSchedule(airingItemsFrom([...byId.values()].map(e => e.media), (m) => byId.get(m.id) || null));
    };
    const data = await anilist(WATCHING_QUERY, { userId: state.user.id }, reqOpts({ onFresh: paint }));
    paint(data);
    return;
  }

  let all = null;
  let mine = null;
  const paint = () => {
    if (scheduleReqId !== myReq) return;
    if (!all?.p1) return paintSchedule(null);
    const mineById = scheduleWatching = watchingNow(mine);
    paintSchedule(airingItemsFrom(
      [...(all.p1?.media || []), ...(all.p2?.media || []), ...[...mineById.values()].map(e => e.media)],
      (m) => mineById.get(m.id) || (m.mediaListEntry?.id ? { ...m.mediaListEntry, media: m } : null),
    ));
  };
  const [a, w] = await Promise.all([
    anilist(ALL_AIRING_QUERY, {}, reqOpts({ onFresh: (d) => { if (d?.p1) { all = d; paint(); } } })),
    state.user
      ? anilist(WATCHING_QUERY, { userId: state.user.id }, reqOpts({ onFresh: (d) => { if (d) { mine = d; paint(); } } }))
      : null,
  ]);
  all = a;
  mine = w;
  paint();
}

// The account arriving (or leaving) while the schedule is up. On a first
// launch after sign-in there's a token but no account yet; the schedule drew
// its placeholders and nothing ever redrew it. Called from updateAuthUI.
function syncScheduleAuth() {
  if (state.activeTab !== 'seasonal' || state.seasonalView !== 'schedule') return;
  if (scheduleAuthState() === scheduleAuth) return;
  updateSeasonalHeader();
  applySeasonalView();
  loadSchedule();
}

let scheduleItems = [];
let scheduleWatching = new Map();   // mediaId → entry, as last drawn
// Your in-progress shows by id, without any you've just dropped or removed.
function watchingNow(result) {
  return new Map(watchingEntries(result).filter((e) => {
    const edit = recentListEdit(e.media.id);
    return !edit || WATCHING_STATUSES.includes(edit.status);
  }).map((e) => [e.media.id, e]));
}
// A show that joined or left Watching joins or leaves the schedule on screen.
function syncScheduleMembership(mediaId, entry) {
  if (state.activeTab !== 'seasonal' || state.seasonalView !== 'schedule' || !state.user) return;
  const item = scheduleItems.find((it) => it.media?.id === mediaId);
  const watchingIt = !!entry && WATCHING_STATUSES.includes(entry.status);
  if (scheduleWatching.has(mediaId) !== watchingIt || (item && !!item.entry !== !!entry)) loadSchedule();
}

let dayObserver = null;

function paintSchedule(items) {
  const body = document.getElementById('schedule-days');
  const rail = document.getElementById('day-rail');
  if (!body || !rail) return;

  // A failed request is not an empty week.
  if (items === null) {
    rail.innerHTML = '';
    body.innerHTML = `<div class="state-panel" role="status">
      <p class="state-panel-text">Couldn't load the schedule.</p>
      <button class="retry-btn" type="button">Retry</button>
    </div>`;
    body.querySelector('.retry-btn')?.addEventListener('click', () => loadSchedule({ fresh: true }));
    return;
  }

  scheduleItems = items;
  const days = scheduleWindow();
  const byDay = days.map(d => items.filter(it => it.airingAt >= d.from && it.airingAt < d.to));

  // Only days that have something airing. Four "Nothing airing" headings in a
  // row pushed the week's actual episodes below the fold to say nothing. The
  // index stays the day's place in the week, so chips and headings still pair.
  const busy = days.map((d, i) => i).filter(i => byDay[i].length);

  if (UI_NEW) rail.innerHTML = weekRailHtml(days, byDay);
  else rail.innerHTML = busy.map((i, n) => `
    <button type="button" class="chip day-chip${n === 0 ? ' active' : ''}" data-day="${i}"${n === 0 ? ' aria-current="true"' : ''}
      aria-label="${escapeHtml(days[i].title)}, ${byDay[i].length} ${byDay[i].length === 1 ? 'episode' : 'episodes'}">
      ${escapeHtml(days[i].chip)}<span class="chip-n" aria-hidden="true">${byDay[i].length}</span>
    </button>`).join('');

  if (!items.length) {
    body.innerHTML = `<div class="state-panel" role="status"><p class="state-panel-text">${
      scheduleScope() === 'mine'
        ? 'Nothing from your list airs in the next 7 days.'
        : 'Nothing airing in the next 7 days.'
    }</p></div>`;
    return;
  }

  body.innerHTML = busy.map((i) => `
    <div class="sched-day" id="sched-day-${i}" data-day="${i}">
      <div class="section-header">
        <h2 class="section-title">${escapeHtml(days[i].title)}</h2>
        <span class="section-count">${byDay[i].length} ${byDay[i].length === 1 ? 'episode' : 'episodes'}</span>
      </div>
      <div class="list-rows">${byDay[i].map(renderScheduleRow).join('')}</div>
    </div>`).join('');

  wireScheduleRows(body);
  observeScheduleDays(body);
}

// On-list rows get the full My List treatment, swipe included — it's the same
// row, so it should do the same thing. Rows for shows you don't track have no
// entry to change, so tapping through is their only action.
function renderScheduleRow(item) {
  const entry = item.entry || { id: null, status: null, score: 0, progress: 0, media: item.media };
  return renderListEntryRow(entry, {
    lead: scheduleLead(item),
    episode: item.episode,
    bare: !item.entry,
  });
}

// The same line for a row's first paint and its repaint after a +1.
function scheduleLead(item) {
  return `<span class="row-time">${escapeHtml(formatClock(item.airingAt))}</span>${UI_NEW ? soonLabel(item.airingAt) : ''}`;
}

function wireScheduleRows(body) {
  body.querySelectorAll('.list-row-wrap').forEach((wrap) => {
    const id = parseInt(wrap.dataset.mediaId, 10);
    const item = scheduleItems.find(it => it.media?.id === id);
    if (!item) return;
    if (item.entry) {
      // Keep the airing time and episode on the row when a swipe repaints it,
      // or a +1 would silently turn a schedule row into a My List row.
      attachListRowHandlers(wrap, item.entry, {
        lead: scheduleLead(item),
        episode: item.episode,
      });
    } else {
      wrap.querySelector('.list-row')?.addEventListener('click', () => openMedia(id));
    }
  });
}

// One chip is the day you're looking at: highlighted, aria-current, and
// scrolled into the rail. At 360px the rail is wider than the screen, and the
// highlight used to move off its edge while the rail stayed put.
//
// The rail is scrolled by hand rather than with scrollIntoView, which scrolls
// every scrollable ancestor — the document too — and drags the whole .app
// frame out from under the layout.
function setActiveDay(day) {
  const rail = document.getElementById('day-rail');
  if (!rail) return;
  let chip = null;
  rail.querySelectorAll('.day-chip').forEach((c) => {
    const on = c.dataset.day === day;
    c.classList.toggle('active', on);
    if (on) { c.setAttribute('aria-current', 'true'); chip = c; } else c.removeAttribute('aria-current');
  });
  if (chip && rail.scrollWidth > rail.clientWidth) {
    rail.scrollTo({ left: chip.offsetLeft - (rail.clientWidth - chip.offsetWidth) / 2, behavior: scrollBehavior() });
  }
}

// While a tapped chip's smooth scroll is under way, the days it passes are
// not "the one you're looking at"; the tapped one is already lit.
let dayJumping = false;

// The rail tracks what you're looking at. An IntersectionObserver on the seven
// day headings rather than a scroll listener: the listener would have to
// measure all seven on every frame of a scroll, which is exactly the kind of
// per-frame work the rest of the app has been stripped of.
function observeScheduleDays(body) {
  if (dayObserver) dayObserver.disconnect();
  const content = document.getElementById('content');
  if (!('IntersectionObserver' in window) || !content) return;
  // The active day is the LAST section whose heading has passed under the
  // rail, not the first one intersecting a band — the first one crossing a
  // band can be a day further down while you're plainly looking at the top.
  // With none passed yet, it's the first day shown. Scrolled to the very
  // bottom, it's the last day: a short last day never reaches the rail, and
  // could never be chosen.
  //
  // Reading seven rects inside the observer is fine: it only runs when a
  // section enters, leaves or is fully shown, not on every scroll frame.
  const markActive = () => {
    if (dayJumping) return;
    const rail = document.getElementById('day-rail');
    const sections = body.querySelectorAll('.sched-day');
    const line = content.getBoundingClientRect().top + (rail?.offsetHeight || 0) + 4;
    let active = sections[0]?.dataset.day;
    sections.forEach((el) => {
      if (el.getBoundingClientRect().top <= line) active = el.dataset.day;
    });
    if (content.scrollTop > 0 && content.scrollTop + content.clientHeight >= content.scrollHeight - 2) {
      active = sections[sections.length - 1]?.dataset.day;
    }
    if (active !== undefined) setActiveDay(active);
  };
  dayObserver = new IntersectionObserver(markActive, { root: content, threshold: [0, 1] });
  body.querySelectorAll('.sched-day').forEach(el => dayObserver.observe(el));
  dayObserver.markActive = markActive;
}
// Reaching the bottom crosses no section edge when the last days are already
// in full view, so the observer stays quiet; the end of a scroll settles it.
// One event per gesture, not per frame.
document.getElementById('content')?.addEventListener('scrollend', () => {
  if (state.activeTab === 'seasonal' && state.seasonalView === 'schedule') dayObserver?.markActive?.();
}, { passive: true });

// Jump to a day. Sets scrollTop by hand rather than calling scrollIntoView,
// for the reason setActiveDay gives. The tapped chip lights up at once: the
// observer only fires as sections cross the edge mid-animation, never when it
// ends, so the highlight used to trail one day behind the tap.
document.getElementById('day-rail')?.addEventListener('click', (e) => {
  const chip = e.target.closest('.day-chip');
  if (!chip) return;
  const target = document.getElementById('sched-day-' + chip.dataset.day);
  const content = document.getElementById('content');
  const rail = document.getElementById('day-rail');
  if (!target || !content) return;
  setActiveDay(chip.dataset.day);
  const offset = target.getBoundingClientRect().top
    - content.getBoundingClientRect().top
    - (rail?.offsetHeight || 0);
  const top = Math.max(0, Math.min(content.scrollTop + offset, content.scrollHeight - content.clientHeight));
  if (Math.abs(top - content.scrollTop) < 1) return;
  dayJumping = true;
  let done = false;
  const settle = () => {
    if (done) return;
    done = true;
    dayJumping = false;
    content.removeEventListener('scrollend', settle);
    // Where it landed decides, except that the tapped day stays lit when it
    // is too short to reach the rail (the last one, at the bottom).
    const at = chip.dataset.day;
    dayObserver?.markActive?.();
    if (target.getBoundingClientRect().top <= content.getBoundingClientRect().top + (rail?.offsetHeight || 0) + 4
      || content.scrollTop + content.clientHeight >= content.scrollHeight - 2) setActiveDay(at);
  };
  content.addEventListener('scrollend', settle);
  setTimeout(settle, 1200);   // no scrollend in some engines
  content.scrollTo({ top, behavior: scrollBehavior() });
});

// ============ SEASON / YEAR JUMP PICKER ============
// The arrows step one season at a time, which is right for browsing but
// hopeless for "show me 2013" — that's 50-odd taps. Tapping the title opens
// this instead.
//
// Interaction: a season chip only sets the pending choice and leaves the
// sheet open, because picking a season alone is rarely the whole intent. A
// year applies both and closes, so the common case (jump to a year) stays a
// single tap. The heading tracks the pending pair so it's always clear what
// tapping a year will actually load.

let seasonPickSeason = null;

// The same range the arrows keep to (seasonBounds).
function seasonPickerYears() {
  const years = [];
  for (let y = state.seasonYear + 1; y >= SEASON_PICKER_MIN_YEAR; y--) years.push(y);
  return years;
}

function renderSeasonPicker() {
  document.getElementById('season-modal-title').textContent =
    `${capitalize(seasonPickSeason)} ${shownSeason.year}`;
  syncSeasonChips();
  document.getElementById('season-years').innerHTML = seasonPickerYears().map((y) => {
    const on = y === shownSeason.year;
    return `<button type="button" class="season-year${on ? ' active' : ''}" aria-pressed="${on}" data-year="${y}">${y}</button>`;
  }).join('');
}

function syncSeasonChips() {
  document.getElementById('season-chips').innerHTML = SEASONS_ORDER.map((s) => {
    const on = s === seasonPickSeason;
    return `<button type="button" class="season-chip${on ? ' active' : ''}" aria-pressed="${on}" data-season="${s}">${capitalize(s)}</button>`;
  }).join('');
}

function openSeasonModal() {
  seasonPickSeason = shownSeason.season;
  renderSeasonPicker();
  document.getElementById('season-modal').classList.add('visible');
  centreActiveYear();
}

// Land on the current year rather than at the top of a 60-entry list.
//
// Sets scrollTop by hand rather than calling scrollIntoView(): that scrolls
// EVERY scrollable ancestor, and the document is one of them. It dragged the
// whole .app frame ~600px up the page, pushing the modal off the top of the
// screen and revealing the overlays that sit below .app in the DOM — the
// picker appeared to open onto a stray Voice Actor page.
//
// Rect maths rather than offsetTop, because .season-years isn't positioned,
// so its children measure against .modal-backdrop instead of the list.
function centreActiveYear() {
  const list = document.getElementById('season-years');
  const active = list?.querySelector('.season-year.active');
  if (!list || !active) return;
  const listBox = list.getBoundingClientRect();
  const activeBox = active.getBoundingClientRect();
  list.scrollTop += (activeBox.top - listBox.top) - (listBox.height - activeBox.height) / 2;
}

function closeSeasonModal() {
  document.getElementById('season-modal').classList.remove('visible');
}
window.closeSeasonModal = closeSeasonModal;

document.getElementById('seasonal-picker-btn')?.addEventListener('click', openSeasonModal);

// A season chip changes the heading and the chips; the year list (and where
// it's scrolled to) stays as it is.
document.getElementById('season-chips')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.season-chip');
  if (!btn) return;
  seasonPickSeason = btn.dataset.season;
  document.getElementById('season-modal-title').textContent =
    `${capitalize(seasonPickSeason)} ${shownSeason.year}`;
  syncSeasonChips();
  document.querySelector(`#season-chips [data-season="${seasonPickSeason}"]`)?.focus();
});

document.getElementById('season-years')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.season-year');
  if (!btn) return;
  const year = parseInt(btn.dataset.year, 10);
  if (!year) return;
  shownSeason.season = seasonPickSeason;
  shownSeason.year = year;
  closeSeasonModal();
  loadSeasonal();
});

// ============ SORT PICKER MODAL (shared) ============
let _sortOnSelect = null;
function openSortModal(currentValue, onSelect, title, options) {
  _sortOnSelect = onSelect;
  document.getElementById('sort-modal-title').textContent = title || (UI_NEW ? 'Sort by' : 'Sort By');
  const list = document.getElementById('sort-list');
  const check = '<svg class="sort-option-check" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>';
  const opts = options || MEDIA_SORT_OPTIONS;
  // An option may carry a count — My List's lists do — shown before the tick.
  // null means "not known yet", which shows nothing rather than a zero.
  // Buttons, so the sheet works from a keyboard; aria-pressed says which one
  // is current, which the tick only showed.
  list.innerHTML = opts.map(o => `
    <button type="button" class="sort-option" data-value="${escapeHtml(String(o.value))}" aria-pressed="${o.value === currentValue}">
      <span class="sort-option-name">${escapeHtml(o.label)}</span>${UI_NEW ? sortHintHtml(o.value) : ''}
      ${o.count !== undefined && o.count !== null ? `<span class="sort-option-count">${formatNum(o.count)}</span>` : ''}
      ${o.value === currentValue ? check : ''}
    </button>
  `).join('');
  document.getElementById('sort-modal').classList.add('visible');
}
function closeSortModal() {
  document.getElementById('sort-modal').classList.remove('visible');
}
// Delegated: the list is rebuilt on every opening.
document.getElementById('sort-list')?.addEventListener('click', (e) => {
  const el = e.target.closest('.sort-option');
  if (!el) return;
  const v = el.dataset.value;
  const fn = _sortOnSelect;
  closeSortModal();
  if (fn) fn(v);
});

// Wire seasonal sort button (after openSortModal & labelForSort exist)
// An icon button, as on List; its label keeps the current sort for a screen reader.
const syncSeasonalSortLabel = () => document.getElementById('seasonal-sort-btn')
  .setAttribute('aria-label', `Sort: ${labelForSort(state.seasonalSort)}`);
syncSeasonalSortLabel();
document.getElementById('seasonal-sort-btn').addEventListener('click', () => {
  openSortModal(state.seasonalSort, (newSort) => {
    // The ticked one again: nothing to change, and reloading would drop the
    // pages past the first and the place on the page.
    if (newSort === state.seasonalSort) return;
    state.seasonalSort = newSort;
    syncSeasonalSortLabel();
    savePrefs();
    loadSeasonal();
  });
});

// ============ MY LIST CONTROLS ============
// Which list is the bar's title, a dropdown; sort and list/grid sit beside it.

// Counts per status, for the chips. Its own lean query — every entry's status
// and nothing else — rather than the full list, which only ever holds one
// status at a time. Custom lists are skipped because their entries already
// appear under their real status, so counting them would double up.
const LIST_COUNTS_QUERY = `query ($userId: Int) {
  MediaListCollection(userId: $userId, type: ANIME) {
    lists { isCustomList entries { mediaId status } }
  }
}`;

let listCounts = null;
let listCountsBase = null;   // the last count response, re-counted after an edit
let countsReqId = 0;

// List edits made on this device, by show: { status, at, held }. status null =
// removed. Laid over every count and list read, because a read can still carry
// the old membership — served from cache while it refreshes, or in flight
// when the write landed — and the counts can't be patched in the cache (their
// entries carry no media node). An edit is trusted for two minutes, by which
// time any read has caught up; a queued one (held) until it syncs.
const recentListEdits = new Map();
const RECENT_EDIT_MS = 2 * 60 * 1000;
function recentListEdit(mediaId) {
  const r = recentListEdits.get(mediaId);
  if (r && !r.held && Date.now() - r.at > RECENT_EDIT_MS) { recentListEdits.delete(mediaId); return null; }
  return r || null;
}

// own false: a friend's lists, which your edits have nothing to do with.
function countByStatus(result, own = true) {
  const statusOf = new Map();
  const anon = [];
  (result?.MediaListCollection?.lists || []).forEach((l) => {
    // Custom lists count too: a show hidden from the status lists is only
    // there. The Map keeps the rest from counting twice.
    (l?.entries || []).forEach((e) => {
      if (!e?.status) return;
      if (e.mediaId) statusOf.set(e.mediaId, e.status);
      else if (!l.isCustomList) anon.push(e.status);   // a copy cached before mediaId was asked for
    });
  });
  // Without ids (a copy cached before mediaId was asked for) an edit can't be
  // matched to its entry, and laying it over would count the show twice.
  if (own && !anon.length) recentListEdits.forEach((_, mid) => {
    const r = recentListEdit(mid);
    if (!r) return;
    if (r.status) statusOf.set(mid, r.status);
    else statusOf.delete(mid);
  });
  const counts = {};
  let total = 0;
  [...statusOf.values(), ...anon].forEach((st) => {
    counts[st] = (counts[st] || 0) + 1;
    total++;
  });
  counts.ALL = total;
  return counts;
}

// Low priority: the rows are what you're waiting for, and the chips are
// already usable without their numbers. A write marks this key stale, and a
// write-expired key is refreshed at normal priority (see anilist), so the
// counts follow an add or a status change; recentListEdits makes them right
// in the meantime.
async function loadListCounts() {
  if (!state.user) return;
  const myReq = ++countsReqId;
  const data = await anilist(LIST_COUNTS_QUERY, { userId: state.user.id }, {
    priority: 'low',
    onFresh: (fresh) => { if (countsReqId === myReq) paintCounts(fresh); },
  });
  if (countsReqId !== myReq) return;
  paintCounts(data);
}

// A failed count is not a zero. Leave the rail as it was — labels alone, or the
// last good numbers — rather than telling someone with 198 completed shows
// that they have none.
function paintCounts(result) {
  if (!result?.MediaListCollection) return;
  listCountsBase = result;
  listCounts = countByStatus(result);
  renderListTitle();
}

// The bar title is the list's name and its count, and opens the picker.
function renderListTitle() {
  const label = document.getElementById('list-status-label');
  const count = document.getElementById('list-status-count');
  if (label) label.textContent = listStatusLabel(state.listStatus);
  if (count) {
    // Blank until the counts are known (and if they fail); once they are, a
    // list with nothing on it is 0, as the sheet says — not blank.
    const n = listCounts ? (listCounts[state.listStatus] || 0) : null;
    count.textContent = n === null ? '' : formatNum(n);
  }
  if (UI_NEW) paintLibraryRail();
}

// The same sheet Sort uses, so the two dropdowns on Home behave identically —
// with each list's count alongside its name, which is what the chips offered.
document.getElementById('list-status-btn')?.addEventListener('click', () => {
  const options = LIST_STATUS_OPTIONS.map((o) => ({
    ...o,
    count: listCounts ? (listCounts[o.value] || 0) : null,
  }));
  openSortModal(state.listStatus, (v) => {
    if (v === state.listStatus) return;
    state.listStatus = v;
    savePrefs();
    renderListTitle();
    if (state.user) loadMyList();
  }, 'My List', options);
});

const listSortBtn = document.getElementById('list-sort-btn');
// The visible "Sort: Score" label is gone, so the button says it instead.
function syncListSortLabel() {
  listSortBtn?.setAttribute('aria-label', `Sort: ${listSortLabel(state.listSort)}`);
}
listSortBtn?.addEventListener('click', () => {
  openSortModal(state.listSort, (v) => {
    state.listSort = v;
    savePrefs();
    syncListSortLabel();
    if (state.user) loadMyList();
  }, UI_NEW ? 'Sort by' : 'Sort My List', LIST_SORT_OPTIONS);
});

renderListTitle();
syncListSortLabel();

// ============ MY LIST (authenticated) ============
const PROFILE_ICON = '<svg width="36" height="36" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>';
const OFFLINE_ICON = '<svg width="28" height="28" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 1l22 22"/><path d="M16.7 13.7a5 5 0 0 0-7.4 0"/><path d="M5 10.5a10 10 0 0 1 3-2"/><path d="M19.6 10.5a10 10 0 0 0-4.3-2.6"/><path d="M12 20h.01"/></svg>';

// The Profile hero, in the same three states as Home (see below): signed in,
// signed out, and signed in but AniList hasn't answered — which is not
// "Guest", and offering to sign in again there can't fix a network problem.
// The fourth, "don't know yet", is a skeleton for the boot round trip.
function renderProfileCard(card, mode) {
  if (card.dataset.mode === mode && mode !== 'user') return;
  card.dataset.mode = mode;
  if (mode === 'user') {
    const u = state.user;
    const avatar = safeImageUrl(u.avatar?.large || u.avatar?.medium);
    // The counts are a dash until they land, rather than a bare "Following".
    card.innerHTML = `
      <div class="empty-icon profile-avatar">
        ${avatar ? `<img src="${escapeHtml(avatar)}" alt="">` : PROFILE_ICON}
      </div>
      <div class="empty-title">${escapeHtml(u.name)}</div>
      <div class="profile-follow">
        <button type="button" class="profile-follow-btn" data-follow="following"><strong id="hero-following-n">–</strong> Following</button>
        <button type="button" class="profile-follow-btn" data-follow="followers"><strong id="hero-followers-n">–</strong> Followers</button>
      </div>`;
    card.querySelectorAll('.profile-follow-btn').forEach((b) => {
      b.addEventListener('click', () => openFollowList(b.dataset.follow));
    });
    if (followData) paintFollow(followData);
  } else if (mode === 'offline') {
    card.innerHTML = `
      <div class="empty-icon">${OFFLINE_ICON}</div>
      <div class="empty-title">Couldn't reach AniList</div>
      <div class="empty-text">You're still signed in — your profile shows up as soon as AniList answers.</div>
      <button class="btn-primary" type="button" id="profile-retry-btn">Try again</button>`;
    card.querySelector('#profile-retry-btn').addEventListener('click', retryViewer);
  } else if (mode === 'pending') {
    card.innerHTML = `
      <div class="empty-icon profile-avatar skeleton"></div>
      <div class="skeleton skel-line skel-profile-name"></div>`;
  } else {
    card.innerHTML = `
      <div class="empty-icon profile-avatar">${PROFILE_ICON}</div>
      <div class="empty-title">Guest</div>
      <div class="empty-text">Sign in with AniList to sync your library across devices.</div>
      <button class="btn-primary" type="button" id="profile-signin-btn">Sign in with AniList</button>`;
    card.querySelector('#profile-signin-btn').addEventListener('click', () => signIn());
  }
}

// "Try again" on Home's and Profile's couldn't-reach-AniList panels.
async function retryViewer(e) {
  const btn = e?.currentTarget;
  if (btn) { btn.disabled = true; btn.textContent = 'Retrying…'; }
  try {
    const ok = await fetchViewer({ fresh: true });
    if (!ok) showToast('Still can’t reach AniList');
  } finally {
    if (btn?.isConnected) { btn.disabled = false; btn.textContent = 'Try again'; }
  }
}

function updateAuthUI() {
  const card = document.getElementById('profile-card');
  if (!card) return;
  const signedIn = !!state.user;
  const hasToken = !!state.accessToken;
  // A Viewer fetch has to come back empty before this says "offline"; until
  // then a token without a profile is just the boot round trip.
  const knownOffline = hasToken && !signedIn && window.__anilogViewerFailed === true;
  renderProfileCard(card, signedIn ? 'user' : knownOffline ? 'offline' : hasToken ? 'pending' : 'guest');
  const account = document.getElementById('account-group');
  if (account) account.hidden = !state.user;
  const signoutSub = document.getElementById('signout-sub');
  if (signoutSub) signoutSub.textContent = state.user ? `Signed in as ${state.user.name}` : '';
  // Three states, not two. A token that exists but whose Viewer fetch failed
  // is a connection problem — showing "Sign in to see your list" there claims
  // the user is signed out, which is both wrong and actively unhelpful: the
  // obvious response is to redo OAuth, which cannot fix an unreachable API.
  // And a fourth, "don't know yet": keying the offline panel purely on "token
  // but no user" flashed "Couldn't reach AniList" on every healthy launch.
  const homeEmpty = document.getElementById('home-empty');
  const homeOffline = document.getElementById('home-offline');
  const myGrid = document.getElementById('my-list-grid');
  if (homeEmpty) homeEmpty.hidden = signedIn || hasToken;
  if (homeOffline) homeOffline.hidden = !knownOffline;
  if (myGrid) myGrid.hidden = !signedIn;
  syncScheduleAuth();
  if (UI_NEW) {
    document.getElementById('lib-tools').hidden = !signedIn;
    if (state.activeTab === 'today' && scheduleAuthState() !== todayMode) loadToday();
  }
  // The bar's sort and view controls and the status rail act on a list a
  // guest doesn't have.
  const listActions = document.getElementById('list-actions');
  if (listActions) listActions.hidden = !signedIn;
  // Signed in, the title is the list picker; a guest has no list to pick.
  const titleBtn = document.getElementById('list-status-btn');
  const titleStatic = document.getElementById('list-title-static');
  if (titleBtn) titleBtn.hidden = !signedIn;
  if (titleStatic) titleStatic.hidden = signedIn;
  // Statistics are a projection of a signed-in library — for a guest the block
  // could only ever be zeroes.
  const statsSection = document.getElementById('stats-section');
  if (statsSection) statsSection.hidden = !signedIn;
  // Signed in while Profile was already open (a slow boot, or Profile as the
  // landing tab): switchTab's load ran before there was a user to load for.
  if (signedIn && state.activeTab === 'profile' && !document.querySelector('#stats-body > *')) {
    loadProfileStats();
    if (!followData) loadFollowing();
  }

  // Signing in or out changes whether there's a token to reveal.
  refreshSetupCodes();
}

// ============ FOLLOWING / FOLLOWERS ============
// Who you follow and who follows you, as on your AniList profile. The counts
// sit under your name on Profile and arrive with one low-priority request when
// the tab opens; tapping either opens the full list as its own page, switched
// between the two at the top. Each person opens their profile.
const FOLLOW_PER_PAGE = 50;
const FOLLOW_FIELDS = 'id name avatar { medium large }';
const FOLLOW_QUERY = `query ($id: Int!) {
  following: Page(perPage: ${FOLLOW_PER_PAGE}) {
    pageInfo { total hasNextPage }
    following(userId: $id, sort: [USERNAME]) { ${FOLLOW_FIELDS} }
  }
  followers: Page(perPage: ${FOLLOW_PER_PAGE}) {
    pageInfo { total hasNextPage }
    followers(userId: $id, sort: [USERNAME]) { ${FOLLOW_FIELDS} }
  }
}`;
// One list's later pages, for Load more.
const followPageQuery = (kind) => `query ($id: Int!, $page: Int) {
  ${kind}: Page(page: $page, perPage: ${FOLLOW_PER_PAGE}) {
    pageInfo { total hasNextPage }
    ${kind}(userId: $id, sort: [USERNAME]) { ${FOLLOW_FIELDS} }
  }
}`;
let followingReqId = 0;
// { following: { people, total, hasNext, page }, followers: {…} }, or null
// until the first request succeeds.
let followData = null;
let followTab = 'following';
// The last load failed and there's nothing to show: the page says so, with a
// Retry, instead of skeleton rows forever.
let followFailed = false;

// opts.fresh: from a Retry tap — skip the cache, go to the network.
async function loadFollowing(opts = {}) {
  if (!state.user) return;
  const myReq = ++followingReqId;
  followFailed = false;
  if (opts.fresh) renderFollowListIfOpen();
  const data = await anilist(FOLLOW_QUERY, { id: state.user.id }, {
    priority: opts.fresh ? undefined : 'low',
    fresh: !!opts.fresh,
    onFresh: (fresh) => { if (followingReqId === myReq) paintFollow(fresh); },
  });
  if (followingReqId !== myReq) return;
  followFailed = !(data?.following && data?.followers) && !followData;
  paintFollow(data);
}

const isFollowListOpen = () => document.getElementById('follow-overlay')?.classList.contains('visible');

function paintFollow(data) {
  // A failed request is not "you follow nobody": keep what's up, or say so.
  if (data?.following && data?.followers) {
    const list = (k) => {
      const people = (data[k][k] || []).filter(u => u?.id && u?.name);
      const total = data[k].pageInfo?.total ?? people.length;
      const had = followData?.[k];
      // Pages loaded with Load more stay loaded when Profile is revisited and
      // page 1 comes back the same: rebuilding from page 1 dropped them.
      if (had && had.page > 1 && had.total === total
        && people.every((u, i) => had.people[i]?.id === u.id)) return had;
      return { people, total, hasNext: !!data[k].pageInfo?.hasNextPage, page: 1 };
    };
    followData = { following: list('following'), followers: list('followers') };
    followFailed = false;
  }
  if (followData) followFailed = false;
  ['following', 'followers'].forEach((k) => {
    const n = followData ? formatNum(followData[k].total) : '–';
    const seg = document.getElementById(`${k}-count`);
    const hero = document.getElementById(`hero-${k}-n`);
    if (seg) seg.textContent = n;
    if (hero) hero.textContent = n;
  });
  renderFollowListIfOpen();
}

function renderFollowListIfOpen() {
  if (document.getElementById('follow-overlay')?.classList.contains('visible')) renderFollowList();
}

function openFollowList(tab) {
  followTab = tab;
  openPage('follow-overlay');
  document.querySelector('#follow-overlay .overlay-body').scrollTop = 0;
  renderFollowList();
  // Opened before the counts landed (or after they failed): ask now, past
  // the cache if the last try failed.
  if (!followData) loadFollowing({ fresh: followFailed });
}

function renderFollowList() {
  const list = document.getElementById('follow-list');
  const title = document.getElementById('follow-title');
  if (!list) return;
  syncSegState('follow-seg', 'follow', followTab);
  if (title) title.textContent = followTab === 'following' ? 'Following' : 'Followers';
  if (!followData) {
    if (followFailed) {
      list.innerHTML = `<div class="state-panel" role="status">
        <p class="state-panel-text">Couldn't load this list.</p>
        <button class="retry-btn" type="button" id="follow-retry">Retry</button>
      </div>`;
      document.getElementById('follow-retry').addEventListener('click', () => loadFollowing({ fresh: true }));
      return;
    }
    list.innerHTML = followingReqId
      ? Array(6).fill(`<div class="follow-row"><span class="follow-row-avatar skeleton"></span><span class="skeleton skel-line-sm"></span></div>`).join('')
      : '';
    return;
  }
  const d = followData[followTab];
  if (!d.people.length) {
    list.innerHTML = `<div class="state-panel" role="status"><p class="state-panel-text">${followTab === 'following'
      ? "You're not following anyone yet. Follow people on AniList and they'll show up here."
      : 'Nobody follows you yet.'}</p></div>`;
    return;
  }
  list.innerHTML = d.people.map((u) => `
    <button class="follow-row user-tap" type="button" data-user-id="${safeId(u.id)}" data-user-name="${escapeHtml(u.name)}">
      <span class="follow-row-avatar"${bgImageAttr(u.avatar?.medium || u.avatar?.large)}></span>
      <span class="follow-row-name">${escapeHtml(u.name)}</span>
      <svg class="follow-row-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
    </button>`).join('')
    + (d.hasNext ? '<button class="stat-more" type="button" id="follow-more">Load more</button>' : '');
  document.getElementById('follow-more')?.addEventListener('click', () => loadMoreFollow(followTab));
}

async function loadMoreFollow(kind) {
  const d = followData?.[kind];
  const btn = document.getElementById('follow-more');
  if (!d || !btn) return;
  btn.disabled = true;
  btn.textContent = 'Loading…';
  // After a failure the button reads "Retry", and a retry goes to the network.
  const data = await anilist(followPageQuery(kind), { id: state.user.id, page: d.page + 1 },
    { fresh: !!d.loadFailed });
  const page = data?.[kind];
  d.loadFailed = !page;
  if (!page) {
    btn.disabled = false;
    btn.textContent = "Couldn't load more. Retry";
    return;
  }
  d.page += 1;
  d.people = d.people.concat((page[kind] || []).filter(u => u?.id && u?.name));
  d.hasNext = !!page.pageInfo?.hasNextPage;
  if (followTab === kind) renderFollowList();
}

document.getElementById('follow-seg')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn || btn.dataset.follow === followTab) return;
  followTab = btn.dataset.follow;
  document.getElementById('follow-overlay').querySelector('.overlay-body').scrollTop = 0;
  renderFollowList();
});

document.getElementById('follow-list')?.addEventListener('click', (e) => {
  const el = e.target.closest('.user-tap');
  if (!el) return;
  const id = parseInt(el.dataset.userId, 10);
  if (id > 0 && el.dataset.userName) openUser(id, el.dataset.userName);
});

// ============ SETTINGS ============
// Opened from the gear on Profile, and from the push alerts that need it
// (the health toast, a re-link notification), which land on Profile first so
// Back goes where the gear is.
function openSettings() {
  if (state.activeTab !== 'profile') { closeAllPages(); switchTab('profile'); }
  openPage('settings-overlay');
  document.querySelector('#settings-overlay .overlay-body').scrollTop = 0;
  checkPushHealth();
}
document.getElementById('settings-btn')?.addEventListener('click', openSettings);
document.getElementById('signout-row')?.addEventListener('click', () => {
  // Signing out drops edits that haven't reached AniList yet, so say so.
  const waiting = pendingWriteCount();
  const what = waiting === 1 ? "1 change hasn't" : `${waiting} changes haven't`;
  if (waiting && !confirm(`${what} synced to AniList yet and will be lost. Sign out anyway?`)) return;
  closeOverlay('settings-overlay');
  signOut();
});

// ============ PROFILE STATISTICS ============
// Loaded when the Profile tab is opened, not at boot. The boot-time Viewer
// call is the first request the app makes and everything waits behind it, so
// the four extra field sets belong on a query nobody is waiting for.
let statsReqId = 0;

async function loadProfileStats(opts = {}) {
  const section = document.getElementById('stats-section');
  const body = document.getElementById('stats-body');
  if (!section || !body) return;
  if (!state.user) { section.hidden = true; return; }
  section.hidden = false;
  if (!body.querySelector('.stat-tiles') || body.querySelector('.skeleton')) {
    body.innerHTML = statsSkeleton();
  }

  const myReq = ++statsReqId;
  const q = `query ($id: Int) {
    User(id: $id) {
      id
      mediaListOptions { scoreFormat }
      statistics { anime { ${VIEWER_STATS_FIELDS} } }
      favourites { anime(perPage: 25) { pageInfo { total } nodes { ${MEDIA_FRAGMENT} } } }
    }
  }`;
  const paint = (r) => { paintStats(r?.User?.statistics?.anime, r?.User?.mediaListOptions?.scoreFormat); paintFavourites(r?.User); };
  const data = await anilist(q, { id: state.user.id }, {
    fresh: !!opts.fresh,
    onFresh: (fresh) => { if (statsReqId === myReq) paint(fresh); },
  });
  if (statsReqId !== myReq) return;
  paint(data);
}

// Your AniList favourites, as a carousel like the Search tab's. Rides on the
// statistics request. Hidden when you have none; on a failed request it keeps
// whatever it last showed rather than offering an empty row.
function paintFavourites(user) {
  const section = document.getElementById('favourites-section');
  const row = document.getElementById('favourites-carousel');
  const count = document.getElementById('favourites-count');
  if (!section || !row) return;
  const fav = user?.favourites?.anime;
  if (!fav) {
    if (!row.querySelector('.card')) section.hidden = true;
    return;
  }
  const nodes = (fav.nodes || []).filter(m => m?.id);
  section.hidden = !nodes.length;
  if (!nodes.length) return;
  if (count) count.textContent = formatNum(fav.pageInfo?.total || nodes.length);
  renderCarouselInto(row, nodes);
  if (UI_NEW) lightYou(nodes[0]);
}

function paintStats(s, scoreFormat) {
  const body = document.getElementById('stats-body');
  if (!body) return;
  // A failed request is not an empty profile — leave a previous paint alone
  // and offer a retry only when there's nothing to leave.
  if (!s) {
    if (body.querySelector('.stat-tiles') && !body.querySelector('.skeleton')) return;
    body.innerHTML = `<div class="state-panel is-inline" role="status">
      <p class="state-panel-text">Couldn't load your statistics.</p>
      <button class="retry-btn" type="button">Retry</button>
    </div>`;
    body.querySelector('.retry-btn')?.addEventListener('click', () => loadProfileStats({ fresh: true }));
    return;
  }

  body.innerHTML = statsHtml(s, undefined, scoreFormat);
}

// The statistics block, for you or for someone you follow — everything at
// once, no Show more. Three tiles; no mean score, which AniList gives on the
// account's own scale and which the score chart already shows the shape of.
// `scoreFormat` is the account's mediaListOptions.scoreFormat, which the
// score chart needs to read the scores at all (see renderStatHist).
function statsHtml(s, scoresLabel, scoreFormat) {
  return `
    <div class="stat-tiles">
      ${statTile(formatNum(s.count || 0), 'Titles')}
      ${statTile(formatNum(s.episodesWatched || 0), 'Episodes')}
      ${statTile(formatWatchTime(s.minutesWatched), 'Watched')}
    </div>
    ${renderStatStack(s.statuses)}
    ${renderStatHist(s.scores, scoresLabel, scoreFormat)}
    ${renderStatBars('Top genres', (s.genres || []).map(g => ({ name: g.genre, count: g.count })), 'genre')}
    ${renderStatBars('Formats', (s.formats || []).map(f => ({
      // The option list's own label, not capitalize() — that turns "TV"
      // into "Tv" and "TV_SHORT" into "Tv short".
      name: FORMAT_OPTIONS.find(o => o.value === f.format)?.label || capitalize(f.format),
      count: f.count,
    })), 'format')}
    ${renderStatBars('Release years', (s.releaseYears || []).map(y => ({ name: y.releaseYear, count: y.count })), 'year')}`;
}

// Every bar and column goes somewhere. A statistic you can't act on is just
// decoration, and the destinations already exist — the genre browser, the
// search tab's filters, and the list's own status/score views.
// Shared by your statistics and a friend's: a genre, format or year opens the
// same browse whoever's chart it's on.
function onStatRowClick(e) {
  const row = e.target.closest('.stat-bar-row');
  if (!row || row.disabled) return;
  const kind = row.dataset.statKind;
  const value = row.dataset.statValue;
  if (kind === 'genre') { openGenre(value, 'ANIME'); return; }
  // Formats and years land on Search with that one filter applied, which is
  // the browse those bars imply.
  Object.assign(searchFilters, blankFilters());
  searchInput.value = '';
  searchClear.classList.remove('visible');
  if (kind === 'format') {
    const match = FORMAT_OPTIONS.find(o => o.label.toLowerCase() === String(value).toLowerCase());
    if (match) searchFilters.formats = [match.value];
  } else if (kind === 'year') {
    searchFilters.year = parseInt(value, 10);
  }
  // From a friend's profile every page has to go, or Search opens under
  // them — under the show the profile was opened from, too.
  closeAllPages();
  switchTab('search');
  applyFilters();
}
document.getElementById('stats-body')?.addEventListener('click', onStatRowClick);


// ============ LIST ROWS: SWIPE, KEYS, REPAINT ============
// Each wired row remembers the entry it draws and its renderer options, so a
// list write made anywhere (the edit sheet, the detail page, a queued write
// syncing) can repaint it in place — see onListEntryChanged.
const rowRecords = new WeakMap();   // .list-row-wrap → { entry, opts }

// `opts` is forwarded to the row renderer on every repaint. My List passes
// its style; the schedule passes the airing time and episode, without which a
// +1 would quietly redraw a schedule row as a plain My List row.
function attachListRowHandlers(wrap, entry, opts) {
  const row = wrap.querySelector('.list-row');
  const actionAdd = wrap.querySelector('.list-row-action-add');
  const actionSub = wrap.querySelector('.list-row-action-sub');
  if (!row || !actionAdd || !actionSub) return;
  rowRecords.set(wrap, { entry, opts });
  let startX = 0, startY = 0, dx = 0;
  let isDragging = false, isHorizontal = false, dragged = false;
  let canAdd = true, canSub = true;
  const THRESHOLD = 72; // pixels of drag to trigger an action
  const STOP = 110;     // past this the row resists, so it never bares the empty track

  // Read from the record, not the closure: a repaint after a write updates
  // the record's entry, and the row's handlers outlive it.
  const current = () => rowRecords.get(wrap)?.entry || entry;
  // New offers every +1 back (logEpisode).
  const step = (delta) => {
    const now = rowRecords.get(wrap)?.opts || opts;
    if (UI_NEW) clearLogToasts();
    return UI_NEW && delta > 0 ? logEpisode(current(), wrap, now) : bumpProgress(current(), delta, wrap, now);
  };

  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // Capturing the pointer would retarget the button's click to the row.
    if (e.target.closest('.row-plus')) { dragged = false; return; }
    startX = e.clientX;
    startY = e.clientY;
    dx = 0;
    isDragging = true;
    isHorizontal = false;
    dragged = false;
    // A move that can't happen (+1 at the last episode, −1 at 0) neither arms
    // nor slides freely: its label dims and the row barely gives.
    const en = current();
    const p = listedProgress(en);
    const total = en.media?.episodes || 0;
    canAdd = !total || p < total;
    canSub = p > 0;
    actionAdd.classList.toggle('is-off', !canAdd);
    actionSub.classList.toggle('is-off', !canSub);
    row.classList.add('swiping');
    try { row.setPointerCapture(e.pointerId); } catch (_) {}
  });

  row.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    const cx = e.clientX, cy = e.clientY;
    const adx = Math.abs(cx - startX), ady = Math.abs(cy - startY);
    if (!isHorizontal) {
      if (ady > 8 && ady > adx) { isDragging = false; row.classList.remove('swiping'); return; }
      if (adx > 8) { isHorizontal = true; dragged = true; }
      else return;
    }
    dx = cx - startX;
    const allowed = dx < 0 ? canAdd : canSub;
    // Rubber band: 1:1 up to STOP, then a quarter; a disallowed direction
    // gives a quarter from the start.
    const mag = Math.abs(dx);
    const shown = !allowed ? mag * 0.25 : mag <= STOP ? mag : STOP + (mag - STOP) * 0.25;
    row.style.transform = `translateX(${Math.sign(dx) * shown}px)`;
    // Highlight the action that would fire on release
    actionAdd.classList.toggle('armed', canAdd && dx <= -THRESHOLD);
    actionSub.classList.toggle('armed', canSub && dx >= THRESHOLD);
  });

  const finish = () => {
    if (!isDragging) return;
    isDragging = false;
    row.classList.remove('swiping');
    actionAdd.classList.remove('armed');
    actionSub.classList.remove('armed');
    const finalDx = dx;
    row.style.transform = '';
    if (finalDx <= -THRESHOLD && canAdd) {
      step(+1);
    } else if (finalDx >= THRESHOLD && canSub) {
      step(-1);
    }
  };
  row.addEventListener('pointerup', finish);
  row.addEventListener('pointercancel', finish);

  // The keyboard's swipe: → is +1, ← is −1. Enter/Space open the show (the
  // delegated handler in MY LIST).
  row.addEventListener('keydown', (e) => {
    if (e.target !== row || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    step(e.key === 'ArrowRight' ? +1 : -1);
  });

  // Tap-to-open — suppress when we just dragged
  row.addEventListener('click', (e) => {
    if (dragged) { e.preventDefault(); e.stopPropagation(); dragged = false; return; }
    // The +1 button, or the tick that replaces it (which does nothing).
    const plus = e.target.closest('.row-plus');
    if (plus) {
      if (!plus.classList.contains('is-done')) step(+1);
      return;
    }
    openMedia(current().media.id);
  });
}

// Optimistic re-render of just this row. Swaps the CONTENTS, not the node:
// the swipe that triggered this is mid-snap-back on `.list-row`, and replacing
// that element throws the running transition away — the row teleports home
// instead of easing there. Rewriting its innards leaves the animating element
// (and its already-attached handlers) untouched. Its class comes across too:
// Editorial's "behind" accent bar is a class on the row itself, and kept the
// old one after a swipe caught the row up.
function repaintListRow(wrap, entry, opts) {
  const tmp = document.createElement('div');
  tmp.innerHTML = renderListEntryRow(entry, opts);
  const freshRow = tmp.querySelector('.list-row');
  const row = wrap.querySelector('.list-row');
  const rec = rowRecords.get(wrap);
  if (rec) { rec.entry = entry; rec.opts = opts; }
  if (freshRow && row) {
    const swiping = row.classList.contains('swiping');
    row.className = freshRow.className;
    if (swiping) row.classList.add('swiping');
    const plusHadFocus = !!document.activeElement?.matches?.('.row-plus') && row.contains(document.activeElement);
    row.innerHTML = freshRow.innerHTML;
    if (plusHadFocus) (row.querySelector('button.row-plus') || row).focus({ preventScroll: true });
    return;
  }
  // Shape changed out from under us — fall back to a whole-row swap.
  const newWrap = tmp.firstElementChild;
  if (!newWrap) return;
  const hadFocus = wrap.contains(document.activeElement);
  wrap.replaceWith(newWrap);
  attachListRowHandlers(newWrap, entry, opts);
  if (hadFocus) newWrap.querySelector('.list-row')?.focus();
}

// Every wired row for one show (My List and the schedule can both show it).
function wiredRowsFor(mediaId) {
  return Array.from(document.querySelectorAll(`.list-row-wrap[data-media-id="${safeId(mediaId)}"]`))
    .filter((w) => rowRecords.has(w));
}

// Draw one show's entry fields on every wired row (and `alsoEntry`, the
// object the caller holds, which may not be on screen any more).
function paintEntryOnRows(mediaId, fields, alsoEntry) {
  if (alsoEntry) Object.assign(alsoEntry, fields);
  wiredRowsFor(mediaId).forEach((w) => {
    const rec = rowRecords.get(w);
    Object.assign(rec.entry, fields);
    repaintListRow(w, rec.entry, rec.opts);
  });
}

// ---- ±1 writes ----
// One series of swipes per show at a time. A swipe while a write for that show
// is out only moves the number on screen; when the write lands, ONE follow-up
// carries the newest value. So the row never shows a number the server won't
// end at, and a failure reverts to what the server last confirmed.
const _swipes = new Map();   // mediaId → { cur, confirmed, start, undo, message }

// What progress a row is showing — the in-flight value while a write is out.
function listedProgress(entry) {
  const w = entry?.media && _swipes.get(entry.media.id);
  return w ? w.cur.progress : (entry?.progress || 0);
}

// When a progress change completes a show. Only from Watching (or no status
// yet): someone who marks a show Paused, Dropped or Rewatching on its last
// episode chose that, and a finished rewatch isn't a plain completion (its
// repeat count is AniList's to bump). Shared by the swipe and the edit sheet.
function autoListStatus(status, progress, total) {
  if (total > 0 && progress >= total && (!status || status === 'CURRENT')) return 'COMPLETED';
  return status;
}

// One SaveMediaListEntry for every list writer here, through the queue-aware
// mutateList: { data, queued, message } (see api.js). The mutation is built
// from the variables, so only what's given is written.
function saveListEntry(vars) {
  return mutateList(_saveMutation(vars), vars);
}

// Optimistically move an entry's progress, then reconcile with what the
// server stored. `opts` is the row renderer's options, forwarded so a schedule
// row repaints as a schedule row.
async function bumpProgress(entry, delta, wrap, opts) {
  const m = entry?.media;
  if (!m) return;
  const mid = m.id;
  let w = _swipes.get(mid);
  const cur = w ? w.cur : { progress: entry.progress || 0, status: entry.status };
  const total = m.episodes || 0;
  const next = Math.max(0, total ? Math.min(total, cur.progress + delta) : cur.progress + delta);
  if (next === cur.progress) return;
  if (!w) {
    w = { cur, confirmed: { ...cur }, start: cur.status, undo: null, message: null };
    _swipes.set(mid, w);
  }
  const status = autoListStatus(cur.status, next, total);
  if (status === 'COMPLETED' && cur.status !== 'COMPLETED') w.undo = { ...cur };
  w.cur = { progress: next, status };
  paintSwipe(mid, w.cur, entry, wrap, opts);
  // The write that's out will send this value after it. Stored meanwhile, in
  // case the app is closed first.
  if (w.busy) {
    holdWrite(mid, { mediaId: mid, progress: next, ...(status ? { status } : {}) });
    return;
  }

  w.busy = true;
  let failed = false;
  while (w.cur.progress !== w.confirmed.progress || w.cur.status !== w.confirmed.status) {
    const send = { ...w.cur };
    const vars = { mediaId: mid, progress: send.progress };
    if (send.status && send.status !== w.confirmed.status) vars.status = send.status;
    const res = await saveListEntry(vars);
    const saved = res.data?.SaveMediaListEntry;
    if (saved) {
      w.confirmed = { progress: saved.progress ?? send.progress, status: saved.status || send.status };
      // No newer swipe: whatever the server stored is the truth.
      if (w.cur.progress === send.progress && w.cur.status === send.status) w.cur = { ...w.confirmed };
    } else if (res.queued) {
      w.confirmed = send;
      w.message = res.message;
    } else {
      failed = true;
      break;
    }
  }
  holdWrite(mid, null);
  _swipes.delete(mid);
  const final = failed ? w.confirmed : w.cur;
  paintSwipe(mid, final, entry, wrap, opts);

  if (failed) {
    if (UI_NEW) clearLogToasts();   // nothing was logged, so nothing to undo
    showToast("Couldn't save — try again");
  } else if (final.status === 'COMPLETED' && w.start !== 'COMPLETED' && w.undo) {
    const undo = w.undo;
    const title = pickTitle(m.title) || 'Show';
    showToast(`${title} marked Completed`, {
      actionLabel: 'Undo',
      onAction: async () => {
        const res = await saveListEntry({ mediaId: mid, progress: undo.progress, status: undo.status });
        if (res.queued) showToast(res.message);
        else if (!res.data?.SaveMediaListEntry) showToast("Couldn't undo — try again");
      },
    });
  } else if (w.message) {
    showToast(w.message);
  }
  // Moved to another list: the row leaves the one on screen.
  if (final.status !== w.start) syncMyListMembership(mid, final);
}

function paintSwipe(mediaId, s, entry, wrap, opts) {
  const fields = { progress: s.progress, status: s.status };
  paintEntryOnRows(mediaId, fields, entry);
  // The caller's row, if it isn't wired (a stand-in built by a test or a
  // view that only wants the repaint).
  if (wrap && wrap.isConnected && !rowRecords.has(wrap)) repaintListRow(wrap, entry, opts);
}

// ============ WATCHING LIST ============
// The viewer's in-progress shows. Read by the schedule's "My List" scope; its
// own cache key, so switching to the schedule and back costs one request.
const WATCHING_MEDIA = `
  id
  title { userPreferred english romaji }
  coverImage { extraLarge large color }
  averageScore
  format
  episodes
  status
  nextAiringEpisode { airingAt episode timeUntilAiring }
  ${UI_NEW ? 'externalLinks { url site type }' : ''}
`;
const WATCHING_QUERY = `query ($userId: Int) {
  MediaListCollection(userId: $userId, type: ANIME, status_in: [CURRENT, REPEATING], sort: UPDATED_TIME_DESC) {
    lists { entries { id status score(format: POINT_10) progress media { ${WATCHING_MEDIA} } } }
  }
}`;

// status_in is filtered again here rather than trusted: a narrowing that only
// exists server-side is one API change away from quietly widening.
function watchingEntries(result) {
  return (result?.MediaListCollection?.lists || [])
    .flatMap(l => l.entries || [])
    .filter(e => e?.media && (e.status === 'CURRENT' || e.status === 'REPEATING'));
}

// Opens the list edit sheet with a synthetic (new) entry; the sheet suggests a
// status (see suggestedStatus) the user can change before saving.
// SaveMediaListEntry handles create-or-update by mediaId — no separate "add" mutation needed.
async function addToList(media) {
  if (!state.user) return openSignInModal();
  openListEditSheet(media, { id: null, status: null, score: 0, progress: 0 });
}

// ============ LIST EDIT SHEET ============

// Episode count of the entry being edited — 0 when AniList doesn't know it
// yet (still-airing shows), which means no upper bound on progress.
let editingTotal = 0;
// Whether the status was picked by hand. A new entry starts on a suggested
// one (Planning, or Watching once episodes are entered) that follows the
// episode field until the user chooses for themselves.
let statusPicked = false;
// What the sheet opened on: only what you change in it is saved, so an episode
// logged while it was open isn't taken back by a rating.
let sheetWas = { status: null, progress: 0 };
// The episode a status was tapped at. Until it moves, that status is a choice.
let pickedAt = null;
let beforeFill = null;   // the episode Completed replaced with the last one
// Bumped on every open, so a save that lands after the sheet was closed (or
// reopened on another show) leaves the sheet alone.
let sheetSession = 0;
let sheetBusy = false;

const STATUS_CHIPS = () => document.querySelectorAll('#list-edit-status .chip');

function setSheetStatus(status) {
  STATUS_CHIPS().forEach((c) => {
    const on = c.dataset.status === status;
    c.classList.toggle('active', on);
    c.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
function sheetStatus() {
  return document.querySelector('#list-edit-status .chip.active')?.dataset.status || null;
}

// The status a new entry would be saved with if the user doesn't pick one.
function suggestedStatus(progress) {
  return autoListStatus(progress > 0 ? 'CURRENT' : 'PLANNING', progress, editingTotal);
}

function openListEditSheet(media, entry) {
  sheetSession += 1;
  setSheetBusy(false);
  editingEntry = entry;
  editingMediaId = media.id;
  editingTotal = media.episodes || 0;
  const isNew = !entry.id;

  const input = document.getElementById('list-edit-progress');
  input.value = entry.progress || 0;
  if (editingTotal) input.max = editingTotal;
  else input.removeAttribute('max');
  document.getElementById('list-edit-progress-total').textContent =
    editingTotal ? `/ ${editingTotal}` : 'eps';
  syncProgressButtons();
  editingScore = Math.round(entry.score || 0);
  if (UI_NEW) scorePicked = false;
  syncScoreStepper();
  // Heading says what the sheet does; the anime goes underneath. Putting the
  // title in the h3 made it two wrapped lines of 18px bold for anything
  // longer than a few words.
  document.getElementById('list-edit-title').textContent = isNew ? 'Add to list' : 'Edit entry';
  document.getElementById('list-edit-sub').textContent = pickTitle(media.title) || 'Anime';
  // Never no status: a new entry saved without one was left to the server's
  // default, which the user never saw or chose.
  statusPicked = !isNew && !!entry.status;
  setSheetStatus(entry.status || suggestedStatus(entry.progress || 0));
  sheetWas = { status: entry.status || null, progress: readProgressField() };
  pickedAt = beforeFill = null;
  // Hide the Remove button when there's nothing to remove yet
  const removeBtn = document.getElementById('list-edit-remove-btn');
  if (removeBtn) removeBtn.hidden = isNew;
  document.getElementById('list-edit-modal').classList.add('visible');
}
function closeListEditSheet() {
  sheetSession += 1;
  setSheetBusy(false);
  document.getElementById('list-edit-modal').classList.remove('visible');
}
window.closeListEditSheet = closeListEditSheet;

// While a save or a removal is out, the sheet says so and can't send another:
// two taps on a slow connection used to send the mutation twice.
function setSheetBusy(kind) {
  sheetBusy = !!kind;
  const save = document.getElementById('list-edit-save-btn');
  const remove = document.getElementById('list-edit-remove-btn');
  if (save) {
    save.disabled = !!kind;
    save.textContent = kind === 'save' ? 'Saving…' : 'Save';
  }
  if (remove) {
    remove.disabled = !!kind;
    remove.textContent = kind === 'remove' ? 'Removing…' : 'Remove from list';
  }
  document.querySelector('#list-edit-modal .modal')?.setAttribute('aria-busy', kind ? 'true' : 'false');
}

// The episode field as a number in range. Called on change, blur and Save —
// not on every keystroke, where rewriting "" to "0" made the field impossible
// to clear and retype ("07").
function readProgressField() {
  const input = document.getElementById('list-edit-progress');
  if (!input) return 0;
  let v = Math.floor(Number(input.value));
  if (!Number.isFinite(v) || v < 0) v = 0;
  if (editingTotal && v > editingTotal) v = editingTotal;
  return v;
}
function clampProgressField() {
  const input = document.getElementById('list-edit-progress');
  if (!input) return;
  const v = readProgressField();
  if (String(v) !== input.value) input.value = v;
  syncProgressButtons();
}

// Keeps the +/- buttons from offering moves that would land out of range, and
// a new entry's suggested status in step with the episodes entered.
function syncProgressButtons() {
  const input = document.getElementById('list-edit-progress');
  if (!input) return;
  const v = readProgressField();
  const minus = document.getElementById('progress-minus');
  const plus = document.getElementById('progress-plus');
  if (minus) minus.disabled = v <= 0;
  if (plus) plus.disabled = !!editingTotal && v >= editingTotal;
  if (!statusPicked && editingEntry && !editingEntry.id) setSheetStatus(suggestedStatus(v));
}

// Your score in the sheet: whole numbers 0–10, where 0 is "not rated".
let editingScore = 0;
function syncScoreStepper() {
  const el = document.getElementById('list-edit-score');
  if (el) el.textContent = editingScore > 0 ? String(editingScore) : '—';
  const minus = document.getElementById('score-minus');
  const plus = document.getElementById('score-plus');
  if (minus) minus.disabled = editingScore <= 0;
  if (plus) plus.disabled = editingScore >= 10;
  if (UI_NEW) paintEditScore();
}
function stepScore(delta) {
  editingScore = Math.max(0, Math.min(10, editingScore + delta));
  syncScoreStepper();
}

function stepProgress(delta) {
  const input = document.getElementById('list-edit-progress');
  if (!input) return;
  input.value = readProgressField() + delta;
  clampProgressField();
}

// Commits progress, status and score in one mutation.
async function saveListEdit() {
  if (!editingMediaId || sheetBusy) return;
  if (UI_NEW) clearLogToasts();
  clampProgressField();
  const progress = readProgressField();
  const picked = sheetStatus() || suggestedStatus(progress);
  const isNew = !editingEntry?.id;
  const moved = isNew || progress !== sheetWas.progress;
  // Reaching the final episode implies COMPLETED — but only from Watching:
  // marking a finished show as Rewatching, or dropping it on the last
  // episode, is a choice (autoListStatus). So is a status tapped there.
  const status = moved && pickedAt !== progress ? autoListStatus(picked, progress, editingTotal) : picked;

  const vars = { mediaId: editingMediaId };
  if (moved) vars.progress = progress;
  if (isNew || status !== sheetWas.status) vars.status = status;
  // Only when it changed: an untouched score isn't rewritten, so a decimal
  // score set on AniList's own site isn't rounded just by saving progress.
  // (New, once a score is tapped: exactly that one, so 9.5 can become 10.)
  const scoreWas = editingEntry?.score || 0;
  if (editingScore !== (UI_NEW && scorePicked ? scoreWas : Math.round(scoreWas))) vars.scoreRaw = editingScore * 10;

  if (Object.keys(vars).length === 1) { closeListEditSheet(); return; }   // nothing changed

  const mid = editingMediaId;
  const session = sheetSession;
  setSheetBusy('save');
  const res = await saveListEntry(vars);
  // The user closed the sheet (or opened another) while this was out: the
  // result still lands everywhere through the cache and the list event, but
  // the sheet that's up now isn't this one.
  const mine = session === sheetSession;
  if (res.data?.SaveMediaListEntry || res.queued) {
    if (mine) closeListEditSheet();
    if (res.queued) showToast(res.message);
    // Re-rendered only if the show is still the page on top — a slow save
    // used to reopen it over whatever the user had moved on to.
    refreshMediaPage(mid);
    return;
  }
  // Kept open on failure, with the edit intact, so Save can simply be tapped again.
  if (mine) setSheetBusy(false);
  showToast("Couldn't save — try again");
}

// What Remove takes away that no list ever fetches: dates, rewatches, notes,
// custom lists. Read just before the delete, so Undo can write it back. null
// when it can't be read soon; the removal goes ahead either way.
async function fullEntryVars(id) {
  if (navigator.onLine === false) return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  const data = await anilist(`query ($id: Int) { MediaList(id: $id) {
    id repeat priority private notes hiddenFromStatusLists customLists(asArray: true) advancedScores
    startedAt { year month day } completedAt { year month day }
  } }`, { id }, { cache: false, priority: 'high', signal: ctrl.signal });
  clearTimeout(timer);
  const e = data?.MediaList;
  if (!e) return null;
  const vars = {};
  ['repeat', 'priority', 'private', 'notes', 'hiddenFromStatusLists'].forEach((k) => { if (e[k]) vars[k] = e[k]; });
  ['startedAt', 'completedAt'].forEach((k) => {
    const d = e[k];
    if (d?.year || d?.month || d?.day) vars[k] = { year: d.year, month: d.month, day: d.day };
  });
  const lists = Array.isArray(e.customLists) ? e.customLists.filter((l) => l?.enabled).map((l) => l.name) : [];
  if (lists.length) vars.customLists = lists;
  const adv = Object.values(e.advancedScores || {}).map(Number);
  if (adv.some((n) => n > 0)) vars.advancedScores = adv;
  return vars;
}

async function removeFromList() {
  if (!editingEntry?.id || sheetBusy) return;
  if (UI_NEW) clearLogToasts();
  const mid = editingMediaId;
  const title = document.getElementById('list-edit-sub')?.textContent || 'Show';
  // Snapshot the entry first so we can re-create it on Undo
  const snapshot = {
    mediaId: mid,
    status: editingEntry.status || 'PLANNING',
    progress: editingEntry.progress || 0,
    scoreRaw: Math.round((editingEntry.score || 0) * 10),
  };
  const mutation = `mutation ($id: Int) { DeleteMediaListEntry(id: $id) { deleted } }`;
  const session = sheetSession;
  setSheetBusy('remove');
  const entryId = editingEntry.id;
  const rest = await fullEntryVars(entryId);
  Object.assign(snapshot, rest);
  // __mediaId is consumed by mutateList for the cache patch and stripped
  // before the request — DeleteMediaListEntry only takes the entry id, which
  // isn't enough to find the cards for this show.
  const res = await mutateList(mutation, { id: entryId, __mediaId: mid });
  const mine = session === sheetSession;
  if (!res.queued && !res.data?.DeleteMediaListEntry?.deleted) {
    if (mine) setSheetBusy(false);
    showToast("Couldn't remove — try again");
    return;
  }
  if (mine) closeListEditSheet();
  refreshMediaPage(mid);
  // No confirm() first: Undo makes the removal safe, and a native dialog on
  // top of an installed app is unstyled and shows the site's origin.
  let undone = false;
  const queuedNote = res.offline ? ' offline — will sync when you reconnect' : ' — will retry automatically';
  showToast(`Removed ${title}${res.queued ? queuedNote : ''}`, {
    actionLabel: 'Undo',
    onAction: async () => {
      if (undone) return;
      undone = true;
      // Through mutateList like any write, so every view — rows, counts,
      // badges, the detail page — gets the entry back, and an offline Undo
      // queues behind the removal instead of failing.
      // A removal AniList never got is dropped: the entry there is whole.
      if (res.queued) dropQueuedDelete(mid);
      const r = await saveListEntry(snapshot);
      if (r.data?.SaveMediaListEntry) showToast(rest || res.queued ? 'Restored' : 'Restored, but AniList’s dates and notes for it couldn’t be saved');
      else if (r.queued) showToast(r.message);
      else { undone = false; showToast("Couldn't restore — try again"); return; }
      refreshMediaPage(mid);
    },
  });
}

// Status chips only SELECT — committing is the Save button's job, so a
// single trip through the sheet can change progress and status together.
// Picking Completed fills in the last episode, as AniList's own editor does:
// "Completed at 5/12" read as 7 behind on a finished show.
document.getElementById('list-edit-status')?.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip || sheetBusy) return;
  statusPicked = true;
  setSheetStatus(chip.dataset.status);
  const field = document.getElementById('list-edit-progress');
  if (chip.dataset.status === 'COMPLETED' && editingTotal) {
    if (readProgressField() < editingTotal) beforeFill = readProgressField();
    field.value = editingTotal;
    clampProgressField();
  } else if (beforeFill !== null) {
    // Completed was a slip: its last episode goes with it.
    if (readProgressField() === editingTotal) field.value = beforeFill;
    beforeFill = null;
    clampProgressField();
  }
  pickedAt = readProgressField();
});
document.getElementById('list-edit-save-btn')?.addEventListener('click', saveListEdit);
document.getElementById('list-edit-remove-btn')?.addEventListener('click', removeFromList);
document.getElementById('score-minus')?.addEventListener('click', () => stepScore(-1));
document.getElementById('score-plus')?.addEventListener('click', () => stepScore(1));
document.getElementById('progress-minus')?.addEventListener('click', () => stepProgress(-1));
document.getElementById('progress-plus')?.addEventListener('click', () => stepProgress(1));
{
  const input = document.getElementById('list-edit-progress');
  input?.addEventListener('input', syncProgressButtons);
  input?.addEventListener('change', clampProgressField);
  input?.addEventListener('blur', clampProgressField);
}

let myListReqId = 0;
let myListShown = new Map();   // mediaId → entry, for what's on the grid now

function currentListStyle() {
  if (UI_NEW) return state.libView === 'list' ? 'classic' : 'grid';
  return LIST_STYLES.includes(state.listStyle) ? state.listStyle : 'classic';
}
// Grid cards are drawn in the classic card style; the other four styles are
// row layouts. showStatus: the All list, where each row names its list.
function myListOpts(showStatus = false) {
  const style = currentListStyle();
  const o = { style: style === 'grid' ? 'classic' : style };
  if (showStatus) o.showStatus = true;
  return o;
}

// Every show in a list response, once. AniList returns custom lists alongside
// the status lists, so a show in both comes twice — and one hidden from the
// status lists comes only in a custom list, so those can't just be skipped.
function distinctEntries(result) {
  const lists = result?.MediaListCollection?.lists || [];
  const seen = new Set();
  return [...lists.filter((l) => l && !l.isCustomList), ...lists.filter((l) => l?.isCustomList)]
    .flatMap((l) => l.entries || [])
    .filter((e) => e?.media && !seen.has(e.media.id) && seen.add(e.media.id));
}

// All is one list per status from AniList, each sorted on its own; flattened,
// every sort but ours restarted at the top for each status ("A…Z, A…Z").
// So All is sorted here, by the same key. Ties keep AniList's order.
const fuzzyDateNum = (d) => (d && d.year ? d.year * 10000 + (d.month || 0) * 100 + (d.day || 0) : 0);
// By the title shown, whichever language that is.
const titleKey = (e) => pickTitle(e.media?.title).toLowerCase();
const LIST_SORT_KEYS = {
  MEDIA_AVERAGE_SCORE_DESC: (e) => e.media?.averageScore || 0,
  PROGRESS_DESC: (e) => e.progress || 0,
  UPDATED_TIME_DESC: (e) => e.updatedAt || 0,
  STARTED_ON_DESC: (e) => fuzzyDateNum(e.startedAt),
  MEDIA_POPULARITY_DESC: (e) => e.media?.popularity || 0,
  ADDED_TIME_DESC: (e) => e.createdAt || 0,
};
function sortListEntries(entries, sort) {
  if (sort === 'MEDIA_TITLE_ROMAJI') {
    return entries.slice().sort((a, b) => titleKey(a).localeCompare(titleKey(b)));
  }
  const key = LIST_SORT_KEYS[sort];
  return key ? entries.slice().sort((a, b) => key(b) - key(a)) : entries;
}
// Style and tint are classes on the container, so every rule for them is
// scoped to My List — the schedule and other users' lists share the row
// component and stay classic.
function myListClass(asGrid) {
  return [asGrid ? 'grid list-grid' : 'list-rows',
    `lst-${currentListStyle()}`,
    state.listTint && !UI_NEW ? 'lst-tint' : ''].filter(Boolean).join(' ');
}

// opts.fresh: from a Retry tap — skip the cache, go to the network.
async function loadMyList(opts = {}) {
  if (!state.user) return;
  // New opens on Home; Library loads when it's opened.
  if (UI_NEW && state.activeTab !== 'home') return;
  // The chip counts follow the list: same call site, so a write that moves a
  // show between lists updates both.
  loadListCounts();
  const myReq = ++myListReqId;
  const grid = document.getElementById('my-list-grid');
  if (!grid) return;
  grid.hidden = false;
  // One container, two shapes. The id stays put — the swipe handlers, the
  // tests and the failure panel all find the list by it.
  const asGrid = currentListStyle() === 'grid';
  grid.className = myListClass(asGrid);
  // Placeholders only when what's on screen is a different list. Returning
  // to a list you were just looking at kept wiping it to skeletons and
  // rebuilding it — a flash, and the scroll position collapsing with it.
  // Same list: leave it up and swap in the fresh copy when it lands.
  const shape = [state.listStatus, state.listSort, currentListStyle()].join('|');
  if (grid.dataset.shape !== shape) {
    delete grid.dataset.shape;
    if (asGrid) skeletonFill(grid, 9);
    else skeletonFillRows(grid, 6);
    grid.insertAdjacentHTML('afterbegin', apiWaitHtml());
    paintApiWait();
  }

  const mediaShape = `
    id
    title { userPreferred english romaji }
    coverImage { large color }
    averageScore
    format
    episodes
    status
    nextAiringEpisode { airingAt episode timeUntilAiring }
  `;

  const isAll = state.listStatus === 'ALL';
  // All also asks for what its client-side sort needs (sortListEntries).
  const q = isAll
    ? `query ($userId: Int, $sort: [MediaListSort]) {
        MediaListCollection(userId: $userId, type: ANIME, sort: $sort) {
          lists { isCustomList entries { id status score(format: POINT_10) progress updatedAt createdAt
            startedAt { year month day } media { ${mediaShape} popularity } } }
        }
      }`
    : `query ($userId: Int, $status: MediaListStatus, $sort: [MediaListSort]) {
        MediaListCollection(userId: $userId, type: ANIME, status: $status, sort: $sort) {
          lists { entries { id status score(format: POINT_10) progress media { ${mediaShape} } } }
        }
      }`;

  // MEDIA_AVERAGE_SCORE_DESC is our sentinel — swap in a real MediaListSort
  // for the API call, then re-sort client-side by community score below.
  const isClientScoreSort = state.listSort === 'MEDIA_AVERAGE_SCORE_DESC';
  const apiSort = isClientScoreSort ? 'UPDATED_TIME_DESC' : state.listSort;
  const vars = isAll
    ? { userId: state.user.id, sort: [apiSort] }
    : { userId: state.user.id, status: state.listStatus, sort: [apiSort] };

  // onFresh repaints when a stale-but-served copy is refreshed behind the
  // scenes, so a show added a moment ago appears on its own rather than
  // waiting for the user to leave Home and come back.
  const data = await anilist(q, vars, {
    fresh: !!opts.fresh,
    onFresh: (fresh) => { if (myListReqId === myReq) paint(fresh); },
  });
  if (myListReqId !== myReq) return;
  paint(data);

  function paint(result) {
  // A failed request is NOT an empty list. anilist() returns null when it
  // gives up, and reading that as zero entries told people with a full list
  // that their list was empty — the single most alarming way this could fail,
  // and the thing that made a rate-limited refetch look like data loss.
  if (!result || !result.MediaListCollection) {
    grid.innerHTML = `<div class="state-panel" role="status">
      <p class="state-panel-text">Couldn't load your list.</p>
      <button class="retry-btn" type="button">Retry</button>
    </div>`;
    grid.querySelector('.retry-btn')?.addEventListener('click', () => loadMyList({ fresh: true }));
    delete grid.dataset.shape;
    myListShown = new Map();
    return;
  }
  grid.dataset.shape = shape;
  // Membership is checked again here: a copy served from cache while it
  // refreshes can still hold a show this device just moved or removed (see
  // recentListEdits), and a row in the wrong list is worse than a moment's
  // wait for the refresh.
  let entries = distinctEntries(result)
    // Copies: rows are edited in place by swipes and repaints, and those
    // objects are the cache's own.
    .map((e) => ({ ...e }))
    .filter((e) => {
      if (!e?.media) return false;
      const edit = recentListEdit(e.media.id);
      const status = edit ? edit.status : e.status;
      return !!status && (isAll || status === state.listStatus);
    });
  // A swipe still being written keeps showing its number, not the copy's.
  entries.forEach((e) => {
    const w = _swipes.get(e.media.id);
    if (w) Object.assign(e, { progress: w.cur.progress, status: w.cur.status });
  });
  if (isAll || state.listSort === 'MEDIA_TITLE_ROMAJI') entries = sortListEntries(entries, state.listSort);
  else if (isClientScoreSort) entries = sortListEntries(entries, 'MEDIA_AVERAGE_SCORE_DESC');
  myListShown = new Map(entries.map((e) => [e.media.id, e]));
  const hadFocus = grid.contains(document.activeElement)
    ? document.activeElement.closest('[data-media-id]')?.dataset.mediaId : null;
  if (entries.length === 0) {
    grid.innerHTML = `<div class="state-panel" role="status">
      <p class="state-panel-text">Your <strong>${escapeHtml(listStatusLabel(state.listStatus))}</strong> list is empty.</p>
    </div>`;
  } else if (asGrid) {
    drawHtml(grid, entries.map((e) => renderListCard(e, { showStatus: isAll })).join(''));
  } else {
    // The style travels with the row's handlers, so the repaint after a swipe
    // redraws it in the same style rather than falling back to classic.
    const o = myListOpts(isAll);
    const drew = drawHtml(grid, entries.map((e) => renderListEntryRow(e, o)).join(''));
    Array.from(grid.children).forEach((wrap, i) => {
      if (!entries[i]) return;
      if (drew) attachListRowHandlers(wrap, entries[i], o);
      else rowRecords.set(wrap, { entry: entries[i], opts: o });   // same rows, this copy
    });
  }
  // A repaint under a keyboard user keeps their place.
  if (hadFocus) grid.querySelector(`[data-media-id="${safeId(hadFocus)}"] [role="button"], [data-media-id="${safeId(hadFocus)}"][role="button"]`)?.focus();
  if (entries.length) {
    // Warm the top couple of rows — tapping a top-of-list show is the most
    // common action from Home, and touch has no hover to trigger the
    // usual prefetch path. Fires on idle so it never delays the render.
    // Two, not four: on every launch that was four requests out of a budget
    // of thirty a minute, for guesses. prefetchMedia is on the low lane, so
    // the budget drops these outright when the user is busy.
    _idle(() => {
      entries.slice(0, 2).forEach((e) => e?.media?.id && prefetchMedia(e.media.id));
    });
  }
  }
}

// ---- Following list writes made anywhere ----
// Every list write — the edit sheet, the detail page's +1, an Undo, a queued
// write syncing — fires 'anilog-list-entry' once the caches are patched (see
// api.js). The rows and cards on screen repaint from it in place; a show that
// joined or left the list on screen reloads the list (from the patched cache,
// so it's immediate); the counts are recounted with the edit laid over them.
window.addEventListener('anilog-list-entry', (e) => {
  const { mediaId, entry, source } = e.detail || {};
  if (!mediaId) return;
  recentListEdits.set(mediaId, {
    status: entry ? (entry.status || recentListEdit(mediaId)?.status || null) : null,
    at: Date.now(),
    held: source === 'queued',
  });
  if (listCountsBase) paintCounts(listCountsBase);
  if (_swipes.has(mediaId)) return;   // the swipe paints its own rows when it settles
  if (entry) {
    const fields = {};
    ['progress', 'status', 'score'].forEach((k) => { if (entry[k] !== undefined) fields[k] = entry[k]; });
    paintEntryOnRows(mediaId, fields);
    const shown = myListShown.get(mediaId);
    if (shown) {
      Object.assign(shown, fields);
      const card = document.querySelector(`#my-list-grid .list-card[data-media-id="${safeId(mediaId)}"]`);
      if (card) {
        const tmp = document.createElement('div');
        tmp.innerHTML = renderListCard(shown, { showStatus: state.listStatus === 'ALL' });
        if (tmp.firstElementChild) card.replaceWith(tmp.firstElementChild);
      }
    }
  }
  syncMyListMembership(mediaId, entry);
  syncScheduleMembership(mediaId, entry);
});

// Reload My List when a show joined or left the list on screen. Coalesced, so
// a burst of synced writes is one reload. Off Home it waits: switching to
// Home loads the list anyway.
let _membershipReload = null;
function syncMyListMembership(mediaId, entry) {
  if (!state.user || state.activeTab !== 'home') return;
  const grid = document.getElementById('my-list-grid');
  if (!grid || grid.hidden) return;
  const onScreen = myListShown.has(mediaId);
  const belongs = !!entry && !!entry.status && (state.listStatus === 'ALL' || entry.status === state.listStatus);
  if (onScreen === belongs) return;
  if (_membershipReload) return;
  _membershipReload = setTimeout(() => { _membershipReload = null; loadMyList(); }, 0);
}

// Rows and grid cards are role="button": Enter and Space open them, as they
// would a real button. One delegated handler covers My List, the schedule and
// other people's lists, whoever wired the click.
document.addEventListener('keydown', (e) => {
  // A grid card is also a .card, which CARD KEYS (SEASONAL section) already
  // opens — defaultPrevented keeps it from opening twice.
  if (e.defaultPrevented || (e.key !== 'Enter' && e.key !== ' ')) return;
  const t = e.target;
  if (!(t instanceof Element) || !t.matches('.list-row[role="button"], .list-card[role="button"]')) return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
  e.preventDefault();
  t.click();
});

// ============ SOCIAL TAB (friends-only activity feed) ============
let socialScroller = null;
let socialMode = null;
// When the feed last loaded, and for whom. Coming back to the tab within
// SOCIAL_KEEP_MS keeps it exactly as it was left — every page loaded, the
// scroll, your likes and replies. After that (or on Refresh) it reloads from
// AniList itself: a 15-minute-old cached feed hid new activity and brought
// back cards without the likes you'd just made.
let socialLoadedAt = 0;
let socialLoadedFor = null;
const SOCIAL_KEEP_MS = 5 * 60 * 1000;

function formatRelativeTime(unixSeconds) {
  if (!unixSeconds) return '';
  const now = Math.floor(Date.now() / 1000);
  const diff = now - unixSeconds;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 2592000) return `${Math.floor(diff / 604800)}w ago`;
  if (diff < 31536000) return `${Math.floor(diff / 2592000)}mo ago`;
  return `${Math.floor(diff / 31536000)}y ago`;
}

// One selection set for every activity the app renders — the feed, the
// single-activity page and the re-reads after an uncertain like or reply.
const ACTIVITY_USER = 'id name avatar { large medium }';
const ACTIVITY_REPLIES = `replies { id text createdAt user { ${ACTIVITY_USER} } }`;
const ACTIVITY_FIELDS = `
  ... on ListActivity {
    id type status progress createdAt likeCount replyCount isLiked
    user { ${ACTIVITY_USER} }
    media { id type title { userPreferred english romaji } coverImage { large color } }
    ${ACTIVITY_REPLIES}
  }
  ... on TextActivity {
    id type text createdAt likeCount replyCount isLiked
    user { ${ACTIVITY_USER} }
    ${ACTIVITY_REPLIES}
  }
  ... on MessageActivity {
    id type message createdAt likeCount replyCount isLiked
    user: messenger { ${ACTIVITY_USER} }
    ${ACTIVITY_REPLIES}
  }`;
const ACTIVITY_QUERY = `query ($id: Int) { Activity(id: $id) { ${ACTIVITY_FIELDS} } }`;

function activityActionText(act) {
  const status = act.status || '';
  // AniList sends this as a ready-made lowercase phrase ("watched episode",
  // "read chapter", "plans to watch", "paused watching", "completed",
  // "dropped") — NOT the MediaListStatus enum (CURRENT/COMPLETED/...) despite
  // the field being named `status` on both types.
  const unitMatch = status.match(/^(.*?)\s*(episode|chapter)$/i);
  if (unitMatch) {
    const verb = escapeHtml(unitMatch[1].charAt(0).toUpperCase() + unitMatch[1].slice(1));
    // No number to show: "Watched Frieren", not "Watched episode of Frieren".
    if (!act.progress) return verb;
    // `progress` is a string, and can be a range like "13 - 14" when someone
    // binges several episodes between AniList syncs, not just a single number.
    const raw = String(act.progress).trim();
    const isRange = raw.includes('-');
    const label = raw.replace(/\s*-\s*/g, '-');
    const unit = unitMatch[2].toLowerCase();
    return `${verb} ${isRange ? unit + 's' : unit} <strong>${escapeHtml(label)}</strong>`;
  }
  return status ? escapeHtml(status.charAt(0).toUpperCase() + status.slice(1)) : '';
}

const HEART_PATH = '<path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>';
const REPLY_PATH = '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>';

// opts.pending: a reply on its way to AniList, drawn at once and confirmed
// (or taken back) when the answer comes.
function renderReply(r, opts = {}) {
  const ru = r.user;
  const ravatar = ru?.avatar?.large || ru?.avatar?.medium || '';
  return `
    <div class="activity-reply${opts.pending ? ' is-pending' : ''}"${r.id ? ` data-reply-id="${safeId(r.id)}"` : ''}>
      <div class="activity-reply-avatar"${bgImageAttr(ravatar)}></div>
      <div class="activity-reply-body">
        <div class="activity-reply-head">
          <span class="activity-reply-user">${escapeHtml(ru?.name || 'unknown')}</span>
          <span class="activity-reply-time">${opts.pending ? 'Sending…' : formatRelativeTime(r.createdAt)}</span>
        </div>
        <div class="activity-reply-text">${renderAniListText(r.text, { full: opts.full }).html}</div>
      </div>
    </div>
  `;
}

function likeLabel(n) { return `Like (${formatNum(n)})`; }
function repliesLabel(n) { return `Replies (${formatNum(n)})`; }

// opts.full: the single-activity page — the whole text (the feed shows the
// start of a long post, with Show more), images inline, replies open.
function renderActivity(act, opts = {}) {
  if (!act) return '';
  const full = !!opts.full;
  const u = act.user;
  const avatar = u?.avatar?.large || u?.avatar?.medium || '';
  const name = u?.name || 'someone';
  const time = formatRelativeTime(act.createdAt);
  const likes = Math.max(0, act.likeCount || 0);
  const replies = Math.max(0, act.replyCount || 0);
  const liked = !!act.isLiked;
  // A message ("X sent you a message") is a text post with another field name.
  const isText = act.type === 'TEXT' || act.type === 'MESSAGE';
  const m = act.media;
  const aid = safeId(act.id);

  let contentInner;
  if (isText) {
    const raw = (act.type === 'MESSAGE' ? act.message : act.text) || '';
    const { html, truncated } = full
      ? renderAniListText(raw, { full: true })
      : renderAniListText(raw, { limit: 280, maxLines: 6 });
    contentInner = truncated
      ? `<div class="activity-text" data-full-text="${escapeHtml(raw)}">${html}</div>
         <button class="md-more" type="button">Show more</button>`
      : `<div class="activity-text">${html}</div>`;
  } else {
    // "of" reads right after "watched episode 5" but not after "Completed" /
    // "Dropped" / "Plans to watch", nor after a bare "Watched".
    const connector = /(episode|chapter)$/i.test(act.status || '') && act.progress ? ' of ' : ' ';
    const title = m ? `${connector}<strong>${escapeHtml(pickTitle(m.title) || 'Unknown')}</strong>` : '';
    contentInner = `<div class="activity-content">${activityActionText(act)}${title}</div>`;
  }

  const thumb = (!isText && m && safeId(m.id))
    ? m.type === 'MANGA'
      ? `<a class="activity-thumb" href="${anilistMangaUrl(m.id)}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(pickTitle(m.title) || 'Manga')} on AniList" style="background-color:${safeColor(m.coverImage?.color)};">${coverImg(m.coverImage?.large)}</a>`
      : `<button type="button" class="activity-thumb btn-bare" data-media-id="${safeId(m.id)}" aria-label="${escapeHtml(pickTitle(m.title) || 'Open show')}" style="background-color:${safeColor(m.coverImage?.color)};">${coverImg(m.coverImage?.large)}</button>`
    : '';

  const uid = safeId(u?.id);
  const userAttrs = `data-user-id="${uid}" data-user-name="${escapeHtml(u?.name || '')}"`;
  // In the feed, replies are carried as JSON and turned into DOM on first
  // expand (see toggleReplyPanel) rather than rendered for every card.
  const replyList = full
    ? `<div class="activity-reply-list" data-rendered="1">${(act.replies || []).map((r) => renderReply(r, { full: true })).join('')}</div>`
    : '<div class="activity-reply-list"></div>';
  const replyData = full ? '' : ` data-replies="${escapeHtml(JSON.stringify(act.replies || []))}"`;
  if (UI_NEW) return activityRowHtml(act, { isText, full, liked, likes, replies, avatar, name, time, userAttrs, thumb, contentInner, replyList, replyData });
  return `
    <div class="activity-card" data-activity-id="${aid}">
      <button type="button" class="activity-avatar user-tap btn-bare" ${userAttrs} aria-label="${escapeHtml(name)}">${coverImg(avatar)}</button>
      <div class="activity-body">
        <div class="activity-meta-row">
          <button type="button" class="activity-user user-tap btn-bare" ${userAttrs}>${escapeHtml(name)}</button>
          <span class="activity-time">· ${time}</span>
        </div>
        ${contentInner}
        <div class="activity-footer">
          <button type="button" class="activity-action-btn like-btn${liked ? ' liked' : ''}" data-activity-id="${aid}" data-count="${likes}" aria-pressed="${liked}" aria-label="${likeLabel(likes)}">
            <svg viewBox="0 0 24 24" fill="${liked ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${HEART_PATH}</svg>
            <span class="like-count">${formatNum(likes)}</span>
          </button>
          <button type="button" class="activity-action-btn reply-toggle" data-activity-id="${aid}" data-count="${replies}" aria-expanded="${full}" aria-label="${repliesLabel(replies)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${REPLY_PATH}</svg>
            <span class="reply-count">${formatNum(replies)}</span>
          </button>
        </div>
        <div class="activity-replies${full ? ' open' : ''}" data-activity-id="${aid}"${replyData}>
          ${replyList}
          <form class="activity-reply-form" data-activity-id="${aid}">
            <input class="activity-reply-input" type="text" placeholder="Reply…" aria-label="Reply" maxlength="500" enterkeyhint="send" />
            <button class="activity-reply-send" type="submit">Send</button>
          </form>
        </div>
      </div>
      ${thumb}
    </div>
  `;
}

const ACTIVITY_SKELETON = `
  <div class="activity-card">
    <div class="activity-avatar skeleton"></div>
    <div class="activity-body">
      <div class="skeleton skel-act-name"></div>
      <div class="skeleton skel-act-body"></div>
    </div>
  </div>`;

// Prepended to the feed when it shows everyone's activity rather than your
// friends', so strangers' posts never pass for your friends'. Kept in step
// from the scroller's own append hook, so a fallback reached by Retry says so
// too.
function syncSocialNotice(feed) {
  const existing = feed.querySelector(':scope > .social-fallback-notice');
  if (socialMode !== 'global') { existing?.remove(); return; }
  if (existing) return;
  const notice = !state.user
    ? `<strong>Showing everyone's activity.</strong> Sign in to see updates from people you follow on AniList.`
    : `<strong>You don't have any followed friends with recent activity.</strong> Showing everyone's activity below — follow people on AniList to see them here first.`;
  feed.insertAdjacentHTML('afterbegin', `<div class="social-fallback-notice" role="note">${notice}</div>`);
}

// opts.refresh: from the Refresh button — always reload, from AniList.
async function loadSocial(opts = {}) {
  const feed = document.getElementById('social-feed');
  if (!feed) return;

  // Page 1 picks the mode (friends-first, fall back to global). Pages 2+
  // stick with whatever page 1 decided so the user doesn't see modes
  // interleave as they scroll. socialMode lives at module scope so the
  // scroller's captured closure stays in sync across reloads.
  //
  // Filtered to anime + text at the API level with type_in: pulling every
  // type and dropping most client-side left the feed looking empty.
  const rawItems = (data) => data?.Page?.activities || [];
  const pageOf = (data) => ({ items: rawItems(data), hasMore: !!data?.Page?.pageInfo?.hasNextPage });
  const friendsQ = `query ($page: Int) { Page(page: $page, perPage: 25) { pageInfo { hasNextPage } activities(isFollowing: true, type_in: [ANIME_LIST, TEXT], sort: ID_DESC) { ${ACTIVITY_FIELDS} } } }`;
  const globalQ = `query ($page: Int) { Page(page: $page, perPage: 25) { pageInfo { hasNextPage } activities(type_in: [ANIME_LIST, TEXT], sort: ID_DESC) { ${ACTIVITY_FIELDS} } } }`;

  if (!socialScroller) {
    const scrollEl = document.getElementById('content');
    socialScroller = setupInfiniteScroll(feed, scrollEl, async (page, ctx) => {
      if (page === 1) {
        // A feed is only worth showing as it is now: page 1 always asks
        // AniList (a failure still falls back to the saved copy).
        const ctx1 = { ...ctx, fresh: true };
        // isFollowing needs a valid token — signed-out users skip straight
        // to the global feed so they see something instead of an error.
        if (!state.user) {
          socialMode = 'global';
          const g = await anilist(globalQ, { page }, ctx1);
          return g ? pageOf(g) : null;
        }
        socialMode = null;
        const data = await anilist(friendsQ, { page }, ctx1);
        // A failed friends query must not be read as "no friend activity" and
        // silently demote the user to the global feed — that hid the error AND
        // changed what they were looking at.
        if (!data) return null;
        if (rawItems(data).length > 0) {
          socialMode = 'friends';
          return pageOf(data);
        }
        // Friends genuinely had nothing — fall back to everyone
        socialMode = 'global';
        const g = await anilist(globalQ, { page }, ctx1);
        return g ? pageOf(g) : null;
      }
      const data = await anilist(socialMode === 'friends' ? friendsQ : globalQ, { page }, ctx);
      // null means the request failed; returning an empty page here would
      // render as "no results" instead of an error the user can retry.
      return data ? pageOf(data) : null;
    }, renderActivity, (grid) => {
      attachActivityHandlers(grid);
      if (UI_NEW) markFeedDays(grid);
      syncSocialNotice(grid);
    }, (el) => { el.innerHTML = Array(5).fill(ACTIVITY_SKELETON).join(''); });
  }

  const who = state.user?.id || 0;
  const loaded = !!feed.querySelector('.activity-card:not(.is-placeholder)');
  if (!opts.refresh && loaded && socialLoadedFor === who && Date.now() - socialLoadedAt < SOCIAL_KEEP_MS) return;
  socialLoadedAt = Date.now();
  socialLoadedFor = who;
  const btn = document.getElementById('social-refresh-btn');
  if (btn) btn.disabled = true;
  try {
    await socialScroller.reload();
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.getElementById('social-refresh-btn')?.addEventListener('click', () => {
  document.getElementById('content')?.scrollTo({ top: 0 });
  loadSocial({ refresh: true });
});

// ============ SINGLE ACTIVITY OVERLAY ============
// "X liked your activity" used to open X's profile, because there was
// nowhere else to go. This is the somewhere else: the post itself, rendered
// by the same renderActivity/attachActivityHandlers pair the Social feed
// uses, so likes and replies work here exactly as they do there — with the
// whole text and the replies open, since this is the post you came to read.
let activityReqId = 0;

async function openActivity(activityId) {
  const id = safeId(activityId);
  if (!id) return;
  openPage('activity-overlay', id);
  loadActivity(id);
}
window.openActivity = openActivity;

async function loadActivity(id) {
  const body = document.getElementById('activity-body');
  if (!body) return;
  const myReq = ++activityReqId;
  body.innerHTML = ACTIVITY_SKELETON;

  // From AniList, not the cache: the likes and replies are the point, and a
  // cached copy brought them back without your own. A failure still falls
  // back to a saved copy if there is one.
  const meta = {};
  const data = await anilist(ACTIVITY_QUERY, { id }, { fresh: true, meta });
  if (myReq !== activityReqId) return;
  const act = data?.Activity;

  if (!act?.id) {
    const gone = meta.kind === 'notfound' || meta.kind === 'permanent';
    body.innerHTML = `
      <div class="state-panel" role="status">
        <p class="state-panel-title">Couldn’t load this activity</p>
        <p class="state-panel-text">${gone
          ? 'It may have been deleted, or belong to a private account.'
          : 'AniList didn’t answer. Check your connection and try again.'}</p>
        ${gone ? '' : '<button class="retry-btn" type="button">Retry</button>'}
      </div>`;
    body.querySelector('.retry-btn')?.addEventListener('click', () => loadActivity(id));
    return;
  }

  body.innerHTML = renderActivity(act, { full: true });
  attachActivityHandlers(body);
}

// Wire taps, likes, reply expansion + submission for every activity card in the feed
// Wired ONCE per feed element, not per card. The infinite scroller appends
// pages into this same container, so per-card binding stacked a fresh set of
// listeners on every previously-rendered card each time a page loaded — after
// N pages a page-1 card had N handlers, and a single reply tap fired
// SaveActivityReply N times (posting the same reply N times to AniList).
// Delegation means listener count is constant no matter how far you scroll,
// and newly appended cards work with no extra wiring.
function attachActivityHandlers(feed) {
  if (feed.dataset.delegated === '1') return;
  feed.dataset.delegated = '1';

  feed.addEventListener('click', (e) => {
    // Order matters: check the most specific targets first, since a tap on
    // the avatar is also inside the card.
    const spoiler = e.target.closest('.md-spoiler-btn');
    if (spoiler && feed.contains(spoiler)) {
      const hidden = spoiler.nextElementSibling;
      if (hidden) hidden.hidden = false;
      spoiler.remove();
      return;
    }

    const more = e.target.closest('.md-more');
    if (more && feed.contains(more)) {
      const textEl = more.previousElementSibling;
      if (textEl?.dataset.fullText !== undefined) {
        textEl.innerHTML = renderAniListText(textEl.dataset.fullText, { full: true }).html;
        delete textEl.dataset.fullText;
      }
      more.remove();
      return;
    }

    const userEl = e.target.closest('.user-tap');
    if (userEl && feed.contains(userEl)) {
      e.stopPropagation();
      const id = safeId(userEl.dataset.userId);
      if (id) openUser(id, userEl.dataset.userName);
      return;
    }

    const thumb = e.target.closest('.activity-thumb');
    if (thumb && thumb.dataset.mediaId && feed.contains(thumb)) {
      const id = safeId(thumb.dataset.mediaId);
      if (id) openMedia(id);
      return;
    }

    const likeBtn = e.target.closest('.like-btn');
    if (likeBtn && feed.contains(likeBtn)) {
      e.stopPropagation();
      handleLikeTap(likeBtn);
      return;
    }

    const replyToggle = e.target.closest('.reply-toggle');
    if (replyToggle && feed.contains(replyToggle)) {
      toggleReplyPanel(feed, replyToggle);
      return;
    }
  });

  feed.addEventListener('submit', (e) => {
    const form = e.target.closest('.activity-reply-form');
    if (!form || !feed.contains(form)) return;
    e.preventDefault();
    submitReply(form);
  });
}

const LIKE_MUTATION = `mutation ($id: Int) {
  ToggleLikeV2(id: $id, type: ACTIVITY) {
    ... on ListActivity { id likeCount isLiked }
    ... on TextActivity { id likeCount isLiked }
    ... on MessageActivity { id likeCount isLiked }
  }
}`;

// Every copy of one activity's like button on screen — the feed and the
// activity page can both show the same post.
function paintLike(activityId, liked, count) {
  document.querySelectorAll(`.like-btn[data-activity-id="${safeId(activityId)}"]`).forEach((btn) => {
    const n = Math.max(0, count);
    btn.classList.toggle('liked', liked);
    btn.dataset.count = String(n);
    btn.setAttribute('aria-pressed', String(liked));
    btn.setAttribute('aria-label', likeLabel(n));
    btn.querySelector('svg')?.setAttribute('fill', liked ? 'currentColor' : 'none');
    const c = btn.querySelector('.like-count');
    if (c) c.textContent = formatNum(n);
  });
}

// What AniList says now, for when a write's outcome is unknown (it may have
// landed before the connection dropped). Live, never cached.
async function readActivity(id) {
  const data = await anilist(ACTIVITY_QUERY, { id }, { cache: false });
  return data?.Activity?.id ? data.Activity : null;
}

// The heart turns over at once and the count moves; AniList's answer then
// confirms it. A failure puts it back and says so. A like is a toggle, so it
// is never re-sent blind: when the outcome is unknown, the activity is read
// back and shown as it really is.
async function handleLikeTap(btn) {
  if (!state.user) return openSignInModal();
  const id = safeId(btn.dataset.activityId);
  if (!id) return;
  // A second tap while one is in flight would toggle it straight back.
  if (btn.dataset.busy === '1') return;
  btn.dataset.busy = '1';
  const wasLiked = btn.classList.contains('liked');
  const oldCount = parseInt(btn.dataset.count, 10) || 0;
  paintLike(id, !wasLiked, oldCount + (wasLiked ? -1 : 1));
  try {
    const meta = {};
    const data = await anilist(LIKE_MUTATION, { id }, { meta });
    const updated = data?.ToggleLikeV2;
    if (typeof updated?.isLiked === 'boolean') {
      paintLike(id, updated.isLiked, updated.likeCount ?? oldCount);
      return;
    }
    // Landed but in a shape we didn't ask for, or may have landed: ask.
    if (updated || meta.uncertain) {
      const now = await readActivity(id);
      if (now && typeof now.isLiked === 'boolean') {
        paintLike(id, now.isLiked, now.likeCount || 0);
        if (now.isLiked === wasLiked) showToast(wasLiked ? 'Couldn’t remove your like — try again' : 'Couldn’t like that — try again');
        return;
      }
    }
    paintLike(id, wasLiked, oldCount);
    showToast(wasLiked ? 'Couldn’t remove your like — try again' : 'Couldn’t like that — try again');
  } finally {
    delete btn.dataset.busy;
  }
}

function toggleReplyPanel(feed, btn) {
  const id = btn.dataset.activityId;
  const panel = feed.querySelector(`.activity-replies[data-activity-id="${safeId(id)}"]`);
  if (!panel) return;
  const open = panel.classList.toggle('open');
  btn.setAttribute('aria-expanded', String(open));
  if (!open) return;

  ensureRepliesRendered(panel);

  const input = panel.querySelector('.activity-reply-input');
  if (input) setTimeout(() => input.focus(), 50);
}

// Replies are rendered on first expand rather than up front — building the
// full list for every card in the feed was wasted DOM for panels that stay
// collapsed. The JSON rides along in a data attribute set by renderActivity.
// Idempotent, so both the expand path and the post-reply path can call it.
function ensureRepliesRendered(panel) {
  const list = panel?.querySelector('.activity-reply-list');
  if (!list || list.dataset.rendered === '1') return list;
  list.dataset.rendered = '1';
  let replies = [];
  try { replies = JSON.parse(panel.dataset.replies || '[]'); } catch (err) {}
  if (replies.length) list.innerHTML = replies.map((r) => renderReply(r)).join('');
  delete panel.dataset.replies;  // free the payload once it's DOM
  return list;
}

function bumpReplyCount(activityId, delta) {
  document.querySelectorAll(`.reply-toggle[data-activity-id="${safeId(activityId)}"]`).forEach((btn) => {
    const n = Math.max(0, (parseInt(btn.dataset.count, 10) || 0) + delta);
    btn.dataset.count = String(n);
    btn.setAttribute('aria-label', repliesLabel(n));
    const c = btn.querySelector('.reply-count');
    if (c) c.textContent = formatNum(n);
  });
}

// The reply shows at once, marked as sending. A reply is never re-sent
// blind (it would post twice): when the outcome is unknown, the activity is
// read back to see whether it landed.
async function submitReply(form) {
  if (!state.user) return openSignInModal();
  const input = form.querySelector('.activity-reply-input');
  const text = input.value.trim();
  if (!text) return;
  const sendBtn = form.querySelector('.activity-reply-send');
  if (sendBtn.disabled) return;
  sendBtn.disabled = true;
  const activityId = safeId(form.dataset.activityId);
  const list = ensureRepliesRendered(form.closest('.activity-replies'));
  const me = { id: state.user.id, name: state.user.name, avatar: state.user.avatar };
  const tmp = document.createElement('div');
  tmp.innerHTML = renderReply({ text, user: me }, { pending: true });
  const pending = tmp.firstElementChild;
  if (list && pending) list.appendChild(pending);
  input.value = '';
  bumpReplyCount(activityId, 1);
  const mutation = `mutation ($activityId: Int, $text: String) {
    SaveActivityReply(activityId: $activityId, text: $text) {
      id text createdAt user { ${ACTIVITY_USER} }
    }
  }`;
  try {
    const meta = {};
    const data = await anilist(mutation, { activityId, text: encodeEmoji(text) }, { meta });
    let reply = data?.SaveActivityReply;
    if (!reply?.id && meta.uncertain) {
      const now = await readActivity(activityId);
      reply = (now?.replies || []).slice().reverse()
        .find((r) => r?.user?.id === state.user?.id && decodeEntities(r.text || '').trim() === decodeEntities(text)) || null;
    }
    if (reply?.id) {
      const done = document.createElement('div');
      done.innerHTML = renderReply(reply, { full: !!form.closest('#activity-body') });
      pending?.replaceWith(done.firstElementChild);
      return;
    }
    pending?.remove();
    bumpReplyCount(activityId, -1);
    // Give the text back, unless they've started another.
    if (!input.value) input.value = text;
    showToast('Couldn’t post your reply — try again');
  } finally {
    sendBtn.disabled = false;
  }
}

// ============ CATEGORY OVERLAY ("See all") ============

// opts.noSort: the entry IS the sort (Trending, Top, Popular), so no sort UI.
// opts.limit: stop after this many — "Top 100" ran on to 260 and beyond.
async function openCategory(sort, type, title, opts = {}) {
  openPage('category-overlay', `${sort}:${type}:${title}`);
  categoryState.sort = sort;
  categoryState.type = type;
  categoryState.limit = opts.limit || 0;
  document.getElementById('category-title').textContent = title;
  document.getElementById('category-sort-label').textContent = labelForSort(sort);
  // Hide the sort dropdown for categories that ARE the sort (Trending / Top / Popular)
  const sortBar = document.querySelector('#category-overlay .sort-trigger-bar');
  if (sortBar) sortBar.hidden = !!opts.noSort;
  if (UI_NEW) document.getElementById('category-grid').toggleAttribute('data-ranked', !!opts.limit);
  loadCategory();
}

// Lazily initialized infinite-scroll scroller for the See-All grid.
// One scroller instance handles every category — `reload()` re-fetches
// from page 1 whenever the user opens a new category or changes the sort.
let categoryScroller = null;

async function loadCategory() {
  if (!categoryScroller) {
    const grid = document.getElementById('category-grid');
    const scrollEl = document.querySelector('#category-overlay .overlay-body');
    const PER_PAGE = 25;
    categoryScroller = setupInfiniteScroll(grid, scrollEl, async (page, ctx) => {
      // Sort and type go in as variables, like every other browse query.
      const q = `query ($page: Int, $sort: [MediaSort], $type: MediaType) {
        Page(page: $page, perPage: ${PER_PAGE}) {
          pageInfo { hasNextPage }
          media(sort: $sort, type: $type, isAdult: false) { ${MEDIA_FRAGMENT} }
        }
      }`;
      const data = await anilist(q, { page, sort: [categoryState.sort], type: categoryState.type }, ctx);
      // null means the request failed; returning an empty page here would
      // render as "no results" instead of an error the user can retry.
      if (!data) return null;
      const limit = categoryState.limit;
      const room = limit ? Math.max(0, limit - (page - 1) * PER_PAGE) : Infinity;
      return {
        items: (data?.Page?.media || []).slice(0, room),
        hasMore: !!data?.Page?.pageInfo?.hasNextPage && room > PER_PAGE,
      };
    }, null, null, (el) => skeletonFill(el, 12), 'Nothing here yet.');
  }
  await categoryScroller.reload();
}

// A browse overlay's grid scroller, on the body it has now (a page set aside
// took the old one with it).
const overlayBody = (id) => document.querySelector(`#${id} .overlay-body`);

onPageClick('category-overlay', '#category-sort-btn', () => {
  openSortModal(categoryState.sort, (newSort) => {
    if (newSort === categoryState.sort) return;
    categoryState.sort = newSort;
    document.getElementById('category-sort-label').textContent = labelForSort(newSort);
    // A new order starts at its top; at 4000px down it opened mid-list.
    overlayBody('category-overlay').scrollTop = 0;
    loadCategory();
  });
});

// ============ PAGE STACK ============
// Every full-screen overlay is a page, and pages stack in the order they were
// opened, whatever opened them: a show from a friend's list lands above the
// friend, a relation above the show it belongs to, a show from Top 100 above
// Top 100. Back (the button, Escape, the system gesture) pops one page and the
// one under it is exactly as it was left — content, scroll, state.
//
// z-index comes from the stack (100 + depth), not from a fixed ladder: with a
// ladder a page opened from a higher overlay sat underneath it, so the tap
// seemed to do nothing.
//
// Each overlay is one DOM element, so a page opened in an overlay that is
// already further down the stack (show → relation, profile → show → friend)
// would overwrite that page. Instead the old page's .overlay-body is set
// aside — the element itself, with its listeners and any request still
// rendering into it — and a blank copy of the original markup takes its
// place. Popping the page puts the old body back.
//
//   openPage(id, key)  → true: a new page; false: `key` is already the page
//                        on top, so the caller re-renders it in place
//   closePage(id)      → pop that overlay's newest page (closeOverlay is the
//                        same thing, kept for the markup's onclick=)
//   closeAllPages()    → for leaving every overlay at once (a jump to a tab)
//   topPage()          → { id, key } of the page on top, or undefined
const PAGE_Z = 100;            // below modals (200) and the lightbox
const PAGE_STACK_MAX = 30;     // deeper than anyone browses; caps the DOM kept aside
const pageStack = [];          // [{ id, key, saved }], oldest first
// The overlays whose bodies carry listeners bound once at load. A blank copy
// wouldn't have them, so these are never set aside; none of them can be
// reached from a page above itself anyway.
const PAGE_NO_SNAPSHOT = new Set(['settings-overlay', 'follow-overlay']);
const PAGE_BLANKS = {};
document.querySelectorAll('.overlay').forEach((el) => {
  const body = el.querySelector('.overlay-body');
  if (body && !PAGE_NO_SNAPSHOT.has(el.id)) PAGE_BLANKS[el.id] = body.cloneNode(true);
});

// Module state that belongs to the page on screen, set aside with its body.
// save() runs as the page is covered by another in the same overlay;
// restore(saved, body, entry) runs as it comes back. A scroller is bound to
// its grid, so the set-aside page keeps its own and the new page gets a fresh
// one. Request counters are never rewound — a page whose load was cut short
// by the one above it just loads again (from cache) on return.
const scrollerHooks = (getState, getScroller, setScroller) => ({
  save: () => { const s = { state: { ...getState() }, scroller: getScroller() }; setScroller(null); return s; },
  restore: (s) => { Object.assign(getState(), s.state); setScroller(s.scroller); },
});
const PAGE_HOOKS = {
  'detail-overlay': {
    save: () => ({ media: currentMedia }),
    restore: (s, body) => {
      currentMedia = detailPageMedia.get(body) || s.media;
      if (currentMedia) document.getElementById('detail-title').textContent = pickTitle(currentMedia.title) || 'Detail';
    },
  },
  'user-overlay': {
    save: () => ({ ...userProfileState }),
    restore: (s, body) => {
      const { id, name, status, sort, counts } = s;
      Object.assign(userProfileState, { id, name, status, sort, counts });
      if (body.querySelector('#user-hero .skeleton')) loadUserProfile();
      if (body.querySelector('#user-list-rows .skeleton')) loadUserList();
      if (!counts) loadUserCounts();
    },
  },
  'activity-overlay': {
    restore: (s, body, entry) => { if (body.querySelector('.skeleton')) loadActivity(entry.key); },
  },
  'category-overlay': scrollerHooks(() => categoryState, () => categoryScroller, (v) => { categoryScroller = v; }),
  'genre-overlay': scrollerHooks(() => genreState, () => genreScroller, (v) => { genreScroller = v; }),
  'studio-overlay': scrollerHooks(() => studioState, () => studioScroller, (v) => { studioScroller = v; }),
  'staff-overlay': {
    save: () => { const s = { state: { ...staffState }, scroller: staffScroller }; staffScroller = null; return s; },
    restore: (s, body) => {
      Object.assign(staffState, s.state);
      staffScroller = s.scroller;
      if (body.querySelector('#staff-hero .skeleton')) loadStaffHero(staffState.id, staffState.name);
    },
  },
};

function topPage() { return pageStack[pageStack.length - 1]; }
function lastPageIndex(id) {
  for (let i = pageStack.length - 1; i >= 0; i--) if (pageStack[i].id === id) return i;
  return -1;
}

// Paint order follows the stack. Only an overlay's newest page is in the DOM,
// so that's the one whose depth it takes. A closed overlay keeps its last
// z-index, so it slides out over what it covered rather than under it.
function layoutPages() {
  pageStack.forEach((e, i) => {
    if (lastPageIndex(e.id) === i) document.getElementById(e.id).style.zIndex = String(PAGE_Z + i);
  });
}

function openPage(id, key) {
  const el = document.getElementById(id);
  if (!el) return false;
  const visible = el.classList.contains('visible');
  const top = topPage();
  if (visible && top?.id === id && (key === undefined || top.key === key)) return false;

  stopTrailers(document.getElementById('detail-overlay'));
  const live = visible ? lastPageIndex(id) : -1;
  if (live >= 0 && PAGE_BLANKS[id]) {
    // Set the current page aside and give the new one a blank body.
    const body = el.querySelector('.overlay-body');
    const title = el.querySelector('.overlay-title');
    pageStack[live].saved = {
      body, scroll: body.scrollTop, title: title?.textContent,
      state: PAGE_HOOKS[id]?.save?.(),
    };
    body.replaceWith(PAGE_BLANKS[id].cloneNode(true));
  } else if (live >= 0) {
    pageStack.splice(live, 1);     // can't keep two copies: just bring it up
  } else {
    const body = el.querySelector('.overlay-body');
    if (body) body.scrollTop = 0;  // a new page starts at the top
  }
  pageStack.push({ id, key, saved: null });
  while (pageStack.length > PAGE_STACK_MAX) {
    const old = pageStack.shift();
    if (lastPageIndex(old.id) < 0) document.getElementById(old.id).classList.remove('visible');
  }
  layoutPages();
  if (visible && top?.id !== id) {
    // Already up, lower in the stack: replay the slide-in, or it would just
    // blink into place on top. (On top already, the new page simply replaces
    // what's showing — sliding it in would flash whatever is underneath.)
    el.style.transition = 'none';
    el.classList.remove('visible');
    void el.offsetWidth;
    el.style.transition = '';
  }
  el.classList.add('visible');
  return true;
}

function closePage(id) {
  const el = document.getElementById(id);
  if (!el) return;
  if (id === 'detail-overlay') stopTrailers(el);
  const i = lastPageIndex(id);
  if (i >= 0) pageStack.splice(i, 1);
  const prev = lastPageIndex(id);
  const entry = pageStack[prev];
  if (entry?.saved) {
    // An earlier page in this same overlay: put it back as it was left.
    const { body, scroll, title, state: saved } = entry.saved;
    entry.saved = null;
    el.querySelector('.overlay-body').replaceWith(body);
    body.scrollTop = scroll;
    const titleEl = el.querySelector('.overlay-title');
    if (titleEl && title !== undefined) titleEl.textContent = title;
    PAGE_HOOKS[id]?.restore?.(saved || {}, body, entry);
    layoutPages();
    return;
  }
  el.classList.remove('visible');
  layoutPages();
}

function closeAllPages() {
  const ids = new Set(pageStack.map((e) => e.id));
  pageStack.length = 0;
  stopTrailers(document.getElementById('detail-overlay'));
  ids.forEach((id) => document.getElementById(id)?.classList.remove('visible'));
}

// Shows that are rendered from a page reload the one on screen after a write
// (a rating, an edit), but only if it's still the page on top — a slow save
// must not pull a page the user has left back up.
function refreshMediaPage(id) {
  const top = topPage();
  if (top?.id === 'detail-overlay' && top.key === id) openMedia(id);
}

// A click on `selector` anywhere in an overlay, whichever body it has now.
function onPageClick(overlayId, selector, fn) {
  document.getElementById(overlayId)?.addEventListener('click', (e) => {
    const el = e.target.closest(selector);
    if (el) fn(el, e);
  });
}

// ============ LAYER DISMISSAL / FOCUS ============
// Pages stack from 100 up (see PAGE STACK), modals sit at 200 and the
// lightbox at 10000, so Escape has to close the TOP one rather than all of
// them or an arbitrary one. Anything not listed here is a page.
const LAYER_CLOSERS = {
  'lightbox':        () => closeLightbox(),
  'sort-modal':      () => closeSortModal(),
  'theme-modal':     () => closeThemeModal(),
  'list-edit-modal': () => closeListEditSheet(),
  'rate-modal':      () => closeRateModal(),
  'signin-modal':    () => closeSignInModal(),
  'filter-modal':    () => closeFilterModal(),
  'season-modal':    () => closeSeasonModal(),
};
// Every sheet and the lightbox. They're painted above the pages, so whatever a
// tapped notification opens would come up hidden behind them.
function closeSheets() {
  Object.keys(LAYER_CLOSERS).forEach((id) => {
    if (document.getElementById(id)?.classList.contains('visible')) LAYER_CLOSERS[id]();
  });
}
const LAYER_SELECTOR = '.modal-backdrop, .overlay, .lightbox';

function closeTopLayer() {
  const open = Array.from(document.querySelectorAll(LAYER_SELECTOR))
    .filter((el) => el.classList.contains('visible'));
  if (!open.length) return false;
  // Read the painted z-index: pages get theirs from the stack, modals and the
  // lightbox from the stylesheet.
  const z = (el) => parseInt(getComputedStyle(el).zIndex, 10) || 0;
  const top = open.reduce((a, b) => (z(b) >= z(a) ? b : a));
  const closer = LAYER_CLOSERS[top.id];
  if (closer) closer();
  else closePage(top.id);
  return true;
}

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  closeTopLayer();
  // Always cancelled: an uncancelled Escape also fires the back-gesture
  // CloseWatcher below, which would close a second layer — or, with none
  // open, switch tabs on a desktop keyboard.
  e.preventDefault();
});

// ============ BACK GESTURE ============
// The app is one page, so the system back gesture (Android back, the edge
// swipe in an installed PWA) used to have nothing to go back to and closed
// the app. Each back now does the first of:
//   1. an open layer → close the top one (same as Escape)
//   2. a tab other than the landing tab → go to the landing tab
//   3. otherwise → "back again to close"; a second back within the toast's
//      lifetime leaves, because nothing is armed to catch it until it ends.
//
// Caught with a CloseWatcher where there is one (Chrome on Android): back
// then fires its close event without navigating at all. The history-entry
// fallback works, but a history back is a navigation, and Chrome animates it
// by sliding in a screenshot of the entry being returned to — a stale frame
// of this same page, often with a show still open — before the app has done
// anything. That was the show appearing above or below on every back.
//
// One catcher at a time rather than one per layer: layers also close by tap,
// swipe and Escape, and a stack would drift out of step with them.
const BACK_EXIT_WINDOW = 2000;
const HAS_CLOSE_WATCHER = typeof window.CloseWatcher === 'function';
let backExitTimer = null;
let backWatcher = null;
let backWatcherTrusted = false;

function handleBack() {
  if (closeTopLayer()) return armBackTrap();
  if (UI_NEW && leaveSearch()) return armBackTrap();
  const landing = landingTab();
  if (state.activeTab !== landing) {
    switchTab(landing);
    return armBackTrap();
  }
  if (backExitTimer) return;
  showToast('Swipe back again to close', { duration: BACK_EXIT_WINDOW });
  backExitTimer = setTimeout(() => { backExitTimer = null; armBackTrap(); }, BACK_EXIT_WINDOW);
}

function armBackTrap() {
  if (HAS_CLOSE_WATCHER) {
    // A watcher made without a user gesture may be ignored (Chrome's guard
    // against pages trapping back), so one made during a gesture replaces it.
    const trusted = !!navigator.userActivation?.isActive;
    if (backWatcher && (backWatcherTrusted || !trusted)) return;
    if (backWatcher) backWatcher.destroy();
    try {
      const w = new CloseWatcher();
      w.onclose = () => { if (backWatcher === w) backWatcher = null; handleBack(); };
      backWatcher = w;
      backWatcherTrusted = trusted;
    } catch (e) { backWatcher = null; }
    return;
  }
  if (history.state && history.state.anilogTrap) return;
  history.pushState({ anilogTrap: true }, '');
}

if (!HAS_CLOSE_WATCHER) window.addEventListener('popstate', handleBack);

// Focus follows the top layer, and everything under it is inert.
//
//   - A layer that opens takes focus on its back/close button, or its heading
//     for a sheet — never its first field, which on a phone would scroll the
//     page or raise the keyboard. A screen reader or keyboard user lands in
//     the dialog that just opened instead of behind it.
//   - Everything under the top layer is inert: the tab content, the bottom
//     nav and the pages underneath. (Closed layers are visibility:hidden in
//     the stylesheet, which takes them out of the tab order on its own and
//     lets an opener focus into one synchronously.)
//   - Closing a layer returns focus to whatever had it when the layer opened,
//     the lightbox included.
// Watching the class attribute covers every layer without touching any of
// the open/close call sites — including ones added later. And style: Back to
// an earlier page in the same overlay changes only its z-index (see
// layoutPages), and that changes which layer is on top.
const _layerFocusReturn = new WeakMap();
let _focusTop = null;

function layerZ(el) { return parseInt(getComputedStyle(el).zIndex, 10) || 0; }

function layerEntryPoint(layer) {
  const btn = layer.querySelector('.back-btn, .lightbox-close');
  if (btn) return btn;
  const heading = document.getElementById(layer.getAttribute('aria-labelledby') || '')
    || layer.querySelector('h2, h3');
  if (heading && !heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  return heading || layer;
}

function syncLayers() {
  const layers = Array.from(document.querySelectorAll(LAYER_SELECTOR));
  const open = layers.filter((el) => el.classList.contains('visible'));
  const top = open.length ? open.reduce((a, b) => (layerZ(b) >= layerZ(a) ? b : a)) : null;
  // Before anything turns inert: that would move focus out from under us.
  open.forEach((el) => {
    if (!_layerFocusReturn.has(el)) _layerFocusReturn.set(el, document.activeElement);
  });
  const closed = layers.filter((el) => !el.classList.contains('visible') && _layerFocusReturn.has(el));

  [document.getElementById('content'), document.querySelector('.bottombar')].forEach((el) => {
    if (el) el.inert = !!top;
  });
  layers.forEach((el) => { el.inert = !!top && el !== top && open.includes(el); });
  // Where toasts go while a sheet is up (.toast-stack in app.css).
  document.getElementById('toast-stack').classList.toggle('over-sheet', open.some((el) => el.matches('.modal-backdrop')));

  let restored = false;
  closed.forEach((el) => {
    const prev = _layerFocusReturn.get(el);
    _layerFocusReturn.delete(el);
    if (!restored && prev && prev !== document.body && prev.isConnected && !prev.closest('[inert]')
        && (!top || top.contains(prev))) {
      try { prev.focus({ preventScroll: true }); restored = document.activeElement === prev; } catch (err) {}
    }
  });
  if (top && top !== _focusTop && !top.contains(document.activeElement)) {
    try { layerEntryPoint(top).focus({ preventScroll: true }); } catch (err) {}
  }
  _focusTop = top;
}
new MutationObserver((mutations) => {
  if (mutations.some((m) => m.target instanceof HTMLElement && m.target.matches(LAYER_SELECTOR))) syncLayers();
}).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
syncLayers();

function closeOverlay(id) {
  closePage(id);
}

// ============ GENRE OVERLAY ============

async function openGenre(genre, type) {
  openPage('genre-overlay', `${genre}:${type || 'ANIME'}`);
  genreState.genre = genre;
  genreState.type = type || 'ANIME';
  genreState.sort = 'POPULARITY_DESC';
  document.getElementById('genre-title').textContent = genre;
  document.getElementById('genre-sort-label').textContent = labelForSort(genreState.sort);
  loadGenre();
}

let genreScroller = null;
async function loadGenre() {
  const grid = document.getElementById('genre-grid');
  if (!grid) return;

  if (!genreScroller) {
    // Overlays scroll their own .overlay-body, not #content — using the wrong
    // root makes the IntersectionObserver never fire and pagination stall.
    const scrollEl = grid.closest('.overlay-body');
    genreScroller = setupInfiniteScroll(grid, scrollEl, async (page, ctx) => {
      const q = `query ($genre: String, $type: MediaType, $sort: [MediaSort], $page: Int) {
        Page(page: $page, perPage: 30) {
          pageInfo { hasNextPage }
          media(genre: $genre, type: $type, sort: $sort, isAdult: false) {
            ${MEDIA_FRAGMENT}
          }
        }
      }`;
      const data = await anilist(q, {
        genre: genreState.genre, type: genreState.type, sort: [genreState.sort], page,
      }, ctx);
      // null means the request failed; returning an empty page here would
      // render as "no results" instead of an error the user can retry.
      if (!data) return null;
      return {
        items: data?.Page?.media || [],
        hasMore: data?.Page?.pageInfo?.hasNextPage || false,
      };
    }, null, null, (el) => skeletonFill(el, 12), 'No results for this genre.');
  }

  await genreScroller.reload();
}

onPageClick('genre-overlay', '#genre-sort-btn', () => {
  openSortModal(genreState.sort, (newSort) => {
    if (newSort === genreState.sort) return;
    genreState.sort = newSort;
    document.getElementById('genre-sort-label').textContent = labelForSort(newSort);
    overlayBody('genre-overlay').scrollTop = 0;
    loadGenre();
  });
});

// ============ STUDIO OVERLAY ============

// Studio gets one extra sort option (Oldest) on top of the standard set
const STUDIO_SORT_OPTIONS = [
  { value: 'POPULARITY_DESC', label: 'Popular' },
  { value: 'SCORE_DESC',      label: 'Top Rated' },
  { value: 'TRENDING_DESC',   label: 'Trending' },
  { value: 'START_DATE_DESC', label: 'Newest' },
  { value: 'START_DATE',      label: 'Oldest' },
];
function studioSortLabel(v) {
  return STUDIO_SORT_OPTIONS.find(o => o.value === v)?.label || 'Sort';
}

async function openStudio(id, name) {
  openPage('studio-overlay', id);
  studioState.id = id;
  studioState.name = name;
  studioState.sort = 'POPULARITY_DESC';
  document.getElementById('studio-title').textContent = name;
  document.getElementById('studio-sort-label').textContent = studioSortLabel(studioState.sort);
  loadStudio();
}

let studioScroller = null;
async function loadStudio() {
  const grid = document.getElementById('studio-grid');
  if (!grid) return;

  if (!studioScroller) {
    const scrollEl = grid.closest('.overlay-body');
    studioScroller = setupInfiniteScroll(grid, scrollEl, async (page, ctx) => {
      // AniList's Studio.media DOES NOT accept a `type` argument — including
      // one returns a 400 error and the overlay shows nothing.
      // (Studios only produce anime so the filter was always redundant anyway.)
      //
      // `isMain: true` keeps the works this studio actually animated, not the
      // ones it sat on the production committee for — without it Production
      // I.G lists all of Attack on Titan, which WIT animated. This used to be
      // done here, by reading isMainStudio off each edge and dropping the
      // rest; when that flag came back unset every show was dropped, page
      // after page, and the studio opened empty. Filtering on AniList's side
      // means every page is real works.
      const q = `query ($id: Int, $sort: [MediaSort], $page: Int) {
        Studio(id: $id) {
          media(sort: $sort, isMain: true, page: $page, perPage: 30) {
            pageInfo { hasNextPage }
            nodes { ${MEDIA_FRAGMENT} }
          }
        }
      }`;
      const data = await anilist(q, { id: studioState.id, sort: [studioState.sort], page }, ctx);
      // A failed request is not an empty studio: null makes the scroller say
      // "Couldn't load" with a Retry instead of "No animation works found".
      const media = data?.Studio?.media;
      if (!media) return null;
      // Repeats — across pages, and within one when AniList credits the same
      // studio twice on a title — are dropped by the scroller itself.
      return { items: media.nodes || [], hasMore: !!media.pageInfo?.hasNextPage };
    }, null, null, (el) => skeletonFill(el, 12), 'No animation works found.');
  }

  await studioScroller.reload();
}

onPageClick('studio-overlay', '#studio-sort-btn', () => {
  openSortModal(studioState.sort, (newSort) => {
    if (newSort === studioState.sort) return;
    studioState.sort = newSort;
    document.getElementById('studio-sort-label').textContent = studioSortLabel(newSort);
    overlayBody('studio-overlay').scrollTop = 0;
    loadStudio();
  }, 'Sort Studio Works', STUDIO_SORT_OPTIONS);
});

// The title language changed: the browse grids that are up redraw in it. A
// page set aside under another keeps its old titles until it's reopened.
function refreshBrowseOverlays() {
  const up = (id) => document.getElementById(id)?.classList.contains('visible');
  if (up('category-overlay') && categoryScroller) loadCategory();
  if (up('genre-overlay') && genreScroller) loadGenre();
  if (up('studio-overlay') && studioScroller) loadStudio();
}


// ============ CHARACTER OVERLAY ============
let currentMedia = null;

// `media` is the show page the character was tapped on (its cast arrived with
// the below-the-fold request).
function openCharacter(charId, media = currentMedia) {
  const edge = media?.characters?.edges?.find(e => e?.node?.id === charId);
  if (!edge) return;
  const char = edge.node;
  const vas = edge.voiceActors || [];
  openPage('character-overlay', charId);
  document.getElementById('character-title').textContent = char.name?.userPreferred || 'Character';
  const body = document.getElementById('character-body');

  // Deliberately the same shape as the voice-actor screen: .staff-hero for
  // the subject, then full-width rows. This page used to be the odd one out
  // — its own hero treatment and an inset rounded card — which made it read
  // as a different app from every other overlay.
  const show = UI_NEW && pickTitle(media.title);
  const sub = (edge.role ? `${edge.role.toLowerCase()} character` : 'Character') + (show ? ` in ${show}` : '');
  body.innerHTML = `
    <div class="staff-hero"${UI_NEW ? ` data-tint="${safeTint(media.coverImage?.color)}"` : ''}>
      <div class="staff-hero-image"${bgImageAttr(char.image?.large)}></div>
      <div class="staff-hero-info">
        <div class="staff-hero-name">${escapeHtml(char.name?.userPreferred || '')}</div>
        <div class="staff-hero-sub">${escapeHtml(sub)}</div>
      </div>
    </div>
    ${vas.length ? `
      <div class="va-list">
        ${vas.filter(va => safeId(va?.id)).map(va => `
          <button type="button" class="va-row btn-bare" data-va-id="${safeId(va.id)}" data-va-name="${escapeHtml(va.name?.userPreferred || '')}">
            <span class="va-image"${bgImageAttr(va.image?.large)}></span>
            <span class="va-info">
              <span class="va-name">${escapeHtml(va.name?.userPreferred || '')}</span>
              <span class="va-lang">${escapeHtml(va.languageV2 || 'Voice actor')}</span>
            </span>
            <svg class="va-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>
          </button>
        `).join('')}
      </div>
    ` : `
      <div class="state-panel" role="status"><p class="state-panel-text">No voice actors listed for this character.</p></div>
    `}
  `;
}
onPageClick('character-overlay', '.va-row', (row) => openVA(safeId(row.dataset.vaId), row.dataset.vaName));

// ============ STAFF (VOICE ACTOR) OVERLAY ============

// Staff (VA) uses CharacterSort — different enum from MediaSort
// characterMedia sorts by MediaSort, not CharacterSort — see loadStaff for
// why we query that field. MAIN_ROLES has no MediaSort equivalent, so it
// fetches by popularity and reorders the page client-side.
const STAFF_SORT_OPTIONS = [
  { value: 'POPULARITY_DESC', label: 'Popular' },
  { value: 'MAIN_ROLES',      label: 'Main Roles' },
  { value: 'START_DATE_DESC', label: 'Newest' },
];
function staffSortLabel(v) {
  return STAFF_SORT_OPTIONS.find(o => o.value === v)?.label || 'Sort';
}

async function openVA(id, name) {
  if (!id) return;
  openPage('staff-overlay', id);
  staffState.id = id;
  staffState.name = name;
  staffState.sort = 'POPULARITY_DESC';
  document.getElementById('staff-title').textContent = name || 'Voice Actor';
  document.getElementById('staff-sort-label').textContent = staffSortLabel(staffState.sort);
  loadStaffHero(id, name);
  loadStaff();
}

onPageClick('staff-overlay', '#staff-sort-btn', () => {
  openSortModal(staffState.sort, (newSort) => {
    staffState.sort = newSort;
    document.getElementById('staff-sort-label').textContent = staffSortLabel(newSort);
    loadStaff();
  }, 'Sort by', STAFF_SORT_OPTIONS);
});

// Bumped per load, so a slow answer for the person opened before can't land
// on the one opened after.
let staffHeroReq = 0;

// opts.fresh: from a Retry tap — skip the cache, go to the network.
async function loadStaffHero(id, name, opts = {}) {
  const my = ++staffHeroReq;
  const hero = document.getElementById('staff-hero');
  if (!hero) return;
  hero.innerHTML = `
    <div class="staff-hero">
      <div class="staff-hero-image skeleton"></div>
      <div class="staff-hero-info">
        <div class="skeleton skel-line-lg"></div>
        <div class="skeleton skel-line-sm"></div>
      </div>
    </div>
  `;
  const q = `query ($id: Int) { Staff(id: $id) { name { userPreferred } image { large } languageV2 primaryOccupations } }`;
  const data = await anilist(q, { id }, { fresh: !!opts.fresh });
  if (my !== staffHeroReq) return;
  const s = data?.Staff;
  if (!s) {
    // The name came with the tap, so the page still says who this is.
    hero.innerHTML = `
      <div class="staff-hero">
        <div class="staff-hero-image"></div>
        <div class="staff-hero-info">
          <div class="staff-hero-name">${escapeHtml(name || 'Voice actor')}</div>
          <div class="staff-hero-sub">Couldn't load details. <button class="retry-btn" type="button">Retry</button></div>
        </div>
      </div>`;
    hero.querySelector('.retry-btn')?.addEventListener('click', () => loadStaffHero(id, name, { fresh: true }));
    return;
  }
  const sub = s.languageV2 ? `${s.languageV2} voice actor` : (s.primaryOccupations?.[0] || 'Staff');
  hero.innerHTML = `
    <div class="staff-hero">
      <div class="staff-hero-image"${bgImageAttr(s.image?.large)}></div>
      <div class="staff-hero-info">
        <div class="staff-hero-name">${escapeHtml(s.name?.userPreferred || '')}</div>
        <div class="staff-hero-sub">${escapeHtml(sub)}</div>
      </div>
    </div>
  `;
}

let staffScroller = null;
async function loadStaff() {
  const grid = document.getElementById('staff-grid');
  if (!grid) return;

  // One delegated listener on the grid instead of one per card. Binding
  // per-card here would restack handlers on every appended page, the same
  // way it did in the Social feed.
  if (grid.dataset.delegated !== '1') {
    grid.dataset.delegated = '1';
    grid.addEventListener('click', (e) => {
      const card = e.target.closest('.va-role-row');
      if (!card || !grid.contains(card)) return;
      const id = parseInt(card.dataset.mediaId, 10);
      if (!isNaN(id)) openMedia(id);
    });
  }

  if (!staffScroller) {
    const scrollEl = grid.closest('.overlay-body');
    staffScroller = setupInfiniteScroll(grid, scrollEl, async (page, ctx) => {
      // characterMedia, not characters. Staff.characters returns a CHARACTER
      // connection — its edges are shaped around the character, and the
      // media on them isn't reliably populated. Every row needs a show, so
      // the renderer dropped edges without one and the screen came up empty
      // with no error to explain it. characterMedia is the media-shaped view
      // of the same relationship: one edge per show, carrying the characters
      // played in it, which is exactly a row.
      //
      // perPage 20: two screens' worth at any density, and each edge now
      // carries a cover, so the page is heavier than the old character-only
      // one. The observer prefetches 400px early, so a smaller page still
      // arrives before the user reaches the end.
      const q = `query ($id: Int, $sort: [MediaSort], $page: Int) {
        Staff(id: $id) {
          characterMedia(sort: $sort, page: $page, perPage: 20) {
            pageInfo { hasNextPage }
            edges {
              characterRole
              characters { id name { userPreferred } image { large } }
              node {
                id
                type
                title { userPreferred english romaji }
                coverImage { large color }
              }
            }
          }
        }
      }`;
      const apiSort = staffState.sort === 'MAIN_ROLES' ? 'POPULARITY_DESC' : staffState.sort;
      const data = await anilist(q, { id: staffState.id, sort: [apiSort], page }, ctx);
      if (!data) return null;
      const conn = data.Staff?.characterMedia;
      let edges = conn?.edges || [];
      if (staffState.sort === 'MAIN_ROLES') {
        const rank = (e) => (e?.characterRole === 'MAIN' ? 0 : e?.characterRole === 'SUPPORTING' ? 1 : 2);
        edges = edges.slice().sort((a, b) => rank(a) - rank(b));
      }
      return {
        items: edges,
        hasMore: conn?.pageInfo?.hasNextPage || false,
      };
    }, renderVACharCard, null, (el) => skeletonFillVARoles(el, 8), 'No roles found.');
  }

  await staffScroller.reload();
}


// ============ MEDIA DETAIL ============
// Bumped on every openMedia so a slow response for an anime the user has
// already navigated away from can't overwrite the one they're looking at.
// detailReqOf holds the newest request per detail body, detailPageMedia the
// show each body is rendering — the page's own copy of the cached response,
// which the sections below the fold are added to (see openMedia).
let detailReqId = 0;
const detailReqOf = new WeakMap();
const detailPageMedia = new WeakMap();

// Every detail page there is: the one on screen and any set aside under
// another show (see PAGE STACK). A write repaints all of them, so Back never
// returns to a page that still shows the old progress or score.
function detailBodies() {
  const out = [];
  const live = document.getElementById('detail-body');
  if (live) out.push(live);
  pageStack.forEach((e) => { if (e.id === 'detail-overlay' && e.saved?.body) out.push(e.saved.body); });
  return out;
}

// The show a click inside a detail page belongs to.
function detailMediaOf(el) {
  return detailPageMedia.get(el.closest('.overlay-body')) || null;
}

// Fetches list entries from people you follow who have this anime, then
// renders a horizontal row of their avatars above the Genres section.
// Signed-in only — `isFollowing: true` needs auth to know who "you" are.
async function loadDetailFriends(mediaId, body) {
  const q = `query ($mediaId: Int) {
    Page(page: 1, perPage: 30) {
      mediaList(mediaId: $mediaId, isFollowing: true, sort: UPDATED_TIME_DESC) {
        userId status score(format: POINT_10) progress
        user { id name avatar { medium large } }
      }
    }
  }`;
  // Low priority: a nice-to-have row, and the fourth request a show used to
  // cost. Under a busy minute the budget drops it and the row stays hidden.
  const data = await anilist(q, { mediaId }, { priority: 'low' });
  const entries = data?.Page?.mediaList || [];
  // Bail if this page shows a different anime by now. Looked up after the
  // wait: a refresh re-renders the page, section and all.
  if (detailPageMedia.get(body)?.id !== mediaId) return;
  const section = body.querySelector('#detail-friends');
  if (!section || !entries.length) return; // leave section hidden

  const STATUS_TITLES = {
    CURRENT: 'Watching', PLANNING: 'Planning', COMPLETED: 'Completed',
    PAUSED: 'Paused', DROPPED: 'Dropped', REPEATING: 'Rewatching',
  };
  const avatars = entries
    .filter(e => safeId(e?.user?.id) && e?.user?.name)
    .map((e) => {
      const src = e.user.avatar?.medium || e.user.avatar?.large || '';
      const status = STATUS_TITLES[e.status] ? e.status : '';
      const title = `${e.user.name} · ${STATUS_TITLES[status] || 'On list'}${e.score ? ` · ${e.score}★` : ''}`;
      return `
        <button type="button" class="friend-avatar user-tap btn-bare" data-user-id="${safeId(e.user.id)}" data-user-name="${escapeHtml(e.user.name)}" data-status="${status}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}">
          <span class="friend-avatar-img"${bgImageAttr(src)}></span>
          <span class="friend-avatar-name">${escapeHtml(e.user.name)}</span>${UI_NEW ? friendNote(e, STATUS_TITLES[status]) : ''}
        </button>`;
    }).join('');
  if (!avatars) return;

  section.innerHTML = `
    <h4>Friends</h4>
    <div class="friends-avatars">${avatars}</div>
  `;
  section.hidden = false;
}

// Placeholders for the below-the-fold sections, shown the moment the detail
// renders. Previously these stayed `hidden` until their data arrived, so the
// page looked finished — streaming links and the trailer come from the CORE
// query and were already there — while three sections were still missing, then
// appeared and shoved everything down. A skeleton says "more is coming here"
// and reserves the right amount of room.
function showDetailSkeletons(body) {
  const relCarousel = body.querySelector('[data-relations-carousel]');
  const recsCarousel = body.querySelector('[data-recs-carousel]');
  const charsRow = body.querySelector('[data-chars-row]');
  if (relCarousel) { skeletonFill(relCarousel, 4); body.querySelector('[data-relations-section]').hidden = false; }
  if (recsCarousel) { skeletonFill(recsCarousel, 4); body.querySelector('[data-recs-section]').hidden = false; }
  if (charsRow) {
    charsRow.innerHTML = Array(4).fill(`
      <div class="character-card">
        <div class="character-image skeleton"></div>
        <div class="skeleton skel-char-name"></div>
      </div>
    `).join('');
    body.querySelector('[data-chars-section]').hidden = false;
  }
}

// A section that never got data shouldn't sit there as a permanent skeleton.
// Hide it and drop the placeholders — leaving them in a hidden container keeps
// dead nodes (and their shimmer animation) alive for nothing.
function clearSection(body, sectionSel) {
  const section = body.querySelector(sectionSel);
  if (!section) return;
  section.hidden = true;
  const holder = section.querySelector('.carousel, .character-row');
  if (holder) holder.innerHTML = '';
}

const DETAIL_BELOW_QUERY = `query ($id: Int) { Media(id: $id) { ${MEDIA_DETAIL_BELOW} } }`;

// Fills relations, recommendations and characters from the one below-the-fold
// request (MEDIA_DETAIL_BELOW), which openMedia starts alongside the core one.
// Guarded by the show, not by detailReqOf: a header refresh after an edit
// bumps that, and must not strand these sections as skeletons.
async function loadDetailExtras(mediaId, body, pending) {
  const page = detailPageMedia.get(body);
  const stale = () => detailPageMedia.get(body) !== page;
  const data = (await pending)?.Media || null;
  if (stale() || !page) return;

  if (!data) {
    ['[data-recs-section]', '[data-relations-section]', '[data-chars-section]'].forEach((s) => clearSection(body, s));
    const slot = body.querySelector('[data-extras-error]');
    if (!slot) return;
    slot.innerHTML = `<div class="state-panel is-inline" role="status">
      <span>Couldn't load characters and related shows.</span>
      <button class="retry-btn" type="button">Retry</button></div>`;
    slot.hidden = false;
    slot.querySelector('.retry-btn').addEventListener('click', () => {
      slot.hidden = true;
      slot.innerHTML = '';
      showDetailSkeletons(body);
      loadDetailExtras(mediaId, body, anilist(DETAIL_BELOW_QUERY, { id: mediaId }, { fresh: true }));
    });
    return;
  }
  // The page's own copy, never the cached response: openCharacter reads the
  // cast from here, and a relations setting change re-walks from here.
  page.characters = data.characters;
  page.relations = data.relations;
  page.recommendations = data.recommendations;
  renderDetailCharacters(body, data);
  renderDetailRecs(body, data);
  renderDetailRelations(body, data.relations, mediaId, stale);
}

// Characters: the heavy half (12 characters, each with a voiceActors array).
function renderDetailCharacters(body, data) {
  const charEdges = (data?.characters?.edges || []).filter((e) => safeId(e?.node?.id));
  const charsRow = body.querySelector('[data-chars-row]');
  if (!charEdges.length || !charsRow) return clearSection(body, '[data-chars-section]');
  charsRow.innerHTML = charEdges.map((e) => `
    <button type="button" class="character-card btn-bare" data-character-id="${safeId(e.node.id)}">
      <span class="character-image">${coverImg(e.node.image?.large)}</span>
      <span class="character-name">${escapeHtml(e.node.name?.userPreferred || '')}</span>
      <span class="character-role">${e.role ? escapeHtml(e.role.toLowerCase()) : ''}</span>
    </button>
  `).join('');
  body.querySelector('[data-chars-section]').hidden = false;
}

function renderDetailRecs(body, data) {
  const recs = (data?.recommendations?.edges || [])
    .map((e) => e?.node?.mediaRecommendation)
    .filter((r) => r?.type === 'ANIME');
  const recsCarousel = body.querySelector('[data-recs-carousel]');
  if (recs.length && recsCarousel) {
    recsCarousel.innerHTML = recs.map(renderCard).join('');
    body.querySelector('[data-recs-section]').hidden = false;
  } else {
    clearSection(body, '[data-recs-section]');
  }
}

// Relations — expandRelations walks PREQUEL/SEQUEL outward so the whole
// season chain shows, not just the directly adjacent entries.
async function renderDetailRelations(body, relations, mediaId, stale) {
  const relSection = body.querySelector('[data-relations-section]');
  const relCarousel = body.querySelector('[data-relations-carousel]');
  if (!relSection || !relCarousel) return;

  const direct = filterRelations(relations?.edges);
  if (direct.length) {
    relCarousel.innerHTML = direct.map(renderRelationCard).join('');
    relSection.hidden = false;
  } else {
    // Nothing showable yet — drop the skeleton rather than leaving it up while
    // the walk runs. A show whose only relation is its source manga filters
    // down to nothing here, and the walk will never find an anime either, so
    // the section would otherwise sit there full of placeholders forever.
    // paint() re-shows it if the walk does turn something up.
    relCarousel.innerHTML = '';
    relSection.hidden = true;
  }
  // Paint each level of the walk as it lands rather than waiting for the whole
  // chain — a long franchise used to sit on the direct relations for seconds.
  const paint = (edges) => {
    if (stale() || !edges.length) return;
    relCarousel.innerHTML = edges.map(renderRelationCard).join('');
    relSection.hidden = false;
  };
  try {
    paint(await expandRelations(relations?.edges, mediaId, paint));
  } catch (e) { /* the direct list above stays as the fallback */ }
}

// Settings → Relations changed: re-walk every open show from the relations it
// already has, instead of reloading the page (which only happens for the page
// on top — and Settings is on top when the setting changes).
function refreshDetailRelations() {
  detailBodies().forEach((body) => {
    const page = detailPageMedia.get(body);
    if (!page?.relations) return;
    renderDetailRelations(body, page.relations, page.id, () => detailPageMedia.get(body) !== page);
  });
}

// The top of the detail page: banner, cover, title, the numbers, what airs
// next, and the actions. One function for two callers — the full render, and
// the instant one openMedia paints from cached card data (`seed`), which has
// no studio, banner, member counts or full list entry yet. Those slots are
// skeletoned at their real size, and the next-episode line is drawn from the
// card's own airing data, so the full render lands without the layout moving.
function detailHeadHtml(m, seed) {
  const cover = m.coverImage || {};
  const titleText = pickTitle(m.title);
  // The small cover is already in the browser's cache from the list; layered
  // under the big one, the art is there on the first frame and sharpens.
  const layers = escapeHtml([...new Set([cover.extraLarge, cover.large].map(safeImageUrl).filter(Boolean))]
    .map(cssUrl).join(', '));
  const tint = safeTint(cover.color);
  const banner = safeImageUrl(m.bannerImage) ? escapeHtml(cssUrl(m.bannerImage)) : (seed ? 'none' : layers || 'none');
  const bigCover = safeImageUrl(cover.extraLarge || cover.large);

  const sub = [];
  const studio = m.studios?.nodes?.[0];
  if (studio && safeId(studio.id) && studio.name) {
    sub.push(`<button type="button" class="sub-studio btn-bare" data-studio-id="${safeId(studio.id)}" data-studio-name="${escapeHtml(studio.name)}">${escapeHtml(studio.name)}</button>`);
  } else if (seed) {
    sub.push('<i class="skeleton sub-studio-skel"></i>');
  }
  const seasonText = m.season ? `${capitalize(m.season)} ${m.seasonYear || ''}`.trim() : (m.startDate?.year || '');
  if (seasonText) sub.push(escapeHtml(String(seasonText)));
  const fmt = FORMAT_OPTIONS.find(o => o.value === m.format)?.label;
  if (fmt) sub.push(escapeHtml(fmt));
  if (m.episodes) sub.push(`${safeId(m.episodes)} ${m.episodes === 1 ? 'episode' : 'episodes'}`);
  const airingStatus = AIRING_STATUS_LABELS[m.status];
  if (airingStatus) sub.push(airingStatus);

  const entry = m.mediaListEntry;
  const signedIn = !!state.accessToken;
  const stat = (value, label, extra = '') =>
    `<div class="dstat"${extra}><strong>${value}</strong><span>${label}</span></div>`;
  const stats = [];
  stats.push(stat(m.averageScore ? (m.averageScore / 10).toFixed(1) : '—', 'Score'));
  // Your score sits beside the community one instead of replacing it — rating
  // a show used to hide what everyone else thought of it.
  if (signedIn) {
    const mine = entry?.score > 0 ? entry.score : null;
    stats.push(seed
      ? stat('<i class="skeleton dstat-skel"></i>', 'Your score')
      : `<button type="button" class="dstat dstat-you score-clickable${mine ? ' rated' : ''}" id="detail-score-pill" aria-label="${mine ? `Your score ${mine} — change` : 'Rate this anime'}"><strong>${mine ?? '+'}</strong><span>${mine ? 'Your score' : 'Rate'}</span></button>`);
  }
  if (seed) {
    stats.push(stat('<i class="skeleton dstat-skel"></i>', 'Members'), stat('<i class="skeleton dstat-skel"></i>', 'Favourites'));
  } else {
    stats.push(stat(m.popularity ? formatNum(m.popularity) : '—', 'Members'));
    stats.push(stat(m.favourites ? formatNum(m.favourites) : '—', 'Favourites'));
  }

  // Counted from airingAt and kept live while the page is open (see
  // tickAiringCountdowns), so a cached copy can't freeze it.
  const next = m.nextAiringEpisode;
  const airing = next?.episode ? `<div class="detail-airing" data-airing-at="${safeId(next.airingAt)}" data-episode="${safeId(next.episode)}">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
      <span class="detail-airing-text">Next episode ${escapeHtml(formatNextEpisode(next))}</span></div>` : '';

  let actions;
  if (seed) {
    actions = '<div class="skeleton detail-action-skel"></div>';
  } else if (!signedIn) {
    actions = '<button class="btn-primary" type="button" onclick="signIn()">Sign in to track</button>';
  } else {
    const CHECK = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>';
    const list = entry
      ? `<button class="btn-primary list-btn-on" type="button" id="detail-list-btn" data-media-id="${safeId(m.id)}">${CHECK}
          <span id="detail-list-label">${escapeHtml(listStatusLabel(entry.status))}</span>${entry.progress != null
            ? `<span class="list-btn-prog" id="detail-list-prog">${safeId(entry.progress)}${ofTotal(m)}</span>` : ''}
        </button>`
      : `<button class="btn-primary" type="button" id="detail-list-btn" data-media-id="${safeId(m.id)}">+ Add to list</button>`;
    // +1 without opening the sheet, while there's an episode left to count.
    const watching = entry && (entry.status === 'CURRENT' || entry.status === 'REPEATING');
    const room = !m.episodes || (entry?.progress || 0) < m.episodes;
    const plus = UI_NEW ? newDetailPlus(m, watching && room) : watching && room
      ? '<button class="btn-secondary detail-plus" id="detail-plus-btn" type="button" aria-label="Add one episode">+1</button>' : '';
    actions = list + plus;
  }
  const share = seed ? '' : `<button class="icon-btn" id="detail-share-btn" type="button" aria-label="Share" data-share-id="${safeId(m.id)}" data-share-title="${escapeHtml(titleText || 'this anime')}">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="M16 6l-4-4-4 4"/><path d="M12 2v13"/></svg>
    </button>`;

  const coverStyle = ` style="background-image:${layers || 'none'}; background-color:${tint};"`;
  const coverEl = bigCover
    ? `<button type="button" class="detail-cover btn-bare" data-lightbox-src="${escapeHtml(bigCover)}" aria-label="View cover"${coverStyle}></button>`
    : `<div class="detail-cover"${coverStyle}></div>`;

  if (UI_NEW) {
    return `<div class="detail-top${seed ? ' is-seed' : ''}" style="--ambient:${ambientColor(cover.color)}">
      <div class="detail-banner" style="--tint:${tint}; background-image:${banner};"></div>
      <div class="detail-head">
        ${coverEl}
        <div class="detail-title">${escapeHtml(titleText || '')}</div>
        <div class="detail-sub">${sub.map(s => `<span>${s}</span>`).join('')}</div>
      </div>
      <div class="detail-actions">${actions}${share}</div>
      ${airing}
      ${episodeStripHtml(m)}
      <div class="detail-stats">${stats.join('')}</div>
    </div>`;
  }

  return `<div class="detail-top${seed ? ' is-seed' : ''}">
    <div class="detail-banner" style="--tint:${tint}; background-image:${banner};"></div>
    <div class="detail-head">
      ${coverEl}
      <div class="detail-titleblock">
        <div class="detail-title">${escapeHtml(titleText || '')}</div>
        <div class="detail-sub">${sub.map(s => `<span>${s}</span>`).join('')}</div>
      </div>
    </div>
    <div class="detail-actions">${actions}${share}</div>
    ${airing}
    <div class="detail-stats">${stats.join('')}</div>
  </div>`;
}

// The show's facts as a list of labels and values, under
// the synopsis. Studio and genres stay buttons with the same classes, so the
// page's existing click handlers open them.
function detailPropsHtml(m) {
  if (UI_NEW) return newDetailFacts(m);
  const studio = m.studios?.nodes?.[0];
  const seasonText = m.season ? `${capitalize(m.season)} ${m.seasonYear || ''}`.trim() : (m.startDate?.year || '');
  const fmt = FORMAT_OPTIONS.find(o => o.value === m.format)?.label;
  const airingStatus = AIRING_STATUS_LABELS[m.status];
  const row = (label, value) => value ? `<div class="detail-prop">
      <span class="detail-prop-key">${label}</span>
      <span class="detail-prop-val">${value}</span>
    </div>` : '';
  const studioVal = studio && safeId(studio.id) && studio.name
    ? `<button type="button" class="sub-studio btn-bare" data-studio-id="${safeId(studio.id)}" data-studio-name="${escapeHtml(studio.name)}">${escapeHtml(studio.name)}</button>`
    : '';
  const genres = (m.genres || []).map(g => `<button type="button" class="genre-pill btn-bare" data-genre="${escapeHtml(g)}">${escapeHtml(g)}</button>`).join('');
  const eps = m.episodes ? `${safeId(m.episodes)} ${m.episodes === 1 ? 'episode' : 'episodes'}` : '';
  const dur = Number(m.duration) > 0 ? `${safeId(m.duration)} min${m.episodes === 1 ? '' : ' each'}` : '';
  return `<div class="detail-section detail-info"><h4>Details</h4><div class="detail-props">
    ${row('Genres', genres ? `<span class="detail-prop-tags">${genres}</span>` : '')}
    ${row('Studio', studioVal)}
    ${row('Format', fmt ? escapeHtml(fmt) : '')}
    ${row('Episodes', eps)}
    ${row('Length', dur)}
    ${row('Status', airingStatus ? escapeHtml(airingStatus) : '')}
    ${row('Season', seasonText ? escapeHtml(String(seasonText)) : '')}
  </div></div>`;
}

// Fills the slot the details sit in, below the synopsis.
function paintDetailProps(body, m) {
  const slot = body.querySelector('[data-detail-props]');
  if (slot) slot.innerHTML = detailPropsHtml(m);
}

// The show page's header sits over its banner: no bar and no title until the
// page's own title has scrolled away under it. Scroll events don't bubble, so this listens in the capture phase,
// which also covers whichever body the page stack has put in place.
function syncDetailHeader() {
  const body = document.getElementById('detail-body');
  const title = body?.querySelector('.detail-title');
  const over = !!title && !!body.querySelector('.detail-banner')
    && body.scrollTop < title.offsetTop + (title.offsetParent?.offsetTop || 0) - 40;
  document.getElementById('detail-overlay').classList.toggle('header-over', over);
}
document.getElementById('detail-overlay').addEventListener('scroll', syncDetailHeader, { capture: true, passive: true });
// Every render, failure panel and page swap changes the overlay's children.
new MutationObserver(syncDetailHeader).observe(document.getElementById('detail-overlay'), { childList: true, subtree: true });

// The same header, for a show nothing in the cache knows about: every slot at
// its real size, so the page doesn't jump when the show arrives.
function detailHeadSkeletonHtml() {
  const skel = '<div class="dstat"><strong><i class="skeleton dstat-skel"></i></strong><span>&nbsp;</span></div>';
  return `<div class="detail-top is-seed">
    <div class="detail-banner"></div>
    <div class="detail-head">
      <div class="detail-cover skeleton"></div>
      <div class="detail-titleblock">
        <div class="skeleton detail-skel-line w60"></div>
        <div class="skeleton detail-skel-line w30"></div>
      </div>
    </div>
    <div class="detail-stats">${skel.repeat(state.accessToken ? 4 : 3)}</div>
    <div class="detail-actions"><div class="skeleton detail-action-skel"></div></div>
  </div>`;
}

// What stands in below the header while the detail request is out.
function detailSkeletonHtml() {
  return `<div class="detail-skel">
    ${apiWaitHtml()}
    <div class="skeleton detail-skel-line w30"></div>
    <div class="skeleton detail-skel-line"></div>
    <div class="skeleton detail-skel-line"></div>
    <div class="skeleton detail-skel-line w80"></div>
  </div>`;
}

// Redraws one page's header from its media, in place: Read more, the
// trailer and the sections below stay exactly as they are.
function repaintDetailHead(body) {
  const m = detailPageMedia.get(body);
  const top = body.querySelector('.detail-top');
  if (!m || !top) return;
  const tmp = document.createElement('div');
  tmp.innerHTML = detailHeadHtml(m);
  top.replaceWith(tmp.firstElementChild);
  paintDetailProps(body, m);
  if (body.isConnected) document.getElementById('detail-title').textContent = pickTitle(m.title) || 'Details';
}

// Any list write for a show — here, in the edit sheet, a swipe on its row, an
// offline write replaying — lands on its pages through this one event, so
// the pill and the action row can't disagree with the list.
window.addEventListener('anilog-list-entry', (e) => {
  const { mediaId, entry } = e.detail || {};
  detailBodies().forEach((body) => {
    const m = detailPageMedia.get(body);
    if (!m || m.id !== mediaId) return;
    m.mediaListEntry = entry ? { ...entry } : null;
    repaintDetailHead(body);
  });
});

// The next-episode countdowns on screen, recounted from airingAt.
function tickAiringCountdowns() {
  if (document.visibilityState !== 'visible') return;
  document.querySelectorAll('.detail-airing[data-airing-at]').forEach((el) => {
    const text = el.querySelector('.detail-airing-text');
    const airingAt = parseInt(el.dataset.airingAt, 10);
    if (!text || !airingAt) return;
    // It just went out: the buttons and the strip offer it now.
    const body = el.closest('.detail-top')?.parentElement;
    if (airingAt * 1000 <= Date.now() && !el.dataset.out && body && detailPageMedia.has(body)) {
      repaintDetailHead(body);
      const again = body.querySelector('.detail-airing');
      if (again) again.dataset.out = '1';
      return;
    }
    text.textContent = `Next episode ${formatNextEpisode({ airingAt, episode: el.dataset.episode })}`;
  });
}
setInterval(tickAiringCountdowns, 30 * 1000);
document.addEventListener('visibilitychange', tickAiringCountdowns);

// +1 from the detail page: count it on the button at once, then reconcile.
// Finishing the last episode completes the show, as a swipe on its row does.
// The write's anilog-list-entry event repaints the header (also when it was
// queued offline); only a refusal is handled here.
const detailBumping = new Set();
// "/12", or Classic's "/?" while nobody knows; New says just the number.
const ofTotal = (m) => (m.episodes ? `/${m.episodes}` : UI_NEW ? '' : '/?');
async function bumpDetailProgress(body) {
  const m = detailPageMedia.get(body);
  const entry = m?.mediaListEntry;
  if (!entry || detailBumping.has(m.id)) return;
  const total = m.episodes || Infinity;
  const old = entry.progress || 0;
  const before = entry.status;
  const next = Math.min(total, old + 1);
  if (next === old) return;
  detailBumping.add(m.id);
  if (UI_NEW) clearLogToasts();
  const btn = body.querySelector('#detail-plus-btn');
  const prog = body.querySelector('#detail-list-prog');
  if (btn) btn.disabled = true;
  if (prog) prog.textContent = `${next}${ofTotal(m)}`;
  // The list's own rule (autoListStatus, where it exists): reaching the last
  // episode completes a show only from Watching or no status — a rewatch
  // stays a rewatch.
  const autoStatus = typeof autoListStatus === 'function'
    ? autoListStatus(entry.status, next, m.episodes || 0)
    : (total !== Infinity && next === total && (!entry.status || entry.status === 'CURRENT') ? 'COMPLETED' : null);
  const done = autoStatus === 'COMPLETED' && autoStatus !== entry.status;
  const vars = { mediaId: m.id, progress: next };
  if (done) vars.status = 'COMPLETED';
  const mutation = `mutation ($mediaId: Int, $progress: Int${done ? ', $status: MediaListStatus' : ''}) {
    SaveMediaListEntry(mediaId: $mediaId, progress: $progress${done ? ', status: $status' : ''}) { id progress status score(format: POINT_10) }
  }`;
  try {
    const res = await mutateList(mutation, vars);
    if (!res.queued && !res.data?.SaveMediaListEntry) {
      if (prog?.isConnected) prog.textContent = `${old}${ofTotal(m)}`;
      if (btn?.isConnected) btn.disabled = false;
      showToast("Couldn't save — try again");
      return;
    }
    // List rows and this header repaint from the write's own event.
    if (res.queued) showToast(res.message || 'Saved offline — will sync when you reconnect');
    else if (UI_NEW) {
      showLogToast(done ? 'Marked Completed' : `Episode ${next} watched`,
        () => undoEntry(m.id, { progress: old, status: before }));
    }
  } finally {
    detailBumping.delete(m.id);
  }
}

// What a failed load leaves: the seed's banner, cover and title if there was
// one (so the page still says which show it is), never a skeleton that will
// never fill, and a way to try again.
function showDetailFailure(body, id, seed, meta) {
  body.querySelectorAll('.detail-skel, .detail-stats, .detail-airing, .detail-actions, .detail-top .skeleton')
    .forEach((el) => el.remove());
  if (!seed) body.querySelector('.detail-top')?.remove();
  if (body.isConnected) {
    document.getElementById('detail-title').textContent = (seed && pickTitle(seed.title)) || 'Details';
  }
  const gone = meta.kind === 'notfound';
  body.insertAdjacentHTML('beforeend', `<div class="state-panel" role="status">
    <p class="state-panel-text">${gone ? 'AniList has no show with this id.' : "Couldn't load details."}</p>
    ${gone ? '' : '<button class="retry-btn" type="button">Retry</button>'}
  </div>`);
  body.querySelector('.state-panel .retry-btn')?.addEventListener('click', () => openMedia(id, { fresh: true }));
}

// opts.fresh: from a Retry tap — skip the cache, go to the network.
async function openMedia(id, opts = {}) {
  id = safeId(id);
  if (!id) return;
  // A show is a page of its own, above whatever it was tapped in — a studio,
  // a friend's list, another show's relations — and Back returns there (see
  // PAGE STACK). The show already on top (a refresh after an edit) is
  // re-rendered in place instead.
  openPage('detail-overlay', id);
  const body = document.getElementById('detail-body');
  const titleEl = document.getElementById('detail-title');
  // Every render into this body takes a number; anything older that lands
  // later is dropped. Per body, not global: a page set aside under another
  // show keeps loading into its own body, and is complete when Back returns.
  const myReq = ++detailReqId;
  detailReqOf.set(body, myReq);
  // Re-opening the show that's already up (after a rating or an edit) only
  // redraws its header when the copy lands: the synopsis stays expanded, a
  // playing trailer keeps playing, and nothing below is fetched again.
  const refresh = detailPageMedia.get(body)?.id === id && !!body.querySelector('.detail-top');
  let seed = null;
  if (!refresh) {
    // Paint the header straight away from whatever the app already holds on
    // this show — the row or card that was just tapped came from the cache —
    // and skeleton the rest. A show nothing has listed gets a header-shaped
    // skeleton instead.
    currentMedia = null;   // until this show's own copy lands
    detailPageMedia.delete(body);
    seed = peekCachedMedia(id);
    titleEl.textContent = (seed && pickTitle(seed.title)) || 'Loading…';
    body.innerHTML = (seed ? detailHeadHtml(seed, true) : detailHeadSkeletonHtml()) + detailSkeletonHtml();
    body.scrollTop = 0;
    if (UI_NEW) flyCover(body);
  }

  const fresh = !!opts.fresh;
  // The below-the-fold query goes out alongside the core one rather than
  // after it: they're independent, and chaining them cost a round trip.
  // One request for all three sections (MEDIA_DETAIL_BELOW): a show costs two
  // requests plus the low-priority friends lookup, where it used to cost four.
  const belowPending = refresh ? null : anilist(DETAIL_BELOW_QUERY, { id }, { fresh });

  const meta = {};
  const data = await anilist(`query ($id: Int) { Media(id: $id) { ${MEDIA_DETAIL_CORE} } }`, { id }, {
    fresh,
    meta,
    // A stale copy was painted: when the refresh behind it lands, the header
    // catches up (score, members, episodes, the next episode).
    onFresh: (d) => {
      const page = detailPageMedia.get(body);
      if (detailReqOf.get(body) !== myReq || !d?.Media || page?.id !== id) return;
      Object.assign(page, d.Media);
      repaintDetailHead(body);
    },
  });
  if (detailReqOf.get(body) !== myReq) return;   // a newer render into this page superseded this one
  const m = data?.Media;
  if (!m) {
    if (refresh) return;   // keep the page that's up; the write itself succeeded
    showDetailFailure(body, id, seed, meta);
    return;
  }
  if (refresh) {
    Object.assign(detailPageMedia.get(body), m);
    repaintDetailHead(body);
    return;
  }

  // A copy: the sections below the fold are added to it as they land, and
  // `m` is the cached response itself — writing them into it bloated every
  // persisted show to several times its size.
  const page = { ...m };
  detailPageMedia.set(body, page);
  // A page set aside meanwhile gets these back from PAGE_HOOKS on return.
  if (body.isConnected) {
    currentMedia = page;
    titleEl.textContent = pickTitle(m.title) || 'Details';
  }
  const streaming = renderStreamingSection(m.externalLinks);
  const trailer = renderTrailerSection(m.trailer);
  const desc = htmlToText(m.description).trim();
  const descLong = desc.length > 280;

  body.innerHTML = `
    ${detailHeadHtml(page)}
    ${UI_NEW ? streaming : ''}
    <div class="detail-section friends-section" id="detail-friends" hidden></div>
    ${desc ? `
      <div class="detail-section">
        <h4>Synopsis</h4>
        <div class="detail-desc${descLong ? ' collapsed' : ''}" id="detail-desc-${myReq}">${escapeHtml(desc)}</div>
        ${descLong ? `<button class="desc-toggle" type="button" aria-expanded="false" aria-controls="detail-desc-${myReq}">Read more</button>` : ''}
      </div>` : ''}
    <div data-detail-props></div>
    ${UI_NEW ? trailer : ''}
    <div class="detail-section" data-relations-section hidden>
      <h4>Relations</h4>
      <div class="carousel" data-relations-carousel></div>
    </div>
    <div class="detail-section" data-recs-section hidden>
      <h4>Recommendations</h4>
      <div class="carousel" data-recs-carousel></div>
    </div>
    <div class="detail-section" data-chars-section hidden>
      <h4>Characters</h4>
      <div class="character-row" data-chars-row></div>
    </div>
    <div class="detail-section" data-extras-error hidden></div>
    ${UI_NEW ? '' : streaming + trailer}
  `;

  paintDetailProps(body, page);

  // Fire the friends-watching lookup in the background so the main render
  // isn't blocked on it. Only signed-in users get meaningful results —
  // AniList's isFollowing filter needs a token to know who "you" are.
  if (state.user) loadDetailFriends(m.id, body);

  // Skeletons first so the gap below the fold reads as "loading" instead of
  // "finished, but missing three sections".
  showDetailSkeletons(body);
  loadDetailExtras(m.id, body, belowPending);
}

// Every control on a detail page, wired once on the overlay: the page's body
// is replaced on every render and set aside under the next show, and a
// listener bound to an element inside it went with it (see onPageClick).
onPageClick('detail-overlay', '#detail-list-btn', (el) => {
  const m = detailMediaOf(el);
  if (!m) return;
  if (m.mediaListEntry) openListEditSheet(m, m.mediaListEntry);
  else addToList(m);
});
onPageClick('detail-overlay', '#detail-plus-btn', (el) => bumpDetailProgress(el.closest('.overlay-body')));
onPageClick('detail-overlay', '#detail-share-btn', (el) => shareMedia(el.dataset.shareId, el.dataset.shareTitle || 'this anime'));
onPageClick('detail-overlay', '#detail-score-pill', (el) => {
  const m = detailMediaOf(el);
  if (m) openRateModal(m);
});
onPageClick('detail-overlay', '.detail-cover[data-lightbox-src]', (el) => openLightbox(el.dataset.lightboxSrc));
onPageClick('detail-overlay', '.sub-studio', (el) => {
  const sid = safeId(el.dataset.studioId);
  if (sid && el.dataset.studioName) openStudio(sid, el.dataset.studioName);
});
onPageClick('detail-overlay', '.genre-pill', (el) => openGenre(el.dataset.genre, detailMediaOf(el)?.type || 'ANIME'));
onPageClick('detail-overlay', '.desc-toggle', (el) => {
  const descEl = el.closest('.detail-section')?.querySelector('.detail-desc');
  if (!descEl) return;
  const collapsed = descEl.classList.toggle('collapsed');
  el.textContent = collapsed ? 'Read more' : 'Read less';
  el.setAttribute('aria-expanded', String(!collapsed));
});
onPageClick('detail-overlay', '.character-card[data-character-id]', (el) => {
  openCharacter(safeId(el.dataset.characterId), detailMediaOf(el));
});
onPageClick('detail-overlay', '.friend-avatar', (el) => {
  const uid = safeId(el.dataset.userId);
  if (uid) openUser(uid, el.dataset.userName);
});
onPageClick('detail-overlay', '.trailer-frame', (el) => playTrailer(el));

// ============ RATE MODAL ============
// One rating at a time: the buttons lock while it saves, so three quick taps
// can't race each other to AniList. A show that isn't on your list yet says
// so up front — rating it adds it to Planning — instead of silently creating
// an entry; and Clear score only shows when there's a score to clear.
let rateState = null;   // { mediaId, onList, busy }
function openRateModal(m) {
  if (!state.user) { openSignInModal(); return; }
  const entry = m.mediaListEntry;
  const current = entry?.score > 0 ? entry.score : 0;
  rateState = { mediaId: m.id, onList: !!entry, busy: false };
  document.getElementById('rate-modal-title').textContent = `Rate ${pickTitle(m.title) || 'this anime'}`;
  const hint = document.getElementById('rate-modal-hint');
  if (hint) {
    hint.textContent = entry
      ? 'Tap a score 1–10. Your rating syncs to AniList.'
      : 'It isn’t on your list yet — rating it adds it to your Planning list.';
  }
  // POINT_10 can be a decimal (8.5): the nearest button is the current one.
  const shown = Math.round(current);
  const grid = document.getElementById('rate-grid');
  grid.innerHTML = Array.from({ length: 10 }, (_, i) => {
    const score = i + 1;
    const on = score === shown;
    return `<button class="rate-btn${on ? ' current' : ''}" type="button" data-score="${score}" aria-pressed="${on}">${score}</button>`;
  }).join('');
  const clear = document.getElementById('rate-clear-btn');
  clear.hidden = !current;
  clear.disabled = false;
  document.getElementById('rate-modal').classList.add('visible');
}
function closeRateModal() {
  document.getElementById('rate-modal').classList.remove('visible');
  rateState = null;
}
function setRateBusy(busy, score) {
  document.querySelectorAll('#rate-grid .rate-btn').forEach((b) => {
    b.disabled = busy;
    b.classList.toggle('is-saving', busy && parseInt(b.dataset.score, 10) === score);
  });
  document.getElementById('rate-clear-btn').disabled = busy;
}
async function saveScore(score) {
  const rs = rateState;
  if (!rs || rs.busy) return;
  if (!state.user) { closeRateModal(); openSignInModal(); return; }
  rs.busy = true;
  setRateBusy(true, score);
  // scoreRaw (0–100) rather than score: `score` is read in whatever scale
  // the account uses, so sending 8 to a 100-point account stored 8/100 and to
  // a 5-star account an out-of-range value. scoreRaw means the same on every
  // scale, and every read asks for POINT_10, so the app is 1–10 throughout.
  // Not on the list: the add the modal announced, as Planning.
  const vars = { mediaId: rs.mediaId, scoreRaw: score * 10 };
  if (!rs.onList) vars.status = 'PLANNING';
  const mutation = `mutation ($mediaId: Int, $scoreRaw: Int${rs.onList ? '' : ', $status: MediaListStatus'}) {
    SaveMediaListEntry(mediaId: $mediaId, scoreRaw: $scoreRaw${rs.onList ? '' : ', status: $status'}) { id score(format: POINT_10) status progress }
  }`;
  const res = await mutateList(mutation, vars);
  const ok = res.queued || !!res.data?.SaveMediaListEntry;
  // The header repaints from the write's own anilog-list-entry event.
  if (ok) {
    if (rateState === rs) closeRateModal();
    if (res.queued) showToast(res.message || 'Saved offline — will sync when you reconnect');
    else if (!rs.onList) showToast(`Added to Planning · rated ${score}`);
    if (!rs.onList && state.user && state.activeTab === 'home') loadMyList();
    return;
  }
  rs.busy = false;
  if (rateState === rs) setRateBusy(false);
  showToast("Couldn't save your score — try again");
}
window.closeRateModal = closeRateModal;
document.getElementById('rate-grid')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.rate-btn');
  if (btn) saveScore(parseInt(btn.dataset.score, 10));
});
document.getElementById('rate-clear-btn').addEventListener('click', () => saveScore(0));

// ============ SIGN-IN MODAL ============
function openSignInModal() { document.getElementById('signin-modal').classList.add('visible'); }
function closeSignInModal() { document.getElementById('signin-modal').classList.remove('visible'); }

// A plain new tab, cut from this one: it signs itself in through the
// redirect, and the storage listener below brings this page along.
document.getElementById('signin-manual-link')?.addEventListener('click', () => {
  const win = window.open(ANILIST_AUTH_URL, '_blank');
  if (win) { try { win.opener = null; } catch (e) {} }
  else window.location.href = ANILIST_AUTH_URL;
});

// A sign-in finished in another tab — the manual link above, or a redirect
// sign-in in a second window. Both write the token to the shared prefs, so a
// signed-out page picks it up rather than staying a guest until reloaded.
window.addEventListener('storage', (e) => {
  if (e.key !== 'anilog-prefs') return;
  try {
    // Signed out, or in as someone else, over there: this page would write its
    // old token back with the next setting changed.
    if ((JSON.parse(e.newValue || '{}').accessToken || null) !== (state.accessToken || null)) window.location.reload();
  } catch (err) {}
});

// AniList ended the session (signOut's expired). Being a guest all of a sudden
// needs a word, above all with edits still to send.
(function sayExpired() {
  let n = null;
  try { n = sessionStorage.getItem('anilog-expired'); sessionStorage.removeItem('anilog-expired'); } catch (e) {}
  if (n === null || state.accessToken) return;
  showToast(Number(n) > 0 ? `AniList signed you out. Sign in again to send ${n} waiting ${n === '1' ? 'change' : 'changes'}` : 'AniList signed you out. Sign in again to see your list',
    { duration: 9000, actionLabel: 'Sign in', onAction: () => signIn() });
})();

// Surface any OAuth error we captured on the redirect callback so the user
// actually sees what AniList returned (instead of a silent dead end).
(function maybeShowOAuthError() {
  if (typeof pendingOAuthError === 'undefined' || !pendingOAuthError) return;
  const banner = document.getElementById('signin-error');
  if (!banner) return;
  const code = pendingOAuthError.code || 'unknown_error';
  const desc = pendingOAuthError.desc || 'AniList did not return an access token. Most often this means the Redirect URL registered on your AniList client does not exactly match this site.';
  banner.hidden = false;
  banner.innerHTML = `<strong>Sign-in failed: <code>${escapeHtml(code)}</code></strong>${escapeHtml(desc)}`;
  // Pop the modal so they see it immediately
  openSignInModal();
  pendingOAuthError = null;
})();

// "Use a token instead" toggles the manual paste panel
const signinAdvancedToggle = document.getElementById('signin-advanced-toggle');
if (signinAdvancedToggle) {
  signinAdvancedToggle.addEventListener('click', () => {
    const panel = document.getElementById('signin-advanced');
    if (!panel) return;
    panel.hidden = !panel.hidden;
    if (!panel.hidden) {
      const input = document.getElementById('signin-token-input');
      if (input) setTimeout(() => input.focus(), 50);
    }
  });
}

// Validate a pasted token by calling Viewer with it; only persist if it works
async function applyManualToken(token) {
  const banner = document.getElementById('signin-error');
  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({ query: '{ Viewer { id name } }' }),
    });
    const json = await res.json();
    if (!json?.data?.Viewer) {
      throw new Error(json?.errors?.[0]?.message || 'AniList rejected the token.');
    }
    state.accessToken = token;
    savePrefs();
    closeSignInModal();
    // Reload so every cached/auth-aware module picks up the new auth header
    window.location.reload();
  } catch (e) {
    if (banner) {
      banner.hidden = false;
      banner.innerHTML = `<strong>Token didn't work</strong>${escapeHtml(e.message || 'Could not validate the token with AniList.')}`;
    }
  }
}

const signinTokenSubmit = document.getElementById('signin-token-submit');
if (signinTokenSubmit) {
  signinTokenSubmit.addEventListener('click', () => {
    const input = document.getElementById('signin-token-input');
    const token = (input?.value || '').trim();
    if (!token) return;
    applyManualToken(token);
  });
}

// ============ SETTINGS ============
document.querySelectorAll('#theme-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    syncSegState('theme-seg', 'theme', b.dataset.theme);
    state.theme = b.dataset.theme;
    applyTheme();
    updateThemeStripUI();
    savePrefs();
  });
});

document.querySelectorAll('#density-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    syncSegState('density-seg', 'density', b.dataset.density);
    state.density = b.dataset.density;
    applyDensity();
    savePrefs();
  });
});

// My List's look. Both repaint straight away — from cache, so no request —
// rather than waiting for Home to be opened again.
document.querySelectorAll('#list-style-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    state.listStyle = b.dataset.style;
    syncSegState('list-style-seg', 'style', state.listStyle);
    savePrefs();
    if (state.user) loadMyList();
  });
});
document.querySelectorAll('#list-tint-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    state.listTint = b.dataset.tint === 'on';
    syncSegState('list-tint-seg', 'tint', state.listTint ? 'on' : 'off');
    savePrefs();
    // The tint is only a class: every row already carries its --tint, so this
    // doesn't need the list rebuilt.
    const grid = document.getElementById('my-list-grid');
    if (grid) grid.classList.toggle('lst-tint', state.listTint);
  });
});

document.querySelectorAll('#landing-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    state.landing = b.dataset.landing;
    syncLanding();
    savePrefs();
  });
});

document.querySelectorAll('#lang-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    syncSegState('lang-seg', 'lang', b.dataset.lang);
    state.preferEnglish = b.dataset.lang === 'english';
    savePrefs();
    // Re-render what's showing — cached data already includes all title
    // variants. Seasonal notices the change itself when next shown.
    if (state.activeTab === 'search' || searchResults.classList.contains('visible')) refreshSearchTitles();
    if (state.activeTab === 'seasonal') loadSeasonal();
    refreshBrowseOverlays();
    // The Favourites row under Settings (on Profile) repaints from cache too.
    if (state.user) loadProfileStats();
  });
});

// Screen Orientation API only grants a lock to an installed PWA — in an
// ordinary browser tab lock() rejects and rotation stays with the OS. Rather
// than let that look like a broken setting, the failure rewrites the hint
// text to say why. The manifest's "orientation": "portrait" is what actually
// holds the installed app upright at launch; this is the runtime override.
async function applyOrientation() {
  const hint = document.getElementById('rotation-sub');
  const orientation = window.screen?.orientation;
  if (!orientation) {
    if (hint) hint.textContent = 'Your browser can’t control rotation';
    return;
  }
  try {
    if (state.allowRotation) {
      orientation.unlock();
      if (hint) hint.textContent = 'Follows however you tilt the phone';
    } else {
      await orientation.lock('portrait');
      if (hint) hint.textContent = 'Keep the app upright';
    }
  } catch (e) {
    if (hint) {
      hint.textContent = state.allowRotation
        ? 'Follows however you tilt the phone'
        : 'Add AniLog to your Home Screen to lock this — browser tabs always follow the phone';
    }
  }
}

document.querySelectorAll('#rotation-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    syncSegState('rotation-seg', 'rotation', b.dataset.rotation);
    state.allowRotation = b.dataset.rotation === 'auto';
    savePrefs();
    applyOrientation();
  });
});

document.querySelectorAll('#relations-seg .seg-btn').forEach(b => {
  b.addEventListener('click', () => {
    syncSegState('relations-seg', 'relations', b.dataset.relations);
    state.strictRelations = b.dataset.relations === 'strict';
    savePrefs();
    // Every open show re-walks its relations under the new filter.
    refreshDetailRelations();
  });
});


document.querySelectorAll('.seg[data-notif]').forEach(seg => {
  const key = seg.dataset.notif;
  seg.querySelectorAll('.seg-btn').forEach(b => {
    b.addEventListener('click', () => {
      syncSegButtons(seg.querySelectorAll('.seg-btn'), (x) => x === b);
      state.notifs[key] = b.dataset.on === 'true';
      savePrefs();
      applyNotifPrefsToPush();
    });
  });
});

// ============ WEB PUSH ENROLMENT ============
// The polling below only notifies while the app is open. Push covers the
// rest, delivered by the scheduled sender in .github/workflows/anilog-push.yml.
//
// iOS only permits Web Push for a PWA installed to the Home Screen — never in
// a Safari tab — and the permission prompt must come from a real tap, which is
// why this is a button rather than something that runs on load.

function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

// Standalone display mode is the reliable signal that iOS will allow push.
function isStandalonePWA() {
  return window.matchMedia?.('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}

async function refreshPushStatus() {
  const statusEl = document.getElementById('push-status');
  const btn = document.getElementById('push-enable-btn');
  if (!statusEl || !btn) return;

  if (!pushSupported()) {
    statusEl.textContent = 'This browser doesn’t support push notifications.';
    btn.hidden = true;
    return;
  }
  if (!VAPID_PUBLIC_KEY) {
    statusEl.textContent = 'Push isn’t configured yet — no VAPID key is set in this build.';
    btn.hidden = true;
    return;
  }
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  if (iOS && !isStandalonePWA()) {
    statusEl.textContent = 'On iPhone, add AniLog to your Home Screen first — Safari tabs can’t receive push.';
    btn.hidden = true;
    return;
  }
  if (Notification.permission === 'denied') {
    statusEl.textContent = 'Notifications are blocked in your browser settings for this site.';
    btn.hidden = true;
    return;
  }

  const reg = await navigator.serviceWorker.getRegistration();
  const existing = await reg?.pushManager.getSubscription();
  if (existing) {
    statusEl.textContent = 'Push is on for this device.';
    // Nothing left to do here once subscribed — the blob moved behind the
    // setup-codes disclosure, so this button would only restate it. If the
    // subscription ever lapses getSubscription() returns null and the enable
    // button comes back on its own.
    btn.hidden = true;
    await refreshSetupCodes();
    return;
  }
  statusEl.textContent = 'Get alerts even when AniLog is closed.';
  await refreshSetupCodes();
  btn.textContent = 'Enable push notifications';
  btn.hidden = false;
}

// Throw the current subscription away and register a fresh one.
//
// A push subscription can be revoked at the push service while the browser
// still holds its local copy — an uninstall, a data clear, or Chrome simply
// deciding to. getSubscription() doesn't check with the server, so it keeps
// returning the dead one, the setup code looks correct, and every send bounces
// with 410 Gone. enablePush() can't dig you out either: it only subscribes
// when getSubscription() comes back empty, which this case never does.
// Unsubscribing first is the only way to force a new endpoint.
async function resetPushSubscription() {
  if (!pushSupported() || !VAPID_PUBLIC_KEY) return;
  const btn = document.getElementById('push-reset-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Generating…'; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const old = await reg.pushManager.getSubscription();
    const oldEndpoint = old?.endpoint || '';
    if (old) await old.unsubscribe();

    if (Notification.permission !== 'granted') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        showToast('Notifications not allowed');
        return;
      }
    }

    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });

    setSetupCodesOpen(true);
    await refreshPushStatus();
    await refreshSetupCodes();
    if (await getPushLink()) {
      await checkPushHealth();
      const rec = await getPushLink();
      showToast(rec?.endpoint === sub.endpoint && !rec.error
        ? 'New code made and sent to GitHub' : 'New code made, but it didn’t reach GitHub yet');
      return;
    }
    // Worth saying out loud: an unchanged endpoint means the push service
    // handed back the same registration, so pasting it again won't help.
    showToast(sub.endpoint === oldEndpoint
      ? 'Same code came back — try again in a minute'
      : 'New code ready — paste it into PUSH_SUBSCRIPTION');
  } catch (e) {
    showToast('Couldn’t generate a new code — try again');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Generate a new code'; }
  }
}

async function enablePush() {
  if (!pushSupported() || !VAPID_PUBLIC_KEY) return;
  const btn = document.getElementById('push-enable-btn');
  if (btn) btn.disabled = true;
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        showToast('Notifications not allowed');
        return;
      }
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,   // required; Chrome rejects silent push
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    await refreshPushStatus();
    if (await getPushLink()) { await checkPushHealth(); return; }
    // Expand once, right here — this is the one moment the code is actually
    // wanted, and making the user hunt for it after tapping Enable would be
    // perverse. Every subsequent load starts collapsed again.
    setSetupCodesOpen(true);
    await refreshSetupCodes();   // fills the blob now that the panel is open
  } catch (e) {
    showToast('Couldn’t enable push — try again');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// Clipboard writes need a user gesture and fail outright on http:// origins,
// so every copy path falls back to selecting the text for a manual copy.
// `suffix` finishes the success toast, so a caller with more to say still
// shows one toast rather than stacking a second.
async function copyField(id, label, suffix = '') {
  const field = document.getElementById(id);
  if (!field?.value) return;
  try {
    await navigator.clipboard.writeText(field.value);
    showToast(`${label} copied${suffix}`);
  } catch (e) {
    field.select();
    showToast('Press and hold to copy');
  }
}

// Copy, then jump straight to that secret's edit page on GitHub. The window
// has to be opened FIRST: awaiting the clipboard before window.open() spends
// the user gesture, and Android Chrome then blocks the open as a popup.
// No 'noopener' feature: with it window.open() returns null whether or not
// the tab opened, so every tap reported a blocked popup. The opener is cut by
// hand instead.
function copyAndOpenSecret(fieldId, secretName, label) {
  const win = window.open(`${GITHUB_SECRETS}/${secretName}`, '_blank');
  if (win) { try { win.opener = null; } catch (e) {} }
  copyField(fieldId, label, win ? '' : ' — open GitHub to paste it, the new tab was blocked');
}

// Last-resort recovery for a bad cached copy of the app: a half-built shell, a
// worker wedged on an old build, anything where the code on the phone is not
// the code that was deployed.
//
// Deliberately narrow. It drops the caches and unregisters the worker, then
// reloads from the network — and touches nothing else. localStorage keeps the
// sign-in token and preferences, and the push subscription lives with the
// browser's push service, not here, so it survives too. That is the whole
// point: uninstalling the PWA is the usual folk remedy and it destroys both,
// which then needs a new PUSH_SUBSCRIPTION secret to get notifications back.
async function repairApp() {
  const btn = document.getElementById('repair-btn');
  // It empties the cache first, so without a connection there'd be no app to
  // come back to. (HEAD: the service worker leaves those to the network.)
  try { await fetch('sw.js', { method: 'HEAD', cache: 'no-store' }); } catch (e) {
    showToast('Repair needs a connection — try again when you’re online');
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Repairing…'; }
  try {
    // Drop every cached copy of the app. This is the actual repair: a bad
    // cached shell is what makes the app fail to load, and with the caches
    // gone the worker refetches everything from the network.
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
    }
    // Pull a fresh worker, but do NOT unregister.
    //
    // The first version of this called unregister(), and both the button's
    // description and what I told the user said push would survive it. That
    // was wrong: a push subscription belongs to the service worker
    // registration, so unregistering deactivates it — the app would look
    // repaired while silently invalidating the PUSH_SUBSCRIPTION secret, which
    // is the exact failure this button was meant to spare you.
    //
    // Unregistering was never needed anyway. Worker script fetches bypass the
    // service worker entirely and index.html registers with
    // updateViaCache:'none', so sw.js is always read from the network — a
    // stale worker cannot be what's stuck.
    if (navigator.serviceWorker) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update().catch(() => {});
      // An unchanged worker doesn't reinstall, so nothing would put the
      // manifest and icons back: the next offline start had none. Ask the
      // running worker to refill its cache now, and wait for it (briefly).
      const worker = reg?.active;
      if (worker) {
        await new Promise((resolve) => {
          const ch = new MessageChannel();
          const timer = setTimeout(resolve, 15000);
          ch.port1.onmessage = () => { clearTimeout(timer); resolve(); };
          worker.postMessage({ type: 'anilog-recache' }, [ch.port2]);
        });
      }
    }
  } catch (e) { /* reload anyway — a partial clear still beats the bad state */ }
  // Cache-busted so the reload can't be served by the HTTP cache either.
  // openFromLaunchUrl strips the parameter again.
  location.replace(location.pathname + '?repaired=' + Date.now());
}

document.getElementById('repair-btn')?.addEventListener('click', repairApp);

document.getElementById('push-enable-btn')?.addEventListener('click', enablePush);
document.getElementById('push-reset-btn')?.addEventListener('click', resetPushSubscription);
// Copying the subscription is the step that actually re-links push, so both
// copy paths retire the warning.
document.getElementById('push-copy-btn')?.addEventListener('click', clearPushNeedsRelink);
document.getElementById('push-github-btn')?.addEventListener('click', clearPushNeedsRelink);
document.getElementById('push-copy-btn')?.addEventListener('click', () => copyField('push-subscription', 'Subscription'));
document.getElementById('push-github-btn')?.addEventListener('click',
  () => copyAndOpenSecret('push-subscription', 'PUSH_SUBSCRIPTION', 'Subscription'));

// ---- Setup codes disclosure ----
// The PUSH_SUBSCRIPTION blob and the AniList token are both one-time GitHub
// setup values, and both are unreadable noise the rest of the time. They share
// one collapsed panel that starts closed on every load, and the values are only
// written into the DOM while it's open — a token left sitting in a textarea is
// a token anyone borrowing the phone can scroll to.

function setSetupCodesOpen(open) {
  const panel = document.getElementById('setup-codes');
  const toggle = document.getElementById('setup-codes-toggle');
  if (!panel) return;
  panel.hidden = !open;
  if (toggle) toggle.textContent = open ? 'Hide setup codes' : 'Show setup codes';

  const tokenField = document.getElementById('token-value');
  if (tokenField) tokenField.value = open ? (state.accessToken || '') : '';
  if (!open) {
    const subField = document.getElementById('push-subscription');
    if (subField) subField.value = '';
  }
}

// Decides what the panel can offer: the subscription only once this device is
// subscribed, the token only while signed in. With neither, the toggle itself
// stays hidden rather than opening onto an empty box.
async function refreshSetupCodes() {
  // Runs on load and whenever sign-in changes, which is exactly when the
  // notice needs re-evaluating — the worker can raise the flag while no page
  // is open, so it has to be read back at startup rather than only on message.
  refreshPushRelinkNotice();
  const toggle = document.getElementById('setup-codes-toggle');
  const subWrap = document.getElementById('push-subscription-wrap');
  const tokenWrap = document.getElementById('token-reveal-wrap');

  let sub = null;
  if (pushSupported()) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      sub = await reg?.pushManager.getSubscription();
    } catch (e) { /* no registration yet — treated as not subscribed */ }
  }

  if (sub) {
    let copied = null;
    try { copied = localStorage.getItem(PUSH_COPIED_ENDPOINT_KEY); } catch (e) {}
    if (copied && copied !== sub.endpoint && !(await getPushLink())) markPushNeedsRelink();
  }
  await refreshAutoRepair(!!sub);

  if (subWrap) subWrap.hidden = !sub;
  if (tokenWrap) tokenWrap.hidden = !state.accessToken;

  const anything = !!sub || !!state.accessToken;
  if (toggle) toggle.hidden = !anything;
  if (!anything) setSetupCodesOpen(false);

  // Keep the live subscription in the field while the panel is open, so a
  // re-subscribe doesn't leave a stale blob on screen.
  const panel = document.getElementById('setup-codes');
  const subField = document.getElementById('push-subscription');
  if (sub && subField && panel && !panel.hidden) {
    subField.value = JSON.stringify(sub.toJSON());
  }
}

document.getElementById('setup-codes-toggle')?.addEventListener('click', async () => {
  const panel = document.getElementById('setup-codes');
  const opening = !!panel?.hidden;
  setSetupCodesOpen(opening);
  if (opening) await refreshSetupCodes();
});
document.getElementById('token-copy-btn')?.addEventListener('click', () => copyField('token-value', 'Token'));
document.getElementById('token-github-btn')?.addEventListener('click',
  () => copyAndOpenSecret('token-value', 'ANILIST_TOKEN', 'Token'));

// ---- Automatic repair ----
// scripts/push-link.js does the work; this is its corner of Settings. Setting
// it up is the last time anything has to be copied.
async function refreshAutoRepair(subscribed) {
  const wrap = document.getElementById('push-auto');
  if (!wrap) return;
  const rec = await getPushLink();
  wrap.hidden = !subscribed && !rec;
  const on = !!rec && rec.error !== 'key';
  document.getElementById('push-auto-sub').textContent = on
    ? 'On. If this phone loses its connection for alerts, AniLog fixes it by itself.'
    : rec ? 'GitHub no longer accepts the key. Make a new one to turn this back on.'
      : 'Phones drop alerts every so often. Set this up once and AniLog fixes it by itself.';
  document.getElementById('push-auto-toggle').hidden = on;
  document.getElementById('push-auto-off').hidden = !rec;
  if (on) document.getElementById('push-auto-setup').hidden = true;
}

async function saveAutoRepairKey() {
  const field = document.getElementById('push-auto-key');
  const btn = document.getElementById('push-auto-save');
  const key = field.value.trim();
  if (!/^github_pat_\w{20,}$/.test(key)) return showToast('That isn’t a GitHub key — it starts with github_pat_');
  btn.disabled = true;
  btn.textContent = 'Checking…';
  const old = await getPushLink();
  try {
    const device = await pushDeviceId();
    // First: a subscription the push service has refused is replaced.
    const { sub } = await repairPush(await navigator.serviceWorker.ready, { had: true });
    if (!sub) return showToast('Turn on push notifications first');
    await linkPush({ ...old, key, device, hello: Date.now() }, sub, { ...state.notifs });
    field.value = '';
    clearPushRelinkFlag();
    await refreshPushStatus();
    await checkPushHealth();
    showToast('Automatic repair is on — a test alert is on its way, within the hour', { duration: 5000 });
  } catch (e) {
    // A refused key isn't kept, and one that was here before stays.
    if (e.badKey) await setPushLink(old).catch(() => {});
    showToast(e.badKey
      ? 'GitHub refused that key — check it was made for the AniLog repository'
      : 'Couldn’t reach GitHub — try again', { duration: 5000 });
    await refreshPushStatus();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save key';
  }
}

document.getElementById('push-auto-toggle')?.addEventListener('click', () => {
  const box = document.getElementById('push-auto-setup');
  box.hidden = !box.hidden;
});
document.getElementById('push-auto-make')?.addEventListener('click', () => {
  const win = window.open(PUSH_KEY_PAGE, '_blank');
  if (win) { try { win.opener = null; } catch (e) {} }
});
document.getElementById('push-auto-save')?.addEventListener('click', saveAutoRepairKey);
document.getElementById('push-auto-off')?.addEventListener('click', async () => {
  await setPushLink(null).catch(() => {});
  await refreshPushStatus();
  showToast('Automatic repair is off. Alerts keep coming until this phone drops them', { duration: 5000 });
});

// The switches under Push notifications. In-app alerts follow them at once;
// the sender only hears of them from a linked phone.
let _notifPrefsTimer = null;
async function applyNotifPrefsToPush() {
  clearTimeout(_notifPrefsTimer);
  if (await getPushLink()) {
    _notifPrefsTimer = setTimeout(() => checkPushHealth().catch(() => {}), 1500);
    return;
  }
  const reg = await navigator.serviceWorker?.getRegistration().catch(() => null);
  if (await reg?.pushManager?.getSubscription().catch(() => null)) {
    showToast('Changed for alerts inside AniLog. Set up automatic repair and it covers the ones on your phone too', { duration: 5000 });
  }
}

refreshPushStatus();

// ---- Update banner ----
// The registration in index.html finds updates (on load, and on every
// foreground); this draws the result. Kept separate so a worker that was
// already applied before app.js parsed still gets announced — index.html
// stashes a flag on __anilogUpdatePending and we pick it up at the bottom.
function showUpdateBanner() {
  const el = document.getElementById('update-banner');
  if (el) el.hidden = false;
  document.getElementById('toast-stack').classList.add('over-banner');
  const status = document.getElementById('update-status');
  if (status) status.textContent = 'Update downloaded — reload to apply';
}
window.anilogShowUpdateBanner = showUpdateBanner;

document.getElementById('update-banner-dismiss')?.addEventListener('click', () => {
  const el = document.getElementById('update-banner');
  if (el) el.hidden = true;
  document.getElementById('toast-stack').classList.remove('over-banner');
  // Not remembered: the next return to the foreground raises it again (see
  // index.html). Dismiss means "not now", and a pending update keeps asking.
});

document.getElementById('update-banner-reload')?.addEventListener('click', () => {
  const btn = document.getElementById('update-banner-reload');
  if (btn) { btn.disabled = true; btn.textContent = 'Reloading…'; }
  // The banner is only raised once the new worker controls the page, so a
  // plain reload picks up the new shell from its cache. Nothing to wait on.
  window.location.reload();
});

// An update that landed before this script ran.
if (window.__anilogUpdatePending) showUpdateBanner();

// ---- Manual update check ----
// The registration in index.html already calls reg.update() on every
// foreground, so this is never *required* — but "background it and wait" is
// an act of faith, and the honest answer to "did it update?" should be a
// button that says so. Also the only way to tell "already latest" apart from
// "the check silently failed", which is what drove people to reinstall.
//
// A found update is followed until it has actually taken over: the banner
// comes from controllerchange (index.html), never from here. Raising it as
// soon as one was found offered a Reload that the OLD worker still served,
// and then a second banner — and promised an update that a failed install
// would never deliver.
const UPDATE_INSTALL_TIMEOUT = 60000;

// Resolves 'activated' or 'failed' once `worker` gets there.
function whenWorkerSettles(worker) {
  return new Promise((resolve) => {
    const done = (v) => { clearTimeout(timer); worker.removeEventListener('statechange', onState); resolve(v); };
    const onState = () => {
      if (worker.state === 'activated') done('activated');
      else if (worker.state === 'redundant') done('failed');
    };
    const timer = setTimeout(() => done('failed'), UPDATE_INSTALL_TIMEOUT);
    worker.addEventListener('statechange', onState);
    onState();
  });
}

async function checkForUpdate() {
  const btn = document.getElementById('update-check-btn');
  const status = document.getElementById('update-status');
  const say = (t) => { if (status) status.textContent = t; };
  // Checking the value, not the key: some embedded webviews expose the
  // property as undefined, where `'serviceWorker' in navigator` is still true.
  if (!navigator.serviceWorker) {
    say('Updates need a browser with service workers');
    return;
  }
  // Already downloaded and in control; the page just hasn't reloaded.
  if (window.__anilogUpdatePending) {
    anilogUpdateReady();
    return;
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  say('');
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) {
      say('Not installed as an app yet');
      return;
    }
    // updatefound is the reliable signal — by the time update() resolves, a
    // skipWaiting() worker may already have moved past reg.installing.
    let found = null;
    const onFound = () => { found = reg.installing; };
    reg.addEventListener('updatefound', onFound);
    await reg.update();
    await new Promise((r) => setTimeout(r, 300));
    reg.removeEventListener('updatefound', onFound);

    const incoming = found || reg.installing || reg.waiting;
    if (!incoming) {
      say('Up to date');
      showToast('You’re on the latest version');
      return;
    }
    say('Downloading update…');
    if (reg.waiting) reg.waiting.postMessage({ type: 'anilog-skip-waiting' });
    const result = await whenWorkerSettles(incoming);
    if (result === 'failed') {
      say('The update didn’t finish downloading — try again later');
    } else if (!window.__anilogUpdatePending) {
      // Activated; controllerchange (and the banner) follows within a moment.
      say('Update downloaded — reload to apply');
    }
  } catch (e) {
    say('Check failed — are you online?');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Check for updates'; }
  }
}
document.getElementById('update-check-btn')?.addEventListener('click', checkForUpdate);

// ---- Where a tapped push lands ----
// Two routes in, because the app may or may not already be running:
//
//   running  — the SW focuses the window and posts a message, so the loaded
//              app is reused instead of navigated away from.
//   closed   — the SW can only call openWindow(url), so the target rides in
//              the query string and gets picked up on boot below.
//
// Both funnel through openFromNotification, which mirrors handleNotifTap:
// a show opens the show, an activity (a like, a reply, a message) opens that
// activity, and anything else opens the person who caused it. The name may be
// missing; the profile fetches it (see openUser).
function openFromNotification({ mediaId, activityId, userId, userName }) {
  if (!mediaId && !activityId && !userId) return;
  closeSheets();
  if (mediaId) return openMedia(mediaId);
  if (activityId) return openActivity(activityId);
  if (userId) return openUser(userId, userName || '');
}

navigator.serviceWorker?.addEventListener('message', (e) => {
  const d = e.data || {};
  // anilog-open-media is the pre-v4.46 shape; a worker from the previous
  // build can still be the one that posts, since it controls the page until
  // the update reload lands.
  if (d.type === 'anilog-open') openFromNotification(d);
  else if (d.type === 'anilog-open-media' && d.mediaId) openMedia(d.mediaId);
  else if (d.type === 'anilog-push-resubscribed') {
    markPushNeedsRelink();
    // Sent with `open` when the re-link notification itself was tapped.
    if (d.open) { closeSheets(); openSettings(); }
  }
});

// A rotated push subscription is invisible from inside the app — the endpoint
// in the PUSH_SUBSCRIPTION secret is simply dead, and every send bounces with
// 410 while the Actions tab stays green. The only symptom is notifications
// quietly stopping, which is exactly how this went unnoticed twice.
//
// The worker can rotate a subscription while no page is open, and it has no
// way to write localStorage. So the page also remembers which endpoint was
// last copied to GitHub and compares on every load (refreshSetupCodes): a
// different live endpoint means the secret is stale, however it happened.
// The flag stays set until the new code has actually been copied.
const PUSH_COPIED_ENDPOINT_KEY = 'anilog-push-copied-endpoint';
function markPushNeedsRelink() {
  try { localStorage.setItem('anilog-push-relink', '1'); } catch (e) {}
  refreshPushRelinkNotice();
}

function clearPushRelinkFlag() {
  try { localStorage.removeItem('anilog-push-relink'); } catch (e) {}
  refreshPushRelinkNotice();
}

function clearPushNeedsRelink() {
  try {
    const endpoint = JSON.parse(document.getElementById('push-subscription')?.value || '{}').endpoint;
    if (endpoint) localStorage.setItem(PUSH_COPIED_ENDPOINT_KEY, endpoint);
  } catch (e) {}
  try {
    localStorage.removeItem('anilog-push-relink');
    // When the code was last copied: the sender reads its secrets at the start
    // of each hourly job, so for a while after a fix its record still shows
    // the old code. See pushHealthVerdict.
    localStorage.setItem('anilog-push-copied-at', String(Date.now()));
  } catch (e) {}
  refreshPushRelinkNotice();
}

function refreshPushRelinkNotice() {
  const el = document.getElementById('push-relink-notice');
  if (!el) return;
  let needs = false;
  try { needs = localStorage.getItem('anilog-push-relink') === '1'; } catch (e) {}
  el.hidden = !needs;
}

// ---- Push health ----
// The sender runs on GitHub and has no way to reach the app, so the app asks:
// it reads the sender's state file and compares it with this device. Three
// things go wrong in practice, and each used to look identical from the phone
// — notifications just stop:
//   - the phone's subscription rotated, so the code in the secret is dead
//   - the AniList token in the secret expired
//   - the sender itself stopped running
function pushHealthVerdict(health, myId, nowSec, copiedAt, link) {
  if (!health || typeof health !== 'object') return null;
  const ago = (t) => formatRelativeTime(t);
  if (link?.error === 'key') {
    return { level: 'bad', text: 'Automatic repair has stopped: GitHub no longer accepts its key. Make a new one below.' };
  }
  if (health.error === 'anilist-token') {
    return { level: 'bad', text: 'The sender can no longer read your AniList notifications — its token expired. Open the setup codes below and copy a new token into ANILIST_TOKEN.' };
  }
  // Only meaningful once the sender has recorded which codes it holds.
  if (Array.isArray(health.subs) && myId) {
    if (link && (!health.subs.includes(myId) || (health.dead || []).includes(myId))) {
      const recent = link.linkedAt && nowSec * 1000 - link.linkedAt < PUSH_LINK_SETTLE_MS;
      return recent
        ? { level: 'warn', text: 'Reconnected. Alerts start again within the hour, with anything missed in the last day.' }
        : { level: 'warn', text: 'Reconnecting this phone to alerts. AniLog tries again each time you open it.' };
    }
    if (!health.subs.includes(myId) || (health.dead || []).includes(myId)) {
      if (copiedAt && nowSec * 1000 - copiedAt < 90 * 60 * 1000) {
        return { level: 'warn', text: 'New code copied. Once it is saved in PUSH_SUBSCRIPTION on GitHub, the sender picks it up within the hour.' };
      }
      return { level: 'bad', relink: true, text: "This phone's push code isn't the one GitHub has, so nothing can reach it. Set up automatic repair below, or copy the subscription from the setup codes into PUSH_SUBSCRIPTION." };
    }
  }
  if (health.checkedAt && nowSec - health.checkedAt > 3 * 3600) {
    return { level: 'warn', text: `The sender last checked AniList ${ago(health.checkedAt)}. It should check every couple of minutes — look at the Actions tab on GitHub.` };
  }
  if (health.checkedAt) {
    return { level: 'ok', text: `Working · checked AniList ${ago(health.checkedAt)}${health.sentAt ? ` · last alert ${ago(health.sentAt)}` : ''}` };
  }
  return null;
}

// Puts right what it can first (repairPush), then says how things are.
let _lastPushCheck = 0;
async function checkPushHealth() {
  const el = document.getElementById('push-health');
  if (!el || !pushSupported()) return;
  _lastPushCheck = Date.now();
  let copied = null;
  let copiedAt = 0;
  try {
    copied = localStorage.getItem(PUSH_COPIED_ENDPOINT_KEY);
    copiedAt = parseInt(localStorage.getItem('anilog-push-copied-at') || '0', 10) || 0;
  } catch (e) {}
  let found = null;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.pushManager) found = await repairPush(reg, { prefs: { ...state.notifs }, had: !!copied });
    if (found?.rec) reg.periodicSync?.register('anilog-push-repair', { minInterval: 12 * 3600 * 1000 }).catch(() => {});
  } catch (e) {}
  let verdict = null;
  if (found?.lost) {
    verdict = Notification.permission === 'granted'
      ? { level: 'bad', text: 'This phone has dropped alerts for AniLog. Tap Enable to turn them back on.' }
      : { level: 'bad', text: 'Notifications are turned off for AniLog on this phone. Allow them, then tap Enable.' };
  } else if (found?.sub) {
    verdict = pushHealthVerdict(found.health, found.id, Math.floor(Date.now() / 1000), copiedAt, found.rec);
    if (verdict?.relink) markPushNeedsRelink();
    else if (found.rec) clearPushRelinkFlag();
    // The sender has this one, so it counts as copied: turning automatic
    // repair off must not claim otherwise.
    if (found.rec?.endpoint === found.sub.endpoint) {
      try { localStorage.setItem(PUSH_COPIED_ENDPOINT_KEY, found.sub.endpoint); } catch (e) {}
    }
  }
  el.hidden = !verdict;
  if (!verdict) return;
  el.textContent = verdict.text;
  el.dataset.level = verdict.level;
  // The code on show may have just been replaced.
  await refreshPushStatus();
  return verdict;
}

// Says so if alerts are broken. An installed app can stay in memory for days,
// so this runs on coming back to it as well as at launch.
async function announcePushHealth() {
  const v = await checkPushHealth().catch(() => null);
  if (v?.level === 'bad') {
    showToast('Push notifications need attention', { actionLabel: 'Fix', onAction: openSettings });
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - _lastPushCheck > 60 * 60 * 1000) announcePushHealth();
});

// Cold start from a notification tap: ./?media=123, ./?activity=456,
// ./?user=789&name=Foo, or ./?relink=1 (the push re-link alert). Also tidies
// away ?repaired=, the cache-buster Repair app reloads with.
(function openFromLaunchUrl() {
  const params = new URLSearchParams(window.location.search || '');
  const mediaId = parseInt(params.get('media') || '', 10) || null;
  const activityId = parseInt(params.get('activity') || '', 10) || null;
  const userId = parseInt(params.get('user') || '', 10) || null;
  const relink = params.get('relink') === '1';
  // The home-screen icon's own shortcuts (manifest.json).
  const tab = ['home', 'search', 'seasonal'].find((t) => t === params.get('tab'));
  if (!mediaId && !activityId && !userId && !relink && !tab && !params.has('repaired')) return;

  // Drop the params before opening, so a refresh doesn't reopen the overlay
  // and the URL doesn't stay dirty.
  history.replaceState(null, '', window.location.pathname + window.location.hash);
  if (relink) markPushNeedsRelink();

  // Deferred: the overlay handlers below this line aren't wired yet.
  setTimeout(() => {
    try {
      if (tab) switchTab(tab);
      else if (relink) openSettings();
      else openFromNotification({ mediaId, activityId, userId, userName: params.get('name') || '' });
    } catch (e) { /* boot continues regardless */ }
  }, 0);
})();

// ============ NOTIFICATIONS ============
// AniList exposes Viewer.unreadNotificationCount for the badge and
// Page.notifications for the list. The count is polled every 90 seconds while
// the app is visible, and again as it comes back to the foreground; the list
// is fetched live whenever the overlay opens. With permission, something new
// also raises a system notification while the app is open — through the
// service worker, the only way Chrome on Android allows — tagged exactly as
// push tags it (tools/send-push.js), so the two never show the same thing
// twice. Push itself (Settings → Notifications) covers the app being closed.

let notifState = { unread: 0, pollTimer: null, shownIds: null, seeded: false, lastPoll: 0 };
// AniList resets its server-side unread count when we open the overlay, so
// we snapshot the pre-reset count to decide which rows to render as unread.
let notifUnreadCutoff = 0;
let notifReqId = 0;
// The list on screen, for the row taps (by index).
let notifItems = [];

function loadShownNotifIds() {
  try {
    const raw = localStorage.getItem('anilog-shown-notif-ids');
    const arr = raw ? JSON.parse(raw) : [];
    notifState.shownIds = new Set(arr.slice(-200));
    // Nothing recorded yet: the first look only learns what's already there.
    notifState.seeded = raw !== null;
  } catch (e) { notifState.shownIds = new Set(); }
}
function saveShownNotifIds() {
  try {
    localStorage.setItem(
      'anilog-shown-notif-ids',
      JSON.stringify(Array.from(notifState.shownIds).slice(-200))
    );
    notifState.seeded = true;
  } catch (e) {}
}

function setNotifBadge(n) {
  notifState.unread = n;
  const badge = document.getElementById('notif-count-badge');
  const bell = document.getElementById('notif-bell');
  // The badge is aria-hidden; the bell's own label carries the count.
  if (bell) bell.setAttribute('aria-label', n > 0 ? `Notifications, ${n} unread` : 'Notifications');
  if (!badge) return;
  if (n > 0) {
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.hidden = false;
  } else {
    badge.hidden = true;
  }
}

// The bell itself is always visible (see index.html) — signed-out users
// can see it exists and tap it to sign in, rather than the feature being
// invisible until they've already found sign-in some other way.
async function initNotifications() {
  const bell = document.getElementById('notif-bell');
  if (!bell) return;
  if (!state.user) {
    stopNotifPolling();
    setNotifBadge(0);
    return;
  }
  if (!notifState.shownIds) loadShownNotifIds();
  // The badge was already set from fetchViewer's unreadNotificationCount —
  // no need to re-request it here. The polling loop keeps it fresh.
  startNotifPolling();
}

function onNotifBellTap() {
  if (!state.accessToken) return openSignInModal();
  // Signed in, but the Viewer fetch failed: a sign-in prompt can't fix that.
  if (!state.user) return showToast('Can’t reach AniList right now — try again in a moment');
  openNotifications();
}
window.onNotifBellTap = onNotifBellTap;

function startNotifPolling() {
  if (notifState.pollTimer) return;
  notifState.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && state.user) {
      refreshUnreadCount().catch(() => {});
    }
  }, 90 * 1000);
}
function stopNotifPolling() {
  if (notifState.pollTimer) {
    clearInterval(notifState.pollTimer);
    notifState.pollTimer = null;
  }
}

// Back in the foreground: the badge catches up now, not up to 90 s later.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !state.user || !notifState.pollTimer) return;
  if (Date.now() - notifState.lastPoll < 15 * 1000) return;
  refreshUnreadCount().catch(() => {});
});

async function refreshUnreadCount() {
  notifState.lastPoll = Date.now();
  const q = `query { Viewer { unreadNotificationCount } }`;
  // Low priority: a background poll must never take budget from whatever the
  // user is looking at. Dropped, it just tries again next cycle (and a failed
  // read is not a zero: the badge keeps what it had). Never cached — a poll
  // answered from a 15-minute cache detects nothing.
  const data = await anilist(q, {}, { priority: 'low', cache: false });
  if (!data?.Viewer) return;
  const prev = notifState.unread;
  const now = data?.Viewer?.unreadNotificationCount || 0;
  setNotifBadge(now);
  if (now > prev && 'Notification' in window && Notification.permission === 'granted') {
    fetchAndSurfaceNewNotifs().catch(() => {});
  }
}

// The registration that shows system notifications, or null. `ready` never
// settles when no worker will ever register, hence the time limit.
async function notifRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((r) => setTimeout(() => r(null), 3000)),
  ]).catch(() => null);
  return reg && typeof reg.showNotification === 'function' ? reg : null;
}

async function fetchAndSurfaceNewNotifs() {
  const items = await fetchNotifications(false);
  if (!items) return;
  if (!notifState.shownIds) loadShownNotifIds();
  // The first look on this device only records what's there: alerting on it
  // would replay old news as if it had just happened.
  if (!notifState.seeded) {
    items.forEach((n) => n?.id && notifState.shownIds.add(n.id));
    saveShownNotifIds();
    return;
  }
  const fresh = items.filter((n) => n && n.id && !notifState.shownIds.has(n.id));
  if (!fresh.length) return;
  const reg = await notifRegistration();
  // Push delivers its own kinds; same tag or not, one alert per event.
  let pushOn = false;
  try { pushOn = !!(await reg?.pushManager?.getSubscription()); } catch (e) {}
  for (const n of fresh.slice(0, 5)) {
    notifState.shownIds.add(n.id);
    if (!reg || (pushOn && PUSH_TAG_PREFIX[n.__typename])) continue;
    if (state.notifs[NOTIF_PREF_OF[n.__typename]] === false) continue;
    const { title, ...options } = notifOsPayload(n);
    try { await reg.showNotification(title, options); } catch (e) {}
  }
  fresh.slice(5).forEach((n) => notifState.shownIds.add(n.id));
  saveShownNotifIds();
}

// Every kind AniList sends. A kind left out comes back as a bare __typename,
// and used to render as an empty "New AniList notification." that led nowhere.
const NOTIF_USER = 'user { id name avatar { large } }';
const NOTIF_MEDIA = 'media { id type title { userPreferred english romaji } coverImage { large } }';
const NOTIF_THREAD = 'thread { id title }';
const NOTIF_QUERY_BODY = `
  ... on AiringNotification { id type createdAt episode contexts ${NOTIF_MEDIA} }
  ... on FollowingNotification { id type createdAt context ${NOTIF_USER} }
  ... on ActivityLikeNotification { id type createdAt context ${NOTIF_USER} activityId }
  ... on ActivityReplyNotification { id type createdAt context ${NOTIF_USER} activityId }
  ... on ActivityMentionNotification { id type createdAt context ${NOTIF_USER} activityId }
  ... on ActivityMessageNotification { id type createdAt context ${NOTIF_USER} activityId }
  ... on ActivityReplyLikeNotification { id type createdAt context ${NOTIF_USER} activityId }
  ... on ActivityReplySubscribedNotification { id type createdAt context ${NOTIF_USER} activityId }
  ... on ThreadCommentReplyNotification { id type createdAt context commentId ${NOTIF_USER} ${NOTIF_THREAD} }
  ... on ThreadCommentMentionNotification { id type createdAt context commentId ${NOTIF_USER} ${NOTIF_THREAD} }
  ... on ThreadCommentSubscribedNotification { id type createdAt context commentId ${NOTIF_USER} ${NOTIF_THREAD} }
  ... on ThreadCommentLikeNotification { id type createdAt context commentId ${NOTIF_USER} ${NOTIF_THREAD} }
  ... on ThreadLikeNotification { id type createdAt context threadId ${NOTIF_USER} ${NOTIF_THREAD} }
  ... on RelatedMediaAdditionNotification { id type createdAt context ${NOTIF_MEDIA} }
  ... on MediaDataChangeNotification { id type createdAt context reason ${NOTIF_MEDIA} }
  ... on MediaMergeNotification { id type createdAt context deletedMediaTitles ${NOTIF_MEDIA} }
  ... on MediaDeletionNotification { id type createdAt context deletedMediaTitle }
`;

// The `reset` fetch above tells AniList's server to zero out the unread
// counter, but two OTHER queries also cache Viewer.unreadNotificationCount
// under their own keys (the boot Viewer query in fetchViewer, and the
// lightweight polling query in refreshUnreadCount) — anilist()'s cache has
// no idea they're related. Without this, whichever of those is still
// within its 15-minute TTL (including the copy persisted to localStorage,
// which survives a real app close) replays the pre-reset count on the next
// load, undoing what the user just saw. Patch every cached response that
// carries that field straight to 0 so nothing can resurrect the old count.
function zeroOutCachedUnreadCounts() {
  Object.keys(cache).forEach((k) => {
    const entry = cache[k];
    if (entry?.Viewer && typeof entry.Viewer.unreadNotificationCount === 'number') {
      entry.Viewer.unreadNotificationCount = 0;
      // Also expire the entry (not just patch its value) so the NEXT read
      // triggers a background refetch instead of serving this now-stale
      // "0" for a full 15 minutes — otherwise a real new notification that
      // lands in that window wouldn't show up until the TTL naturally
      // elapsed. Stale-while-revalidate still returns 0 instantly today;
      // the background fetch self-heals it within one poll cycle if the
      // true server count has already moved on.
      if (typeof cacheExpires !== 'undefined') cacheExpires.set(k, 0);
    }
  });
  if (typeof schedulePersist === 'function') schedulePersist();
}

// The newest notifications, or null when AniList couldn't be asked — which
// must not read as "You're all caught up", nor clear the badge.
async function fetchNotifications(reset) {
  const q = `query ($reset: Boolean) {
    Page(page: 1, perPage: 25) {
      notifications(resetNotificationCount: $reset) {
        __typename
        ${NOTIF_QUERY_BODY}
      }
    }
  }`;
  // Never from cache: a notification list is only meaningful live, and a
  // cached one also meant the reset never reached AniList.
  const data = await anilist(q, { reset: !!reset }, { cache: false });
  const list = data?.Page?.notifications;
  return Array.isArray(list) ? list.filter(Boolean) : null;
}

// opts.retry: from the Retry button — the page is already open, and the
// unread cut-off taken on the first try still stands.
async function openNotifications(opts = {}) {
  if (!opts.retry) notifUnreadCutoff = notifState.unread;
  openPage('notif-overlay');
  const body = document.getElementById('notif-body');
  if (!body) return;
  const myReq = ++notifReqId;
  if (UI_NEW) {
    skeletonFillRows(body, 7);
    body.insertAdjacentHTML('afterbegin', '<p class="sr-only" role="status">Loading…</p>');
  } else body.innerHTML = `<div class="state-panel" role="status"><p class="state-panel-text">Loading…</p></div>`;
  const items = await fetchNotifications(true);
  if (myReq !== notifReqId) return;
  if (!items) {
    body.innerHTML = `<div class="state-panel" role="status">
      <p class="state-panel-text">Couldn't load notifications.</p>
      <button class="retry-btn" type="button" id="notif-retry">Retry</button>
    </div>`;
    document.getElementById('notif-retry')?.addEventListener('click', () => openNotifications({ retry: true }));
    return;
  }
  // Only now has AniList actually reset its count.
  setNotifBadge(0);
  zeroOutCachedUnreadCounts();
  // Mark every returned item as "seen" so the OS layer doesn't fire again
  // for items the user just visually reviewed.
  if (!notifState.shownIds) loadShownNotifIds();
  items.forEach((n) => n?.id && notifState.shownIds.add(n.id));
  saveShownNotifIds();
  notifItems = items;
  body.innerHTML = renderNotifOverlay(items);
}
window.openNotifications = openNotifications;

function renderNotifOverlay(items) {
  const canPrompt = ('Notification' in window) && Notification.permission === 'default'
    && 'serviceWorker' in navigator;
  const prompt = canPrompt
    ? `<div class="notif-perm-prompt">
         <span>Get a system alert for new notifications while AniLog is open.</span>
         <button type="button" id="notif-perm-btn">Allow</button>
       </div>`
    : '';
  if (!items.length) {
    return prompt + `<div class="state-panel" role="status"><p class="state-panel-text">You're all caught up.</p></div>`;
  }
  if (UI_NEW) return prompt + notifDaysHtml(items);
  const rows = items.map((n, i) => renderNotifRow(n, i)).join('');
  return prompt + `<div class="notif-list">${rows}</div>`;
}

// A row is a button when the app has a page for it, a link when only AniList
// does (forum threads), and plain text when there's nowhere to go (a show
// that was deleted).
function renderNotifRow(n, idx) {
  const unread = idx < notifUnreadCutoff ? ' unread' : '';
  const content = notifRowContent(n);
  const { avatar, cover, target } = content;
  const text = (UI_NEW && airedNotifText(n)) || content.text;
  const timeText = formatRelativeTime(n.createdAt);
  const thumb = cover
    ? `<span class="notif-cover"${bgImageAttr(cover)}></span>`
    : `<span class="notif-avatar"${bgImageAttr(avatar)}></span>`;
  const inner = `
    ${thumb}
    <span class="notif-body-col">
      <span class="notif-text">${text}</span>
      <span class="notif-time">${escapeHtml(timeText)}${target?.url ? ' · opens AniList' : ''}</span>
    </span>
    <span class="notif-dot"${unread ? ' role="img" aria-label="Unread"' : ''}></span>`;
  if (target?.url) {
    return `<a class="notif-item${unread}" href="${escapeHtml(target.url)}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
  }
  if (target) {
    return `<button type="button" class="notif-item btn-bare${unread}" data-notif-index="${idx}">${inner}</button>`;
  }
  return `<div class="notif-item is-static${unread}">${inner}</div>`;
}

// AniLog has no manga pages: opened as a show, its button logged chapters as
// episodes. They open on AniList.
function anilistMangaUrl(id) { return `https://anilist.co/manga/${safeId(id)}`; }

function anilistThreadUrl(threadId, commentId) {
  const t = safeId(threadId);
  if (!t) return '';
  const c = safeId(commentId);
  return safeHref(`https://anilist.co/forum/thread/${t}${c ? `/comment/${c}` : ''}`);
}

// What a notification says (HTML, every value escaped), its picture, and where
// a tap goes: { media }, { activity }, { user }, { url } or null.
function notifRowContent(n) {
  const media = n.media;
  const user = n.user;
  const title = media ? `<strong>${escapeHtml(pickTitle(media.title) || 'Unknown')}</strong>` : 'a show no longer on AniList';
  const uname = `<strong>${escapeHtml(user?.name || 'Someone')}</strong>`;
  const fromUser = (rest, target) => ({ text: `${uname} ${rest}`, avatar: user?.avatar?.large, target });
  const toActivity = safeId(n.activityId) ? { activity: safeId(n.activityId) } : null;
  const toUser = safeId(user?.id) ? { user: { id: safeId(user.id), name: user.name || '' } } : null;
  const toMedia = !safeId(media?.id) ? null
    : media.type === 'MANGA' ? { url: anilistMangaUrl(media.id) } : { media: safeId(media.id) };
  const threadTitle = n.thread?.title ? `<strong>${escapeHtml(n.thread.title)}</strong>` : 'a thread';
  const threadUrl = anilistThreadUrl(n.thread?.id || n.threadId, n.commentId);
  const toThread = threadUrl ? { url: threadUrl } : null;
  const withMedia = (text, target) => ({ text, cover: media?.coverImage?.large, target });
  switch (n.__typename || n.type) {
    case 'AiringNotification':
      return withMedia(`Episode <strong>${safeId(n.episode)}</strong> of ${title} aired.`, toMedia);
    case 'RelatedMediaAdditionNotification':
      return withMedia(`${title} was added to AniList.`, toMedia);
    case 'MediaDataChangeNotification':
      return withMedia(`Details updated for ${title}.`, toMedia);
    case 'MediaMergeNotification': {
      const merged = (n.deletedMediaTitles || []).filter(Boolean).map((t) => `<strong>${escapeHtml(t)}</strong>`);
      return withMedia(merged.length ? `${merged.join(', ')} merged into ${title}.` : `${title} was merged with another entry.`, toMedia);
    }
    case 'MediaDeletionNotification':
      return { text: `<strong>${escapeHtml(n.deletedMediaTitle || 'A show on your list')}</strong> was removed from AniList.`, target: null };
    case 'FollowingNotification':
      return fromUser('started following you.', toUser);
    case 'ActivityLikeNotification':
      return fromUser('liked your activity.', toActivity || toUser);
    case 'ActivityReplyLikeNotification':
      return fromUser('liked your reply.', toActivity || toUser);
    case 'ActivityReplyNotification':
      return fromUser('replied to your activity.', toActivity || toUser);
    case 'ActivityReplySubscribedNotification':
      return fromUser('replied to an activity you follow.', toActivity || toUser);
    case 'ActivityMentionNotification':
      return fromUser('mentioned you in an activity.', toActivity || toUser);
    case 'ActivityMessageNotification':
      return fromUser('sent you a message.', toActivity || toUser);
    case 'ThreadCommentReplyNotification':
      return fromUser(`replied to your comment in ${threadTitle}.`, toThread);
    case 'ThreadCommentMentionNotification':
      return fromUser(`mentioned you in ${threadTitle}.`, toThread);
    case 'ThreadCommentSubscribedNotification':
      return fromUser(`commented in ${threadTitle}, a thread you follow.`, toThread);
    case 'ThreadCommentLikeNotification':
      return fromUser(`liked your comment in ${threadTitle}.`, toThread);
    case 'ThreadLikeNotification':
      return fromUser(n.thread?.title ? `liked your thread ${threadTitle}.` : 'liked your thread.', toThread);
    default: {
      // A kind newer than this app: AniList's own sentence if it sent one,
      // and AniList's notifications page as the place to read it.
      const ctx = typeof n.context === 'string' ? n.context.trim() : '';
      const text = user && ctx ? `${uname} ${escapeHtml(ctx)}` : (ctx ? escapeHtml(ctx) : 'New notification on AniList.');
      return { text, avatar: user?.avatar?.large, target: { url: 'https://anilist.co/notifications' } };
    }
  }
}

// The switch map comes first; then the tags (and, for an episode, the title and wording) tools/send-push.js
// uses: a system notification for the same event replaces, never doubles.
// The switch in Settings that covers each kind; PREF_OF in the sender matches.
const NOTIF_PREF_OF = {
  AiringNotification: 'episode',
  ActivityReplyNotification: 'reply',
  ActivityReplySubscribedNotification: 'reply',
  ActivityLikeNotification: 'like',
  ActivityReplyLikeNotification: 'like',
};
const PUSH_TAG_PREFIX = {
  AiringNotification: 'airing',
  FollowingNotification: 'follow',
  ActivityLikeNotification: 'like',
  ActivityReplyLikeNotification: 'replylike',
  ActivityReplyNotification: 'reply',
  ActivityReplySubscribedNotification: 'replysub',
  ActivityMentionNotification: 'mention',
  ActivityMessageNotification: 'message',
};
function notifOsPayload(n) {
  const { text, target } = notifRowContent(n);
  const airing = n.__typename === 'AiringNotification';
  const body = airing
    ? `Episode ${safeId(n.episode)} of ${pickTitle(n.media?.title) || 'a show you follow'} just aired.`
    : htmlToText(text).replace(/\s+/g, ' ').trim();
  return {
    title: airing ? 'New episode' : 'AniLog',
    body,
    icon: safeImageUrl(n.media?.coverImage?.large || n.user?.avatar?.large) || './assets/icons/icon-192.png',
    badge: './assets/icons/badge-96.png',
    tag: `${PUSH_TAG_PREFIX[n.__typename] || 'anilog'}-${n.id}`,
    // What sw.js's notificationclick hands back to the page (openFromNotification).
    data: {
      url: './',
      mediaId: target?.media || null,
      activityId: target?.activity || null,
      userId: target?.user?.id || null,
      userName: target?.user?.name || null,
    },
  };
}

// Opens above the list, so Back comes back to it. Rows with nowhere to go in
// the app are links or plain text (see renderNotifRow), not buttons.
function handleNotifTap(n) {
  const { target } = notifRowContent(n);
  if (target?.media) return openMedia(target.media);
  if (target?.activity) return openActivity(target.activity);
  if (target?.user) return openUser(target.user.id, target.user.name);
}

onPageClick('notif-overlay', 'button.notif-item', (el) => {
  const n = notifItems[parseInt(el.dataset.notifIndex, 10)];
  if (n) handleNotifTap(n);
});

// The overlay's "Allow": permission for the in-app alerts above. A refusal
// takes the prompt away and says where it can be changed, rather than leaving
// a button that can no longer do anything.
onPageClick('notif-overlay', '#notif-perm-btn', async (btn) => {
  if (!('Notification' in window)) return;
  btn.disabled = true;
  let p = 'default';
  try { p = await Notification.requestPermission(); } catch (e) {}
  btn.disabled = false;
  if (p === 'default') return;   // dismissed: ask again another time
  btn.closest('.notif-perm-prompt')?.remove();
  if (p === 'granted') {
    showToast('Alerts on while AniLog is open — for alerts when it’s closed, turn on push in Settings', { duration: 5000 });
  } else {
    showToast('Notifications are blocked for this site — you can allow them in your browser’s site settings', { duration: 5000 });
  }
});

// ============ HOVER / TOUCH PREFETCH ============
// When the user's finger touches down or their mouse hovers over a card,
// we fire the same media-detail query openMedia() will make. On modern
// hardware that lands ~150–300ms before the click event, so by the time
// the detail overlay opens the response is already in the anilist() cache
// and renders instantly. Cheap idempotent op — the Set dedupes so we
// don't spam the API on desktop as the mouse moves across a grid.
const _prefetchedMediaIds = new Set();
// Respect the browser's Save-Data hint (Android Data Saver, some carriers,
// low-battery mode). If the user's actively conserving bandwidth we skip
// speculative prefetches — the click still works, it just takes the normal
// path instead of arriving warm.
function _prefetchAllowed() {
  const c = navigator.connection;
  return !c || !c.saveData;
}
// Hoisted wrapper around requestIdleCallback with a setTimeout fallback for
// (older) Safari. Function declaration so callers earlier in the file can
// reference it during boot before any const at file bottom would be reached.
function _idle(cb, opts) {
  if (typeof requestIdleCallback === 'function') return requestIdleCallback(cb, opts || { timeout: 2000 });
  return setTimeout(cb, 500);
}
function prefetchMedia(id) {
  if (!id || _prefetchedMediaIds.has(id) || !_prefetchAllowed()) return;
  _prefetchedMediaIds.add(id);
  // Core only — it's the query openMedia awaits before painting, so warming
  // it is what actually makes the tap feel instant. The extras are ~10x the
  // bytes and load behind the render anyway, so speculatively fetching them
  // for every card the user brushes past would waste most of that data.
  const q = `query ($id: Int) { Media(id: $id) { ${MEDIA_DETAIL_CORE} } }`;
  // Low priority: a guess about what might be tapped must never sit in front
  // of a request the user is actually waiting on. A busy budget drops it
  // (anilist() resolves null), and then the next touch may try again.
  anilist(q, { id }, { priority: 'low' }).then((d) => { if (!d) _prefetchedMediaIds.delete(id); });
}
function _mediaIdFromEvent(e) {
  const el = e.target?.closest?.('[data-media-id]');
  if (!el) return 0;
  return parseInt(el.dataset.mediaId, 10) || 0;
}
document.addEventListener('pointerdown', (e) => {
  const id = _mediaIdFromEvent(e);
  if (id) prefetchMedia(id);
}, { passive: true });
// pointerover handles desktop hover — pointerdown catches touch taps.
// Together they give both platforms a head-start on the detail fetch.
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const id = _mediaIdFromEvent(e);
  if (id) prefetchMedia(id);
}, { passive: true });

// ============ RATE LIMIT NOTE / AUTOMATIC RETRY ============
// The request budget (api.js) announces every change in what it's holding
// back; any "AniList is limiting requests" line on screen repaints from it.
// Queued requests continue by themselves when the block lifts — nothing here
// has to re-request anything.
window.addEventListener('anilog-api-status', () => paintApiWait());

// After a real failure, try again when there's reason to think it would now
// work — the device came back online, or the app came back to the foreground
// (a phone that slept through a dropped connection) — instead of leaving a
// Retry button for the user to notice. Presses the same buttons a tap would,
// so each view retries exactly the way it does by hand, cache bypassed. Only
// buttons actually on screen: a failure in a closed overlay or a hidden tab
// gets retried when it's next opened, not now, and not by opening it.
function retryVisibleFailures() {
  if (document.visibilityState !== 'visible') return;
  document.querySelectorAll('.retry-btn').forEach((btn) => {
    if (btn.disabled || btn.offsetParent === null) return;
    if (btn.closest('.overlay:not(.visible)')) return;
    btn.click();
  });
}
window.addEventListener('online', retryVisibleFailures);
document.addEventListener('visibilitychange', retryVisibleFailures);

// ============ BOOT ============
switchTab(landingTab());
// After the OAuth hash (state.js) and the launch-URL params (above) have been
// stripped, so the fallback's spare entry carries neither. A tap re-arms too:
// browsers ignore a back catcher (watcher or history entry) set up without a
// user gesture, and this is a no-op whenever one is already armed.
armBackTrap();
// pointerup, not pointerdown: a touch only counts as a user gesture once the
// finger lifts.
document.addEventListener('pointerup', () => { if (!backExitTimer) armBackTrap(); },
  { capture: true, passive: true });
// Manual retry from the "couldn't reach AniList" state.
document.getElementById('home-retry-btn')?.addEventListener('click', retryViewer);

updateAuthUI();
if (state.accessToken) {
  // With a cached user in localStorage, we know our own userId and can
  // start the list fetch immediately, in parallel with the Viewer refresh.
  // anilist() dedupes the second loadMyList call inside fetchViewer via
  // its in-flight/cache maps, so the double dispatch is free.
  if (state.user?.id) loadMyList();
  fetchViewer();
  // Anything edited while offline last session goes out now.
  flushPendingWrites();
}
updatePendingUI();
// Also fires when fetchViewer resolves and toggles state.user — updateAuthUI
// calls this too (see api.js), but calling here handles the signed-out case
// on cold boot cleanly.
initNotifications();

// Once things are quiet, see whether push is still wired up, and say so if it
// isn't — the moment you open the app is the only chance to tell you.
_idle(announcePushHealth, { timeout: 6000 });

// ============ IDLE PRELOAD ============
// After boot settles, silently warm the Seasonal tab (the most-visited
// second destination). loadSeasonal() renders into the hidden tab
// container — display:none skips layout & paint so the only cost is the
// JS work of building the HTML string, which is fractional-millisecond
// stuff on any modern phone. Tab switch is then instant on first press.
// Skips if Save-Data is on (no speculative bandwidth) or if the user
// already landed on the Seasonal tab as their entry point.
_idle(() => {
  if (state.activeTab === 'seasonal') return;
  if (!_prefetchAllowed()) return;
  // Low priority: if the window is busy the budget drops it, and switching to
  // the tab loads it for real anyway.
  try { loadSeasonal({ priority: 'low' }); } catch (e) {}
}, { timeout: 2000 });
