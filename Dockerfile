# Stage 1: Build client bundle and server.mjs on native glibc runner architecture
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS builder

WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund --legacy-peer-deps

COPY . .
RUN npm run build

# Stage 2: Minimal production runtime (linux/amd64 & linux/arm64)
FROM node:22-alpine AS runner

ARG APP_VERSION=2.6.3

LABEL org.opencontainers.image.title="FyxOr NetMap" \
      org.opencontainers.image.description="Self-hosted interactive 2D/3D network topology mapper, zero-agent LAN & SNMPv3 L2 discovery, 24/7 host monitor, 30-day metrics history, and live NIC packet capture." \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${APP_VERSION}"

# Install lightweight network utilities used by LAN discovery & packet capture
RUN apk add --no-cache iputils iproute2 tcpdump libcap \
    && TCPDUMP_BIN="$(command -v tcpdump || true)" \
    && if [ -n "$TCPDUMP_BIN" ]; then setcap cap_net_raw,cap_net_admin=eip "$TCPDUMP_BIN" || true; fi

WORKDIR /app

# dist/server.mjs only imports express & dotenv in production (pure JS, fast on arm64)
RUN printf '{"name":"fyxor-netmap","type":"module","private":true}\n' > package.json \
    && npm install --omit=dev --no-audit --no-fund express@^4.21.2 dotenv@^17.2.3 \
    && npm cache clean --force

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
