# Multi-stage Dockerfile for Housing Scout (Node.js 26 Active LTS + pnpm 12, zero Corepack)
FROM node:26-slim AS base
RUN npm install -g pnpm@12 --allow-scripts=pnpm
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/pipeline/package.json packages/pipeline/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile

FROM deps AS build
ARG VITE_SENTRY_DSN=""
ENV VITE_SENTRY_DSN=${VITE_SENTRY_DSN}
COPY . .
RUN pnpm build

FROM deps AS prod-deps
COPY package.json pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/pipeline/package.json packages/pipeline/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY pnpm-lock.yaml* ./
RUN pnpm install --prod --frozen-lockfile

# Lean Cloud Run Service target (SPA static assets + Fastify 5 API, zero Playwright/Chromium)
FROM node:26-slim AS runtime-api
ENV NODE_ENV=production
ENV TZ=UTC
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages ./packages
COPY --from=prod-deps /app/apps ./apps
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/db/dist ./packages/db/dist
COPY --from=build /app/packages/db/drizzle ./packages/db/drizzle
COPY --from=build /app/packages/pipeline/dist ./packages/pipeline/dist
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
EXPOSE 3000
CMD ["node", "--import", "./apps/api/dist/instrument.js", "apps/api/dist/server.js"]

# Cloud Run Job target for nightly ingestion, deduplication, evaluation & digests
FROM node:26-slim AS runtime-worker
ENV NODE_ENV=production
ENV TZ=UTC
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/packages ./packages
COPY --from=prod-deps /app/apps ./apps
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/packages/db/dist ./packages/db/dist
COPY --from=build /app/packages/db/drizzle ./packages/db/drizzle
COPY --from=build /app/packages/pipeline/dist ./packages/pipeline/dist
COPY --from=build /app/apps/worker/dist ./apps/worker/dist
CMD ["node", "--import", "./apps/worker/dist/instrument.js", "apps/worker/dist/index.js"]
