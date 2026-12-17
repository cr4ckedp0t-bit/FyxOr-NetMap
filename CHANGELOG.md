# Changelog

All notable changes to **FyxOr NetMap** are documented in this file.

## [2.6.2] - 2026-12-17

### Fixed
- **Systemd Port & HTTPS Precedence**: Removed `EnvironmentFile=` from `fyxor-netmap.service` (systemd always lets `EnvironmentFile=` override `Environment=`, which caused `.env` files copied from `.env.example` to overwrite `PORT=34710` with `3000` and blank out `FYXOR_HTTPS_CERT`/`KEY`). The server now reads `.env` directly via `dotenv` (`quiet: true`, `override: false`), preserving `FYXOR_ADMIN_PASSWORD` while honoring installer `--https` and `--port` flags.
- **Interactive Password Prompt**: `install-linux.sh --server` now always prompts interactively even when `.env` already has a password (allowing you to press Enter to keep it or type a new one to update it).
- **Safer `.env.example`**: Commented out optional `PORT`, `HOST`, and `FYXOR_HTTPS_*` overrides so copying `.env.example` to `.env` does not interfere with installer flags.

## [2.6.1] - 2026-12-17

### Fixed
- **Automatic `.env` Loading & Password Setup**: `server.ts` now loads `.env` via `dotenv` at startup, `fyxor-netmap.service` includes `EnvironmentFile=-.../.env`, and `install-linux.sh --server` interactively prompts to set `FYXOR_ADMIN_PASSWORD` (`chmod 600`) and verifies live `/api/health` status after restart.
- **Remote Live NIC Packet Capture (`tcpdump`)**: Accepted `FYXOR_ALLOW_LOCAL_SCAN=1|true|yes`, added `AmbientCapabilities=CAP_NET_RAW CAP_NET_ADMIN` + `CapabilityBoundingSet=CAP_NET_RAW CAP_NET_ADMIN` in `fyxor-netmap.service` so `tcpdump` works under full `systemd` hardening, and improved remote disconnect diagnostics in the Packets UI.
- **Node.js 18.19+ Pre-Built Release Support**: Pre-built GitHub release tarballs (`fyxor-netmap-vX.Y.Z-linux.tar.gz`) preserve newer `dist/` timestamps so older Linux hardware running Node 18.19+ installs and runs with zero Vite rebuild step.

## [2.6.0] - 2026-12-17

### Added
- **Pluggable Backend Adapter Contracts (`server/adapters/`)**: Extracted clean `IWorkspaceStore`, `IMetricsStore`, and `IDiscoveryPoller` interfaces plus `COMMUNITY_EDITION_LIMITS` metadata exposed on `/api/health`, providing a clean open-core seam for **NetMap ENT** (PostgreSQL + TimescaleDB + distributed Remote Collectors).
- **100-Node Community Scaling**: Upgraded background daemon sweeps, `/api/monitor/check`, browser monitoring sweeps, and 30-day metrics retention from 64 to **100 nodes per map**.
- **Bounded Concurrent Polling (`LocalDiscoveryPoller`)**: Replaced sequential daemon probing with a 12-worker concurrent pool and startup jitter to eliminate CPU/UDP bursts on low-power Linux hosts.
- **Debounced Atomic Write Coalescing**: Coalesces rapid workspace saves into compact JSON atomic writes with graceful `SIGINT`/`SIGTERM` flush hooks.
- **Paginated Host & Service Tables**: Added 25-row pagination in Inventory and Monitor (Hosts & Services) plus a 100-node capacity indicator and graceful cap notice when importing or adding hosts.
- **Architecture Blueprint**: Added `docs/ENT_ARCHITECTURE.md` documenting Community vs. NetMap ENT architecture and repository hygiene.

## [2.5.0] - 2026-12-17

### Added
- **SNMPv3 (USM) Support**: Pure-Node RFC 3414 / RFC 7860 / RFC 3826 implementation (`noAuthNoPriv`, `authNoPriv`, `authPriv` with HMAC-SHA-256/SHA-1/MD5 and AES-128-CFB) for both Layer-2 switch discovery and background telemetry polling.
- **30-Day Historical Metrics**: Disk-backed rolling time-series store (`metrics-history.json`, `0600` permissions) retaining 24h 1-minute samples and 30-day 15-minute rollups for **Bandwidth (64-bit IF-MIB Rx/Tx Mbps)**, **Latency (Avg/P95/Max)**, **Uptime %**, and **CPU & Memory (%)**.
- **Interactive History & Telemetry UI**: New **Monitor → 30-Day History** view with `24h | 7d | 30d` switcher, interactive SVG crosshair charts, per-interface live throughput table, inline host CPU/bandwidth summaries, and CSV export.
- **Docker & Repository Tooling**: Multi-stage `Dockerfile`, `docker-compose.yml`, GitHub Actions CI workflow, issue/PR templates, `README.md`, `LICENSE`, and `CONTRIBUTING.md`.

### Security
- Server-stored SNMPv3 passphrases and SNMPv2c community strings are persisted only on disk (`0600`) and redacted from all workspace API responses.
- Excluded `metrics-history.json` and `.tmp` files from `.zip` and `.tar.gz` bundle downloads.

## [2.4.0] - 2026-12-16

### Added
- **Server-Side Workspace Persistence & 24/7 Background Monitor Daemon**: Maps, daemon schedules, and alert channels persist on disk (`workspace-store.json`) and continue monitoring with all browser tabs closed.
- **Outbound Alert Webhooks**: Discord, Slack, ntfy, and generic JSON webhook notifications with anti-flap cooldowns and recovery alerts.
- **Live NIC Packet Capture**: Real-time `tcpdump` SSE capture stream (defaulting to Live NIC) with protocol presets and host/port filtering.
- **SNMPv2c / LLDP / CDP / BRIDGE-MIB Discovery**: Automatic switch interface, neighbor link, and MAC-to-port topology mapping.
- **Security Hardening**: Optional `FYXOR_ADMIN_PASSWORD` session auth (`scrypt` + HMAC-SHA256 + 30s single-use tickets), IPv6/NAT64 SSRF webhook filtering, strict TLS validation, route rate limiting, CSP/CORP headers, and hardened `systemd` unit generation in `install-linux.sh`.

## [2.3.x]

### Added
- Interactive 2D topology canvas (force, hierarchical, radial, subnet grid) and Three.js 3D Walkthrough with `.glb` export.
- Zero-agent LAN discovery (ARP, ICMP, SSDP/UPnP, mDNS/Bonjour, Avahi, TCP port scan, OUI vendor fingerprinting).
- Native HTTPS/TLS support and Linux installer (`--headless` & `--electron`).
