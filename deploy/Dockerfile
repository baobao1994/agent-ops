# Use Debian slim so Node 22 native node:sqlite and multi-frame zstd run reliably
FROM node:22-slim AS base
RUN npm install -g pnpm@10
WORKDIR /app

# 1. Server production dependencies
FROM base AS server-prod-deps
WORKDIR /app/server
COPY server/package.json server/pnpm-lock.yaml* ./
RUN if [ -f pnpm-lock.yaml ]; then pnpm install --prod --frozen-lockfile; else pnpm install --prod; fi

# 2. Server build
FROM base AS server-build
WORKDIR /app/server
COPY server/package.json server/pnpm-lock.yaml* ./
RUN if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install; fi
COPY server/tsconfig*.json ./
COPY server/src ./src
RUN pnpm build

# 3. Web build
FROM base AS web-build
WORKDIR /app/web
COPY web/package.json web/pnpm-lock.yaml* ./
RUN if [ -f pnpm-lock.yaml ]; then pnpm install --frozen-lockfile; else pnpm install; fi
COPY web/index.html web/vite.config.* web/tsconfig*.json web/postcss.config.* web/tailwind.config.* ./
COPY web/src ./src
RUN pnpm build

# 4. Runtime image
FROM node:22-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=47400 \
    AGENT_OPS_DATA_DIR=/data \
    WEB_DIST_DIR=/app/web/dist

COPY --chown=node:node server/package.json ./server/package.json
COPY --chown=node:node --from=server-prod-deps /app/server/node_modules ./server/node_modules
COPY --chown=node:node --from=server-build /app/server/dist ./server/dist
COPY --chown=node:node --from=web-build /app/web/dist ./web/dist

RUN mkdir -p /data && chown node:node /data && chmod 700 /data

USER node

VOLUME ["/data"]
EXPOSE 47400

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 47400) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/dist/index.js"]
