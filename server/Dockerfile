# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --workspace=server --no-audit --no-fund
COPY server/prisma ./server/prisma
RUN npm run prisma:generate --workspace=server

FROM deps AS build
WORKDIR /app
COPY server/tsconfig.json server/tsconfig.build.json server/nest-cli.json ./server/
COPY server/src ./server/src
RUN npm run build --workspace=server

FROM node:22-alpine AS prod-deps
RUN apk add --no-cache openssl
# npm 10 installs @prisma/client's optional peer dev tools (prisma CLI and
# TypeScript) even with --omit=dev; npm 11 honors the production-only install.
RUN npm install -g npm@11.19.0 --no-audit --no-fund
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --workspace=server --omit=dev --legacy-peer-deps --no-audit --no-fund
COPY --from=deps /app/node_modules/.prisma ./node_modules/.prisma

FROM node:22-alpine AS runtime
RUN apk add --no-cache openssl tini ffmpeg
ENV NODE_ENV=production \
    NODE_USE_ENV_PROXY=1 \
    PORT=3000
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
COPY server/package.json ./package.json

RUN mkdir -p /app/storage /srv/media /downloads \
    && chown -R node:node /app/storage /srv/media /downloads

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null || exit 1

ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]

FROM node:22-alpine AS tools
RUN apk add --no-cache openssl
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY server/package.json ./package.json
COPY server/prisma/schema.prisma ./prisma/schema.prisma
COPY server/prisma/migrations ./prisma/migrations
COPY server/prisma/admin.ts server/prisma/bootstrap-admin.ts ./prisma/
COPY server/src/common/env.ts ./src/common/env.ts
USER node
