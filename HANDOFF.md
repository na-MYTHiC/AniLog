# Handoff

Written 31 December 2026, at v6.9. v6.1 finished the New UI's screens, v6.2
made the three densities clearly different, v6.3 took steps out of everyday
use, v6.4 makes push repair itself, v6.5 makes the app faster, and v6.6 and
v6.7 fix the bugs found by hunting for them (no new screens). v6.8 is 44 accents, the
Paper theme, Home as an option and more startup pages. Update or delete this
file as the work moves on.

## What the owner wants

The best-looking modern anime tracker there is: very easy to use, clean and
fast. The latest request was a complete rebuild of the UI with full creative
freedom, and the old one kept behind a Classic / New switch "just as the
safety net". They then approved finishing every screen in one go, and cleaning
up code or changing language if it helped (it stayed plain JavaScript).

What they've said along the way, which still applies:

- Covers must not get smaller in Spacious, which stays two columns of large
  covers. Compact and Cozy may be smaller, so the three look clearly different.
- No dead space in list rows.
- Search results shouldn't look boxed, and cards in a row shouldn't differ in
  height because one title is longer.
- The highlight on the bottom bar covers the icon and its label.
- It shouldn't look "vibe coded". They want it polished and finished.
- They like problems being found and fixed without being asked first, and are
  happy for research agents to be used.
- Anything taken from outside gets read and checked for malicious code first.

## Where things stand

v6.0 added **New**, which is the default. **Classic** is v5.17; the switch is
Settings → Appearance → Design.

| Screen | State in New |
|---|---|
| Home | Swipeable cards for episodes that are out, one Watched button, Undo, a score prompt on finishing, a button to the streaming service you last used, "Next" once a show is caught up, Coming up, Start from your plans |
| Library | List tabs, posters or rows, a filter, + on posters. Undo on rows and swipes too |
| Show page | Cover-coloured top, +1 that names the episode ("Ep 9", only while one is out) with Undo, every episode of a long show a hundred at a time, where to watch and the trailer near the top, friends' scores |
| Discover | A genre row; the Top 100 numbered on the covers, there and on its own page; format and year on results; + on a poster (here and anywhere a show isn't on the list) adds it to Planning, with Undo |
| Airing | The week as seven days across, whose shows beside the title, "in 3h" on what's soon |
| You | Lit by your first favourite, favourites first, watch time as the headline, statistics without boxes, a status opens that list |
| Notifications | Grouped by day, the show's name first |
| Settings, sheets | On / Off as switches, themes as pictures, a score in one tap |
| Genre, studio, Top 100, character, staff, user pages | Large titles, lit by the first cover, portraits; a user page is List or Statistics |

Still Classic's, restyled: search and its filters, the friends' feed, the sort
and accent sheets.

Density (Compact, Cozy, Spacious) moves everything: covers, spacing, text and
buttons. The owner asked for Spacious to stay as it was at v6.1, Compact to be
properly small and Cozy to sit halfway (v6.2); posters go 4, 3 and 2 across on
a phone. Sizes are drawn for Spacious and scaled by `--k`, `--kc` and `--kt`, at
the top of `styles/new.src.css` and under DENSITY near its end. Look at all
three, and at a 320 px wide phone, after any layout change.

A cover you tap travels to its place on the show page (`flyCover`), unless the
phone asks for reduced motion. Holding the app's icon offers Library, Search and
Airing this week on Android (`shortcuts` in `manifest.json`; `?tab=`).

### Accents, Paper and Home (v6.8)

The owner asked for many more accents in one list, black to white included, and
for those that don't suit the app to go. New has 44: eight rows of five, a row
per colour in rainbow order and darkest to lightest in each (their wish), then
Onyx, Graphite, Silver and Pearl. Lime, Citrus, Fuchsia and Orchid
(the neon ones) went; whoever had one gets Pistachio, Butter, Raspberry or
Lilac. Classic keeps its 24 (`added` and `now` in `THEMES`, `scripts/config.js`).

Black on a dark screen can be a button but not a progress bar. So an accent can
have two colours: `--accent` for bars, rings and text, always visible, and
`--face` for buttons (ACCENT FACES in `new.src.css`). On Light, pale accents use
it too, so Peach is peach rather than brown. A new button filled with the accent
belongs in that list.

Paper is an off-white theme: Light with warm surfaces. `data-theme` stays
`light`, with `data-paper` beside it; ask `isLightTheme()`, not
`state.theme === 'light'`. Classic shows it as Light.
New calls the true-black theme Ink; the code and saved settings say `amoled`.

Settings → Browsing can switch Home off. Library then stands in for it, bell
included. Startup page offers all six pages.

### Push notifications

They kept stopping because the phone's push subscription died every few days
and the new one had to be copied into a GitHub secret by hand. The app even
offered the dead code to copy again. Since v6.4 the app replaces a dead
subscription itself, and with **automatic repair** set up (Settings → Push
notifications, once, by the owner) hands it to the sender too. README, "Push
notifications", has how. It worked for real on 1 January 2027: a dead
subscription was replaced and the alert it had missed arrived five minutes later.

That evening the phone had gone through about five subscriptions in three
hours. The likely cause, not proven: the owner's other web apps (SwingLab,
GolfUtah, JobEstimator) are on the same address, na-mythic.github.io, and
Chrome keeps one notification permission per address, so another app without it
can take it from AniLog. v6.9 counts why each repair was needed: `repairs` in
`push-state.json`. If `permission` and `lost` climb together, that's it, and the
cure is an address of AniLog's own (which means signing in again, and a new
redirect address in AniList's developer settings). Ask the owner first.

### The v6.6 bug hunt

Lists, offline, odd AniList data, dates and navigation were each searched with
a fake AniList that answers only the fields a query asks for. The old fake gave
back more, which hid the worst bug: a friend's score could become yours. The
checks are in `tests/test-edits.js`. Two rules came out of it:

- A cached list row is the viewer's only if `_ownRows(key)` says so.
- An edit is stored before it is sent, and the edit sheet sends only what changed.

Known and left alone: a show on hiatus counts its whole announced run as out,
because AniList gives no next episode to count from. An episode postponed after
the app last loaded counts as out until the next refresh. A season's first
episodes may be missing from Airing → All until AniList marks the show as airing.

### The design in short

The show in front of you lights the room: Home and the show page take their
background from its cover, and everything else is a cool neutral. The one loud
element is the episode number, set huge in wide Mona Sans over the artwork. The
accent only marks what to tap and how far you've got. Colours, corners and type
roles are listed at the top of `styles/new.src.css`.

Reasons worth keeping: the most common complaint about trackers is how many
steps logging takes, then a "next" that's wrong or lists episodes that aren't
out. So logging is one tap, Home never offers an unaired episode, and scoring is
separate from logging. Undo follows a log from Home, a Library poster or the
episode strip, and since v6.1 the show page's +1 and Library's rows too; it goes
away when the save fails or you change the number again, so it can't undo the
wrong thing. The first part of this came from search summaries of reviews and
forum posts, not from user testing.

## What was checked, and what wasn't

- All 22 older suites pass on Classic, and `test-new` passes on New at phone,
  tablet and desktop sizes in all three themes.
- Classic matched v5.17 pixel for pixel on 13 of 14 screens (dark, phone); the
  14th is Settings, which gained the switch. At v6.1, 17 of 18, Settings again.
- **Real AniList has never been reached from a cloud session.** Every test and
  screenshot uses stand-in data and generated art.
- **Not checked on a real phone**, installed or in a browser: the floating bar
  against the iPhone home indicator, the strip under the status bar, swiping,
  how the travelling cover feels, and whether a watch link opens the service's app.
- Since v6.1 every older suite runs on both designs, and GitHub runs them all
  on every push (`.github/workflows/tests.yml`). It warns; it doesn't hold back
  a push to `main`. Checks that mean nothing on one design are printed with
  `--` and a reason: on New, Classic's list styles and the Grid with cover
  colours.

## Speed (v6.5)

Measured with `tools/perf/perf.js`, on stand-in data only. What was slow, and
is held by `test-speed`: every launch loaded a whole season into the hidden
Airing tab; four `:has()` rules on the page's root were checked after every
change; Home and Library were redrawn when AniList sent back the same thing.
`drawHtml()` in `scripts/render.js` is how a list skips a needless redraw. What's
left is mostly drawing covers while scrolling.

## What to do next

1. **What the owner reports from their phone**, before anything else: is the
   text on the Home cards readable over real covers, and does the bottom bar
   sit right?
2. **Has the owner set up automatic repair**, and did the test alert arrive?
   Then watch `push-state.json` on the `push-state` branch for a week.
3. **Ask before removing anything.** The show page has three ways to change
   progress (the list button, +1 and the strip); all three are still there.
4. Later: **decide Classic's future** once New has settled. Keeping both means
   every shared change has to be checked twice.

## Already considered

- **Trimming the main font** (98 KB, kept by the phone after the first visit).
  Mona Sans's licence reserves the name "Mona", so a cut-down copy would have
  to ship under another name. Left alone.
- **Another language** was raised twice (Rust, then "whatever is easiest").
  The app stayed in plain JavaScript. It mostly draws pages and waits on AniList, so a
  rewrite would add a build step for little gain in speed.
- **One design only** was done in v5.17 at the owner's request, then replaced
  by the Classic / New switch, also at their request. The `data-design="modern"`
  attribute in the code is what's left of an earlier switch; it is Classic's
  look, and New builds on it.

## Where to look

- `scripts/new.js`: New's shell, Home, Library, episode strip. Its header lists
  the screens.
- `grep -n UI_NEW scripts/*.js`: everywhere the shared code differs.
- `tests/ui.js`: runs a suite on Classic or on New, with helpers for both.
- `tools/shots/`: screenshots with believable stand-in data.
- `scripts/push-link.js`, `tools/send-push.js`: the two ends of push.
- `README.md`: the AniList client, push notifications, the mobile rules.
