# ─── Build stage: dashboard ──────────────────────────────────────────
FROM node:22-alpine AS web-builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY dashboard ./dashboard
COPY vite.config.ts tsconfig.web.json tailwind.config.cjs postcss.config.cjs ./
RUN npm run build:web

# ─── Build stage: server ─────────────────────────────────────────────
FROM node:22-alpine AS server-builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY server ./server
COPY tsconfig.server.json ./
RUN npm run build:server

# ─── Runtime ─────────────────────────────────────────────────────────
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN addgroup -S veobridge && adduser -S veobridge -G veobridge
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=server-builder /app/dist/server ./dist/server
COPY --from=web-builder /app/dist/dashboard ./dist/dashboard
RUN mkdir -p /app/data && chown -R veobridge:veobridge /app
USER veobridge
EXPOSE 8080
ENV VEOBRIDGE_DATA_DIR=/app/data
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:8080/admin/api/health >/dev/null 2>&1 || exit 1
CMD ["node", "dist/server/index.js"]
