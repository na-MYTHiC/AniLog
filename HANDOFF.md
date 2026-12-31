# Handoff

Written 31 December 2026, at v6.0 (commit `3e3dad5`). That commit is live on
`main`, and `claude/view-user-apps-stqa9b` is level with it. Nothing is half
done. Update or delete this file as the work moves on.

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
out. So logging is one tap with Undo everywhere, Home never offers an unaired
episode, and scoring is separate from logging. That came from search summaries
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
- With `ANILOG_UI=new`, six older suites fail: poisoned, ratelimit, security,
  core, detail-social and browse. The failures were read, and each comes from
  the suite looking for Classic's list rows on the first screen, Classic's
  score label, or its "Today · Friday" headings. They're gaps in coverage for
  New, not known bugs.

## What to do next

The first item needs the owner. The order after it is a suggestion.

1. **Hear how New looks on their phone with real covers.** Most useful: is the
   text on the Home cards readable over bright covers, and does the bottom bar
   sit right? Fix what they report first.
2. **Finish the rebuild**: profile and stats, Discover, the lower half of the
   show page, notifications, settings, then the people and studio pages.
3. **Cover New with the older suites**: make the six above work on both
   designs, so rate limits, bad caches and hostile text are tested as
   thoroughly there.
4. **Run the tests on GitHub** for every push. The only workflow today is the
   notification sender, so nothing stops a broken push to `main`.
5. **Smaller things in New**
   - The episode strip shows 40 either side of where you are. Beyond that you
     need the edit sheet, which matters for shows like One Piece.
   - The show page has three ways to change progress (the list button, +1 and
     the strip). One could go.
   - The main font file is 98 KB, against Classic's 20 KB. It could be cut down.
6. **Decide Classic's future** once New has settled. Keeping both means every
   shared change has to be checked twice.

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
