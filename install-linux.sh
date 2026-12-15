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

if [ ! -f "${APP_DIR}/dist/index.html" ] || [ ! -f "${APP_DIR}/dist/server.mjs" ]; then
  echo "==> Building application bundle..."
  npm install --no-audit --no-fund || npm install --legacy-peer-deps --no-audit --no-fund
  npm run build
fi

if [ "${WITH_ELECTRON}" -eq 1 ]; then
  echo "==> Installing Electron desktop wrapper in ${APP_DIR}/desktop..."
  cd "${APP_DIR}/desktop"
  rm -f package-lock.json

  NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
  NODE_MINOR=$(node -p "process.versions.node.split('.')[1]")
  if [ "${NODE_MAJOR}" -gt 22 ] || { [ "${NODE_MAJOR}" -eq 22 ] && [ "${NODE_MINOR}" -ge 12 ]; }; then
    NODE_ENV=development npm_config_ignore_scripts=false npm_config_engine_strict=false npm install --include=dev --no-audit --no-fund
  else
    # Electron 45+ uses ESM @electron/get which requires Node >= 22.12 for postinstall;
    # unpack package metadata without scripts, then fetch the official Linux binary directly.
    NODE_ENV=development npm_config_engine_strict=false npm install --include=dev --ignore-scripts --no-audit --no-fund
  fi

  ELECTRON_DIR="${APP_DIR}/desktop/node_modules/electron"
  if [ ! -x "${ELECTRON_DIR}/dist/electron" ] && [ -f "${ELECTRON_DIR}/package.json" ]; then
    if [ "${NODE_MAJOR}" -gt 22 ] || { [ "${NODE_MAJOR}" -eq 22 ] && [ "${NODE_MINOR}" -ge 12 ]; }; then
      echo "==> Downloading Electron runtime binary..."
      node "${ELECTRON_DIR}/install.js" || true
    fi
  fi

  if [ ! -x "${ELECTRON_DIR}/dist/electron" ] && [ -f "${ELECTRON_DIR}/package.json" ]; then
    ELECTRON_VER=$(node -p "require('${ELECTRON_DIR}/package.json').version")
    case "$(uname -m)" in
      x86_64|amd64) ELECTRON_ARCH="x64" ;;
      aarch64|arm64) ELECTRON_ARCH="arm64" ;;
      armv7l) ELECTRON_ARCH="armv7l" ;;
      *) ELECTRON_ARCH="" ;;
    esac

    if [ -n "${ELECTRON_VER}" ] && [ -n "${ELECTRON_ARCH}" ]; then
      ZIP_NAME="electron-v${ELECTRON_VER}-linux-${ELECTRON_ARCH}.zip"
      BASE_URL="https://github.com/electron/electron/releases/download/v${ELECTRON_VER}"
      TMP_DIR=$(mktemp -d)
      echo "==> Downloading Electron v${ELECTRON_VER} (${ELECTRON_ARCH}) for Node ${NODE_MAJOR}.${NODE_MINOR}..."
      DL_OK=0
      if command -v curl >/dev/null 2>&1; then
        curl -fsSL "${BASE_URL}/${ZIP_NAME}" -o "${TMP_DIR}/${ZIP_NAME}" && \
        curl -fsSL "${BASE_URL}/SHASUMS256.txt" -o "${TMP_DIR}/SHASUMS256.txt" && DL_OK=1 || DL_OK=0
      elif command -v wget >/dev/null 2>&1; then
        wget -qO "${TMP_DIR}/${ZIP_NAME}" "${BASE_URL}/${ZIP_NAME}" && \
        wget -qO "${TMP_DIR}/SHASUMS256.txt" "${BASE_URL}/SHASUMS256.txt" && DL_OK=1 || DL_OK=0
      fi

      if [ "${DL_OK}" -eq 1 ]; then
        if command -v sha256sum >/dev/null 2>&1; then
          EXPECTED_SHA=$(grep " \*${ZIP_NAME}$" "${TMP_DIR}/SHASUMS256.txt" | awk '{print $1}' || true)
          ACTUAL_SHA=$(sha256sum "${TMP_DIR}/${ZIP_NAME}" | awk '{print $1}')
          if [ -z "${EXPECTED_SHA}" ] || [ "${EXPECTED_SHA}" != "${ACTUAL_SHA}" ]; then
            echo "Warning: Electron SHA-256 verification failed; skipping binary extract." >&2
            DL_OK=0
          fi
        fi
      fi

      if [ "${DL_OK}" -eq 1 ]; then
        rm -rf "${ELECTRON_DIR}/dist"
        mkdir -p "${ELECTRON_DIR}/dist"
        if command -v unzip >/dev/null 2>&1; then
          unzip -q -o "${TMP_DIR}/${ZIP_NAME}" -d "${ELECTRON_DIR}/dist"
        elif command -v bsdtar >/dev/null 2>&1; then
          bsdtar -xf "${TMP_DIR}/${ZIP_NAME}" -C "${ELECTRON_DIR}/dist"
        elif command -v python3 >/dev/null 2>&1; then
          python3 -m zipfile -e "${TMP_DIR}/${ZIP_NAME}" "${ELECTRON_DIR}/dist"
          chmod +x "${ELECTRON_DIR}/dist/electron" 2>/dev/null || true
          chmod +x "${ELECTRON_DIR}/dist/chrome_crashpad_handler" 2>/dev/null || true
        fi
        if [ -x "${ELECTRON_DIR}/dist/electron" ]; then
          printf 'electron' > "${ELECTRON_DIR}/path.txt"
        fi
      fi
      rm -rf "${TMP_DIR}"
    fi
  fi

  if [ ! -x "${ELECTRON_DIR}/dist/electron" ]; then
    echo "Warning: Electron binary (${ELECTRON_DIR}/dist/electron) was not installed; launcher will fall back to browser mode." >&2
  fi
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

STATE_DIR="\${XDG_STATE_HOME:-\$HOME/.local/state}/fyxor-netmap"
mkdir -p "\${STATE_DIR}"
chmod 700 "\${STATE_DIR}"

ELECTRON_BIN="\${APP_DIR}/desktop/node_modules/.bin/electron"
ELECTRON_DIST_BIN="\${APP_DIR}/desktop/node_modules/electron/dist/electron"
ELECTRON_SANDBOX="\${APP_DIR}/desktop/node_modules/electron/dist/chrome-sandbox"

if [ -x "\${ELECTRON_BIN}" ] && [ -x "\${ELECTRON_DIST_BIN}" ]; then
  ELECTRON_SANDBOX_FLAG=""
  if [ ! -u "\${ELECTRON_SANDBOX}" ] || [ "\$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = "1" ]; then
    ELECTRON_SANDBOX_FLAG="--no-sandbox"
  fi
  ELECTRON_LOG="\${STATE_DIR}/electron.log"
  STARTED_AT=\$(date +%s)
  set +e
  if [ -n "\${ELECTRON_SANDBOX_FLAG}" ]; then
    "\${ELECTRON_BIN}" "\${ELECTRON_SANDBOX_FLAG}" "\${APP_DIR}/desktop" "\$@" 2>"\${ELECTRON_LOG}"
  else
    "\${ELECTRON_BIN}" "\${APP_DIR}/desktop" "\$@" 2>"\${ELECTRON_LOG}"
  fi
  ELECTRON_EXIT=\$?
  set -e
  ENDED_AT=\$(date +%s)
  ELAPSED=\$((ENDED_AT - STARTED_AT))
  if [ "\${ELECTRON_EXIT}" -eq 0 ] || [ "\${ELAPSED}" -ge 6 ]; then
    exit "\${ELECTRON_EXIT}"
  fi
  echo "Electron failed to start (exit \${ELECTRON_EXIT}); falling back to browser mode. See \${ELECTRON_LOG}" >&2
  tail -n 10 "\${ELECTRON_LOG}" >&2 || true
fi

is_healthy() {
  node -e "fetch('\${URL}/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1
}

if ! is_healthy; then
  LOG_FILE="\${STATE_DIR}/server.log"

  cd "\${APP_DIR}"
  if [ -f "\${APP_DIR}/dist/server.mjs" ]; then
    HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" nohup node "\${APP_DIR}/dist/server.mjs" >"\${LOG_FILE}" 2>&1 &
  else
    NODE_MAJOR=\$(node -p "process.versions.node.split('.')[0]")
    NODE_MINOR=\$(node -p "process.versions.node.split('.')[1]")
    NODE_STRIP_FLAG=""
    if [ "\${NODE_MAJOR}" -eq 22 ] && [ "\${NODE_MINOR}" -ge 6 ] && [ "\${NODE_MINOR}" -lt 18 ]; then
      NODE_STRIP_FLAG="--experimental-strip-types"
    fi

    if [ "\${NODE_MAJOR}" -ge 22 ] && { [ "\${NODE_MAJOR}" -gt 22 ] || [ "\${NODE_MINOR}" -ge 6 ]; }; then
      if [ -n "\${NODE_STRIP_FLAG}" ]; then
        HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" nohup node "\${NODE_STRIP_FLAG}" "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
      else
        HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" nohup node "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
      fi
    elif [ -x "\${APP_DIR}/node_modules/.bin/tsx" ]; then
      HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" nohup "\${APP_DIR}/node_modules/.bin/tsx" "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
    else
      HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" nohup npx --yes tsx "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
    fi
  fi

  for _ in \$(seq 1 40); do
    if is_healthy; then
      break
    fi
    sleep 0.25
  done

  if ! is_healthy; then
    echo "FyxOr NetMap backend failed to start. Check log: \${LOG_FILE}" >&2
    tail -n 20 "\${LOG_FILE}" >&2 || true
    exit 1
  fi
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

if command -v pkill >/dev/null 2>&1; then
  pkill -f "${APP_DIR}/(dist/server\\.mjs|server\\.ts)" >/dev/null 2>&1 || true
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${APPS_DIR}" >/dev/null 2>&1 || true
fi

echo ""
echo "FyxOr NetMap v2.3.1 installed successfully!"
echo "  - Run from terminal: ${BIN_DIR}/fyxor-netmap"
echo "  - Or launch 'FyxOr NetMap' from your Linux application menu."
echo "  - Tip: make sure ~/.local/bin is in your PATH."
