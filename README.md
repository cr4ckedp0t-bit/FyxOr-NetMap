# FyxOr NetMap

**Self-hosted interactive 2D/3D network topology mapper, zero-agent LAN & SNMPv3 Layer-2 discovery tool, 24/7 host monitor, 30-day metrics historian, and live NIC packet analyzer.**

![Version](https://img.shields.io/badge/version-2.7.2-06b6d4?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-10b981?style=flat-square)
[![Docker](https://img.shields.io/badge/docker-ghcr.io%20(amd64%20%7C%20arm64)-2496ed?style=flat-square&logo=docker&logoColor=white)](https://github.com/cr4ckedp0t-bit/FyxOr-NetMap/pkgs/container/fyxor-netmap)
![Node](https://img.shields.io/badge/node-%3E%3D18.19%20(runtime)%20%7C%20%3E%3D20.19%20%2F%2022%20LTS%20(build)-339933?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-React%20%2B%20Express%20%2B%20Three.js-3178c6?style=flat-square)

FyxOr NetMap is built to stay slim, fast, and single-runtime: no Postgres, no InfluxDB, no RabbitMQ, and no heavyweight agent stack. Deploy it on a spare Linux mini-PC, homelab server, Raspberry Pi, Docker host, or Linux workstation via Electron.

---

## Screenshots

### 2D Blueprint Radial Canvas (100-Node Default)
![FyxOr NetMap 100-Node 2D Blueprint Radial Topology](docs/screenshots/topology-2d-radial-100.png)

### 3D Layer Stack (4-Tier Interactive Glass Blueprint)
Switch in one click from the **2D Blueprint Radial** canvas into the **4-Tier 3D Layer Stack**—an interactive glass blueprint tower separating your infrastructure by architectural tier with vertical fiber trunks, tier spotlighting, synchronized flashing down-host beacons, a cinematic **Showcase Tour**, and one-click **Snapshot PNG** / `.glb` / standalone `.html` export:

![FyxOr NetMap 4-Tier 3D Layer Stack](docs/screenshots/layer-stack-3d.png)

| Tier | Role Group | Mapped Devices |
| :--- | :--- | :--- |
| **L4 · Edge** | Perimeter & WAN | Cloud Gateways, Firewalls, VPN Concentrators |
| **L3 · Core** | Routing & Switching | Core Routers, L2/L3 Distribution Switches, Inter-Tier Trunks |
| **L2 · Compute** | Infrastructure & Data | Servers, Databases, NAS/Storage, Containers |
| **L1 · Endpoints** | Access & Wireless | Workstations, Laptops, Phones, Access Points, Printers, IoT |

### 3D Campus Walk, 30-Day Metrics & SNMPv3 Discovery
| 3D Campus Walk (First-Person & Flyover) | 2D Circuit Topology View |
| :---: | :---: |
| ![FyxOr NetMap 3D Campus Walk](docs/screenshots/walkthrough-3d.png) | ![FyxOr NetMap 2D Circuit Topology](docs/screenshots/topology-2d.png) |

| 30-Day Bandwidth, Latency & CPU/RAM History | SNMPv3 (USM) · LLDP · CDP Switch Discovery |
| :---: | :---: |
| ![30-Day Historical Metrics](docs/screenshots/monitor-history.png) | ![SNMPv3 Layer-2 Discovery](docs/screenshots/discover-snmpv3.png) |

---

## Key Features

- **Interactive 2D Blueprint & Circuit Canvas**: Defaults to a high-contrast **2D Blueprint** schematic in **Radial** layout (plus **2D Circuit**, Hierarchical, Force, and Subnet-Grid views) with collapsible subnet clustering, interactive Mini-Map radar, Zone Quick-Focus, flashing down-host alerts with one-click jump, shortest-path tracing, and dual dark/light themes.
- **3D Campus Walk, 3D Layer Stack & Wallboard Kiosk (Three.js)**: Switch between a walkable **3D Campus** floor and a **4-Tier Glass Layer Stack** (Edge, Core, Compute, Access) with tier spotlighting, full Flyover/Walk navigation (`WASD`/Arrows, `R`/`F` vertical, `Q`/`E` turn), synchronized flashing down-host beacons with one-click jump, inline Host Inspector, standalone `.glb` / walkable `.html` export, and a frameless **Wallboard / Kiosk Mode** (`?kiosk=1`) that auto-rotates across 2D Blueprint, 3D Layer Stack (zooming onto each tier's elevation label before revealing the full tier), and Monitor views.
- **Zero-Agent LAN Discovery**: Combines ARP neighbor tables, ICMP ping sweeps, SSDP/UPnP, mDNS/Bonjour, Avahi, TCP port scanning (up to full 65,535 range), and OUI vendor fingerprinting to discover workstations, servers, phones, IoT devices, and Smart TVs.
- **SNMPv2c & SNMPv3 (USM) Layer-2 Discovery**: Pure-Node RFC 3414 / RFC 7860 / RFC 3826 implementation (`noAuthNoPriv`, `authNoPriv`, `authPriv` with HMAC-SHA-256/SHA-1/MD5 + AES-128-CFB) to map `IF-MIB` switch interfaces, **LLDP** & **CDP** neighbor links, and `BRIDGE-MIB` MAC-to-port forwarding tables.
- **24/7 Background Monitor Daemon, TLS Cert Expiry & Webhooks**: Continuous server-side TCP/HTTP/HTTPS monitoring with automatic **TLS certificate expiration tracking** (configurable 7/14/30-day alert windows), HTTP 4xx/5xx failure detection, anti-flap cooldowns, and outbound alerts to **Discord**, **Slack**, **ntfy**, or custom JSON webhooks.
- **30-Day Historical Metrics**: Disk-backed rolling time-series store (`24h` 1-minute resolution + `30d` 15-minute rollups) graphing **Interface Bandwidth (64-bit Rx/Tx Mbps)**, **Latency (Avg / P95 / Max)**, **Uptime %**, and **CPU & Memory Utilization (%)** with per-interface breakdowns and CSV export.
- **Per-Node & Live NIC Packet Capture**: Launch a scoped packet capture directly from any host in the 2D/3D Host Inspector or switch targets in the **Packets** view. Supports real-time `tcpdump` SSE capture (with BPF `host <ip>` scoping, protocol presets, packet drill-down, and traffic timeline) running safely without root via Linux `setcap`, plus an interactive topology-aware simulator.
- **Import & Export**: Import `nmap` XML/greppable scans, Cisco/network CLI dumps, or JSON topologies; export JSON, SVG, Markdown inventory, standalone walkable 3D HTML, or `.glb`.

---

## Quick Start

After starting FyxOr NetMap locally, open **Discover → Local LAN** to verify the built-in **Self-Host Readiness** checklist (LAN scan, `tcpdump` capture capabilities, passcode/HTTPS, and 24/7 daemon) and click **Scan & Map My LAN Now** to map your subnet in one step.

### Option 1: Headless Linux Server (`systemd` + HTTPS)

Recommended for dedicated homelab servers (Ubuntu 24.04 / Debian / Fedora — pre-built release tarballs run directly on **Node 18.19+**; building from source requires **Node 20.19+ or 22 LTS**):

```bash
chmod +x install-linux.sh
./install-linux.sh --headless --https --port 34710
```

The installer builds the single-file production server (`dist/server.mjs`), generates a TLS certificate (using `mkcert` if installed, or OpenSSL fallback), configures a hardened `systemd` service (`fyxor-netmap`), and starts listening on your LAN.

### Option 2: Linux Desktop App (Workstation / Electron)

Install locally as a desktop app with menu launcher:

```bash
chmod +x install-linux.sh
./install-linux.sh --electron
```

### Option 3: Docker / Docker Compose (`linux/amd64` & `linux/arm64`)

Run the pre-built multi-arch image from GitHub Container Registry (works on x86_64 servers and Raspberry Pi / ARM64):

```bash
docker run -d \
  --name fyxor-netmap \
  --restart unless-stopped \
  --network host \
  --cap-add NET_RAW \
  --cap-add NET_ADMIN \
  -e FYXOR_ALLOW_LOCAL_SCAN=1 \
  -e FYXOR_ADMIN_PASSWORD=change-me-strong-pass \
  -v fyxor_data:/data \
  ghcr.io/cr4ckedp0t-bit/fyxor-netmap:latest
```

Or build and run locally with Docker Compose:

```bash
FYXOR_ADMIN_PASSWORD=change-me-strong-pass docker compose up -d
```

> **Note:** `--network host` (`network_mode: host`) allows ARP, mDNS, SSDP, SNMP discovery, and live NIC capture to reach your physical LAN. Persistent maps and 30-day metrics are stored in the `fyxor_data` volume (`/data`).

### Option 4: Local Development

```bash
npm install
FYXOR_ALLOW_LOCAL_SCAN=1 npm run dev
```

Open `http://localhost:3000`.

---

## Enabling Live NIC Packet Capture (Non-Root)

Live packet capture uses `tcpdump` without running FyxOr NetMap as `root`. Grant minimal Linux capture capabilities to `tcpdump`:

```bash
sudo apt-get install -y tcpdump
sudo setcap cap_net_raw,cap_net_admin=eip $(command -v tcpdump)
```

---

## Environment Variables

See [`.env.example`](.env.example) for a complete template.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP or HTTPS listen port |
| `HOST` | `0.0.0.0` | Network bind interface |
| `FYXOR_ALLOW_LOCAL_SCAN` | *(auto on loopback)* | Set to `1` to permit LAN scanning, SNMPv2c/v3 discovery, and live NIC capture from LAN clients |
| `FYXOR_ADMIN_PASSWORD` | *(disabled)* | Optional server passcode enabling `scrypt` + HMAC-SHA256 session authentication (recommended when `HOST=0.0.0.0`) |
| `FYXOR_DATA_DIR` | `~/.local/share/fyxor-netmap` | Directory for `workspace-store.json` and `metrics-history.json` (`0600` permissions) |
| `FYXOR_HTTPS_CERT` | *(unset)* | Path to PEM certificate file for native TLS |
| `FYXOR_HTTPS_KEY` | *(unset)* | Path to PEM private key file for native TLS |
| `FYXOR_HTTPS_CA` | *(unset)* | Optional PEM CA chain file |
| `FYXOR_HTTPS_REDIRECT_PORT` | *(unset)* | Optional HTTP port that 308-redirects to HTTPS |

---

## Security & Hardening

- **Optional Passcode Auth**: Set `FYXOR_ADMIN_PASSWORD` to require sign-in via `scrypt` + `timingSafeEqual` and short-lived HMAC-SHA256 Bearer tokens, with 30-second single-use tickets for SSE streams and archive downloads.
- **Credential Redaction**: Server-stored SNMPv3 passphrases and SNMPv2c community strings are saved with `0600` file permissions and are never returned to browsers.
- **SSRF & Origin Protection**: Webhook targets validate DNS resolution against IPv4, IPv6, and NAT64 private/metadata ranges with strict TLS verification (`rejectUnauthorized: true`); API routes enforce `Origin` / `Sec-Fetch-Site` checks and per-category rate limits.
- **Strict Archive Filtering**: Package downloads automatically exclude `.env*`, certificates, private keys, `workspace-store.json`, and `metrics-history.json`.

For vulnerability reporting, see [SECURITY.md](SECURITY.md).

---

## Architecture & Scalability

**FyxOr NetMap Community (MIT)** is optimized for zero-dependency, single-host deployments up to **100 nodes per map** using coalesced atomic JSON storage (`workspace-store.json` + `metrics-history.json`), bounded 12-worker concurrent polling with anti-burst jitter, and paginated host/service tables.

The backend is built around three pluggable adapter interfaces (`IWorkspaceStore`, `IMetricsStore`, `IDiscoveryPoller`) in `server/adapters/types.ts` designed to cleanly support **NetMap ENT** (commercial distributed edition for 5,000–50,000+ nodes with PostgreSQL + TimescaleDB, outbound mTLS Remote Collectors, and RBAC/SSO).

See [docs/ENT_ARCHITECTURE.md](docs/ENT_ARCHITECTURE.md) for the full scaling blueprint.

---

## License

Released under the [MIT License](LICENSE).
