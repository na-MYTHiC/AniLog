// AniLog service worker — minimal app-shell cache.
//
// One cache per build (VERSION), filled whole at install and never written
// with another build's files. That is what keeps the HTML, CSS and JS a page
// runs on from the same deploy.
//   - Install precaches the shell and checks that the HTML it got is this
//     build's (the anilog-build meta in index.html carries VERSION). A deploy
//     half-propagated through the CDN, or a stale HTTP cache, fails the
//     install instead of pairing one build's HTML with another's scripts; the
//     next update check simply tries again.
//   - Navigations are served from that cache — no network round trip on
//     launch. They used to be revalidated in the background, which wrote the
//     NEXT build's index.html into THIS build's cache, so a cold start before
//     the new worker took over ran new HTML on old JS. A new build reaches the
//     page only by a new worker installing its own cache (index.html checks
//     for one on load and on every return to the foreground).
//   - Other same-origin files are cache-first; a miss (something that isn't
//     in SHELL) goes to the network and is kept.
//   - Everything else (AniList GraphQL, AniList images) bypasses the worker —
//     no stale data, no gigabytes of cover art.

// The push subscription's upkeep, shared with the page.
importScripts('./scripts/config.js', './scripts/push-link.js');

const VERSION = 'anilog-v143';
const SHELL = [
  './',
  './index.html',
  './styles/base.css',
  './styles/app.css',
  './styles/modern.css',
  './styles/new.css',
  './scripts/config.js',
  './scripts/push-link.js',
  './scripts/state.js',
  './scripts/api.js',
  './scripts/render.js',
  './scripts/new.js',
  './scripts/app.js',
  './manifest.json',
  './assets/fonts/figtree-latin-wght-normal.woff2',
  './assets/fonts/figtree-latin-ext-wght-normal.woff2',
  './assets/fonts/mona-sans-latin-wdth-normal.woff2',
  './assets/fonts/mona-sans-latin-ext-wdth-normal.woff2',
  './assets/icons/icon.svg',
  './assets/icons/icon-76.png',
  './assets/icons/icon-120.png',
  './assets/icons/icon-152.png',
  './assets/icons/icon-167.png',
  './assets/icons/icon-180.png',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/icons/icon-any-192.png',
  './assets/icons/icon-any-512.png',
  './assets/icons/badge-96.png',
];

// The files the app cannot run without. If any of these can't be fetched, the
// install must FAIL rather than activate — see below.
const CRITICAL = SHELL.slice(0, 14);   // './' through './manifest.json'

// Fills this build's cache with the shell.
//
// `cache: 'reload'` forces each request past the browser's HTTP cache. Plain
// addAll() is allowed to satisfy these from the HTTP cache, which on GitHub
// Pages (10-min max-age) can hand the new SW version the exact stale files it
// was created to replace — a new cache name holding old bytes, so the deploy
// silently doesn't take.
//
// The HTML must be this build's: its anilog-build meta has to name VERSION.
// Both copies ('./' and './index.html') are checked, since either can be the
// one a CDN edge still serves from the last deploy.
async function precacheShell() {
  const cache = await caches.open(VERSION);
  const store = async (url) => {
    const res = await fetch(new Request(url, { cache: 'reload' }));
    if (!res.ok) throw new Error(`${url} -> ${res.status}`);
    if (url === './' || url.endsWith('.html')) {
      const html = await res.clone().text();
      if (!html.includes(`<meta name="anilog-build" content="${VERSION}">`)) {
        throw new Error(`${url} is not build ${VERSION}`);
      }
    }
    await cache.put(url, res);
  };

  // Icons and other extras may fail without consequence.
  const optional = SHELL.filter((u) => !CRITICAL.includes(u));
  await Promise.all(optional.map((u) => store(u).catch(() => null)));

  // The shell itself may not. Every failure here used to be swallowed, and
  // because install is followed immediately by skipWaiting() and an activate
  // that deletes the previous cache, one bad moment on mobile data could
  // retire a working worker in favour of one holding a half-built shell — and
  // if index.html was the file that missed, the navigation handler has nothing
  // to serve at all. Throwing fails the install instead, which leaves the
  // existing worker in charge and simply retries on the next update check. A
  // version that can't be fully fetched is not one to switch to.
  await Promise.all(CRITICAL.map(store));
}

self.addEventListener('install', (event) => {
  // A failed install leaves nothing behind: a half-filled cache would sit
  // there unused until the next successful deploy's activate swept it.
  event.waitUntil(precacheShell().catch(async (e) => {
    await caches.delete(VERSION);
    throw e;
  }));
  // Activate as soon as this installs. v4.49 tried holding back so the page
  // could offer a choice first, and that created a trap: any client running
  // older code had no way to release the waiting worker, so it sat there
  // forever while the app reported an update it could never apply. Deciding
  // WHEN to reload is the page's job (see index.html) — the worker taking
  // over is not the disruptive part, the navigation is.
  self.skipWaiting();
});

self.addEventListener('message', (event) => {
  const type = event.data?.type;
  // Defensive: if a worker ever does end up waiting, the page can release it
  // rather than being stuck again.
  if (type === 'anilog-skip-waiting') self.skipWaiting();
  // Repair app (app.js) has just emptied every cache. Refill this build's
  // now, while online, rather than leave the icons and manifest to 404 the
  // next time the app starts offline. Answers on the port either way, so the
  // page knows when it can reload.
  if (type === 'anilog-recache') {
    const reply = (ok) => event.ports?.[0]?.postMessage({ ok });
    event.waitUntil(precacheShell().then(() => reply(true), () => reply(false)));
  }
});

self.addEventListener('activate', (event) => {
  // Wipe old caches when we deploy a new VERSION
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// ============ WEB PUSH ============
// Delivered by the scheduled sender in .github/workflows/anilog-push.yml.
// This fires even when the app is closed, which is the whole point — the
// in-app poll in app.js only runs while a tab is open.
self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    // Not JSON — fall back to treating the whole body as the message.
    payload = { body: event.data ? event.data.text() : '' };
  }

  const title = payload.title || 'AniLog';
  const options = {
    body: payload.body || '',
    icon: payload.icon || './assets/icons/icon-192.png',
    // The badge is the little status-bar glyph, and Android masks it to a
    // silhouette through the alpha channel — colours are discarded and every
    // opaque pixel becomes solid. icon-192.png sat here, and because its
    // #1e1e28 tile is fully opaque the mask kept the whole square: the status
    // bar showed a white blob rather than a mark. badge-96.png is the same
    // mark drawn white on transparent, with heavier bars so it survives being
    // scaled to ~24dp.
    badge: './assets/icons/badge-96.png',
    // Same tag collapses repeats of the same event instead of stacking
    // duplicates if the sender retries. renotify makes a replacement alert
    // again rather than swapping in silently — without it, a repeat of a tag
    // already on screen updates the text and nothing else.
    tag: payload.tag || 'anilog',
    renotify: true,
    // Android decides heads-up display from the channel's importance, which
    // this cannot override. It does control the buzz.
    vibrate: [80, 40, 80],
    data: {
      url: payload.url || './',
      mediaId: payload.mediaId || null,
      activityId: payload.activityId || null,
      userId: payload.userId || null,
      userName: payload.userName || null,
    },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

// A phone can lose its push subscription, and the sender then posts to a dead
// address. Two chances to put that right without the app being opened:
//   - pushsubscriptionchange. Chrome fires it when notifications are allowed
//     again after having been blocked, not when a subscription just dies, and
//     Safari never does.
//   - periodicsync, which Chrome on Android gives an installed app, about
//     twice a day at best.
// The app itself does the same whenever it's opened (checkPushHealth).
//
// With automatic repair on, that finishes the job. Without it the new code
// still has to be copied to GitHub by hand, so the page is told, and nags.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const before = await getPushLink();
    // Chrome's only reason to fire this. Counted first, so the repair sends it.
    if (before) await setPushLink(countPushRepair(before, 'permission'));
    const { sub, rec } = await repairPush(self.registration, { had: true }).catch(() => ({}));
    if (rec && sub && rec.endpoint === sub.endpoint && !rec.error) return;

    // An open page is told directly. A closed one finds out on its next
    // load all the same: it compares the live endpoint with the one last
    // copied to GitHub (refreshSetupCodes in app.js), since nothing here can
    // write the localStorage flag it reads.
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    clients.forEach((c) => c.postMessage({ type: 'anilog-push-resubscribed' }));

    // Nothing open to tell, and this is exactly the case where the user would
    // otherwise never find out. ?relink=1 opens Settings with the notice up.
    if (!clients.length) {
      await self.registration.showNotification('AniLog alerts need attention', {
        body: before ? 'Tap to turn them back on.' : 'Tap to copy a new code for the PUSH_SUBSCRIPTION secret.',
        icon: './assets/icons/icon-192.png',
        badge: './assets/icons/badge-96.png',
        tag: 'push-relink',
        data: { url: './?relink=1', relink: true },
      });
    }
  })());
});

self.addEventListener('periodicsync', (event) => {
  if (event.tag !== 'anilog-push-repair') return;
  event.waitUntil(getPushLink().then((rec) => rec && repairPush(self.registration)).catch(() => {}));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification.data?.url || './';

  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Prefer focusing a window that's already open — launching a second copy
    // of an installed PWA is jarring and loses whatever state was there.
    const data = event.notification.data || {};
    for (const client of clients) {
      if ('focus' in client) {
        await client.focus();
        // Tell the page what to open, rather than navigating (which would
        // throw away the loaded app). Sent even with no target — the page
        // ignores a message it can't act on.
        if (data.relink) {
          client.postMessage({ type: 'anilog-push-resubscribed', open: true });
          return;
        }
        client.postMessage({
          type: 'anilog-open',
          mediaId: data.mediaId || null,
          activityId: data.activityId || null,
          userId: data.userId || null,
          userName: data.userName || null,
        });
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Only handle same-origin GETs here — AniList API + images go to network.
  if (req.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;

  // HTML navigations: this build's shell, from this build's cache. Not
  // written back from the network — see the header.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      // Scoped to VERSION rather than a bare caches.match(), which searches
      // every cache and could hand back the previous build's shell while the
      // old cache is still being deleted.
      const cache = await caches.open(VERSION);
      const cached = await cache.match('./index.html');
      if (cached) return cached;
      // Nothing cached — Repair app has just emptied it (and is refilling
      // it). The network's copy is served but not kept; the cache is filled
      // again beside it, or the app would never open offline until the next
      // deploy.
      try {
        const res = await fetch(req);
        event.waitUntil(precacheShell().catch(() => null));
        return res;
      } catch (e) {
        return Response.error();
      }
    })());
    return;
  }

  // Same-origin assets: cache-first, then network. Scoped to VERSION for the
  // same reason as the shell above — an unscoped match can serve a previous
  // build's CSS/JS out of a cache that activate() hasn't finished deleting.
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const cached = await cache.match(req);
    if (cached) return cached;
    const res = await fetch(req);
    if (res && res.status === 200) cache.put(req, res.clone());
    return res;
  })());
});
