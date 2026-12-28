'use strict';

const http = require('http');

const basicFixture = `<!doctype html>
<html>
<body>
    <div id="result">waiting</div>
    <script>
        window.prerenderReady = false;
        document.getElementById('result').textContent = 'rendered-content';
        window.prerenderReady = true;
    </script>
</body>
</html>`;

const blockResourcesFixture = `<!doctype html>
<html>
<body>
    <div id="result">waiting</div>
    <script>
        window.prerenderReady = false;

        const analyticsFetch = fetch('https://www.google-analytics.com/g/collect', {
            method: 'POST',
            mode: 'no-cors',
            body: 'smoke-test=1'
        }).then(() => false, () => true);

        const recaptchaFetch = fetch('https://www.google.com/recaptcha/api.js?render=smoke', {
            mode: 'no-cors'
        }).then(() => false, () => true);

        // An onError fallback must never fire for a blocked image: whatever it swaps in
        // would be captured as the snapshot's content.
        const imageErrored = new Promise((resolve) => {
            const image = new Image();
            image.onload = () => resolve(false);
            image.onerror = () => resolve(true);
            image.src = '/fixture.png';
        });

        // A first-party bundle only has to be named after a tracker to be caught by a
        // host pattern that forgot its hostname, and the route importing it then dies.
        const firstPartyScript = new Promise((resolve) => {
            const script = document.createElement('script');
            script.onload = () => resolve(true);
            script.onerror = () => resolve(false);
            script.src = '/assets/RecaptchaNotice-BuAnf9jE.js';
            document.head.appendChild(script);
        });

        const timeout = setTimeout(() => {
            document.getElementById('result').textContent = 'resource-check-timeout';
            window.prerenderReady = true;
        }, 10000);

        Promise.all([analyticsFetch, recaptchaFetch, imageErrored, firstPartyScript]).then(
            ([fetchBlocked, recaptchaBlocked, errored, firstPartyLoaded]) => {
                clearTimeout(timeout);
                document.getElementById('result').textContent =
                    'fetch-blocked:' + fetchBlocked +
                    ' recaptcha-blocked:' + recaptchaBlocked +
                    ' image-errored:' + errored +
                    ' first-party-script:' + firstPartyLoaded;
                window.prerenderReady = true;
            }
        );
    </script>
</body>
</html>`;

const storageFixture = `<!doctype html>
<html>
<body>
    <div id="result">waiting</div>
    <script>
        window.prerenderReady = false;

        const storageSeen = localStorage.getItem('smoke-visited') === 'true';
        const cookieSeen = document.cookie.includes('smoke-visited=true');

        localStorage.setItem('smoke-visited', 'true');
        document.cookie = 'smoke-visited=true';

        document.getElementById('result').textContent =
            'storage-seen:' + storageSeen + ' cookie-seen:' + cookieSeen;
        window.prerenderReady = true;
    </script>
</body>
</html>`;

const hangFixture = `<!doctype html>
<html>
<body>
    <div id="result">waiting</div>
    <script>
        window.prerenderReady = false;
        // Never answered, so the render is torn down while this sits paused in the
        // interception queue: the exact state that used to deadlock the browser.
        fetch('/never');
    </script>
</body>
</html>`;

const seoFixture = `<!doctype html>
<html>
<head>
    <meta name="prerender-status-code" content="404">
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebPage","name":"smoke"}<\/script>
</head>
<body>
    <div id="result">waiting</div>
    <script>
        window.prerenderReady = false;
        document.getElementById('result').textContent = 'seo-content';
        window.prerenderReady = true;
    <\/script>
</body>
</html>`;

const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64'
);

const serviceWorkerFixture = `<!doctype html>
<html>
<body>
    <div id="result">waiting</div>
    <script>
        window.prerenderReady = false;

        const finish = (outcome) => {
            document.getElementById('result').textContent = outcome;
            window.prerenderReady = true;
        };

        // Pages test for the API to decide what to show, and use the registration they get
        const start = async () => {
            const supported = 'serviceWorker' in navigator;
            if (supported) {
                const registration = await navigator.serviceWorker.register('/sw.js');
                registration.addEventListener('updatefound', () => {});
            }
            return 'page-started:true service-worker-supported:' + supported;
        };

        start().then(finish, (error) => finish('page-started:false ' + error.message));
    </script>
</body>
</html>`;

let fixtureImageHits = 0;
let serviceWorkerHits = 0;

http.createServer((request, response) => {
    if (request.url === '/fixture-hits') {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.end(String(fixtureImageHits));
        return;
    }

    if (request.url === '/service-worker-hits') {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.end(String(serviceWorkerHits));
        return;
    }

    if (request.url === '/service-worker') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(serviceWorkerFixture);
        return;
    }

    if (request.url === '/sw.js') {
        serviceWorkerHits += 1;
        response.writeHead(200, { 'Content-Type': 'text/javascript' });
        response.end('self.addEventListener("install", () => self.skipWaiting());');
        return;
    }

    if (request.url === '/basic') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(basicFixture);
        return;
    }

    if (request.url === '/block-resources') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(blockResourcesFixture);
        return;
    }

    if (request.url === '/storage') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(storageFixture);
        return;
    }

    if (request.url === '/hang') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(hangFixture);
        return;
    }

    if (request.url === '/never') {
        // Deliberately no response and no close: hold the request open.
        return;
    }

    if (request.url === '/seo') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(seoFixture);
        return;
    }

    if (request.url === '/assets/RecaptchaNotice-BuAnf9jE.js') {
        response.writeHead(200, { 'Content-Type': 'text/javascript' });
        response.end('window.recaptchaNoticeLoaded = true;');
        return;
    }

    if (request.url === '/fixture.png') {
        fixtureImageHits += 1;
        response.writeHead(200, { 'Content-Type': 'image/png' });
        response.end(pixel);
        return;
    }

    response.writeHead(404);
    response.end('not found');
}).listen(8080, '0.0.0.0');
