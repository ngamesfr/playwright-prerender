# Changelog

## 1.0.0 - 2026-08-21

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
