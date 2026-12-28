'use strict';

const playwright = require('playwright');
const health = require('./health');
const log = require('./log');

const ENGINE = process.env.BROWSER_ENGINE || 'webkit';
const PAGE_LOAD_TIMEOUT = Number(process.env.PAGE_LOAD_TIMEOUT) || 5000;
const BLOCK_RESOURCES = Number(process.env.BLOCK_RESOURCES) === 1;
const USER_AGENT = process.env.USER_AGENT ||
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36 Prerender (+https://github.com/ngamesfr/playwright-prerender)';

// Matched against the whole URL, so every alternative must carry a hostname. A bare
// `recaptcha` also matched the app's own RecaptchaNotice-*.js chunk: aborting it failed
// the route's lazy import and the error boundary snapshotted a 500 over two live pages.
const BLOCKED_HOSTS = /google-analytics\.com|googletagmanager\.com|stats\.g\.doubleclick\.net|googleads\.g\.doubleclick\.net|pagead2\.googlesyndication\.com|tpc\.googlesyndication\.com|partner\.googleadservices\.com|api\.mixpanel\.com|api\.segment\.io|cdn\.heapanalytics\.com|fullstory\.com|hn\.inspectlet\.com|log\.optimizely\.com|static\.olark\.com|static\.getclicky\.com|woopra\.com|mc\.yandex\.ru|beacon\.tapfiliate\.com|js-agent\.newrelic\.com|google\.com\/recaptcha|gstatic\.com\/recaptcha|recaptcha\.net|use\.typekit\.net|fast\.fonts\.com|fonts\.googleapis\.com|youtube\.com\/embed/i;

// Stylesheets are deliberately absent: Vite's __vitePreload awaits a route's <link>
// before resolving its lazy module, so blocking CSS stalls the router rather than
// merely skipping styling, and the page never finishes.
const BLOCKED_TYPES = new Set(['image', 'font', 'media']);

// Blocked images are answered, not aborted. Aborting fires the element's error event,
// and any onError fallback then bakes its degraded state into the snapshot: every
// Gravatar avatar came back rewritten to the app's local placeholder.
const TRANSPARENT_PIXEL = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
);

let browserPromise = null;

async function getBrowser() {
    if (browserPromise) {
        return browserPromise;
    }

    const pending = playwright[ENGINE]
        .launch({
            headless: true,
            args: ENGINE === 'chromium' ? ['--no-sandbox', '--disable-dev-shm-usage'] : undefined
        })
        .then((browser) => {
            log(`started ${ENGINE} ${browser.version()}`);

            browser.on('disconnected', () => {
                if (browserPromise === pending) {
                    browserPromise = null;
                    log('browser disconnected; it will be relaunched on the next render');
                }
            });

            return browser;
        })
        .catch((err) => {
            if (browserPromise === pending) {
                browserPromise = null;
            }
            throw err;
        });

    browserPromise = pending;

    return pending;
}

// Trackers are dropped whatever BLOCK_RESOURCES says: letting them through would post
// analytics hits for renders no human ever saw. The flag only governs media.
async function blockRequest(route) {
    const request = route.request();
    const tracker = BLOCKED_HOSTS.test(request.url());
    const blocked = tracker || (BLOCK_RESOURCES && BLOCKED_TYPES.has(request.resourceType()));

    if (!blocked) {
        return route.continue().catch(() => {});
    }

    if (!tracker && request.resourceType() === 'image') {
        return route
            .fulfill({ status: 200, contentType: 'image/png', body: TRANSPARENT_PIXEL })
            .catch(() => {});
    }

    return route.abort().catch(() => {});
}

// A context is thrown away after one page, so a service worker would download its whole
// precache on every render: it doubled the peak memory on a site that has one. The API stays,
// because pages show other content without it, and register() resolves to an idle registration:
// Playwright's serviceWorkers: 'block' resolves to undefined, which crashes a page that uses it.
function stubServiceWorkers() {
    if (!('serviceWorker' in navigator)) {
        return;
    }

    const registration = Object.assign(new EventTarget(), {
        scope: `${location.origin}/`,
        installing: null,
        waiting: null,
        active: null,
        update: async () => registration,
        unregister: async () => true
    });

    ServiceWorkerContainer.prototype.register = async () => registration;
}

async function render(url) {
    const browser = await getBrowser();

    // A context per render is what gives cookie and storage isolation between crawls.
    // Playwright owns its lifecycle, which is the part the old CDP client got wrong.
    const context = await browser.newContext({
        userAgent: USER_AGENT,
        extraHTTPHeaders: { 'X-Prerender': '1' },
        ignoreHTTPSErrors: true,
        viewport: { width: 1280, height: 900 }
    });

    context.setDefaultTimeout(PAGE_LOAD_TIMEOUT);
    context.setDefaultNavigationTimeout(PAGE_LOAD_TIMEOUT);

    try {
        await context.route('**/*', blockRequest);
        await context.addInitScript(stubServiceWorkers);

        const page = await context.newPage();
        const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: PAGE_LOAD_TIMEOUT });

        // prerenderReady flips when the router goes idle, which can precede the loader's
        // fetch settling: waiting on the flag alone returns an empty body for any route
        // with a loader. Network idle after it is what makes the content reliable.
        await page
            .waitForFunction(() => window.prerenderReady === true, null, { timeout: PAGE_LOAD_TIMEOUT })
            .catch(() => log(`prerenderReady not set within ${PAGE_LOAD_TIMEOUT}ms for ${url}`));

        await page.waitForLoadState('networkidle', { timeout: PAGE_LOAD_TIMEOUT }).catch(() => {});

        const content = await page.content();

        health.recordOutcome(false);

        return { content, status: response ? response.status() : 200 };
    } catch (err) {
        health.recordOutcome(true);
        throw err;
    } finally {
        await context.close().catch((err) => log('unable to close context', err && err.message));
    }
}

async function close() {
    const pending = browserPromise;
    browserPromise = null;

    if (pending) {
        await pending.then((browser) => browser.close()).catch(() => {});
    }
}

module.exports = { render, getBrowser, close, ENGINE };
