# syntax=docker/dockerfile:1

# ==============================================================================
# Stage 1: Builder (Node 22 + pnpm monorepo workspace build)
# Build context MUST be the monorepo root:
#   docker build -f apps/server/Dockerfile -t curricula-server .
# ==============================================================================
FROM node:22-alpine AS builder

WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@12.21.0 --activate

# Copy workspace manifests first for layer caching
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY packages/ai-byok/package.json ./packages/ai-byok/package.json
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN pnpm install --frozen-lockfile

# Copy workspace sources
COPY packages/core ./packages/core
COPY packages/ai-byok ./packages/ai-byok
COPY apps/server ./apps/server
COPY apps/web ./apps/web

# Build shared packages, server, and static PWA bundle
RUN pnpm --filter @curricula/core build \
  && pnpm --filter @curricula/ai-byok build \
  && pnpm --filter @curricula/server build \
  && pnpm --filter @curricula/web build

# Produce a self-contained production deployment directory
RUN pnpm --filter @curricula/server deploy --prod --legacy /deploy

# ==============================================================================
# Stage 2: Minimal Production Runtime (Node 22 Alpine, built-in node:sqlite, non-root)
# ==============================================================================
FROM node:22-alpine AS runner

WORKDIR /app

RUN apk add --no-cache ca-certificates

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data
ENV STATIC_WEB_DIR=/app/web-dist

COPY --from=builder --chown=node:node /deploy /app
COPY --from=builder --chown=node:node /repo/apps/server/dist /app/dist
COPY --from=builder --chown=node:node /repo/apps/web/dist /app/web-dist

RUN mkdir -p /app/data && chown -R node:node /app/data

USER node

EXPOSE 8787

VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
