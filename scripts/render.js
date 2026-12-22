// AniLog — utilities + render helpers.
// Everything that turns data into HTML strings lives here.
// Pure functions when possible; no event wiring (that lives in views/overlays/main).

// ============ FORMATTERS / TEXT HELPERS ============

// ============ INFINITE SCROLL HELPER ============
// Watches a sentinel at the end of `grid` inside `scrollContainer` and calls
// `fetchPage(page)` whenever the sentinel scrolls into view. fetchPage must
// return `{ items, hasMore }`. Items are rendered via `renderer` (defaults
// to renderCard). After each appended batch, `onAppend(grid)` runs (used by
// the social feed to re-attach like/reply handlers).
//
// Returned object exposes `.reload()` to reset pagination and re-fetch from
// page 1, and `.destroy()` to tear down the observer.
//
// fetchPage is called as fetchPage(page, ctx) and should hand ctx to anilist()
// as its options. ctx carries:
//   signal  aborted by the next reload(), so a superseded load still waiting
//           for request budget (five quick taps through the seasons, a search
//           that's been typed over) is cancelled instead of spending it
//   fresh   true on a Retry, and on any reload after a failure — the retry
//           has to reach the network, not be answered from memory
//   priority  'low' when the caller asked reload() for a speculative load
//           (the idle Seasonal preload)
// skeletonFn (optional) fills the grid with placeholders while page 1 is in
// flight. It belongs here rather than at each call site: reload() clears the
// grid as its first act, so a caller that painted skeletons beforehand just
// had them thrown away a moment later.
// emptyMessage (optional) is what an empty list says: a string, or a function
// read at the moment the list turns out empty (Seasonal names the season that
// is on screen then, not the one it was set up with).
//
// With the default renderer (cards) a show already in the grid is dropped
// from later pages. AniList's popularity and trending orders shift between
// requests, so page 2 can repeat the end of page 1 — and a studio can be
// credited twice on one title. The DOM is the record of what's shown, so a
// superseded request can't poison it the way a shared Set could.
function setupInfiniteScroll(grid, scrollContainer, fetchPage, renderer, onAppend, skeletonFn, emptyMessage) {
  const render = renderer || renderCard;
  const dedupeCards = !renderer;
  const sentinel = document.createElement('div');
  sentinel.className = 'scroll-sentinel';

  let page = 1;
  let hasMore = true;
  let loading = false;
  let reqId = 0;
  let observer = null;
  // Counted across pages so the empty state only appears once we've actually
  // run out. A caller can't decide this right after reload(): a page can come
  // back with zero renderable items and still have more pages behind it —
  // which is normal now that Studio filters out producer-only credits.
  let appended = 0;
  // Consecutive pages that rendered nothing; see loadNext.
  let emptyRun = 0;
  const MAX_EMPTY_PAGES = 5;
  // One controller per reload; see ctx.signal above.
  let ctrl = null;
  let loadOpts = {};
  // The last page failed. The next attempt, by Retry or by reload(), goes
  // to the network — and nothing else retries it (see setupObserver).
  let failed = false;

  function clearSkeletons() {
    grid.querySelectorAll(':scope > .is-placeholder').forEach((el) => el.remove());
  }

  function showSkeletons() {
    if (typeof skeletonFn !== 'function') return;
    // Render into a detached node, tag each child, then move them in — so we
    // can remove exactly these later without touching real results.
    const holder = document.createElement('div');
    skeletonFn(holder);
    // The rate-limit note leads the placeholders. In the sentinel, after
    // them, it sat under a dozen grey cards below the fold, and the screen
    // looked stuck for no stated reason.
    holder.insertAdjacentHTML('afterbegin', apiWaitHtml());
    Array.from(holder.children).forEach((child) => {
      child.classList.add('is-placeholder');
      grid.insertBefore(child, sentinel);
    });
  }

  function freshOnly(items) {
    if (!dedupeCards) return items;
    const seen = new Set(Array.from(
      grid.querySelectorAll(':scope > .card[data-media-id]'), (el) => el.dataset.mediaId));
    return items.filter((m) => {
      const key = String(safeId(m?.id));
      if (key === '0' || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  async function loadNext() {
    if (loading || !hasMore) return;
    loading = true;
    const myReq = reqId;
    // Placeholders up (page 1): they carry the rate-limit note. Otherwise the
    // sentinel says "Loading…" and carries it — it stays hidden unless this
    // load is actually waiting on AniList's limit.
    const placeholders = page === 1 && grid.querySelector(':scope > .is-placeholder');
    sentinel.innerHTML = placeholders ? '' : 'Loading…' + apiWaitHtml();
    paintApiWait();
    const ctx = { signal: ctrl ? ctrl.signal : undefined, fresh: failed };
    if (loadOpts.priority) ctx.priority = loadOpts.priority;
    try {
      const result = await fetchPage(page, ctx);
      if (myReq !== reqId) return;
      // A null result means the request FAILED. Treated as `items: []` it
      // rendered the caller's empty message — "No results.", "No results for
      // this genre." — so an outage or a rate limit looked exactly like a
      // genuinely empty page. Fall into the catch below, which shows the
      // failure with a Retry.
      if (result === null || result === undefined) throw new Error('fetch failed');
      failed = false;
      loadOpts = {};   // a speculative first page doesn't make page 2 speculative
      const items = freshOnly(result.items || []);
      clearSkeletons();
      sentinel.insertAdjacentHTML('beforebegin', items.map(render).join(''));
      if (typeof onAppend === 'function') onAppend(grid);
      appended += items.length;
      hasMore = !!result?.hasMore;
      page += 1;
      emptyRun = items.length ? 0 : emptyRun + 1;
      if (hasMore) {
        sentinel.textContent = '';
        // A page that adds nothing (everything on it deduped or filtered)
        // leaves the sentinel exactly where it was — still in view, so the
        // observer never fires again and the list sat blank. Ask for the next
        // page straight away, a bounded number of times.
        if (!items.length && emptyRun < MAX_EMPTY_PAGES) queueMicrotask(loadNext);
        // The same stall when the page did add cards but the sentinel never
        // left the observer's margin (a short page, or a scroll already at
        // the bottom): no change in intersection, no callback. Look once the
        // new cards are laid out.
        else if (items.length) requestAnimationFrame(() => { if (myReq === reqId && nearEnd()) loadNext(); });
      } else if (appended === 0) {
        const msg = typeof emptyMessage === 'function' ? emptyMessage() : emptyMessage;
        sentinel.innerHTML = msg
          ? `<div class="state-panel" role="status"><p class="state-panel-text">${escapeHtml(msg)}</p></div>`
          : '';
      } else {
        sentinel.textContent = '— end of list —';
      }
    } catch (e) {
      if (myReq !== reqId) return;
      failed = true;
      clearSkeletons();
      // Rebuilt as a button so a failed page can be re-requested in place.
      // The app also presses it for the user when the device comes back
      // online or the app returns to the foreground (retryVisibleFailures in
      // app.js). Nothing was loaded yet is not "more".
      sentinel.innerHTML = `<div class="state-panel is-inline" role="status">
        <span class="state-panel-text">${appended ? 'Couldn’t load more.' : 'Couldn’t load.'}</span>
        <button class="retry-btn" type="button">Retry</button>
      </div>`;
      const btn = sentinel.querySelector('.retry-btn');
      if (btn) btn.addEventListener('click', () => {
        sentinel.textContent = 'Loading…';
        loadNext();
      });
    } finally {
      // Only the current load owns the flag; reload() has already reset it
      // for its own, and a superseded load clearing it would let two run.
      if (myReq === reqId) loading = false;
    }
  }

  // The sentinel is within the observer's margin of the visible area.
  function nearEnd() {
    if (!sentinel.isConnected || !scrollContainer) return false;
    const box = scrollContainer.getBoundingClientRect();
    if (!box.height) return false;   // a hidden tab or overlay
    return sentinel.getBoundingClientRect().top < box.bottom + 400;
  }

  function setupObserver() {
    if (observer) observer.disconnect();
    // Never after a failure. Clearing the skeletons pulls the sentinel up
    // into the margin, and the observer fired a second, automatic attempt —
    // two retry chains per failure, eating the request budget during an
    // outage and holding the error back by seconds. Retry, reload() and
    // retryVisibleFailures are the ways back.
    observer = new IntersectionObserver((entries) => {
      if (failed) return;
      if (entries.some((entry) => entry.isIntersecting)) loadNext();
    }, { root: scrollContainer, rootMargin: '400px 0px' });
    observer.observe(sentinel);
  }

  return {
    // opts.priority: 'low' for a speculative load; opts.fresh to skip the cache.
    async reload(opts) {
      reqId += 1;
      if (ctrl) ctrl.abort();
      ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      loadOpts = opts || {};
      if (loadOpts.fresh) failed = true;
      page = 1;
      hasMore = true;
      loading = false;
      appended = 0;
      emptyRun = 0;
      grid.innerHTML = '';
      grid.appendChild(sentinel);
      sentinel.textContent = '';
      showSkeletons();
      setupObserver();
      await loadNext();
    },
    // Drop whatever is loading (and cancel it if it's still waiting for
    // budget) and put the placeholders up, without fetching anything yet —
    // for a caller that knows a load is coming but is debouncing it.
    cancel() {
      reqId += 1;
      if (ctrl) { ctrl.abort(); ctrl = null; }
      loading = false;
      hasMore = false;   // the observer stays quiet until reload()
      grid.innerHTML = '';
      grid.appendChild(sentinel);
      sentinel.textContent = '';
      showSkeletons();
    },
    // Whether the last load failed (so a caller deciding "is this view still
    // good to show as it is?" knows to load it again).
    get failed() { return failed; },
    destroy() {
      if (observer) observer.disconnect();
      sentinel.remove();
    },
  };
}

// The "AniList is limiting requests" line. Rendered hidden inside anything
// that is loading — the infinite-scroll sentinel, the detail skeleton, list
// placeholders — and shown by paintApiWait() only while requests are actually
// held back, so it disappears with the placeholder it lives in.
//
// Not a live region itself: it ticks every second, and a screen reader would
// read out every tick. One shared live region says it once instead (below).
function apiWaitHtml() {
  return '<p class="muted-note api-wait" hidden></p>';
}

// Fills every .api-wait on the page from apiStatus(). Two honest messages:
// AniList refused us (a 429 block), or we're pacing ourselves to stay under
// its limit. Anything under a couple of seconds isn't worth a sentence.
// While a message is up it ticks once a second, so the countdown is live, and
// stops itself when there's nothing left to say.
let _apiWaitTicker = null;
function paintApiWait() {
  const els = document.querySelectorAll('.api-wait');
  if (!els.length || typeof apiStatus !== 'function') {
    if (_apiWaitTicker) { clearInterval(_apiWaitTicker); _apiWaitTicker = null; }
    announceApiWait('');
    return false;
  }
  const s = apiStatus();
  const now = Date.now();
  let text = '';
  if (s.blockedUntil > now) {
    text = `AniList is limiting requests — continuing in ${Math.ceil((s.blockedUntil - now) / 1000)}s`;
  } else if (s.queued && s.waitUntil - now > 2000) {
    text = `Pacing requests to stay under AniList's limit — continuing in ${Math.ceil((s.waitUntil - now) / 1000)}s`;
  }
  els.forEach((el) => {
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  });
  announceApiWait(text && Array.from(els).some((el) => el.getClientRects().length)
    ? (s.blockedUntil > now ? 'blocked' : 'pacing') : '');
  if (text && !_apiWaitTicker) _apiWaitTicker = setInterval(paintApiWait, 1000);
  if (!text && _apiWaitTicker) { clearInterval(_apiWaitTicker); _apiWaitTicker = null; }
  return !!text;
}

// The spoken half of the note: once when a wait starts (or changes kind), not
// once a second, and only when the note is actually on screen — a preload
// waiting in a hidden tab is none of the listener's business.
let _apiWaitSaid = '';
function announceApiWait(kind) {
  if (kind === _apiWaitSaid) return;
  _apiWaitSaid = kind;
  let live = document.getElementById('api-wait-live');
  if (!live) {
    live = document.createElement('div');
    live.id = 'api-wait-live';
    live.className = 'sr-only';
    live.setAttribute('role', 'status');
    document.body.appendChild(live);
  }
  live.textContent = kind === 'blocked'
    ? 'AniList is limiting requests. Loading will continue by itself.'
    : kind === 'pacing' ? 'Pacing requests to stay under AniList\u2019s limit. Loading will continue by itself.'
    : '';
}

// Cover art as a real <img> rather than a CSS background-image. Only <img>
// gets native loading="lazy" (so offscreen covers in a long infinite-scroll
// list aren't fetched at all) and decoding="async" (so decode work stays off
// the main thread). The wrapper div keeps the size/radius/shadow and its
// background-color — AniList's dominant colour — shows as a placeholder
// while the image loads, and remains if it fails.
//
// alt is intentionally empty: every cover sits next to its title as real
// text, so describing it again would just make screen readers repeat it.
// `big` is AniList's extraLarge cover (about twice the width of large). Only
// Modern's Spacious cards are drawn big enough to need it; everywhere else
// the large one is sharp enough and half the download.
function coverImg(url, big) {
  if (big && state.design === 'modern' && state.density === 'spacious' && safeImageUrl(big)) url = big;
  if (!url) return '';
  const src = safeImageUrl(url);
  if (!src) return '';
  return `<img src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- Untrusted values in attributes ----
// escapeHtml keeps a value inside its attribute, but not inside the language
// the attribute holds: the browser decodes &#39; back to ' before CSS reads a
// style="" attribute, and a javascript: href is perfectly well-escaped HTML.
// Everything from AniList (and from other users, through it) that lands in a
// style, src or href goes through one of these first.

// A colour, but only a hex one — anything else could append declarations of
// its own (`red;background:url(…)`). Falls back to `fallback`.
function safeColor(c, fallback = 'var(--surface-2)') {
  return typeof c === 'string' && /^#[0-9a-f]{3,8}$/i.test(c) ? c : fallback;
}

// An image URL the app will load: https, or an inline data:image. Anything
// else (javascript:, http:, relative paths, garbage) comes back as ''.
function safeImageUrl(u) {
  if (typeof u !== 'string' || !u) return '';
  if (/^data:image\//i.test(u)) return u;
  try { return new URL(u).protocol === 'https:' ? u : ''; } catch (e) { return ''; }
}

// A link the user can follow: http(s) only.
function safeHref(u) {
  if (typeof u !== 'string' || !u) return '';
  try {
    const p = new URL(u).protocol;
    return p === 'https:' || p === 'http:' ? u : '';
  } catch (e) { return ''; }
}

// A CSS url() value for an image, or 'none'. Every character that could end
// the string or the function (quotes, parens, backslash, whitespace, angle
// brackets) is percent-encoded, so the URL can't carry declarations of its
// own. Still escapeHtml() the result when it goes into a style="" attribute:
// it is CSS, not HTML.
function cssUrl(u) {
  const ok = safeImageUrl(u);
  if (!ok) return 'none';
  const enc = ok.replace(/[\s"'()\\<>\u0000-\u001f\u007f]/g, (c) => {
    const e = encodeURIComponent(c);
    return e !== c ? e : '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
  });
  return `url("${enc}")`;
}

// `style="background-image:…"` for an image URL, ready to drop into a tag.
function bgImageAttr(u) {
  return ` style="background-image:${escapeHtml(cssUrl(u))}"`;
}

// An AniList id where markup expects a number (data-* attributes, the
// openMedia(…) in an onclick). AniList ids are Ints; this keeps a malformed
// one from becoming markup.
function safeId(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

// The title in the language Settings asks for. "Romaji" means romaji, not
// userPreferred: that's the AniList account's own choice, which is English or
// native script for plenty of people. The others are fallbacks for titles
// that don't have the one asked for.
function pickTitle(t) {
  if (!t) return '';
  if (state.preferEnglish) return t.english || t.romaji || t.userPreferred || '';
  return t.romaji || t.userPreferred || t.english || '';
}


function capitalize(s) { return s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : ''; }
function formatNum(n) {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}
// Counted from airingAt, not timeUntilAiring: the latter is relative to when
// the response was fetched, so a cached copy said "in 1h 40m" for hours.
function secondsUntilAiring(next) {
  if (!next) return 0;
  if (next.airingAt) return next.airingAt - Math.floor(Date.now() / 1000);
  return next.timeUntilAiring || 0;
}
function formatNextEpisode(next) {
  const s = secondsUntilAiring(next);
  if (s <= 0) return `${next.episode} airs soon`;
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d) parts.push(d + 'd');
  if (h) parts.push(h + 'h');
  if (!d && m) parts.push(m + 'm');
  return `${next.episode} in ${parts.join(' ') || 'under a minute'}`;
}


function formatHM(seconds) {
  if (!seconds || seconds <= 0) return 'soon';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  if (d > 0 && h > 0) return `${d}d ${h}h`;
  if (d > 0) return `${d}d`;
  if (h > 0) return `${h}h`;
  const m = Math.floor((seconds % 3600) / 60);
  return `${m}m`;
}

// Local wall-clock time an episode airs, in the viewer's own locale and their
// own 12/24-hour convention. A broadcast schedule is only useful in local time.
function formatClock(unixSeconds) {
  if (!unixSeconds) return '';
  return new Date(unixSeconds * 1000)
    .toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

// "18d 4h", not "437 hours". Days are the unit people actually quote at each
// other for time spent watching.
function formatWatchTime(minutes) {
  const mins = Math.max(0, Math.round(minutes || 0));
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return `${h}h`;
  return `${mins}m`;
}

// The rolling seven days starting today, as local-midnight boundaries.
//
// Rolling, not Monday-to-Sunday: "what's coming" is the question a schedule
// answers, and a calendar week puts half of itself in the past by Thursday.
// It also means every weekly show lands in exactly one bucket — a Monday show
// viewed on Tuesday is six days out, still inside the window.
//
// Day and month names are English, like every other word in the app: in the
// device locale a German phone read "Today · Mittwoch". Only the clock
// (formatClock) follows the device, for its 12/24-hour convention.
const APP_LOCALE = 'en-US';
function scheduleWindow() {
  const days = [];
  for (let i = 0; i < 7; i++) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() + i);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const weekday = start.toLocaleDateString(APP_LOCALE, { weekday: 'long' });
    days.push({
      offset: i,
      from: Math.floor(start.getTime() / 1000),
      to: Math.floor(end.getTime() / 1000),
      // "Today" beats "Thu" for the day you're standing in; past that the
      // weekday alone is ambiguous once you're several days out, so the date
      // comes along in the section heading (not in the chip, which has to
      // stay one short word for seven of them to fit the rail).
      chip: i === 0 ? 'Today' : start.toLocaleDateString(APP_LOCALE, { weekday: 'short' }),
      title: i === 0 ? `Today · ${weekday}`
        : i === 1 ? `Tomorrow · ${weekday}`
        : `${weekday} · ${start.toLocaleDateString(APP_LOCALE, { month: 'short', day: 'numeric' })}`,
    });
  }
  return days;
}

function labelForSort(value) {
  return MEDIA_SORT_OPTIONS.find(o => o.value === value)?.label || 'Sort';
}
function listStatusLabel(v) { return LIST_STATUS_OPTIONS.find(o => o.value === v)?.label || 'Watching'; }
function listSortLabel(v) { return LIST_SORT_OPTIONS.find(o => o.value === v)?.label || 'Score'; }

// ============ THEME / DENSITY / SEG STATE ============

function applyTheme() {
  const root = document.documentElement;
  root.setAttribute('data-theme', state.theme);
  const light = state.theme === 'light';
  // The accent is resolved by measuring, not by a lookup: three tokens, each
  // held to WCAG AA (4.5:1) against what it is actually drawn on. A luminance
  // cutoff used to choose the text on accent fills, and accents were used as
  // text as-is — seven of the eleven failed on Light, and Snow on Light was
  // the Planning grey.
  //   --accent       fills: primary buttons, active segments, bars, rings
  //   --accent-on    text on those fills: white or ink, whichever reads better
  //   --accent-text  the accent AS text: links, counts, the active tab
  // Light uses the theme's own darker `lightColor` for both fill and text, so
  // buttons keep their colour instead of going pale; the nudging below is the
  // backstop for any colour that still falls short.
  const themeDef = (typeof THEMES !== 'undefined' ? THEMES : []).find(t => t.id === state.themeId);
  const base = themeDef ? (light && themeDef.lightColor) || themeDef.color : state.accent;
  const rgb = (hex) => {
    let h = String(hex || '').trim().replace('#', '');
    if (h.length === 3) h = h.replace(/./g, c => c + c);
    return /^[0-9a-f]{6}$/i.test(h) ? [0, 2, 4].map(i => parseInt(h.substr(i, 2), 16)) : null;
  };
  const toHex = (c) => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * t)); };
  const lum = (hex) => {
    const [r, g, b] = rgb(hex).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const INK = '#0d0d12';
  // Step a colour toward black or white until `ok` holds (or 100% of the way).
  const nudge = (c, pole, ok) => { let out = c; for (let i = 1; i <= 25 && !ok(out); i++) out = mix(c, pole, i * 0.04); return out; };
  // The theme's three surfaces, read from the stylesheet rather than repeated
  // here. An accent read as text sits on any of them, and on the accent-soft
  // wash (genre pills, the selected sort row), which lowers contrast.
  const cs = getComputedStyle(root);
  const surfaces = ['--bg', '--surface', '--surface-2'].map(v => cs.getPropertyValue(v).trim()).filter(rgb);
  const worst = (c, fill) => Math.min(...surfaces.flatMap(s => [contrast(c, s), contrast(c, mix(s, fill, 0.15))]));
  const start = rgb(base) ? toHex(rgb(base)) : '#7c5cff';
  let fill = start;
  let text = start;
  if (surfaces.length) {
    if (light) {
      fill = text = nudge(start, '#000000', c => worst(c, c) >= 4.5);
    } else {
      fill = nudge(start, '#000000', c => Math.max(contrast(c, '#ffffff'), contrast(c, INK)) >= 4.5);
      text = nudge(start, '#ffffff', c => worst(c, fill) >= 4.5);
    }
  }
  const [r, g, b] = rgb(fill);
  root.style.setProperty('--accent', fill);
  root.style.setProperty('--accent-text', text);
  root.style.setProperty('--accent-soft', `rgba(${r}, ${g}, ${b}, 0.15)`);
  root.style.setProperty('--accent-on', contrast(fill, '#ffffff') >= contrast(fill, INK) ? '#ffffff' : INK);
  // Android tints the status bar from this and the gesture bar from the page
  // background, so it has to be the theme's own --bg.
  document.querySelector('meta[name="theme-color"]').setAttribute('content', cs.getPropertyValue('--bg').trim() || '#0d0d12');
}
function applyDensity() {
  document.documentElement.setAttribute('data-density', state.density);
}
// Classic or Modern. Modern is a whole second skin (styles/modern.css, every
// rule scoped to :root[data-design="modern"]) plus a few layout changes in the
// renderers that ask isModern(). Set before applyTheme, which measures the
// accent against the surfaces of whichever design is showing.
function isModern() { return state.design === 'modern'; }
function applyDesign() {
  if (state.design !== 'modern') state.design = 'classic';
  document.documentElement.setAttribute('data-design', state.design);
}
applyDesign();
applyTheme();
applyDensity();

// For a JS scrollTo/scrollBy: 'smooth', unless the user asked for reduced
// motion (the CSS media query doesn't reach scripted scrolling).
function scrollBehavior() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

// Marks the chosen option of a segmented control. aria-pressed carries the
// same state to screen readers, which can't see the accent fill.
function syncSegState(segId, key, value) {
  syncSegButtons(document.querySelectorAll(`#${segId} .seg-btn`), (b) => b.dataset[key] === value);
}
function syncSegButtons(buttons, isOn) {
  buttons.forEach((b) => {
    const on = !!isOn(b);
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

// ============ SKELETONS ============

// Skeleton card that mirrors a real .card's layout — full-width cover with
// the right aspect ratio, a title bar, and a meta line. Width values come
// from the density CSS vars so it doesn't fight the surrounding grid.
function skeletonCard() {
  return `
    <div class="card" aria-hidden="true">
      <div class="card-image skeleton"></div>
      <div class="skeleton skel-card-title"></div>
      <div class="skeleton skel-card-meta"></div>
    </div>`;
}


function skeletonFill(el, n) {
  el.innerHTML = Array(n).fill(skeletonCard()).join('');
}


// Takes the media array directly rather than a whole response, because the
// search tab now fetches all its carousels in one aliased query — each row's
// data arrives under its own alias, not under a shared `Page`.
function renderCarouselInto(el, media, onRetry) {
  if (!el) return;
  if (Array.isArray(media) && media.length) {
    // Modern opens Search with its trending shows as wide banner cards.
    const spotlight = isModern() && el.id === 'trending-row';
    el.innerHTML = media.map(spotlight ? renderSpotlight : renderCard).join('');
    return;
  }
  // A failed row used to be a dead end — the only way back was leaving the
  // tab and returning. Give it a way to ask again in place.
  el.innerHTML = `
    <div class="load-failed" role="status">
      <span>Couldn't load.</span>
      ${typeof onRetry === 'function' ? '<button class="retry-btn" type="button">Retry</button>' : ''}
    </div>`;
  const btn = el.querySelector('.retry-btn');
  if (btn) btn.addEventListener('click', () => {
    el.innerHTML = '';
    skeletonFill(el, 6);
    onRetry();
  });
}

function skeletonFillVARoles(el, n) {
  el.innerHTML = Array(n).fill(`
    <div class="va-role-row">
      <div class="va-role-char skeleton"></div>
      <div class="va-role-info">
        <div class="skeleton skel-va-name"></div>
        <div class="skeleton skel-va-tag"></div>
        <div class="skeleton skel-va-show"></div>
      </div>
      <div class="va-role-cover skeleton"></div>
    </div>
  `).join('');
}

function skeletonFillRows(el, n) {
  el.innerHTML = Array(n).fill(`
    <div class="list-row list-row-skel" aria-hidden="true">
      <div class="list-row-cover skeleton"></div>
      <div class="list-row-body">
        <div class="skeleton skel-row-title"></div>
        <div class="skeleton skel-row-bar"></div>
        <div class="skeleton skel-row-meta"></div>
      </div>
    </div>
  `).join('');
}


// ============ CARD / ROW RENDERERS ============

// ============ CARD BADGES ============
// Under the title rather than over the cover: an icon sitting on the artwork
// was both hard to read and in the way. These are words, in the line where
// the format ("TV") used to be — that told you almost nothing, while episode
// count and list membership are what you actually scan for.
//
// Nothing renders for a show that isn't on a list, so an unbadged card means
// "not added" without having to say so.
// Labels only. These carried a colour each (green Watching, blue Planning
// and so on), which meant six fixed hues sitting next to ten user-selectable
// accents and two themes — a palette the app doesn't control, clashing with
// one it does. The word already says which list it is, so the pill is drawn
// in theme tokens and the colour is gone.
const LIST_STATUS_BADGES = {
  CURRENT:   'Watching',
  PLANNING:  'Planning',
  COMPLETED: 'Completed',
  PAUSED:    'Paused',
  DROPPED:   'Dropped',
  REPEATING: 'Rewatch',
};

// Episodes you can actually watch right now, not the announced total.
//
// nextAiringEpisode only exists while a show is airing, so its presence is
// the "is this ongoing" signal and episode-1 is what has aired. Falling back
// to the total covers finished shows (no countdown) and airing ones with no
// published schedule. Ongoing shows with no announced total used to fail both
// halves of that and render no badge at all.
//
// Zero is dropped by the callers rather than shown: a show whose first
// episode is still pending says more by having no badge than by claiming
// "0 ep".
//
// One function, not two. The card badge and the My List row each had their
// own copy of this reasoning and the two disagreed in both directions — the
// card's didn't clamp to the announced total, so a bad countdown could claim
// more episodes than exist, and it ignored NOT_YET_RELEASED, so an unreleased
// show with a published episode count advertised its whole run as already out.
function airedCount(m) {
  if (!m) return 0;
  const total = m.episodes || 0;
  const next = m.nextAiringEpisode?.episode;
  let aired;
  // A countdown is authoritative — use it even when it works out to zero,
  // rather than falling through to the total. `aired || m.episodes` did fall
  // through, so a show still waiting on episode 1 advertised its full
  // announced run as already out.
  if (Number.isFinite(next)) aired = Math.max(next - 1, 0);
  else if (m.status === 'NOT_YET_RELEASED') aired = 0;
  else aired = total;
  return total > 0 ? Math.min(aired, total) : aired;
}

// Update the list badge on every card for one media that's already on screen.
//
// Adding a show used to leave Search and Seasonal showing the old state until
// those tabs were rebuilt from scratch — and they only rebuild when their
// container is empty, so in practice the badge could stay wrong indefinitely.
// Rewriting the one span is far cheaper than re-rendering a tab, and it keeps
// every view consistent the moment the write lands.
function repaintListBadges(mediaId, entry) {
  const label = LIST_STATUS_BADGES[entry?.status];
  // Not My List's own grid cards: they don't carry a status badge (every card
  // in a status view has the same status), and loadMyList repaints them from
  // the patched cache after any write anyway.
  document.querySelectorAll(`.card[data-media-id="${mediaId}"]:not(.list-card)`).forEach((card) => {
    let wrap = card.querySelector('.card-badges');
    const existing = wrap?.querySelector('.card-badge-on');

    if (!label) { if (existing) existing.remove(); }
    else if (existing) { existing.textContent = label; }
    else {
      // No status badge yet — and possibly no badge row at all, when the card
      // had neither an episode count nor a list status.
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'card-badges';
        card.appendChild(wrap);
      }
      const span = document.createElement('span');
      span.className = 'card-badge card-badge-on';
      span.textContent = label;
      wrap.appendChild(span);
    }
    // An empty badge row is hidden by CSS in carousels, but leaving a stray
    // element behind would still affect layout in the grids.
    if (wrap && !wrap.children.length) wrap.remove();
  });
}

function cardBadges(m) {
  const out = [];
  const eps = airedCount(m);
  if (eps) out.push(`<span class="card-badge">${eps} ep</span>`);
  const st = LIST_STATUS_BADGES[m.mediaListEntry?.status];
  if (st) out.push(`<span class="card-badge card-badge-on">${st}</span>`);
  return out.length ? `<div class="card-badges">${out.join('')}</div>` : '';
}

// A focusable button to the keyboard and to a screen reader (Enter and Space
// are wired once in app.js, "CARD KEYS"). Not a <button>: a card holds block
// content, which a button may not.
function renderCard(m) {
  if (!m) return '';
  // Modern leaves the artwork clear: the score and episode count are a line
  // of text under the title. The only thing on a cover is which of your lists
  // it's on (.card-badges, which repaintListBadges keeps current).
  if (isModern()) return `
    <div class="card" role="button" tabindex="0" data-media-id="${safeId(m.id)}" onclick="openMedia(${safeId(m.id)})">
      <div class="card-image" style="background-color:${safeColor(m.coverImage?.color)};">
        ${coverImg(m.coverImage?.large, m.coverImage?.extraLarge)}
      </div>
      <div class="card-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>
      ${cardFacts(m)}
      ${cardBadges(m)}
    </div>
  `;
  const score = m.averageScore ? `<div class="card-score">★ ${(m.averageScore / 10).toFixed(1)}</div>` : '';
  return `
    <div class="card" role="button" tabindex="0" data-media-id="${safeId(m.id)}" onclick="openMedia(${safeId(m.id)})">
      <div class="card-image" style="background-color:${safeColor(m.coverImage?.color)};">
        ${coverImg(m.coverImage?.large, m.coverImage?.extraLarge)}
        ${score}
      </div>
      <div class="card-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>
      ${cardBadges(m)}
    </div>
  `;
}


// Modern's line under a browse card: the score, then the episodes out so far.
function cardFacts(m) {
  const eps = airedCount(m);
  const bits = [
    m.averageScore ? `<span>★ ${(m.averageScore / 10).toFixed(1)}</span>` : '',
    eps ? `<span>${eps} ep</span>` : '',
  ].join('');
  return bits ? `<div class="card-facts">${bits}</div>` : '';
}

// A trending show on Modern's Search: its banner (or its cover, cropped to
// the top, when AniList has no banner) with the title set over the art.
function renderSpotlight(m) {
  if (!m) return '';
  const banner = safeImageUrl(m.bannerImage) ? m.bannerImage : '';
  return `
    <div class="card spotlight${banner ? '' : ' is-cover'}" role="button" tabindex="0" data-media-id="${safeId(m.id)}" onclick="openMedia(${safeId(m.id)})">
      <div class="card-image" style="background-color:${safeColor(m.coverImage?.color)};">
        ${coverImg(banner || m.coverImage?.extraLarge || m.coverImage?.large)}
      </div>
      <div class="spotlight-text">
        <div class="card-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>
        ${cardFacts(m)}
      </div>
      ${cardBadges(m)}
    </div>
  `;
}

function filterRelations(edges) {
  const allowed = state.strictRelations
    ? ['PREQUEL', 'SEQUEL']
    : ['PREQUEL', 'SEQUEL', 'PARENT', 'SIDE_STORY', 'SPIN_OFF', 'ALTERNATIVE', 'OTHER'];
  return (edges || []).filter(e => e.node?.type === 'ANIME' && allowed.includes(e.relationType));
}

// Sort relation edges by start date (oldest first). Falls back to seasonYear.
function sortRelationsByDate(edges) {
  return edges.slice().sort((a, b) => {
    const ay = a.node?.startDate?.year || a.node?.seasonYear || 9999;
    const by = b.node?.startDate?.year || b.node?.seasonYear || 9999;
    if (ay !== by) return ay - by;
    const am = a.node?.startDate?.month || 1;
    const bm = b.node?.startDate?.month || 1;
    return am - bm;
  });
}

// Fields each relation card needs. Shared by the batched walk below and its
// per-id fallback so the two can't drift apart.
const RELATION_EDGE_FIELDS = `
  relationType
  node {
    id type
    title { userPreferred english romaji }
    coverImage { large color }
    averageScore format episodes season seasonYear
    startDate { year month day }
  }
`;

// One request for a whole BFS level. Falls back to the old per-id queries if
// the batch form fails for any reason, so a franchise still resolves — just
// slower — rather than the section coming up empty.
async function fetchRelationEdges(ids) {
  const BATCH = 25;   // keep each query under AniList's complexity ceiling
  const chunks = [];
  for (let i = 0; i < ids.length; i += BATCH) chunks.push(ids.slice(i, i + BATCH));

  const batched = `query ($ids: [Int]) {
    Page(perPage: ${BATCH}) {
      media(id_in: $ids) {
        id
        relations { edges { ${RELATION_EDGE_FIELDS} } }
      }
    }
  }`;

  if (!ids.length) return [];
  // Low priority: this runs below the fold, and yielding the fast lane
  // keeps a tap on another card responsive while the walk continues.
  const pages = await Promise.all(chunks.map((chunk) => anilist(batched, { ids: chunk }, { priority: 'low' })));
  const media = pages.flatMap((d) => d?.Page?.media || []);
  if (media.length) return media.flatMap((m) => m.relations?.edges || []);
  // The batch failed or was dropped (a busy budget, AniList unreachable):
  // one request per id would only be dropped or refused in turn, a dozen
  // times over. The walk stops here; the relations already found stay up.
  if (pages.every((d) => !d)) return [];
  // It answered, with nothing: the batch form isn't doing what we think it
  // is — take the per-id fallback rather than silently reporting the
  // franchise as one season long.

  const single = `query ($id: Int) { Media(id: $id) { relations { edges { ${RELATION_EDGE_FIELDS} } } } }`;
  const responses = await Promise.all(ids.map(async (id) => {
    try {
      const data = await anilist(single, { id }, { priority: 'low' });
      return data?.Media?.relations?.edges || [];
    } catch (e) { return []; }
  }));
  return responses.flat();
}

// Walk PREQUEL/SEQUEL chains outward from the source media to surface every
// season in the franchise. One AniList call per level of the walk (not per
// neighbour), capped by depth. `onProgress` is handed the results so far after
// every level, so the carousel fills in as the chain resolves instead of
// staying on the direct relations until the whole walk finishes.
// Returns a flat list of edges (with the same shape as direct relations).
async function expandRelations(directEdges, sourceMediaId, onProgress) {
  const chainTypes = ['PREQUEL', 'SEQUEL'];
  const broadTypes = state.strictRelations
    ? chainTypes
    : ['PREQUEL', 'SEQUEL', 'PARENT', 'SIDE_STORY', 'SPIN_OFF', 'ALTERNATIVE', 'OTHER'];

  const collected = new Map();   // id → edge
  const visited = new Set([sourceMediaId]);

  // Seed: every direct relation that matches the broad filter goes in
  (directEdges || []).forEach(e => {
    const n = e.node;
    if (n && n.type === 'ANIME' && broadTypes.includes(e.relationType) && !visited.has(n.id)) {
      collected.set(n.id, e);
    }
  });

  // BFS along PREQUEL/SEQUEL only (the actual season chain)
  let frontier = (directEdges || [])
    .filter(e => e.node?.type === 'ANIME' && chainTypes.includes(e.relationType) && !visited.has(e.node.id))
    .map(e => e.node.id);

  const MAX_DEPTH = 6;
  let depth = 0;

  while (frontier.length && depth < MAX_DEPTH) {
    const toFetch = frontier.filter(id => !visited.has(id));
    toFetch.forEach(id => visited.add(id));
    if (!toFetch.length) break;
    const next = [];

    const edges = await fetchRelationEdges(toFetch);

    for (const edge of edges) {
      const n = edge.node;
      if (!n || n.type !== 'ANIME' || visited.has(n.id)) continue;
      if (broadTypes.includes(edge.relationType) && !collected.has(n.id)) {
        collected.set(n.id, edge);
      }
      // Only PREQUEL/SEQUEL continue the chain — side stories don't recurse
      if (chainTypes.includes(edge.relationType)) {
        next.push(n.id);
      }
    }
    frontier = next;
    depth++;
    if (onProgress && collected.size) {
      try { onProgress(sortRelationsByDate(Array.from(collected.values()))); }
      catch (e) { /* a painting failure shouldn't abandon the walk */ }
    }
  }

  return sortRelationsByDate(Array.from(collected.values()));
}

// Card variant with a colored relation-type tag overlaid on the cover (no
// score — it overlapped). Its meta uses the same pills as the
// Recommendations row beside it, with the format's display label ("TV
// Short", not the enum "TV SHORT").
function renderRelationCard(edge) {
  const m = edge?.node;
  if (!m) return '';
  const relationLabel = capitalize(String(edge.relationType || 'Related').replace(/_/g, ' '));
  const pills = [];
  const fmt = FORMAT_OPTIONS.find(o => o.value === m.format)?.label;
  if (fmt) pills.push(`<span class="card-badge">${escapeHtml(fmt)}</span>`);
  if (m.episodes) pills.push(`<span class="card-badge">${safeId(m.episodes)} ep</span>`);
  const meta = !pills.length ? ''
    : isModern() ? `<div class="card-facts">${pills.join('').replaceAll(' class="card-badge"', '')}</div>`
    : `<div class="card-badges">${pills.join('')}</div>`;
  return `
    <div class="card" data-media-id="${safeId(m.id)}" onclick="openMedia(${safeId(m.id)})">
      <div class="card-image" style="background-color:${safeColor(m.coverImage?.color)};">
        ${coverImg(m.coverImage?.large)}
        <div class="relation-tag">${escapeHtml(relationLabel)}</div>
      </div>
      <div class="card-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>
      ${meta}
    </div>
  `;
}

// One role on the voice-actor screen: the character (who) on the left, the
// show's cover (where) on the right. A tap opens the show.
//
// Accepts both shapes AniList can hand back for "who did this person play":
//   characterMedia — edge.node is the MEDIA, edge.characters the cast
//   characters     — edge.node is the CHARACTER, edge.media the shows
// The app queries the first; tolerating the second means a change of
// endpoint can't silently empty this screen again.
function renderVACharCard(edge) {
  if (!edge) return '';
  let char, media, roleRaw;
  if (edge.characters || edge.characterRole) {
    media = edge.node;
    char = (edge.characters || [])[0];
    roleRaw = edge.characterRole;
  } else {
    char = edge.node;
    const list = edge.media || [];
    media = list.find(m => m?.type === 'ANIME') || list[0];
    roleRaw = edge.role;
  }
  if (!media || !safeId(media.id)) return '';

  const role = roleRaw ? capitalize(String(roleRaw)) : '';
  const mediaTitle = pickTitle(media.title) || 'Unknown';
  // A button (spans inside, the only content a button may hold), so the row
  // is reachable and announced as something to press.
  return `
    <button type="button" class="va-role-row btn-bare" data-media-id="${safeId(media.id)}" data-char-id="${safeId(char?.id) || ''}">
      <span class="va-role-char">${coverImg(char?.image?.large)}</span>
      <span class="va-role-info">
        <span class="va-role-name">${escapeHtml(char?.name?.userPreferred || mediaTitle)}</span>
        ${role ? `<span class="va-role-tag">${escapeHtml(role)}</span>` : ''}
        <span class="va-role-show">${escapeHtml(mediaTitle)}</span>
      </span>
      <span class="va-role-cover" style="background-color:${safeColor(media.coverImage?.color)};">${coverImg(media.coverImage?.large)}</span>
    </button>
  `;
}

// ---- Text from AniList as plain text ----
// AniList's synopses are HTML (<br>, <i>, &amp;, &#039;). Parsed by an inert
// document (DOMParser runs no scripts and loads nothing), read back as text,
// and only then escaped by the caller — escaping the raw string showed every
// entity literally ("Desc &amp; bold").
function htmlToText(html) {
  const src = String(html || '').replace(/<br\s*\/?>/gi, '\n');
  try {
    return new DOMParser().parseFromString(src, 'text/html').body.textContent || '';
  } catch (e) {
    return src.replace(/<[^>]+>/g, '');
  }
}

// ---- AniList markdown (activities and replies) ----
// What people write on AniList is markdown with AniList's own extensions:
// ~!spoiler!~, ~~~centred~~~, img220(url), youtube(id), webm(url), and some
// raw HTML (<br>, <a>, <img>). Shown raw it was noise — and the spoilers sat
// in plain view. This turns it into a small, safe subset: line breaks, links
// (http(s) only), images (https only), spoilers behind a tap, bold, italic,
// strikethrough and code. Everything else is shown as the text it is, escaped.
//
// opts.limit / opts.maxLines cut the TEXT before it is turned into markup, so
// a cut can't land inside an entity ("&am") or a tag; the result says whether
// it did, for a "Show more". opts.full: images inline (otherwise each one is
// a link, which keeps a feed card the size of a feed card).
function renderAniListText(raw, opts = {}) {
  let text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  let truncated = false;
  if (opts.limit) ({ text, truncated } = truncateMarkup(text, opts.limit, opts.maxLines));
  return { html: aniMarkdown(text, opts), truncated };
}

function truncateMarkup(text, limit, maxLines) {
  let cut = text;
  if (maxLines) {
    const lines = cut.split('\n');
    if (lines.length > maxLines) cut = lines.slice(0, maxLines).join('\n');
  }
  if (cut.length > limit) {
    cut = cut.slice(0, limit);
    // Back to the last word break, unless that throws most of it away.
    const sp = cut.search(/\s\S*$/);
    if (sp > limit * 0.6) cut = cut.slice(0, sp);
  }
  if (cut.length >= text.length) return { text, truncated: false };
  // Never end inside a spoiler — what's left of it would show in plain view —
  // nor inside an embed, a link or a tag whose closing half was cut off.
  const open = cut.lastIndexOf('~!');
  if (open > cut.lastIndexOf('!~')) cut = cut.slice(0, open);
  const partial = /(?:img\d*%?|youtube|webm)\([^)]*$|\[[^\]\n]*\]\([^)]*$|<[^>]*$/i.exec(cut);
  if (partial) cut = cut.slice(0, partial.index);
  return { text: cut.replace(/\s+$/, '') + '…', truncated: true };
}

const MD_LINK_ATTRS = 'target="_blank" rel="noopener noreferrer"';
function mdLink(href, label) {
  const url = safeHref(href);
  return url ? `<a class="md-link" href="${escapeHtml(url)}" ${MD_LINK_ATTRS}>${label}</a>` : label;
}

function aniMarkdown(text, opts) {
  // Constructs come out first and wait as placeholders (\u0000n\u0000), so
  // the escaping and inline formatting below can't reach into them.
  const tokens = [];
  const put = (html) => `\u0000${tokens.push(html) - 1}\u0000`;
  let s = String(text)
    .replace(/\u0000/g, '')
    // The raw HTML AniList accepts, turned into the markdown it means.
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<a\s[^>]*?href\s*=\s*["']?([^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)')
    .replace(/<img\s[^>]*?src\s*=\s*["']?([^"'\s>]+)["']?[^>]*>/gi, 'img($1)')
    .replace(/<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/gi, '');

  s = s.replace(/~!([\s\S]*?)!~/g, (_, inner) => put(
    `<span class="md-spoiler"><button type="button" class="md-spoiler-btn" aria-expanded="false">Spoiler — tap to show</button>`
    + `<span class="md-spoiler-body" hidden>${aniMarkdown(inner.trim(), opts)}</span></span>`));
  s = s.replace(/`([^`\n]+)`/g, (_, code) => put(`<code>${escapeHtml(code)}</code>`));
  s = s.replace(/img\d*%?\(\s*([^)\s]+)\s*\)/gi, (_, u) => {
    const src = safeImageUrl(u);
    if (!src) return '';
    return put(opts.full
      ? `<img class="md-img" src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">`
      : mdLink(src, '[image]'));
  });
  s = s.replace(/youtube\(\s*([^)\s]+)\s*\)/gi, (_, v) => {
    const href = /^[\w-]{6,20}$/.test(v) ? `https://www.youtube.com/watch?v=${v}` : v;
    return safeHref(href) ? put(mdLink(href, '[YouTube video]')) : '';
  });
  s = s.replace(/webm\(\s*([^)\s]+)\s*\)/gi, (_, u) => (safeHref(u) ? put(mdLink(u, '[video]')) : ''));
  s = s.replace(/\[([^\]\n]+)\]\(\s*([^)\s]+)\s*\)/g, (_, label, href) => put(mdLink(href, escapeHtml(label))));
  s = s.replace(/https?:\/\/[^\s<>"'\u0000]+/gi, (url) => {
    const trail = /[.,!?;:)\]]+$/.exec(url)?.[0] || '';
    const bare = trail ? url.slice(0, -trail.length) : url;
    const label = bare.length > 48 ? bare.slice(0, 45) + '…' : bare;
    return put(mdLink(bare, escapeHtml(label))) + trail;
  });

  s = escapeHtml(s)
    .replace(/~~~([\s\S]*?)~~~/g, '$1')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
    .replace(/(__|\*\*)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>')
    .replace(/(^|[^\w*])([_*])(?=[^\s_*])([^\n]*?[^\s_*])\2(?![\w*])/g, '$1<em>$3</em>')
    .replace(/^#{1,6}\s+(.+)$/gm, '<strong>$1</strong>')
    .replace(/^&gt;\s?/gm, '')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  // Placeholders can hold placeholders (an image inside a link).
  for (let i = 0; i < 4 && s.includes('\u0000'); i++) {
    s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => tokens[n] ?? '');
  }
  return s;
}


// Where an entry stands — shared by every row and card style, which used to
// each work this out for themselves.
//
// "Behind" is only a thing for a show you're watching. On Planning, Paused or
// Dropped, "8 behind" in the alert colour reads as a nag about a show you
// chose not to watch — and Grid already hid progress for Planning, so the
// styles disagreed. An entry with no status (a bare schedule row) keeps the
// arithmetic; nothing draws it there.
const WATCHING_STATUSES = ['CURRENT', 'REPEATING'];
function entryProgress(entry) {
  const m = entry.media;
  const progress = entry.progress || 0;
  const total = m.episodes || 0;
  const aired = airedCount(m);
  const watching = !entry.status || WATCHING_STATUSES.includes(entry.status);
  const behind = watching ? Math.max(0, aired - progress) : 0;
  const denom = total > 0 ? total : Math.max(aired, progress, 12);
  const pct = (n) => Math.max(0, Math.min(100, (n / denom) * 100));
  const nx = m.nextAiringEpisode;
  return {
    progress, total, aired, behind,
    progressPct: pct(progress),
    airedPct: pct(aired),
    next: nx && nx.timeUntilAiring > 0 ? nx : null,
  };
}

// The one unit that matters, for a number set large: "3d", "9h", "40m".
function formatShortHM(seconds) {
  if (!seconds || seconds <= 0) return 'soon';
  if (seconds >= 86400) return `${Math.floor(seconds / 86400)}d`;
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.max(1, Math.floor(seconds / 60))}m`;
}

// Progress ring for the Ring style. A fixed viewBox scaled by CSS, so one
// drawing serves every density. Two arcs: what's aired (dim) and what you've
// watched (bright), so the gap between them is the episodes waiting for you.
function progressRing(p) {
  const r = 20, c = 2 * Math.PI * r;
  const arc = (pct, cls) => pct > 0
    ? `<circle class="${cls}" cx="26" cy="26" r="${r}" stroke-dasharray="${(c * pct / 100).toFixed(2)} ${c.toFixed(2)}"/>`
    : '';
  return `<svg class="lr-ring-svg" viewBox="0 0 52 52" aria-hidden="true">
    <circle class="lr-ring-track" cx="26" cy="26" r="${r}"/>
    ${arc(p.airedPct, 'lr-ring-aired')}${arc(p.progressPct, 'lr-ring-watched')}</svg>`;
}

// Two modes, one component. The full row is what My List shows: progress bar,
// how far behind you are, and the swipe targets behind it. `bare` drops all
// three, which is what a schedule row for a show you AREN'T tracking needs —
// there's no progress to draw, "11 behind" is meaningless for something you
// never started, and offering +1 on an entry that doesn't exist would be a
// lie. Growing a second row component for that would have put two slightly
// different row geometries next to each other in the same list.
//
// `opts` is defended against being a number because the common call is
// `entries.map(renderListEntryRow)`, which would hand the array index in.
//
// `opts.style` picks one of My List's layouts (cards, ring, editorial); left
// out, the row is classic — which is what the schedule and other users' lists
// always get. Every style keeps the same outer structure (wrap, swipe targets,
// .list-row, cover), so swipe-to-+1 and the in-place repaint after a write work
// in all of them unchanged; only what's inside the row differs.
//
// Someone else's list (`opts.readonly`) draws the same row in the same style,
// but without the swipe targets — their progress isn't yours to change — and
// with their score labelled by `opts.scoreBy` (their name) rather than "you".
//
// `opts.showStatus` (the All list) names each row's list: there a Completed
// row and a Watching one otherwise look exactly alike.
//
// Every row opens its show, so `.list-row` is a button to assistive tech and
// the keyboard (Enter/Space open it, see the delegated handler in app.js).
// The swipe targets behind it are decoration — the arrow keys do ±1.
function renderListEntryRow(entry, opts) {
  const m = entry.media;
  if (!m) return '';
  const o = (opts && typeof opts === 'object') ? opts : {};
  const style = o.style && o.style !== 'classic' ? o.style : null;
  if (style) return renderStyledRow(entry, style, o);
  if (isModern()) return renderModernRow(entry, o);
  const bare = o.bare === true;
  const swipe = !bare && !o.readonly;
  const scoreBy = escapeHtml(o.scoreBy || 'you');
  const { progress, total, aired, behind, progressPct, airedPct } = entryProgress(entry);

  // TWO meta lines, not one.
  //
  // One nowrap line had to carry progress, both scores, the countdown and the
  // "behind" count — five items. Measured on every phone size from 360px up,
  // it overflowed on all of them, and because "behind" was last it was always
  // the part the ellipsis ate. That is exactly backwards: it's the only item
  // on the line you can act on.
  //
  // So: the line you act on, then the line you read. Primary holds where you
  // are and how far back that leaves you; secondary holds the scores and
  // what's next. Each is still a single nowrap line, which keeps the row a
  // fixed height.
  const sep = '<span class="sep">·</span>';
  const primary = [];
  const secondary = [];

  // Airing time, on a schedule row. First, because it's what that row is
  // sorted and grouped by.
  if (o.lead) primary.push(o.lead);
  // Which episode is airing. Supplied by the schedule, where the countdown
  // on the second line would just restate the time at the front of this one.
  if (o.episode) primary.push(`Ep ${o.episode}`);
  // Progress leads a My List row, but on a schedule row the time and the
  // episode already own the primary line and a fourth item overflowed it at
  // 360px — measured. There it drops to the second line, which is the right
  // reading anyway: the schedule's primary line is the EVENT, and how far
  // through the show you are is context for it.
  if (!bare) {
    (o.episode ? secondary : primary).push(`<strong>${progress}</strong>/${total || '?'}`);
  }
  if (!bare && behind > 0) primary.push(`<span class="behind">${behind} behind</span>`);
  const tag = statusTag(entry, o);
  if (tag) primary.unshift(tag);

  if (m.averageScore) {
    secondary.push(`<span class="row-score-community">★ ${(m.averageScore / 10).toFixed(1)}</span>`);
  }
  // The user's own score (only if they've rated it) — tinted in the accent color
  if (entry.score > 0) {
    secondary.push(`<span class="row-score-user">★ ${entry.score} ${scoreBy}</span>`);
  }
  if (!o.episode && m.nextAiringEpisode && m.nextAiringEpisode.timeUntilAiring > 0) {
    secondary.push(`Ep ${m.nextAiringEpisode.episode} in ${formatHM(m.nextAiringEpisode.timeUntilAiring)}`);
  }
  const metaLines = [
    primary.length ? `<div class="list-row-meta">${primary.join(' ' + sep + ' ')}</div>` : '',
    secondary.length ? `<div class="list-row-meta list-row-meta-sub">${secondary.join(' ' + sep + ' ')}</div>` : '',
  ].join('');

  // A My List row (any opts.style, classic included) carries its cover colour
  // for the Cover Colours tint. Without it --tint is undefined, which makes
  // the whole --row-accent declaration invalid — Classic + Cover Colours
  // rendered with no tint at all. Schedule and other-user rows pass no style
  // and are left exactly as they were.
  const tintAttr = o.style ? ` style="--tint:${safeTint(m.coverImage?.color)}"` : '';
  return `
    <div class="list-row-wrap" data-media-id="${safeId(m.id)}"${tintAttr}>
      ${swipe ? SWIPE_TARGETS : ''}
      <div class="list-row" ${rowButtonAttrs(swipe)}>
        <div class="list-row-cover" style="background-color:${safeColor(m.coverImage?.color)};">${coverImg(m.coverImage?.large)}</div>
        <div class="list-row-body">
          <div class="list-row-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>
          ${bare ? '' : `<div class="list-row-bar">
            ${aired > 0 ? `<div class="list-row-bar-aired" style="width:${airedPct}%"></div>` : ''}
            ${progress > 0 ? `<div class="list-row-bar-watched" style="width:${progressPct}%"></div>` : ''}
          </div>`}
          ${metaLines}
        </div>
      </div>
    </div>
  `;
}

// Modern's row, for My List's Classic style, the schedule and a friend's list.
// Top to bottom: the title, what's happening now (behind, next episode, airing
// time), the scores, and progress along the foot. Pieces are set apart by
// space rather than dots, and only your own score has a star, so the two
// numbers can't be mistaken for each other.
//
// On your own list a show with an episode waiting also carries a visible +1.
// Swiping still works, but nothing on the row ever said so. Once you're caught
// up a tick stands in the same place: if the button simply vanished, the
// second tap of a quick double would land on the row and open the show.
function renderModernRow(entry, o) {
  const m = entry.media;
  const bare = o.bare === true;
  const swipe = !bare && !o.readonly;
  const p = entryProgress(entry);
  const line = (cls, bits) => bits.length ? `<div class="list-row-meta ${cls}">${bits.join('')}</div>` : '';

  const now = [];
  const tag = statusTag(entry, o);
  if (tag) now.push(tag);
  if (o.lead) now.push(o.lead);
  if (o.episode) now.push(`<span>Ep ${safeId(o.episode)}</span>`);
  if (!bare && p.behind > 0) now.push(`<span class="behind">${p.behind} behind</span>`);
  if (!o.episode && p.next) now.push(`<span>Ep ${safeId(p.next.episode)} in ${formatHM(p.next.timeUntilAiring)}</span>`);

  const scores = [];
  if (entry.score > 0) scores.push(`<span class="row-score-user">★ ${escapeHtml(String(entry.score))} ${escapeHtml(o.scoreBy || 'you')}</span>`);
  if (m.averageScore) scores.push(`<span class="row-score-community">${(m.averageScore / 10).toFixed(1)} average</span>`);

  let plus = '';
  if (swipe && !o.episode && WATCHING_STATUSES.includes(entry.status)) {
    plus = p.behind > 0
      ? `<button type="button" class="row-plus" aria-label="Mark episode ${p.progress + 1} watched"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>`
      : '<span class="row-plus is-done" aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></span>';
  }
  const tintAttr = o.style ? ` style="--tint:${safeTint(m.coverImage?.color)}"` : '';
  return `
    <div class="list-row-wrap" data-media-id="${safeId(m.id)}"${tintAttr}>
      ${swipe ? SWIPE_TARGETS : ''}
      <div class="list-row" ${rowButtonAttrs(swipe)}>
        <div class="list-row-cover" style="background-color:${safeColor(m.coverImage?.color)};">${coverImg(m.coverImage?.large)}</div>
        <div class="list-row-body">
          <div class="list-row-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>
          ${line('row-now', now)}
          ${line('row-scores', scores)}
          ${bare ? '' : `<div class="row-foot">
            <div class="list-row-bar">
              ${p.aired > 0 ? `<div class="list-row-bar-aired" style="width:${p.airedPct}%"></div>` : ''}
              ${p.progress > 0 ? `<div class="list-row-bar-watched" style="width:${p.progressPct}%"></div>` : ''}
            </div>
            <span class="row-count"><strong>${p.progress}</strong> / ${p.total || '?'}</span>
          </div>`}
        </div>
        ${plus}
      </div>
    </div>
  `;
}

// The −1/+1 panels a swipe uncovers. Hidden from assistive tech: they're
// what a drag reveals, not controls — the row's arrow keys are.
const SWIPE_TARGETS = `<div class="list-row-action list-row-action-sub" aria-hidden="true">−1</div>
      <div class="list-row-action list-row-action-add" aria-hidden="true">+1</div>`;

function rowButtonAttrs(swipe) {
  return `role="button" tabindex="0"${swipe ? ' aria-keyshortcuts="ArrowRight ArrowLeft"' : ''}`;
}

// Which list an entry is on, for the All view (opts.showStatus).
function statusTag(entry, o) {
  const label = o && o.showStatus ? LIST_STATUS_BADGES[entry.status] : '';
  return label ? `<span class="lr-status">${label}</span>` : '';
}

// A cover colour, but only if it's actually a hex colour. It's written into a
// style attribute, and escaping stops a quote but not a ';' — so anything else
// from the API could append declarations of its own. Falls back to the theme
// accent.
function safeTint(c) {
  return safeColor(c, 'var(--accent)');
}

// The outer shell every My List row shares, whatever its style. --tint is the
// show's own cover colour; it only shows when Cover colours is switched on,
// but it rides on every row so turning it on doesn't need a re-render.
function styledRowShell(m, inner, rowClass, readonly) {
  return `
    <div class="list-row-wrap" data-media-id="${safeId(m.id)}" style="--tint:${safeTint(m.coverImage?.color)}">
      ${readonly ? '' : SWIPE_TARGETS}
      <div class="list-row${rowClass ? ' ' + rowClass : ''}" ${rowButtonAttrs(!readonly)}>
        <div class="list-row-cover" style="background-color:${safeColor(m.coverImage?.color)};">${coverImg(m.coverImage?.large)}</div>
        ${inner}
      </div>
    </div>
  `;
}

function renderStyledRow(entry, style, o = {}) {
  const m = entry.media;
  const ro = !!o.readonly;
  const scoreBy = escapeHtml(o.scoreBy || 'you');
  const p = entryProgress(entry);
  const title = `<div class="list-row-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>`;
  const total = p.total || '?';
  const score = m.averageScore ? `★ ${(m.averageScore / 10).toFixed(1)}` : '';
  const sep = ' <span class="sep">·</span> ';

  if (style === 'cards') {
    // The art runs the full height of the card, the "N new" pill takes the
    // right end of the title line, and progress becomes a hairline along the
    // card's foot.
    // Your score before the community's, and labelled: on one ellipsised line
    // the last item is the one cut, and at 360px that was yours — while with
    // Cover Colours the two stars were the same colour and indistinguishable.
    const meta = [`<span><strong>${p.progress}</strong>/${total} eps</span>`];
    const tag = statusTag(entry, o);
    if (tag) meta.unshift(tag);
    if (entry.score > 0) meta.push(`<span class="row-score-user">★ ${entry.score} ${scoreBy}</span>`);
    if (score) meta.push(`<span class="row-score-community">${score}</span>`);
    return styledRowShell(m, `
      <div class="list-row-body">
        <div class="lr-head">${title}${p.behind ? `<span class="lr-pill">${p.behind} new</span>` : ''}</div>
        <div class="list-row-meta">${meta.join(sep)}</div>
        ${p.next ? `<div class="list-row-meta list-row-meta-sub">Ep ${p.next.episode} airs in ${formatHM(p.next.timeUntilAiring)}</div>` : ''}
      </div>
      <div class="lr-edge">
        ${p.aired ? `<i class="lr-edge-aired" style="width:${p.airedPct}%"></i>` : ''}
        ${p.progress ? `<i class="lr-edge-watched" style="width:${p.progressPct}%"></i>` : ''}
      </div>`, '', ro);
  }

  if (style === 'ring') {
    // The ring replaces the bar and takes the empty right-hand side; the
    // body keeps the scores and what airs next.
    const scores = [];
    const tag = statusTag(entry, o);
    if (tag) scores.push(tag);
    if (score) scores.push(`<span class="row-score-community">${score}</span>`);
    if (entry.score > 0) scores.push(`<span class="row-score-user">★ ${entry.score} ${scoreBy}</span>`);
    const note = p.behind
      ? `<div class="lr-note behind">${p.behind} behind</div>`
      : `<div class="lr-note">${entry.status === 'COMPLETED' ? 'complete' : 'up to date'}</div>`;
    return styledRowShell(m, `
      <div class="list-row-body">
        ${title}
        ${scores.length ? `<div class="list-row-meta">${scores.join(sep)}</div>` : ''}
        ${p.next ? `<div class="list-row-meta list-row-meta-sub">Ep ${p.next.episode} in ${formatHM(p.next.timeUntilAiring)}</div>` : ''}
      </div>
      <div class="lr-aside">
        <div class="lr-ring">${progressRing(p)}
          <div class="lr-ring-n"><strong${p.progress >= 1000 ? ' class="long"' : ''}>${p.progress}</strong><span>/${total}</span></div>
        </div>
        ${note}
      </div>`, '', ro);
  }

  // editorial — the number that matters, set large: how many you can watch
  // right now. Caught up, it's when the next one lands; finished, a tick.
  const big = p.behind
    ? `<strong>${p.behind}</strong><span>to watch</span>`
    : p.next
      ? `<strong class="dim">${formatShortHM(p.next.timeUntilAiring)}</strong><span>next ep</span>`
      : `<strong class="dim">✓</strong><span>${entry.status === 'COMPLETED' ? 'done' : 'up to date'}</span>`;
  const meta = [`Ep ${p.progress} of ${total}`];
  const tag = statusTag(entry, o);
  if (tag) meta.unshift(tag);
  if (entry.score > 0) meta.push(`<span class="row-score-user">★ ${entry.score} ${scoreBy}</span>`);
  if (score) meta.push(`<span class="row-score-community">${score}</span>`);
  return styledRowShell(m, `
    <div class="list-row-body">
      ${title}
      <div class="list-row-bar">
        ${p.aired ? `<div class="list-row-bar-aired" style="width:${p.airedPct}%"></div>` : ''}
        ${p.progress ? `<div class="list-row-bar-watched" style="width:${p.progressPct}%"></div>` : ''}
      </div>
      <div class="list-row-meta lr-caps">${meta.join(sep)}</div>
    </div>
    <div class="lr-aside lr-big">${big}</div>`, p.behind ? 'is-behind' : '', ro);
}

// ============ MY LIST GRID CARD ============
// My List as posters. A .card like every other grid in the app, so it gets the
// density-driven sizing, the cover corner and shadow, and content-visibility
// for free; what changes is what's ON it. A browse card's community-score
// overlay becomes where you are — progress as a fraction and a bar along the
// foot of the art — and "N behind" goes under the title. That's the reason to
// look at your own list rather than a browse grid.
//
// No swipe here: a poster has nowhere to put one. Tapping opens the detail
// page, where the list controls are. A button to the keyboard and to assistive
// tech, like a row (Enter/Space: the delegated handler in app.js).
function renderListCard(entry, opts) {
  const m = entry?.media;
  if (!m) return '';
  const p = entryProgress(entry);
  const total = p.total || '?';
  const tint = safeTint(m.coverImage?.color);
  const art = (inner) => `<div class="card-image" style="background-color:${safeColor(m.coverImage?.color)};">${coverImg(m.coverImage?.large, m.coverImage?.extraLarge)}${inner}</div>`;
  const title = `<div class="card-title">${escapeHtml(pickTitle(m.title) || 'Unknown')}</div>`;
  const open = (inner) => `
    <div class="card list-card" data-media-id="${safeId(m.id)}" style="--tint:${tint}" role="button" tabindex="0" onclick="openMedia(${safeId(m.id)})">${inner}</div>`;

  // One design: Grid is its own List Style, not a grid version of each row
  // style. A Planning card at 0/12 with an empty bar says nothing a Planning
  // list doesn't already say, so progress shows once you've started, or while
  // it's something you're actively watching.
  const showProgress = p.progress > 0 || entry.status === 'CURRENT' || entry.status === 'REPEATING';
  return open(`${art(showProgress ? `<div class="card-progress">
          <span class="card-progress-n">${p.progress}/${total}</span>
          <span class="card-progress-track"><i style="width:${p.progressPct.toFixed(1)}%"></i></span>
        </div>` : '')}
      ${title}${isModern() ? listCardSubLine(entry, p) : p.behind > 0 ? `<div class="card-behind">${p.behind} behind</div>` : ''}${
        opts && opts.showStatus && LIST_STATUS_BADGES[entry.status]
          ? `<div class="card-status">${LIST_STATUS_BADGES[entry.status]}</div>` : ''}`);
}

// Modern's line under a My List grid card: where you stand, then the
// score, so every card carries the same two lines instead of some ending at
// the title. Behind beats everything; otherwise the next episode, or that
// you're caught up / finished.
function listCardSubLine(entry, p) {
  const m = entry.media;
  let where = '';
  if (p.behind > 0) where = `<span class="card-behind">${p.behind} behind</span>`;
  else if (p.next) where = `<span>Ep ${safeId(p.next.episode)} in ${formatShortHM(p.next.timeUntilAiring)}</span>`;
  else if (entry.status === 'COMPLETED') where = '<span>Finished</span>';
  else if (WATCHING_STATUSES.includes(entry.status)) where = '<span>Caught up</span>';
  const mine = entry.score > 0 ? entry.score : null;
  const avg = m.averageScore ? (m.averageScore / 10).toFixed(1) : null;
  const score = mine != null ? `<span class="card-sub-score is-you">★ ${escapeHtml(String(mine))}</span>`
    : avg ? `<span class="card-sub-score">★ ${avg}</span>` : '';
  return where || score ? `<div class="card-sub">${where}${score}</div>` : '';
}

// ============ PROFILE STATISTICS ============
// Every graphic here is divs sized with a percentage width or height. A chart
// library would be the largest single thing in the app's payload and it would
// buy one screen, so the three shapes this needs — a stacked bar, a ten-column
// histogram and a list of bars — are drawn by hand.

function statTile(value, label) {
  return `
    <div class="stat-tile">
      <div class="stat-tile-value">${escapeHtml(String(value))}</div>
      <div class="stat-tile-label">${escapeHtml(label)}</div>
    </div>`;
}

// Status split. Ordered to match LIST_STATUS_OPTIONS so the segments come in
// the same sequence as the status picker on Home, rather than in whatever
// order reads best in isolation.
function renderStatStack(statuses) {
  const order = LIST_STATUS_OPTIONS.filter(o => o.value !== 'ALL').map(o => o.value);
  const rows = order
    .map(st => ({ st, count: (statuses || []).find(s => s.status === st)?.count || 0 }))
    .filter(r => r.count > 0);
  const total = rows.reduce((n, r) => n + r.count, 0);
  if (!total) return '';
  return `
    <div class="stat-block">
      <span class="field-label">Status</span>
      <div class="stat-stack">
        ${rows.map(r => `<div class="stat-seg" data-status="${r.st}" style="width:${(r.count / total * 100).toFixed(2)}%"></div>`).join('')}
      </div>
      <div class="stat-legend">
        ${rows.map(r => `
          <div class="stat-legend-row">
            <i class="stat-dot" data-status="${r.st}"></i>
            <span>${escapeHtml(listStatusLabel(r.st))}</span>
            <strong>${formatNum(r.count)}</strong>
          </div>`).join('')}
      </div>
    </div>`;
}

// Score distribution, drawn on the account's own scale. AniList reports each
// score in the format the account rates in (mediaListOptions.scoreFormat), so
// a 5-star 4 is not a 10-point 4: treating every value up to 10 as ten-point
// put a 5-star user's favourites mid-chart and a 100-point 10 next to the 95s.
// Stars and smileys get their own five and three columns; the 100-point and
// decimal scales fold into ten. Without a known format (an older cached
// response) anything over 10 is read as 100-point, which is all it can tell.
//
// Not tappable, unlike the bars below it. "The 23 titles you rated 8" would
// need a score-filtered list view, which the app doesn't have — so the columns
// are drawn as what they are rather than as buttons that lead somewhere vague.
const SCORE_SCALES = {
  POINT_5: { n: 5, bucket: (r) => Math.round(r), axis: ['1★', '3★', '5★'], mid: 3, name: (i) => `${i} star${i === 1 ? '' : 's'}` },
  POINT_3: { n: 3, bucket: (r) => Math.round(r), axis: ['Disliked', 'Mixed', 'Liked'], mid: 2, name: (i) => ['disliked', 'mixed', 'liked'][i - 1] },
  POINT_100: { n: 10, bucket: (r) => Math.round(r / 10) },
  POINT_10_DECIMAL: { n: 10, bucket: (r) => Math.round(r > 10 ? r / 10 : r) },
  POINT_10: { n: 10, bucket: (r) => Math.round(r) },
};
const SCORE_SCALE_DEFAULT = { n: 10, bucket: (r) => Math.round(r > 10 ? r / 10 : r), axis: ['1', '5', '10'], mid: 5, name: (i) => String(i) };

function renderStatHist(scores, label = 'Your scores', format) {
  const scale = { ...SCORE_SCALE_DEFAULT, ...SCORE_SCALES[format] };
  const buckets = Array(scale.n).fill(0);
  (scores || []).forEach((s) => {
    const raw = Number(s?.score);
    if (!Number.isFinite(raw) || raw <= 0) return;
    const i = Math.min(scale.n, Math.max(1, scale.bucket(raw)));
    buckets[i - 1] += s.count || 0;
  });
  const max = Math.max(...buckets);
  if (!max) return '';
  return `
    <div class="stat-block">
      <span class="field-label">${escapeHtml(label)}</span>
      <div class="stat-hist">
        ${buckets.map((n, i) => `
          <div class="stat-hist-col" role="img" aria-label="${n} rated ${escapeHtml(scale.name(i + 1))}">
            <span class="stat-hist-bar" style="height:${(n / max * 100).toFixed(1)}%"></span>
          </div>`).join('')}
      </div>
      <div class="stat-hist-axis" aria-hidden="true" style="--hist-n:${scale.n};--hist-mid:${scale.mid}">${scale.axis.map(a => `<span>${escapeHtml(a)}</span>`).join('')}</div>
    </div>`;
}

// A list of labelled bars — genres, formats, release years. `kind` names what
// a row links to; a row with no kind renders as a plain, non-tappable bar
// rather than pretending to be a button.
function renderStatBars(label, rows, kind) {
  const top = (rows || [])
    .filter(r => r && r.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);
  if (!top.length) return '';
  const max = top[0].count;
  return `
    <div class="stat-block">
      <span class="field-label">${escapeHtml(label)}</span>
      <div class="stat-bars">
        ${top.map(r => `
          <button class="stat-bar-row" type="button"
                  ${kind ? `data-stat-kind="${kind}" data-stat-value="${escapeHtml(String(r.name))}"` : 'disabled'}>
            <span class="stat-bar-name">${escapeHtml(String(r.name))}</span>
            <span class="stat-bar-track"><span class="stat-bar-fill" style="width:${(r.count / max * 100).toFixed(1)}%"></span></span>
            <span class="stat-bar-count">${formatNum(r.count)}</span>
          </button>`).join('')}
      </div>
    </div>`;
}

// Matches the shape of the real block (tiles, then three graphics) so the
// card doesn't change height when the data lands.
function statsSkeleton() {
  return `
    <div class="stat-tiles">
      ${Array(3).fill(`<div class="stat-tile">
        <div class="skeleton skel-stat skel-stat-value"></div>
        <div class="skeleton skel-stat skel-stat-label"></div>
      </div>`).join('')}
    </div>
    <div class="stat-block">
      <div class="skeleton skel-stat skel-stat-heading"></div>
      <div class="skeleton skel-stat skel-stat-stack"></div>
    </div>
    <div class="stat-block">
      <div class="skeleton skel-stat skel-stat-heading"></div>
      <div class="skeleton skel-stat skel-stat-chart"></div>
    </div>`;
}
