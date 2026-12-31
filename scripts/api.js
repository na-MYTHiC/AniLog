// AniLog — AniList GraphQL client and auth helpers.
// All network IO routes through `anilist()` (documented where it's defined,
// below). Designed to survive a flaky connection: timeouts that cover the
// whole response, retries with jittered backoff, in-flight de-duplication,
// rate-limit handling, a stale copy instead of an error whenever one exists,
// and an offline write queue that replays list edits in order.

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
// ones still give a genuinely slow AniList room to answer. The timeout covers
// reading the body too: a connection that dies mid-transfer used to hold its
// lane forever, and four of those stalled every read in the app.
const REQUEST_TIMEOUTS_MS = [7000, 10000, 12000];
// A mutation that must not be sent twice (a like, a reply) gets one attempt,
// so it gets a longer one: giving up early on a slow phone connection is how
// a reply used to be posted twice.
const SINGLE_SHOT_TIMEOUT_MS = 15000;
// Per-key fresh-until timestamps. cache[key] stays raw data so existing
// consumers that read `cache[key]` directly aren't broken.
const cacheExpires = new Map();
// query+vars key -> the flight fetching it (see _startFlight), so two
// simultaneous calls share one request.
const inflight = new Map();
// key -> when it was last read or written. Orders what is persisted and what
// the in-memory cap evicts first.
const _lastUsed = new Map();
// The in-memory cache was never evicted. A long session of browsing kept
// every response alive (and walked by every list patch).
const MEM_CAP = 400;

// A short, non-reversible tag for the signed-in token. Stored next to things
// that belong to one account (queued writes, the persisted cache) so they are
// never used under another.
function _tokenTag(token) {
  if (!token) return '';
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) { h ^= token.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

// ============ PERSISTENT CACHE ============
// Survives PWA cold-starts so the user sees content instantly the next time
// they open the app. Capped so we never run out of localStorage quota.
const PERSIST_KEY = 'anilog-cache-v1';
const PERSIST_CAP = 120;            // most recently used keys are persisted
// One oversized response (a long detail page) is skipped rather than allowed
// to crowd everything else out: the quota fallback used to halve the whole
// set, so one big entry evicted half the cache.
const PERSIST_ENTRY_MAX = 150 * 1024;      // characters
// Your own lists get more room: Completed passes the cap at about 350 shows, so
// anyone with a long history waited on AniList for it at every launch, and had
// nothing at all offline.
const PERSIST_LIST_MAX = 500 * 1024;
const PERSIST_TOTAL_MAX = 2 * 1024 * 1024; // characters; prefs and the queue need room too
// Written at most this long after the last change, and never later than the
// max wait — a burst of fetches is one rewrite, not one each.
const PERSIST_DEBOUNCE_MS = 1000;
const PERSIST_MAX_WAIT_MS = 5000;
// Which account the persisted blob belongs to (a tag of its token), kept
// beside it rather than in it so the blob stays nothing but entries.
const PERSIST_ACCT_KEY = 'anilog-cache-acct';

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
    // Written under a different token (a new sign-in that never went through
    // signOut): none of the personal reads in it are this account's.
    const acct = localStorage.getItem(PERSIST_ACCT_KEY);
    const foreign = acct !== null && acct !== _tokenTag(state.accessToken);
    let dropped = 0;
    Object.keys(parsed).forEach((k) => {
      const entry = parsed[k];
      // A persisted failure (written by v5.08 and earlier, which cached
      // whatever came back) is dropped here rather than served, so an install
      // that already has a poisoned season heals on its next launch without
      // the user doing anything.
      if (!entry || !isUsableData(entry.data) || (foreign && k.startsWith('auth:'))) {
        dropped += 1; delete parsed[k]; return;
      }
      cache[k] = entry.data;
      cacheExpires.set(k, entry.exp || 0);
      _lastUsed.set(k, entry.exp ? entry.exp - CACHE_TTL_MS : 0);
    });
    // Rewrite the cleaned copy straight away. Not via schedulePersist: its
    // timer is a `let` declared further down, still in its TDZ at this point.
    if (dropped) {
      localStorage.setItem(PERSIST_KEY, JSON.stringify(parsed));
      localStorage.setItem(PERSIST_ACCT_KEY, _tokenTag(state.accessToken));
    }
  } catch (e) { /* corrupt cache — ignore, will rebuild */ }
})();

// Debounced write of the in-memory cache to localStorage. Each entry's JSON is
// kept between writes and only redone for keys that changed, so a rewrite is
// mostly string concatenation rather than re-serialising ~1MB after every
// fetch. `keys` names what changed; with no argument everything is redone
// (app.js patches cached objects in place and calls this bare).
let persistTimer = null;
let _persistFirstAt = 0;
let _persistAll = true;
const _persistDirty = new Set();
const _persistJson = new Map();   // key -> JSON of cache[key], while unchanged
function schedulePersist(keys) {
  if (keys === undefined) _persistAll = true;
  else [].concat(keys).forEach((k) => _persistDirty.add(k));
  const now = Date.now();
  if (persistTimer) clearTimeout(persistTimer);
  else _persistFirstAt = now;
  const wait = Math.max(0, Math.min(PERSIST_DEBOUNCE_MS, _persistFirstAt + PERSIST_MAX_WAIT_MS - now));
  persistTimer = setTimeout(persistNow, wait);
}

function persistNow() {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  if (_persistAll) { _persistJson.clear(); _persistAll = false; }
  else _persistDirty.forEach((k) => _persistJson.delete(k));
  _persistDirty.clear();
  for (const k of _persistJson.keys()) if (!(k in cache)) _persistJson.delete(k);

  // Never persist a failure, however it got into memory.
  const keys = Object.keys(cache).filter((k) => isUsableData(cache[k]));
  keys.sort((a, b) => (_lastUsed.get(b) || 0) - (_lastUsed.get(a) || 0));
  const parts = [];
  for (const k of keys) {
    if (parts.length >= PERSIST_CAP) break;
    let json = _persistJson.get(k);
    if (json === undefined) {
      try { json = JSON.stringify(cache[k]); } catch (e) { json = ''; }
      _persistJson.set(k, json);
    }
    if (!json || json.length > (k.includes('MediaListCollection') ? PERSIST_LIST_MAX : PERSIST_ENTRY_MAX)) continue;
    parts.push(`${JSON.stringify(k)}:{"data":${json},"exp":${cacheExpires.get(k) || 0}}`);
  }
  if (!parts.length) { try { localStorage.removeItem(PERSIST_KEY); } catch (_) {} return; }

  // Shrink and retry rather than giving up on the first quota error: halve
  // the character budget, dropping the least recently used entries first.
  for (let budget = PERSIST_TOTAL_MAX; budget >= 4096; budget = Math.floor(budget / 2)) {
    const take = [];
    let size = 2;
    for (const p of parts) {
      if (size + p.length > budget) break;
      take.push(p);
      size += p.length + 1;
    }
    try {
      localStorage.setItem(PERSIST_KEY, `{${take.join(',')}}`);
      localStorage.setItem(PERSIST_ACCT_KEY, _tokenTag(state.accessToken));
      return;
    } catch (e) { /* quota — try a smaller set */ }
  }
  // Even a small set wouldn't fit (or localStorage is unavailable entirely) —
  // only now clear, so a stale oversized blob isn't left behind.
  try { localStorage.removeItem(PERSIST_KEY); } catch (_) {}
}

// A pending write is flushed when the app goes to the background: a phone may
// never bring it back, and the debounce would otherwise lose the last second.
window.addEventListener('pagehide', () => { if (persistTimer) persistNow(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && persistTimer) persistNow();
});

function _cacheSet(key, data, exp) {
  cache[key] = data;
  cacheExpires.set(key, exp);
  _lastUsed.set(key, Date.now());
  _evictOverCap();
  schedulePersist(key);
}

function _evictOverCap() {
  const keys = Object.keys(cache);
  if (keys.length <= MEM_CAP) return;
  keys.sort((a, b) => (_lastUsed.get(a) || 0) - (_lastUsed.get(b) || 0));
  let excess = keys.length - MEM_CAP;
  for (const k of keys) {
    if (excess <= 0) break;
    // The list and the viewer are what every screen is built from.
    if (inflight.has(k) || k.includes('MediaListCollection') || k.includes('Viewer')) continue;
    delete cache[k];
    cacheExpires.delete(k);
    _lastUsed.delete(k);
    _persistJson.delete(k);
    excess -= 1;
  }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// ============ CACHE PATCHING ============
// Every list write is folded into every cached view of the show, so a change
// shows up everywhere at once instead of waiting for a refetch.
//
// Two shapes carry the viewer's entry, and both have to be patched:
//   a media node, which embeds `mediaListEntry` — cards and detail pages
//   a MediaList row, which IS the entry and holds `media` — My List, Up Next,
//   the schedule's "My List" scope
// `patches` maps mediaId -> the entry's new fields, or null when it was
// deleted. A deleted row is left in place rather than spliced out: membership
// changes are what invalidateAfterWrite's refresh is for. Returns whether
// anything changed.
function _patchTree(root, patches, rows = true) {
  let changed = false;
  const seen = new Set();
  const visit = (node) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach(visit); return; }
    // A media node is the one that carries BOTH an id and a mediaListEntry
    // field. A MediaList row also has an `id`, but it's the entry's id and it
    // has no mediaListEntry of its own, so it can't be hit by accident.
    if (patches.has(node.id) && Object.prototype.hasOwnProperty.call(node, 'mediaListEntry')) {
      const entry = patches.get(node.id);
      node.mediaListEntry = entry ? { ...(node.mediaListEntry || {}), ...entry } : null;
      changed = true;
    }
    // A MediaList row: it owns `media` and tracks progress itself. Guarded on
    // `progress` so a media node that merely nests another media can't match.
    if (rows && node.media && patches.get(node.media.id)
        && Object.prototype.hasOwnProperty.call(node, 'progress')) {
      const entry = patches.get(node.media.id);
      if (entry.progress !== undefined) node.progress = entry.progress;
      if (entry.status !== undefined) node.status = entry.status;
      if (entry.score !== undefined) node.score = entry.score;
      changed = true;
    }
    // Removed: a row without a status belongs to no list (every reader skips
    // it). Left as it was, the show was back after an offline relaunch.
    if (rows && node.media && patches.get(node.media.id) === null
        && Object.prototype.hasOwnProperty.call(node, 'progress')) {
      node.status = null;
      changed = true;
    }
    Object.keys(node).forEach((k) => visit(node[k]));
  };
  visit(root);
  return changed;
}

// Every patch made by a confirmed write, newest last. A read that was already
// in flight when the write landed carries the pre-write values; replaying the
// journal over it before it is cached is what stops the list snapping back to
// the old progress (and staying there for the whole TTL).
let _writeEpoch = 0;

// Whether the list rows in a response are the viewer's own. A friend's list
// and the activity feed have rows of the same shape: patched like yours, a +1
// put your progress on their row, and their score came back as yours.
// (mediaListEntry is always the viewer's, whoever's page it came with.)
function _ownRows(key) {
  if (!key) return true;
  if (/activities\(|Activity\(id/.test(key)) return false;
  const uid = /"userId":(\d+)/.exec(key)?.[1];
  return !uid || !state.user?.id || Number(uid) === state.user.id;
}
const _journal = [];   // { epoch, at, mediaId, entry }
const JOURNAL_MS = 2 * 60 * 1000;

// Rewrite the viewer's entry on every cached copy of one media, so each view
// is already correct the next time it renders — no refetch, and nothing stale.
// `entry` is the mutation's own SaveMediaListEntry payload, or null when the
// entry was deleted. opts.optimistic: a value not yet confirmed by AniList (a
// queued write); it is re-applied from the queue itself, not the journal.
function patchCachedListEntry(mediaId, entry, opts = {}) {
  if (!mediaId) return;
  _writeEpoch += 1;
  if (!opts.optimistic) {
    const now = Date.now();
    _journal.push({ epoch: _writeEpoch, at: now, mediaId, entry });
    while (_journal.length && (now - _journal[0].at > JOURNAL_MS || _journal.length > 100)) _journal.shift();
  }
  const patches = new Map([[mediaId, entry]]);
  const touched = Object.keys(cache).filter((k) => _patchTree(cache[k], patches, _ownRows(k)));
  if (touched.length) schedulePersist(touched);
}

// The viewer's current entry for a show as the cache knows it, or null. Put
// together from every copy, the newest last: a browse card holds only the
// status, and taken alone it read as "no progress, no score".
function _cachedEntry(mediaId) {
  const seen = new Set();
  let found = null;
  const add = (e) => {
    found = found || {};
    ['id', 'status', 'progress', 'score'].forEach((k) => { if (e[k] !== undefined && e[k] !== null) found[k] = e[k]; });
  };
  const keys = Object.keys(cache).sort((a, b) => (cacheExpires.get(a) || 0) - (cacheExpires.get(b) || 0));
  for (const key of keys) {
    const rows = _ownRows(key);
    const stack = [cache[key]];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== 'object' || seen.has(node)) continue;
      seen.add(node);
      if (Array.isArray(node)) { for (const v of node) stack.push(v); continue; }
      if (node.id === mediaId && node.mediaListEntry) add(node.mediaListEntry);
      if (rows && node.media && node.media.id === mediaId && node.status) add(node);
      for (const k in node) { const v = node[k]; if (v && typeof v === 'object') stack.push(v); }
    }
  }
  return found;
}

// The entry a SaveMediaListEntry's variables describe. scoreRaw is 0–100 on
// every scale and every read asks for POINT_10, hence the /10.
function _entryFromVars(v) {
  const e = {};
  if (v.status !== undefined) e.status = v.status;
  if (v.progress !== undefined) e.progress = v.progress;
  if (v.scoreRaw !== undefined) e.score = v.scoreRaw / 10;
  else if (v.score !== undefined) e.score = v.score;
  return e;
}

// Patch the caches, repaint the cards, and tell any listening view. `source`
// is 'live' (a write just confirmed), 'queued' (saved for later, shown
// optimistically) or 'replay' (a queued write that has now gone through).
function _applyListEntry(mediaId, entry, source) {
  if (mediaId === null || mediaId === undefined) return;
  // Merged over what the cache already holds, so a payload that only says
  // `{ id progress }` doesn't read as "no status" and wipe a card's badge.
  const full = entry ? { ...(_cachedEntry(mediaId) || {}), ...entry } : null;
  patchCachedListEntry(mediaId, full, { optimistic: source === 'queued' });
  if (typeof repaintListBadges === 'function' && (!full || full.status)) repaintListBadges(mediaId, full);
  try {
    window.dispatchEvent(new CustomEvent('anilog-list-entry', { detail: { mediaId, entry: full, source } }));
  } catch (_) {}
}

// Replays local knowledge over a response that has just landed: confirmed
// writes made since the read started, and every write still waiting in the
// queue (the server doesn't have those yet, so its answer is behind).
function _overlayLocal(data, sinceEpoch, key) {
  const patches = new Map();
  for (const j of _journal) if (j.epoch > sinceEpoch) patches.set(j.mediaId, j.entry);
  for (const w of pendingWrites) {
    if (w.mediaId === null || w.mediaId === undefined || _belongsHere(w) !== true) continue;
    if (w.kind === 'delete') patches.set(w.mediaId, null);
    else patches.set(w.mediaId, { ...(patches.get(w.mediaId) || {}), ..._entryFromVars(w.variables) });
  }
  if (patches.size) _patchTree(data, patches, _ownRows(key));
}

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
//
// The rules that keep it correct:
//   - per show, writes are sent strictly in order, one at a time (live ones
//     and replays alike), so a slow earlier write can't land after a later one
//   - a newer write to a show supersedes the older queued ones: saves are
//     merged into one (newest fields win), a delete replaces queued saves
//   - each queued write remembers its account and is never sent under another
//   - a write that failed while online is retried on a backoff timer, not
//     only when the browser happens to fire `online`
const PENDING_KEY = 'anilog-pending-writes';
const PENDING_MAX = 200;
const PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Multiples of RATE.flushBaseMs: 8s, 20s, 45s, 1.5min, 3min, then every 5min.
const FLUSH_BACKOFF_STEPS = [1, 2.5, 5.6, 11, 22, 37];

let pendingWrites = [];
// Writes on their way to AniList, stored with the queue until they're answered.
// On a bad connection that can take half a minute, and closing the app in it
// used to lose an episode it had just said was watched. Sending one again on
// the next launch is harmless: they're all SETs.
const _sending = new Set();
// The newest value a run of quick taps is waiting to send, by show.
const _held = new Map();
let _replay = null;   // the queued write being sent now, to call it off
function holdWrite(mediaId, vars) {
  if (vars) _held.set(mediaId, { kind: 'save', mediaId, query: _saveMutation(vars), variables: vars, ts: Date.now(), acct: _acct() });
  else if (!_held.delete(mediaId)) return;
  savePendingWrites();
}

function _acct() {
  return { t: _tokenTag(state.accessToken), u: state.user?.id ?? null };
}

// true: send it; false: another account's, drop it; null: can't tell yet
// (the token changed and the viewer hasn't loaded) — keep it, don't send it.
function _belongsHere(w) {
  const a = w.acct;
  if (!a) return true;   // queued before writes carried an owner
  const now = _acct();
  if (a.t && a.t === now.t) return true;
  if (a.u !== null && a.u !== undefined && now.u !== null && now.u !== undefined) return a.u === now.u;
  return null;
}

function loadPendingWrites() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_KEY) || '[]');
    const cutoff = Date.now() - PENDING_TTL_MS;
    pendingWrites = (Array.isArray(raw) ? raw : [])
      .filter((w) => w && w.ts > cutoff && typeof w.query === 'string')
      .map((w) => ({
        ...w,
        variables: w.variables || {},
        // Older builds stored only { query, variables, ts }.
        mediaId: w.mediaId ?? w.variables?.mediaId ?? null,
        kind: w.kind || (/DeleteMediaListEntry/.test(w.query) ? 'delete' : 'save'),
      }));
  } catch (e) { pendingWrites = []; }
}
loadPendingWrites();
// A second window (a browser tab beside the installed app) shares the stored
// queue: an old copy held here was replayed over newer progress, or saved over
// the other window's edits.
window.addEventListener('storage', (e) => {
  if (e.key !== PENDING_KEY) return;
  loadPendingWrites();
  // What's being replayed here may be what the other window just replaced.
  if (_replay) _replay.abort();
  updatePendingUI();
});

function savePendingWrites() {
  try {
    const all = [...pendingWrites, ..._sending, ..._held.values()];
    if (all.length) localStorage.setItem(PENDING_KEY, JSON.stringify(all));
    else localStorage.removeItem(PENDING_KEY);
  } catch (e) { /* quota — the in-memory queue still works this session */ }
}

function pendingWriteCount() { return pendingWrites.length; }

// Variable types SaveMediaListEntry takes, so two queued saves can be merged
// into one mutation built from their combined variables.
const SAVE_VAR_TYPES = {
  mediaId: 'Int', status: 'MediaListStatus', progress: 'Int', progressVolumes: 'Int',
  score: 'Float', scoreRaw: 'Int', repeat: 'Int', priority: 'Int', private: 'Boolean',
  notes: 'String', hiddenFromStatusLists: 'Boolean', customLists: '[String]',
  advancedScores: '[Float]', startedAt: 'FuzzyDateInput', completedAt: 'FuzzyDateInput',
};
const _mergeable = (w) => w.kind === 'save' && Object.keys(w.variables).every((k) => SAVE_VAR_TYPES[k]);
function _saveMutation(vars) {
  const ks = Object.keys(vars);
  return `mutation (${ks.map((k) => `$${k}: ${SAVE_VAR_TYPES[k]}`).join(', ')}) {
    SaveMediaListEntry(${ks.map((k) => `${k}: $${k}`).join(', ')}) { id status progress score(format: POINT_10) }
  }`;
}

// Adds a write to the queue, folding it into what is already queued for the
// same show. Returns the queue item that now carries it.
function _enqueue(op) {
  const item = { kind: op.kind, mediaId: op.mediaId, query: op.query, variables: op.variables, ts: Date.now(), acct: _acct() };
  const mid = op.mediaId;
  if (mid !== null && mid !== undefined) {
    // Only the saves after this show's last queued delete can be superseded:
    // a save queued behind a delete re-adds the show and has to stay behind it.
    let lastDelete = -1;
    pendingWrites.forEach((w, i) => { if (w.mediaId === mid && w.kind === 'delete') lastDelete = i; });
    const tail = pendingWrites.filter((w, i) => i > lastDelete && w.mediaId === mid && w.kind === 'save');
    if (tail.length && op.kind === 'delete') {
      pendingWrites = pendingWrites.filter((w) => !tail.includes(w));
    } else if (tail.length && _mergeable(item) && tail.every(_mergeable)) {
      const vars = Object.assign({}, ...tail.map((w) => w.variables), op.variables);
      pendingWrites = pendingWrites.filter((w) => !tail.includes(w));
      item.variables = vars;
      item.query = _saveMutation(vars);
    }
  }
  pendingWrites.push(item);
  // Coalescing keeps one write per show, so this takes 200 different shows
  // edited offline. Even then the oldest are only let go out loud.
  let lost = 0;
  while (pendingWrites.length > PENDING_MAX) { pendingWrites.shift(); lost += 1; }
  if (lost && typeof showToast === 'function') {
    showToast(`${lost} older offline ${lost === 1 ? 'change' : 'changes'} couldn't be kept`);
  }
  savePendingWrites();
  updatePendingUI();
  return item;
}

// Undoing a removal that hasn't been sent.
function dropQueuedDelete(mediaId) {
  pendingWrites = pendingWrites.filter((w) => !(w.mediaId === mediaId && w.kind === 'delete'));
  savePendingWrites();
}

function _removeQueued(item) {
  const i = pendingWrites.indexOf(item);
  if (i === -1) return;
  pendingWrites.splice(i, 1);
  savePendingWrites();
}

// Per-show serialisation: every write for one show, live or replayed, runs
// inside this, one after another. Two fast swipes on a slow connection used
// to race — both absolute values in flight, the earlier landing last — and the
// server kept the wrong progress while the row showed the right one.
const _mediaLocks = new Map();
function _withMediaLock(mediaId, fn) {
  const prev = _mediaLocks.get(mediaId) || Promise.resolve();
  const run = prev.then(fn);
  const tail = run.then(() => {}, () => {});
  _mediaLocks.set(mediaId, tail);
  tail.then(() => { if (_mediaLocks.get(mediaId) === tail) _mediaLocks.delete(mediaId); });
  return run;
}

async function _sendListOp(op, signal) {
  const meta = {};
  const data = await anilist(op.query, op.variables, { meta, idempotent: true, signal });
  const kind = meta.kind;
  // Nothing there to delete: an earlier try landed and only its reply was
  // lost. It's gone, which is what was asked.
  if (op.kind === 'delete' && (kind === 'notfound' || data?.DeleteMediaListEntry?.deleted === false)) {
    return { data: { DeleteMediaListEntry: { deleted: true } }, kind: 'ok', rejected: false };
  }
  // A write AniList REJECTED (a validation error, a show that no longer
  // exists) will be rejected on every replay too. `auth` isn't one of those:
  // the session is ending, and signOut() clears the queue itself.
  return { data, kind, rejected: !data && (kind === 'permanent' || kind === 'notfound') };
}

// Sends every queued write for one show, oldest first. Stops at the first
// failure that might pass next time (network, 5xx, rate limit), so a later
// edit can never overwrite an earlier one that hasn't landed yet. Must run
// inside that show's lock.
async function _drainMedia(mediaId) {
  const results = new Map();
  let synced = 0, rejected = 0, stopped = null;
  for (;;) {
    const item = pendingWrites.find((w) => w.mediaId === mediaId);
    if (!item) break;
    const mine = _belongsHere(item);
    if (mine === false) { _removeQueued(item); continue; }
    if (mine === null) { stopped = 'held'; break; }
    const ctrl = _replay = new AbortController();
    const r = await _sendListOp(item, ctrl.signal);
    if (_replay === ctrl) _replay = null;
    results.set(item, r);
    if (r.data) {
      _removeQueued(item);
      synced += 1;
      _afterListWrite(item, r.data, 'replay');
      continue;
    }
    if (r.rejected) { _removeQueued(item); rejected += 1; continue; }
    stopped = r.kind || 'network';
    break;
  }
  return { results, synced, rejected, stopped };
}

function _afterListWrite(op, data, source) {
  const mid = op.mediaId;
  if (mid === null || mid === undefined) return;
  if (data.SaveMediaListEntry) _applyListEntry(mid, data.SaveMediaListEntry, source);
  else if (data.DeleteMediaListEntry?.deleted) _applyListEntry(mid, null, source);
}

// What a queued result tells the user. Honest about the cause: "offline" only
// when the device says so — an online save that AniList didn't answer is
// "will retry", not "you're offline".
function _queuedResult(kind) {
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return {
    data: null,
    queued: true,
    offline,
    reason: kind || 'network',
    message: offline
      ? 'Saved offline — will sync when you reconnect'
      : 'Couldn’t save yet — will retry automatically',
  };
}

async function _mutateNow(op) {
  const mid = op.mediaId;
  const hasMid = mid !== null && mid !== undefined;
  if (hasMid && pendingWrites.some((w) => w.mediaId === mid)) {
    // Older edits to this show are still queued. This one joins them (merged,
    // or behind a delete) and the lot goes out in order — sending it alone
    // and then flushing replayed the OLD value over it.
    const item = _enqueue(op);
    const r = await _drainMedia(mid);
    const own = r.results.get(item);
    if (own?.data) return { data: own.data, queued: false };
    if (own?.rejected) return { data: null, queued: false };
    _applyListEntry(mid, item.kind === 'delete' ? null : _entryFromVars(item.variables), 'queued');
    _scheduleFlush();
    return _queuedResult(r.stopped);
  }
  const r = await _sendListOp(op);
  if (r.data) {
    _afterListWrite(op, r.data, 'live');
    return { data: r.data, queued: false };
  }
  // Rejected outright (400, 404, signed out): replaying it later can't make
  // it succeed, so don't pretend it's pending — the caller reverts.
  if (r.rejected || r.kind === 'auth') return { data: null, queued: false };
  const item = _enqueue(op);
  if (hasMid) _applyListEntry(mid, item.kind === 'delete' ? null : _entryFromVars(item.variables), 'queued');
  _scheduleFlush();
  return _queuedResult(r.kind);
}

// Runs an idempotent list mutation (SaveMediaListEntry / DeleteMediaListEntry),
// queueing it if the server can't be reached.
//
// Returns { data, queued, offline?, reason?, message? }:
//   data     the mutation's response on success
//   queued   true when it was saved for later. Treat as provisionally
//            successful so the optimistic UI stands; the caches are already
//            patched and `anilog-list-entry` has fired.
//   offline  (queued) the device reports no connection
//   message  (queued) what to tell the user — "Saved offline — …" when
//            offline, "Couldn't save yet — will retry automatically" when
//            online and AniList didn't answer
// Variables starting with __ are ours and never sent: `__mediaId` names the
// show for a DeleteMediaListEntry (which only takes the entry id) so the
// caches can be patched and the write serialised with the show's others.
async function mutateList(query, variables) {
  const wire = {};
  Object.keys(variables || {}).forEach((k) => { if (!k.startsWith('__')) wire[k] = variables[k]; });
  const mediaId = variables?.mediaId ?? variables?.__mediaId ?? null;
  const op = {
    kind: /DeleteMediaListEntry/.test(query) ? 'delete' : 'save',
    mediaId,
    query,
    variables: wire,
  };
  const stored = { ...op, ts: Date.now(), acct: _acct() };
  _sending.add(stored);
  savePendingWrites();
  let res;
  try {
    res = mediaId === null ? await _mutateNow(op) : await _withMediaLock(mediaId, () => _mutateNow(op));
  } finally {
    _sending.delete(stored);
    savePendingWrites();
  }
  // Piggyback: a successful write proves we're online, so drain anything
  // that piled up earlier (for other shows — this one's went out above).
  if (res.data && pendingWrites.length) flushPendingWrites();
  return res;
}

let _flushPromise = null;
let _flushTimer = null;
let _flushStep = 0;

function _scheduleFlush() {
  if (_flushTimer || !pendingWrites.some((w) => _belongsHere(w) === true)) return;
  const base = RATE.flushBaseMs * FLUSH_BACKOFF_STEPS[Math.min(_flushStep, FLUSH_BACKOFF_STEPS.length - 1)];
  _flushStep += 1;
  _flushTimer = setTimeout(() => { _flushTimer = null; flushPendingWrites(); }, base * (0.8 + Math.random() * 0.4));
}

// Replays the queue, one show at a time and each show's writes in order.
// Returns a promise that settles when this pass is done (never rejects).
function flushPendingWrites() {
  if (_flushPromise) return _flushPromise;
  if (!pendingWrites.length || !state.accessToken) return Promise.resolve();
  // The `online` event and the timer will come back for it.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) { _scheduleFlush(); return Promise.resolve(); }
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  _flushPromise = (async () => {
    let synced = 0, rejected = 0, failed = false, refused = 0;
    try {
      const mids = [...new Set(pendingWrites.map((w) => w.mediaId))];
      for (const mid of mids) {
        const run = () => _drainMedia(mid);
        const r = await (mid === null || mid === undefined ? run() : _withMediaLock(mid, run));
        synced += r.synced;
        rejected += r.rejected;
        // A held write (account not confirmed yet) only blocks its own show.
        // So does one AniList keeps answering with an error; a few of those
        // is AniList being down, and the rest can wait.
        if (r.stopped && r.stopped !== 'held') {
          failed = true;
          refused += 1;
          if (r.stopped !== 'transient' || refused >= 3) break;
        }
      }
    } catch (e) {
      failed = true;
      console.error('AniLog: replaying offline changes failed', e);
    } finally {
      _flushPromise = null;
      updatePendingUI();
      if (!failed) _flushStep = 0;
      // Not only after a failure: an edit queued while this ran needs one too.
      if (pendingWrites.length) _scheduleFlush();
      if (synced > 0 && typeof showToast === 'function') {
        showToast(`Synced ${synced} offline ${synced === 1 ? 'change' : 'changes'}`);
        if (typeof loadMyList === 'function' && state.user) loadMyList();
      }
      if (rejected > 0 && typeof showToast === 'function') {
        showToast(`AniList rejected ${rejected} offline ${rejected === 1 ? 'change' : 'changes'}`);
        invalidateAfterWrite();
        if (typeof loadMyList === 'function' && state.user) loadMyList();
      }
    }
  })();
  return _flushPromise;
}

// Profile's line and My List's (above the list the edits were made on), and
// Home's in New.
function updatePendingUI() {
  // Signed out by AniList, the queue is kept for this account's return.
  const n = state.accessToken ? pendingWrites.length : 0;
  ['pending-writes', 'home-pending', 'today-pending'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = n === 0;
    if (n > 0) el.textContent = `${n} ${n === 1 ? 'change' : 'changes'} waiting to sync`;
  });
}

window.addEventListener('online', () => { _flushStep = 0; flushPendingWrites(); _runQuietNow(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && pendingWrites.length) flushPendingWrites();
});

// The whole request — headers AND body — inside one timeout. A connection that
// delivers headers and then stalls used to clear the timer and hang on
// res.json() forever, holding a lane. A 429's body is never read.
async function _fetchJson(url, init, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    _noteRateHeaders(res);
    if (res.status === 429) return { res, json: null };
    let json = null;
    try {
      json = await res.json();
    } catch (e) {
      if (ctrl.signal.aborted) {
        const err = new Error('AniList response stalled');
        err.name = 'AbortError';
        throw err;
      }
      // Not JSON (a proxy's error page): json stays null, read as transient.
    }
    return { res, json };
  } finally {
    clearTimeout(timer);
  }
}

// ============ REQUEST BUDGET ============
// AniList limits requests per minute, per IP, and says so in its docs
// (https://docs.anilist.co/guide/rate-limiting): normally 90 a minute, but
// while the API is in its "degraded state" — as it has been for a long time
// now — 30. Going over earns a ONE-MINUTE lockout in which every request is
// refused with a 429. There is a separate burst limiter as well, for many
// requests in a very short time.
//
// So the client keeps its own count and stays under the limit instead of
// discovering it by being locked out:
//   - a sliding window of request START times, and a budget below the limit
//     with headroom (other tabs, a clock that isn't AniList's)
//   - three priorities: writes, which are never starved and keep a small
//     reserve of the budget to themselves; reads the user is waiting on, which
//     queue for budget rather than fire into a lockout; and speculative reads
//     (prefetch, idle preload, background refreshes), which only run while the
//     window is comfortably under budget and are DROPPED, not queued, when
//     they can't run soon — unless someone the user is waiting on joins them,
//     which promotes them (see _upgrade)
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
  suspectBlockMs: 5 * 1000,   // a CORS-less refusal that is probably a 429 (first sighting)
  suspectWindowMs: 30 * 1000, // suspicions further apart than this are separate blips
  nearShare: 0.6,        // "near the limit", for reading a bare network error as a 429
  flushBaseMs: 8000,     // first retry of a write that failed while online (then backs off)
  quietBaseMs: 12000,    // first quiet background retry of a failed read (then backs off)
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
let _blockedUntil = 0;      // a real 429: nothing goes
let _softBlockedUntil = 0;  // a suspected one: reads wait, writes don't
let _suspectStreak = 0;
let _lastSuspectAt = 0;
let _active = 0;
let _activeLow = 0;
let _seq = 0;
const _queue = [];      // { flight, prio (live, from the flight), seq, at, finish(started) }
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
// queued could. Called on every enqueue, release, abort, upgrade and block change.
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
    const softBlocked = now < _softBlockedUntil;
    _queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq);
    for (let i = 0; i < _queue.length; i++) {
      const w = _queue[i];
      // A suspected (unconfirmed) rate limit holds reads only. A save is one
      // request the user is waiting to see confirmed, and a single dropped
      // connection used to freeze it for twenty seconds.
      if (softBlocked && w.prio !== PRIO_WRITE) { wakeAt = Math.min(wakeAt, _softBlockedUntil); continue; }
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

// Resolves true when the flight may start an attempt, false when it was
// dropped (speculative, couldn't run soon) or cancelled through its signal
// before it started — a superseded search or season costs no budget at all.
// The queue item reads its priority from the flight, so promoting the flight
// promotes a request that is already waiting.
function _acquire(flight) {
  const signal = flight.ctrl.signal;
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const w = { flight, seq: ++_seq, at: Date.now(), finish: null, get prio() { return flight.prio; } };
    const onAbort = () => {
      const i = _queue.indexOf(w);
      if (i === -1) return;
      _queue.splice(i, 1);
      w.finish(false);
      _pump();
    };
    w.finish = (started) => {
      signal.removeEventListener('abort', onAbort);
      // Which lane it took, for _release — the flight may be promoted mid-request.
      if (started) flight.lane = flight.prio;
      resolve(started);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    _queue.push(w);
    _pump();
  });
}

function _release(flight) {
  _active -= 1;
  if (flight.lane === PRIO_LOW) _activeLow -= 1;
  flight.lane = null;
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
function _softBlockFor(ms) {
  const until = Date.now() + Math.min(Math.max(ms, 500), RATE.blockCapMs);
  if (until > _softBlockedUntil) _softBlockedUntil = until;
  setTimeout(_pump, _softBlockedUntil - Date.now() + 5);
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

// But it is only a guess, and one dropped connection (a wifi-to-cellular
// handover) looks identical. So the first sighting holds reads for a few
// seconds; only repeated sightings close together escalate, toward the full
// lockout. Writes are never held by a guess.
function _suspectRateLimit() {
  const now = Date.now();
  if (now - _lastSuspectAt > RATE.suspectWindowMs) _suspectStreak = 0;
  _lastSuspectAt = now;
  _suspectStreak += 1;
  const ms = _suspectStreak === 1 ? RATE.suspectBlockMs
    : _suspectStreak === 2 ? RATE.suspectBlockMs * 4
      : RATE.defaultBlockMs;
  _softBlockFor(ms);
}

// For the UI. `waitUntil` is when the first request someone is waiting on can
// go — either a 429 block, or our own pacing when the window is full.
let _lastStatusSig = '';
function apiStatus() {
  const now = Date.now();
  const waiting = _queue.filter((w) => w.prio !== PRIO_LOW);
  const blocked = Math.max(_blockedUntil, waiting.some((w) => w.prio !== PRIO_WRITE) ? _softBlockedUntil : 0);
  let waitUntil = 0;
  if (waiting.length) {
    const first = waiting.reduce((a, b) => (b.prio < a.prio || (b.prio === a.prio && b.seq < a.seq) ? b : a));
    waitUntil = Math.max(blocked, _slotAt(_capFor(first.prio), now));
  }
  return {
    blockedUntil: blocked > now ? blocked : 0,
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

// What a successful write invalidates: only the list itself, whose membership
// may really have changed and which is the one view that must be
// authoritative. Everything else is PATCHED (patchCachedListEntry), not
// invalidated — marking everything stale made the next browse fire a refresh
// per cached key, trip the rate limiter, and stop the app loading.
//
// Marked stale, NOT deleted: a write is usually the tail of a burst of
// activity, so the refetch that follows is the request most likely to be
// rate-limited, and the old list served instantly (with a refresh behind it)
// beats being told the list is empty.
//
// It also moves the write epoch, so a list read that was in flight when the
// write landed isn't cached as fresh (see _land).
function invalidateAfterWrite() {
  _writeEpoch += 1;
  Object.keys(cache).forEach((k) => {
    if (k.includes('MediaListCollection')) cacheExpires.set(k, 0);
  });
  schedulePersist([]);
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

// Mutations that are safe to send twice: an absolute SET of a list entry, or
// its deletion. Anything else (ToggleLikeV2, SaveActivityReply, follows,
// favourites) is sent at most once unless AniList provably refused it.
function _isIdempotentMutation(query) {
  const calls = [...query.matchAll(/\b([A-Z]\w*)\s*\(/g)].map((m) => m[1]);
  return calls.length > 0 && calls.every((c) => c === 'SaveMediaListEntry' || c === 'DeleteMediaListEntry');
}

// ============ QUIET RETRIES ============
// A read that failed but had a stale copy to show (or a caller waiting to
// repaint) is tried again in the background, on a slow jittered backoff,
// instead of leaving the old copy up until the user thinks to tap Retry.
const QUIET_MAX_TRIES = 4;
const _quiet = new Map();   // key -> { query, variables, subs, tries, timer }

function _scheduleQuietRetry(key, query, variables, subs) {
  let q = _quiet.get(key);
  if (!q) { q = { query, variables, subs: new Set(), tries: 0, timer: null }; _quiet.set(key, q); }
  subs.forEach((fn) => q.subs.add(fn));
  if (q.timer || q.running) return;
  if (q.tries >= QUIET_MAX_TRIES) { _quiet.delete(key); return; }
  const delay = RATE.quietBaseMs * Math.pow(2, q.tries) * (0.75 + Math.random() * 0.5);
  q.timer = setTimeout(() => _runQuiet(key), delay);
}

async function _runQuiet(key) {
  const q = _quiet.get(key);
  if (!q) return;
  q.timer = null;
  q.running = true;
  q.tries += 1;
  const meta = {};
  const data = await anilist(q.query, q.variables, {
    fresh: true, meta, __quiet: true,
    // Nobody is watching for it: speculative, and the budget may drop it.
    priority: q.subs.size ? undefined : 'low',
  });
  q.running = false;
  if (data && (meta.kind === 'ok' || meta.kind === 'partial')) {
    _quiet.delete(key);
    q.subs.forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });
    return;
  }
  if (isPermanentFailure(meta.kind)) { _quiet.delete(key); return; }
  _scheduleQuietRetry(key, q.query, q.variables, []);
}

// Back on a connection: don't wait out the backoff.
function _runQuietNow() {
  _quiet.forEach((q, key) => {
    if (!q.timer) return;
    clearTimeout(q.timer);
    _runQuiet(key);
  });
}

// ============ anilist() ============
// The one way to talk to AniList. Never throws; always resolves (data or null).
//
// opts:
//   priority: 'high' as for a write: a read the user's own edit is waiting on
//   priority: 'low'  speculative work (prefetch, preload, polls) — runs only
//                    while the request budget is comfortably clear, and is
//                    dropped rather than queued when it can't run soon. If a
//                    normal caller asks for the same key meanwhile, the
//                    request is promoted to normal priority, never dropped
//                    under it.
//   fresh: true      skip the cache read and go to the network. Every Retry
//                    button uses this. A failure still falls back to a stale
//                    copy (meta.stale tells you).
//   cache: false     no cache at all: not read, not written, no stale
//                    fallback. For data that is only meaningful live —
//                    notifications, the unread count.
//   signal           an AbortSignal; aborting it resolves THIS call with null
//                    (meta.kind 'aborted') straight away. The request itself
//                    is cancelled only if nobody else is waiting on it, and
//                    only while it is still queued, so a superseded search or
//                    season spends no budget.
//   onFresh(data)    "tell me when newer data arrives". Called when a
//                    background refresh of the stale copy this call returned
//                    lands, or when a quiet background retry after a failure
//                    finally succeeds. Every caller that passes it is called
//                    (not only the first one to ask for the key), so guard
//                    with your own "am I still the latest request" check.
//   idempotent       mutations only. Default: true for SaveMediaListEntry /
//                    DeleteMediaListEntry, false for everything else. A
//                    non-idempotent mutation (like, reply, follow) is never
//                    re-sent once it may have reached AniList — a timeout,
//                    a 5xx, a dropped connection end it with
//                    meta.uncertain = true; only a 429 (provably refused)
//                    is retried. Re-read the state before trying again.
//   meta             an object this call fills in:
//                      kind   how it ended: 'ok', 'partial' (some aliases
//                             failed; not cached), 'cache' (fresh hit),
//                             'stale' (stale copy returned, refresh running
//                             behind it), or a failure: 'permanent',
//                             'notfound', 'auth', 'transient', 'network',
//                             'ratelimit', 'dropped', 'aborted'
//                      stale  true when the data returned is an old copy —
//                             either 'stale' above, or a failure that fell
//                             back to the cache (kind is then the failure)
//                      age    with stale: roughly how old the copy is, in ms
//                      uncertain  a mutation that may or may not have landed
//
// Related, for views:
//   mutateList(query, vars)   list writes: ordered per show, queued when
//                             AniList can't be reached (see its comment for
//                             the { data, queued, offline, message } result)
//   pendingWriteCount()       writes waiting to sync; flushPendingWrites()
//                             sends them now
//   apiStatus()               budget / rate-limit state for "waiting" copy
//   window 'anilog-api-status'  apiStatus() changed
//   window 'anilog-list-entry'  { mediaId, entry, source } after any list
//                             write is applied to the caches — source 'live',
//                             'queued' (optimistic) or 'replay'; entry null
//                             for a removal. Repaint a detail page from it.
async function anilist(query, variables = {}, opts = {}) {
  const isMutation = query.trim().startsWith('mutation');
  const callerPrio = isMutation ? PRIO_WRITE : (opts.priority === 'low' ? PRIO_LOW : opts.priority === 'high' ? PRIO_WRITE : PRIO_READ);
  const meta = opts.meta || {};
  const useCache = !isMutation && opts.cache !== false;
  const onFresh = typeof opts.onFresh === 'function' ? opts.onFresh : null;
  // Auth/pub split so we don't leak personal data across sign-in / sign-out
  const key = (state.accessToken ? 'auth:' : 'pub:') + query + JSON.stringify(variables);

  if (opts.signal && opts.signal.aborted) { meta.kind = 'aborted'; return null; }

  if (useCache && !opts.fresh && isUsableData(cache[key])) {
    // Only a usable copy counts as cached. A null used to: `null !== undefined`,
    // so a failure stored as the answer was served as a fresh hit.
    const exp = cacheExpires.get(key) || 0;
    _lastUsed.set(key, Date.now());
    // 1) Fresh cache hit — return immediately, no network at all
    if (exp > Date.now()) { meta.kind = 'cache'; meta.stale = false; return cache[key]; }

    // 2) Stale-while-revalidate: return the old copy to EVERY caller at once,
    //    and refresh it behind them. A refresh nobody is watching for is
    //    speculative and goes on the low lane. Two kinds are not: a key a
    //    write explicitly expired (exp 0 — the list after an add), and one
    //    whose caller will repaint from it (onFresh). Those are the user's own
    //    data catching up.
    // A write-expired key is refreshed at normal priority even for a
    // low-priority caller (the list counts): after a status change it is the
    // one read that must not be dropped.
    const bgPrio = exp === 0 ? PRIO_READ
      : (onFresh && callerPrio !== PRIO_LOW) ? PRIO_READ : PRIO_LOW;
    let flight = inflight.get(key);
    if (!flight) flight = _startFlight(key, query, variables, { prio: bgPrio, background: true, useCache, isMutation });
    else {
      _upgrade(flight, bgPrio);
      // Someone with no signal now relies on it landing.
      flight.background = true;
    }
    // Every caller's hook, not just the first: boot asks for the list twice,
    // and only the later request is still on screen when the refresh lands.
    if (onFresh) flight.subs.add(onFresh);
    meta.kind = 'stale';
    meta.stale = true;
    meta.age = _ageOf(key);
    return cache[key];
  }

  // 3) The network. Reads share one request per key.
  let flight = isMutation ? null : inflight.get(key);
  if (flight) _upgrade(flight, callerPrio);
  else {
    flight = _startFlight(isMutation ? null : key, query, variables, {
      prio: callerPrio, useCache, isMutation, quiet: !!opts.__quiet,
      idempotent: isMutation ? (opts.idempotent ?? _isIdempotentMutation(query)) : true,
    });
  }
  return _join(flight, query, variables, opts, meta, callerPrio);
}

function _ageOf(key) {
  const exp = cacheExpires.get(key) || 0;
  return exp ? Math.max(0, Date.now() - (exp - CACHE_TTL_MS)) : null;
}

// Promote a flight (and its queue position) when someone more important
// joins it. A tap on a card whose prefetch was still queued on the low lane
// used to join the prefetch, which was then dropped: "Couldn't load details".
function _upgrade(flight, prio) {
  if (prio < flight.prio) { flight.prio = prio; _pump(); }
}

// One network request for one key, shared by everyone who asks while it runs.
function _startFlight(key, query, variables, o) {
  const flight = {
    key, prio: o.prio, ctrl: new AbortController(), background: !!o.background,
    interest: 0, subs: new Set(), retrySubs: new Set(), meta: {}, epoch: _writeEpoch, lane: null,
  };
  const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json' };
  if (state.accessToken) headers['Authorization'] = `Bearer ${state.accessToken}`;
  flight.promise = _runAttempts(flight, query, variables, headers, o)
    .catch((e) => {
      console.error('AniLog: request crashed', e);
      flight.meta.kind = flight.meta.kind || 'network';
      return null;
    })
    .then((data) => _land(flight, query, variables, data, o));
  if (key) inflight.set(key, flight);
  return flight;
}

// A flight's result, before any caller sees it: cache it (with local edits
// replayed over it), notify onFresh subscribers, or schedule a quiet retry.
function _land(flight, query, variables, data, o) {
  if (flight.key && inflight.get(flight.key) === flight) inflight.delete(flight.key);
  const m = flight.meta;
  if (o.isMutation) return data;
  const good = data && (m.kind === 'ok' || m.kind === 'partial');
  if (good) {
    _overlayLocal(data, flight.epoch, flight.key);
    // Partial data: one alias failed and the rest are fine. The Search tab
    // carries nine carousels in one request — the eight that loaded should
    // still render. But the null is an error, not an answer, so the
    // response is NOT cached: storing it would serve that hole as fresh.
    if (m.kind === 'ok' && o.useCache) {
      // A list read that crossed a write may be missing what the write added;
      // keep it, but due for a refresh.
      const raced = flight.epoch !== _writeEpoch && flight.key.includes('MediaListCollection');
      _cacheSet(flight.key, data, raced ? 0 : Date.now() + CACHE_TTL_MS);
    }
    flight.subs.forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } });
    return data;
  }
  const transient = m.kind === 'network' || m.kind === 'transient' || m.kind === 'ratelimit';
  const watchers = [...flight.subs, ...flight.retrySubs];
  if (o.useCache && !o.quiet && transient && (watchers.length || (m.stale && flight.prio !== PRIO_LOW))) {
    _scheduleQuietRetry(flight.key, query, variables, watchers);
  }
  return data;
}

// One caller's view of a shared flight: its own abort, its own meta.
function _join(flight, query, variables, opts, meta, callerPrio) {
  const sig = opts.signal;
  flight.interest += 1;
  if (typeof opts.onFresh === 'function') flight.retrySubs.add(opts.onFresh);
  return new Promise((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      meta.kind = 'aborted';
      // Cancel the request only when nobody is left waiting on it.
      flight.interest -= 1;
      if (flight.interest <= 0 && !flight.background) flight.ctrl.abort();
      resolve(null);
    };
    if (sig) sig.addEventListener('abort', onAbort, { once: true });
    flight.promise.then((data) => {
      if (settled) return;
      settled = true;
      if (sig) sig.removeEventListener('abort', onAbort);
      Object.assign(meta, flight.meta);
      // The flight was dropped (low lane) or cancelled (its other callers all
      // left) but this caller still wants an answer: ask again on its own.
      const k = flight.meta.kind;
      const rejoins = opts.__rejoins || 0;
      if ((k === 'dropped' || k === 'aborted') && callerPrio !== PRIO_LOW && rejoins < 2) {
        resolve(anilist(query, variables, { ...opts, meta, __rejoins: rejoins + 1 }));
        return;
      }
      resolve(data);
    });
  });
}

const _backoff = (attempt) => 500 * Math.pow(2, attempt - 1) * (0.6 + Math.random() * 0.8);

async function _runAttempts(flight, query, variables, headers, o) {
  const meta = flight.meta;
  const isMutation = o.isMutation;
  // May this request be sent again after it might have reached AniList?
  const canResend = !isMutation || o.idempotent;
  // navigator.onLine is a HINT, never a veto.
  //
  // v4.86 short-circuited on `onLine === false` and returned straight away.
  // Chrome on Android gets it wrong often enough — VPNs, captive portals, a
  // network handover — and when it did, the app issued zero requests and
  // rendered nothing at all. So still try. A browser claiming to be offline
  // just doesn't get the full retry ladder: one attempt, and the stale-cache
  // fallback below catches it.
  const likelyOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const MAX_ATTEMPTS = likelyOffline ? 1 : 3;
  const sentToken = !!headers.Authorization;
  const viewerQuery = /\bViewer\b/.test(query);
  const body = JSON.stringify({ query, variables });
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
    const started = await _acquire(flight);
    if (!started) { kind = flight.ctrl.signal.aborted ? 'aborted' : 'dropped'; break; }

    let res = null;
    let json = null;
    let netErr = null;
    const timeout = canResend ? (REQUEST_TIMEOUTS_MS[attempt - 1] || 12000) : SINGLE_SHOT_TIMEOUT_MS;
    try {
      ({ res, json } = await _fetchJson(ANILIST, { method: 'POST', headers, body }, timeout));
    } catch (err) {
      netErr = err;
    } finally {
      _release(flight);
    }

    if (netErr) {
      lastErr = netErr;
      kind = 'network';
      if (_looksLikeHiddenRateLimit(netErr)) {
        _suspectRateLimit();
        if (!isMutation) {
          kind = 'ratelimit';
          if (flight.prio === PRIO_LOW) break;
          if (!rateLimitRetried) { rateLimitRetried = true; attempt -= 1; }
          continue;   // the next _acquire waits out the (read-only) block
        }
      }
      // Network failure or timeout. It may have reached AniList, so only a
      // request that is safe to repeat goes again.
      if (!canResend) { meta.uncertain = true; break; }
      if (attempt < MAX_ATTEMPTS) await sleep(_backoff(attempt));
      continue;
    }

    const status = res.status;
    if (status === 429) {
      // Refused outright, so even a non-idempotent mutation can go again.
      kind = 'ratelimit';
      lastErr = new Error('AniList 429: rate limited');
      _blockFor(_retryAfterMs(res));
      // Speculative work isn't worth a minute's wait.
      if (flight.prio === PRIO_LOW) break;
      if (!rateLimitRetried) { rateLimitRetried = true; attempt -= 1; }
      continue;
    }
    _suspectStreak = 0;

    const errors = Array.isArray(json?.errors) ? json.errors : [];
    const errStatus = errors.map((e) => Number(e?.status)).filter(Number.isFinite);
    const errText = errors.map((e) => String(e?.message || ''));
    if (errors.length) console.warn('AniList GraphQL errors:', errors);

    // Auth expired or revoked — sign out. Only on evidence about the TOKEN:
    // an HTTP 401, AniList's "Invalid token", or an "Unauthorized" answer to
    // the Viewer query (which needs nothing but a valid token). AniList also
    // says "Unauthorized." for permission problems — a mutation on something
    // that isn't yours — and treating those as a dead session wiped it.
    // Only when we actually sent a token: signed out, a 401 just means "this
    // needs an account", and signOut() reloads the page, so it would loop.
    const authError = status === 401
      || errText.some((t) => /invalid token/i.test(t))
      || (viewerQuery && (errStatus.includes(401) || errText.some((t) => /unauthori[sz]ed/i.test(t))));
    if (authError && sentToken) {
      meta.kind = 'auth';
      signOut({ expired: true });
      return null;
    }

    const data = json && json.data;
    if (status >= 200 && status < 300 && isUsableData(data)) {
      // Any error, not only a null at the top: a null further down was kept as
      // the answer for fifteen minutes.
      const partial = errors.length > 0;
      if (isMutation) invalidateAfterWrite();
      meta.kind = partial ? 'partial' : 'ok';
      meta.stale = false;
      return data;
    }

    // Everything below is a failure, and none of it is ever cached.
    lastErr = new Error(`AniList ${status}${errText[0] ? ': ' + errText[0] : ''}`);
    if (status === 404 || errStatus.includes(404)) {
      // A definite "doesn't exist". Retrying can't conjure it, and a stale copy
      // of something that's gone would be misleading.
      kind = 'notfound';
      break;
    }
    const serverError = status >= 500 || errStatus.some((s) => s >= 500);
    if (serverError || status === 403 || !json) {
      // Server trouble, or the "API temporarily disabled" 403 — worth a retry
      // with backoff. A body that isn't JSON at all is usually a proxy page.
      kind = 'transient';
      if (!canResend) { meta.uncertain = true; break; }
      if (attempt < MAX_ATTEMPTS) await sleep(_backoff(attempt));
      continue;
    }
    if (status >= 400 || errStatus.some((s) => s >= 400 && s < 500 && s !== 429)) {
      // A validation or permission error: the query itself is refused, and
      // sending it again gets the same answer. Retrying only spends budget.
      kind = 'permanent';
      break;
    }
    // A 2xx with no usable data and no status to say why — unknown, so treat
    // it as passing trouble rather than an answer.
    kind = 'transient';
    if (!canResend) { meta.uncertain = true; break; }
    if (attempt < MAX_ATTEMPTS) await sleep(_backoff(attempt));
  }

  meta.kind = kind;
  if (kind === 'notfound' || kind === 'aborted') return null;
  // All attempts failed. Serve stale cache if we have one — better than blank.
  if (o.useCache && isUsableData(cache[flight.key])) {
    if (kind !== 'dropped') console.warn('AniList: serving stale cache after failure', lastErr);
    meta.stale = true;
    meta.age = _ageOf(flight.key);
    return cache[flight.key];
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

// Everything that belongs to the account goes with it: the cache, edits still
// waiting to sync (which used to replay into the NEXT account's list), search
// history, and which notifications were already shown. Device settings stay.
const ACCOUNT_STORAGE_KEYS = [
  PERSIST_KEY, PERSIST_ACCT_KEY, PENDING_KEY, 'anilog-shown-notif-ids', 'anilog-push-relink', 'anilog-push-copied-at',
];
// opts.expired: AniList ended the session (tokens last a year), not the user.
// Edits it never got are kept: each carries its account, and is only ever sent
// for that one (_belongsHere).
function signOut(opts = {}) {
  const keep = opts.expired === true;
  if (keep) pendingWrites = [...pendingWrites, ..._sending, ..._held.values()];
  state.accessToken = null;
  state.user = null;
  state.recentSearches = [];
  try { savePrefs(); } catch (_) {}
  _sending.clear();
  _held.clear();
  if (!keep) pendingWrites = [];
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  _quiet.forEach((q) => clearTimeout(q.timer));
  _quiet.clear();
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  Object.keys(cache).forEach(k => delete cache[k]);
  cacheExpires.clear();
  _lastUsed.clear();
  _persistJson.clear();
  _journal.length = 0;
  ACCOUNT_STORAGE_KEYS.forEach((k) => { try { localStorage.removeItem(k); } catch (_) {} });
  if (keep) {
    savePendingWrites();
    try { sessionStorage.setItem('anilog-expired', String(pendingWrites.length)); } catch (_) {}
  }
  updatePendingUI();
  window.location.reload();
}
window.signIn = signIn;
window.signOut = signOut;

// Fetch the signed-in viewer's profile + stats, plus the unread notification
// count so the bell badge can render on the first paint without a second
// round-trip. Served from cache when there is one (instant boot); the
// refresh behind it updates the profile and the badge when it lands.
// opts.fresh: from the "Try again" button — skip the cache.
const VIEWER_QUERY = `query {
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
function _takeViewer(viewer) {
  state.user = viewer;
  updateAuthUI();
  if (typeof setNotifBadge === 'function') setNotifBadge(viewer.unreadNotificationCount || 0);
}
async function fetchViewer(opts = {}) {
  if (!state.accessToken) return;
  const data = await anilist(VIEWER_QUERY, {}, {
    fresh: !!opts.fresh,
    onFresh: (fresh) => {
      if (fresh?.Viewer && state.accessToken && (!state.user || state.user.id === fresh.Viewer.id)) _takeViewer(fresh.Viewer);
    },
  });
  if (data?.Viewer) {
    _takeViewer(data.Viewer);
    // Home list + bell badge in parallel — both need state.user in place.
    loadMyList();
    if (typeof initNotifications === 'function') initNotifications();
    window.__anilogViewerFailed = false;
    // The account is known now, so writes queued before it was can be checked
    // against it and sent.
    if (pendingWrites.length) flushPendingWrites();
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
