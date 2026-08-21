'use strict';

// Reproduces what prerender's httpHeaders and removeScriptTags plugins did, because the
// crawler-facing output must not change when the engine underneath it does.

const STATUS_META = /<meta[^<>]*(?:name=['"]prerender-status-code['"][^<>]*content=['"]([0-9]{3})['"]|content=['"]([0-9]{3})['"][^<>]*name=['"]prerender-status-code['"])[^<>]*>/i;
const HEADER_META = /<meta[^<>]*(?:name=['"]prerender-header['"][^<>]*content=['"]([^'"]*?): ?([^'"]*?)['"]|content=['"]([^'"]*?): ?([^'"]*?)['"][^<>]*name=['"]prerender-header['"])[^<>]*>/gi;
const SCRIPT_TAG = /<script(?:.*?)>(?:[\S\s]*?)<\/script>/gi;
const IMPORT_LINK = /<link[^>]+?rel="import"[^>]*?>/gi;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };

function decodeEntities(value) {
    return value.replace(/&(#\d+|[a-z]+);/gi, (match, name) => {
        if (name[0] === '#') {
            return String.fromCharCode(Number(name.slice(1)));
        }
        return ENTITIES[name.toLowerCase()] ?? match;
    });
}

// The app publishes its own status through a meta tag, so a 404 route is cached and
// served as a 404 rather than a 200 with error content.
function applyMetaDirectives(html, fallbackStatus) {
    const head = html.split('</head>', 1).pop();
    let content = html;
    let status = fallbackStatus;
    const headers = {};

    const statusMatch = STATUS_META.exec(head);
    if (statusMatch) {
        status = Number(statusMatch[1] || statusMatch[2]);
        content = content.replace(statusMatch[0], '');
    }

    HEADER_META.lastIndex = 0;
    let headerMatch;
    while ((headerMatch = HEADER_META.exec(head))) {
        headers[headerMatch[1] || headerMatch[3]] = decodeEntities(headerMatch[2] || headerMatch[4]);
        content = content.replace(headerMatch[0], '');
    }

    return { content, status, headers };
}

// JSON-LD survives: it is structured data for the crawler, not app code.
function removeScriptTags(html) {
    return html
        .replace(SCRIPT_TAG, (match) => (match.includes('application/ld+json') ? match : ''))
        .replace(IMPORT_LINK, '');
}

module.exports = function postProcess(html, fallbackStatus) {
    const { content, status, headers } = applyMetaDirectives(html, fallbackStatus);

    return { content: removeScriptTags(content), status, headers };
};
