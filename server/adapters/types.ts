import type {
  MetricsRange,
  NodeMetricsHistoryResponse,
  NodeMetricsSummary,
  RecordNodeMetricInput,
} from '../metricsHistory';
import type { SnmpAuthOptions, SnmpHostTelemetryResult } from '../snmpDiscovery';
import type {
  DaemonProbeOutcome,
  DaemonProbeTarget,
  DaemonStatusSnapshot,
  PublicServerWorkspaceState,
} from '../storageAndDaemon';

/**
 * Edition metadata and operational scale limits.
 *
 * Community Edition (MIT, flat atomic JSON) is tuned for single-site / homelab
 * deployments up to 100 nodes with zero external database dependencies.
 * NetMap ENT overrides these adapters with PostgreSQL + TimescaleDB and
 * distributed Remote Collectors for 5,000–50,000+ node deployments.
 */
export type EditionId = 'community' | 'enterprise';

export interface EditionLimits {
  edition: EditionId;
  maxNodesPerMap: number;
  maxLinksPerMap: number;
  maxMonitoredNodes: number;
  maxTrackedMetricNodes: number;
  maxMaps: number;
  distributedCollectors: boolean;
  storageBackend: 'json-file' | 'postgres-timescale';
}

export const COMMUNITY_EDITION_LIMITS: Readonly<EditionLimits> = Object.freeze({
  edition: 'community',
  maxNodesPerMap: 100,
  maxLinksPerMap: 300,
  maxMonitoredNodes: 100,
  maxTrackedMetricNodes: 100,
  maxMaps: 16,
  distributedCollectors: false,
  storageBackend: 'json-file',
});

export interface WorkspaceSavePayload {
  maps?: unknown;
  activeMapId?: unknown;
  backgroundMonitor?: unknown;
  snmpTelemetry?: unknown;
  alertChannels?: unknown;
}

/**
 * Pluggable workspace persistence & background monitor contract.
 * - Community: JSON atomic file store (`WorkspaceStoreAndDaemon`)
 * - NetMap ENT: PostgreSQL-backed clustered store
 */
export interface IWorkspaceStore {
  init(): Promise<void>;
  getState(): PublicServerWorkspaceState & { daemonStatus: DaemonStatusSnapshot };
  getSnmpTelemetryAuth(): { enabled: boolean; port: number; auth: SnmpAuthOptions };
  saveWorkspace(
    payload: WorkspaceSavePayload
  ): Promise<PublicServerWorkspaceState & { daemonStatus: DaemonStatusSnapshot }>;
  clearDaemonEvents(): Promise<void>;
  sendTestAlert(channelId: string): Promise<{ ok: boolean; statusCode: number | null; detail: string }>;
  runDaemonSweep(): Promise<DaemonStatusSnapshot>;
  flush(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Pluggable 30-day historical metrics contract.
 * - Community: In-memory + atomic JSON ring/rollup store (`MetricsHistoryStore`)
 * - NetMap ENT: TimescaleDB hypertable store with continuous aggregates
 */
export interface IMetricsStore {
  init(): Promise<void>;
  recordSample(input: RecordNodeMetricInput): void;
  getSummary(): NodeMetricsSummary[];
  getNodeHistory(nodeId: string, range: MetricsRange): NodeMetricsHistoryResponse | null;
  clearHistory(nodeId?: string): Promise<void>;
  flushToDisk(): Promise<void>;
}

export interface SnmpMetricPollTarget {
  id: string;
  ip: string;
}

export interface PollerSweepOptions {
  allowLocal: boolean;
  concurrency?: number;
  jitterMs?: number;
}

/**
 * Pluggable host reachability & SNMP telemetry polling contract.
 * - Community: Bounded concurrent local socket/UDP worker pool (`LocalDiscoveryPoller`)
 * - NetMap ENT: Distributed mTLS Remote Collector Hub dispatcher
 */
export interface IDiscoveryPoller {
  readonly mode: 'local' | 'collector-hub';
  probeTargets(
    targets: DaemonProbeTarget[],
    options: PollerSweepOptions
  ): Promise<DaemonProbeOutcome[]>;
  querySnmpMetricsBatch(
    targets: SnmpMetricPollTarget[],
    auth: SnmpAuthOptions,
    port: number,
    timeoutMs?: number,
    concurrency?: number
  ): Promise<Map<string, SnmpHostTelemetryResult>>;
}
