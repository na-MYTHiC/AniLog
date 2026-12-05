// AniLog — AniList GraphQL client and auth helpers.
// All network IO routes through `anilist()`. Designed to survive a flaky
// connection: timeouts, retries with backoff, in-flight de-duplication,
// rate-limit handling, and stale-cache fallback when nothing else works.

// How long a cached response is considered fresh (network skipped). After
// this we still keep the entry — if the network later fails, we'll serve
// the stale copy rather than nothing. Stale-while-revalidate below means a
// long TTL still shows the latest data on the NEXT paint (background
// refresh fires as soon as the user opens the app), so we err on the long
// side to keep the UI snappy.
const CACHE_TTL_MS = 15 * 60 * 1000;
// Hard request timeout — AniList sometimes just hangs. Per attempt, and the
// first one is shorter: three 12s attempts plus backoff meant a dead
// connection showed nothing for 42 seconds, which reads as the app being
// broken rather than the network being down. A short first attempt catches
// the common "this one request is wedged" case quickly, and the later, longer
// ones still give a genuinely slow AniList room to answer.
const REQUEST_TIMEOUTS_MS = [7000, 10000, 12000];
// Per-key fresh-until timestamps. cache[key] stays raw data so existing
// consumers that read `cache[key]` directly aren't broken.
const cacheExpires = new Map();
// query+vars key -> in-flight Promise, so two simultaneous calls share one fetch
const inflight = new Map();

// ============ PERSISTENT CACHE ============
// Survives PWA cold-starts so the user sees content instantly the next time
// they open the app. Capped so we never run out of localStorage quota.
const PERSIST_KEY = 'anilog-cache-v1';
const PERSIST_CAP = 120; // most recently used keys are persisted

// Is this response body worth keeping? Only a real object with at least one
// top-level field that isn't null. `{ data: null }` and `{ Page: null }` are
// what AniList sends alongside an error, and storing either as "the answer"
// is how one failed request used to blank a season or a search for good: the
// null came back as a fresh cache hit for 15 minutes, was persisted across
// relaunches, and a Retry tap returned it again without touching the network.
// A function declaration so hydrateCache below can call it at load time.
function isUsableData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const values = Object.values(data);
  return values.length > 0 && values.some((v) => v !== null && v !== undefined);
}

// Pull what we cached last session into memory at boot
(function hydrateCache() {
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    let dropped = 0;
    Object.keys(parsed).forEach((k) => {
      const entry = parsed[k];
      // A persisted failure (written by v5.08 and earlier, which cached
      // whatever came back) is dropped here rather than served, so an install
      // that already has a poisoned season heals on its next launch without
      // the user doing anything.
      if (!entry || !isUsableData(entry.data)) { dropped += 1; delete parsed[k]; return; }
      cache[k] = entry.data;
      cacheExpires.set(k, entry.exp || 0);
    });
    // Rewrite the cleaned copy straight away. Not via schedulePersist: its
    // timer is a `let` declared further down, still in its TDZ at this point.
    if (dropped) localStorage.setItem(PERSIST_KEY, JSON.stringify(parsed));
  } catch (e) { /* corrupt cache — ignore, will rebuild */ }
})();

// Debounced write of the in-memory cache to localStorage. We don't write on
// every successful fetch (that'd thrash the disk) — instead schedule a
// single write 1s after the last update, capped to PERSIST_CAP most recent
// entries by expiry time.
let persistTimer = null;
function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    // Never persist a failure, however it got into memory.
    const keys = Object.keys(cache).filter((k) => isUsableData(cache[k]));
    // Sort by expiry desc (most recently set first), keep top PERSIST_CAP
    keys.sort((a, b) => (cacheExpires.get(b) || 0) - (cacheExpires.get(a) || 0));
    let budget = Math.min(keys.length, PERSIST_CAP);

    // Shrink and retry rather than giving up on the first quota error. Detail
    // responses are large (full synopsis + relations + recommendations), so a
    // handful of them can push a PERSIST_CAP-sized write past the ~5MB quota.
    // The old code dropped the ENTIRE persistent cache in that case, so the
    // next cold start had nothing to show instantly — a cliff, when halving
    // the budget would have kept most of the benefit.
    while (budget > 0) {
      try {
        const slim = {};
        for (let i = 0; i < budget; i++) {
          const k = keys[i];
          slim[k] = { data: cache[k], exp: cacheExpires.get(k) || 0 };
        }
        localStorage.setItem(PERSIST_KEY, JSON.stringify(slim));
        return;
      } catch (e) {
        budget = Math.floor(budget / 2);
      }
    }

    // Even one entry wouldn't fit (or localStorage is unavailable entirely) —
    // only now clear, so a stale oversized blob isn't left behind.
    try { localStorage.removeItem(PERSIST_KEY); } catch (_) {}
  }, 1000);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ============ OFFLINE WRITE QUEUE ============
// Reads have worked offline for a while (persistent cache); writes did not —
// a failed mutation just reverted and the change was gone. Anything routed
// through mutateList() is instead persisted and replayed once we're back.
//
// This is only safe because every queued mutation is a SET, not a delta:
// SaveMediaListEntry(progress: 7) and DeleteMediaListEntry are both fine to
// replay even if the original actually landed. Non-idempotent mutations —
// ToggleLikeV2 especially, where a replay would flip the like back off —
// deliberately do NOT use this path.
const PENDING_KEY = 'anilog-pending-writes';
const PENDING_MAX = 50;
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let pendingWrites = [];
let flushing = false;

(function loadPendingWrites() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    const cutoff = Date.now() - PENDING_TTL_MS;
    pendingWrites = Array.isArray(raw) ? raw.filter((w) => w && w.ts > cutoff) : [];
  } catch (e) { pendingWrites = []; }
})();

function savePendingWrites() {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify(pendingWrites));
  } catch (e) { /* quota — the in-memory queue still works this session */ }
}

function enqueueWrite(query, variables) {
  pendingWrites.push({ query, variables, ts: Date.now() });
  // Oldest-first eviction. Hitting this means something is badly wrong, but
  // an unbounded queue in localStorage would be worse.
  if (pendingWrites.length > PENDING_MAX) pendingWrites = pendingWrites.slice(-PENDING_MAX);
  savePendingWrites();
  updatePendingUI();
}

// Replays in order and stops at the first failure, so a later edit can never
// overwrite an earlier one that hasn't landed yet.
async function flushPendingWrites() {
  if (flushing || !pendingWrites.length || !state.accessToken) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  flushing = true;
  const startCount = pendingWrites.length;
  try {
    while (pendingWrites.length) {
      const next = pendingWrites[0];
      const meta = {};
      const data = await anilist(next.query, next.variables, { meta });
      // A write AniList REJECTED (a validation error, a show that no longer
      // exists) will be rejected on every replay too. Left at the head of the
      // queue it would block every later edit forever, so it's dropped; only a
      // failure that might pass next time (network, 5xx, rate limit) stops the
      // replay.
      if (!data && !isPermanentFailure(meta.kind)) break;
      pendingWrites.shift();
      savePendingWrites();
    }
  } finally {
    flushing = false;
    updatePendingUI();
    const synced = startCount - pendingWrites.length;
    if (synced > 0 && typeof showToast === 'function') {
      showToast(`Synced ${synced} offline ${synced === 1 ? 'change' : 'changes'}`);
      if (typeof loadMyList === 'function' && state.user) loadMyList();
    }
  }
}

// Runs an idempotent list mutation, queueing it if the server can't be
// reached. Returns { data, queued } — a queued write should be treated as
// provisionally successful so the optimistic UI stands.
async function mutateList(query, variables) {
  // __-prefixed keys are ours, for the cache patch below — GraphQL would
  // reject an undeclared variable, so they never leave the client.
  const wire = {};
  Object.keys(variables || {}).forEach((k) => { if (!k.startsWith('__')) wire[k] = variables[k]; });
  const meta = {};
  const data = await anilist(query, wire, { meta });
  if (data) {
    // Fold the result back into every cached view of this media, and repaint
    // anything already on screen, so a list change shows up everywhere at
    // once instead of waiting for a tab to be rebuilt.
    const mediaId = variables?.mediaId;
    if (mediaId) {
      const saved = data.SaveMediaListEntry || null;
      patchCachedListEntry(mediaId, saved);
      if (typeof repaintListBadges === 'function') repaintListBadges(mediaId, saved);
    } else if (data.DeleteMediaListEntry?.deleted && variables?.__mediaId) {
      patchCachedListEntry(variables.__mediaId, null);
      if (typeof repaintListBadges === 'function') repaintListBadges(variables.__mediaId, null);
    }
    // Piggyback: a successful write proves we're online, so drain anything
    // that piled up earlier.
    if (pendingWrites.length) flushPendingWrites();
    return { data, queued: false };
  }
  // Rejected outright (400, 404, signed out): replaying it later can't make
  // it succeed, so don't pretend it's pending — the caller reverts.
  if (isPermanentFailure(meta.kind)) return { data: null, queued: false };
  enqueueWrite(query, wire);
  return { data: null, queued: true };
}

function updatePendingUI() {
  const el = document.getElementById('pending-writes');
  if (!el) return;
  const n = pendingWrites.length;
  el.hidden = n === 0;
  if (n > 0) el.textContent = `${n} offline ${n === 1 ? 'change' : 'changes'} pending`;
}

window.addEventListener('online', () => flushPendingWrites());

function fetchWithTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(id));
}

// ============ REQUEST BUDGET ============
// AniList limits requests per minute, per IP, and says so in its docs
// (https://docs.anilist.co/guide/rate-limiting): normally 90 a minute, but
// while the API is in its "degraded state" — as it has been for a long time
// now — 30. Going over earns a ONE-MINUTE lockout in which every request is
// refused with a 429. There is a separate burst limiter as well, for many
// requests in a very short time.
//
// The client used to know none of this. Its only control was "four at once",
// which does nothing to stop thirty-one in a minute, and ordinary use crossed
// the line: boot is ~7 requests, opening a show was 4, typing a search one per
// keystroke. Measured against a fake enforcing the documented limit, opening
// five shows in a row locked the app out at second 15, and it then spent the
// lockout throwing another 29 requests at AniList, each 429 handled on its own
// with a 10-second wait that could never outlast a 60-second penalty. The
// Seasonal grid sat on blank skeletons for most of a minute with no message.
//
// So the client now keeps its own count and stays under the limit instead of
// discovering it by being locked out:
//   - a sliding window of request START times, and a budget below the limit
//     with headroom (other tabs, a clock that isn't AniList's)
//   - three priorities: writes, which are never starved and keep a small
//     reserve of the budget to themselves; reads the user is waiting on, which
//     queue for budget rather than fire into a lockout; and speculative reads
//     (prefetch, idle preload, background refreshes), which only run while the
//     window is comfortably under budget and are DROPPED, not queued, when
//     they can't run soon
//   - a short gap between request starts, for the burst limiter
//   - one global "blocked until" on a 429, which every queued and new request
//     waits out, so nothing at all is sent during a lockout
//
// The numbers assume the degraded limit. If AniList restores 90, raising
// `limit` is the whole change. `window.__ANILOG_RATE__` overrides any of them,
// for the tests, which can't sit through real minutes.
const RATE = Object.assign({
  limit: 30,             // requests/minute AniList allows (degraded state; 90 normally)
  windowMs: 60 * 1000,   // AniList's window is one minute
  headroom: 4,           // never plan to use the last few of the limit
  writeReserve: 3,       // of the budget, held back for writes only
  lowShare: 0.5,         // speculative reads only while the window is under half
  spacingMs: 120,        // minimum gap between request starts (burst limiter)
  lowMaxWaitMs: 3000,    // speculative work that can't start this soon is dropped
  blockCapMs: 65 * 1000, // the longest 429 wait honoured (lockout is 60s)
  defaultBlockMs: 60 * 1000,  // a 429 with no readable Retry-After or reset time
  suspectBlockMs: 20 * 1000,  // a CORS-less refusal that is probably a 429
  nearShare: 0.6,        // "near the limit", for reading a bare network error as a 429
}, (typeof window !== 'undefined' && window.__ANILOG_RATE__) || {});

const PRIO_WRITE = 0;
const PRIO_READ = 1;
const PRIO_LOW = 2;
// Still a concurrency cap as well: on one mobile connection four parallel
// requests is plenty, and speculative work gets one lane at most.
const MAX_CONCURRENT = 4;
const MAX_CONCURRENT_LOW = 1;

// The limit as far as we know it. Starts at RATE.limit and is only ever
// LOWERED by an X-RateLimit-Limit header — a header that says 90 while the
// degraded limiter still counts 30 would walk us straight into a lockout.
let _limit = RATE.limit;
const _starts = [];     // start times of requests inside the window, ascending
let _lastStart = 0;
let _blockedUntil = 0;
let _suspectStreak = 0;
let _active = 0;
let _activeLow = 0;
let _seq = 0;
const _queue = [];      // { prio, seq, at, finish(started) }
let _pumpTimer = null;

function _budget() { return Math.max(1, _limit - RATE.headroom); }
function _capFor(prio) {
  const b = _budget();
  if (prio === PRIO_WRITE) return b;
  if (prio === PRIO_READ) return Math.max(1, b - RATE.writeReserve);
  return Math.max(1, Math.floor(b * RATE.lowShare));
}
function _used(now) {
  while (_starts.length && now - _starts[0] >= RATE.windowMs) _starts.shift();
  return _starts.length;
}
// The earliest time one more request fits under `cap`.
function _slotAt(cap, now) {
  const used = _used(now);
  return used < cap ? now : _starts[used - cap] + RATE.windowMs;
}

// Starts whatever may start now, and sets a timer for the next moment anything
// queued could. Called on every enqueue, release, abort and block change.
function _pump() {
  if (_pumpTimer) { clearTimeout(_pumpTimer); _pumpTimer = null; }
  const now = Date.now();
  let wakeAt = Infinity;

  // Speculative work that has waited too long is no longer worth doing: the
  // card it was warming has scrolled away, the idle moment has passed.
  for (let i = _queue.length - 1; i >= 0; i--) {
    const w = _queue[i];
    if (w.prio === PRIO_LOW && now - w.at > RATE.lowMaxWaitMs) { _queue.splice(i, 1); w.finish(false); }
  }

  if (now < _blockedUntil) {
    wakeAt = _blockedUntil;
  } else if (_queue.length) {
    _queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
    for (let i = 0; i < _queue.length; i++) {
      const w = _queue[i];
      // Writes don't wait for a free lane: a save is small, and the user is
      // looking at an optimistic UI that must be confirmed.
      if (_active >= MAX_CONCURRENT && w.prio !== PRIO_WRITE) break;   // _release pumps
      if (w.prio === PRIO_LOW) {
        // Speculative work never goes ahead of anything the user is waiting
        // on, even something that is itself waiting for budget.
        if (_activeLow >= MAX_CONCURRENT_LOW || _queue.some((x) => x.prio !== PRIO_LOW)) break;
      }
      const spacedAt = _lastStart + RATE.spacingMs;
      const at = Math.max(_slotAt(_capFor(w.prio), now), spacedAt);
      if (at > now) {
        wakeAt = Math.min(wakeAt, at);
        if (spacedAt > now) break;   // spacing holds everyone, not just this one
        continue;                    // over ITS cap; a write behind may still fit
      }
      _queue.splice(i, 1);
      _starts.push(now);
      _lastStart = now;
      _active += 1;
      if (w.prio === PRIO_LOW) _activeLow += 1;
      w.finish(true);
      wakeAt = Math.min(wakeAt, now + RATE.spacingMs);
      break;
    }
  }
  _queue.forEach((w) => { if (w.prio === PRIO_LOW) wakeAt = Math.min(wakeAt, w.at + RATE.lowMaxWaitMs + 1); });
  if (_queue.length && wakeAt < Infinity) {
    _pumpTimer = setTimeout(_pump, Math.max(0, wakeAt - Date.now()));
  }
  _emitStatus();
}

// Resolves true when the request may start, false when it was dropped
// (speculative, couldn't run soon) or cancelled through `signal` before it
// started — a superseded search or season costs no budget at all.
function _acquire(prio, signal) {
  if (signal && signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const w = { prio, seq: ++_seq, at: Date.now(), finish: null };
    const onAbort = () => {
      const i = _queue.indexOf(w);
      if (i === -1) return;
      _queue.splice(i, 1);
      w.finish(false);
      _pump();
    };
    w.finish = (started) => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(started);
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    _queue.push(w);
    _pump();
  });
}

function _release(prio) {
  _active -= 1;
  if (prio === PRIO_LOW) _activeLow -= 1;
  _pump();
}

// One block for everyone. Each 429 used to be handled by the request that got
// it, alone: it slept, retried, and meanwhile every other caller kept sending.
function _blockFor(ms) {
  const wait = Math.min(Math.max(ms, 1000), RATE.blockCapMs);
  const until = Date.now() + wait;
  if (until > _blockedUntil) _blockedUntil = until;
  // Wakes the queue when the block lifts, and tells the UI either way.
  setTimeout(_pump, _blockedUntil - Date.now() + 5);
  _emitStatus();
}

// How long a 429 asks us to wait. Retry-After is seconds (or, in principle,
// an HTTP date); X-RateLimit-Reset is a Unix time. Either may be unreadable
// cross-origin unless AniList exposes it, so the fallback is the documented
// one-minute lockout.
function _retryAfterMs(res) {
  const now = Date.now();
  const ra = res.headers.get('Retry-After');
  if (ra) {
    const secs = parseFloat(ra);
    if (Number.isFinite(secs)) return secs * 1000;
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return at - now;
  }
  const reset = parseInt(res.headers.get('X-RateLimit-Reset') || '', 10);
  if (Number.isFinite(reset) && reset * 1000 > now) return reset * 1000 - now;
  return RATE.defaultBlockMs;
}

// AniList's own count, when the browser lets us read it. Cross-origin these
// headers are only visible if AniList lists them in Access-Control-Expose-
// Headers, so nothing here may depend on them; when they are there, they
// correct our estimate — requests from another tab or device, or a lower
// limit than we assumed.
function _noteRateHeaders(res) {
  const lim = parseInt(res.headers.get('X-RateLimit-Limit') || '', 10);
  const rem = parseInt(res.headers.get('X-RateLimit-Remaining') || '', 10);
  if (Number.isFinite(lim) && lim > 0 && lim < _limit) _limit = lim;
  if (Number.isFinite(lim) && Number.isFinite(rem)) {
    const now = Date.now();
    const serverUsed = lim - rem;
    for (let n = _used(now); n < serverUsed; n++) _starts.push(now);
  }
}

// A 429 without CORS headers never reaches us as a 429: the browser hides the
// response and fetch rejects with a bare TypeError, exactly like a dropped
// connection. When the device says it's online and we're already near the
// limit, the refusal is the likelier story, and three quick retries are the
// worst possible answer to it.
function _looksLikeHiddenRateLimit(err) {
  if (!err || err.name !== 'TypeError') return false;   // a timeout is an AbortError
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  return _used(Date.now()) >= Math.floor(_budget() * RATE.nearShare);
}

// For the UI. `waitUntil` is when the first request someone is waiting on can
// go — either a 429 block, or our own pacing when the window is full.
let _lastStatusSig = '';
function apiStatus() {
  const now = Date.now();
  const waiting = _queue.filter((w) => w.prio !== PRIO_LOW);
  let waitUntil = 0;
  if (waiting.length) {
    const first = waiting.reduce((a, b) => (b.prio < a.prio || (b.prio === a.prio && b.seq < a.seq) ? b : a));
    waitUntil = Math.max(_blockedUntil, _slotAt(_capFor(first.prio), now));
  }
  return {
    blockedUntil: _blockedUntil > now ? _blockedUntil : 0,
    waitUntil: waitUntil > now ? waitUntil : 0,
    queued: waiting.length,
    used: _used(now),
    limit: _limit,
  };
}
function _emitStatus() {
  const s = apiStatus();
  const sig = [s.blockedUntil, Math.ceil(s.waitUntil / 1000), s.queued, s.used].join('|');
  if (sig === _lastStatusSig) return;
  _lastStatusSig = sig;
  try { window.dispatchEvent(new CustomEvent('anilog-api-status', { detail: s })); } catch (_) {}
}
window.apiStatus = apiStatus;

// Kinds of failure a caller can't fix by trying again.
function isPermanentFailure(kind) {
  return kind === 'permanent' || kind === 'notfound' || kind === 'auth';
}

// What a successful write actually invalidates.
//
// This used to delete every cached read and drop the persistent cache
// outright. One swipe to bump an episode therefore made Search, Seasonal,
// genre and studio all cold again — measured at 320ms latency, revisiting
// Search after a bump cost 2 fresh round trips and Seasonal 1, where before
// the bump both were free. Bump a few episodes in a sitting, which is the
// single most common thing anyone does here, and the whole app reloads
// itself repeatedly.
//
// Only two things genuinely have to be refetched, and they're deleted so a
// reader blocks for the truth rather than rendering a value the user just
// changed:
//   - MediaListCollection, the list itself
//   - the detail query, which carries mediaListEntry { id status score progress }
// Serving either stale would flash the OLD progress and then correct itself,
// which reads as the edit failing.
//
// Everything else — browse rows, search results, seasonal, genre, studio —
// embeds only mediaListEntry { status }, which a progress bump doesn't touch.
// Those are marked stale instead: the next read returns instantly from cache
// and refreshes in the background, so the data still converges without the
// user waiting on anything.
function invalidateAfterWrite() {
  // Only the list itself has to be refetched — its membership really did
  // change, and it's the one view that must be authoritative.
  //
  // Everything else is PATCHED, not invalidated. Marking the rest stale (what
  // v4.86 did) had two bad consequences: the next read served the pre-write
  // value, so a freshly added show showed no badge until something re-rendered
  // it; and every cached key became due for a background refresh at once, so
  // browsing after a write could fire dozens of requests, saturate the
  // four-slot gate and trip AniList's rate limiter — which is what made the
  // whole app stop loading after adding something.
  //
  // Marked stale, NOT deleted. Deleting removed the only fallback at exactly
  // the moment it was most needed: a write is usually the tail of a burst of
  // activity, so the refetch that follows is the request most likely to be
  // rate-limited — and with the cache gone there was nothing to fall back to.
  // anilist() then returned null, loadMyList() read that as zero entries, and
  // the user was told their list was empty. Stale means the old list is served
  // instantly, a refresh runs behind it, and a failed refresh changes nothing
  // on screen.
  Object.keys(cache).forEach((k) => {
    if (k.includes('MediaListCollection')) cacheExpires.set(k, 0);
  });
  schedulePersist();
}

// Whatever the cache already knows about one show: any media node with this
// id that carries a title and cover, from a list row, a browse card, a search
// result. The detail page paints its header from this the instant it opens,
// instead of a "Loading…" line for the length of a round trip. Read-only.
function peekCachedMedia(mediaId) {
  if (!mediaId) return null;
  const seen = new Set();
  const stack = Object.values(cache);
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (Array.isArray(node)) { for (const v of node) stack.push(v); continue; }
    if (node.id === mediaId && node.title && node.coverImage) return node;
    for (const k in node) { const v = node[k]; if (v && typeof v === 'object') stack.push(v); }
  }
  return null;
}

// Rewrite the viewer's entry on every cached copy of one media, so each view
// is already correct the next time it renders — no refetch, and nothing stale.
//
// Two shapes carry it, and both have to be patched:
//   a media node, which embeds `mediaListEntry` — cards and detail pages
//   a MediaList row, which IS the entry and holds `media` — My List, Up Next,
//   the schedule's "My List" scope
//
// Only the first was patched before, which is why a progress bump left the
// cached list rows holding the old number. The list is also marked stale by
// invalidateAfterWrite, so the next read served that old number instantly and
// corrected it a round-trip later — visible as a row snapping back to its
// previous progress, or an Up Next card reappearing after the +1 that should
// have retired it.
//
// `entry` is the mutation's own SaveMediaListEntry payload, or null when the
// entry was deleted. A deleted row is left in place rather than spliced out:
// membership changes are what invalidateAfterWrite's refresh is for, and
// removing an element mid-walk means reaching for its parent array.
function patchCachedListEntry(mediaId, entry) {
  if (!mediaId) return;
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(visit); return; }
    // A media node is the one that carries BOTH an id and a mediaListEntry
    // field. A MediaList row also has an `id`, but it's the entry's id and it
    // has no mediaListEntry of its own, so it can't be hit by accident.
    if (node.id === mediaId && Object.prototype.hasOwnProperty.call(node, 'mediaListEntry')) {
      node.mediaListEntry = entry ? { ...(node.mediaListEntry || {}), ...entry } : null;
    }
    // A MediaList row: it owns `media` and tracks progress itself. Guarded on
    // `progress` so a media node that merely nests another media can't match.
    if (entry && node.media && node.media.id === mediaId
        && Object.prototype.hasOwnProperty.call(node, 'progress')) {
      if (entry.progress !== undefined) node.progress = entry.progress;
      if (entry.status !== undefined) node.status = entry.status;
      if (entry.score !== undefined) node.score = entry.score;
    }
    Object.keys(node).forEach((k) => visit(node[k]));
  };
  Object.keys(cache).forEach((k) => visit(cache[k]));
  schedulePersist();
}

// opts:
//   priority: 'low'  speculative work (prefetch, preload) — runs only while
//                    the request budget is comfortably clear, and is dropped
//                    rather than queued when it can't run soon
//   fresh: true      skip the cache and go to the network. Every Retry button
//                    uses this: a retry that can be answered from memory isn't
//                    a retry. A failure still falls back to a stale copy.
//   signal           an AbortSignal; aborting it takes the request out of the
//                    queue if it hasn't started (resolving null), so a
//                    superseded search or season spends no budget
//   onFresh(data)    called when a background refresh of a stale copy lands
//   meta             an object filled in with { kind } — how the call ended
//                    ('ok', 'partial', 'cache', 'stale', 'permanent',
//                    'notfound', 'auth', 'transient', 'network', 'ratelimit',
//                    'dropped', 'aborted')
async function anilist(query, variables = {}, opts = {}) {
  const isMutation = query.trim().startsWith('mutation');
  const prio = isMutation ? PRIO_WRITE : (opts.priority === 'low' ? PRIO_LOW : PRIO_READ);
  const meta = opts.meta || {};
  // Auth/pub split so we don't leak personal data across sign-in / sign-out
  const key = (state.accessToken ? 'auth:' : 'pub:') + query + JSON.stringify(variables);

  if (!isMutation) {
    const exp = cacheExpires.get(key) || 0;
    // Only a usable copy counts as cached. A null used to: `null !== undefined`,
    // so a failure stored as the answer was served as a fresh hit.
    const hasCached = isUsableData(cache[key]);

    if (!opts.fresh) {
      // 1) Fresh cache hit — return immediately, no network at all
      if (hasCached && exp > Date.now()) { meta.kind = 'cache'; return cache[key]; }

      // 2) Stale-while-revalidate: cache exists but TTL elapsed. Return it
      //    instantly so the UI is snappy, and kick a background refresh so the
      //    NEXT call serves fresher data.
      //
      //    The cached value is returned to EVERY caller, not just the one that
      //    starts the refresh. Previously a second caller arriving during that
      //    window fell through to the in-flight branch and waited on the
      //    network — so whether a view painted instantly or stalled for a round
      //    trip came down to which one happened to ask first.
      if (hasCached) {
        if (!inflight.has(key)) {
          // A refresh nobody is watching for is speculative and goes on the
          // low lane. Two kinds are not: a key a write explicitly expired
          // (exp 0 — the list after an add), and one whose caller will repaint
          // from it (onFresh). Those are the user's own data catching up.
          const bgPrio = opts.priority === 'low' ? PRIO_LOW
            : (exp === 0 || typeof opts.onFresh === 'function') ? PRIO_READ : PRIO_LOW;
          const bgMeta = {};
          const bg = runFetch(bgPrio, null, bgMeta).finally(() => inflight.delete(key));
          inflight.set(key, bg);
          // opts.onFresh lets a view repaint when the refresh lands, instead of
          // showing the stale copy until the user happens to navigate away and
          // back. Without it, "serve stale and revalidate" means the newest data
          // sits in the cache unseen. Only on a real answer — a failed refresh
          // hands back the same stale copy, and repainting that is noise.
          if (typeof opts.onFresh === 'function') {
            bg.then((fresh) => {
              if (fresh && (bgMeta.kind === 'ok' || bgMeta.kind === 'partial')) opts.onFresh(fresh);
            }).catch(() => {});
          }
        }
        meta.kind = 'stale';
        return cache[key];
      }
    }

    // 3) Already in flight — share the promise so we don't stack duplicates.
    if (inflight.has(key)) return inflight.get(key);
  }

  const exec = runFetch(prio, opts.signal || null, meta);
  if (!isMutation) inflight.set(key, exec);
  try {
    return await exec;
  } finally {
    if (inflight.get(key) === exec) inflight.delete(key);
  }

  // Inner — does the actual network round-trip with retries and rate-limit
  // handling. Closed over key/query/variables/isMutation from the outer call.
  function runFetch(p, signal, m) {
    const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
    if (state.accessToken) headers['Authorization'] = `Bearer ${state.accessToken}`;
    return _runAttempts(key, query, variables, headers, isMutation, p, signal, m);
  }
}

const _backoff = (attempt) => 400 * Math.pow(2, attempt - 1) + Math.random() * 200;

async function _runAttempts(key, query, variables, headers, isMutation, prio, signal, meta) {
  // navigator.onLine is a HINT, never a veto.
  //
  // v4.86 short-circuited on `onLine === false` and returned straight away.
  // The spec says false means definitely offline, but Chrome on Android gets
  // it wrong often enough — VPNs, captive portals, a network handover — and
  // when it does, that short-circuit made the app issue zero requests and
  // render nothing at all. Trading "nothing ever loads" for "a dead
  // connection is noticed 30s sooner" is a terrible deal, and it's the bug
  // that made the app stop loading.
  //
  // So still try. A browser claiming to be offline just doesn't get the full
  // retry ladder: one attempt, and the stale-cache fallback below catches it.
  const likelyOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const MAX_ATTEMPTS = likelyOffline ? 1 : 3;
  const sentToken = !!headers.Authorization;
  // A 429 means "you're early, come back" — not "this request is failing" — so
  // the first one doesn't cost an attempt: the request waits out the block
  // with everyone else and goes again. Only once, so a limit that keeps
  // refusing still ends in a failure rather than a request that never returns.
  let rateLimitRetried = false;
  let kind = 'network';
  let lastErr = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    // The budget is taken per ATTEMPT, not per call: a backoff sleep or a 429
    // wait mustn't hold a lane, and every retry is a request AniList counts.
    const started = await _acquire(prio, signal);
    if (!started) { kind = signal && signal.aborted ? 'aborted' : 'dropped'; break; }

    let res = null;
    let json = null;
    let netErr = null;
    try {
      res = await fetchWithTimeout(ANILIST, {
        method: 'POST',
        headers,
        body: JSON.stringify({ query, variables }),
      }, REQUEST_TIMEOUTS_MS[attempt - 1] || 12000);
      _noteRateHeaders(res);
      if (res.status !== 429) json = await res.json().catch(() => null);
    } catch (err) {
      netErr = err;
    } finally {
      _release(prio);
    }

    if (netErr) {
      lastErr = netErr;
      if (_looksLikeHiddenRateLimit(netErr)) {
        kind = 'ratelimit';
        // Escalates: a second suspected refusal in a row gets the full minute.
        _blockFor(_suspectStreak++ ? RATE.defaultBlockMs : RATE.suspectBlockMs);
        if (prio === PRIO_LOW) break;
        if (!rateLimitRetried) { rateLimitRetried = true; attempt -= 1; }
        continue;   // the next _acquire waits out the block
      }
      // Network failure, timeout, or AbortError — retry with backoff
      kind = 'network';
      if (attempt < MAX_ATTEMPTS) await sleep(_backoff(attempt));
      continue;
    }

    const status = res.status;
    if (status === 429) {
      kind = 'ratelimit';
      lastErr = new Error('AniList 429: rate limited');
      _blockFor(_retryAfterMs(res));
      // Speculative work isn't worth a minute's wait.
      if (prio === PRIO_LOW) break;
      if (!rateLimitRetried) { rateLimitRetried = true; attempt -= 1; }
      continue;
    }
    _suspectStreak = 0;

    const errors = Array.isArray(json?.errors) ? json.errors : [];
    const errStatus = errors.map((e) => Number(e?.status)).filter(Number.isFinite);
    if (errors.length) console.warn('AniList GraphQL errors:', errors);

    // Auth expired or revoked — bail out, don't retry. Only when we actually
    // sent a token: signed out, a 401 just means "this needs an account", and
    // signOut() reloads the page, so treating it the same would loop.
    const authError = status === 401
      || errors.some((e) => /invalid token|unauthori[sz]ed/i.test(String(e?.message || '')));
    if (authError && sentToken) {
      meta.kind = 'auth';
      signOut();
      return null;
    }

    const data = json && json.data;
    if (status >= 200 && status < 300 && isUsableData(data)) {
      // Partial data: one alias failed and the rest are fine. The Search tab
      // carries nine carousels in one request — the eight that loaded should
      // still render. But the null is an error, not an answer, so the
      // response is NOT cached: storing it would serve that hole as fresh.
      const partial = errors.length > 0 && Object.values(data).some((v) => v === null);
      if (isMutation) {
        invalidateAfterWrite();
      } else if (!partial) {
        cache[key] = data;
        cacheExpires.set(key, Date.now() + CACHE_TTL_MS);
        schedulePersist();
      }
      meta.kind = partial ? 'partial' : 'ok';
      return data;
    }

    // Everything below is a failure, and none of it is ever cached.
    lastErr = new Error(`AniList ${status}${errors[0]?.message ? ': ' + errors[0].message : ''}`);
    const serverError = status >= 500 || errStatus.some((s) => s >= 500);
    if (serverError || status === 403 || !json) {
      // Server trouble, or the "API temporarily disabled" 403 — worth a retry
      // with backoff. A body that isn't JSON at all is usually a proxy page.
      kind = 'transient';
      if (attempt < MAX_ATTEMPTS) await sleep(_backoff(attempt));
      continue;
    }
    if (status === 404 || errStatus.includes(404)) {
      // A definite "doesn't exist". Retrying can't conjure it, and a stale copy
      // of something that's gone would be misleading.
      kind = 'notfound';
      break;
    }
    if (status >= 400 || errStatus.includes(400)) {
      // A validation error: the query itself is wrong, and sending it again
      // gets the same answer. Retrying only spends budget.
      kind = 'permanent';
      break;
    }
    // A 2xx with no usable data and no status to say why — unknown, so treat
    // it as passing trouble rather than an answer.
    kind = 'transient';
    if (attempt < MAX_ATTEMPTS) await sleep(_backoff(attempt));
  }

  meta.kind = kind;
  if (kind === 'notfound' || kind === 'aborted') return null;
  // All attempts failed. Serve stale cache if we have one — better than blank.
  if (!isMutation && isUsableData(cache[key])) {
    if (kind !== 'dropped') console.warn('AniList: serving stale cache after failure', lastErr);
    meta.stale = true;
    return cache[key];
  }
  if (kind !== 'dropped') console.error('AniList: request failed', kind, lastErr);
  return null;
}

// OAuth sign-in / sign-out
//
// Sign-in flow:
//   1. Open AniList's authorize URL in a POPUP (so main app stays loaded
//      and recoverable if AniList errors out).
//   2. When the popup redirects back to our origin with #access_token=…,
//      its early state.js code postMessages the token to us, then closes
//      itself.
//   3. We hear the postMessage, save the token, reload.
//
// If the popup closes WITHOUT posting a token (user cancelled, AniList
// showed its own JSON error page, etc.), we pop the sign-in modal with
// the manual paste panel pre-expanded so the user has an immediate
// fallback — no refresh needed.
//
// If popups are blocked, we fall back to the old "redirect the current
// tab" approach.
function signIn() {
  const popup = window.open(
    ANILIST_AUTH_URL,
    'anilog-oauth',
    'width=520,height=720,scrollbars=yes,resizable=yes'
  );

  if (!popup || popup.closed || typeof popup.closed === 'undefined') {
    // Popup blocked — fall back to navigating the current tab
    try { localStorage.setItem('anilog-signin-started', String(Date.now())); } catch (e) {}
    window.location.href = ANILIST_AUTH_URL;
    return;
  }

  let gotToken = false;

  const onMessage = (e) => {
    if (e.origin !== window.location.origin) return;
    if (e.data?.type !== 'anilog-oauth-token' || !e.data.token) return;
    gotToken = true;
    window.removeEventListener('message', onMessage);
    clearInterval(closedTimer);
    state.accessToken = e.data.token;
    savePrefs();
    try { popup.close(); } catch (_) {}
    window.location.reload();
  };
  window.addEventListener('message', onMessage);

  // If the popup closes (user X'd out, AniList showed JSON error, etc.)
  // without sending a token, offer the manual paste fallback immediately.
  const closedTimer = setInterval(() => {
    if (!popup.closed) return;
    clearInterval(closedTimer);
    window.removeEventListener('message', onMessage);
    if (gotToken) return;
    if (typeof openSignInModal === 'function') openSignInModal();
    const panel = document.getElementById('signin-advanced');
    if (panel) panel.hidden = false;
    const banner = document.getElementById('signin-error');
    if (banner) {
      banner.hidden = false;
      banner.innerHTML = "<strong>Sign-in didn't complete</strong>" +
        "AniList's redirect didn't return a token. Paste one with the steps below — it works every time.";
    }
  }, 700);
}
function signOut() {
  state.accessToken = null;
  state.user = null;
  savePrefs();
  Object.keys(cache).forEach(k => delete cache[k]);
  cacheExpires.clear();
  try { localStorage.removeItem(PERSIST_KEY); } catch (_) {}
  window.location.reload();
}
window.signIn = signIn;
window.signOut = signOut;

// Fetch the signed-in viewer's profile + stats, plus the unread notification
// count so the bell badge can render on the first paint without a second
// round-trip.
// opts.fresh: from the "Try again" button — skip the cache.
async function fetchViewer(opts = {}) {
  if (!state.accessToken) return;
  const q = `query {
    Viewer {
      id
      name
      avatar { large medium }
      unreadNotificationCount
      statistics {
        anime {
          count
          minutesWatched
          episodesWatched
        }
      }
    }
  }`;
  const data = await anilist(q, {}, { fresh: !!opts.fresh });
  if (data?.Viewer) {
    state.user = data.Viewer;
    updateAuthUI();
    // Home list + bell badge in parallel — both need state.user in place.
    loadMyList();
    if (typeof setNotifBadge === 'function') setNotifBadge(data.Viewer.unreadNotificationCount || 0);
    if (typeof initNotifications === 'function') initNotifications();
    window.__anilogViewerFailed = false;
    return true;
  }
  // Failed with a token still in hand. Repaint so Home shows "couldn't reach
  // AniList" rather than the sign-in CTA — previously nothing ran here at all,
  // so the boot-time render stood and a signed-in user was told to sign in.
  window.__anilogViewerFailed = true;
  if (typeof updateAuthUI === 'function') updateAuthUI();
  return false;
}

// Recover without a manual reload. A cold start that lands while AniList is
// unreachable used to leave the app on an empty Home until the user thought to
// relaunch it; coming back onto a connection now simply retries.
window.addEventListener('online', () => {
  if (state.accessToken && !state.user) fetchViewer();
});
