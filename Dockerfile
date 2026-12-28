# syntax=docker/dockerfile:1
# Resane123 — static site + request API.
#
# Stage 1 builds the site (needs src/, tools/, shared/ and dev tooling).
# Stage 2 contains only the built site, the server and the shared module, so the
# final image has no tests, docs, sources or node_modules.

FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY tools ./tools
COPY src ./src
COPY shared ./shared
COPY assets ./assets

# Deployment URLs are baked into the HTML at build time (they can still be
# overridden at runtime through the environment, see server/runtime.mjs).
ARG SITE_URL=""
ARG FESTIVAL_BASE_URL=""
RUN SITE_URL="$SITE_URL" FESTIVAL_BASE_URL="$FESTIVAL_BASE_URL" APP_ENV=production npm run build

FROM node:22-alpine AS runtime

LABEL org.opencontainers.image.title="Resane123" \
      org.opencontainers.image.description="گروه جهادی رسانه تراز انقلاب اسلامی — وب‌سایت عمومی و درگاه سامانه جشنواره‌ها" \
      org.opencontainers.image.licenses="Proprietary"

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    SITE_ROOT=/app \
    APP_ENV=production

WORKDIR /app

# Server, shared price model shared with the browser bundle, entrypoint.
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node shared ./shared
COPY --chown=node:node deploy/docker-entrypoint.sh ./deploy/docker-entrypoint.sh

# Built site only.
COPY --from=build --chown=node:node /app/assets ./assets
COPY --from=build --chown=node:node /app/*.html ./
COPY --from=build --chown=node:node /app/robots.txt /app/sitemap.xml ./

# /data is the only writable location (mounted as a volume); the site root is
# read-only at runtime and the server serves the runtime config from the env.
RUN mkdir -p /data && chown -R node:node /data /app

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/deploy/docker-entrypoint.sh"]
