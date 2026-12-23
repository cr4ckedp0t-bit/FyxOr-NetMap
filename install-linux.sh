#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUN_USER="${SUDO_USER:-$(id -un)}"
RUN_GROUP="$(id -gn "${RUN_USER}" 2>/dev/null || echo "${RUN_USER}")"
TARGET_HOME="$(getent passwd "${RUN_USER}" 2>/dev/null | cut -d: -f6 || true)"
if [ -z "${TARGET_HOME}" ]; then
  TARGET_HOME="${HOME}"
fi
BIN_DIR="${TARGET_HOME}/.local/bin"
APPS_DIR="${TARGET_HOME}/.local/share/applications"
ICON_DIR="${TARGET_HOME}/.local/share/icons/hicolor/512x512/apps"
PORT="${FYXOR_PORT:-34710}"
WITH_ELECTRON=0
WITH_HTTPS=0
SERVER_MODE=0
FORCE_REBUILD=0
CLI_ADMIN_PASSWORD="${FYXOR_ADMIN_PASSWORD:-}"
if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ]; then
  CERT_DIR="${TARGET_HOME}/.config/fyxor-netmap/certs"
else
  CERT_DIR="${XDG_CONFIG_HOME:-${TARGET_HOME}/.config}/fyxor-netmap/certs"
fi
CERT_FILE=""
KEY_FILE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --electron) WITH_ELECTRON=1; shift ;;
    --https) WITH_HTTPS=1; shift ;;
    --server|--headless) SERVER_MODE=1; shift ;;
    --rebuild) FORCE_REBUILD=1; shift ;;
    --port)
      if [ $# -lt 2 ] || [ -z "${2:-}" ]; then
        echo "Error: --port requires a port number." >&2
        exit 1
      fi
      PORT="$2"
      shift 2
      ;;
    --port=*)
      PORT="${1#*=}"
      shift
      ;;
    --password)
      if [ $# -lt 2 ] || [ -z "${2:-}" ]; then
        echo "Error: --password requires a password value." >&2
        exit 1
      fi
      CLI_ADMIN_PASSWORD="$2"
      shift 2
      ;;
    --password=*)
      CLI_ADMIN_PASSWORD="${1#*=}"
      shift
      ;;
    -h|--help)
      echo "Usage: ./install-linux.sh [--server|--headless] [--https] [--port PORT] [--password PASS] [--electron] [--rebuild]"
      echo "  Installs FyxOr NetMap locally with desktop menu launcher (~/.local/bin/fyxor-netmap)."
      echo "  --server, --headless  Installs and starts a headless systemd background service (HOST=0.0.0.0)."
      echo "  --https               Generates a local SAN TLS certificate and enables native HTTPS (TLS 1.2+)."
      echo "  --port PORT           Listen port (default: 34710)."
      echo "  --password PASS       Sets FYXOR_ADMIN_PASSWORD in .env (otherwise prompts interactively in server mode)."
      echo "  --electron            Also installs native Electron wrapper dependencies in desktop/."
      echo "  --rebuild             Force a fresh production rebuild of dist/."
      exit 0
      ;;
    *)
      echo "Unknown option: $1 (use --help for usage)" >&2
      exit 1
      ;;
  esac
done

if ! [[ "${PORT}" =~ ^[0-9]+$ ]] || [ "${PORT}" -lt 1 ] || [ "${PORT}" -gt 65535 ]; then
  echo "Error: --port must be an integer between 1 and 65535 (got '${PORT}')." >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 18.19+ (22 LTS recommended) is required." >&2
  echo "Install Node.js from https://nodejs.org/ or your distro package manager, then re-run." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "Error: npm is required." >&2
  exit 1
fi

NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
NODE_MINOR=$(node -p "process.versions.node.split('.')[1]")
NODE_PATCH=$(node -p "process.versions.node.split('.')[2]")

if [ "${NODE_MAJOR}" -lt 18 ] || { [ "${NODE_MAJOR}" -eq 18 ] && [ "${NODE_MINOR}" -lt 19 ]; }; then
  echo "Error: FyxOr NetMap requires Node.js 18.19+ (found $(node -v))." >&2
  echo "Install Node 22 LTS on Ubuntu/Debian:" >&2
  echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs" >&2
  exit 1
fi

if [ "${NODE_MAJOR}" -eq 26 ] && { [ "${NODE_MINOR}" -lt 15 ] || { [ "${NODE_MINOR}" -eq 15 ] && [ "${NODE_PATCH}" -lt 1 ]; }; }; then
  echo "Warning: Detected Node.js $(node -v), which is affected by CVE-2026-143945. Upgrade to Node 26.15.1+ or Node 22 LTS." >&2
fi

echo "==> Checking FyxOr NetMap dependencies & build in ${APP_DIR}..."
cd "${APP_DIR}"
export npm_config_legacy_peer_deps=true
export npm_config_engine_strict=false

has_newer_source() {
  local ref="$1"
  local dir
  for dir in "${APP_DIR}/src" "${APP_DIR}/server"; do
    if [ -d "${dir}" ] && [ -n "$(find "${dir}" -type f -newer "${ref}" -print -quit 2>/dev/null || true)" ]; then
      return 0
    fi
  done
  return 1
}

NEEDS_BUILD=0
if [ "${FORCE_REBUILD}" -eq 1 ] || [ ! -f "${APP_DIR}/dist/index.html" ] || [ ! -f "${APP_DIR}/dist/server.mjs" ]; then
  NEEDS_BUILD=1
elif [ -f "${APP_DIR}/server.ts" ] && [ "${APP_DIR}/server.ts" -nt "${APP_DIR}/dist/server.mjs" ]; then
  NEEDS_BUILD=1
elif [ -f "${APP_DIR}/package.json" ] && [ "${APP_DIR}/package.json" -nt "${APP_DIR}/dist/server.mjs" ]; then
  NEEDS_BUILD=1
elif has_newer_source "${APP_DIR}/dist/server.mjs"; then
  NEEDS_BUILD=1
fi

if [ "${NEEDS_BUILD}" -eq 1 ]; then
  NODE_CAN_BUILD=0
  if [ "${NODE_MAJOR}" -gt 22 ] || { [ "${NODE_MAJOR}" -eq 22 ] && [ "${NODE_MINOR}" -ge 12 ]; } || { [ "${NODE_MAJOR}" -eq 20 ] && [ "${NODE_MINOR}" -ge 19 ]; }; then
    NODE_CAN_BUILD=1
  fi
  if [ "${NODE_CAN_BUILD}" -ne 1 ]; then
    echo "Error: Building from source requires Node.js 20.19+ or 22.12+ (found $(node -v))." >&2
    echo "Tip for older hardware running Node 18.19+:" >&2
    echo "  Download the pre-built fyxor-netmap-vX.Y.Z-linux.tar.gz from GitHub Releases" >&2
    echo "  and run './install-linux.sh --server --https' (no Vite build needed on Node 18.19+)." >&2
    echo "Or install Node 22 LTS on Ubuntu/Debian:" >&2
    echo "  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs" >&2
    exit 1
  fi
  echo "==> Source changes detected (or missing dist/); installing dependencies & rebuilding..."
  npm install --no-audit --no-fund || npm install --legacy-peer-deps --no-audit --no-fund
  npm run build
else
  npm install --omit=dev --no-audit --no-fund || npm install --omit=dev --legacy-peer-deps --no-audit --no-fund
fi

if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ]; then
  chown -R "${RUN_USER}:${RUN_GROUP}" "${APP_DIR}/dist" "${APP_DIR}/node_modules" 2>/dev/null || true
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

if [ "${WITH_HTTPS}" -eq 1 ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "Error: openssl is required for --https. Install it with: sudo apt-get install -y openssl" >&2
    exit 1
  fi
  mkdir -p "${CERT_DIR}"
  chmod 700 "${CERT_DIR}"
  CERT_FILE="${CERT_DIR}/server.crt"
  KEY_FILE="${CERT_DIR}/server.key"
  if [ ! -f "${CERT_FILE}" ] || [ ! -f "${KEY_FILE}" ]; then
    echo "==> Generating local ECDSA TLS certificate in ${CERT_DIR}..."
    HOST_SHORT=$(hostname -s 2>/dev/null || hostname || echo "fyxor-netmap")
    SAN_ENTRIES="DNS:localhost,DNS:${HOST_SHORT},DNS:${HOST_SHORT}.local,IP:127.0.0.1,IP:::1"
    for ip in $(hostname -I 2>/dev/null || true); do
      if [[ "${ip}" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ "${ip}" != "127.0.0.1" ]; then
        SAN_ENTRIES="${SAN_ENTRIES},IP:${ip}"
      fi
    done
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 \
      -sha256 -days 825 -nodes \
      -keyout "${KEY_FILE}" -out "${CERT_FILE}" \
      -subj "/CN=${HOST_SHORT}" \
      -addext "subjectAltName=${SAN_ENTRIES}" \
      -addext "keyUsage=digitalSignature,keyEncipherment" \
      -addext "extendedKeyUsage=serverAuth" >/dev/null 2>&1
    chmod 600 "${KEY_FILE}"
    chmod 644 "${CERT_FILE}"
    echo "    Certificate: ${CERT_FILE}"
  else
    echo "==> Reusing existing TLS certificate in ${CERT_DIR}"
  fi
  if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ]; then
    chown -R "${RUN_USER}:${RUN_GROUP}" "${CERT_DIR}" 2>/dev/null || true
  fi
fi

mkdir -p "${BIN_DIR}" "${APPS_DIR}" "${ICON_DIR}"

if [ -f "${APP_DIR}/public/pwa-512x512.png" ]; then
  cp "${APP_DIR}/public/pwa-512x512.png" "${ICON_DIR}/fyxor-netmap.png"
elif [ -f "${APP_DIR}/dist/pwa-512x512.png" ]; then
  cp "${APP_DIR}/dist/pwa-512x512.png" "${ICON_DIR}/fyxor-netmap.png"
fi

SCHEME="http"
if [ "${WITH_HTTPS}" -eq 1 ]; then
  SCHEME="https"
fi

DEFAULT_APP_DIR_Q=$(printf '%q' "${APP_DIR}")
DEFAULT_CERT_Q=$(printf '%q' "${CERT_FILE}")
DEFAULT_KEY_Q=$(printf '%q' "${KEY_FILE}")

cat > "${BIN_DIR}/fyxor-netmap" <<EOF
#!/usr/bin/env bash
set -euo pipefail

DEFAULT_APP_DIR=${DEFAULT_APP_DIR_Q}
DEFAULT_CERT=${DEFAULT_CERT_Q}
DEFAULT_KEY=${DEFAULT_KEY_Q}
APP_DIR="\${DEFAULT_APP_DIR}"
PORT="\${FYXOR_PORT:-${PORT}}"
if ! [[ "\${PORT}" =~ ^[0-9]+$ ]] || [ "\${PORT}" -lt 1 ] || [ "\${PORT}" -gt 65535 ]; then
  echo "Error: FYXOR_PORT must be an integer between 1 and 65535." >&2
  exit 1
fi
CERT_FILE="\${FYXOR_HTTPS_CERT:-\$DEFAULT_CERT}"
KEY_FILE="\${FYXOR_HTTPS_KEY:-\$DEFAULT_KEY}"
SCHEME="${SCHEME}"
if [ -n "\${CERT_FILE}" ] && [ -n "\${KEY_FILE}" ]; then
  SCHEME="https"
fi
URL="\${SCHEME}://127.0.0.1:\${PORT}"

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
  if [ "\${SCHEME}" = "https" ] && [ -f "\${CERT_FILE}" ]; then
    CHECK_CERT_FILE="\${CERT_FILE}" CHECK_PORT="\${PORT}" node -e "const https=require('node:https'),fs=require('node:fs'),crypto=require('node:crypto');const expected=new crypto.X509Certificate(fs.readFileSync(process.env.CHECK_CERT_FILE)).fingerprint256;const req=https.get({host:'127.0.0.1',port:Number(process.env.CHECK_PORT),path:'/api/health',rejectUnauthorized:false,timeout:1500},r=>{const fp=r.socket&&r.socket.getPeerCertificate?r.socket.getPeerCertificate().fingerprint256:'';r.resume();process.exit(fp===expected&&r.statusCode>=200&&r.statusCode<400?0:1);});req.on('error',()=>process.exit(1));req.on('timeout',()=>{req.destroy();process.exit(1);});" >/dev/null 2>&1
  else
    CHECK_URL="\${URL}/api/health" node -e "fetch(process.env.CHECK_URL).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" >/dev/null 2>&1
  fi
}

if ! is_healthy; then
  LOG_FILE="\${STATE_DIR}/server.log"

  cd "\${APP_DIR}"
  if [ -f "\${APP_DIR}/dist/server.mjs" ]; then
    HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" FYXOR_HTTPS_CERT="\${CERT_FILE}" FYXOR_HTTPS_KEY="\${KEY_FILE}" nohup node "\${APP_DIR}/dist/server.mjs" >"\${LOG_FILE}" 2>&1 &
  else
    NODE_MAJOR=\$(node -p "process.versions.node.split('.')[0]")
    NODE_MINOR=\$(node -p "process.versions.node.split('.')[1]")
    NODE_STRIP_FLAG=""
    if [ "\${NODE_MAJOR}" -eq 22 ] && [ "\${NODE_MINOR}" -ge 6 ] && [ "\${NODE_MINOR}" -lt 18 ]; then
      NODE_STRIP_FLAG="--experimental-strip-types"
    fi

    if [ "\${NODE_MAJOR}" -ge 22 ] && { [ "\${NODE_MAJOR}" -gt 22 ] || [ "\${NODE_MINOR}" -ge 6 ]; }; then
      if [ -n "\${NODE_STRIP_FLAG}" ]; then
        HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" FYXOR_HTTPS_CERT="\${CERT_FILE}" FYXOR_HTTPS_KEY="\${KEY_FILE}" nohup node "\${NODE_STRIP_FLAG}" "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
      else
        HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" FYXOR_HTTPS_CERT="\${CERT_FILE}" FYXOR_HTTPS_KEY="\${KEY_FILE}" nohup node "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
      fi
    elif [ -x "\${APP_DIR}/node_modules/.bin/tsx" ]; then
      HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" FYXOR_HTTPS_CERT="\${CERT_FILE}" FYXOR_HTTPS_KEY="\${KEY_FILE}" nohup "\${APP_DIR}/node_modules/.bin/tsx" "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
    else
      HOST=127.0.0.1 NODE_ENV=production PORT="\${PORT}" FYXOR_HTTPS_CERT="\${CERT_FILE}" FYXOR_HTTPS_KEY="\${KEY_FILE}" nohup npx --yes tsx "\${APP_DIR}/server.ts" >"\${LOG_FILE}" 2>&1 &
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

if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ]; then
  chown "${RUN_USER}:${RUN_GROUP}" "${BIN_DIR}/fyxor-netmap" "${APPS_DIR}/fyxor-netmap.desktop" 2>/dev/null || true
  chown "${RUN_USER}:${RUN_GROUP}" "${ICON_DIR}/fyxor-netmap.png" 2>/dev/null || true
fi

if command -v pkill >/dev/null 2>&1; then
  pkill -f "${APP_DIR}/(dist/server\\.mjs|server\\.ts)" >/dev/null 2>&1 || true
fi

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${APPS_DIR}" >/dev/null 2>&1 || true
fi

if [ "${SERVER_MODE}" -eq 1 ]; then
  NODE_BIN=$(command -v node)
  ENV_FILE="${APP_DIR}/.env"

  # Ensure .env exists (seeded from .env.example if present) and configure FYXOR_ADMIN_PASSWORD
  EXISTING_PW=""
  if [ -f "${ENV_FILE}" ]; then
    EXISTING_PW=$(grep -E '^FYXOR_ADMIN_PASSWORD=' "${ENV_FILE}" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' || true)
  fi

  NEW_PW=""
  if [ -n "${CLI_ADMIN_PASSWORD}" ]; then
    NEW_PW="${CLI_ADMIN_PASSWORD}"
  elif [ -t 0 ]; then
    echo ""
    echo "==> Remote Access Password Setup"
    if [ -n "${EXISTING_PW}" ]; then
      echo "    An admin password is already set in ${ENV_FILE}."
      read -r -s -p "    Press Enter to keep it, or enter a new admin password: " PW_ONE
      echo ""
    else
      echo "    Set an admin password to require login from LAN browsers (recommended when binding 0.0.0.0)."
      read -r -s -p "    Enter admin password (leave blank to skip): " PW_ONE
      echo ""
    fi
    if [ -n "${PW_ONE}" ]; then
      read -r -s -p "    Confirm admin password: " PW_TWO
      echo ""
      if [ "${PW_ONE}" != "${PW_TWO}" ]; then
        echo "Error: Passwords did not match. Re-run the installer to try again." >&2
        exit 1
      fi
      NEW_PW="${PW_ONE}"
    elif [ -n "${EXISTING_PW}" ]; then
      echo "    Keeping existing admin password in ${ENV_FILE}."
    fi
  elif [ -n "${EXISTING_PW}" ]; then
    echo "==> Non-interactive shell: keeping existing FYXOR_ADMIN_PASSWORD in ${ENV_FILE}."
  fi

  if [ -n "${NEW_PW}" ]; then
    case "${NEW_PW}" in
      *$'\n'*|*$'\r'*)
        echo "Error: Admin password must not contain newline or carriage return characters." >&2
        exit 1
        ;;
    esac
    if [ ! -f "${ENV_FILE}" ]; then
      printf '# FyxOr NetMap server environment\n' > "${ENV_FILE}"
    fi
    TMP_ENV=$(mktemp)
    grep -v -E '^(#\s*)?FYXOR_ADMIN_PASSWORD=' "${ENV_FILE}" > "${TMP_ENV}" || true
    printf 'FYXOR_ADMIN_PASSWORD=%s\n' "${NEW_PW}" >> "${TMP_ENV}"
    mv "${TMP_ENV}" "${ENV_FILE}"
    chmod 600 "${ENV_FILE}"
    sudo chown "${RUN_USER}:${RUN_GROUP}" "${ENV_FILE}" 2>/dev/null || true
    EXISTING_PW="${NEW_PW}"
    echo "==> Saved FYXOR_ADMIN_PASSWORD to ${ENV_FILE} (permissions 600)."
  elif [ -f "${ENV_FILE}" ]; then
    sudo chmod 600 "${ENV_FILE}" 2>/dev/null || chmod 600 "${ENV_FILE}" || true
    sudo chown "${RUN_USER}:${RUN_GROUP}" "${ENV_FILE}" 2>/dev/null || true
  fi

  for _svc_val in "${RUN_USER}" "${APP_DIR}" "${NODE_BIN}" "${CERT_FILE}" "${KEY_FILE}"; do
    case "${_svc_val}" in
      *$'\n'*|*$'\r'*)
        echo "Error: Invalid newline character detected in systemd service configuration." >&2
        exit 1
        ;;
    esac
  done

  TLS_ENV_LINES=""
  if [ "${WITH_HTTPS}" -eq 1 ]; then
    TLS_ENV_LINES="Environment=FYXOR_HTTPS_CERT=${CERT_FILE}
Environment=FYXOR_HTTPS_KEY=${KEY_FILE}"
  fi

  echo "==> Installing headless systemd service (fyxor-netmap.service)..."
  # Note: Do NOT use systemd EnvironmentFile= here because systemd always lets
  # EnvironmentFile= override Environment= (which would let a .env copied from
  # .env.example clobber PORT=34710 or blank out FYXOR_HTTPS_CERT/KEY).
  # Instead, dist/server.mjs loads ${APP_DIR}/.env via dotenv with override=false,
  # so FYXOR_ADMIN_PASSWORD and custom vars are read without overriding systemd flags.
  sudo tee /etc/systemd/system/fyxor-netmap.service >/dev/null <<SVCEOF
[Unit]
Description=FyxOr NetMap Network Mapper
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${RUN_USER}
WorkingDirectory=${APP_DIR}
Environment=NODE_ENV=production
Environment=HOST=0.0.0.0
Environment=PORT=${PORT}
Environment=FYXOR_ALLOW_LOCAL_SCAN=true
Environment=PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
${TLS_ENV_LINES}
ExecStart="${NODE_BIN}" "${APP_DIR}/dist/server.mjs"
Restart=on-failure
RestartSec=3
# Grant minimal packet-capture capabilities so live NIC tcpdump works under systemd hardening
AmbientCapabilities=CAP_NET_RAW CAP_NET_ADMIN
CapabilityBoundingSet=CAP_NET_RAW CAP_NET_ADMIN
PrivateTmp=true
ProtectSystem=full
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
UMask=0077

[Install]
WantedBy=multi-user.target
SVCEOF

  sudo systemctl daemon-reload
  sudo systemctl enable fyxor-netmap
  sudo systemctl restart fyxor-netmap

  HEALTH_JSON=""
  for _ in $(seq 1 30); do
    if [ "${SCHEME}" = "https" ] && [ -f "${CERT_FILE}" ]; then
      HEALTH_JSON=$(CHECK_CERT_FILE="${CERT_FILE}" CHECK_PORT="${PORT}" node -e "const https=require('node:https'),fs=require('node:fs'),crypto=require('node:crypto');const expected=new crypto.X509Certificate(fs.readFileSync(process.env.CHECK_CERT_FILE)).fingerprint256;const req=https.get({host:'127.0.0.1',port:Number(process.env.CHECK_PORT),path:'/api/health',rejectUnauthorized:false,timeout:1500},r=>{const fp=r.socket&&r.socket.getPeerCertificate?r.socket.getPeerCertificate().fingerprint256:'';if(fp!==expected){r.resume();process.exit(1);}let d='';r.on('data',c=>d+=c);r.on('end',()=>{if(r.statusCode>=200&&r.statusCode<400){process.stdout.write(d);process.exit(0);}process.exit(1);});});req.on('error',()=>process.exit(1));req.on('timeout',()=>{req.destroy();process.exit(1);});" 2>/dev/null || true)
    else
      HEALTH_JSON=$(CHECK_URL="http://127.0.0.1:${PORT}/api/health" node -e "fetch(process.env.CHECK_URL).then(async r=>{if(!r.ok)process.exit(1);process.stdout.write(await r.text());}).catch(()=>process.exit(1))" 2>/dev/null || true)
    fi
    if [ -n "${HEALTH_JSON}" ]; then
      break
    fi
    sleep 0.3
  done

  if [ -z "${HEALTH_JSON}" ]; then
    echo ""
    echo "Warning: fyxor-netmap service did not answer /api/health on port ${PORT}. Recent logs:" >&2
    sudo journalctl -u fyxor-netmap -n 25 --no-pager >&2 || true
    exit 1
  fi

  LIVE_VERSION=$(printf '%s' "${HEALTH_JSON}" | node -e "const d=JSON.parse(require('node:fs').readFileSync(0,'utf8'));process.stdout.write(String(d.version||'unknown'));" 2>/dev/null || echo "2.7.2")
  LIVE_AUTH=$(printf '%s' "${HEALTH_JSON}" | node -e "const d=JSON.parse(require('node:fs').readFileSync(0,'utf8'));process.stdout.write(d.authRequired?'ENABLED':'DISABLED');" 2>/dev/null || echo "UNKNOWN")
  TCPDUMP_STATUS="not installed (run: sudo apt-get install -y tcpdump)"
  if command -v tcpdump >/dev/null 2>&1; then
    TCPDUMP_STATUS="ready ($(command -v tcpdump) via systemd AmbientCapabilities)"
  fi

  FIRST_IP=$(hostname -I 2>/dev/null | awk '{print $1}')
  echo ""
  echo "FyxOr NetMap v${LIVE_VERSION} headless server is running!"
  echo "  - Open in any LAN browser: ${SCHEME}://${FIRST_IP:-<server-ip>}:${PORT}"
  echo "  - Password login:          ${LIVE_AUTH} (config: ${ENV_FILE})"
  echo "  - Live NIC capture:        ${TCPDUMP_STATUS}"
  if [ "${WITH_HTTPS}" -eq 1 ]; then
    echo "  - TLS certificate:         ${CERT_FILE}"
  fi
else
  echo ""
  echo "FyxOr NetMap v2.7.2 installed successfully!"
  echo "  - Run from terminal: ${BIN_DIR}/fyxor-netmap"
  echo "  - Or launch 'FyxOr NetMap' from your Linux application menu."
  if [ "${WITH_HTTPS}" -eq 1 ]; then
    echo "  - HTTPS enabled with certificate: ${CERT_FILE}"
  fi
  echo "  - Tip: make sure ~/.local/bin is in your PATH."
fi
