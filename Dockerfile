# syntax=docker/dockerfile:1
# One image for a server: the API (server/) serving the built staff dashboard (dashboard/dist) on port 4000.
# Use it through docker-compose.yml (adds MongoDB and optional HTTPS). See docs/08-deploy.md.

FROM node:24-alpine AS dashboard
WORKDIR /app/dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci
COPY dashboard/ ./
RUN npm run build

FROM node:24-alpine AS server
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/ ./
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
ENV NODE_ENV=production PORT=4000 HOST=0.0.0.0
WORKDIR /app
COPY --from=server /app/server/package.json server/package.json
COPY --from=server /app/server/node_modules server/node_modules
COPY --from=server /app/server/dist server/dist
COPY --from=dashboard /app/dashboard/dist dashboard/dist
RUN mkdir -p server/.data && chown node server/.data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:4000/api/health >/dev/null || exit 1
CMD ["node", "server/dist/index.js"]
