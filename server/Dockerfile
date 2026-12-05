# syntax=docker/dockerfile:1

FROM node:22-alpine AS deps
RUN apk add --no-cache openssl
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY prisma ./prisma
RUN npx prisma generate

FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

FROM node:22-alpine AS runtime
RUN apk add --no-cache openssl tini ffmpeg
ENV NODE_ENV=production \
    NODE_USE_ENV_PROXY=1 \
    PORT=3000
WORKDIR /app

# node_modules comes from the deps stage so the generated Prisma client is
# present. The tools profile also uses the Prisma CLI and tsx from this image.
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY package.json ./

RUN mkdir -p /app/storage /srv/media /downloads \
    && chown -R node:node /app/storage /srv/media /downloads

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" >/dev/null || exit 1

ENTRYPOINT ["tini", "--"]
CMD ["node", "dist/main.js"]
