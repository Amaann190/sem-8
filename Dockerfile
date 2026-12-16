# syntax=docker/dockerfile:1
# AgencyOS production image. Build: docker build -t agency-os .
# Run:   docker run -p 3000:3000 --env-file .env -v agencyos-data:/data agency-os

# ---- build stage: full install, typed libs, bundle API + web ----
FROM node:22-alpine AS builder
WORKDIR /app

# Install first (cacheable layer): manifests only
COPY package.json package-lock.json .npmrc ./
COPY artifacts/agency-os/package.json artifacts/agency-os/package.json
COPY artifacts/api-server/package.json artifacts/api-server/package.json
COPY lib/api-client-react/package.json lib/api-client-react/package.json
COPY lib/api-zod/package.json lib/api-zod/package.json
COPY lib/db/package.json lib/db/package.json
COPY lib/money/package.json lib/money/package.json
COPY lib/permissions/package.json lib/permissions/package.json
COPY lib/api-spec/package.json lib/api-spec/package.json
RUN npm ci

COPY tsconfig.base.json tsconfig.json ./
COPY artifacts ./artifacts
COPY lib ./lib
RUN npm run build

# ---- runtime stage ----
# The API bundle (dist/index.mjs, built by artifacts/api-server/build.mjs) inlines all of its
# dependencies and the pino worker files sit next to it, so no node_modules are needed at runtime.
# If you ever mark a package as `external` in build.mjs, run `npm ci --omit=dev` here instead.
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    SERVE_STATIC=true \
    PORT=3000 \
    UPLOADS_DIR=/data/uploads \
    LOG_DIRECTORY=/data/logs

COPY --from=builder --chown=node:node /app/dist ./dist

# Writable state (uploads, logs) lives on a volume owned by the non-root user
RUN mkdir -p /data/uploads /data/logs && chown -R node:node /data
VOLUME ["/data"]

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# The server applies the database migrations (dist/drizzle) under an advisory lock before it listens, and exits 1 if one fails.
# To migrate without starting the server (release step): node dist/index.mjs --migrate
CMD ["node", "--enable-source-maps", "dist/index.mjs"]
