'use strict';

const { GetObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const log = require('./log');

// The SDK applies no timeout by default, so a hung socket stalls the render for as long
// as the peer holds it open. Both hooks sit in the request path and the timeouts are
// sequential (connect, then response), so the pair is spent twice per render: 1.5s worst
// case each, against a healthy round trip measured at 150-350ms. No retry: a failed read
// is a miss we render anyway and a failed write is redone by the next crawl.
const s3 = new S3Client({
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 500, requestTimeout: 1000 }
});

const enabled = Number(process.env.S3_CACHE) === 1;
const cacheTtl = Number(process.env.S3_CACHE_TTL) || 0;

// Cache only stable outcomes; storing 404 avoids re-rendering dead URLs each crawl.
const CACHEABLE_STATUS = new Set([200, 404]);

function getKey(url) {
    return process.env.S3_PREFIX_KEY ? `${process.env.S3_PREFIX_KEY}/${url}` : url;
}

function isFresh(lastModified) {
    if (cacheTtl <= 0) {
        return true;
    }

    if (!lastModified) {
        return false;
    }

    return Date.now() - new Date(lastModified).getTime() < cacheTtl * 1000;
}

async function get(url) {
    if (!enabled) {
        return null;
    }

    try {
        const result = await s3.send(new GetObjectCommand({ Bucket: process.env.S3_BUCKET_NAME, Key: getKey(url) }));

        if (!result.Body || !isFresh(result.LastModified)) {
            return null;
        }

        return {
            status: Number(result.Metadata && result.Metadata['status-code']) || 200,
            content: Buffer.from(await result.Body.transformToByteArray())
        };
    } catch {
        return null;
    }
}

async function put(url, status, content) {
    if (!enabled || !CACHEABLE_STATUS.has(Number(status))) {
        return;
    }

    try {
        await s3.send(new PutObjectCommand({
            Bucket: process.env.S3_BUCKET_NAME,
            Key: getKey(url),
            ContentType: 'text/html;charset=UTF-8',
            Metadata: { 'status-code': String(status) },
            Body: content
        }));
    } catch (err) {
        log('unable to cache', url, err && err.message);
    }
}

module.exports = { get, put, enabled };
