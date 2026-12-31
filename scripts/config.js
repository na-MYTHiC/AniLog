// AniLog — constants, OAuth config, and GraphQL fragments.
// Everything here is read-only configuration; no app state lives in this file.

// ============ THEMES ============
// Accent themes. `color` is the accent on Dark and AMOLED, and the swatch in
// the picker. `lightColor` is its Light-theme twin: a deeper shade of the
// same hue, because the bright originals read at 2-3:1 on a white surface —
// as text and as a button behind white text. Each one is picked to clear
// WCAG AA (4.5:1) on every Light surface; applyTheme() measures and nudges
// anything that doesn't, so a new theme can't ship illegible.
// Listed in rainbow order, red round to pink, which is Classic's picker order.
// New's has a row per colour (`row`, five to each), darkest to lightest.
// Any two are far enough apart on Dark to tell at a glance, and every one
// stands out at 3:1 as a progress bar on the dark surfaces (test-visual).
// Saved prefs name a theme by id: add freely, but don't remove or rename one.
//
//   added   only in New's picker; Classic keeps the 24 it had
//   now     cut from New's picker: whoever had it gets this one instead there
//   soft    Classic lists it under Soft; New has one list
//   face    New, Dark and AMOLED: the button colour, where it's too dark to
//           also be the progress bars. `color` is then only the bars and text.
//
// On New's light themes a pale colour stays itself on buttons, with dark text,
// rather than turning into its brown or grey twin (accentFace in render.js).
// Snow is an icy blue rather than white: as near-white it was the same colour
// as body text on Dark, and its Light twin was the Planning status grey.
const THEMES = [
  { id: 'rose',       name: 'Rose',       color: '#f0919b', lightColor: '#923947', added: true, row: 1 },
  { id: 'crimson',    name: 'Crimson',    color: '#e11d48', lightColor: '#af0032', row: 1 },
  { id: 'ember',      name: 'Ember',      color: '#f2452f', lightColor: '#af1200', row: 1 },
  { id: 'coral',      name: 'Coral',      color: '#ff8a70', lightColor: '#a0341d', row: 1 },
  { id: 'rust',       name: 'Rust',       color: '#c4633f', lightColor: '#99370a', added: true, row: 1 },
  { id: 'peach',      name: 'Peach',      color: '#ffc4a8', lightColor: '#725446', soft: true, row: 2 },
  { id: 'sunset',     name: 'Sunset',     color: '#f97316', lightColor: '#954000', row: 2 },
  { id: 'copper',     name: 'Copper',     color: '#d08a5c', lightColor: '#87440c', added: true, row: 2 },
  { id: 'apricot',    name: 'Apricot',    color: '#ffab6b', lightColor: '#884600', added: true, row: 2 },
  { id: 'mocha',      name: 'Mocha',      color: '#a98467', lightColor: '#745033', added: true, row: 2 },
  { id: 'solstice',   name: 'Solstice',   color: '#fbab18', lightColor: '#7c5203', row: 3 },
  { id: 'bronze',     name: 'Bronze',     color: '#a8842c', lightColor: '#6f5302', added: true, row: 3 },
  { id: 'sand',       name: 'Sand',       color: '#dcc7a1', lightColor: '#695631', added: true, row: 3 },
  { id: 'honey',      name: 'Honey',      color: '#ecc35a', lightColor: '#6e5401', added: true, row: 3 },
  { id: 'butter',     name: 'Butter',     color: '#f3dc8c', lightColor: '#695601', added: true, row: 3 },
  { id: 'citrus',     name: 'Citrus',     color: '#f5d930', lightColor: '#685a02', now: 'butter' },
  { id: 'pistachio',  name: 'Pistachio',  color: '#bfd98a', lightColor: '#4a5f00', added: true, row: 4 },
  { id: 'lime',       name: 'Lime',       color: '#a8d930', lightColor: '#4a6300', now: 'pistachio' },
  { id: 'moss',       name: 'Moss',       color: '#7fa650', lightColor: '#3f6101', added: true, row: 4 },
  { id: 'sage',       name: 'Sage',       color: '#9dbd9b', lightColor: '#415f3f', added: true, row: 4 },
  { id: 'fern',       name: 'Fern',       color: '#4ccb5a', lightColor: '#00691a', row: 4 },
  { id: 'forest',     name: 'Forest',     color: '#10b981', lightColor: '#006746', row: 4 },
  { id: 'mint',       name: 'Mint',       color: '#a9ecd0', lightColor: '#3e6153', soft: true, row: 5 },
  { id: 'jade',       name: 'Jade',       color: '#22d3bf', lightColor: '#04655b', row: 5 },
  { id: 'lagoon',     name: 'Lagoon',     color: '#2f9e9b', lightColor: '#046260', added: true, row: 5 },
  { id: 'glacier',    name: 'Glacier',    color: '#a3dfea', lightColor: '#1f606a', added: true, row: 5 },
  { id: 'ocean',      name: 'Ocean',      color: '#0fb9dc', lightColor: '#046377', row: 5 },
  { id: 'sky',        name: 'Sky',        color: '#46b1ff', lightColor: '#015e95', row: 6 },
  { id: 'steel',      name: 'Steel',      color: '#7f9cb8', lightColor: '#3e5a75', added: true, row: 6 },
  { id: 'denim',      name: 'Denim',      color: '#5586c4', lightColor: '#265896', added: true, row: 6 },
  { id: 'azure',      name: 'Azure',      color: '#2f7dff', lightColor: '#0051c7', row: 6 },
  { id: 'snow',       name: 'Snow',       color: '#a8c7fa', lightColor: '#3b5577', soft: true, row: 6 },
  { id: 'midnight',   name: 'Midnight',   color: '#5a66f4', lightColor: '#4246d2', row: 7 },
  { id: 'iris',       name: 'Iris',       color: '#7c5cff', lightColor: '#6036d9', row: 7 },
  { id: 'lavender',   name: 'Lavender',   color: '#a78bfa', lightColor: '#6646ae', row: 7 },
  { id: 'lilac',      name: 'Lilac',      color: '#cfb6f7', lightColor: '#654c88', added: true, row: 7 },
  { id: 'grape',      name: 'Grape',      color: '#b04cf7', lightColor: '#870ec9', row: 7 },
  { id: 'orchid',     name: 'Orchid',     color: '#dc62f2', lightColor: '#9508ab', now: 'lilac' },
  { id: 'mauve',      name: 'Mauve',      color: '#b793b3', lightColor: '#6f4d6c', added: true, row: 8 },
  { id: 'plum',       name: 'Plum',       color: '#b26a9d', lightColor: '#853d72', added: true, row: 8 },
  { id: 'fuchsia',    name: 'Fuchsia',    color: '#f046b4', lightColor: '#a60278', now: 'raspberry' },
  { id: 'blush',      name: 'Blush',      color: '#ffbcd9', lightColor: '#745160', soft: true, row: 8 },
  { id: 'raspberry',  name: 'Raspberry',  color: '#d43d7f', lightColor: '#a6005a', added: true, row: 8 },
  { id: 'sakura',     name: 'Sakura',     color: '#ff6b9d', lightColor: '#aa1357', row: 8 },
  { id: 'pearl',      name: 'Pearl',      color: '#ffffff', lightColor: '#23272b', added: true, row: 9 },
  { id: 'silver',     name: 'Silver',     color: '#c3c9cf', lightColor: '#545b62', added: true, row: 9 },
  { id: 'graphite',   name: 'Graphite',   color: '#939ba3', lightColor: '#42484f', face: '#4a5159', added: true, row: 9 },
  { id: 'onyx',       name: 'Onyx',       color: '#dfe3e7', lightColor: '#101214', face: '#000000', added: true, row: 9 },
];
// The accents a design offers, in its picker's order, and the one an id stands
// for there. New sorts by the shade on screen, which Light changes.
function accentList(classic) {
  if (classic) return THEMES.filter((t) => !t.added);
  return THEMES.filter((t) => !t.now).sort((a, b) => a.row - b.row || hexLum(accentFace(a)) - hexLum(accentFace(b)));
}
function findAccent(id, classic) {
  const t = THEMES.find((x) => x.id === id);
  return t?.now && !classic ? THEMES.find((x) => x.id === t.now) : t;
}


// ============ ANILIST OAUTH ============
const ANILIST_CLIENT_ID = '42596';
// No redirect_uri param — AniList uses the redirect URL registered on the
// API client itself (https://na-mythic.github.io/AniLog/, see README).
const ANILIST_AUTH_URL = `https://anilist.co/api/v2/oauth/authorize?client_id=${ANILIST_CLIENT_ID}&response_type=token`;

const ANILIST = 'https://graphql.anilist.co';

// Web Push. Public half of the VAPID keypair — safe to ship, it's meant to be
// public. Generate a pair with `bash tools/gen-vapid.sh`, paste the public key
// here and add the private one as the VAPID_PRIVATE_KEY GitHub secret.
// Empty means push is simply unavailable and the UI says so.
//
// This line is the single source of truth: tools/send-push.js parses the key
// straight out of this file rather than taking it from a repo variable, so the
// two halves can't drift apart (a mismatch fails every send with a 403).
const VAPID_PUBLIC_KEY = 'BMGOxfc34-MFbwRPYpiyp8IJy-atWV67MB3ZnppJPj-4yQp2nJK4vkmItgopjrni7ZgKLaNpJgUj4-eQqbPo6xs';

// Edit pages for the two secrets the sender reads. Reinstalling the PWA
// destroys the push subscription, so PUSH_SUBSCRIPTION has to be re-pasted
// every time — linking straight at the field turns that from "navigate
// GitHub's settings on a phone" into paste-and-save.
// The sender's own record of how it's doing — last check, last send, which
// subscriptions it holds (as fingerprints) and any standing error. Written to
// the push-state branch by tools/push-loop.sh; public, like the repo.
const PUSH_HEALTH_URL = 'https://raw.githubusercontent.com/na-MYTHiC/AniLog/push-state/push-state.json';
const GITHUB_SECRETS = 'https://github.com/na-MYTHiC/AniLog/settings/secrets/actions';

const MEDIA_FRAGMENT = `
  id
  title { userPreferred english romaji }
  coverImage { extraLarge large color }
  averageScore
  format
  episodes
  # airedCount: an upcoming show's announced run isn't out yet.
  status
  # Episode currently counting down. Aired = this minus one, which is the
  # only way to get a count for an ongoing show that hasn't announced a
  # total — those had no badge at all before.
  nextAiringEpisode { episode }
  season
  seasonYear
  # Which of the viewer's lists this is on, for the corner badge on cards.
  # Costs one small object per media and no extra request; AniList resolves
  # it against the token already on the call, and returns null when signed
  # out — so the badge simply doesn't render.
  mediaListEntry { status }
`;

// The detail query is split in two because the whole thing is ~29KB and only
// ~3KB of that is above the fold. Measured against Media(16498):
//   core            3.2KB   everything visible without scrolling
//   characters     16.0KB   55% of the payload — each entry carries a full
//                           voiceActors list with images
//   relations       5.1KB
//   recommendations 4.8KB
// Fetching core alone lets the page paint from a tenth of the bytes; the rest
// streams in behind it while the user is still reading the synopsis.
const MEDIA_DETAIL_CORE = `
  id
  title { userPreferred english romaji }
  coverImage { extraLarge large color }
  bannerImage
  description(asHtml: false)
  averageScore
  meanScore
  popularity
  favourites
  format
  status
  episodes
  duration
  season
  seasonYear
  genres
  type
  trailer { id site thumbnail }
  externalLinks { id url site icon color type language }
  mediaListEntry { id status score(format: POINT_10) progress }
  studios(isMain: true) { nodes { id name } }
  nextAiringEpisode { airingAt episode timeUntilAiring }
  startDate { year month day }
  endDate { year month day }
`;

// Below-the-fold sections. 12 characters each carrying a voiceActors array is
// several times the payload of relations and recommendations combined. They
// were once fetched as two parallel requests so the light half could paint
// first; they now go out together as MEDIA_DETAIL_BELOW (see there for why),
// and are kept as two fragments only because each reads better on its own.
const MEDIA_DETAIL_CHARACTERS = `
  id
  characters(sort: ROLE, perPage: 12) {
    edges {
      role
      node {
        id
        name { userPreferred }
        image { large }
      }
      voiceActors {
        id
        name { userPreferred }
        image { large }
        languageV2
      }
    }
  }
`;

const MEDIA_DETAIL_CARDS = `
  id
  relations {
    edges {
      relationType
      node {
        id
        title { userPreferred english romaji }
        coverImage { large color }
        averageScore
        format
        episodes
        season
        seasonYear
        startDate { year month day }
        type
      }
    }
  }
  recommendations(sort: RATING_DESC, perPage: 12) {
    edges {
      node {
        mediaRecommendation {
          id
          title { userPreferred english romaji }
          coverImage { large color }
          averageScore
          format
          episodes
          season
          seasonYear
          type
        }
      }
    }
  }
`;

// The whole below-the-fold in ONE request. It used to be two, fetched in
// parallel so relations could paint before the heavier characters — but that
// made opening a show cost four requests (core, these two, friends) against an
// AniList budget of thirty a minute, and five shows in a row was enough to get
// the app locked out for a minute. The header now paints instantly from cached
// card data, so the core request is what the user waits on; one round trip
// for everything below the fold, which they reach a few seconds later, is the
// better trade.
const MEDIA_DETAIL_BELOW = MEDIA_DETAIL_CARDS + MEDIA_DETAIL_CHARACTERS;

// Everything a row or card needs for the weekly schedule. Deliberately not
// MEDIA_FRAGMENT: that one carries `nextAiringEpisode { episode }` without the
// timestamp, and the schedule is built entirely out of that timestamp. It also
// asks for the full list entry (not just its status) so a schedule row can
// render the same progress bar and +1 swipe as a My List row.
const SCHEDULE_MEDIA_FIELDS = `
  id
  title { userPreferred english romaji }
  coverImage { large color }
  averageScore
  format
  episodes
  status
  nextAiringEpisode { airingAt episode timeUntilAiring }
  mediaListEntry { id status score(format: POINT_10) progress }
`;

// Profile statistics. No `limit:`/`sort:` args — the lists are tiny (18 genres,
// 10 score buckets, ~40 release years) and sorting them here would make the
// query depend on enum names that only exist on AniList's side. Sliced and
// sorted in renderStatBars instead, where a schema change can't blank the
// whole block.
const VIEWER_STATS_FIELDS = `
  count
  episodesWatched
  minutesWatched
  statuses { status count }
  scores { score count }
  genres { genre count }
  formats { format count }
  releaseYears { releaseYear count }
`;

// ============ SEARCH FILTERS ============
// AniList's own genre vocabulary. Hentai is omitted because every query in the
// app passes isAdult: false, so the chip could only ever return nothing.
const GENRE_OPTIONS = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy',
  'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological',
  'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
];

const FORMAT_OPTIONS = [
  { value: 'TV',       label: 'TV' },
  { value: 'TV_SHORT', label: 'TV Short' },
  { value: 'MOVIE',    label: 'Movie' },
  { value: 'OVA',      label: 'OVA' },
  { value: 'ONA',      label: 'ONA' },
  { value: 'SPECIAL',  label: 'Special' },
  { value: 'MUSIC',    label: 'Music' },
];

const AIRING_STATUS_OPTIONS = [
  { value: 'RELEASING',        label: 'Airing' },
  { value: 'FINISHED',         label: 'Finished' },
  { value: 'NOT_YET_RELEASED', label: 'Upcoming' },
];
// What a show's page says. The filter above offers only the first three.
const AIRING_STATUS_LABELS = {
  RELEASING: 'Airing', FINISHED: 'Finished', NOT_YET_RELEASED: 'Upcoming', CANCELLED: 'Cancelled', HIATUS: 'On hiatus',
};

// Buckets rather than a slider: averageScore_greater is a coarse filter and a
// slider on a phone can't hit a specific value anyway.
const MIN_SCORE_OPTIONS = [
  { value: 0,  label: 'Any' },
  { value: 60, label: '60+' },
  { value: 70, label: '70+' },
  { value: 80, label: '80+' },
  { value: 90, label: '90+' },
];

const FILTER_YEAR_MIN = 1960;

// My List's layouts, as set in Profile → Appearance. Here with the other option
// lists rather than next to loadMyList: the settings sync reads it at load
// time, long before that part of app.js has run.
// Grid is one of them rather than a separate list/grid switch in the List bar:
// it's another way of drawing the list, and the bar keeps only what you change
// often (which list, and its sort).
const LIST_STYLES = ['classic', 'cards', 'ring', 'editorial', 'grid'];

const SEASONS_ORDER = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

const MEDIA_SORT_OPTIONS = [
  { value: 'POPULARITY_DESC', label: 'Popular' },
  { value: 'SCORE_DESC', label: 'Top Rated' },
  { value: 'TRENDING_DESC', label: 'Trending' },
  { value: 'START_DATE_DESC', label: 'Newest' },
];

const LIST_STATUS_OPTIONS = [
  { value: 'CURRENT',   label: 'Watching' },
  { value: 'PLANNING',  label: 'Planning' },
  { value: 'COMPLETED', label: 'Completed' },
  { value: 'PAUSED',    label: 'Paused' },
  { value: 'DROPPED',   label: 'Dropped' },
  { value: 'REPEATING', label: 'Rewatching' },
  { value: 'ALL',       label: 'All' },
];
// AniList's MediaListSort enum values, plus one local sentinel.
// SCORE_DESC in MediaListSort means the VIEWER'S personal score, not the
// AniList community average — since users expect "Score" to reflect the
// AniList rating, we use a sentinel here and translate it in loadMyList /
// loadUserList (fetch by a real sort, then re-sort client-side by
// media.averageScore).
const LIST_SORT_OPTIONS = [
  { value: 'MEDIA_AVERAGE_SCORE_DESC', label: 'Score' },
  { value: 'MEDIA_TITLE_ROMAJI',       label: 'Title' },
  { value: 'PROGRESS_DESC',            label: 'Progress' },
  { value: 'UPDATED_TIME_DESC',        label: 'Last Updated' },
  { value: 'STARTED_ON_DESC',          label: 'Date Started' },
  { value: 'MEDIA_POPULARITY_DESC',    label: 'Popularity' },
  { value: 'ADDED_TIME_DESC',          label: 'Recently Added' },
];
