// Keeping push alive without anyone copying codes.
//
// The sender (tools/send-push.js, on GitHub) can only reach this phone through
// its push subscription, and phones lose those: on this project, about every
// few days. Each time, a new one had to be copied into a GitHub secret by
// hand, and until then every alert bounced.
//
// With automatic repair on, the phone does it. It holds a GitHub key that can
// do one thing, edit this repository's Actions variables, and keeps its own
// subscription in a variable named PUSH_DEVICE_…, encrypted so that only the
// sender (which has the VAPID private key) can read it.
//
// Loaded by the page and by sw.js, so nothing here may touch the page or
// localStorage. What it remembers is in IndexedDB, which both can read:
//   { key, device, endpoint, was, prefs, hello, repairs, linkedAt, error }
const PUSH_VARS_API = 'https://api.github.com/repos/na-MYTHiC/AniLog/actions/variables';
const PUSH_KEY_PAGE = 'https://github.com/settings/personal-access-tokens/new'
  + '?name=AniLog+alerts&description=Lets+AniLog+repair+its+own+notifications'
  + '&target_name=na-MYTHiC&expires_in=none&actions_variables=write';
const PUSH_LINK_INFO = 'anilog-push-link-v1';
// A re-link should show up in the sender's record within an hour (its jobs
// read variables as they start). Past this it is written again.
const PUSH_LINK_SETTLE_MS = 90 * 60 * 1000;

function pushStore(mode, use) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('anilog-push', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('kv', mode);
      const req = use(tx.objectStore('kv'));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}
const getPushLink = () => pushStore('readonly', (s) => s.get('link')).then((r) => r || null, () => null);
const setPushLink = (rec) => pushStore('readwrite', (s) => (rec ? s.put(rec, 'link') : s.delete('link')));

// This phone's name on GitHub. Kept apart from the link, so that turning
// repair off and on, or changing the key, writes over the same variable: two
// of them for one phone would mean every alert twice.
async function pushDeviceId() {
  const known = await pushStore('readonly', (s) => s.get('device'));
  if (known) return known;
  const id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  await pushStore('readwrite', (s) => s.put(id, 'device'));
  return id;
}

function pushB64(bytes) {
  let bin = '';
  new Uint8Array(bytes).forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// VAPID keys travel as base64url; PushManager wants raw bytes.
function urlBase64ToUint8Array(base64) {
  const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
  const raw = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// Same fingerprint as tools/send-push.js: sha256 of the endpoint, 16 hex chars.
async function pushEndpointId(endpoint) {
  const bytes = new TextEncoder().encode(String(endpoint || ''));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}

// Encrypts to the sender's VAPID key; openLink in tools/send-push.js undoes it.
async function sealForSender(value, publicKey = VAPID_PUBLIC_KEY) {
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  const theirRaw = urlBase64ToUint8Array(publicKey);
  const theirs = await crypto.subtle.importKey('raw', theirRaw, curve, false, []);
  const mine = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, mine.privateKey, 256);
  const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: theirRaw, info: new TextEncoder().encode(PUSH_LINK_INFO) },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return JSON.stringify({ v: 1, k: pushB64(await crypto.subtle.exportKey('raw', mine.publicKey)), i: pushB64(iv), d: pushB64(data) });
}

// Writes the variable. Throws an Error with `badKey` set when GitHub refuses
// the key itself, as opposed to being unreachable.
async function writePushVariable(rec, value) {
  const name = `PUSH_DEVICE_${rec.device}`;
  const call = (method, url) => fetch(url, {
    method,
    headers: { Authorization: `Bearer ${rec.key}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, value }),
  });
  let res = await call('PATCH', `${PUSH_VARS_API}/${name}`);
  if (res.status === 404) res = await call('POST', PUSH_VARS_API);
  if (res.ok) return;
  const err = new Error(`GitHub answered ${res.status}`);
  // 403 is also how GitHub says "slow down"; that isn't the key's fault.
  err.badKey = res.status === 401 || res.status === 404
    || (res.status === 403 && res.headers.get('x-ratelimit-remaining') !== '0' && !res.headers.get('retry-after'));
  throw err;
}

// Why this phone had to reconnect, as counts, for finding out what keeps
// breaking it: `lost` (the browser had dropped the subscription), `refused`
// (the push service had), `permission` (notifications were switched off for
// this address and on again). Only counts, because the sender's record is
// public and times would say when the app is used.
function countPushRepair(rec, why) {
  return { ...rec, repairs: { ...rec.repairs, [why]: (rec.repairs?.[why] || 0) + 1 } };
}

// Hands `sub` to the sender and remembers having done so. With it go `was`,
// the codes it replaces, so the sender carries on where those left off, and
// `hello`, a number the sender answers with one test alert when it's new.
async function linkPush(rec, sub, prefs) {
  const p = prefs || rec.prefs || {};
  let was = rec.was || [];
  if (rec.endpoint && rec.endpoint !== sub.endpoint) was = [await pushEndpointId(rec.endpoint), ...was].slice(0, 4);
  const linkedAt = Date.now();
  try {
    await writePushVariable(rec, await sealForSender({ sub: sub.toJSON(), prefs: p, was, hello: rec.hello || 0, repairs: rec.repairs, at: linkedAt }));
  } catch (e) {
    if (e.badKey) await setPushLink({ ...rec, error: 'key' }).catch(() => {});
    throw e;
  }
  const next = { ...rec, endpoint: sub.endpoint, was, prefs: p, linkedAt, error: null };
  await setPushLink(next);
  return next;
}

async function readPushHealth() {
  try {
    const res = await fetch(PUSH_HEALTH_URL, { cache: 'no-store' });
    if (res.ok) return await res.json();
  } catch (e) { /* offline, or the sender hasn't written one yet */ }
  return null;
}

// Looks at the subscription and puts right what can be put right:
//   - gone, though this phone had one: subscribe again
//   - refused by the push service: the browser keeps handing back its dead
//     copy, so throw it away and get a new one
//   - new, or the switches changed: tell the sender, when linked
// `had`: the page knows this phone was subscribed before it could be linked.
async function repairPushNow(reg, { prefs, had }) {
  let rec = await getPushLink();
  const health = await readPushHealth();
  let sub = await reg.pushManager.getSubscription();
  let id = sub ? await pushEndpointId(sub.endpoint) : '';
  const refused = !!sub && (health?.dead || []).includes(id);
  const lost = !sub && (had || !!rec);
  if ((refused || lost) && Notification.permission === 'granted') {
    try {
      if (sub) await sub.unsubscribe();
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,   // required; Chrome rejects silent push
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
      id = await pushEndpointId(sub.endpoint);
      if (rec) { rec = countPushRepair(rec, refused ? 'refused' : 'lost'); await setPushLink(rec); }
    } catch (e) {
      sub = await reg.pushManager.getSubscription().catch(() => null);
    }
  }
  if (rec && sub) {
    const unseen = Array.isArray(health?.subs) && !health.subs.includes(id)
      && Date.now() - (rec.linkedAt || 0) > PUSH_LINK_SETTLE_MS;
    const changed = prefs && JSON.stringify(prefs) !== JSON.stringify(rec.prefs);
    if (rec.endpoint !== sub.endpoint || changed || unseen) {
      try { rec = await linkPush(rec, sub, prefs); } catch (e) { rec = (await getPushLink()) || rec; }
    }
  }
  return { sub, id, rec, health, lost: (lost || refused) && !sub };
}

// The page and the worker can both get here at once, and two at a time would
// each throw away the other's new subscription.
function repairPush(reg, opts = {}) {
  const run = () => repairPushNow(reg, opts);
  return navigator.locks ? navigator.locks.request('anilog-push', run) : run();
}
