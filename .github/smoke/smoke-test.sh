#!/usr/bin/env bash

set -Eeuo pipefail

image="${1:?usage: smoke-test.sh IMAGE}"
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
suffix="${GITHUB_RUN_ID:-local}-${RANDOM}"
network="pwprerender-smoke-${suffix}"
fixture_container="pwprerender-fixture-${suffix}"
server_container="pwprerender-server-${suffix}"
local_fixture_container="pwprerender-local-fixture-${suffix}"

cleanup() {
    status=$?
    if (( status != 0 )); then
        docker logs "${fixture_container}" || true
        docker logs "${server_container}" || true
        docker logs "${local_fixture_container}" || true
    fi
    docker rm --force "${fixture_container}" "${local_fixture_container}" "${server_container}" >/dev/null 2>&1 || true
    docker network rm "${network}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network create "${network}" >/dev/null

docker run --detach \
    --name "${fixture_container}" \
    --network "${network}" \
    --network-alias fixture \
    --mount "type=bind,source=${script_dir},target=/smoke,readonly" \
    --entrypoint node \
    "${image}" \
    /smoke/fixture-server.js >/dev/null

docker run --detach \
    --name "${server_container}" \
    --network "${network}" \
    --publish 127.0.0.1:3000:3000 \
    --env BLOCK_RESOURCES=1 \
    --env PAGE_LOAD_TIMEOUT=10000 \
    "${image}" >/dev/null

# Shares the renderer's network, so it is reachable there as localhost: browsers only allow a
# service worker in a secure context, and http://fixture is not one.
docker run --detach \
    --name "${local_fixture_container}" \
    --network "container:${server_container}" \
    --mount "type=bind,source=${script_dir},target=/smoke,readonly" \
    --entrypoint node \
    "${image}" \
    /smoke/fixture-server.js >/dev/null

curl_render() {
    curl \
        --silent \
        --show-error \
        --retry 30 \
        --retry-all-errors \
        --retry-delay 2 \
        --connect-timeout 5 \
        --max-time 120 \
        "$@"
}

render() {
    curl_render --fail "http://localhost:3000/http://fixture:8080/$1"
}

basic_response="$(render basic)"
grep --fixed-strings --quiet 'rendered-content' <<<"${basic_response}"

# App code must not reach the crawler, but structured data must.
if grep --quiet '<script[^>]*src=' <<<"${basic_response}"; then
    echo "script tags survived post-processing" >&2
    exit 1
fi

blocked_response="$(render block-resources)"
# A blocked image must resolve rather than fail. An error event would trip any onError
# fallback in the page, and the snapshot would capture whatever that swapped in.
grep --fixed-strings --quiet \
    'fetch-blocked:true recaptcha-blocked:true image-errored:false first-party-script:true' \
    <<<"${blocked_response}"

# Answering the request locally still has to mean no bytes left the browser. Asked from
# inside the network: publishing the fixture would collide with whatever holds 8080 on a
# developer's machine.
fixture_hits="$(docker exec "${server_container}" node -e \
    "fetch('http://fixture:8080/fixture-hits').then((r) => r.text()).then((t) => process.stdout.write(t))")"
if [[ "${fixture_hits}" != "0" ]]; then
    echo "blocked image reached the origin ${fixture_hits} time(s)" >&2
    exit 1
fi

# A service worker would download the site's whole precache on every render, but the
# page must still see the API and get a registration it can use.
service_worker_response="$(curl_render --fail "http://localhost:3000/http://localhost:8080/service-worker")"
grep --fixed-strings --quiet 'page-started:true service-worker-supported:true' <<<"${service_worker_response}"
service_worker_hits="$(docker exec "${server_container}" node -e \
    "fetch('http://localhost:8080/service-worker-hits').then((r) => r.text()).then((t) => process.stdout.write(t))")"
if [[ "${service_worker_hits}" != "0" ]]; then
    echo "service worker script was fetched ${service_worker_hits} time(s)" >&2
    exit 1
fi

# A context per render is what keeps one crawl's cookies out of the next one's.
for _ in 1 2; do
    storage_response="$(render storage)"
    grep --fixed-strings --quiet 'storage-seen:false cookie-seen:false' <<<"${storage_response}"
done

# The app declares its own status, so a 404 route must not be served as a 200.
seo_status="$(curl_render --output /tmp/seo-body --write-out '%{http_code}' "http://localhost:3000/http://fixture:8080/seo")"
if [[ "${seo_status}" != "404" ]]; then
    echo "expected prerender-status-code 404, got ${seo_status}" >&2
    exit 1
fi
grep --fixed-strings --quiet 'seo-content' /tmp/seo-body
grep --fixed-strings --quiet 'application/ld+json' /tmp/seo-body

# A render that never finishes must not take the browser with it.
curl --silent --output /dev/null --max-time 60 "http://localhost:3000/http://fixture:8080/hang" || true

for _ in 1 2; do
    recovered_response="$(render basic)"
    grep --fixed-strings --quiet 'rendered-content' <<<"${recovered_response}"
done

# Liveness restarts the container on this marker, so a healthy run must never set it.
health_status="$(curl_render --output /dev/null --write-out '%{http_code}' "http://localhost:3000/health")"
if [[ "${health_status}" != "200" ]]; then
    echo "health endpoint reported ${health_status} after a healthy run" >&2
    exit 1
fi
