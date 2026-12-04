# syntax=docker/dockerfile:1
# FollowUp Desk: one image. The API serves the built React app.
# Multi-stage: each stage does one job, and only the last stage becomes the final image.

# ---- Stage 1: build the React frontend ----
FROM node:22-alpine AS web
WORKDIR /web
# Copy only the dependency files first, so this slow step is cached until they change.
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npx vite build

# ---- Stage 2: compile the TypeScript backend ----
FROM node:22-alpine AS api-build
WORKDIR /api
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/src ./src
RUN npm run build

# ---- Stage 3: backend production dependencies only (no TypeScript, Vitest, ...) ----
FROM node:22-alpine AS api-deps
WORKDIR /api
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---- Stage 4: the runtime image ----
FROM node:22-alpine
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    PORT=3000 \
    APP_VERSION=${APP_VERSION} \
    STATIC_DIR=/app/public
WORKDIR /app
# The app runs with `node` only. Removing npm, npx and corepack means less to patch and less for an attacker to use.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
           /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --from=api-deps /api/node_modules ./node_modules
COPY --from=api-build /api/dist ./dist
COPY backend/migrations ./migrations
COPY backend/package.json ./
COPY --from=web /web/dist ./public
# Don't run as root inside the container.
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" >/dev/null || exit 1
# Apply database migrations, then start the server. `exec` makes node the main process, so it receives SIGTERM and shuts down cleanly.
CMD ["sh", "-c", "node dist/migrate.js && exec node dist/server.js"]