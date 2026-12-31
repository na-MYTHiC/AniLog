# AniLog

An anime tracker for AniList: a phone-first PWA in plain JavaScript, served by
GitHub Pages from the root of `main`. No build step, no framework, no modules.

Read `HANDOFF.md` for where the work stands and what to do next, and `README.md`
for how each part works and why. Check a claim in either against the code
before relying on it.

## Rules that are easy to break

- **Pushing to `main` puts it live** for the owner's phone within minutes.
- **Every deploy bumps the version in four places:** `VERSION` in `sw.js`, the
  `anilog-build` meta tag, and the two visible version strings in `index.html`.
  The first two must match or the service worker won't install.
- **A new script or stylesheet goes in `SHELL` in `sw.js`.** If the app can't
  run without it, put it above `./manifest.json` and raise the count in
  `SHELL.slice(0, n)`.
- **`styles/new.css` and `styles/modern.css` are generated.** Edit the
  `.src.css` file, then run `bash tools/build-new.sh` or `build-modern.sh`.
- **Scripts share one global scope and load in order:** config, push-link, state, api,
  render, new, app. `app.js` starts the app at its end. `sw.js` loads the
  first two as well, so they can't touch the page.
- **Everything from AniList is untrusted.** Use `escapeHtml`, `safeId`,
  `safeColor`, `safeTint`, `coverImg` and `cssUrl` when building HTML.
- **Requests go through `anilist()`, list writes through `mutateList()`.** They
  hold the rate limit, the cache, retries and the offline queue.
- **Classic stays as it was in v5.17.** New's code is `scripts/new.js`,
  `styles/new.src.css`, and the places marked `UI_NEW`.
- The repository is public. No tokens, emails or personal details in it.

## Checking a change

```
bash tests/run.sh                                # every suite, both designs; about 10 minutes
bash tests/run.sh new test-list                  # one design and/or some suites
ROOT=$PWD PORT=8099 node tests/static.js &       # a server, for the two below
cd tests && ANILOG_BASE=http://localhost:8099 node test-new.js     # New
cd tests && ANILOG_BASE=http://localhost:8099 ANILOG_UI=new node --require ./ui.js test-api.js   # any other suite; classic or new
node tools/shots/shots.js <outdir> [dark|light|paper|amoled] [width] [height]
```

For anything visible, take screenshots and look at them. In Claude's cloud
sessions Playwright is already installed: set
`NODE_PATH=/opt/node-tools/node_modules`, and never run `playwright install`.
The suites can run side by side, about four at a time. GitHub runs all of them
on every push. A check has to pass on both designs, or say with `skip()` in
`tests/ui.js` why it means nothing on one.
