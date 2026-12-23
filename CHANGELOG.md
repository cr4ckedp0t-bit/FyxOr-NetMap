# Changelog

All notable changes to **FyxOr NetMap** are documented in this file.

## [2.7.2] - 2026-12-23

### Added
- **Self-Host Quickstart & Live Readiness Panel**: Added a compact, collapsible readiness strip at the top of **Discover → Local LAN** backed by `GET /api/readiness`, showing live pass/action-needed status for LAN Discovery, `tcpdump` Live Capture (`setcap`), Admin Passcode / HTTPS, and the 24/7 Monitor Daemon with one-click copyable fix commands and Node 26 safety notice.
- **60-Second Copyable Deploy Commands**: Added segmented **Docker Run**, **Docker Compose**, and **Linux Systemd** deploy commands with one-click Copy buttons inside both the **Discover** onboarding panel and the **Export Map** modal.
- **One-Click "Scan & Map My LAN Now"**: Self-hosted instances and connected local agents can now run an express subnet scan and open a laid-out **Radial 2D Blueprint** topology map in one click, with an optional toggle to automatically enable 24/7 background monitoring on the newly created map.

## [2.7.1] - 2026-12-23

### Added
- **TLS Certificate Expiry & HTTP Status Alerts**: HTTPS service probes now inspect peer TLS certificates with zero extra network round-trips, display days-remaining badges (`TLS 61d` / `TLS 12d` / `TLS Expired`) in the Monitor Services table and Host Inspector, and fire configurable daemon and webhook alerts (7, 14, or 30 days before expiry, expired certs, and HTTP 4xx/5xx failures).
- **Kiosk / Wallboard Mode (`?kiosk=1`)**: Added a frameless **Wallboard** button in the top bar (and `?kiosk=1` / `?rotate=N` URL launch parameters) with a live health + TLS warning status strip, fullscreen toggle, `Space` pause/resume, `Esc` exit, and automatic rotation across **2D Blueprint Radial**, **3D Layer Stack**, and **Monitor** views.
- **Cinematic 3D Layer-Label Zoom in Wallboard Mode**: In Kiosk 3D Layer Stack view, each tier now glides squarely onto its upright elevation label plaque (`L4 · EDGE`, `L3 · CORE`, `L2 · COMPUTE`, `L1 · ENDPOINTS`) momentarily before pulling back smoothly to showcase the full rotating tier.
- **3D Layer Stack Showcase & Snapshot Tools**: Added a one-click `3D Stack` launch button from the 2D toolbar, interactive **Showcase Tour**, HUD-free **Snapshot PNG** download, and selectable 3D Layer Stack vs. 3D Campus `.glb` / `.html` export.

### Security
- **Pre-Parse JSON Nesting Guard & Auth Ordering**: Moved API JSON body parsing strictly after origin and admin passcode checks, added a single-pass pre-parse nesting depth guard (`verify` hook) across all `/api/*` routes before V8 `JSON.parse()` runs, and added a startup warning if launched on an affected Node.js `26.0.0–26.15.0` runtime (CVE-2026-143945).

### Improved
- **Built-In `/docs` Serving**: The server now serves `/docs/linkedin-carousel.html` and documentation screenshots directly in both development and production modes.

## [2.7.0] - 2026-12-22

### Added
- **2D Blueprint & Radial Default View**: Set **2D Blueprint** (pure-black schematic drafting canvas) with **Radial** layout as the default topology experience across presets, new maps, and imports, with instant switching to **2D Circuit**, Hierarchy, Force, and Subnets.
- **100-Node Topology Scaling & Navigation**: Added a 100-Node Enterprise Campus preset, collapsible subnet clusters with aggregated trunk badges, semantic overview LOD at low zoom, Zone Quick-Focus bar, interactive Mini-Map radar, and one-click `Down (n)` fault cycling in both 2D and 3D views.
- **3D Layer Stack & Fault Beacons**: Added the 4-tier glass **3D Layer Stack** view alongside **3D Campus Walk**, complete with tier spotlighting, unified Flyover/Walk movement (`WASD`/Arrows, `R`/`F` or `Space`/`C` vertical, `Q`/`E` turn, `Shift` fast), and synchronized flashing red down-host cages, borders, and beacons.
- **One-Click Per-Node Packet Capture**: Launch a host-scoped packet capture directly from any node in the 2D or 3D Host Inspector, or pick any mapped host from the **Target Host** selector in the **Packets** view (automatically applies BPF `host <ip>` for Live NIC and neighbor-anchored traffic for Simulated mode).

### Improved
- **Streamlined Top Navigation**: Consolidated top-bar navigation into three clean dropdown menus (**Topology**, **Monitor**, **Inventory**) with active status and alert indicators.
- **UI & Accessibility Polish**: Added `Escape` and backdrop dismissal + ARIA dialog roles to modals, search clear buttons and empty-filter states in Topology and Inventory, keyboard Enter support for adding host ports, dynamic versioned self-host package links, and consistent dark-theme neutral surfaces and focus rings.
- **3D Dock Interaction Fix**: Resolved map selector dropdown clipping and pointer-up click hijacking over the WebGL canvas.

## [2.6.3] - 2026-12-20

### Performance
- **Compact Metrics History Storage (v2)**: Switched `metrics-history.json` to compact tuple encoding (67% smaller on disk, measured 86.5 MB → 29.0 MB), added 60-second write coalescing, and fixed counter eviction cleanup.
- **Faster Server & Streaming**: Added gzip response compression, immutable caching for hashed `/assets/*`, async `.zip` deflation, parallel webhook alert dispatch, and 200ms batched SSE packet streaming.
- **Leaner Frontend & Smoother 2D/3D Rendering**: Split local agent constants, lazy-loaded secondary views (`index.js` 1,193.5 KB → 929.5 KB raw / 230.3 KB → 188.1 KB gzip), trimmed service worker precaching to 3 core assets, added `rAF`-throttled 2D dragging, debounced `localStorage` writes, memoized history chart SVG paths, and added 3D scene memoization with `visibilitychange` pause and material caching.

### Security
- **Release Pipeline & Installer Hardening**: Passed GitHub release workflow inputs via `env:` with strict semver tag validation, validated installer/launcher ports (`1–65535`), escaped launcher defaults, moved `install-linux.sh` health-check parameters to environment variables, and blocked newline characters in admin passwords and systemd fields.
- **SNMPv2c/v3 & Network Safety**: Fixed BER length overflow and varbind loop guards, required a present signing key for authenticated non-report SNMPv3 responses, expanded outbound filtering to unwrap IPv4-compatible/NAT64/6to4 IPv6 addresses, and tightened local agent IPv4 validation.
- **API, Archive & Runtime Hardening**: Tightened cross-origin API matching, switched admin passcode verification to async `scrypt`, bounded revoked session tracking, blocked backslashes/control chars in HTTP-to-HTTPS redirects, added a startup warning when binding non-loopback without `FYXOR_ADMIN_PASSWORD`, passed `--no-dereference` to `tar`, expanded sensitive file exclusions across archive downloads/`.dockerignore`/`.gitignore`, stripped control chars from packet capture summaries and `ntfy` headers, and tightened workspace/metrics validation.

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
