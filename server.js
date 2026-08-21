'use strict';

const fs = require('fs');
const http = require('http');

// console.error writes to the container pipe asynchronously, so a crash that exits
// immediately loses its own stack trace. writeSync(2) lands before the exit.
function exitOnFatal(kind) {
    return (err) => {
        fs.writeSync(2, `${new Date().toISOString()} ${kind}: ${(err && err.stack) || err}\n`);
        process.exit(1);
    };
}

process.on('uncaughtException', exitOnFatal('uncaughtException'));
process.on('unhandledRejection', exitOnFatal('unhandledRejection'));

const renderer = require('./renderer');
const cache = require('./s3-cache');
const postProcess = require('./post-process');
const log = require('./log');

const PORT = Number(process.env.PORT) || 3000;

function send(res, status, body, headers) {
    res.writeHead(status, { 'Content-Type': 'text/html;charset=UTF-8', ...headers });
    res.end(body);
}

// nginx proxies to /<absolute-url>, so the path carries the whole target.
function targetFrom(req) {
    const raw = decodeURIComponent(req.url || '').replace(/^\/+/, '');

    if (!/^https?:\/\//i.test(raw)) {
        return null;
    }

    try {
        return new URL(raw).href;
    } catch {
        return null;
    }
}

async function handle(req, res) {
    if (req.url === '/health') {
        const unhealthy = fs.existsSync('/tmp/prerender-unhealthy');
        return send(res, unhealthy ? 503 : 200, unhealthy ? 'unhealthy' : 'ok', { 'Content-Type': 'text/plain' });
    }

    if (req.method !== 'GET') {
        return send(res, 405, 'method not allowed', { 'Content-Type': 'text/plain' });
    }

    const url = targetFrom(req);

    if (!url) {
        return send(res, 400, 'expected /<absolute-url>', { 'Content-Type': 'text/plain' });
    }

    const started = Date.now();
    const hit = await cache.get(url);

    if (hit) {
        log(`got ${hit.status} in ${Date.now() - started}ms for ${url} (cache)`);
        return send(res, hit.status, hit.content);
    }

    try {
        const rendered = await renderer.render(url);
        const { content, status, headers } = postProcess(rendered.content, rendered.status);

        send(res, status, content, headers);
        log(`got ${status} in ${Date.now() - started}ms for ${url}`);

        await cache.put(url, status, content);
    } catch (err) {
        log(`failed in ${Date.now() - started}ms for ${url}:`, (err && err.message) || err);
        send(res, 504, 'render failed', { 'Content-Type': 'text/plain' });
    }
}

const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
        log('request handler failed', (err && err.stack) || err);
        if (!res.headersSent) {
            send(res, 500, 'internal error', { 'Content-Type': 'text/plain' });
        }
    });
});

server.listen(PORT, () => log(`playwright-prerender listening on ${PORT} (engine=${renderer.ENGINE}, s3Cache=${cache.enabled})`));

// Launch up front so the startup probe fails while the browser is still coming up,
// rather than the first crawler paying for it.
renderer.getBrowser().catch((err) => log('initial browser launch failed', (err && err.message) || err));

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
        log(`${signal} received, shutting down`);
        server.close(() => renderer.close().finally(() => process.exit(0)));
    });
}
