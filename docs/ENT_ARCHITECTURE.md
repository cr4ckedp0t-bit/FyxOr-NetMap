# Scaling Architecture: Community (OSS) vs. NetMap ENT

FyxOr NetMap is architected around three pluggable backend contracts in `server/adapters/types.ts` so the free open-source edition remains zero-dependency and fast up to **100 nodes**, while **NetMap ENT** (private commercial edition) can scale to **5,000–50,000+ nodes** across distributed sites without rewriting the UI or SNMPv3 protocol engine.

---

## Edition Comparison

| Capability | FyxOr NetMap Community (MIT) | NetMap ENT (Commercial) |
|---|---|---|
| **Node Scale** | Up to **100 nodes per map** | **5,000 – 50,000+ nodes** |
| **Deployment** | Single Node.js runtime (Linux / Docker / Electron) | Head Control Plane + Distributed Remote Collectors |
| **Workspace Storage** | Coalesced atomic JSON (`workspace-store.json`) | PostgreSQL (multi-site graph, RBAC, audit logs) |
| **Historical Metrics** | Rolling 30-day JSON (`metrics-history.json`) | TimescaleDB hypertables (30d – 1y+ retention) |
| **Polling Engine** | `LocalDiscoveryPoller` (bounded 12-worker pool + jitter) | Outbound mTLS Remote Collectors (`netmap-collector`) |
| **Authentication** | Optional server passcode (`FYXOR_ADMIN_PASSWORD`) | RBAC + OIDC / SAML / LDAP SSO + audit trails |
| **Flow & Multi-Site** | Single LAN + live `tcpdump` NIC capture | Multi-site topology stitching + NetFlow / sFlow |

---

## Pluggable Adapter Contracts (`server/adapters/types.ts`)

When forking into the private `fyxor-netmap-ent` repository, swap only these three implementations in `server.ts`:

1. **`IWorkspaceStore`**
   - **Community**: `WorkspaceStoreAndDaemon` (`server/storageAndDaemon.ts`) — debounced atomic JSON persistence (`0600`), bounded to `COMMUNITY_EDITION_LIMITS` (100 nodes/map, 300 links/map, 16 maps).
   - **ENT**: `PostgresWorkspaceStore` — transactional topology tables partitioned by site/tenant, supporting concurrent operator edits and server-side search/pagination.

2. **`IMetricsStore`**
   - **Community**: `MetricsHistoryStore` (`server/metricsHistory.ts`) — 24h 1-min ring + 30d 15-min rollup buckets in `metrics-history.json` (up to 100 tracked nodes).
   - **ENT**: `TimescaleMetricsStore` — PostgreSQL + TimescaleDB hypertables with automatic chunk compression and continuous aggregates (single database engine for both topology and telemetry).

3. **`IDiscoveryPoller`**
   - **Community**: `LocalDiscoveryPoller` (`server/adapters/localPoller.ts`) — executes local TCP/HTTP/HTTPS probes and SNMPv2c/v3 telemetry queries with bounded worker concurrency and startup jitter.
   - **ENT**: `CollectorHubPoller` — dispatches scan & telemetry jobs to remote branch/VLAN collectors communicating outbound over mTLS/HTTPS with local store-and-forward buffering during WAN outages.

---

## Repository Hygiene for Open-Core Development

- Keep **Community** in the public MIT repository (`fyxor-netmap`).
- Keep **NetMap ENT** in a separate **private repository** (`fyxor-netmap-ent`) with a commercial license—never develop proprietary ENT code on a branch of the public repository.
- Pull upstream Community bug fixes, SNMPv3 enhancements, and UI improvements into ENT while keeping ENT storage, collector federation, RBAC, and licensing isolated in private adapter modules.
