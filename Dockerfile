# Stage 1: Build client bundle and server.mjs
FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json ./
RUN npm install

COPY . .
RUN npm run build

# Stage 2: Minimal production runtime
FROM node:20-alpine AS runner

# Install lightweight network utilities used by LAN discovery & packet capture
RUN apk add --no-cache iputils iproute2 tcpdump libcap \
    && TCPDUMP_BIN="$(command -v tcpdump || true)" \
    && if [ -n "$TCPDUMP_BIN" ]; then setcap cap_net_raw,cap_net_admin=eip "$TCPDUMP_BIN" || true; fi

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist

RUN mkdir -p /data \
    && chown -R node:node /app /data \
    && chmod 700 /data

USER node

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    FYXOR_DATA_DIR=/data

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.mjs"]
