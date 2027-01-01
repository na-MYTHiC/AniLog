// Polls AniList for new notifications and delivers them as Web Push.
// Run every couple of minutes by tools/push-loop.sh, inside the long-lived
// job in .github/workflows/anilog-push.yml.
//
// Why this exists: the Push API requires *something* to POST to the push
// endpoint — a phone can't schedule its own push. This is that something, and
// on a public repo it costs nothing.
//
// Env (all three are repo secrets — nothing else to configure):
//   ANILIST_TOKEN      AniList access token — reads YOUR notifications
//   VAPID_PRIVATE_KEY  private half of the VAPID keypair
//   PUSH_SUBSCRIPTION  one subscription JSON, or a JSON array of them.
//                      Not needed once a phone links itself (LINKED_VARS)
// and one that isn't a secret:
//   LINKED_VARS        the repository's variables as JSON. A phone with
//                      automatic repair on keeps its own subscription in one
//                      named PUSH_DEVICE_…, encrypted to the VAPID key
//                      (scripts/push-link.js)
//
// The public half is not an input: it's read out of scripts/config.js, which
// already has to carry it for the client. Keeping one copy means the pair can
// never half-update.

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const STATE_PATH = path.join(__dirname, 'push-state.json');
const CONFIG_PATH = path.join(__dirname, '..', 'scripts', 'config.js');
const ANILIST = 'https://graphql.anilist.co';
// Nothing older than this is ever sent — otherwise the first run after a long
// outage would dump a backlog of stale alerts onto the lock screen. A day, not
// the six hours it was: runs used to start up to ten hours apart, and anything
// that aged past six in the gap was silently never sent. Late beats never.
const MAX_AGE_SECONDS = 24 * 60 * 60;
// How many notifications to read per pass. 15 could be outrun by one busy gap.
const PAGE_SIZE = 50;
// A pass with nothing to send still records that it looked, this often, so the
// app can tell "quiet day" from "the sender has stopped".
const HEARTBEAT_SECONDS = 20 * 60;

// ---- Test mode ----
// Set by the workflow's "resend_today" dispatch input. Widens the window to a
// day, ignores the already-sent marker, and — crucially — does NOT advance
// that marker, so a test can't make the next real run skip anything.
const RESEND_TODAY = process.env.RESEND_TODAY === 'true';
// A quiet day shouldn't leave the test ambiguous, so a resend with nothing to
// resend sends this instead. Proves the whole chain end to end.
const TEST_MAX_SEND = 20;

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch (e) {
    return { lastId: 0 };
  }
}

function writeState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n');
}

// A subscription's fingerprint. The state file is public (the app reads it to
// show push health), so it carries this rather than the endpoint itself; the
// app hashes its own endpoint the same way to see whether it's on the list.
function endpointId(sub) {
  return crypto.createHash('sha256').update(String(sub?.endpoint || '')).digest('hex').slice(0, 16);
}

// A broken setup fails the run — a red run is what makes GitHub email about
// it — but only the first time. Every later pass meets the same problem, and
// one email per problem is the point, not one every half hour.
class SetupError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Pulled out of the client config by regex rather than by requiring the file:
// config.js is a classic script that assigns bare globals, so `require` would
// throw. One line, one source of truth.
function readPublicKey() {
  const src = fs.readFileSync(CONFIG_PATH, 'utf8');
  const match = src.match(/const\s+VAPID_PUBLIC_KEY\s*=\s*'([^']*)'/);
  return match ? match[1] : '';
}

// 404/410 mean the subscription is dead (app deleted, push reset). Nothing to
// do automatically — it lives in a secret this can't edit — so say so clearly
// enough to act on.
// While a phone can repair itself, a dead subscription isn't worth an email:
// opening the app fixes it. Only after this long does the run fail.
const LINKED_GRACE_SECONDS = 24 * 60 * 60;

const isExpired = (err) => err.statusCode === 404 || err.statusCode === 410;

function reportSendError(err) {
  if (isExpired(err)) {
    console.error('A subscription has expired — re-enable push in the app and update PUSH_SUBSCRIPTION.');
  } else {
    console.error(`Send failed (${err.statusCode || 'unknown'}): ${err.message}`);
  }
}

function parseSubscriptions(raw) {
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed) ? parsed : [parsed];
}

// ---- Phones that link themselves ----
// The other half of sealForSender in scripts/push-link.js: ECDH between the
// phone's one-off key and the VAPID key, HKDF, AES-GCM.
const LINK_INFO = 'anilog-push-link-v1';
const fromB64 = (s) => Buffer.from(String(s), 'base64url');
function openLink(text, publicKey, privateKey) {
  const { v, k, i, d } = JSON.parse(text);
  if (v !== 1) throw new Error('unknown link version');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(fromB64(privateKey));
  const shared = ecdh.computeSecret(fromB64(k));
  const key = crypto.hkdfSync('sha256', shared, fromB64(publicKey), LINK_INFO, 32);
  const data = fromB64(d);
  const box = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key), fromB64(i));
  box.setAuthTag(data.subarray(-16));
  return JSON.parse(Buffer.concat([box.update(data.subarray(0, -16)), box.final()]).toString('utf8'));
}

// Each is { sub, prefs, was, hello, repairs, at, linked }. A link that can't be read is skipped
// with a note: one bad variable must not silence every other phone.
function linkedDevices(raw, publicKey, privateKey) {
  const out = [];
  let vars = {};
  try { vars = JSON.parse(raw || '{}') || {}; } catch (e) { console.error('LINKED_VARS is not JSON — ignoring it.'); }
  for (const [name, value] of Object.entries(vars)) {
    if (!/^PUSH_DEVICE_/i.test(name)) continue;
    try {
      const { sub, prefs, was, hello, repairs, at } = openLink(value, publicKey, privateKey);
      if (!/^https:\/\//.test(sub?.endpoint || '') || !sub.keys) throw new Error('no subscription in it');
      out.push({ sub, prefs: prefs || {}, was: Array.isArray(was) ? was : [], hello: hello || 0, repairs: repairs || {}, at: at || 0, linked: true });
    } catch (e) {
      console.error(`Could not read ${name}: ${e.message}`);
    }
  }
  // Newest first, and one per endpoint, or that phone would hear all twice.
  out.sort((a, b) => b.at - a.at);
  return out.filter((d, i) => out.findIndex((o) => o.sub.endpoint === d.sub.endpoint) === i);
}

// The three switches in Settings → Notifications, as sent by a linked phone.
const PREF_OF = {
  AiringNotification: 'episode',
  ActivityReplyNotification: 'reply',
  ActivityReplySubscribedNotification: 'reply',
  ActivityLikeNotification: 'like',
  ActivityReplyLikeNotification: 'like',
};
const wants = (device, n) => (device.prefs || {})[PREF_OF[n.__typename]] !== false;

// Without these a push goes out at normal urgency, which Android may hold back
// until the phone is next picked up. TTL: past a day it's no longer news.
const SEND_OPTIONS = { urgency: 'high', TTL: MAX_AGE_SECONDS, timeout: 20000 };

// Sends `items` (oldest first) to one device and says how far it got. `mark`
// is the id up to which this device is done, so whatever a hiccup at the push
// service holds back goes out on the next pass, and nothing goes out twice.
async function deliver(send, device, items, mark) {
  let sent = 0;
  for (const n of items) {
    const payload = toPayload(n);
    if (payload && wants(device, n)) {
      payload.url = targetUrl(payload);
      try {
        await send(device.sub, JSON.stringify(payload));
        sent += 1;
      } catch (err) {
        reportSendError(err);
        if (isExpired(err)) return { mark, sent, dead: true };
        // 400 and 413 are about this one message; sending it again can only
        // fail again, and would hold up everything behind it.
        if (err.statusCode !== 400 && err.statusCode !== 413) return { mark, sent, failed: true };
      }
    }
    mark = n.id;
  }
  return { mark, sent };
}

// Thrown when AniList is the problem rather than this setup. Distinguished so
// main() can exit quietly instead of failing the workflow — see the bottom of
// the file.
class UpstreamError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchNotifications(token, perPage) {
  // resetNotificationCount:false — reading here must not clear the badge the
  // user sees in the app.
  const query = `
    query {
      Page(page: 1, perPage: ${perPage}) {
        notifications(resetNotificationCount: false) {
          __typename
          ... on AiringNotification {
            id createdAt episode
            media { id title { userPreferred english romaji } coverImage { large } }
          }
          ... on FollowingNotification       { id createdAt context user { id name avatar { large } } }
          ... on ActivityLikeNotification    { id createdAt context activityId user { id name avatar { large } } }
          ... on ActivityReplyNotification   { id createdAt context activityId user { id name avatar { large } } }
          ... on ActivityMentionNotification { id createdAt context activityId user { id name avatar { large } } }
          ... on ActivityMessageNotification { id createdAt context activityId user { id name avatar { large } } }
          ... on ActivityReplyLikeNotification { id createdAt context activityId user { id name avatar { large } } }
          ... on ActivityReplySubscribedNotification { id createdAt context activityId user { id name avatar { large } } }
        }
      }
    }`;

  // Retry transient failures. Without this a single bad minute at AniList
  // killed the whole run: one request, no timeout, and the job sat on an open
  // socket for 60s before the gateway returned 504. The 20s timeout leaves
  // room for all three attempts inside one job.
  const ATTEMPTS = 3;
  let lastFailure = null;

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    let res;
    try {
      res = await fetch(ANILIST, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(20000),
      });
    } catch (e) {
      // Timeout, DNS, connection reset — all upstream, all worth retrying.
      lastFailure = new UpstreamError(`AniList unreachable: ${e.message}`);
      if (attempt < ATTEMPTS) { await sleep(attempt * 3000); continue; }
      throw lastFailure;
    }

    if (!res.ok) {
      // Always read the body before deciding. It has to be drained anyway —
      // an unread response keeps its socket in undici's pool with the event
      // loop pinned open, so the process hangs at the end instead of exiting.
      // Reading it as text costs nothing extra and is the difference between
      // "AniList responded 400" and knowing why.
      const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 300);
      const where = `AniList responded ${res.status}${detail ? ` — ${detail}` : ''}`;

      // 401/403 mean the token is dead: retrying can only produce the same
      // answer, so fail immediately and loudly.
      // AniList also says it as a 400, "Invalid token", which used to be
      // reported as a fault of unknown cause.
      if (res.status === 401 || res.status === 403 || /invalid token/i.test(detail)) {
        throw new SetupError('anilist-token', `${where}. The ANILIST_TOKEN secret has expired or been revoked — copy a new one from the app.`);
      }

      // Everything else gets retried, including 400. A 400 is supposed to mean
      // a malformed query, but this query is a constant — and run #76 got one
      // and failed while the identical request succeeded on the runs either
      // side of it. Whatever AniList means by that, it isn't "your query is
      // wrong", and one attempt shouldn't decide.
      lastFailure = res.status === 429 || res.status >= 500
        ? new UpstreamError(where)   // recovers on its own; a green run
        : new Error(where);          // if it survives every retry, it's ours
      if (attempt < ATTEMPTS) {
        const retryAfter = parseInt(res.headers.get('retry-after') || '0', 10);
        await sleep(retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : attempt * 3000);
        continue;
      }
      throw lastFailure;
    }
    const json = await res.json();
    if (json.errors) throw new Error(`AniList: ${json.errors[0]?.message || 'query failed'}`);
    return json.data?.Page?.notifications || [];
  }

  throw lastFailure || new UpstreamError('AniList unreachable');
}

// Where tapping the notification should land. The app has exactly two
// destinations — a media page and a user profile — and no single-activity
// view, so an activity notification opens the person who caused it. That's
// what tapping the same row inside the app does (handleNotifTap in app.js);
// push should not behave differently.
//
// Encoded into the URL as well as the data payload because a cold start has
// no page to message: the service worker can only call openWindow(url), so a
// target that lives solely in postMessage is lost whenever the app is closed
// — which is most of the time, and the whole point of push.
function targetUrl(p) {
  if (p.mediaId) return `./?media=${p.mediaId}`;
  // Ahead of the user: a like or reply is about the post, not the person.
  if (p.activityId) return `./?activity=${p.activityId}`;
  if (p.userId) return `./?user=${p.userId}&name=${encodeURIComponent(p.userName || '')}`;
  return './';
}

// AniList text can arrive HTML-escaped ("Frieren: Beyond Journey&#39;s End",
// "Tom&amp;Jerry"). A system notification is plain text and shows entities
// literally, so they're decoded here. Named entities beyond the few AniList
// uses are left alone rather than guessed at.
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
function decodeEntities(text) {
  if (typeof text !== 'string') return text;
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    const named = NAMED_ENTITIES[e.toLowerCase()];
    return named === undefined ? m : named;
  });
}

function toPayload(n) {
  const rawTitle = n.media?.title?.english || n.media?.title?.userPreferred || n.media?.title?.romaji;
  const title = decodeEntities(rawTitle) || 'a show you follow';
  const u = n.user;
  const name = decodeEntities(u?.name) || 'Someone';
  const fromUser = (body, tag) => ({
    title: 'AniLog',
    body,
    tag,
    icon: u?.avatar?.large,
    activityId: n.activityId || null,
    userId: u?.id || null,
    userName: u?.name || null,
  });

  switch (n.__typename) {
    case 'AiringNotification':
      return {
        title: 'New episode',
        body: `Episode ${n.episode} of ${title} just aired.`,
        icon: n.media?.coverImage?.large,
        tag: `airing-${n.id}`,
        mediaId: n.media?.id || null,
      };
    case 'FollowingNotification':
      return fromUser(`${name} started following you.`, `follow-${n.id}`);
    case 'ActivityLikeNotification':
      return fromUser(`${name} liked your activity.`, `like-${n.id}`);
    case 'ActivityReplyLikeNotification':
      return fromUser(`${name} liked your reply.`, `replylike-${n.id}`);
    case 'ActivityReplyNotification':
      return fromUser(`${name} replied to your activity.`, `reply-${n.id}`);
    case 'ActivityReplySubscribedNotification':
      return fromUser(`${name} replied to an activity you follow.`, `replysub-${n.id}`);
    case 'ActivityMentionNotification':
      return fromUser(`${name} mentioned you.`, `mention-${n.id}`);
    case 'ActivityMessageNotification':
      return fromUser(`${name} sent you a message.`, `message-${n.id}`);
    default:
      return null;
  }
}

async function main() {
  const { ANILIST_TOKEN, VAPID_PRIVATE_KEY, PUSH_SUBSCRIPTION } = process.env;
  const VAPID_PUBLIC_KEY = readPublicKey();

  const devices = VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY
    ? linkedDevices(process.env.LINKED_VARS, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY) : [];
  const missing = Object.entries({ ANILIST_TOKEN, VAPID_PRIVATE_KEY, PUSH_SUBSCRIPTION: PUSH_SUBSCRIPTION || devices.length })
    .filter(([, v]) => !v)
    .map(([k]) => k);

  // Not configured yet is a normal state, not a failure — exiting 0 keeps the
  // Actions tab green while the secrets are still being filled in, instead of
  // mailing a failure notice every 15 minutes.
  if (missing.length) {
    console.log(`Push not configured yet — missing secret(s): ${missing.join(', ')}.`);
    console.log('See the setup notes in README.md. Nothing to do; exiting cleanly.');
    return;
  }
  if (!VAPID_PUBLIC_KEY) {
    console.log('No VAPID_PUBLIC_KEY in scripts/config.js — nothing to send with. Exiting cleanly.');
    return;
  }

  // Required here rather than at the top so the payload helpers can be loaded
  // (and tested) without the push library installed.
  const webpush = require('web-push');
  webpush.setVapidDetails('https://na-mythic.github.io/AniLog/', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

  const state = readState();
  // A phone's own link comes first: it's newer than what was pasted by hand,
  // and carries the switches.
  for (const sub of parseSubscriptions(PUSH_SUBSCRIPTION)) {
    if (!devices.some((d) => d.sub.endpoint === sub?.endpoint)) devices.push({ sub });
  }
  const subs = devices.map((d) => d.sub);
  const send = (sub, body) => webpush.sendNotification(sub, body, SEND_OPTIONS);

  if (RESEND_TODAY) console.log('TEST MODE: resending the last 24h, ignoring the sent marker.');

  const notifications = await fetchNotifications(ANILIST_TOKEN, PAGE_SIZE);
  if (!notifications.length) console.log('AniList returned no notifications at all.');

  const now = Math.floor(Date.now() / 1000);
  const recent = notifications
    .filter((n) => n && n.id && (n.createdAt || 0) >= now - MAX_AGE_SECONDS)
    .sort((a, b) => a.id - b.id);   // oldest first, so the marks end up correct

  // Advance the marker to the newest id we SAW, not just the ones we sent —
  // otherwise anything skipped by the age cutoff gets re-examined forever.
  const newestSeen = Math.max(...notifications.map((n) => n.id || 0), state.lastId);

  let fresh = recent;
  if (RESEND_TODAY && fresh.length > TEST_MAX_SEND) {
    console.log(`${fresh.length} in the last 24h — sending the newest ${TEST_MAX_SEND} so the phone isn't buried.`);
    fresh = fresh.slice(-TEST_MAX_SEND);
  }

  // A quiet day would otherwise end the test with "nothing to send", which
  // proves nothing. Send a synthetic one so the result is never ambiguous.
  if (RESEND_TODAY && !fresh.length) {
    console.log('Nothing on AniList in the last 24h — sending a synthetic test notification instead.');
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
    const payload = {
      title: 'AniLog test',
      body: `Push is working. Sent ${stamp} UTC.`,
      tag: `test-${Date.now()}`,
      url: './',
    };
    let ok = 0;
    for (const sub of subs) {
      try {
        await send(sub, JSON.stringify(payload));
        ok += 1;
      } catch (err) {
        reportSendError(err);
      }
    }
    console.log(`Test notification sent to ${ok}/${subs.length} subscription(s).`);
    return;   // never touches the marker
  }

  // Android collapses same-tag notifications. On a resend the tags match ones
  // already delivered, so without a new one the test would look like nothing
  // arrived. It never touches the marks either, or it would suppress the real
  // send of anything it just replayed.
  if (RESEND_TODAY) {
    let count = 0;
    for (const n of fresh) {
      const payload = toPayload(n);
      if (!payload) continue;
      payload.url = targetUrl(payload);
      payload.tag = `${payload.tag}-retest-${Date.now()}`;
      for (const sub of subs) {
        try { await send(sub, JSON.stringify(payload)); count += 1; } catch (err) { reportSendError(err); }
      }
    }
    console.log(`Sent ${count} notification(s) across ${subs.length} subscription(s). Test mode — nothing recorded.`);
    return;
  }

  // One mark per device, so a phone that misses something gets it later
  // without the others hearing it twice. A device not seen before starts where
  // the code it replaces left off, or failing that the last delivery to
  // anyone: that is what a re-linked phone missed.
  const marks = {};
  const dead = [];
  const greeted = [];
  let sent = 0;
  let pending = false;   // something is still waiting to be delivered
  for (const device of devices) {
    const id = endpointId(device.sub);
    const before = [id, ...(device.was || [])].find((k) => state.marks?.[k] !== undefined);
    const from = before ? state.marks[before] : state.lastId;
    let gone = false;
    if (device.hello) greeted.push(device.hello);
    if (device.hello && !(state.greeted || []).includes(device.hello)) {
      // The answer to "did that work?" just after setting it up.
      try {
        await send(device.sub, JSON.stringify({ title: 'AniLog', body: 'Alerts are working on this phone.', tag: 'push-linked', url: './' }));
      } catch (err) {
        reportSendError(err);
        gone = isExpired(err);
        greeted.pop();   // tried again next time
      }
    }
    const items = recent.filter((n) => n.id > from);
    const res = gone ? { mark: from, sent: 0, dead: true } : await deliver(send, device, items, from);
    sent += res.sent;
    const wasDead = !items.length && (state.dead || []).includes(id);
    if (res.dead || wasDead) dead.push(id);
    if (res.dead || res.failed) pending = true;
    marks[id] = res.dead || res.failed ? res.mark : newestSeen;
  }
  if (sent) console.log(`Sent ${sent} notification(s) across ${subs.length} subscription(s).`);

  // With no phone reachable the shared mark stays put, so re-linking delivers
  // the last day's worth. It used to advance regardless, and everything that
  // arrived while the subscription was dead was thrown away.
  const ids = subs.map(endpointId);
  const live = ids.filter((id) => !dead.includes(id));
  const expired = !live.length;
  const lastId = live.length ? Math.max(...live.map((id) => marks[id])) : (pending ? state.lastId : newestSeen);
  const error = expired ? 'subscription-expired' : (pending && !sent && live.every((id) => marks[id] !== newestSeen) ? 'send-failed' : null);
  const errorSince = error ? (state.error === error && state.errorSince) || now : null;

  // What the app's push-health line reads. `subs` are fingerprints of the
  // subscriptions held here; `dead` the ones the push service has refused.
  const next = {
    lastId, marks, checkedAt: now, sentAt: sent ? now : (state.sentAt || null),
    subs: ids, dead, greeted, error, errorSince,
    // How often linked phones had to reconnect, and why (countPushRepair).
    repairs: devices.filter((d) => d.linked).map((d) => Object.fromEntries(
      ['lost', 'refused', 'permission'].map((k) => [k, Number(d.repairs[k]) || 0]))),
    reported: !!error && state.error === error && state.reported !== false,
  };

  let report = false;
  if (expired && !next.reported) {
    const grace = devices.some((d) => d.linked) ? LINKED_GRACE_SECONDS : 0;
    report = now - errorSince >= grace;
    next.reported = report;
  }

  // Unchanged but for the time: only worth a write as a heartbeat.
  const same = (o) => JSON.stringify({ ...o, checkedAt: 0 });
  if (same(next) !== same(state) || now - (state.checkedAt || 0) >= HEARTBEAT_SECONDS) writeState(next);
  if (report) {
    console.error('Every push subscription has expired. Open AniLog: with automatic repair on, it fixes this by itself. Otherwise copy the new code from Settings → Push notifications into the PUSH_SUBSCRIPTION secret. Notifications from the last 24 hours will be delivered once it is.');
    process.exit(1);
  }
}

module.exports = { toPayload, decodeEntities, targetUrl, openLink, linkedDevices, deliver };
if (require.main !== module) return;

main().catch((err) => {
  console.error(err.message);
  if (err instanceof SetupError) {
    // Record it for the app, and fail the run only the first time it's seen.
    const state = readState();
    const first = state.error !== err.code;
    writeState({ ...state, checkedAt: Math.floor(Date.now() / 1000), error: err.code });
    process.exit(first ? 1 : 0);
  }
  // AniList being down is not a broken setup, and this runs on a schedule —
  // the marker hasn't moved, so the next run picks up whatever was missed.
  // Failing the job here just emails "all jobs have failed" for a hiccup
  // nobody needs to act on. A red run should mean something is genuinely
  // wrong: expired token, bad VAPID key, malformed subscription.
  if (err instanceof UpstreamError) {
    console.error('Transient upstream failure — skipping this run, the next one will catch up.');
    // Exit explicitly rather than returning. Falling off the end waits for the
    // event loop to drain, and a half-finished HTTP client can keep it alive
    // indefinitely — a hung job is worse than the failed one this replaces.
    process.exit(0);
  }
  // Anything else is ours too (bad VAPID key, malformed subscription), and
  // gets the same once-only red run.
  const code = `error: ${String(err.message).slice(0, 120)}`;
  const state = readState();
  const first = state.error !== code;
  writeState({ ...state, checkedAt: Math.floor(Date.now() / 1000), error: code });
  process.exit(first ? 1 : 0);
});
