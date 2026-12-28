# playwright-prerender

Crawler snapshot service for the WorldWar SPA. Renders a page in a real browser driven
by Playwright and returns the resulting HTML, so AI crawlers and social scrapers that do
not execute JavaScript see the same content a visitor does.

It is a drop-in replacement for [prerender-alpine](https://github.com/ngamesfr/prerender-alpine):
same port, same URL shape, same S3 cache, same output contract.

## Why it exists

The Alpine service used the `prerender` library, which speaks only the Chrome DevTools
Protocol. Chrome's browser process intermittently deadlocks inside `Target.createTarget`,
blocked writing to a renderer, and never recovers. It restarted production pods roughly
29 times a day. Chromium 149, 150 and 151 all did it; `chromium-headless-shell` did it
sooner; serialising target creation did not stop it.

Playwright drives **WebKit and Firefox over their own protocols**, so the engine that
deadlocks is no longer in the picture. All three engines were checked against the same
seven URLs and produced byte-identical content.

| engine | median | peak RSS at 3 concurrent | uses CDP |
| --- | --- | --- | --- |
| chromium | 851ms | 215Mi | yes |
| firefox | 832ms | 957Mi | no |
| **webkit** | **1043ms** | **265Mi** | **no** |

WebKit is the default: not Chrome, and the lightest of the two non-CDP engines.
`BROWSER_ENGINE` switches it.

## Contract

```
GET /<absolute-url>     ->  rendered HTML
GET /health             ->  200 ok, or 503 once renders are failing
```

`nginx` proxies bot traffic as `proxy_pass http://service/https://$host$request_uri`,
which is where the absolute URL in the path comes from. `X-Prerender: 1` is set on every
outgoing request so a render can never loop back through the bot branch.

Output matches the old service exactly: `<script>` tags are stripped except
`application/ld+json`, `<meta name="prerender-status-code">` sets the response status,
and `<meta name="prerender-header">` sets response headers.

## Readiness

The app sets `window.prerenderReady`, and the renderer waits for it **and then for
network idle**. The flag alone is not enough: it flips when the router goes idle, which
can precede a route loader's fetch settling, and waiting on it by itself returns an empty
body for every route that loads data. That failure is silent, which is why the smoke
suite asserts on content rather than on status codes.

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `BROWSER_ENGINE` | `webkit` | `webkit`, `firefox` or `chromium` |
| `PAGE_LOAD_TIMEOUT` | `5000` | budget per navigation step, in ms |
| `BLOCK_RESOURCES` | `0` | `1` also drops images, fonts and media |
| `S3_CACHE` | `0` | `1` enables the shared snapshot cache |
| `S3_CACHE_TTL` | `0` | seconds before an entry is re-rendered; `0` never expires |
| `S3_BUCKET_NAME` | | bucket holding snapshots |
| `S3_PREFIX_KEY` | | optional key prefix |
| `S3_WRITE_TIMEOUT` | `5000` | budget for a cache write, in ms; the read is fixed at 1000 |
| `PORT` | `3000` | listen port |

Analytics and ad hosts are dropped whatever `BLOCK_RESOURCES` says, so a render never
posts a hit for a page no human saw; the flag governs only images, fonts and media. The
list is matched against the whole URL, so every entry has to carry a hostname: a bare
`recaptcha` also caught the app's own `RecaptchaNotice-*.js` chunk, and the route that
lazily imported it rendered its error boundary instead.

Service workers are never installed: `register()` resolves to an idle registration, and
`navigator.serviceWorker.ready` stays pending, so a page must not wait for it before setting
`prerenderReady`. A context lives for one render, so a site that has a service worker would
otherwise download its whole precache for every page.

Blocked images are answered with a transparent pixel rather than aborted. An aborted
request fires the `<img>` element's error event, and a page with an `onError` fallback
then swaps in whatever it falls back to, which `page.content()` captures as the
snapshot. Measured against the Chrome service on `/blog`, all five Gravatar avatars came
back rewritten to the app's local placeholder, so `<img src>` no longer matched what the
page actually declares. Fulfilling locally keeps the authored URL and still costs no
network fetch. Fonts and media are still aborted: nothing falls back on them.

Stylesheets are never blocked, even with `BLOCK_RESOURCES=1`: Vite's `__vitePreload`
awaits a route's `<link>` before resolving its lazy module, so blocking CSS stalls the
router instead of merely skipping styling.

## Development

```bash
npm install
npx playwright install webkit
BLOCK_RESOURCES=1 node server.js
curl "http://localhost:3000/https://www.worldwar.fr/faq"
```

```bash
docker build -t playwright-prerender:local .
bash .github/smoke/smoke-test.sh playwright-prerender:local
```

Tagging `v*` builds and pushes `ngamesfr1/playwright-prerender`, gated on the smoke
suite. A weekly cron rebuild picks up base-image security updates. The image is amd64
only: the cluster is amd64, and cross-building a browser image under QEMU costs far more
CI time than an arm64 tag would be worth.
