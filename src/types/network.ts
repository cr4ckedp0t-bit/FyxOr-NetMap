export type DeviceRole =
  | 'router'
  | 'switch'
  | 'firewall'
  | 'server'
  | 'database'
  | 'load_balancer'
  | 'workstation'
  | 'laptop'
  | 'phone'
  | 'access_point'
  | 'storage'
  | 'cloud_gateway'
  | 'iot';

export type OsFamily =
  | 'linux'
  | 'bsd'
  | 'windows'
  | 'macos'
  | 'ios'
  | 'android'
  | 'cisco_ios'
  | 'junos'
  | 'embedded'
  | 'unknown';

export type NodeStatus = 'up' | 'degraded' | 'down' | 'unknown';

export type LinkType = 'ethernet' | 'fiber' | 'wireless' | 'tunnel' | 'trunk';

export type LayoutMode = 'force' | 'hierarchical' | 'radial' | 'subnet_grid';

export type ServiceCheckMode = 'tcp' | 'http' | 'https';

export interface ServicePort {
  port: number;
  protocol: 'tcp' | 'udp';
  service: string;
  version?: string;
  state: 'open' | 'filtered' | 'closed';
  latencyMs?: number | null;
  monitored?: boolean;
  checkMode?: ServiceCheckMode;
  httpStatus?: number | null;
  latencyHistory?: number[];
  uptimeChecks?: number;
  uptimeSuccesses?: number;
  lastChecked?: string;
  lastError?: string;
}

export interface NetworkNode {
  id: string;
  hostname: string;
  ip: string;
  mac?: string;
  vendor?: string;
  subnet: string;
  vlan?: string;
  role: DeviceRole;
  os: OsFamily;
  osVersion?: string;
  status: NodeStatus;
  latencyMs?: number | null;
  latencyHistory?: number[];
  services: ServicePort[];
  notes?: string;
  x: number;
  y: number;
  lastChecked?: string;
  isPublicHost?: boolean;
  monitorEnabled?: boolean;
  degradedThresholdMs?: number;
  uptimeChecks?: number;
  uptimeSuccesses?: number;
  lastError?: string;
}

export interface NetworkLink {
  id: string;
  source: string;
  target: string;
  type: LinkType;
  bandwidth?: string;
  latencyMs?: number;
  label?: string;
}

export interface TopologyMap {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  layoutMode: LayoutMode;
  nodes: NetworkNode[];
  links: NetworkLink[];
}

export interface DnsProbeResponse {
  target: string;
  primaryIp: string;
  family: 4 | 6;
  records: {
    a: string[];
    aaaa: string[];
    mx: Array<{ exchange: string; priority: number }>;
    ns: string[];
    ptr: string[];
    txt: string[];
  };
}

export interface HostProbeResponse {
  target: string;
  ip: string;
  reachable: boolean;
  avgLatencyMs: number | null;
  ports: Array<{
    port: number;
    open: boolean;
    latencyMs: number | null;
    banner?: string;
  }>;
  tls: {
    subject?: string;
    issuer?: string;
    validTo?: string;
    protocol?: string;
  } | null;
  http: {
    status: number;
    server?: string;
  } | null;
  totalPortsScanned?: number;
  checkedAt: string;
}

export interface LocalInterfaceInfo {
  name: string;
  address: string;
  netmask: string;
  cidr: string;
}

export interface CapabilitiesResponse {
  localLanScan: boolean;
  hostname?: string;
  interfaces: LocalInterfaceInfo[];
}

export interface LanDiscoveredHost {
  ip: string;
  hostname: string;
  mac?: string;
  vendor?: string;
  latencyMs: number | null;
  isLocalHost?: boolean;
  isGateway?: boolean;
  role: DeviceRole;
  os: OsFamily;
  osVersion?: string;
  openPorts: Array<{
    port: number;
    service: string;
    latencyMs: number | null;
    banner?: string;
  }>;
  detectionMethod: 'arp' | 'tcp' | 'arp+tcp' | 'local';
}

export interface LanScanResponse {
  cidr: string;
  localIp?: string;
  gatewayIp?: string;
  scannedCount: number;
  totalPortsScanned?: number;
  durationMs: number;
  hosts: LanDiscoveredHost[];
}

export type MonitorSeverity = 'critical' | 'warning' | 'resolved' | 'info';

export interface MonitorConfig {
  enabled: boolean;
  intervalSec: 5 | 15 | 30 | 60;
  defaultThresholdMs: number;
  alertOnPortChange: boolean;
  serviceMonitoringEnabled: boolean;
  verifyHttpEndpoints: boolean;
  previewSimulation: boolean;
}

export interface MonitorEvent {
  id: string;
  mapId: string;
  nodeId: string;
  hostname: string;
  ip: string;
  servicePort?: number;
  serviceName?: string;
  timestamp: string;
  severity: MonitorSeverity;
  previousStatus: NodeStatus;
  nextStatus: NodeStatus;
  latencyMs: number | null;
  message: string;
  simulated?: boolean;
}

export interface MonitorTargetRequest {
  id: string;
  host: string;
  ports?: number[];
  httpPorts?: number[];
  httpsPorts?: number[];
  degradedThresholdMs?: number;
}

export interface MonitorPortResult {
  port: number;
  open: boolean;
  latencyMs: number | null;
  checkMode?: ServiceCheckMode;
  httpStatus?: number | null;
  error?: string;
}

export interface MonitorHostResult {
  id: string;
  host: string;
  resolvedIp: string | null;
  reachable: boolean;
  status: NodeStatus;
  latencyMs: number | null;
  openPorts: number[];
  closedPorts: number[];
  portResults?: MonitorPortResult[];
  skippedReason?: 'cloud_private_ip' | 'invalid_target' | 'dns_failed';
  error?: string;
  simulated?: boolean;
}

export interface MonitorCheckResponse {
  checkedAt: string;
  localLanScan: boolean;
  durationMs: number;
  source: 'server' | 'agent' | 'preview';
  results: MonitorHostResult[];
}

export type AlertChannelType = 'discord' | 'slack' | 'ntfy' | 'webhook';

export interface AlertChannel {
  id: string;
  name: string;
  type: AlertChannelType;
  url: string;
  enabled: boolean;
  minSeverity: 'critical' | 'warning';
  lastSentAt?: string;
  lastStatus?: string;
}

export interface BackgroundMonitorConfig {
  enabled: boolean;
  mapId: string | null;
  intervalSec: 15 | 30 | 60 | 300;
  defaultThresholdMs: number;
  alertOnRecovery: boolean;
}

export interface DaemonStatusSnapshot {
  running: boolean;
  lastSweepAt: string | null;
  lastSweepDurationMs: number | null;
  lastCheckedHosts: number;
  lastError: string | null;
  storagePath: string;
}

export interface ServerWorkspaceResponse {
  version: number;
  updatedAt: string | null;
  activeMapId: string | null;
  maps: TopologyMap[];
  backgroundMonitor: BackgroundMonitorConfig;
  alertChannels: AlertChannel[];
  daemonEvents: MonitorEvent[];
  daemonStatus: DaemonStatusSnapshot;
  cloudRuntime: boolean;
}

export interface SnmpInterfaceInfo {
  ifIndex: number;
  name: string;
  descr: string;
  operStatus: 'up' | 'down' | 'testing' | 'unknown';
  speedMbps: number | null;
  mac?: string;
}

export interface SnmpNeighborInfo {
  protocol: 'LLDP' | 'CDP';
  localIfIndex: number | null;
  localPort: string;
  remoteName: string;
  remotePort: string;
  remotePlatform?: string;
  remoteIp?: string;
  remoteChassisId?: string;
}

export interface SnmpFdbEntry {
  mac: string;
  ifIndex: number;
  portName: string;
}

export interface SnmpDeviceResult {
  ip: string;
  sysName: string;
  sysDescr: string;
  sysObjectId: string;
  sysLocation?: string;
  sysUptimeSec: number | null;
  role: DeviceRole;
  vendor?: string;
  os: OsFamily;
  interfaces: SnmpInterfaceInfo[];
  neighbors: SnmpNeighborInfo[];
  fdbEntries: SnmpFdbEntry[];
  latencyMs: number;
}

export interface SnmpDiscoveryResponse {
  queriedCount: number;
  respondedCount: number;
  durationMs: number;
  devices: SnmpDeviceResult[];
}

export type LiveCaptureFilterPreset =
  | 'all'
  | 'tcp'
  | 'udp'
  | 'dns'
  | 'http_https'
  | 'ssh'
  | 'icmp_arp'
  | 'snmp';

export interface LiveCaptureCapability {
  available: boolean;
  binary: string | null;
  canCapture: boolean;
  reason?: string;
  interfaces: Array<{ name: string; address: string; cidr: string }>;
}

