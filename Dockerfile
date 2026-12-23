# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# The web app, served by the API from the same origin (ADR-096).
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web ./
RUN npm run build && rm -f dist/config.json && find dist -name '*.map' -delete

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S erm && adduser -S erm -G erm
COPY --from=build --chown=erm:erm /app/node_modules ./node_modules
COPY --from=build --chown=erm:erm /app/dist ./dist
COPY --chown=erm:erm package.json ./
COPY --chown=erm:erm db ./db
COPY --chown=erm:erm scripts ./scripts
COPY --from=web --chown=erm:erm /web/dist ./web
ENV WEB_DIST_DIR=/app/web
USER erm
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1
STOPSIGNAL SIGTERM
# Tracing loads first and stays off unless OTEL_EXPORTER_OTLP_ENDPOINT is set.
CMD ["node", "--import", "./dist/tracing.js", "dist/main.js"]
