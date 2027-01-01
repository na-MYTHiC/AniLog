# AniLog

Personal anime tracker built on the [AniList](https://anilist.co) GraphQL API.
Vanilla HTML / CSS / JS — no build step, no framework. Deploys as a static site
on GitHub Pages.

## Project Layout

```
AniLog/
├── index.html              # Thin shell — markup + <link>/<script> references
├── sw.js                   # Service worker — app-shell cache, push, updates
├── manifest.json           # PWA manifest (name, icons, display mode)
├── styles/
│   ├── base.css            # Design tokens (colour, density), themes, reset
│   ├── app.css             # Components, layouts, modals, overlays
│   ├── new.src.css         # The New UI's look (source; `$N` = its scope)
│   ├── new.css             # Generated from new.src.css — don't edit
│   ├── modern.src.css      # Classic's look (source; `$M` = its scope)
│   └── modern.css          # Generated from modern.src.css — don't edit
├── scripts/
│   ├── config.js           # Constants — themes, OAuth, GraphQL fragments, sorts
│   ├── push-link.js        # Keeps this phone's push subscription alive; sw.js loads it too
│   ├── state.js             # State object + persistence + OAuth hash bootstrap
│   ├── api.js              # AniList GraphQL client + signIn / signOut / viewer
│   ├── render.js           # Helpers (escapeHtml, pickTitle, …) + renderers
│   ├── new.js              # The New UI: its shell, Home, Library, and what differs elsewhere
│   └── app.js              # All UI — tabs, overlays, detail page, swipe, boot
├── assets/
│   ├── fonts/              # Mona Sans (New), Figtree (Classic), and their licences
│   └── icons/              # icon.svg (source) + the icon-*.png generated from it,
│                           # icon-any-*.png — the glyph on full-bleed black, no
│                           # plate, which Android draws on the launch screen —
│                           # plus badge.svg / badge-96.png — the status-bar glyph
├── CLAUDE.md               # Rules for Claude sessions working here
├── HANDOFF.md              # Where the work stands and what's next
├── tools/
│   ├── shots/              # Screenshots of every screen, on stand-in data
│   ├── perf/               # Times the app on a slowed-down phone, on stand-in data
│   ├── gen-icons.ps1       # Regenerates every icon-*.png natively at each size
│   ├── gen-vapid.sh        # Prints a fresh VAPID keypair for push setup
│   ├── build-new.sh        # Expands new.src.css into new.css
│   ├── build-modern.sh     # Expands modern.src.css into modern.css
│   ├── send-push.js        # One pass of the sender: read AniList, push what's new
│   ├── push-loop.sh        # Runs it every 2 minutes; keeps state on the push-state branch
│   └── push-state.json     # Seed for that state (the live copy is on push-state)
└── .github/workflows/
    └── anilog-push.yml     # Long-running job that polls AniList every 2 minutes
```

### Why three files sit at the root

Not untidiness — each is pinned there:

- **`index.html`** is what GitHub Pages serves as the site root.
- **`sw.js`** must be at the root because a service worker can only control
  URLs at or below its own path. Moved to `assets/sw.js` it would control
  `/assets/` and nothing else, killing offline caching and push. Overriding
  that needs a `Service-Worker-Allowed` header, which Pages cannot send.
- **`manifest.json`** resolves `start_url` and `scope` relative to itself, so
  it stays next to the page it describes.

Scripts share a single global scope (classic `<script>` tags, no modules).
Load order in `index.html` is significant — `config` → `state` → `api` →
`render` → `new` → `app`.

## Tests

```
npm install playwright && npx playwright install chromium     # once
bash tests/run.sh                     # every suite, on Classic and on New
bash tests/run.sh new test-list       # one design, some suites, or both
```

GitHub runs them all on every push, one job per design
(`.github/workflows/tests.yml`). A failed run keeps each suite's full output
as a download. It warns; it doesn't hold back a push to `main`.

Four suites run at a time (`JOBS`), about ten minutes for everything.

`PORT` lets several checkouts (git worktrees, say) each test their own files
at once; `run.sh` refuses to reuse a server that is serving a different
checkout rather than quietly testing the wrong code.

Each suite boots the real app from a local static server and points it at a
fake AniList in `tests/anilist-fake.js` that answers the way the real one
does — `MediaListCollection` split into one list per status, server-side
state that a write actually changes, and failure modes (500, 429, timeout,
malformed JSON, a lying `navigator.onLine`) on demand.

Every suite but `test-new` runs once per design. `tests/ui.js` sets the design
and has what a suite needs where the two differ: `NEW`, `openLibrary(page)`
(New opens on Home, so the list has to be opened first), `homeReady(page)`, and
`skip(name, why)` for a check that means nothing on one of them. Skips are
printed with `--`, so what isn't covered stays visible.

Every one of these exists because something shipped broken:

| suite | guards against |
| --- | --- |
| `regress` | boot, every tab at two densities, grid columns staying equal, a lying `navigator.onLine`, the dead-API state |
| `test-mylist` | My List across every status filter and sort |
| `test-mylist-fresh` | an added show appearing without navigating; a failed list saying so instead of "empty" |
| `test-realflow` | the actual tap-through: detail → Add to list → pick status → Save |
| `test-ratelimit` | a write followed by a rate-limited refetch — must not claim the list is empty |
| `test-poisoned` | upgrading with a stale or corrupt persisted cache |
| `test-addtolist` | the list badge updating everywhere the moment a show is added |
| `test-stampede` | a write not marking the whole cache due for refresh |
| `test-failstates` | no view ever reporting "no results" when the request actually failed |
| `test-newviews` | the push-health verdicts, the weekly schedule (skipping days with nothing airing), a studio's works (filtered by AniList with `isMain`, a failure never reading as an empty studio, empty pages never stalling the loader), Profile (every statistic showing, Favourites, the Following and Followers counts opening a list of people, Settings behind the gear) and a friend's profile (their stats, and their list under the same bar, counts, sort and List Style as yours, read-only), search filters and Profile statistics — including that filter values travel as GraphQL variables, and that a bar with a width actually paints one |
| `test-home` | the list dropdown's counts matching the server (and a failed count never showing zeros), switching list as one request, the Grid style persisting (and the old grid switch migrating to it) with its retry panel spanning the grid, All not repeating custom-list entries, the bell sitting in the bar and scrolling away with it, the first tab being called List, the back gesture closing the top layer then returning to the landing tab and asking before it leaves (through a CloseWatcher, so Chrome has no history navigation to animate, with a history-entry fallback), coming back to List keeping your place without flashing placeholders, steady row heights, and every List Style with and without Cover Colours — including a real swipe repainting in the same style and each Grid card being laid out as a real cell |
| `test-api` | the API client: no failure shape (400, 403, `data: null`, a null `Page`) ever stored — Retry reaches the network, a relaunch loads, a poisoned install heals on boot; a heavy session against a fake enforcing 30/min with a 60s lockout never getting a 429; a 429 blocking every request until `Retry-After`, with the countdown on screen, then loading by itself; a CORS-less refusal backing off; typing and season-stepping costing one request; a show costing two; a write going out while reads wait |
| `test-mobile` | the mobile contract: the notification badge being transparent and monochrome, no horizontal overflow and no touch target under 36px at four phone widths, no text field under 16px, carousels never scroll-snapping (it kills the fling), `[hidden]` beating every component's display rule, closed overlays being invisible rather than just off-screen, the status-bar strip Safari 26 tints from, and no inline styles in the markup |
| `test-core` | the data layer under stress: writes for one show sent in order and coalesced in the offline queue, a newer edit never overwritten by an older queued one, queued writes patching every cached view, the queue cleared on sign-out and never replayed under another account, likes and replies never sent twice, stalled response bodies timing out, a joined low-priority request promoted, every `onFresh` caller called |
| `test-security` | hostile data from AniList (cover colours, image URLs, trailer ids, stream links, HTML in names and text) through every screen: no script runs and no injected style applies |
| `test-nav` | the page stack: whatever opens from inside a page lands on top, and Back (button, gesture, Escape) walks back through each page with its scroll and state intact |
| `test-visual` | contrast of every text token, accent and status colour in light, Paper, dark and AMOLED; the accent list and Snow; safe areas; tap targets; no clipping at Spacious 360 |
| `test-list` | swipes, the edit sheet, Remove and Undo agreeing with the server; one write per show in flight; All sorted across statuses; counts after a status change; rows reachable by keyboard |
| `test-browse` | Search and Seasonal: filters as a draft until applied, counts always the current query's, recent searches only for real searches, Seasonal keeping its pages and scroll, the schedule's day rail, guests and late sign-in on the schedule, the date changing while the app is open |
| `test-shell` | sign-in keeping preferences, the update flow (the new worker controls the page before the banner), a version's cached shell never mixing builds, offline launch, focus moving into each layer and back, push re-link after a change while closed |
| `test-detail-social` | the show page painting without moving, live countdowns, the rate modal, AniList markdown in posts, optimistic likes and replies, every notification type, failures that say so |
| `test-push` | the push sender run for real against a stand-in AniList and push service: nothing lost or repeated after a hiccup, a dead subscription's alerts reaching its replacement; and the phone's side: renewing a dead subscription, automatic repair, a refused key, the switches |
| `test-modern` | preferences saved under the old Classic / Modern switch, contrast for every theme and accent and the genre tags, the +1 on list rows, the trending banners, the bundled font, no sideways scroll at 360 / 393 / 1440px, the desktop sidebar, the show page's order, clear header and details list, the `/` and Ctrl+K search keys |
| `test-edits` | whose data is whose: an edit never picking up a friend's score or losing yours, Remove and Undo whole, the sheet saving only what changed, edits surviving a closed app, an ended session and a second window; episodes coming out and days turning over while the app is open |
| `test-speed` | what made the app slow: the hidden Airing tab loading a whole season at launch, lists and Home redrawn when nothing had changed, `:has()` on the root or body (the browser searches the whole page after every change), a long list too big to keep between launches |
| `test-new` | the New UI: the Classic / New switch, Home's deck (log, Undo, finish, rate, watch link, Next), + to Planning, the travelling cover, launch shortcuts, Library, the show page, long shows, scores, the week, notifications, switches, user pages, hostile text, failures, every size and theme, Paper, accents with their own button colour, Home switched off, startup pages. All the other suites run on both designs |

`tools/perf/perf.js` times every screen with the CPU slowed down and AniList
400ms away. Use it to compare two checkouts on one machine; the numbers mean
nothing on their own.

The recurring bug in this app has been treating a failed request as empty
data. If you add a loader, make it return `null` on failure and render
something the user can retry — never an empty state.

Assert on **computed style**, not on the `hidden` attribute. `hidden` only
sets `display: none` through the UA stylesheet, so any author rule that
declares its own `display` beats it — a test that checked `el.hidden` passed
while four controls were still painted on screen. (`base.css` now carries
`[hidden] { display: none !important }`, but the testing lesson stands.)

## The two designs

Settings → Appearance → Design switches between **New** (the default) and
**Classic** (the app as it was in v5.17). The choice is read once at launch,
and `<html data-ui>` carries it before the first paint; changing it reloads.

New is `scripts/new.js` and `styles/new.src.css` on top of everything Classic
uses. It rebuilds the page before `app.js` attaches, adds Home and Library's
posters, dresses the other screens, and borrows data, writes, the page stack and
the sheets. Search for
`UI_NEW` to find where the shared scripts differ. Its rules are scoped to
`:root[data-ui="new"]`, so Classic can't be changed from there. Edit
`styles/new.src.css`, then run `bash tools/build-new.sh`.

## Classic's look

`base.css` and `app.css` hold the layout and components; `modern.css` sits on
top and gives them their look. Its rules are scoped to
`:root[data-design="modern"]`, an attribute fixed on `<html>`, which is what
gives them the specificity to win.

- The artwork does the colouring: tonal surfaces instead of outlines, space
  instead of dividers, one typeface (Figtree, bundled in `assets/fonts`, SIL
  Open Font License), and the accent kept for things meant for you — an
  episode waiting, your score, the main button.
- From 1024px wide the bottom bar becomes a left sidebar and the app fills the
  window. `/` or Ctrl+K jumps to Search.
- Edit `styles/modern.src.css`, then run `bash tools/build-modern.sh`.
  `test-modern` fails if the generated file is out of date.

## The mobile contract

The app is a phone app, and the things that make it feel like one are easy to
undo by accident, so `test-mobile` holds them:

- **Touch targets.** `--tap` (44px) is the floor for a standalone control.
  `--tap-sm` (36px) is the documented exception for chips and pills that sit
  several to a row, where 44 would force a wrap at 360px and cost more than it
  buys. A segmented-control button is 40px inside its own 44px track.
- **Text fields are 16px or larger.** Safari on iOS zooms the page in when you
  focus anything smaller, and leaves you zoomed. Four fields were under it.
- **`height: 100dvh`, not `100%`.** In a browser tab (as opposed to the
  installed PWA) `100%` resolves against the viewport with the URL bar
  collapsed, so the bottom nav sat below the fold while the bar was showing.
- **`overscroll-behavior: none`** on the document, so over-scrolling a list
  doesn't rubber-band the page or fire pull-to-refresh.
- **`touch-action: manipulation`** on everything tappable, which drops
  double-tap-to-zoom and the tap delay browsers hold while waiting for it,
  plus `user-select: none` so a firm press doesn't select the label.
- **Corners come from the `--radius-*` scale.** A chip in a wrapping or
  scrolling row is a pill; a chip in a fixed grid is a rounded rect.
- **No inline `style` attributes in `index.html`.** Spacing that lives in the
  markup can't follow the density tokens.

## Talking to AniList

Every request goes through `anilist()` in `scripts/api.js`. Two rules matter.

**A failure is never cached.** Only a 2xx whose `data` has something in it is
stored. An error response (`{"data": null}`, `{"Page": null}` next to an
error, a 400 or 403) used to be cached as the answer: served as a fresh hit
for 15 minutes, persisted across relaunches, and handed back to Retry without
touching the network — so whatever season or search happened to fail once
stayed dead. Failures are now classified: a 401 or invalid token signs out, a
400 isn't retried (the query is wrong), a 404 is a definite "doesn't exist",
403 and 5xx retry with backoff, and partial data (one alias of the Search
tab's nine failed) is returned so the rest renders, but not cached. Entries
an older version persisted are dropped at boot. Retry buttons pass
`{ fresh: true }`, and a view that failed retries itself when the device comes
back online or the app returns to the foreground.

**The app keeps itself under AniList's rate limit.** AniList allows 90
requests a minute normally and [30 while degraded](https://docs.anilist.co/guide/rate-limiting),
and going over earns a one-minute lockout. The client counts request starts in
a sliding 60-second window and plans for the degraded limit with headroom: 26
in any minute at most, 23 of them for reads, the rest kept for writes, and
speculative work (hover/touch prefetch, the idle Seasonal preload, background
refreshes) only while the window is under half and dropped when it can't run
soon. Requests start at least 120ms apart for the burst limiter. A 429 sets one
global block from `Retry-After` (else the documented minute) that every
request waits out; a bare network error while near the limit is treated the
same way, since a 429 without CORS headers looks exactly like one. The numbers
are `RATE` at the top of the budget section; raise `limit` if AniList restores
90.

The app also spends less: a show is two requests (core, and everything below
the fold together) plus a low-priority friends row; search is debounced and a
superseded query is cancelled before it spends budget; stepping through
seasons loads only the one you stop on.

**Writes are ordered, safe and honest.** Writes for one show go out one at a
time in the order they were made, and the offline queue keeps one coalesced
write per show, tagged with its account, so an older edit can never land on
top of a newer one or under someone else's token. A write is stored before it
is sent, so closing the app on a bad connection doesn't lose it, and what's
waiting survives AniList ending the session (not signing out by hand). A queued write patches every
cached view at once and replays the same way, firing `anilog-list-entry` so
open pages repaint. Only list saves and deletes are retried blind; a like or a
reply that may have reached AniList is read back instead of sent again.
`mutateList()` returns a `message` to show — "Saved offline" or "Couldn't save
yet — will retry" — and a write that fails while online retries on a backoff.

**A stale copy beats an error.** When a request fails and any copy is cached,
that copy is shown and a quiet background retry runs; the view repaints from
`onFresh` when it lands. Nothing waits forever: the timeout covers reading the
body, and `anilist()` always resolves. Notifications and the unread count are
never cached at all (`{ cache: false }`).

When a view is waiting on the limit it says so — "AniList is limiting
requests — continuing in 40s", or "Pacing requests to stay under AniList's
limit" when it's our own budget — and carries on by itself when it lifts.

## The three list-aware views

Three screens are projections of the same AniList data:

- **Weekly schedule** (Seasonal → Schedule) — a rolling seven days built from
  each show's `nextAiringEpisode`, so every weekly show lands in exactly one
  bucket. The *My List* scope is one `WATCHING_QUERY`; *All airing* is one
  query for the 100 most popular releasing shows. Because `nextAiringEpisode`
  is always in the future, Today holds what is **still to come** today — the
  header says so.
- **Search filters** — one sheet, built from the option lists in `config.js`.
  Every value goes out as a GraphQL variable; nothing is interpolated into
  query text.
- **Profile statistics** — loaded when the tab opens, never at boot, since the
  boot-time `Viewer` call is what everything else waits behind.

A schedule row and a My List row are the same component
(`renderListEntryRow`); `opts.bare` is what a row for a show you don't track
uses, dropping the progress bar, the "behind" count and the swipe targets,
because none of them mean anything without a list entry.

## Auth

OAuth Implicit Grant via AniList:
- Client ID `42596` registered with redirect URL
  `https://na-mythic.github.io/AniLog/`
- Token stored in `localStorage` under `anilog-prefs`
- `state.accessToken` is the auth header source for all authenticated calls

## Push notifications

The in-app poll in `app.js` only fires while a tab is open. Real push needs
something to POST to the push endpoint on a schedule — a device can't schedule
its own. That sender is `.github/workflows/anilog-push.yml`, which is free:
GitHub doesn't bill Actions minutes on public repositories.

The public VAPID key lives in `scripts/config.js` and is already committed —
it's meant to ship in the client. Setup is three repo **secrets**, added at
Settings → Secrets and variables → Actions:

| Secret | Where it comes from |
| --- | --- |
| `VAPID_PRIVATE_KEY` | `bash tools/gen-vapid.sh` — prints both halves. Must pair with the public key in `config.js`; regenerating means replacing both and re-enrolling every device. |
| `ANILIST_TOKEN` | App → Profile → **Show AniList token for setup** → Copy token. The sender reads *your* notifications, so it needs it. |
| `PUSH_SUBSCRIPTION` | Not needed with automatic repair (below). Otherwise App → Profile → **Enable push notifications** → Copy. One blob per device; for several devices store a JSON array of them. |

Order doesn't matter. Until all three exist the workflow exits 0 with a line
saying which are missing, so no run goes red mid-setup.

### Automatic repair

Phones lose push subscriptions. On this project it happened about every few
days through December 2026, and each time alerts stopped until a new code was
copied into the secret by hand; the last one lasted 12 days. So a phone can now
look after its own (`scripts/push-link.js`, used by the page and by `sw.js`):

- **Set-up, once per phone:** Settings → Push notifications → **Set up
  automatic repair**. It opens GitHub's page for a fine-grained key with the
  one permission it needs, *Variables: write*, already filled in. Choose the
  AniLog repository, generate, paste it into the app. The key stays on the
  phone, in IndexedDB. It can't touch code or secrets.
- **What it does:** when the app opens (and at most once an hour as you come
  back to it) it reads the sender's record. If the push service has refused
  this phone's subscription, or it's gone, the app gets a new one and writes it
  to a repository variable, `PUSH_DEVICE_<id>`. On Android the installed app
  may also do this in the background, about twice a day (`periodicsync`).
- **What's in the variable** is the subscription and the three switches,
  encrypted to the VAPID public key (ECDH, HKDF, AES-GCM). Workflow logs on a
  public repository are public; only the sender's private key opens it.
- **The switches under Push notifications** reach the sender this way too.
  Without automatic repair they only cover alerts inside the app.
- **Each repair is counted by cause** (`repairs` in the sender's record):
  `lost`, the browser had dropped the subscription; `refused`, the push service
  had; `permission`, notifications were switched off for the address and on
  again. Counts only, since the record is public.
- A phone that has reinstalled the app gets a new id and needs a new key. The
  old `PUSH_DEVICE_…` variable is harmless and can be deleted on GitHub.

Without it, a dead subscription is still replaced when the app opens, and the
app asks for the new code to be copied across.

### How it stays running

GitHub does not honour a `*/15` schedule. Measured over three weeks, this
workflow's "every 15 minutes" was actually every **2 to 10 hours**, so alerts
arrived hours late — and with a 6-hour age cutoff, anything that aged past it
between runs was never sent. So:

- **One job polls every two minutes for an hour** (`tools/push-loop.sh`), then
  starts its replacement with `gh workflow run`. The schedule (twice an hour)
  is only a watchdog that restarts the chain; a tick that finds a run already
  polling ends in under a minute.
- **State lives on the `push-state` branch**, as one force-pushed commit, not
  on `main`. It holds the last id sent and a health record: when the sender
  last checked, when it last delivered, fingerprints of the subscriptions it
  holds and which of them the push service has refused.
- **Nothing is dropped while delivery is broken.** Each phone has its own mark
  for how far it has got. A failed send stops there and the next pass carries
  on from it; a new subscription starts where the last delivery left off, so
  it gets the last 24 hours.
- **Alerts go out at high urgency.** At normal urgency Android may hold a push
  until the phone is next picked up.
- **A broken setup fails one run, once** (expired AniList token, every
  subscription expired), so GitHub emails about it a single time. While it
  stays broken, jobs end after one pass and restart five minutes later, which
  is what picks up a corrected secret quickly. With
  automatic repair on, a dead subscription only fails a run after a day, since
  opening the app fixes it.
- **The app reads the health record** (Settings → Push notifications) and says
  which of those it is: working, this phone's code isn't the one GitHub holds,
  the token expired, or the sender has stopped.

The AniList token still has to be renewed by hand, about once a year; the app
says when.

### Testing it

Actions → **Send AniLog push notifications** → **Run workflow**. Two ways to
run it:

- **Left unticked** — a normal run. Sends anything new from the last 6 hours,
  same as the cron. Usually logs "Nothing new to send", which is a pass but
  an unsatisfying one.
- **`resend_today` ticked** — replays everything from the last 24 hours,
  ignoring what's already been sent, capped at 20 so a busy day can't bury
  the phone. If AniList has nothing at all in that window it sends one
  synthetic "AniLog test" notification instead, so the run always tells you
  something definite.

A test run never advances `push-state.json`, so it can't cause the next real
run to skip anything. Replayed notifications also get a unique tag suffix —
Android collapses same-tag notifications, so without it a resend of something
already delivered would silently do nothing visible.

Two of the three are copyable from the phone itself, which is the point: push
gets set up on the device that receives it, and a phone has no devtools
console to read `localStorage` with.

Notes:

- **Android / Chrome** accepts push in an ordinary browser tab — installing to
  the Home Screen makes it more reliable but isn't required. On Android 13+,
  Chrome itself also needs notification permission at the OS level, or the
  in-app grant silently goes nowhere.
- Scheduled workflows are best-effort: GitHub delays them under load, so
  `*/15` means "roughly every 15 minutes", occasionally worse. It also
  disables the schedule after 60 days without repo activity.
- **iOS only allows Web Push for a Home Screen PWA**, never a Safari tab. The
  Profile screen detects that case specifically (by user agent) and explains it
  rather than offering a button that can't work; Android never hits that path.
- Subscriptions expire when the app is deleted or push is reset. The sender
  logs that clearly. With automatic repair the phone fixes it; without, you
  copy the new code across.
  The **Copy & open GitHub secret** button in the setup-codes panel goes
  straight to that field, which is the whole re-pairing: tap, paste, save.
- **Updating doesn't need a reinstall.** The registration in `index.html`
  uses `updateViaCache: 'none'` and calls `reg.update()` on every foreground,
  and the worker uses `skipWaiting()` + `clients.claim()`, so backgrounding
  and reopening picks up a new build on its own. Reinstalling is strictly
  worse: it wipes `localStorage` (sign-in) and kills the push subscription,
  forcing the secret to be re-pasted for no gain.
- `tools/push-state.json` tracks the last notification id sent, so nothing goes
  out twice. The workflow commits it when it changes.

## Hosting

GitHub Pages, served from the `main` branch root.

Bump `VERSION` in `sw.js`, the `anilog-build` meta tag in `index.html` (they
must match — the worker refuses to install a shell whose HTML names another
build) and the two visible version strings in `index.html` on every deploy — the service worker keys its cache off `VERSION`, so
without a bump clients keep serving the old build.

How a client picks the new build up: `sw.js` calls `skipWaiting()` on install,
so the new worker always takes over, and the page decides what to do about it
in the `controllerchange` handler: it raises the update banner and lets the
user choose, rather than yanking the page away mid-scroll. The banner only
appears once the new worker controls the page, so its Reload always loads the
new build.

Do **not** move that decision into the worker by dropping `skipWaiting()`.
v4.49 tried it, and it stranded every client running older code: the new
worker sat in `waiting` with nothing able to release it, and the app reported
an update it could never apply. Whatever gates the update has to live on the
page, where new code can always override old.
