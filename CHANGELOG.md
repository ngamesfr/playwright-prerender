# Changelog

## 1.1.3 - 2026-12-28

- Stops pages from installing their service worker. Every render has its own browser context, so a site with one
  installed it from scratch and downloaded its whole precache each time, for a page that is
  closed seconds later. On a site that precaches 83 files, peak memory for two
  renders at once falls from 2939Mi to 1011Mi. In production
  that site's pod, limited to 1Gi, was failing about 11% of its renders with
  `page.content: Target crashed`. The snapshots' text is unchanged. `register()`
  resolves to an idle registration. Playwright's `serviceWorkers: 'block'` resolves to
  `undefined`, so a page using the registration crashes into an empty snapshot, and removing
  the API makes pages show their "not supported" content to crawlers.
- The smoke test renders a page that registers a service worker, on `localhost` because
  browsers only allow them in a secure context.

## 1.1.2 - 2026-08-24

- Bounds the S3 cache calls for real. `requestTimeout` on its own only logs a warning and
  lets the request run to completion, so the budget in front of the render guaranteed
  nothing: production logged 266 of those warnings in 24 hours, against three cache reads
  that ran past a second, so they were writes that landed anyway. `throwOnRequestTimeout`
  turns the budget into an error.
- Splits the two budgets, because only one of them is in the request path. The read keeps
  1s ahead of the render; the write gets 5s, overridable with `S3_WRITE_TIMEOUT`, since it
  runs after the response has been sent. Each timeout logs one countable line, and a plain
  miss stays silent.

## 1.1.1 - 2026-08-22

- Blocks reCAPTCHA by its hosts rather than by the bare word. The pattern is tested
  against the whole URL, so `recaptcha` also matched WorldWar's own
  `RecaptchaNotice-*.js` chunk: aborting it failed the lazy import behind
  `/livre-dor` and `/contact`, and the router's error boundary was snapshotted with a
  `prerender-status-code` of 500. Both are sitemap URLs at priority 0.8 and both had
  served 500 to crawlers since 1.0.1. Every alternative in the list now carries a
  hostname, and the smoke test renders a first-party asset named after a tracker.

## 1.1.0 - 2026-08-21

- Answers blocked images with a transparent pixel instead of aborting them. Aborting
  fires the `<img>` error event, so any `onError` fallback swapped its placeholder in
  before the snapshot was taken: all five Gravatar avatars on `/blog` came back as the
  app's local default, where the Chrome service kept the real URL. Fonts and media are
  still aborted, and no request reaches the network either way.
- Measured against the Chrome service at a steady 1.5 renders/sec over 16 minutes on
  live sitemap URLs, with a cold cache and in-flight capped at two per pod: 1042 renders
  completed with zero errors and zero restarts, against 687 completed, 56 timeouts,
  three 503s and two liveness restarts. Chrome wedged twice at ~250 renders, the same
  budget it burns through in ~4.5 hours of production crawling.

## 1.0.1 - 2026-08-21

- First release. Replaces prerender-alpine's CDP client with Playwright, so the service
  can render in WebKit or Firefox instead of Chrome.
- WebKit is the default engine. Chrome's browser process deadlocks inside
  `Target.createTarget` and never recovers, which restarted production pods ~29 times a
  day across Chromium 149, 150 and 151. Serialising creation did not help, and
  `chromium-headless-shell` wedged sooner. Playwright drives WebKit and Firefox over
  their own protocols, so that code path is gone rather than worked around.
- All three engines were checked against the same seven URLs and returned byte-identical
  content. WebKit renders at a 1043ms median against a 265Mi peak at three concurrent
  renders, versus 2.48s for the service it replaces.
- Waits for `window.prerenderReady` and then for network idle. The flag alone flips when
  the router goes idle, which can precede a route loader's fetch settling: waiting only
  on it returned an empty body for every data-backed route while still reporting success.
- Keeps the old output contract: `<script>` stripped except `application/ld+json`,
  `prerender-status-code` and `prerender-header` meta honoured, same S3 cache layout and
  timeouts, same `/tmp/prerender-unhealthy` marker for the liveness probe.
- Adds `GET /health`, since there is no debug port left to probe.
- Always blocks analytics and ad hosts, whatever `BLOCK_RESOURCES` says: the old plugin
  was all-or-nothing, so disabling media blocking would have posted analytics hits for
  renders no human ever saw. The flag now governs only images, fonts and media.
- Never blocks stylesheets. Vite's `__vitePreload` awaits a route's `<link>` before
  resolving its lazy module, so blocking CSS stalls the router rather than skipping
  styling, and the page never finishes rendering.
