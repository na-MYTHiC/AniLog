// Preloaded by run.sh (node --require). The suites below test-new were written
// against Classic's screens, so every browser context they open starts with
// Classic saved as the design, whatever preferences the suite seeds.
// ANILOG_UI=new runs a suite against the New UI instead.
const ui = process.env.ANILOG_UI || 'classic';
const { chromium } = require('playwright');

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
chromium.launch = async (...args) => {
  const b = await launch(...args);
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
