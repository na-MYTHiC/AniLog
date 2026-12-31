// Runs a suite against one of the two designs. Preloaded by run.sh
// (node --require), and required by the suites that need what it exports.
//
// ANILOG_UI=classic (the default) or new. Every browser context a suite opens
// starts with that design saved, whatever preferences the suite seeds.
//
//   NEW                 true when the suite is running against New
//   openLibrary(page)   go to the user's lists. On Classic that is the first
//                       screen, so it does nothing. On New it taps Library and
//                       shows it as rows (or { view: 'grid' }: posters)
//   homeReady(page)     New's Home has something from AniList on it
//   skip(name, why)     a check that means nothing on this design. It is
//                       printed, so what isn't covered stays visible
const fs = require('fs');
const { chromium } = require('playwright');

const ui = process.env.ANILOG_UI || 'classic';
if (ui !== 'classic' && ui !== 'new') { console.error(`ANILOG_UI must be classic or new, not "${ui}"`); process.exit(2); }
const NEW = ui === 'new';

const seed = `(() => {
  const get = Storage.prototype.getItem;
  Storage.prototype.getItem = function (k) {
    const v = get.call(this, k);
    if (k !== 'anilog-prefs') return v;
    const p = JSON.parse(v || '{}');
    if (p.ui) return v;
    p.ui = ${JSON.stringify(ui)};
    p.newSeen = true;   // New's first launch would move Airing to This week
    return JSON.stringify(p);
  };
})();`;

const launch = chromium.launch.bind(chromium);
chromium.launch = async (opts = {}, ...rest) => {
  // The suites name the browser that Claude's cloud sessions ship. Anywhere
  // else (GitHub, a laptop) Playwright uses the one it installed.
  if (opts.executablePath && !fs.existsSync(opts.executablePath)) { opts = { ...opts }; delete opts.executablePath; }
  const b = await launch(opts, ...rest);
  const newContext = b.newContext.bind(b);
  b.newContext = async (...a) => { const c = await newContext(...a); await c.addInitScript(seed); return c; };
  // browser.newPage makes its own context without going through newContext.
  b.newPage = async (...a) => {
    const c = await b.newContext(...a);
    const p = await c.newPage();
    const close = p.close.bind(p);
    p.close = async (...x) => { await close(...x); await c.close(); };
    return p;
  };
  return b;
};

async function openLibrary(page, { view = 'list', settle = 1200 } = {}) {
  if (!NEW) return;
  await page.evaluate((want) => {
    if (state.activeTab !== 'home') document.querySelector('.nav-btn[data-tab="home"]').click();
    if (state.libView !== want) document.getElementById('lib-view-btn').click();
  }, view);
  await page.waitForTimeout(settle);
}

// Cards waiting to be logged, or the panel that says there are none.
const homeReady = (page) => page.evaluate(() => state.activeTab === 'today'
  && document.getElementById('today-body').dataset.state === 'ready'
  && !!document.querySelector('#today-body .deck-card:not(.skeleton), #today-body .today-empty'));

const skip = (name, why) => console.log(`  --    ${name}  (not on ${NEW ? 'New' : 'Classic'}: ${why})`);

module.exports = { NEW, openLibrary, homeReady, skip };
