'use strict';

const { GetObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');
const log = require('./log');

// requestTimeout only warns unless throwOnRequestTimeout is set, so on its own nothing
// bounds a hung socket. The read runs in front of the render and keeps the tight budget;
// the write runs after the response is sent and can afford a generous one. No retry:
// a failed read is a miss we render anyway, a failed write is redone by the next crawl.
const READ_TIMEOUT = 1000;
const WRITE_TIMEOUT = Number(process.env.S3_WRITE_TIMEOUT) || 5000;

const s3 = new S3Client({
    maxAttempts: 1,
    requestHandler: { connectionTimeout: 500, requestTimeout: READ_TIMEOUT, throwOnRequestTimeout: true }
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

function logFailure(operation, url, err) {
    if (err && err.name === 'TimeoutError') {
        return log(`cache ${operation} timed out for ${url}`);
    }

    if (!err || err.name !== 'NoSuchKey') {
        log(`cache ${operation} failed for ${url}:`, (err && err.message) || err);
    }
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
    } catch (err) {
        logFailure('read', url, err);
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
        }), { requestTimeout: WRITE_TIMEOUT });
    } catch (err) {
        logFailure('write', url, err);
    }
}

module.exports = { get, put, enabled };
