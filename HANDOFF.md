# Handoff

Written 31 December 2026, at v6.0 (commit `3e3dad5`), and checked against the
code the same day. v6.0 is what's live on `main`; nothing but notes and tools
has changed since. Nothing is half done. Update or delete this file as the work
moves on.

## What the owner wants

The best-looking modern anime tracker there is: very easy to use, clean and
fast. The latest request was a complete rebuild of the UI with full creative
freedom, and the old one kept behind a Classic / New switch "just as the
safety net". It's now becoming a project so the rest can be done properly.

What they've said along the way, which still applies:

- Covers must not get smaller. Spacious stays two columns of large covers.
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
| Home | New. Swipeable cards for episodes that are out, one Watched button, Undo, a score prompt on finishing, Coming up, Start from your plans |
| Library | New. List tabs, posters or rows, a filter, + on posters. The rows are Classic's row, restyled |
| Show page | New top half: cover-coloured background and a tappable episode strip. Synopsis, relations, characters and the rest are Classic's |
| Discover | Classic's search and rows, restyled, plus a genre row |
| Airing | Classic's schedule and season grid, restyled, week first |
| You | Classic's profile, stats and activity feed, restyled and joined by a Profile / Friends switch |
| Settings, notifications, edit and rating sheets, genre, studio, character, staff and user pages | Classic's, restyled only |

So the rebuild is complete for the screens used daily, and a restyle for the
rest.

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
episode strip; the +1 on the show page and on Library's rows still has none,
unless it finishes the show from a Library row. That came from search summaries
of reviews and forum posts, not from user testing.

## What was checked, and what wasn't

- All 22 older suites pass on Classic, and `test-new` passes on New at phone,
  tablet and desktop sizes in all three themes.
- Classic matched v5.17 pixel for pixel on 13 of 14 screens (dark, phone); the
  14th is Settings, which gained the switch.
- **Real AniList has never been reached from a cloud session.** Every test and
  screenshot uses stand-in data and generated art.
- **Not checked on a real phone**, installed or in a browser: the floating bar
  against the iPhone home indicator, the strip under the status bar, swiping.
- With `ANILOG_UI=new`, 16 of the 22 older suites fail and 6 pass (addtolist,
  api, failstates, mobile, nav, stampede). Nearly all of it is the suite
  expecting Classic: its list rows on the first screen, its headings, labels
  and look. Those are gaps in coverage for New, not known bugs.
- `visual` did turn up two real, small ones: in dark, three accents (Crimson,
  Midnight, Iris) sit just under 3:1 against New's lighter surfaces, and in
  light the green "success" text lands a hair under 4.5:1.
- **Light theme, show page:** the title is dark text over the lower half of the
  banner, so a dark banner makes it hard to read. Seen in screenshots.

## What to do next

The owner is asked to approve this order before any of it starts. One screen at
a time, one pull request each, and only one thread in New's files at once.

0. **What they report from their phone**, before anything else: is the text on
   the Home cards readable over real covers, and does the bottom bar sit right?
1. **Show page.** Readable title in light; where to watch and the trailer moved
   up from the very bottom; Details stops repeating the facts under the title;
   the strip reaches every episode of a long show (it shows 40 either side of
   where you are); Undo on +1. There are three ways to change progress (the
   list button, +1 and the strip): ask before removing one.
2. **Discover**: search, results, filters, the rows.
3. **Airing**: the week and the season grid.
4. **You**: profile, stats, favourites, friends' activity.
5. **Notifications**: grouped by day, and what's new marked.
6. **Settings and the sheets** (edit, rate, filters, sort), with the accent and
   success colours above.
7. **Genre, studio, character, staff and user pages.** The screenshot tool has
   no stand-in data for staff yet, so that page shows its error state.
8. **Finish**: Undo on Library's rows, and trim the main font file (98 KB,
   against Classic's 20 KB).

Alongside, in a second thread that stays out of New's files: make the older
suites work on both designs, starting with ratelimit, poisoned and security,
then run the tests on GitHub for every push. The only workflow today is the
notification sender, so nothing stops a broken push to `main`.

Later: **decide Classic's future** once New has settled. Keeping both means
every shared change has to be checked twice.

## Already considered

- **Rewriting in Rust** was raised. The app stayed in plain JavaScript and
  nothing has been converted. It mostly draws pages and waits on AniList, so a
  rewrite would add a build step for little gain in speed.
- **One design only** was done in v5.17 at the owner's request, then replaced
  by the Classic / New switch, also at their request. The `data-design="modern"`
  attribute in the code is what's left of an earlier switch; it is Classic's
  look, and New builds on it.

## Where to look

- `scripts/new.js`: New's shell, Home, Library, episode strip. Its header lists
  the screens.
- `grep -n UI_NEW scripts/*.js`: everywhere the shared code differs.
- `tests/ui.js`: makes the older suites run on Classic.
- `tools/shots/`: screenshots with believable stand-in data.
- `README.md`: the AniList client, push notifications, the mobile rules.
