import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../utils/authClient';
import type {
  CapabilitiesResponse,
  MonitorCheckResponse,
  MonitorConfig,
  MonitorEvent,
  MonitorHostResult,
  MonitorPortResult,
  MonitorTargetRequest,
  NetworkNode,
  NodeStatus,
  ServiceCheckMode,
  ServicePort,
  TopologyMap,
} from '../types/network';
import { LOCAL_AGENT_URL } from '../utils/lanAgentConstants';

const MONITOR_CONFIG_KEY = 'fyxor_netmap_monitor_config_v1';
const MONITOR_EVENTS_KEY = 'fyxor_netmap_monitor_events_v1';

export type ProbeCapabilityMode = 'checking' | 'local-server' | 'local-agent' | 'cloud-only';

const DEFAULT_CONFIG: MonitorConfig = {
  enabled: false,
  intervalSec: 15,
  defaultThresholdMs: 50,
  alertOnPortChange: true,
  serviceMonitoringEnabled: true,
  verifyHttpEndpoints: false,
  previewSimulation: false,
};

function loadConfig(): MonitorConfig {
  try {
    const raw = localStorage.getItem(MONITOR_CONFIG_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<MonitorConfig>;
    const interval =
      parsed.intervalSec === 5 ||
      parsed.intervalSec === 15 ||
      parsed.intervalSec === 30 ||
      parsed.intervalSec === 60
        ? parsed.intervalSec
        : 15;
    const threshold =
      typeof parsed.defaultThresholdMs === 'number' &&
      Number.isFinite(parsed.defaultThresholdMs) &&
      parsed.defaultThresholdMs >= 5 &&
      parsed.defaultThresholdMs <= 10000
        ? Math.round(parsed.defaultThresholdMs)
        : 50;
    return {
      enabled: Boolean(parsed.enabled),
      intervalSec: interval,
      defaultThresholdMs: threshold,
      alertOnPortChange: parsed.alertOnPortChange !== false,
      serviceMonitoringEnabled: parsed.serviceMonitoringEnabled !== false,
      verifyHttpEndpoints: Boolean(parsed.verifyHttpEndpoints),
      previewSimulation: Boolean(parsed.previewSimulation),
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function sanitizeMonitorEvents(rawList: unknown): MonitorEvent[] {
  if (!Array.isArray(rawList)) return [];
  const validStatuses = new Set<NodeStatus>(['up', 'degraded', 'down', 'unknown']);
  const validSeverities = new Set(['critical', 'warning', 'resolved', 'info']);
  const out: MonitorEvent[] = [];

  for (const raw of rawList.slice(0, 200)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 96) : '';
    const mapId = typeof item.mapId === 'string' ? item.mapId.trim().slice(0, 80) : '';
    const nodeId = typeof item.nodeId === 'string' ? item.nodeId.trim().slice(0, 96) : '';
    const hostname = typeof item.hostname === 'string' ? item.hostname.trim().slice(0, 128) : '';
    const ip = typeof item.ip === 'string' ? item.ip.trim().slice(0, 64) : '';
    const message = typeof item.message === 'string' ? item.message.trim().slice(0, 200) : '';
    const timestamp = typeof item.timestamp === 'string' ? item.timestamp.trim().slice(0, 48) : '';
    if (!id || !nodeId || !hostname || !message || !timestamp) continue;
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue;

    const prevStatus = validStatuses.has(item.previousStatus as NodeStatus)
      ? (item.previousStatus as NodeStatus)
      : 'unknown';
    const nextStatus = validStatuses.has(item.nextStatus as NodeStatus)
      ? (item.nextStatus as NodeStatus)
      : 'unknown';
    const severity = validSeverities.has(String(item.severity))
      ? (item.severity as MonitorEvent['severity'])
      : 'info';
    const latencyMs =
      typeof item.latencyMs === 'number' && Number.isFinite(item.latencyMs) && item.latencyMs >= 0
        ? Math.round(item.latencyMs * 10) / 10
        : null;
    const servicePort =
      typeof item.servicePort === 'number' &&
      Number.isInteger(item.servicePort) &&
      item.servicePort >= 1 &&
      item.servicePort <= 65535
        ? item.servicePort
        : undefined;
    const serviceName =
      typeof item.serviceName === 'string' && item.serviceName.trim()
        ? item.serviceName.trim().slice(0, 48)
        : undefined;
    const simulated = typeof item.simulated === 'boolean' ? item.simulated : undefined;

    out.push({
      id,
      mapId,
      nodeId,
      hostname,
      ip,
      severity,
      previousStatus: prevStatus,
      nextStatus,
      latencyMs,
      servicePort,
      serviceName,
      timestamp,
      message,
      simulated,
    });
  }
  return out;
}

function loadEvents(): MonitorEvent[] {
  try {
    const raw = localStorage.getItem(MONITOR_EVENTS_KEY);
    if (!raw) return [];
    return sanitizeMonitorEvents(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function resolveEffectiveServiceMode(
  svc: ServicePort,
  verifyHttpEndpoints: boolean
): ServiceCheckMode {
  if (svc.checkMode) return svc.checkMode;
  if (!verifyHttpEndpoints) return 'tcp';
  const name = svc.service.toLowerCase();
  if (svc.port === 443 || svc.port === 8443 || svc.port === 9443 || name.includes('https')) {
    return 'https';
  }
  if (
    svc.port === 80 ||
    svc.port === 3000 ||
    svc.port === 8000 ||
    svc.port === 8080 ||
    svc.port === 8081 ||
    svc.port === 8888 ||
    name.includes('http')
  ) {
    return 'http';
  }
  return 'tcp';
}

export function isPrivateOrLocalTarget(host: string): boolean {
  const clean = host.trim().toLowerCase();
  if (!clean) return true;
  if (
    clean === 'localhost' ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal') ||
    clean.endsWith('.lan') ||
    !clean.includes('.')
  ) {
    return true;
  }
  if (/^(10\.|127\.|192\.168\.|169\.254\.|0\.)/.test(clean)) return true;
  const m = clean.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return false;
}

function simulatePreviewProbe(
  node: NetworkNode,
  thresholdMs: number,
  cfg: MonitorConfig
): MonitorHostResult {
  const activeServices = cfg.serviceMonitoringEnabled
    ? node.services.filter((s) => s.monitored !== false).slice(0, 8)
    : node.services.slice(0, 8);
  const ports =
    activeServices.length > 0 ? activeServices.map((s) => s.port) : [22, 53, 80, 443, 8080];
  const roll = Math.random();

  let status: NodeStatus = node.status === 'unknown' ? 'up' : node.status;
  if (node.status === 'down') {
    status = roll < 0.15 ? 'up' : 'down';
  } else if (node.status === 'degraded') {
    status = roll < 0.25 ? 'up' : roll > 0.9 ? 'down' : 'degraded';
  } else {
    if (roll > 0.97) status = 'down';
    else if (roll > 0.91) status = 'degraded';
    else status = 'up';
  }

  let latencyMs: number | null = null;
  if (status === 'up') {
    const baseline =
      typeof node.latencyMs === 'number' && node.latencyMs > 0 && node.latencyMs < thresholdMs
        ? node.latencyMs
        : 1.4;
    const jitter = (Math.random() - 0.45) * Math.max(0.6, baseline * 0.4);
    latencyMs = Math.max(0.2, Math.round((baseline + jitter) * 10) / 10);
    if (latencyMs > thresholdMs) {
      latencyMs = Math.max(0.3, Math.round(thresholdMs * 0.4 * 10) / 10);
    }
  } else if (status === 'degraded') {
    latencyMs = Math.round((thresholdMs + 8 + Math.random() * 65) * 10) / 10;
  }

  const portResults: MonitorPortResult[] = ports.map((port) => {
    const svc = node.services.find((s) => s.port === port);
    const mode = svc ? resolveEffectiveServiceMode(svc, cfg.verifyHttpEndpoints) : 'tcp';
    const wasOpen = svc ? svc.state === 'open' : true;
    const isOpen =
      status === 'down'
        ? false
        : wasOpen
          ? Math.random() > 0.015
          : Math.random() < 0.1;
    const svcLatency =
      isOpen && latencyMs !== null
        ? Math.max(0.2, Math.round((latencyMs + Math.random() * 1.8) * 10) / 10)
        : null;
    const httpStatus =
      isOpen && (mode === 'http' || mode === 'https')
        ? status === 'degraded' && Math.random() < 0.25
          ? 503
          : 200
        : null;
    let tlsDaysRemaining: number | null | undefined;
    let tlsExpiresAt: string | null | undefined;
    let tlsIssuer: string | undefined;
    if (isOpen && mode === 'https') {
      if (typeof svc?.tlsDaysRemaining === 'number') {
        tlsDaysRemaining = svc.tlsDaysRemaining;
        tlsExpiresAt = svc.tlsExpiresAt ?? new Date(Date.now() + svc.tlsDaysRemaining * 86_400_000).toISOString();
        tlsIssuer = svc.tlsIssuer ?? "Let's Encrypt";
      } else {
        let hash = 0;
        for (let i = 0; i < node.id.length; i += 1) {
          hash = (hash * 31 + node.id.charCodeAt(i)) & 0xffff;
        }
        const mod = hash % 19;
        tlsDaysRemaining = mod === 0 ? 6 : mod === 1 ? 12 : 42 + (hash % 180);
        tlsExpiresAt = new Date(Date.now() + tlsDaysRemaining * 86_400_000).toISOString();
        tlsIssuer = mod % 3 === 0 ? "Let's Encrypt" : 'Internal CA';
      }
    }
    return {
      port,
      open: isOpen,
      latencyMs: svcLatency,
      checkMode: mode,
      httpStatus,
      tlsDaysRemaining,
      tlsExpiresAt,
      tlsIssuer,
      error: !isOpen
        ? 'Connection refused'
        : httpStatus && httpStatus >= 400
          ? `HTTP ${httpStatus}`
          : typeof tlsDaysRemaining === 'number' && tlsDaysRemaining <= 0
            ? 'TLS cert expired'
            : undefined,
    };
  });

  const openPorts = portResults.filter((p) => p.open).map((p) => p.port);
  const closedPorts = portResults.filter((p) => !p.open).map((p) => p.port);

  return {
    id: node.id,
    host: node.ip || node.hostname,
    resolvedIp: node.ip || null,
    reachable: status !== 'down',
    status,
    latencyMs,
    openPorts,
    closedPorts,
    portResults,
    simulated: true,
  };
}

interface UseNetworkMonitorOptions {
  activeMap: TopologyMap;
  onUpdateNodesBatch: (mapId: string, updater: (node: NetworkNode) => NetworkNode) => void;
}

export function useNetworkMonitor({ activeMap, onUpdateNodesBatch }: UseNetworkMonitorOptions) {
  const [config, setConfig] = useState<MonitorConfig>(loadConfig);
  const [events, setEvents] = useState<MonitorEvent[]>(loadEvents);
  const [checking, setChecking] = useState(false);
  const [checkingNodeIds, setCheckingNodeIds] = useState<string[]>([]);
  const [lastSweepAt, setLastSweepAt] = useState<string | null>(null);
  const [lastSweepDurationMs, setLastSweepDurationMs] = useState<number | null>(null);
  const [probeCapability, setProbeCapability] = useState<ProbeCapabilityMode>('checking');
  const [sweepNotice, setSweepNotice] = useState<string | null>(null);

  const activeMapRef = useRef(activeMap);
  activeMapRef.current = activeMap;

  const configRef = useRef(config);
  configRef.current = config;

  const onUpdateNodesBatchRef = useRef(onUpdateNodesBatch);
  onUpdateNodesBatchRef.current = onUpdateNodesBatch;

  const inFlightRef = useRef(false);

  useEffect(() => {
    try {
      localStorage.setItem(MONITOR_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // Ignore storage quota errors
    }
  }, [config]);

  useEffect(() => {
    try {
      localStorage.setItem(MONITOR_EVENTS_KEY, JSON.stringify(events.slice(0, 200)));
    } catch {
      // Ignore storage quota errors
    }
  }, [events]);

  const refreshCapabilities = useCallback(async (): Promise<ProbeCapabilityMode> => {
    try {
      const capRes = await apiFetch('/api/capabilities');
      if (capRes.ok) {
        const cap = (await capRes.json()) as CapabilitiesResponse;
        if (cap.localLanScan) {
          setProbeCapability('local-server');
          return 'local-server';
        }
      }
    } catch {
      // Fall back to agent check
    }

    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 800);
      const agentRes = await fetch(`${LOCAL_AGENT_URL}/health`, { signal: ctrl.signal });
      clearTimeout(t);
      if (agentRes.ok) {
        setProbeCapability('local-agent');
        return 'local-agent';
      }
    } catch {
      // Local agent not running
    }

    setProbeCapability('cloud-only');
    return 'cloud-only';
  }, []);

  useEffect(() => {
    void refreshCapabilities();
  }, [refreshCapabilities]);

  const applyResults = useCallback(
    (mapSnapshot: TopologyMap, results: MonitorHostResult[], checkedAt: string) => {
      const resultById = new Map(results.map((r) => [r.id, r]));
      const cfg = configRef.current;
      const newEvents: MonitorEvent[] = [];
      let cloudPrivateCount = 0;

      onUpdateNodesBatchRef.current(mapSnapshot.id, (node) => {
        const res = resultById.get(node.id);
        if (!res) return node;

        if (res.skippedReason === 'cloud_private_ip') {
          cloudPrivateCount += 1;
          return {
            ...node,
            lastChecked: checkedAt,
            lastError: 'Local LAN unreachable from cloud preview (start Local Scanner Agent or enable Preview Demo)',
          };
        }

        const prevStatus = node.status;
        const nextStatus = res.status;
        const prevChecks = node.uptimeChecks ?? 0;
        const prevSuccesses = node.uptimeSuccesses ?? 0;
        const nextChecks = prevChecks + 1;
        const nextSuccesses = prevSuccesses + (res.reachable ? 1 : 0);

        const nextHistory =
          res.latencyMs !== null
            ? [...(node.latencyHistory ?? []), res.latencyMs].slice(-24)
            : node.latencyHistory;

        // Update per-service telemetry and detect service transitions
        const openSet = new Set(res.openPorts);
        const closedSet = new Set(res.closedPorts);
        const portResultMap = new Map((res.portResults ?? []).map((p) => [p.port, p]));

        const newlyClosedPorts: number[] = [];
        const newlyOpenedPorts: number[] = [];

        const updatedServices = node.services.map((svc) => {
          if (cfg.serviceMonitoringEnabled && svc.monitored === false) {
            return svc;
          }

          const pr = portResultMap.get(svc.port);
          const probedThisSweep = Boolean(pr) || openSet.has(svc.port) || closedSet.has(svc.port);
          if (!probedThisSweep) {
            return svc;
          }

          const isOpen = pr ? pr.open : openSet.has(svc.port);
          const nextSvcState: ServicePort['state'] = isOpen
            ? 'open'
            : res.reachable || pr
              ? 'closed'
              : svc.state;
          const httpStatus = pr?.httpStatus ?? null;
          const tlsDaysRemaining =
            typeof pr?.tlsDaysRemaining === 'number' ? pr.tlsDaysRemaining : svc.tlsDaysRemaining;
          const tlsExpiresAt =
            pr?.tlsExpiresAt !== undefined ? pr.tlsExpiresAt : svc.tlsExpiresAt;
          const tlsIssuer = pr?.tlsIssuer ?? svc.tlsIssuer;
          const tlsSubject = pr?.tlsSubject ?? svc.tlsSubject;
          const isHttpError = isOpen && typeof httpStatus === 'number' && httpStatus >= 400;
          const isCertExpired = isOpen && typeof tlsDaysRemaining === 'number' && tlsDaysRemaining <= 0;
          const isHealthy = isOpen && !isHttpError && !isCertExpired;
          const wasCertExpired =
            typeof svc.tlsDaysRemaining === 'number' && svc.tlsDaysRemaining <= 0;
          const wasHealthy =
            svc.state === 'open' &&
            (typeof svc.httpStatus !== 'number' || svc.httpStatus < 400) &&
            !wasCertExpired;

          if (cfg.serviceMonitoringEnabled && cfg.alertOnPortChange && (svc.uptimeChecks ?? 0) > 0) {
            if (wasHealthy && !isHealthy) {
              newEvents.push({
                id: `evt-svc-${Date.now()}-${svc.port}-${Math.random().toString(36).slice(2, 6)}`,
                mapId: mapSnapshot.id,
                nodeId: node.id,
                hostname: node.hostname,
                ip: node.ip,
                servicePort: svc.port,
                serviceName: svc.service,
                timestamp: checkedAt,
                severity: isCertExpired || !isOpen ? 'critical' : 'warning',
                previousStatus: prevStatus,
                nextStatus,
                latencyMs: pr?.latencyMs ?? res.latencyMs,
                message: isCertExpired
                  ? `TLS certificate EXPIRED on ${svc.service} (${svc.port}/${svc.protocol})`
                  : isHttpError
                    ? `Service ${svc.service} (${svc.port}/${svc.protocol}) returned HTTP ${httpStatus}`
                    : `Service ${svc.service} (${svc.port}/${svc.protocol}) stopped responding`,
                simulated: res.simulated,
              });
            } else if (!wasHealthy && isHealthy) {
              newEvents.push({
                id: `evt-svc-${Date.now()}-${svc.port}-${Math.random().toString(36).slice(2, 6)}`,
                mapId: mapSnapshot.id,
                nodeId: node.id,
                hostname: node.hostname,
                ip: node.ip,
                servicePort: svc.port,
                serviceName: svc.service,
                timestamp: checkedAt,
                severity: 'resolved',
                previousStatus: prevStatus,
                nextStatus,
                latencyMs: pr?.latencyMs ?? res.latencyMs,
                message: `Service ${svc.service} (${svc.port}/${svc.protocol}) recovered${httpStatus ? ` · HTTP ${httpStatus}` : ''}${pr?.latencyMs != null ? ` (${pr.latencyMs} ms)` : ''}`,
                simulated: res.simulated,
              });
            }
          } else {
            if (svc.state === 'open' && closedSet.has(svc.port) && res.reachable) {
              newlyClosedPorts.push(svc.port);
            }
            if (svc.state !== 'open' && openSet.has(svc.port)) {
              newlyOpenedPorts.push(svc.port);
            }
          }

          if (
            cfg.serviceMonitoringEnabled &&
            isOpen &&
            typeof pr?.tlsDaysRemaining === 'number' &&
            pr.tlsDaysRemaining <= 14 &&
            (typeof svc.tlsDaysRemaining !== 'number' || svc.tlsDaysRemaining > 14)
          ) {
            newEvents.push({
              id: `evt-tls-${Date.now()}-${svc.port}-${Math.random().toString(36).slice(2, 6)}`,
              mapId: mapSnapshot.id,
              nodeId: node.id,
              hostname: node.hostname,
              ip: node.ip,
              servicePort: svc.port,
              serviceName: svc.service,
              timestamp: checkedAt,
              severity: pr.tlsDaysRemaining <= 7 ? 'critical' : 'warning',
              previousStatus: prevStatus,
              nextStatus,
              latencyMs: pr.latencyMs ?? res.latencyMs,
              message:
                pr.tlsDaysRemaining <= 0
                  ? `TLS certificate EXPIRED (${Math.abs(pr.tlsDaysRemaining)}d ago) on port ${svc.port}${tlsIssuer ? ` · ${tlsIssuer}` : ''}`
                  : `TLS certificate expires in ${pr.tlsDaysRemaining}d on port ${svc.port}${tlsIssuer ? ` · ${tlsIssuer}` : ''}`,
              simulated: res.simulated,
            });
          }

          if (!cfg.serviceMonitoringEnabled) {
            return { ...svc, state: nextSvcState };
          }

          const svcLatency = pr ? pr.latencyMs : isOpen ? svc.latencyMs ?? res.latencyMs : null;
          const nextSvcHistory =
            svcLatency !== null && svcLatency !== undefined
              ? [...(svc.latencyHistory ?? []), svcLatency].slice(-24)
              : svc.latencyHistory;
          const prevSvcChecks = svc.uptimeChecks ?? 0;
          const prevSvcSuccesses = svc.uptimeSuccesses ?? 0;

          return {
            ...svc,
            state: nextSvcState,
            latencyMs: svcLatency,
            httpStatus,
            tlsDaysRemaining,
            tlsExpiresAt,
            tlsIssuer,
            tlsSubject,
            latencyHistory: nextSvcHistory,
            uptimeChecks: prevSvcChecks + 1,
            uptimeSuccesses: prevSvcSuccesses + (isHealthy ? 1 : 0),
            lastChecked: checkedAt,
            lastError: isHealthy ? undefined : pr?.error || (isOpen ? undefined : 'Port closed / timeout'),
          };
        });

        if (prevStatus !== nextStatus && prevStatus !== 'unknown') {
          const threshold = node.degradedThresholdMs ?? cfg.defaultThresholdMs;
          const severity =
            nextStatus === 'down'
              ? 'critical'
              : nextStatus === 'degraded'
                ? 'warning'
                : 'resolved';
          const message =
            nextStatus === 'down'
              ? `Host stopped responding on monitored TCP ports (${res.error || 'timeout'})`
              : nextStatus === 'degraded'
                ? `Latency elevated to ${res.latencyMs ?? '?'} ms (threshold ${threshold} ms)`
                : `Recovered — responding at ${res.latencyMs ?? '?'} ms`;

          newEvents.push({
            id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            mapId: mapSnapshot.id,
            nodeId: node.id,
            hostname: node.hostname,
            ip: node.ip,
            timestamp: checkedAt,
            severity,
            previousStatus: prevStatus,
            nextStatus,
            latencyMs: res.latencyMs,
            message,
            simulated: res.simulated,
          });
        } else if (prevStatus === 'unknown' && (nextStatus === 'down' || nextStatus === 'degraded')) {
          newEvents.push({
            id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            mapId: mapSnapshot.id,
            nodeId: node.id,
            hostname: node.hostname,
            ip: node.ip,
            timestamp: checkedAt,
            severity: nextStatus === 'down' ? 'critical' : 'warning',
            previousStatus: prevStatus,
            nextStatus,
            latencyMs: res.latencyMs,
            message:
              nextStatus === 'down'
                ? 'Initial check failed: host unreachable'
                : `Initial check degraded (${res.latencyMs ?? '?'} ms)`,
            simulated: res.simulated,
          });
        }

        if (cfg.alertOnPortChange && (newlyClosedPorts.length > 0 || newlyOpenedPorts.length > 0)) {
          const parts: string[] = [];
          if (newlyClosedPorts.length > 0) parts.push(`closed ${newlyClosedPorts.join(', ')}`);
          if (newlyOpenedPorts.length > 0) parts.push(`opened ${newlyOpenedPorts.join(', ')}`);
          newEvents.push({
            id: `evt-port-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            mapId: mapSnapshot.id,
            nodeId: node.id,
            hostname: node.hostname,
            ip: node.ip,
            timestamp: checkedAt,
            severity: newlyClosedPorts.length > 0 ? 'warning' : 'info',
            previousStatus: prevStatus,
            nextStatus,
            latencyMs: res.latencyMs,
            message: `Port state changed: ${parts.join(' · ')}`,
            simulated: res.simulated,
          });
        }

        return {
          ...node,
          status: nextStatus,
          latencyMs: res.reachable ? res.latencyMs : null,
          latencyHistory: nextHistory,
          services: updatedServices,
          lastChecked: checkedAt,
          uptimeChecks: nextChecks,
          uptimeSuccesses: nextSuccesses,
          lastError: res.reachable ? undefined : res.error || 'No monitored ports responded',
        };
      });

      if (newEvents.length > 0) {
        setEvents((prev) => [...newEvents, ...prev].slice(0, 200));
      }

      if (cloudPrivateCount > 0) {
        setSweepNotice(
          `${cloudPrivateCount} private RFC1918 host${cloudPrivateCount === 1 ? '' : 's'} cannot be reached from the cloud server. Run the Local Scanner Agent in Discover or enable Preview Demo.`
        );
      } else {
        setSweepNotice(null);
      }
    },
    []
  );

  const runMonitorSweep = useCallback(
    async (targetNodeIds?: string[]) => {
      if (inFlightRef.current) return;
      const mapSnapshot = activeMapRef.current;
      const cfg = configRef.current;

      const selectedNodes = targetNodeIds
        ? mapSnapshot.nodes.filter((n) => targetNodeIds.includes(n.id))
        : mapSnapshot.nodes.filter((n) => n.monitorEnabled !== false);

      if (selectedNodes.length === 0) return;

      inFlightRef.current = true;
      setChecking(true);
      setCheckingNodeIds(selectedNodes.map((n) => n.id));
      const started = performance.now();

      try {
        const cap = await refreshCapabilities();
        const serverTargets: MonitorTargetRequest[] = [];
        const agentTargets: MonitorTargetRequest[] = [];
        const previewResults: MonitorHostResult[] = [];

        for (const node of selectedNodes.slice(0, 100)) {
          const targetHost = (node.ip || node.hostname || '').trim();
          const monitoredServices = cfg.serviceMonitoringEnabled
            ? node.services.filter((s) => s.monitored !== false).slice(0, 8)
            : node.services.slice(0, 8);
          const ports =
            monitoredServices.length > 0
              ? monitoredServices.map((s) => s.port)
              : [22, 53, 80, 443, 8080];
          const httpPorts: number[] = [];
          const httpsPorts: number[] = [];
          if (cfg.serviceMonitoringEnabled) {
            for (const svc of monitoredServices) {
              const mode = resolveEffectiveServiceMode(svc, cfg.verifyHttpEndpoints);
              if (mode === 'https') httpsPorts.push(svc.port);
              else if (mode === 'http') httpPorts.push(svc.port);
            }
          }

          const thresholdMs = node.degradedThresholdMs ?? cfg.defaultThresholdMs;
          const reqItem: MonitorTargetRequest = {
            id: node.id,
            host: targetHost,
            ports,
            httpPorts: httpPorts.length > 0 ? httpPorts : undefined,
            httpsPorts: httpsPorts.length > 0 ? httpsPorts : undefined,
            degradedThresholdMs: thresholdMs,
          };

          const isLocal = !node.isPublicHost && isPrivateOrLocalTarget(targetHost);
          if (cap === 'local-server') {
            serverTargets.push(reqItem);
          } else if (cap === 'local-agent' && isLocal) {
            agentTargets.push(reqItem);
          } else if (cap === 'cloud-only' && isLocal && cfg.previewSimulation) {
            previewResults.push(simulatePreviewProbe(node, thresholdMs, cfg));
          } else {
            serverTargets.push(reqItem);
          }
        }

        const collectedResults: MonitorHostResult[] = [...previewResults];
        let checkedAt = new Date().toISOString();

        const requests: Array<Promise<void>> = [];

        if (serverTargets.length > 0) {
          requests.push(
            (async () => {
              const res = await apiFetch('/api/monitor/check', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ targets: serverTargets }),
              });
              if (res.ok) {
                const data = (await res.json()) as MonitorCheckResponse;
                checkedAt = data.checkedAt || checkedAt;
                collectedResults.push(...data.results);
              } else {
                const err = (await res.json().catch(() => ({}))) as { error?: string };
                setSweepNotice(err.error ?? 'Monitor check returned an error.');
              }
            })()
          );
        }

        if (agentTargets.length > 0) {
          requests.push(
            (async () => {
              const res = await fetch(`${LOCAL_AGENT_URL}/monitor-check`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ targets: agentTargets }),
              });
              if (res.ok) {
                const data = (await res.json()) as MonitorCheckResponse;
                checkedAt = data.checkedAt || checkedAt;
                collectedResults.push(...data.results);
              } else {
                const err = (await res.json().catch(() => ({}))) as { error?: string };
                setSweepNotice(err.error ?? 'Local Scanner Agent monitor check failed.');
              }
            })()
          );
        }

        await Promise.all(requests);

        if (collectedResults.length > 0) {
          applyResults(mapSnapshot, collectedResults, checkedAt);
          setLastSweepAt(checkedAt);
          setLastSweepDurationMs(Math.round(performance.now() - started));
        }
      } catch {
        setSweepNotice('Network error during monitor poll.');
      } finally {
        inFlightRef.current = false;
        setChecking(false);
        setCheckingNodeIds([]);
      }
    },
    [applyResults, refreshCapabilities]
  );

  // Active background polling interval (continues across Topology, 3D Walk, Inventory, Monitor)
  useEffect(() => {
    if (!config.enabled || activeMap.nodes.length === 0) return;

    void runMonitorSweep();
    const timer = window.setInterval(() => {
      void runMonitorSweep();
    }, config.intervalSec * 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [config.enabled, config.intervalSec, activeMap.id, activeMap.nodes.length > 0, runMonitorSweep]);

  const checkSingleNode = useCallback(
    (nodeId: string) => runMonitorSweep([nodeId]),
    [runMonitorSweep]
  );

  const clearEvents = useCallback(() => {
    setEvents([]);
  }, []);

  return {
    config,
    setConfig,
    events,
    clearEvents,
    checking,
    checkingNodeIds,
    lastSweepAt,
    lastSweepDurationMs,
    probeCapability,
    sweepNotice,
    runMonitorSweep,
    checkSingleNode,
    refreshCapabilities,
  };
}
