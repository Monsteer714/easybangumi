# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY web/package.json ./web/
RUN npm ci --workspace=web --no-audit --no-fund
COPY web/tsconfig.json web/tsconfig.app.json web/tsconfig.node.json web/vite.config.ts web/index.html web/.env.production ./web/
COPY web/public ./web/public
COPY web/src ./web/src
RUN npm run build --workspace=web

FROM caddy:2-alpine AS runtime
COPY --from=build /app/web/dist /srv/web
COPY web/Caddyfile /etc/caddy/Caddyfile
RUN mkdir -p /srv/media /data /config && chown -R 1001:1001 /srv/media /data /config
# The official Caddy binary carries cap_net_bind_service, so a non-root user
# can still bind ports 80/443 while /data and /config stay writable.
USER 1001:1001
EXPOSE 80 443
