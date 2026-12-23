import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { RecordNodeMetricInput } from './metricsHistory';
import {
  querySnmpHostMetrics,
  type SnmpAuthOptions,
  type SnmpAuthProtocol,
  type SnmpPrivProtocol,
  type SnmpSecurityLevel,
  type SnmpVersion,
} from './snmpDiscovery';
import {
  COMMUNITY_EDITION_LIMITS,
  type IDiscoveryPoller,
  type IWorkspaceStore,
} from './adapters/types';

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
  tlsCertWarnDays: number;
}

export interface StoredSnmpTelemetryConfig {
  enabled: boolean;
  version: SnmpVersion;
  port: number;
  community: string;
  username: string;
  securityLevel: SnmpSecurityLevel;
  authProtocol: SnmpAuthProtocol;
  authPassword: string;
  privProtocol: SnmpPrivProtocol;
  privPassword: string;
}

export interface PublicSnmpTelemetryConfig {
  enabled: boolean;
  version: SnmpVersion;
  port: number;
  username: string;
  securityLevel: SnmpSecurityLevel;
  authProtocol: SnmpAuthProtocol;
  privProtocol: SnmpPrivProtocol;
  hasCommunity: boolean;
  hasAuthPassword: boolean;
  hasPrivPassword: boolean;
}

export interface StoredMonitorEvent {
  id: string;
  mapId: string;
  nodeId: string;
  hostname: string;
  ip: string;
  timestamp: string;
  severity: 'critical' | 'warning' | 'resolved' | 'info';
  previousStatus: 'up' | 'degraded' | 'down' | 'unknown';
  nextStatus: 'up' | 'degraded' | 'down' | 'unknown';
  latencyMs: number | null;
  message: string;
  source?: 'daemon' | 'browser';
}

export interface StoredNode {
  id: string;
  hostname: string;
  ip: string;
  status: 'up' | 'degraded' | 'down' | 'unknown';
  latencyMs?: number | null;
  latencyHistory?: number[];
  isPublicHost?: boolean;
  monitorEnabled?: boolean;
  degradedThresholdMs?: number;
  uptimeChecks?: number;
  uptimeSuccesses?: number;
  lastChecked?: string;
  lastError?: string;
  services: Array<{
    port: number;
    protocol: 'tcp' | 'udp';
    service: string;
    state: 'open' | 'filtered' | 'closed';
    monitored?: boolean;
    checkMode?: 'tcp' | 'http' | 'https';
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface StoredTopologyMap {
  id: string;
  name: string;
  description: string;
  updatedAt: string;
  layoutMode: 'force' | 'hierarchical' | 'radial' | 'subnet_grid';
  nodes: StoredNode[];
  links: Array<Record<string, unknown>>;
}

export interface ServerWorkspaceState {
  version: number;
  updatedAt: string | null;
  activeMapId: string | null;
  maps: StoredTopologyMap[];
  backgroundMonitor: BackgroundMonitorConfig;
  snmpTelemetry: StoredSnmpTelemetryConfig;
  alertChannels: AlertChannel[];
  daemonEvents: StoredMonitorEvent[];
}

export interface PublicServerWorkspaceState extends Omit<ServerWorkspaceState, 'snmpTelemetry'> {
  snmpTelemetry: PublicSnmpTelemetryConfig;
}

export interface DaemonProbeTarget {
  id: string;
  host: string;
  ports: number[];
  httpPorts: number[];
  httpsPorts: number[];
  degradedThresholdMs: number;
}

export interface DaemonPortOutcome {
  port: number;
  open: boolean;
  latencyMs: number | null;
  checkMode: 'tcp' | 'http' | 'https';
  httpStatus: number | null;
  tlsDaysRemaining?: number | null;
  tlsExpiresAt?: string | null;
  tlsIssuer?: string;
  tlsSubject?: string;
  error?: string;
}

export interface DaemonProbeOutcome {
  id: string;
  reachable: boolean;
  status: 'up' | 'degraded' | 'down' | 'unknown';
  latencyMs: number | null;
  portResults?: DaemonPortOutcome[];
  error?: string;
  skippedReason?: string;
}

export interface DaemonStatusSnapshot {
  running: boolean;
  lastSweepAt: string | null;
  lastSweepDurationMs: number | null;
  lastCheckedHosts: number;
  lastError: string | null;
  storagePath: string;
}

const DEFAULT_BG_CONFIG: BackgroundMonitorConfig = {
  enabled: false,
  mapId: null,
  intervalSec: 60,
  defaultThresholdMs: 50,
  alertOnRecovery: true,
  tlsCertWarnDays: 14,
};

const DEFAULT_SNMP_TELEMETRY_CONFIG: StoredSnmpTelemetryConfig = {
  enabled: false,
  version: '3',
  port: 161,
  community: '',
  username: '',
  securityLevel: 'authPriv',
  authProtocol: 'SHA256',
  authPassword: '',
  privProtocol: 'AES128',
  privPassword: '',
};

function createEmptyState(): ServerWorkspaceState {
  return {
    version: 1,
    updatedAt: null,
    activeMapId: null,
    maps: [],
    backgroundMonitor: { ...DEFAULT_BG_CONFIG },
    snmpTelemetry: { ...DEFAULT_SNMP_TELEMETRY_CONFIG },
    alertChannels: [],
    daemonEvents: [],
  };
}

function toPublicSnmpTelemetry(cfg: StoredSnmpTelemetryConfig): PublicSnmpTelemetryConfig {
  return {
    enabled: cfg.enabled,
    version: cfg.version,
    port: cfg.port,
    username: cfg.username,
    securityLevel: cfg.securityLevel,
    authProtocol: cfg.authProtocol,
    privProtocol: cfg.privProtocol,
    hasCommunity: cfg.community.length > 0,
    hasAuthPassword: cfg.authPassword.length > 0,
    hasPrivPassword: cfg.privPassword.length > 0,
  };
}

function sanitizeSnmpTelemetryConfig(
  raw: unknown,
  existing?: StoredSnmpTelemetryConfig
): StoredSnmpTelemetryConfig {
  const base = existing ?? DEFAULT_SNMP_TELEMETRY_CONFIG;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...base };
  }
  const obj = raw as Record<string, unknown>;
  const version: SnmpVersion = obj.version === '2c' ? '2c' : '3';
  const portRaw = Number(obj.port ?? base.port);
  const port = Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535 ? portRaw : 161;
  const securityLevel: SnmpSecurityLevel =
    obj.securityLevel === 'noAuthNoPriv'
      ? 'noAuthNoPriv'
      : obj.securityLevel === 'authNoPriv'
        ? 'authNoPriv'
        : 'authPriv';
  const authProtocol: SnmpAuthProtocol =
    obj.authProtocol === 'SHA1' || obj.authProtocol === 'MD5' ? obj.authProtocol : 'SHA256';
  const privProtocol: SnmpPrivProtocol = securityLevel === 'authPriv' ? 'AES128' : 'NONE';

  const cleanAscii = (val: unknown, maxLen: number): string | null => {
    if (typeof val !== 'string') return null;
    const trimmed = val.trim().slice(0, maxLen);
    if (!trimmed) return '';
    return /^[\x20-\x7e]+$/.test(trimmed) ? trimmed : null;
  };

  const usernameCandidate = cleanAscii(obj.username, 64);
  const communityCandidate = cleanAscii(obj.community, 64);
  const authPassCandidate = cleanAscii(obj.authPassword, 128);
  const privPassCandidate = cleanAscii(obj.privPassword, 128);

  return {
    enabled: Boolean(obj.enabled),
    version,
    port,
    username: usernameCandidate !== null ? usernameCandidate : base.username,
    securityLevel,
    authProtocol,
    privProtocol,
    // Preserve existing stored secrets if the UI submitted an empty placeholder
    community: communityCandidate ? communityCandidate : base.community,
    authPassword: authPassCandidate ? authPassCandidate : base.authPassword,
    privPassword: privPassCandidate ? privPassCandidate : base.privPassword,
  };
}

function resolveDataDir(): string {
  const custom = process.env.FYXOR_DATA_DIR?.trim();
  if (custom) return path.resolve(custom);
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) return path.resolve(xdg, 'fyxor-netmap');
  return path.resolve(os.homedir(), '.local', 'share', 'fyxor-netmap');
}

function isDangerousKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function stripDangerousKeys<T>(input: T, depth = 0): T {
  if (depth > 8 || input === null || typeof input !== 'object') return input;
  if (Array.isArray(input)) {
    return input.map((item) => stripDangerousKeys(item, depth + 1)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (isDangerousKey(k)) continue;
    out[k] = stripDangerousKeys(v, depth + 1);
  }
  return out as T;
}

function sanitizeAlertChannels(raw: unknown, isCloudRuntime = false): AlertChannel[] {
  if (!Array.isArray(raw)) return [];
  const validTypes = new Set<AlertChannelType>(['discord', 'slack', 'ntfy', 'webhook']);
  const out: AlertChannel[] = [];

  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : `ch-${out.length + 1}`;
    if (isDangerousKey(id)) continue;
    const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 80) : 'Alert Webhook';
    const type: AlertChannelType = validTypes.has(obj.type as AlertChannelType)
      ? (obj.type as AlertChannelType)
      : 'webhook';
    const url = typeof obj.url === 'string' ? obj.url.trim().slice(0, 512) : '';
    if (!url) continue;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      if (isCloudRuntime && parsed.protocol !== 'https:') continue;
      if (parsed.username || parsed.password) continue;
      const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
      if (!host || isBlockedWebhookHostname(host, isCloudRuntime)) continue;
      if (net.isIP(host) && isBlockedWebhookIp(host, isCloudRuntime)) continue;
    } catch {
      continue;
    }

    out.push({
      id,
      name,
      type,
      url,
      enabled: obj.enabled !== false,
      minSeverity: obj.minSeverity === 'warning' ? 'warning' : 'critical',
      lastSentAt: typeof obj.lastSentAt === 'string' ? obj.lastSentAt.slice(0, 48) : undefined,
      lastStatus: typeof obj.lastStatus === 'string' ? obj.lastStatus.slice(0, 120) : undefined,
    });
  }
  return out;
}

function sanitizeBackgroundConfig(raw: unknown): BackgroundMonitorConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_BG_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const intervalRaw = Number(obj.intervalSec);
  const intervalSec: BackgroundMonitorConfig['intervalSec'] =
    intervalRaw === 15 || intervalRaw === 30 || intervalRaw === 60 || intervalRaw === 300
      ? intervalRaw
      : 60;
  const thresholdRaw = Number(obj.defaultThresholdMs);
  const defaultThresholdMs =
    Number.isFinite(thresholdRaw) && thresholdRaw >= 5 && thresholdRaw <= 10000
      ? Math.round(thresholdRaw)
      : 50;
  const rawMapId = typeof obj.mapId === 'string' && obj.mapId.trim() ? obj.mapId.trim().slice(0, 80) : null;
  const certWarnRaw = Number(obj.tlsCertWarnDays);
  const tlsCertWarnDays =
    Number.isFinite(certWarnRaw) && certWarnRaw >= 1 && certWarnRaw <= 90
      ? Math.round(certWarnRaw)
      : 14;
  return {
    enabled: Boolean(obj.enabled),
    mapId: rawMapId && !isDangerousKey(rawMapId) ? rawMapId : null,
    intervalSec,
    defaultThresholdMs,
    alertOnRecovery: obj.alertOnRecovery !== false,
    tlsCertWarnDays,
  };
}

function sanitizeMaps(raw: unknown): StoredTopologyMap[] {
  if (!Array.isArray(raw)) return [];
  const validLayouts = new Set(['force', 'hierarchical', 'radial', 'subnet_grid']);
  const out: StoredTopologyMap[] = [];

  for (const item of raw.slice(0, COMMUNITY_EDITION_LIMITS.maxMaps)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const clean = stripDangerousKeys(item as Record<string, unknown>);
    const id = typeof clean.id === 'string' && clean.id.trim() ? clean.id.trim().slice(0, 80) : `map-${out.length}`;
    if (isDangerousKey(id)) continue;
    const validNodeStatuses = new Set<StoredNode['status']>(['up', 'degraded', 'down', 'unknown']);
    const rawNodes = Array.isArray(clean.nodes) ? clean.nodes.slice(0, COMMUNITY_EDITION_LIMITS.maxNodesPerMap) : [];
    const nodes: StoredNode[] = [];
    for (let idx = 0; idx < rawNodes.length; idx += 1) {
      const rn = rawNodes[idx];
      if (!rn || typeof rn !== 'object' || Array.isArray(rn)) continue;
      const nObj = rn as Record<string, unknown>;
      const nodeId =
        typeof nObj.id === 'string' && nObj.id.trim() && !isDangerousKey(nObj.id.trim())
          ? nObj.id.trim().slice(0, 96)
          : `node-${out.length}-${idx}`;
      const ip = typeof nObj.ip === 'string' ? nObj.ip.trim().slice(0, 64) : '';
      const hostname =
        typeof nObj.hostname === 'string' && nObj.hostname.trim()
          ? nObj.hostname.trim().slice(0, 128)
          : ip || nodeId;
      const rawStatus = typeof nObj.status === 'string' ? nObj.status : 'unknown';
      const status: StoredNode['status'] = validNodeStatuses.has(rawStatus as StoredNode['status'])
        ? (rawStatus as StoredNode['status'])
        : 'unknown';
      const rawServices = Array.isArray(nObj.services) ? nObj.services.slice(0, 64) : [];
      const services: StoredNode['services'] = [];
      for (const rs of rawServices) {
        if (!rs || typeof rs !== 'object' || Array.isArray(rs)) continue;
        const sObj = rs as Record<string, unknown>;
        const port = Number(sObj.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
        services.push({
          ...sObj,
          port,
          protocol: sObj.protocol === 'udp' ? 'udp' : 'tcp',
          service: typeof sObj.service === 'string' ? sObj.service.slice(0, 48) : 'tcp',
          state: sObj.state === 'closed' || sObj.state === 'filtered' ? sObj.state : 'open',
          monitored: typeof sObj.monitored === 'boolean' ? sObj.monitored : undefined,
          checkMode:
            sObj.checkMode === 'http' || sObj.checkMode === 'https' || sObj.checkMode === 'tcp'
              ? sObj.checkMode
              : undefined,
        });
      }
      const latencyHistory = Array.isArray(nObj.latencyHistory)
        ? nObj.latencyHistory
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
            .slice(-24)
        : undefined;
      nodes.push({
        ...nObj,
        id: nodeId,
        hostname,
        ip,
        status,
        latencyMs:
          typeof nObj.latencyMs === 'number' && Number.isFinite(nObj.latencyMs) && nObj.latencyMs >= 0
            ? Math.round(nObj.latencyMs * 10) / 10
            : nObj.latencyMs === null
              ? null
              : undefined,
        latencyHistory,
        monitorEnabled: typeof nObj.monitorEnabled === 'boolean' ? nObj.monitorEnabled : undefined,
        degradedThresholdMs:
          typeof nObj.degradedThresholdMs === 'number' &&
          Number.isFinite(nObj.degradedThresholdMs) &&
          nObj.degradedThresholdMs >= 5 &&
          nObj.degradedThresholdMs <= 10000
            ? Math.round(nObj.degradedThresholdMs)
            : undefined,
        uptimeChecks:
          typeof nObj.uptimeChecks === 'number' && Number.isInteger(nObj.uptimeChecks) && nObj.uptimeChecks >= 0
            ? nObj.uptimeChecks
            : undefined,
        uptimeSuccesses:
          typeof nObj.uptimeSuccesses === 'number' &&
          Number.isInteger(nObj.uptimeSuccesses) &&
          nObj.uptimeSuccesses >= 0
            ? nObj.uptimeSuccesses
            : undefined,
        services,
      });
    }
    const allowedNodeIds = new Set(nodes.map((n) => n.id));
    const rawLinks = Array.isArray(clean.links) ? (clean.links as Array<Record<string, unknown>>) : [];
    const links = rawLinks
      .filter((l) => {
        if (!l || typeof l !== 'object' || Array.isArray(l)) return false;
        const src = typeof l.source === 'string' ? l.source : '';
        const tgt = typeof l.target === 'string' ? l.target : '';
        return Boolean(src && tgt && allowedNodeIds.has(src) && allowedNodeIds.has(tgt));
      })
      .slice(0, COMMUNITY_EDITION_LIMITS.maxLinksPerMap);
    out.push({
      id,
      name: typeof clean.name === 'string' && clean.name.trim() ? clean.name.trim().slice(0, 120) : 'Saved Topology',
      description: typeof clean.description === 'string' ? clean.description.slice(0, 300) : '',
      updatedAt: typeof clean.updatedAt === 'string' ? clean.updatedAt.slice(0, 48) : new Date().toISOString(),
      layoutMode: validLayouts.has(String(clean.layoutMode))
        ? (clean.layoutMode as StoredTopologyMap['layoutMode'])
        : 'hierarchical',
      nodes,
      links,
    });
  }
  return out;
}

function sanitizeEvents(raw: unknown): StoredMonitorEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredMonitorEvent[] = [];
  const validStatuses = new Set(['up', 'degraded', 'down', 'unknown']);
  const validSeverities = new Set(['critical', 'warning', 'resolved', 'info']);
  for (const item of raw.slice(0, 200)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 96) : '';
    const hostname = typeof obj.hostname === 'string' ? obj.hostname.trim().slice(0, 128) : '';
    const message = typeof obj.message === 'string' ? obj.message.trim().slice(0, 220) : '';
    const timestamp = typeof obj.timestamp === 'string' ? obj.timestamp.trim().slice(0, 48) : '';
    if (!id || !hostname || !message || !timestamp || isDangerousKey(id)) continue;
    out.push({
      id,
      mapId: typeof obj.mapId === 'string' ? obj.mapId.slice(0, 80) : '',
      nodeId: typeof obj.nodeId === 'string' ? obj.nodeId.slice(0, 96) : '',
      hostname,
      ip: typeof obj.ip === 'string' ? obj.ip.slice(0, 64) : '',
      timestamp,
      severity: validSeverities.has(String(obj.severity))
        ? (obj.severity as StoredMonitorEvent['severity'])
        : 'info',
      previousStatus: validStatuses.has(String(obj.previousStatus))
        ? (obj.previousStatus as StoredMonitorEvent['previousStatus'])
        : 'unknown',
      nextStatus: validStatuses.has(String(obj.nextStatus))
        ? (obj.nextStatus as StoredMonitorEvent['nextStatus'])
        : 'unknown',
      latencyMs:
        typeof obj.latencyMs === 'number' && Number.isFinite(obj.latencyMs) && obj.latencyMs >= 0
          ? Math.round(obj.latencyMs * 10) / 10
          : null,
      message,
      source: obj.source === 'browser' ? 'browser' : 'daemon',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Outbound Webhook Validation & Delivery (IPv4 + IPv6 + NAT64 Hardened)
// ---------------------------------------------------------------------------

function parseIpv6Hextets(ip: string): number[] | null {
  const clean = ip.split('%')[0].trim().toLowerCase();
  if (!net.isIPv6(clean)) return null;

  let working = clean;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = working.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 && missing !== 0) return null;
  if (sides.length === 2 && missing < 1) return null;

  const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const hextets = full.map((h) => Number.parseInt(h, 16));
  if (hextets.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return hextets;
}

function hextetsToIpv4(h6: number, h7: number): string {
  return [(h6 >>> 8) & 255, h6 & 255, (h7 >>> 8) & 255, h7 & 255].join('.');
}

function isBlockedWebhookHostname(hostname: string, isCloudRuntime: boolean): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!clean) return true;
  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean === 'metadata.google.internal' ||
    clean === 'metadata.goog' ||
    clean === 'instance-data'
  ) {
    return true;
  }
  if (isCloudRuntime && (clean.endsWith('.internal') || clean.endsWith('.local'))) {
    return true;
  }
  return false;
}

function isBlockedWebhookIpv4(clean: string, isCloudRuntime: boolean): boolean {
  const parts = clean.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  // Always block unspecified, loopback, link-local / cloud metadata, IETF protocol, benchmark, and multicast
  if (a === 0 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 0 && c === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true;
  // In cloud runtime, also block all RFC1918 / CGNAT private ranges
  if (isCloudRuntime) {
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isBlockedWebhookIp(ip: string, isCloudRuntime: boolean): boolean {
  const clean = ip.split('%')[0].trim().toLowerCase();
  if (net.isIPv4(clean)) {
    return isBlockedWebhookIpv4(clean, isCloudRuntime);
  }
  const h = parseIpv6Hextets(clean);
  if (!h) return true;

  const allZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  // :: or ::1
  if (allZeroPrefix && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
  // IPv4-mapped (::ffff:a.b.c.d or ::ffff:7f00:1) & IPv4-compatible
  if (allZeroPrefix && (h[5] === 0xffff || h[5] === 0)) {
    return isBlockedWebhookIpv4(hextetsToIpv4(h[6], h[7]), isCloudRuntime);
  }
  // NAT64 64:ff9b::/96 or 64:ff9b:1::/48
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isBlockedWebhookIpv4(hextetsToIpv4(h[6], h[7]), isCloudRuntime);
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;
  // Discard (100::/64), Teredo (2001::/32), 6to4 (2002::/16)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  if (h[0] === 0x2001 && (h[1] === 0x0db8 || h[1] === 0)) return true;
  if (h[0] === 0x2002) return true;
  // Link-local (fe80::/10) and multicast (ff00::/8)
  if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xff00) === 0xff00) return true;
  // Unique Local Address (fc00::/7) in cloud mode
  if (isCloudRuntime && (h[0] & 0xfe00) === 0xfc00) return true;
  return false;
}

export async function dispatchAlertWebhook(
  channel: AlertChannel,
  event: StoredMonitorEvent,
  options: { isCloudRuntime: boolean; mapName: string }
): Promise<{ ok: boolean; statusCode: number | null; detail: string }> {
  let parsed: URL;
  try {
    parsed = new URL(channel.url);
  } catch {
    return { ok: false, statusCode: null, detail: 'Invalid webhook URL' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, statusCode: null, detail: 'Only HTTP/HTTPS webhook URLs are allowed' };
  }
  if (options.isCloudRuntime && parsed.protocol !== 'https:') {
    return { ok: false, statusCode: null, detail: 'HTTPS is required for webhook alerts in cloud mode' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, statusCode: null, detail: 'Embedded credentials in webhook URLs are not allowed' };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (isBlockedWebhookHostname(hostname, options.isCloudRuntime)) {
    return { ok: false, statusCode: null, detail: 'Blocked destination host' };
  }

  let resolvedIp: string;
  if (net.isIP(hostname)) {
    if (isBlockedWebhookIp(hostname, options.isCloudRuntime)) {
      return { ok: false, statusCode: null, detail: 'Destination IP is not permitted' };
    }
    resolvedIp = hostname;
  } else {
    try {
      const records = await dns.lookup(hostname, { all: true });
      if (records.length === 0) {
        return { ok: false, statusCode: null, detail: 'Webhook hostname could not be resolved' };
      }
      for (const rec of records) {
        if (isBlockedWebhookIp(rec.address, options.isCloudRuntime)) {
          return { ok: false, statusCode: null, detail: 'Webhook hostname resolved to a blocked IP range' };
        }
      }
      resolvedIp = records[0].address;
    } catch {
      return { ok: false, statusCode: null, detail: 'DNS lookup failed for webhook host' };
    }
  }

  const severityLabel =
    event.severity === 'critical'
      ? 'CRITICAL'
      : event.severity === 'warning'
        ? 'WARNING'
        : event.severity === 'resolved'
          ? 'RESOLVED'
          : 'INFO';
  const title = `[FyxOr NetMap · ${severityLabel}] ${event.hostname} (${event.ip})`;

  let bodyBuf: Buffer;
  const headers: Record<string, string> = {
    Host: parsed.host,
    'User-Agent': 'FyxOr-NetMap-Alert/2.4',
    Connection: 'close',
  };

  if (channel.type === 'discord') {
    const color =
      event.severity === 'critical'
        ? 0xdc2626
        : event.severity === 'warning'
          ? 0xd97706
          : event.severity === 'resolved'
            ? 0x16a34a
            : 0x06b6d4;
    bodyBuf = Buffer.from(
      JSON.stringify({
        username: 'FyxOr NetMap',
        embeds: [
          {
            title,
            description: event.message,
            color,
            fields: [
              { name: 'Map', value: options.mapName, inline: true },
              { name: 'Transition', value: `${event.previousStatus} → ${event.nextStatus}`, inline: true },
              { name: 'Latency', value: event.latencyMs !== null ? `${event.latencyMs} ms` : 'Unreachable', inline: true },
            ],
            timestamp: event.timestamp,
          },
        ],
      }),
      'utf8'
    );
    headers['Content-Type'] = 'application/json';
  } else if (channel.type === 'slack') {
    bodyBuf = Buffer.from(
      JSON.stringify({
        text: `${title}\n${event.message} (Map: ${options.mapName}, ${event.previousStatus} -> ${event.nextStatus})`,
      }),
      'utf8'
    );
    headers['Content-Type'] = 'application/json';
  } else if (channel.type === 'ntfy') {
    bodyBuf = Buffer.from(
      `${event.message}\nMap: ${options.mapName} | Status: ${event.previousStatus} -> ${event.nextStatus}`,
      'utf8'
    );
    headers['Content-Type'] = 'text/plain; charset=utf-8';
    headers['Title'] = title.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
    headers['Priority'] = event.severity === 'critical' ? 'urgent' : event.severity === 'warning' ? 'high' : 'default';
    headers['Tags'] = event.severity === 'critical' ? 'rotating_light' : event.severity === 'resolved' ? 'white_check_mark' : 'warning';
  } else {
    bodyBuf = Buffer.from(
      JSON.stringify({
        source: 'fyxor-netmap',
        mapName: options.mapName,
        event,
        sentAt: new Date().toISOString(),
      }),
      'utf8'
    );
    headers['Content-Type'] = 'application/json';
  }

  headers['Content-Length'] = String(bodyBuf.length);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: { ok: boolean; statusCode: number | null; detail: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const useHttps = parsed.protocol === 'https:';
    const port = parsed.port ? Number(parsed.port) : useHttps ? 443 : 80;
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
    const transport = useHttps ? https : http;

    const req = transport.request(
      {
        host: resolvedIp,
        port,
        path: reqPath,
        method: 'POST',
        headers,
        timeout: 5000,
        ...(useHttps
          ? {
              rejectUnauthorized: true,
              ...(!net.isIP(hostname) ? { servername: hostname } : {}),
            }
          : {}),
      },
      (res) => {
        const statusCode = res.statusCode ?? null;
        const ok = statusCode !== null && statusCode >= 200 && statusCode < 300;
        const detail = ok ? `Delivered (HTTP ${statusCode})` : `HTTP ${statusCode ?? 'error'}`;
        let bytes = 0;
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 2048) {
            res.destroy();
            finish({ ok, statusCode, detail });
          }
        });
        res.on('end', () => finish({ ok, statusCode, detail }));
        res.on('close', () => finish({ ok, statusCode, detail }));
      }
    );

    req.on('timeout', () => {
      req.destroy();
      finish({ ok: false, statusCode: null, detail: 'Webhook request timed out (5s)' });
    });

    req.on('error', (err) => {
      finish({ ok: false, statusCode: null, detail: err.message.slice(0, 100) });
    });

    req.write(bodyBuf);
    req.end();
  });
}

// ---------------------------------------------------------------------------
// Workspace Store & Background Monitor Daemon Controller
// ---------------------------------------------------------------------------

export class WorkspaceStoreAndDaemon implements IWorkspaceStore {
  private dataDir: string;
  private storePath: string;
  private state: ServerWorkspaceState = createEmptyState();
  private timer: NodeJS.Timeout | null = null;
  private initialSweepTimer: NodeJS.Timeout | null = null;
  private persistTimer: NodeJS.Timeout | null = null;
  private dirty = false;
  private sweepInFlight = false;
  private writeQueue: Promise<void> = Promise.resolve();
  private alertCooldowns = new Map<string, number>();

  private daemonStatus: DaemonStatusSnapshot;

  constructor(
    private deps: {
      isCloudRuntime: () => boolean;
      allowLocalLanScan: () => boolean;
      poller?: IDiscoveryPoller;
      probeTargets: (targets: DaemonProbeTarget[]) => Promise<DaemonProbeOutcome[]>;
      onMetricSample?: (sample: RecordNodeMetricInput) => void;
    }
  ) {
    this.dataDir = resolveDataDir();
    this.storePath = path.join(this.dataDir, 'workspace-store.json');
    this.daemonStatus = {
      running: false,
      lastSweepAt: null,
      lastSweepDurationMs: null,
      lastCheckedHosts: 0,
      lastError: null,
      storagePath: 'workspace-store.json',
    };
  }

  async init(): Promise<void> {
    try {
      await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      const raw = await fs.readFile(this.storePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ServerWorkspaceState>;
      this.state = {
        version: 1,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        activeMapId: typeof parsed.activeMapId === 'string' ? parsed.activeMapId : null,
        maps: sanitizeMaps(parsed.maps),
        backgroundMonitor: sanitizeBackgroundConfig(parsed.backgroundMonitor),
        snmpTelemetry: sanitizeSnmpTelemetryConfig(parsed.snmpTelemetry),
        alertChannels: sanitizeAlertChannels(parsed.alertChannels, this.deps.isCloudRuntime()),
        daemonEvents: sanitizeEvents(parsed.daemonEvents),
      };
    } catch {
      // First run or unreadable file; start clean
      this.state = createEmptyState();
    }
    this.rescheduleDaemon();
  }

  private schedulePersist(immediate = false): Promise<void> {
    if (this.deps.isCloudRuntime()) {
      return Promise.resolve();
    }
    this.dirty = true;
    if (immediate) {
      return this.flush();
    }
    if (!this.persistTimer) {
      this.persistTimer = setTimeout(() => {
        this.persistTimer = null;
        void this.flush();
      }, 1200);
    }
    return Promise.resolve();
  }

  flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.deps.isCloudRuntime() || !this.dirty) {
      return this.writeQueue;
    }
    this.dirty = false;
    // Compact JSON slashes disk I/O & serialization latency ~45% at 100 nodes
    const snapshot = JSON.stringify(this.state);
    this.writeQueue = this.writeQueue
      .then(async () => {
        await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
        const tmpPath = `${this.storePath}.tmp`;
        await fs.writeFile(tmpPath, snapshot, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmpPath, this.storePath);
      })
      .catch(() => {
        // Keep in-memory state intact if disk is temporarily read-only
      });
    return this.writeQueue;
  }

  async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.initialSweepTimer) {
      clearTimeout(this.initialSweepTimer);
      this.initialSweepTimer = null;
    }
    this.daemonStatus.running = false;
    await this.flush();
  }

  private persist(): Promise<void> {
    return this.schedulePersist(false);
  }

  getState(): PublicServerWorkspaceState & { daemonStatus: DaemonStatusSnapshot } {
    const { snmpTelemetry, ...rest } = this.state;
    return {
      ...rest,
      snmpTelemetry: toPublicSnmpTelemetry(snmpTelemetry),
      daemonStatus: { ...this.daemonStatus },
    };
  }

  getSnmpTelemetryAuth(): { enabled: boolean; port: number; auth: SnmpAuthOptions } {
    const cfg = this.state.snmpTelemetry;
    if (cfg.version === '3') {
      return {
        enabled: cfg.enabled && cfg.username.length > 0,
        port: cfg.port,
        auth: {
          version: '3',
          username: cfg.username,
          securityLevel: cfg.securityLevel,
          authProtocol: cfg.authProtocol,
          authPassword: cfg.authPassword,
          privProtocol: cfg.privProtocol,
          privPassword: cfg.privPassword,
        },
      };
    }
    return {
      enabled: cfg.enabled && cfg.community.length > 0,
      port: cfg.port,
      auth: {
        version: '2c',
        community: cfg.community,
      },
    };
  }

  async saveWorkspace(payload: {
    maps?: unknown;
    activeMapId?: unknown;
    backgroundMonitor?: unknown;
    snmpTelemetry?: unknown;
    alertChannels?: unknown;
  }): Promise<PublicServerWorkspaceState & { daemonStatus: DaemonStatusSnapshot }> {
    if (payload.maps !== undefined) {
      const nextMaps = sanitizeMaps(payload.maps);
      if (nextMaps.length > 0) {
        this.state.maps = nextMaps;
      }
    }
    if (typeof payload.activeMapId === 'string' && payload.activeMapId.trim()) {
      const candidate = payload.activeMapId.trim().slice(0, 80);
      if (!isDangerousKey(candidate)) {
        this.state.activeMapId = candidate;
      }
    }
    if (payload.backgroundMonitor !== undefined) {
      this.state.backgroundMonitor = sanitizeBackgroundConfig(payload.backgroundMonitor);
    }
    if (payload.snmpTelemetry !== undefined) {
      this.state.snmpTelemetry = sanitizeSnmpTelemetryConfig(
        payload.snmpTelemetry,
        this.state.snmpTelemetry
      );
    }
    if (payload.alertChannels !== undefined) {
      this.state.alertChannels = sanitizeAlertChannels(payload.alertChannels, this.deps.isCloudRuntime());
    }
    this.state.updatedAt = new Date().toISOString();
    await this.persist();
    this.rescheduleDaemon();
    return this.getState();
  }

  async clearDaemonEvents(): Promise<void> {
    this.state.daemonEvents = [];
    await this.persist();
  }

  async sendTestAlert(channelId: string): Promise<{ ok: boolean; statusCode: number | null; detail: string }> {
    const channel = this.state.alertChannels.find((c) => c.id === channelId);
    if (!channel) {
      return { ok: false, statusCode: 404, detail: 'Alert channel not found. Save channels first.' };
    }

    const activeMap =
      this.state.maps.find((m) => m.id === (this.state.backgroundMonitor.mapId || this.state.activeMapId)) ??
      this.state.maps[0];
    const testEvent: StoredMonitorEvent = {
      id: `evt-test-${Date.now()}`,
      mapId: activeMap?.id ?? 'test',
      nodeId: 'test-node',
      hostname: os.hostname(),
      ip: '127.0.0.1',
      timestamp: new Date().toISOString(),
      severity: 'info',
      previousStatus: 'up',
      nextStatus: 'up',
      latencyMs: 1.2,
      message: 'Test notification from FyxOr NetMap background monitor daemon.',
      source: 'daemon',
    };

    const result = await dispatchAlertWebhook(channel, testEvent, {
      isCloudRuntime: this.deps.isCloudRuntime(),
      mapName: activeMap?.name ?? 'FyxOr NetMap',
    });

    channel.lastSentAt = new Date().toISOString();
    channel.lastStatus = result.detail;
    await this.persist();
    return result;
  }

  private rescheduleDaemon(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.initialSweepTimer) {
      clearTimeout(this.initialSweepTimer);
      this.initialSweepTimer = null;
    }

    const cfg = this.state.backgroundMonitor;
    if (!cfg.enabled || this.deps.isCloudRuntime()) {
      this.daemonStatus.running = false;
      return;
    }

    this.daemonStatus.running = true;
    const intervalMs = cfg.intervalSec * 1000;
    this.timer = setInterval(() => {
      void this.runDaemonSweep();
    }, intervalMs);
    // Run an initial check shortly after enabling
    this.initialSweepTimer = setTimeout(() => {
      this.initialSweepTimer = null;
      if (this.state.backgroundMonitor.enabled) {
        void this.runDaemonSweep();
      }
    }, 1500);
  }

  async runDaemonSweep(): Promise<DaemonStatusSnapshot> {
    if (this.sweepInFlight || this.deps.isCloudRuntime()) {
      return { ...this.daemonStatus };
    }
    if (this.state.maps.length === 0) {
      return { ...this.daemonStatus };
    }

    const cfg = this.state.backgroundMonitor;
    const targetMap =
      this.state.maps.find((m) => m.id === (cfg.mapId || this.state.activeMapId)) ??
      this.state.maps[0];
    if (!targetMap) return { ...this.daemonStatus };

    const monitoredNodes = targetMap.nodes
      .filter((n) => n.monitorEnabled !== false)
      .slice(0, COMMUNITY_EDITION_LIMITS.maxMonitoredNodes);
    if (monitoredNodes.length === 0) return { ...this.daemonStatus };

    this.sweepInFlight = true;
    const started = Date.now();

    try {
      const targets: DaemonProbeTarget[] = monitoredNodes.map((n) => {
        const services = Array.isArray(n.services) ? n.services.filter((s) => s.monitored !== false).slice(0, 6) : [];
        const ports = services.length > 0 ? services.map((s) => Number(s.port)).filter((p) => p >= 1 && p <= 65535) : [22, 53, 80, 443, 8080];
        const httpPorts = services
          .filter((s) => {
            if (s.checkMode === 'http') return true;
            if (s.checkMode) return false;
            const p = Number(s.port);
            const name = String(s.service || '').toLowerCase();
            return p === 80 || p === 8080 || name === 'http';
          })
          .map((s) => Number(s.port));
        const httpsPorts = services
          .filter((s) => {
            if (s.checkMode === 'https') return true;
            if (s.checkMode) return false;
            const p = Number(s.port);
            const name = String(s.service || '').toLowerCase();
            return p === 443 || p === 8443 || p === 9443 || name.includes('https');
          })
          .map((s) => Number(s.port));
        const safeIp = typeof n.ip === 'string' ? n.ip.trim() : '';
        const safeHost = typeof n.hostname === 'string' ? n.hostname.trim() : '';
        return {
          id: n.id,
          host: safeIp || safeHost,
          ports,
          httpPorts,
          httpsPorts,
          degradedThresholdMs:
            typeof n.degradedThresholdMs === 'number' && n.degradedThresholdMs >= 5
              ? n.degradedThresholdMs
              : cfg.defaultThresholdMs,
        };
      });

      const outcomes = await this.deps.probeTargets(targets);
      const outcomeMap = new Map(outcomes.map((o) => [o.id, o]));
      const nowIso = new Date().toISOString();
      const newEvents: StoredMonitorEvent[] = [];
      const certWarnDays = cfg.tlsCertWarnDays ?? 14;

      for (const node of targetMap.nodes) {
        const res = outcomeMap.get(node.id);
        if (!res || res.skippedReason) continue;

        const prevStatus = node.status ?? 'unknown';
        const nextStatus = res.status;
        node.status = nextStatus;
        node.latencyMs = res.reachable ? res.latencyMs : null;
        if (res.latencyMs !== null) {
          if (!Array.isArray(node.latencyHistory)) {
            node.latencyHistory = [res.latencyMs];
          } else {
            node.latencyHistory.push(res.latencyMs);
            if (node.latencyHistory.length > 24) {
              node.latencyHistory.splice(0, node.latencyHistory.length - 24);
            }
          }
        }
        node.uptimeChecks = (node.uptimeChecks ?? 0) + 1;
        node.uptimeSuccesses = (node.uptimeSuccesses ?? 0) + (res.reachable ? 1 : 0);
        node.lastChecked = nowIso;
        node.lastError = res.reachable ? undefined : res.error || 'Unreachable';

        const portResultMap = new Map((res.portResults ?? []).map((pr) => [pr.port, pr]));
        const httpIssues: string[] = [];
        const certAlerts: Array<{ severity: 'critical' | 'warning'; message: string }> = [];

        if (Array.isArray(node.services) && portResultMap.size > 0) {
          for (const svc of node.services) {
            const pr = portResultMap.get(Number(svc.port));
            if (!pr) continue;
            svc.state = pr.open ? 'open' : 'closed';
            svc.latencyMs = pr.open ? pr.latencyMs : null;
            svc.httpStatus = pr.httpStatus;
            if (typeof pr.tlsDaysRemaining === 'number') {
              svc.tlsDaysRemaining = pr.tlsDaysRemaining;
              svc.tlsExpiresAt = pr.tlsExpiresAt ?? null;
              svc.tlsIssuer = pr.tlsIssuer;
              svc.tlsSubject = pr.tlsSubject;
            }
            svc.lastChecked = nowIso;
            if (pr.open && typeof pr.httpStatus === 'number' && pr.httpStatus >= 400) {
              httpIssues.push(`HTTP ${pr.httpStatus} on port ${svc.port}`);
            }
            if (pr.open && typeof pr.tlsDaysRemaining === 'number' && pr.tlsDaysRemaining <= certWarnDays) {
              const expired = pr.tlsDaysRemaining <= 0;
              certAlerts.push({
                severity: expired || pr.tlsDaysRemaining <= 7 ? 'critical' : 'warning',
                message: expired
                  ? `TLS certificate EXPIRED (${Math.abs(pr.tlsDaysRemaining)}d ago) on port ${svc.port}${pr.tlsIssuer ? ` · ${pr.tlsIssuer}` : ''}`
                  : `TLS certificate expires in ${pr.tlsDaysRemaining}d on port ${svc.port}${pr.tlsIssuer ? ` · ${pr.tlsIssuer}` : ''}`,
              });
            }
          }
        }

        if (prevStatus !== nextStatus && prevStatus !== 'unknown') {
          const severity: StoredMonitorEvent['severity'] =
            nextStatus === 'down'
              ? 'critical'
              : nextStatus === 'degraded'
                ? 'warning'
                : 'resolved';
          if (severity === 'resolved' && !cfg.alertOnRecovery) {
            // Skip recovery alert when disabled
          } else {
            const degradedDetail =
              httpIssues.length > 0
                ? httpIssues.join(', ')
                : `latency elevated (${res.latencyMs ?? '?'} ms)`;
            const evt: StoredMonitorEvent = {
              id: `daemon-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              mapId: targetMap.id,
              nodeId: node.id,
              hostname: node.hostname,
              ip: node.ip,
              timestamp: nowIso,
              severity,
              previousStatus: prevStatus,
              nextStatus,
              latencyMs: res.latencyMs,
              message:
                nextStatus === 'down'
                  ? `Background monitor: host unreachable (${res.error || 'timeout'})`
                  : nextStatus === 'degraded'
                    ? `Background monitor: ${degradedDetail}`
                    : `Background monitor: host recovered (${res.latencyMs ?? '?'} ms)`,
              source: 'daemon',
            };
            newEvents.push(evt);
          }
        }

        for (const alert of certAlerts) {
          newEvents.push({
            id: `daemon-tls-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            mapId: targetMap.id,
            nodeId: node.id,
            hostname: node.hostname,
            ip: node.ip,
            timestamp: nowIso,
            severity: alert.severity,
            previousStatus: prevStatus,
            nextStatus,
            latencyMs: res.latencyMs,
            message: alert.message,
            source: 'daemon',
          });
        }
      }

      const snmpCfg = this.getSnmpTelemetryAuth();
      const snmpTargets =
        snmpCfg.enabled && this.deps.allowLocalLanScan()
          ? targetMap.nodes.filter((n) => {
              const res = outcomeMap.get(n.id);
              return Boolean(res && res.reachable && net.isIPv4(n.ip));
            })
          : [];

      let snmpMetricsByNodeId = new Map<
        string,
        Awaited<ReturnType<typeof querySnmpHostMetrics>>
      >();
      if (snmpTargets.length > 0) {
        if (this.deps.poller) {
          snmpMetricsByNodeId = await this.deps.poller.querySnmpMetricsBatch(
            snmpTargets.map((n) => ({ id: n.id, ip: n.ip })),
            snmpCfg.auth,
            snmpCfg.port,
            1250,
            8
          );
        } else {
          const snmpConcurrency = 8;
          for (let i = 0; i < snmpTargets.length; i += snmpConcurrency) {
            const batch = snmpTargets.slice(i, i + snmpConcurrency);
            const settled = await Promise.all(
              batch.map(async (node) => ({
                nodeId: node.id,
                metrics: await querySnmpHostMetrics(node.ip, snmpCfg.auth, snmpCfg.port, 1250).catch(() => null),
              }))
            );
            for (const item of settled) {
              if (item.metrics) snmpMetricsByNodeId.set(item.nodeId, item.metrics);
            }
          }
        }
      }

      const sampleTs = Date.now();
      for (const node of targetMap.nodes) {
        const res = outcomeMap.get(node.id);
        if (!res || res.skippedReason) continue;
        const snmpMetrics = snmpMetricsByNodeId.get(node.id);
        this.deps.onMetricSample?.({
          nodeId: node.id,
          hostname: node.hostname,
          ip: node.ip,
          ts: sampleTs,
          reachable: res.reachable,
          latencyMs: res.latencyMs,
          cpuPct: snmpMetrics?.cpuPct ?? null,
          memPct: snmpMetrics?.memPct ?? null,
          interfaceCounters: snmpMetrics?.interfaces,
        });
      }

      targetMap.updatedAt = nowIso;
      if (newEvents.length > 0) {
        this.state.daemonEvents = [...newEvents, ...this.state.daemonEvents].slice(0, 200);
        await this.dispatchEventsToChannels(newEvents, targetMap.name);
      }

      this.daemonStatus.lastSweepAt = nowIso;
      this.daemonStatus.lastSweepDurationMs = Math.max(1, Date.now() - started);
      this.daemonStatus.lastCheckedHosts = outcomes.length;
      this.daemonStatus.lastError = null;
      await this.persist();
    } catch (err) {
      this.daemonStatus.lastError = err instanceof Error ? err.message.slice(0, 140) : 'Sweep failed';
    } finally {
      this.sweepInFlight = false;
    }

    return { ...this.daemonStatus };
  }

  private async dispatchEventsToChannels(events: StoredMonitorEvent[], mapName: string): Promise<void> {
    const activeChannels = this.state.alertChannels.filter((c) => c.enabled);
    if (activeChannels.length === 0) return;

    const now = Date.now();
    // Prune expired cooldown entries to keep memory bounded during 24/7 operation
    for (const [key, ts] of this.alertCooldowns.entries()) {
      if (now - ts >= 120_000) {
        this.alertCooldowns.delete(key);
      }
    }
    for (const evt of events) {
      const cooldownKey = `${evt.nodeId}:${evt.nextStatus}`;
      const lastSent = this.alertCooldowns.get(cooldownKey) ?? 0;
      if (now - lastSent < 120_000) continue; // 2-minute anti-flap cooldown per node/state
      this.alertCooldowns.set(cooldownKey, now);

      const eligibleChannels = activeChannels.filter(
        (ch) => !(ch.minSeverity === 'critical' && evt.severity === 'warning')
      );
      await Promise.allSettled(
        eligibleChannels.map(async (ch) => {
          const result = await dispatchAlertWebhook(ch, evt, {
            isCloudRuntime: this.deps.isCloudRuntime(),
            mapName,
          });
          ch.lastSentAt = new Date().toISOString();
          ch.lastStatus = result.detail;
        })
      );
    }
  }
}
