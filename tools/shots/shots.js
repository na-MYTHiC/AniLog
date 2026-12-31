// Screenshots of every screen, with believable titles and generated art in
// place of AniList. For looking at a change; the suites in tests/ do the
// checking.
//
//   ROOT=$PWD PORT=8099 node tests/static.js &
//   node tools/shots/shots.js <outdir> [dark|light|amoled] [width] [height]
//
// Env: UI_=classic  DENSITY=compact|spacious  ACCENT=#hex  GUEST=1  DPR=2
//      ONLY=01,04 (name prefixes)  BASE=http://localhost:8099
const { chromium } = require('playwright');
const fs = require('fs');
const { handler } = require('./demo-data');
const [out, theme = 'dark', w = 393, h = 852] = process.argv.slice(2);
const env = process.env;
if (!out) { console.error('usage: node tools/shots/shots.js <outdir> [theme] [width] [height]'); process.exit(1); }
const classic = env.UI_ === 'classic';
fs.mkdirSync(out, { recursive: true });

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: +w, height: +h }, deviceScaleFactor: +(env.DPR || 1.5), reducedMotion: 'reduce' });
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.addInitScript((x) => { if (!localStorage.getItem('anilog-prefs')) localStorage.setItem('anilog-prefs', JSON.stringify(x)); }, {
    ui: classic ? 'classic' : 'new', theme, density: env.DENSITY || 'comfortable', themeId: 'iris',
    accent: env.ACCENT || '#7c5cff', accessToken: env.GUEST ? null : 'TOK', listStatus: 'CURRENT',
  });
  await p.route('**/*', handler());
  await p.goto((env.BASE || 'http://localhost:8099') + '/index.html');
  await p.waitForTimeout(2200);
  const only = env.ONLY ? env.ONLY.split(',') : null;
  const shot = async (n) => { if (!only || only.some((o) => n.startsWith(o))) await p.screenshot({ path: `${out}/${theme}-${w}-${n}.png` }); };
  const tab = async (t, ms = 1500) => { await p.evaluate((x) => { closeAllPages(); switchTab(x); }, t); await p.waitForTimeout(ms); };

  if (!classic) {
    await shot('01home');
    if (!env.GUEST) {
      await p.click('.deck-watched'); await p.waitForTimeout(700); await shot('02logged');
      await p.evaluate(() => document.getElementById('content').scrollTo(0, 560)); await p.waitForTimeout(400); await shot('03home-below');
    }
  }
  await tab('home'); await shot('04library');
  if (!classic && !env.GUEST) { await p.click('#lib-view-btn'); await p.waitForTimeout(700); await shot('05library-rows'); await p.click('#lib-view-btn'); }
  await tab('search', 2200); await shot('06discover');
  await p.fill('#search-input', 'a'); await p.waitForTimeout(1600); await shot('07results');
  await tab('seasonal', 2000);
  await p.click('#seasonal-view-seg [data-sview="schedule"]'); await p.waitForTimeout(1300); await shot('08week');
  await p.click('#seasonal-view-seg [data-sview="grid"]'); await p.waitForTimeout(1300); await shot('09season');
  await tab('profile', 2200); await shot('10profile');
  await tab('social', 1800); await shot('11friends');
  await p.evaluate(() => openSettings()); await p.waitForTimeout(700); await shot('12settings');
  await p.evaluate(() => { closeAllPages(); openMedia(1000); }); await p.waitForTimeout(2200); await shot('13show');
  if (!env.GUEST) {
    await p.click('#detail-list-btn'); await p.waitForTimeout(800); await shot('14edit');
    await p.evaluate(() => closeListEditSheet()); await p.waitForTimeout(400);
    await p.evaluate(() => { closeAllPages(); openNotifications(); }); await p.waitForTimeout(1200); await shot('15notifications');
  }
  console.log(theme, w, 'page errors:', JSON.stringify(errs), 'sideways overflow:', await p.evaluate(() => document.documentElement.scrollWidth - innerWidth));
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
