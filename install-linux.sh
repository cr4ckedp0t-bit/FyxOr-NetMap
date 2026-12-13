#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="${HOME}/.local/bin"
APPS_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/512x512/apps"
PORT="${FYXOR_PORT:-34710}"
WITH_ELECTRON=0

for arg in "$@"; do
  case "$arg" in
    --electron) WITH_ELECTRON=1 ;;
    -h|--help)
      echo "Usage: ./install-linux.sh [--electron]"
      echo "  Installs FyxOr NetMap locally with desktop menu launcher (~/.local/bin/fyxor-netmap)."
      echo "  --electron   Also installs native Electron wrapper dependencies in desktop/."
      exit 0
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 20+ (22+ recommended) is required."
  echo "Install Node.js from https://nodejs.org/ or your distro package manager, then re-run."
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Error: npm is required."
  exit 1
fi

echo "==> Installing FyxOr NetMap runtime dependencies in ${APP_DIR}..."
cd "${APP_DIR}"
export npm_config_legacy_peer_deps=true
npm install --omit=dev --no-audit --no-fund

if [ ! -f "${APP_DIR}/dist/index.html" ]; then
  echo "==> Building frontend bundle..."
  npm install --no-audit --no-fund || npm install --legacy-peer-deps --no-audit --no-fund
  npm run build
fi

if [ "${WITH_ELECTRON}" -eq 1 ]; then
  echo "==> Installing Electron desktop wrapper in ${APP_DIR}/desktop..."
  cd "${APP_DIR}/desktop"
  npm install
  cd "${APP_DIR}"
fi

mkdir -p "${BIN_DIR}" "${APPS_DIR}" "${ICON_DIR}"

cp "${APP_DIR}/public/pwa-512x512.png" "${ICON_DIR}/fyxor-netmap.png"

cat > "${BIN_DIR}/fyxor-netmap" <<EOF
#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR}"
PORT="\${FYXOR_PORT:-${PORT}}"
URL="http://127.0.0.1:\${PORT}"

if [ -x "\${APP_DIR}/desktop/node_modules/.bin/electron" ]; then
  exec "\${APP_DIR}/desktop/node_modules/.bin/electron" "\${APP_DIR}/desktop" "\$@"
fi

is_healthy() {
  node -e "fetch('\${URL}/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1
}

if ! is_healthy; then
  NODE_MAJOR=\$(node -p "process.versions.node.split('.')[0]")
  NODE_MINOR=\$(node -p "process.versions.node.split('.')[1]")
  NODE_FLAGS=()
  if [ "\${NODE_MAJOR}" -eq 22 ] && [ "\${NODE_MINOR}" -ge 6 ] && [ "\${NODE_MINOR}" -lt 18 ]; then
    NODE_FLAGS=(--experimental-strip-types)
  fi

  STATE_DIR="\${XDG_STATE_HOME:-\$HOME/.local/state}/fyxor-netmap"
  mkdir -p "\${STATE_DIR}"
  chmod 700 "\${STATE_DIR}"
  LOG_FILE="\${STATE_DIR}/server.log"

  cd "\${APP_DIR}"
  if [ "\${NODE_MAJOR}" -ge 22 ]; then
    HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" nohup node "\${NODE_FLAGS[@]}" "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
  else
    HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" nohup npx tsx "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
  fi

  for _ in \$(seq 1 40); do
    if is_healthy; then
      break
    fi
    sleep 0.25
  done
fi

for browser in google-chrome chromium chromium-browser microsoft-edge brave-browser; do
  if command -v "\${browser}" >/dev/null 2>&1; then
    exec "\${browser}" --app="\${URL}" "\$@"
  fi
done

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "\${URL}" >/dev/null 2>&1 &
fi

echo "FyxOr NetMap running at \${URL}"
EOF

chmod +x "${BIN_DIR}/fyxor-netmap"

cat > "${APPS_DIR}/fyxor-netmap.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=FyxOr NetMap
GenericName=Network Topology Mapper
Comment=Interactive network topology mapper, host discovery console, and service inspector
Exec=${BIN_DIR}/fyxor-netmap %U
Icon=fyxor-netmap
Terminal=false
Categories=Network;System;Utility;
StartupNotify=true
StartupWMClass=FyxOr NetMap
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${APPS_DIR}" >/dev/null 2>&1 || true
fi

echo ""
echo "FyxOr NetMap installed successfully!"
echo "  - Run from terminal: ${BIN_DIR}/fyxor-netmap"
echo "  - Or launch 'FyxOr NetMap' from your Linux application menu."
echo "  - Tip: make sure ~/.local/bin is in your PATH."
