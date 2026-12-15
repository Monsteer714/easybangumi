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

FROM node:22-alpine AS runtime
RUN apk add --no-cache openssl tini ffmpeg
ENV NODE_ENV=production \
    NODE_USE_ENV_PROXY=1 \
    PORT=3000
WORKDIR /app

# node_modules comes from the deps stage so the generated Prisma client is
# present. The tools profile also uses the Prisma CLI and tsx from this image.
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/server/prisma ./prisma
COPY server/package.json ./package.json

RUN mkdir -p /app/storage /srv/media /downloads \
    && chown -R node:node /app/storage /srv/media /downloads

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null || exit 1

ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]
