# Playwright ships no musl builds, so this cannot follow the Alpine image it replaces.
# The versioned base already carries the browsers and their system libraries.
FROM mcr.microsoft.com/playwright:v1.62.1-noble

ENV BROWSER_ENGINE=webkit
ENV BLOCK_RESOURCES=0
ENV NODE_ENV=production

ARG SECURITY_REFRESH=manual
RUN test -n "${SECURITY_REFRESH}" \
 && apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends tini \
 && rm -rf /var/lib/apt/lists/*

USER pwuser
WORKDIR /home/pwuser

COPY --chown=pwuser:pwuser ./package.json ./package-lock.json ./
COPY --chown=pwuser:pwuser ./server.js ./renderer.js ./s3-cache.js ./post-process.js ./health.js ./log.js ./

RUN npm ci --omit=dev \
 && npm cache clean --force

EXPOSE 3000

ENTRYPOINT ["tini", "--"]
CMD ["node", "server.js"]
