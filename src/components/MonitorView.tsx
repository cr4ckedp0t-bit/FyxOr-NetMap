import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  BarChart3,
  Bell,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Server,
  Shield,
  Trash2,
} from 'lucide-react';
import type {
  AlertChannel,
  AlertChannelType,
  BackgroundMonitorConfig,
  DaemonStatusSnapshot,
  MonitorConfig,
  MonitorEvent,
  MonitorSeverity,
  NetworkNode,
  NodeMetricsSummary,
  NodeStatus,
  ServiceCheckMode,
  ServicePort,
  SnmpAuthProtocol,
  SnmpSecurityLevel,
  SnmpTelemetryConfig,
  SnmpTelemetrySavePayload,
  SnmpVersion,
  TopologyMap,
} from '../types/network';
import type { ProbeCapabilityMode } from '../hooks/useNetworkMonitor';
import {
  isPrivateOrLocalTarget,
  resolveEffectiveServiceMode,
} from '../hooks/useNetworkMonitor';
import { apiFetch } from '../utils/authClient';
import { DeviceIcon, ROLE_CHIP_STYLES, STATUS_META } from './DeviceIcon';
import { MetricsHistoryPanel } from './MetricsHistoryPanel';

interface MonitorViewProps {
  map: TopologyMap;
  maps: TopologyMap[];
  config: MonitorConfig;
  events: MonitorEvent[];
  checking: boolean;
  checkingNodeIds: string[];
  lastSweepAt: string | null;
  lastSweepDurationMs: number | null;
  probeCapability: ProbeCapabilityMode;
  sweepNotice: string | null;
  backgroundMonitor: BackgroundMonitorConfig;
  snmpTelemetry: SnmpTelemetryConfig;
  alertChannels: AlertChannel[];
  daemonStatus: DaemonStatusSnapshot | null;
  cloudRuntime: boolean;
  serverSyncedAt: string | null;
  onUpdateConfig: (updater: (prev: MonitorConfig) => MonitorConfig) => void;
  onRunSweep: () => void;
  onCheckSingleNode: (nodeId: string) => void;
  onUpdateNode: (node: NetworkNode) => void;
  onClearEvents: () => void;
  onInspectNode: (nodeId: string) => void;
  onJumpToDiscover: () => void;
  onSaveDaemonAndAlerts: (
    bg: BackgroundMonitorConfig,
    channels: AlertChannel[],
    snmp: SnmpTelemetrySavePayload
  ) => Promise<boolean>;
  onTriggerDaemonSweep: () => Promise<void>;
  onTestAlertChannel: (
    channelId: string
  ) => Promise<{ ok: boolean; detail: string }>;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function LatencySparkline({
  values,
  status,
}: {
  values?: number[];
  status: NodeStatus;
}) {
  const pts = values && values.length > 0 ? values.slice(-24) : [];
  if (pts.length === 0) {
    return (
      <div className="w-24 h-6 flex items-center text-[11px] font-mono text-slate-400 dark:text-zinc-600">
        —
      </div>
    );
  }

  const width = 96;
  const height = 24;
  const padY = 3;
  const maxVal = Math.max(...pts, 5);
  const minVal = Math.min(...pts, 0);
  const span = Math.max(1, maxVal - minVal);

  const coords = pts.map((v, i) => {
    const x = pts.length === 1 ? width / 2 : (i / (pts.length - 1)) * (width - 4) + 2;
    const y = height - padY - ((v - minVal) / span) * (height - padY * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const strokeClass =
    status === 'down'
      ? 'stroke-red-500'
      : status === 'degraded'
        ? 'stroke-amber-500'
        : 'stroke-emerald-500';

  const lastPoint = coords[coords.length - 1].split(',');

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="shrink-0 overflow-visible"
      aria-label={`RTT trend (${pts.length} samples)`}
    >
      {pts.length > 1 ? (
        <polyline
          fill="none"
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
          className={strokeClass}
          points={coords.join(' ')}
        />
      ) : null}
      <circle
        cx={Number(lastPoint[0])}
        cy={Number(lastPoint[1])}
        r={2}
        className={
          status === 'down'
            ? 'fill-red-500'
            : status === 'degraded'
              ? 'fill-amber-500'
              : 'fill-emerald-500'
        }
      />
    </svg>
  );
}

const SEVERITY_TEXT_CLASS: Record<MonitorSeverity, string> = {
  critical: 'text-red-700 dark:text-red-400',
  warning: 'text-amber-700 dark:text-amber-400',
  resolved: 'text-emerald-700 dark:text-emerald-400',
  info: 'text-cyan-700 dark:text-cyan-400',
};

const SEVERITY_LABELS: Record<MonitorSeverity, string> = {
  critical: 'Down',
  warning: 'Alert',
  resolved: 'Recovered',
  info: 'Port',
};

function isServiceHealthy(svc: ServicePort): boolean {
  if (svc.state !== 'open') return false;
  if (typeof svc.httpStatus === 'number' && svc.httpStatus >= 400) return false;
  if (typeof svc.tlsDaysRemaining === 'number' && svc.tlsDaysRemaining <= 0) return false;
  return true;
}

export function MonitorView({
  map,
  maps,
  config,
  events,
  checking,
  checkingNodeIds,
  lastSweepAt,
  lastSweepDurationMs,
  probeCapability,
  sweepNotice,
  backgroundMonitor,
  snmpTelemetry,
  alertChannels,
  daemonStatus,
  cloudRuntime,
  serverSyncedAt,
  onUpdateConfig,
  onRunSweep,
  onCheckSingleNode,
  onUpdateNode,
  onClearEvents,
  onInspectNode,
  onJumpToDiscover,
  onSaveDaemonAndAlerts,
  onTriggerDaemonSweep,
  onTestAlertChannel,
}: MonitorViewProps) {
  const [activeTab, setActiveTab] = useState<'hosts' | 'services' | 'history' | 'alerts'>('hosts');
  const [selectedHistoryNodeId, setSelectedHistoryNodeId] = useState<string | null>(null);
  const [metricsSummaryByNode, setMetricsSummaryByNode] = useState<Record<string, NodeMetricsSummary>>({});
  const [metricsRefreshNonce, setMetricsRefreshNonce] = useState(0);
  const [query, setQuery] = useState('');
  const [hostFilter, setHostFilter] = useState<'all' | 'issues' | NodeStatus>('all');
  const [serviceFilter, setServiceFilter] = useState<'all' | 'issues' | 'open' | 'closed'>('all');
  const [hostPage, setHostPage] = useState(1);
  const [servicePage, setServicePage] = useState(1);
  const MONITOR_PAGE_SIZE = 25;
  const [eventScope, setEventScope] = useState<'map' | 'all'>('map');
  const [severityFilter, setSeverityFilter] = useState<'all' | MonitorSeverity>('all');

  // Draft state for server background daemon, SNMP telemetry & webhook channels
  const [draftBg, setDraftBg] = useState<BackgroundMonitorConfig>(backgroundMonitor);
  const [draftSnmp, setDraftSnmp] = useState<SnmpTelemetrySavePayload>({
    enabled: snmpTelemetry.enabled,
    version: snmpTelemetry.version,
    port: snmpTelemetry.port,
    username: snmpTelemetry.username,
    securityLevel: snmpTelemetry.securityLevel,
    authProtocol: snmpTelemetry.authProtocol,
    privProtocol: snmpTelemetry.privProtocol,
    community: '',
    authPassword: '',
    privPassword: '',
  });
  const [draftChannels, setDraftChannels] = useState<AlertChannel[]>(alertChannels);
  const [savingAlerts, setSavingAlerts] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [daemonSweeping, setDaemonSweeping] = useState(false);
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);
  const [testFeedback, setTestFeedback] = useState<Record<string, { ok: boolean; detail: string }>>({});

  useEffect(() => {
    setDraftBg(backgroundMonitor);
  }, [backgroundMonitor]);

  useEffect(() => {
    setDraftSnmp((prev) => ({
      ...prev,
      enabled: snmpTelemetry.enabled,
      version: snmpTelemetry.version,
      port: snmpTelemetry.port,
      username: snmpTelemetry.username,
      securityLevel: snmpTelemetry.securityLevel,
      authProtocol: snmpTelemetry.authProtocol,
      privProtocol: snmpTelemetry.privProtocol,
    }));
  }, [snmpTelemetry]);

  useEffect(() => {
    setDraftChannels(alertChannels);
  }, [alertChannels]);

  const fetchMetricsSummary = useCallback(async () => {
    try {
      const res = await apiFetch('/api/metrics/summary', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as { nodes?: NodeMetricsSummary[] };
      if (Array.isArray(data.nodes)) {
        const next: Record<string, NodeMetricsSummary> = {};
        for (const item of data.nodes) {
          next[item.nodeId] = item;
        }
        setMetricsSummaryByNode(next);
      }
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void fetchMetricsSummary();
    setMetricsRefreshNonce((n) => n + 1);
  }, [fetchMetricsSummary, lastSweepAt, daemonStatus?.lastSweepAt]);

  const handleAddChannel = () => {
    if (draftChannels.length >= 8) return;
    setDraftChannels((prev) => [
      ...prev,
      {
        id: `ch-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        name: `Alert Channel ${prev.length + 1}`,
        type: 'discord',
        url: '',
        enabled: true,
        minSeverity: 'critical',
      },
    ]);
  };

  const handleSaveServerSettings = async () => {
    setSavingAlerts(true);
    setSaveMessage(null);
    const cleanedChannels = draftChannels.filter((c) => c.url.trim().length > 0);
    const ok = await onSaveDaemonAndAlerts(draftBg, cleanedChannels, draftSnmp);
    setSavingAlerts(false);
    if (ok) {
      // Clear sensitive password inputs from memory once saved on server
      setDraftSnmp((prev) => ({ ...prev, community: '', authPassword: '', privPassword: '' }));
      setSaveMessage('Saved daemon, SNMP telemetry, and alert settings to server.');
    } else {
      setSaveMessage('Failed to save settings to server.');
    }
  };

  const handleRunDaemonNow = async () => {
    setDaemonSweeping(true);
    try {
      await onTriggerDaemonSweep();
      await fetchMetricsSummary();
      setMetricsRefreshNonce((n) => n + 1);
    } finally {
      setDaemonSweeping(false);
    }
  };

  const handleTestChannel = async (channelId: string) => {
    setTestingChannelId(channelId);
    try {
      // Save first so newly added/edited channel URLs exist on the server
      const cleanedChannels = draftChannels.filter((c) => c.url.trim().length > 0);
      await onSaveDaemonAndAlerts(draftBg, cleanedChannels, draftSnmp);
      const res = await onTestAlertChannel(channelId);
      setTestFeedback((prev) => ({ ...prev, [channelId]: res }));
    } finally {
      setTestingChannelId(null);
    }
  };

  const serviceRows = useMemo(() => {
    const out: Array<{ node: NetworkNode; svc: ServicePort; index: number }> = [];
    for (const node of map.nodes) {
      node.services.forEach((svc, index) => {
        out.push({ node, svc, index });
      });
    }
    return out;
  }, [map.nodes]);

  const stats = useMemo(() => {
    const monitored = map.nodes.filter((n) => n.monitorEnabled !== false);
    const up = monitored.filter((n) => n.status === 'up').length;
    const degraded = monitored.filter((n) => n.status === 'degraded').length;
    const down = monitored.filter((n) => n.status === 'down').length;
    const issues = degraded + down;

    const monitoredServices = serviceRows.filter(
      ({ node, svc }) => node.monitorEnabled !== false && svc.monitored !== false
    );
    const servicesHealthy = monitoredServices.filter(({ svc }) => isServiceHealthy(svc)).length;
    const serviceIssues = monitoredServices.length - servicesHealthy;

    const rttValues = monitored
      .map((n) => n.latencyMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    const avgRtt =
      rttValues.length > 0
        ? Math.round((rttValues.reduce((a, b) => a + b, 0) / rttValues.length) * 10) / 10
        : null;

    let totalChecks = 0;
    let totalSuccesses = 0;
    for (const n of monitored) {
      totalChecks += n.uptimeChecks ?? 0;
      totalSuccesses += n.uptimeSuccesses ?? 0;
    }
    const availability =
      totalChecks > 0 ? Math.round((totalSuccesses / totalChecks) * 1000) / 10 : null;

    let svcTotalChecks = 0;
    let svcTotalSuccesses = 0;
    for (const { svc } of monitoredServices) {
      svcTotalChecks += svc.uptimeChecks ?? 0;
      svcTotalSuccesses += svc.uptimeSuccesses ?? 0;
    }
    const serviceAvailability =
      svcTotalChecks > 0 ? Math.round((svcTotalSuccesses / svcTotalChecks) * 1000) / 10 : null;

    const privateCount = monitored.filter(
      (n) => !n.isPublicHost && isPrivateOrLocalTarget(n.ip || n.hostname)
    ).length;

    return {
      totalNodes: map.nodes.length,
      monitoredCount: monitored.length,
      up,
      degraded,
      down,
      issues,
      totalServices: serviceRows.length,
      monitoredServicesCount: monitoredServices.length,
      servicesHealthy,
      serviceIssues,
      avgRtt,
      availability,
      totalChecks,
      serviceAvailability,
      svcTotalChecks,
      privateCount,
    };
  }, [map.nodes, serviceRows]);

  const filteredNodes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return map.nodes.filter((n) => {
      if (hostFilter === 'issues' && n.status !== 'degraded' && n.status !== 'down') {
        return false;
      }
      if (hostFilter !== 'all' && hostFilter !== 'issues' && n.status !== hostFilter) {
        return false;
      }
      if (!q) return true;
      return (
        n.hostname.toLowerCase().includes(q) ||
        n.ip.toLowerCase().includes(q) ||
        n.subnet.toLowerCase().includes(q)
      );
    });
  }, [map.nodes, query, hostFilter]);

  const filteredServices = useMemo(() => {
    const q = query.trim().toLowerCase();
    return serviceRows.filter(({ node, svc }) => {
      const healthy = isServiceHealthy(svc);
      if (serviceFilter === 'issues' && healthy) return false;
      if (serviceFilter === 'open' && svc.state !== 'open') return false;
      if (serviceFilter === 'closed' && svc.state !== 'closed') return false;
      if (!q) return true;
      return (
        svc.service.toLowerCase().includes(q) ||
        String(svc.port).includes(q) ||
        node.hostname.toLowerCase().includes(q) ||
        node.ip.toLowerCase().includes(q)
      );
    });
  }, [serviceRows, query, serviceFilter]);

  useEffect(() => {
    setHostPage(1);
    setServicePage(1);
  }, [query, hostFilter, serviceFilter, map.id]);

  const totalHostPages = Math.max(1, Math.ceil(filteredNodes.length / MONITOR_PAGE_SIZE));
  const safeHostPage = Math.min(hostPage, totalHostPages);
  const hostPageStart = (safeHostPage - 1) * MONITOR_PAGE_SIZE;
  const pagedNodes = useMemo(
    () => filteredNodes.slice(hostPageStart, hostPageStart + MONITOR_PAGE_SIZE),
    [filteredNodes, hostPageStart]
  );

  const totalServicePages = Math.max(1, Math.ceil(filteredServices.length / MONITOR_PAGE_SIZE));
  const safeServicePage = Math.min(servicePage, totalServicePages);
  const servicePageStart = (safeServicePage - 1) * MONITOR_PAGE_SIZE;
  const pagedServices = useMemo(
    () => filteredServices.slice(servicePageStart, servicePageStart + MONITOR_PAGE_SIZE),
    [filteredServices, servicePageStart]
  );

  const filteredEvents = useMemo(() => {
    return events.filter((e) => {
      if (eventScope === 'map' && e.mapId !== map.id) return false;
      if (severityFilter !== 'all' && e.severity !== severityFilter) return false;
      return true;
    });
  }, [events, eventScope, map.id, severityFilter]);

  const handleUpdateService = (
    node: NetworkNode,
    serviceIndex: number,
    patch: Partial<ServicePort>
  ) => {
    onUpdateNode({
      ...node,
      services: node.services.map((s, idx) =>
        idx === serviceIndex ? { ...s, ...patch } : s
      ),
    });
  };

  const capabilitySummary =
    probeCapability === 'local-server'
      ? 'Live LAN & Public probing active via local server'
      : probeCapability === 'local-agent'
        ? 'Live LAN probing via Local Scanner Agent · Public hosts via server'
        : probeCapability === 'checking'
          ? 'Detecting probe environment...'
          : config.previewSimulation
            ? 'Public hosts probed live · Private RFC1918 hosts running in Preview Demo mode'
            : 'Cloud preview probes public hosts live; private LAN targets require Local Scanner Agent';

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-black p-6 md:p-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header & Monitoring Controls */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Network &amp; Service Monitor
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
              {map.name} · {stats.monitoredCount} hosts · {stats.monitoredServicesCount} services
              {' · '}
              {capabilitySummary}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() =>
                onUpdateConfig((prev) => ({ ...prev, enabled: !prev.enabled }))
              }
              disabled={map.nodes.length === 0}
              className={`h-9 px-4 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                config.enabled
                  ? 'bg-amber-500 hover:bg-amber-400 text-black'
                  : 'bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:hover:bg-cyan-400 text-white dark:text-black'
              }`}
            >
              {config.enabled ? (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  Pause Monitoring
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  Start Monitoring
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onRunSweep}
              disabled={checking || map.nodes.length === 0}
              className="h-9 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-50 text-xs font-medium text-slate-800 dark:text-zinc-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin' : ''}`} />
              {checking ? 'Checking...' : 'Run Check Now'}
            </button>
          </div>
        </div>

        {/* Policy Toolbar */}
        <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-slate-600 dark:text-zinc-400">
              <span>Poll Interval</span>
              <select
                value={config.intervalSec}
                onChange={(e) => {
                  const val = Number(e.target.value) as 5 | 15 | 30 | 60;
                  onUpdateConfig((prev) => ({ ...prev, intervalSec: val }));
                }}
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-slate-900 dark:text-zinc-100"
              >
                <option value={5}>5s</option>
                <option value={15}>15s</option>
                <option value={30}>30s</option>
                <option value={60}>60s</option>
              </select>
            </label>

            <label className="flex items-center gap-2 text-slate-600 dark:text-zinc-400">
              <span>Degraded Threshold (ms)</span>
              <input
                type="number"
                min={5}
                max={10000}
                value={config.defaultThresholdMs}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  if (!Number.isFinite(raw)) return;
                  const clamped = Math.max(5, Math.min(10000, Math.round(raw)));
                  onUpdateConfig((prev) => ({ ...prev, defaultThresholdMs: clamped }));
                }}
                className="w-20 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono tabular-nums text-slate-900 dark:text-zinc-100"
              />
            </label>

            <label className="flex items-center gap-2 text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.serviceMonitoringEnabled}
                onChange={(e) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    serviceMonitoringEnabled: e.target.checked,
                  }))
                }
                className="accent-cyan-500 rounded cursor-pointer"
              />
              <span>Per-service monitoring</span>
            </label>

            <label className="flex items-center gap-2 text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.verifyHttpEndpoints}
                disabled={!config.serviceMonitoringEnabled}
                onChange={(e) =>
                  onUpdateConfig((prev) => ({
                    ...prev,
                    verifyHttpEndpoints: e.target.checked,
                  }))
                }
                className="accent-cyan-500 rounded cursor-pointer disabled:opacity-40"
              />
              <span>Verify HTTP/HTTPS status</span>
            </label>

            <label className="flex items-center gap-2 text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={config.alertOnPortChange}
                onChange={(e) =>
                  onUpdateConfig((prev) => ({ ...prev, alertOnPortChange: e.target.checked }))
                }
                className="accent-cyan-500 rounded cursor-pointer"
              />
              <span>Service &amp; port alerts</span>
            </label>

            {probeCapability === 'cloud-only' && (
              <label className="flex items-center gap-2 text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={config.previewSimulation}
                  onChange={(e) =>
                    onUpdateConfig((prev) => ({ ...prev, previewSimulation: e.target.checked }))
                  }
                  className="accent-cyan-500 rounded cursor-pointer"
                />
                <span>Preview Demo (simulate RFC1918 LAN checks)</span>
              </label>
            )}
          </div>

          <div className="font-mono tabular-nums text-slate-500 dark:text-zinc-400 flex items-center gap-3">
            <span>State: {config.enabled ? 'Active' : 'Paused'}</span>
            <span aria-hidden="true">·</span>
            <span>Last Sweep: {formatTime(lastSweepAt)}</span>
            {lastSweepDurationMs !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span>{lastSweepDurationMs} ms</span>
              </>
            )}
          </div>
        </div>

        {/* Cloud / Sweep Advisory Banner */}
        {(sweepNotice ||
          (probeCapability === 'cloud-only' && stats.privateCount > 0 && !config.previewSimulation)) && (
          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <p className="text-slate-700 dark:text-zinc-300">
              {sweepNotice ??
                `${stats.privateCount} private LAN host${stats.privateCount === 1 ? '' : 's'} on this map require the Local Scanner Agent on your machine for live TCP probing, or you can enable Preview Demo above.`}
            </p>
            <div className="flex items-center gap-2">
              {probeCapability === 'cloud-only' && !config.previewSimulation && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateConfig((prev) => ({ ...prev, previewSimulation: true }))
                  }
                  className="h-7 px-3 rounded-lg border border-slate-200 dark:border-neutral-700 bg-slate-50 dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-800 dark:text-zinc-200 font-medium cursor-pointer"
                >
                  Enable Preview Demo
                </button>
              )}
              <button
                type="button"
                onClick={onJumpToDiscover}
                className="h-7 px-3 rounded-lg bg-slate-900 dark:bg-neutral-800 hover:bg-slate-800 dark:hover:bg-neutral-700 text-white font-medium cursor-pointer"
              >
                Open Discover Setup
              </button>
            </div>
          </div>
        )}

        {/* 4-Card Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-zinc-400">
              {activeTab === 'services' ? 'Services Healthy' : 'Hosts Up'}
            </div>
            <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-emerald-700 dark:text-emerald-400">
              {activeTab === 'services' ? stats.servicesHealthy : stats.up}
              <span className="text-sm font-normal text-slate-400 dark:text-zinc-500">
                {' '}
                / {activeTab === 'services' ? stats.monitoredServicesCount : stats.monitoredCount}
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-zinc-400">
              {activeTab === 'services' ? 'Service Issues' : 'Degraded / Down'}
            </div>
            <div
              className={`mt-1.5 font-mono tabular-nums text-2xl font-semibold ${
                (activeTab === 'services' ? stats.serviceIssues : stats.down) > 0
                  ? 'text-red-700 dark:text-red-400'
                  : stats.degraded > 0
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-900 dark:text-white'
              }`}
            >
              {activeTab === 'services' ? stats.serviceIssues : stats.issues}
              <span className="text-xs font-normal text-slate-500 dark:text-zinc-400 ml-2">
                {activeTab === 'services'
                  ? `${stats.down} hosts down · ${stats.degraded} degraded`
                  : `${stats.serviceIssues} service issue${stats.serviceIssues === 1 ? '' : 's'}`}
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-zinc-400">Average RTT</div>
            <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-white">
              {stats.avgRtt !== null ? `${stats.avgRtt} ms` : '—'}
            </div>
          </div>

          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-zinc-400">
              {activeTab === 'services' ? 'Service Availability' : 'Observed Availability'}
            </div>
            <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-white">
              {activeTab === 'services'
                ? stats.serviceAvailability !== null
                  ? `${stats.serviceAvailability}%`
                  : '—'
                : stats.availability !== null
                  ? `${stats.availability}%`
                  : '—'}
              {(activeTab === 'services' ? stats.svcTotalChecks : stats.totalChecks) > 0 && (
                <span className="text-xs font-normal text-slate-500 dark:text-zinc-400 ml-2">
                  {activeTab === 'services' ? stats.svcTotalChecks : stats.totalChecks} checks
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Main 2-Column Workspace */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Hosts / Services Telemetry Table */}
          <div className="xl:col-span-8 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                  <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Live Telemetry
                  </h2>
                </div>

                <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900">
                  <button
                    type="button"
                    onClick={() => setActiveTab('hosts')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      activeTab === 'hosts'
                        ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    Hosts ({stats.totalNodes})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('services')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      activeTab === 'services'
                        ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    Services ({stats.totalServices})
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('history')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      activeTab === 'history'
                        ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    30-Day History
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('alerts')}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      activeTab === 'alerts'
                        ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    Daemon &amp; Alerts ({alertChannels.filter((c) => c.enabled).length})
                  </button>
                </div>
              </div>

              {(activeTab === 'hosts' || activeTab === 'services') && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={
                        activeTab === 'services'
                          ? 'Filter service, port, host...'
                          : 'Filter host or IP...'
                      }
                      className="h-8 w-44 pl-8 pr-2.5 text-xs rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100"
                    />
                  </div>

                  {activeTab === 'hosts' ? (
                    <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900">
                      {(['all', 'issues', 'up', 'degraded', 'down'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setHostFilter(st)}
                          className={`px-2.5 py-1 text-[11px] font-medium rounded-md capitalize cursor-pointer whitespace-nowrap ${
                            hostFilter === st
                              ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900">
                      {(['all', 'issues', 'open', 'closed'] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setServiceFilter(st)}
                          className={`px-2.5 py-1 text-[11px] font-medium rounded-md capitalize cursor-pointer whitespace-nowrap ${
                            serviceFilter === st
                              ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          {st}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {activeTab === 'history' ? (
              <MetricsHistoryPanel
                nodes={map.nodes}
                selectedNodeId={selectedHistoryNodeId}
                onSelectNodeId={(id) => setSelectedHistoryNodeId(id)}
                summariesByNodeId={metricsSummaryByNode}
                snmpEnabled={snmpTelemetry.enabled}
                onOpenSnmpConfig={() => setActiveTab('alerts')}
                refreshNonce={metricsRefreshNonce}
                onHistoryCleared={() => {
                  void fetchMetricsSummary();
                  setMetricsRefreshNonce((n) => n + 1);
                }}
              />
            ) : activeTab === 'alerts' ? (
              <div className="p-5 space-y-6">
                {/* 24/7 Server Background Monitor Daemon */}
                <div className="space-y-3 pb-5 border-b border-slate-200 dark:border-neutral-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Server className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Server-Side Saved Maps &amp; 24/7 Background Daemon
                      </h3>
                    </div>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                      {serverSyncedAt
                        ? `Server synced ${formatTime(serverSyncedAt)}`
                        : 'Browser-local fallback'}
                    </span>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-zinc-400">
                    Maps and alert channels automatically persist on your FyxOr NetMap server across devices. Enabling the background daemon keeps probing hosts and firing webhooks even when all browser tabs are closed.
                  </p>

                  {cloudRuntime && (
                    <div className="px-3 py-2 rounded-lg border border-amber-500/30 bg-amber-500/5 text-xs text-amber-800 dark:text-amber-300">
                      24/7 background probing runs on self-hosted Linux servers (disabled in Cloud Preview Mode). You can still configure and test HTTPS webhooks.
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 pt-1">
                    <label className="flex items-center gap-2 text-xs text-slate-800 dark:text-zinc-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draftBg.enabled}
                        disabled={cloudRuntime}
                        onChange={(e) => setDraftBg((prev) => ({ ...prev, enabled: e.target.checked }))}
                        className="rounded border-slate-300 dark:border-neutral-700 text-cyan-600 focus:ring-cyan-500"
                      />
                      Enable 24/7 Daemon
                    </label>

                    <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                      <span>Monitored Map</span>
                      <select
                        value={draftBg.mapId ?? map.id}
                        onChange={(e) => setDraftBg((prev) => ({ ...prev, mapId: e.target.value }))}
                        className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
                      >
                        {maps.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.nodes.length} hosts)
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                      <span>Check Interval</span>
                      <select
                        value={draftBg.intervalSec}
                        onChange={(e) =>
                          setDraftBg((prev) => ({
                            ...prev,
                            intervalSec: Number(e.target.value) as BackgroundMonitorConfig['intervalSec'],
                          }))
                        }
                        className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                      >
                        <option value={15}>Every 15s</option>
                        <option value={30}>Every 30s</option>
                        <option value={60}>Every 60s</option>
                        <option value={300}>Every 5 min</option>
                      </select>
                    </label>

                    <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                      <span>Degraded RTT (ms)</span>
                      <input
                        type="number"
                        min={5}
                        max={10000}
                        value={draftBg.defaultThresholdMs}
                        onChange={(e) =>
                          setDraftBg((prev) => ({
                            ...prev,
                            defaultThresholdMs: Math.max(5, Number(e.target.value) || 50),
                          }))
                        }
                        className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                      />
                    </label>

                    <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                      <span>TLS Cert Alert Window</span>
                      <select
                        value={draftBg.tlsCertWarnDays ?? 14}
                        onChange={(e) =>
                          setDraftBg((prev) => ({
                            ...prev,
                            tlsCertWarnDays: Number(e.target.value) || 14,
                          }))
                        }
                        className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                      >
                        <option value={7}>≤ 7 days</option>
                        <option value={14}>≤ 14 days</option>
                        <option value={30}>≤ 30 days</option>
                      </select>
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                    <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draftBg.alertOnRecovery}
                        onChange={(e) =>
                          setDraftBg((prev) => ({ ...prev, alertOnRecovery: e.target.checked }))
                        }
                        className="rounded border-slate-300 dark:border-neutral-700 text-cyan-600 focus:ring-cyan-500"
                      />
                      Send recovery notifications when hosts come back online
                    </label>

                    <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                      {daemonStatus?.lastSweepAt && (
                        <span>
                          Last daemon sweep {formatTime(daemonStatus.lastSweepAt)} · {daemonStatus.lastCheckedHosts} hosts ({daemonStatus.lastSweepDurationMs} ms)
                        </span>
                      )}
                      {!cloudRuntime && (
                        <button
                          type="button"
                          onClick={handleRunDaemonNow}
                          disabled={daemonSweeping}
                          className="h-7 px-2.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-sans font-medium text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 ${daemonSweeping ? 'animate-spin' : ''}`} />
                          Run Sweep Now
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* SNMP Telemetry Polling (v2c / v3 — Bandwidth, CPU & RAM) */}
                <div className="space-y-3 pb-5 border-b border-slate-200 dark:border-neutral-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Shield className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        SNMP Telemetry Polling (Bandwidth, CPU &amp; RAM)
                      </h3>
                    </div>
                    <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900">
                      {(['3', '2c'] as const).map((ver) => (
                        <button
                          key={ver}
                          type="button"
                          onClick={() =>
                            setDraftSnmp((prev) => ({ ...prev, version: ver as SnmpVersion }))
                          }
                          className={`px-2.5 py-0.5 text-[11px] font-mono font-medium rounded-md cursor-pointer ${
                            draftSnmp.version === ver
                              ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                          }`}
                        >
                          SNMPv{ver}
                        </button>
                      ))}
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-zinc-400">
                    When enabled on a self-hosted LAN server, every monitor sweep also queries IF-MIB (64-bit interface octets) and HOST-RESOURCES / UCD-SNMP (CPU &amp; memory) to populate 30-day Bandwidth, CPU, and RAM graphs. Credentials are stored only on your server (<code className="font-mono">0600</code>) and never sent back to browsers.
                  </p>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                    <label className="flex items-center gap-2 text-xs text-slate-800 dark:text-zinc-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draftSnmp.enabled}
                        disabled={cloudRuntime}
                        onChange={(e) =>
                          setDraftSnmp((prev) => ({ ...prev, enabled: e.target.checked }))
                        }
                        className="rounded border-slate-300 dark:border-neutral-700 text-cyan-600 focus:ring-cyan-500"
                      />
                      Enable SNMP Telemetry
                    </label>

                    <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                      <span>UDP Port</span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={draftSnmp.port}
                        onChange={(e) =>
                          setDraftSnmp((prev) => ({
                            ...prev,
                            port: Math.max(1, Math.min(65535, Number(e.target.value) || 161)),
                          }))
                        }
                        className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                      />
                    </label>

                    {draftSnmp.version === '2c' ? (
                      <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1 lg:col-span-2">
                        <span>SNMPv2c Community</span>
                        <input
                          type="password"
                          value={draftSnmp.community ?? ''}
                          onChange={(e) =>
                            setDraftSnmp((prev) => ({ ...prev, community: e.target.value }))
                          }
                          placeholder={
                            snmpTelemetry.hasCommunity
                              ? 'Stored on server (leave blank to keep)'
                              : 'public'
                          }
                          className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                        />
                      </label>
                    ) : (
                      <>
                        <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                          <span>USM Username</span>
                          <input
                            type="text"
                            value={draftSnmp.username ?? ''}
                            onChange={(e) =>
                              setDraftSnmp((prev) => ({ ...prev, username: e.target.value }))
                            }
                            placeholder="netmap-ro"
                            className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                          />
                        </label>

                        <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                          <span>Security Level</span>
                          <select
                            value={draftSnmp.securityLevel}
                            onChange={(e) => {
                              const lvl = e.target.value as SnmpSecurityLevel;
                              setDraftSnmp((prev) => ({
                                ...prev,
                                securityLevel: lvl,
                                privProtocol: lvl === 'authPriv' ? 'AES128' : 'NONE',
                              }));
                            }}
                            className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                          >
                            <option value="authPriv">authPriv (AES-128)</option>
                            <option value="authNoPriv">authNoPriv</option>
                            <option value="noAuthNoPriv">noAuthNoPriv</option>
                          </select>
                        </label>
                      </>
                    )}
                  </div>

                  {draftSnmp.version === '3' && draftSnmp.securityLevel !== 'noAuthNoPriv' && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                        <span>Auth Protocol</span>
                        <select
                          value={draftSnmp.authProtocol}
                          onChange={(e) =>
                            setDraftSnmp((prev) => ({
                              ...prev,
                              authProtocol: e.target.value as SnmpAuthProtocol,
                            }))
                          }
                          className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                        >
                          <option value="SHA256">HMAC-SHA-256</option>
                          <option value="SHA1">HMAC-SHA-1</option>
                          <option value="MD5">HMAC-MD5</option>
                        </select>
                      </label>

                      <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                        <span>Auth Passphrase</span>
                        <input
                          type="password"
                          value={draftSnmp.authPassword ?? ''}
                          onChange={(e) =>
                            setDraftSnmp((prev) => ({ ...prev, authPassword: e.target.value }))
                          }
                          placeholder={
                            snmpTelemetry.hasAuthPassword
                              ? 'Stored on server (leave blank to keep)'
                              : '8+ characters'
                          }
                          className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                        />
                      </label>

                      {draftSnmp.securityLevel === 'authPriv' && (
                        <label className="text-xs text-slate-600 dark:text-zinc-400 flex flex-col gap-1">
                          <span>AES-128 Privacy Passphrase</span>
                          <input
                            type="password"
                            value={draftSnmp.privPassword ?? ''}
                            onChange={(e) =>
                              setDraftSnmp((prev) => ({ ...prev, privPassword: e.target.value }))
                            }
                            placeholder={
                              snmpTelemetry.hasPrivPassword
                                ? 'Stored on server (leave blank to keep)'
                                : '8+ characters'
                            }
                            className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                          />
                        </label>
                      )}
                    </div>
                  )}
                </div>

                {/* Webhook / Push Alert Channels */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Alert Notification Channels
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-zinc-400">
                        Deliver real-time outage and recovery alerts to Discord, Slack, ntfy, or any JSON webhook endpoint.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleAddChannel}
                      disabled={draftChannels.length >= 8}
                      className="h-8 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium text-slate-800 dark:text-zinc-100 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Channel
                    </button>
                  </div>

                  {draftChannels.length === 0 ? (
                    <div className="p-6 text-center rounded-lg border border-dashed border-slate-200 dark:border-neutral-800 text-xs text-slate-500 dark:text-zinc-400">
                      No alert channels configured yet. Click <strong>Add Channel</strong> to connect Discord, Slack, ntfy, or a webhook.
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {draftChannels.map((ch) => {
                        const fb = testFeedback[ch.id];
                        return (
                          <div
                            key={ch.id}
                            className="p-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 space-y-2.5"
                          >
                            <div className="grid grid-cols-1 md:grid-cols-[150px_115px_1fr_130px_auto] gap-2 items-center">
                              <input
                                type="text"
                                value={ch.name}
                                onChange={(e) =>
                                  setDraftChannels((prev) =>
                                    prev.map((item) =>
                                      item.id === ch.id ? { ...item, name: e.target.value } : item
                                    )
                                  )
                                }
                                placeholder="Channel name"
                                className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs text-slate-900 dark:text-zinc-100"
                              />

                              <select
                                value={ch.type}
                                onChange={(e) =>
                                  setDraftChannels((prev) =>
                                    prev.map((item) =>
                                      item.id === ch.id
                                        ? { ...item, type: e.target.value as AlertChannelType }
                                        : item
                                    )
                                  )
                                }
                                className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs text-slate-900 dark:text-zinc-100"
                              >
                                <option value="discord">Discord</option>
                                <option value="slack">Slack</option>
                                <option value="ntfy">ntfy.sh / LAN</option>
                                <option value="webhook">JSON Webhook</option>
                              </select>

                              <input
                                type="url"
                                value={ch.url}
                                onChange={(e) =>
                                  setDraftChannels((prev) =>
                                    prev.map((item) =>
                                      item.id === ch.id ? { ...item, url: e.target.value } : item
                                    )
                                  )
                                }
                                placeholder={
                                  ch.type === 'ntfy'
                                    ? 'https://ntfy.sh/my-homelab-alerts'
                                    : ch.type === 'discord'
                                      ? 'https://discord.com/api/webhooks/...'
                                      : 'https://hooks.slack.com/services/...'
                                }
                                className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs font-mono text-slate-900 dark:text-zinc-100"
                              />

                              <select
                                value={ch.minSeverity}
                                onChange={(e) =>
                                  setDraftChannels((prev) =>
                                    prev.map((item) =>
                                      item.id === ch.id
                                        ? { ...item, minSeverity: e.target.value as 'critical' | 'warning' }
                                        : item
                                    )
                                  )
                                }
                                className="h-8 px-2 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-xs text-slate-900 dark:text-zinc-100"
                              >
                                <option value="critical">Critical only</option>
                                <option value="warning">Warning &amp; Critical</option>
                              </select>

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleTestChannel(ch.id)}
                                  disabled={!ch.url.trim() || testingChannelId === ch.id}
                                  className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-950 hover:bg-slate-100 dark:hover:bg-neutral-800 text-xs font-medium text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                                >
                                  <Send className="w-3 h-3" />
                                  {testingChannelId === ch.id ? 'Sending...' : 'Test'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraftChannels((prev) => prev.filter((item) => item.id !== ch.id))
                                  }
                                  aria-label="Remove alert channel"
                                  className="h-8 w-8 rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:bg-red-500/10 text-slate-500 hover:text-red-500 inline-flex items-center justify-center cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                              <label className="inline-flex items-center gap-1.5 text-slate-600 dark:text-zinc-400 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={ch.enabled}
                                  onChange={(e) =>
                                    setDraftChannels((prev) =>
                                      prev.map((item) =>
                                        item.id === ch.id ? { ...item, enabled: e.target.checked } : item
                                      )
                                    )
                                  }
                                  className="rounded border-slate-300 dark:border-neutral-700 text-cyan-600"
                                />
                                Enabled
                              </label>

                              <span
                                className={`font-mono ${
                                  fb
                                    ? fb.ok
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : 'text-red-600 dark:text-red-400'
                                    : 'text-slate-400 dark:text-zinc-500'
                                }`}
                              >
                                {fb?.detail || ch.lastStatus || 'Not tested yet'}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                    <span className="text-xs text-slate-500 dark:text-zinc-400">
                      {saveMessage ?? ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleSaveServerSettings()}
                      disabled={savingAlerts}
                      className="h-9 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {savingAlerts ? 'Saving...' : 'Save Daemon & Alert Settings'}
                    </button>
                  </div>
                </div>
              </div>
            ) : activeTab === 'hosts' ? (
              filteredNodes.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                  No hosts match the current filter.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-neutral-900 border-b border-slate-200 dark:border-neutral-800 text-slate-500 dark:text-zinc-400">
                      <tr>
                        <th className="text-left font-medium px-4 py-2.5">Host</th>
                        <th className="text-left font-medium px-3 py-2.5">Status</th>
                        <th className="text-right font-medium px-3 py-2.5">RTT</th>
                        <th className="text-left font-medium px-3 py-2.5">Trend</th>
                        <th className="text-right font-medium px-3 py-2.5">Uptime</th>
                        <th className="text-center font-medium px-3 py-2.5">Poll</th>
                        <th className="text-right font-medium px-4 py-2.5">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-neutral-800">
                      {pagedNodes.map((node) => {
                        const statusMeta = STATUS_META[node.status];
                        const chipStyle = ROLE_CHIP_STYLES[node.role];
                        const isChecking = checkingNodeIds.includes(node.id);
                        const isPolled = node.monitorEnabled !== false;
                        const checks = node.uptimeChecks ?? 0;
                        const successes = node.uptimeSuccesses ?? 0;
                        const pct =
                          checks > 0 ? `${Math.round((successes / checks) * 1000) / 10}%` : '—';

                        return (
                          <tr
                            key={node.id}
                            className="h-12 hover:bg-slate-50 dark:hover:bg-neutral-900/60 transition-colors"
                          >
                            <td className="px-4">
                              <div className="flex items-center gap-2.5">
                                <span
                                  className={`w-6 h-6 rounded border flex items-center justify-center shrink-0 ${chipStyle.socketClass}`}
                                >
                                  <DeviceIcon role={node.role} className="w-3.5 h-3.5" />
                                </span>
                                <div className="min-w-0">
                                  <div className="font-medium text-slate-900 dark:text-white truncate max-w-[160px]">
                                    {node.hostname}
                                  </div>
                                  <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-zinc-400">
                                    {node.ip}
                                    {(() => {
                                      const m = metricsSummaryByNode[node.id];
                                      if (!m) return null;
                                      const parts: string[] = [];
                                      if (m.latestCpuPct !== null) parts.push(`CPU ${m.latestCpuPct}%`);
                                      if (m.latestRxMbps !== null || m.latestTxMbps !== null) {
                                        const bw = (m.latestRxMbps ?? 0) + (m.latestTxMbps ?? 0);
                                        parts.push(`${bw.toFixed(1)} Mbps`);
                                      }
                                      return parts.length > 0 ? ` · ${parts.join(' · ')}` : null;
                                    })()}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className={`px-3 font-medium ${statusMeta.textClass}`}>
                              {statusMeta.label}
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-800 dark:text-zinc-200">
                              {node.latencyMs !== null && node.latencyMs !== undefined
                                ? `${node.latencyMs} ms`
                                : '—'}
                            </td>
                            <td className="px-3">
                              <LatencySparkline
                                values={node.latencyHistory}
                                status={node.status}
                              />
                            </td>
                            <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-zinc-300">
                              {pct}
                              {checks > 0 && (
                                <span className="text-[10px] text-slate-400 dark:text-zinc-500 ml-1">
                                  ({checks})
                                </span>
                              )}
                            </td>
                            <td className="px-3 text-center">
                              <input
                                type="checkbox"
                                aria-label={`Include ${node.hostname} in polling`}
                                checked={isPolled}
                                onChange={(e) =>
                                  onUpdateNode({
                                    ...node,
                                    monitorEnabled: e.target.checked,
                                  })
                                }
                                className="accent-cyan-500 cursor-pointer"
                              />
                            </td>
                            <td className="px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => onCheckSingleNode(node.id)}
                                  disabled={checking}
                                  className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-50 text-[11px] font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
                                >
                                  {isChecking ? '...' : 'Check'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedHistoryNodeId(node.id);
                                    setActiveTab('history');
                                  }}
                                  title="30-day metrics history"
                                  aria-label={`View 30-day history for ${node.hostname}`}
                                  className="h-7 w-7 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-500 dark:text-zinc-300 inline-flex items-center justify-center cursor-pointer"
                                >
                                  <BarChart3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onInspectNode(node.id)}
                                  aria-label={`Inspect ${node.hostname}`}
                                  className="h-7 w-7 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-500 dark:text-zinc-300 inline-flex items-center justify-center cursor-pointer"
                                >
                                  <ArrowUpRight className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  {filteredNodes.length > MONITOR_PAGE_SIZE && (
                    <div className="px-4 py-2.5 border-t border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 flex items-center justify-between text-xs text-slate-600 dark:text-zinc-400">
                      <span className="font-mono tabular-nums">
                        Showing {hostPageStart + 1}–{Math.min(hostPageStart + MONITOR_PAGE_SIZE, filteredNodes.length)} of {filteredNodes.length} hosts
                      </span>
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={safeHostPage <= 1}
                          onClick={() => setHostPage((p) => Math.max(1, p - 1))}
                          className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                        >
                          Prev
                        </button>
                        <span className="px-2 font-mono tabular-nums">
                          {safeHostPage} / {totalHostPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeHostPage >= totalHostPages}
                          onClick={() => setHostPage((p) => Math.min(totalHostPages, p + 1))}
                          className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )
            ) : filteredServices.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
                {stats.totalServices === 0
                  ? 'No services recorded on any hosts in this map yet. Add ports in the host inspector or run a port scan.'
                  : 'No services match the current filter.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 dark:bg-neutral-900 border-b border-slate-200 dark:border-neutral-800 text-slate-500 dark:text-zinc-400">
                    <tr>
                      <th className="text-left font-medium px-4 py-2.5">Service</th>
                      <th className="text-left font-medium px-3 py-2.5">Host</th>
                      <th className="text-left font-medium px-3 py-2.5">State</th>
                      <th className="text-right font-medium px-3 py-2.5">RTT</th>
                      <th className="text-left font-medium px-3 py-2.5">Trend</th>
                      <th className="text-right font-medium px-3 py-2.5">Uptime</th>
                      <th className="text-left font-medium px-3 py-2.5">Mode</th>
                      <th className="text-center font-medium px-2 py-2.5">Poll</th>
                      <th className="text-right font-medium px-4 py-2.5">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-neutral-800">
                    {pagedServices.map(({ node, svc, index }) => {
                      const healthy = isServiceHealthy(svc);
                      const isChecking = checkingNodeIds.includes(node.id);
                      const isSvcPolled =
                        node.monitorEnabled !== false && svc.monitored !== false;
                      const checks = svc.uptimeChecks ?? 0;
                      const successes = svc.uptimeSuccesses ?? 0;
                      const pct =
                        checks > 0 ? `${Math.round((successes / checks) * 1000) / 10}%` : '—';
                      const effectiveMode = resolveEffectiveServiceMode(
                        svc,
                        config.verifyHttpEndpoints
                      );
                      const sparkStatus: NodeStatus = !healthy
                        ? svc.state === 'closed'
                          ? 'down'
                          : 'degraded'
                        : 'up';

                      return (
                        <tr
                          key={`${node.id}-${svc.port}-${svc.protocol}-${index}`}
                          className="h-12 hover:bg-slate-50 dark:hover:bg-neutral-900/60 transition-colors"
                        >
                          <td className="px-4">
                            <div className="font-medium text-slate-900 dark:text-white truncate max-w-[130px]">
                              {svc.service}
                            </div>
                            <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-zinc-400">
                              {svc.port}/{svc.protocol}
                            </div>
                          </td>
                          <td className="px-3">
                            <div className="text-slate-800 dark:text-zinc-200 truncate max-w-[130px]">
                              {node.hostname}
                            </div>
                            <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-zinc-400">
                              {node.ip}
                            </div>
                          </td>
                          <td className="px-3 whitespace-nowrap">
                            <div
                              className={`font-medium ${
                                healthy
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : svc.state === 'open'
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-red-700 dark:text-red-400'
                              }`}
                            >
                              {svc.state === 'open'
                                ? typeof svc.httpStatus === 'number'
                                  ? `HTTP ${svc.httpStatus}`
                                  : 'Open'
                                : svc.state === 'filtered'
                                  ? 'Filtered'
                                  : 'Closed'}
                            </div>
                            {typeof svc.tlsDaysRemaining === 'number' && (
                              <div
                                title={`TLS cert${svc.tlsIssuer ? ` (${svc.tlsIssuer})` : ''}${svc.tlsExpiresAt ? ` expires ${new Date(svc.tlsExpiresAt).toLocaleDateString()}` : ''}`}
                                className={`font-mono tabular-nums text-[10px] ${
                                  svc.tlsDaysRemaining <= 0
                                    ? 'text-red-600 dark:text-red-400 font-semibold'
                                    : svc.tlsDaysRemaining <= 14
                                      ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                      : 'text-slate-500 dark:text-zinc-400'
                                }`}
                              >
                                {svc.tlsDaysRemaining <= 0
                                  ? 'TLS Expired'
                                  : `TLS ${svc.tlsDaysRemaining}d`}
                              </div>
                            )}
                          </td>
                          <td className="px-3 text-right font-mono tabular-nums text-slate-800 dark:text-zinc-200">
                            {svc.latencyMs !== null && svc.latencyMs !== undefined
                              ? `${svc.latencyMs} ms`
                              : '—'}
                          </td>
                          <td className="px-3">
                            <LatencySparkline
                              values={svc.latencyHistory}
                              status={sparkStatus}
                            />
                          </td>
                          <td className="px-3 text-right font-mono tabular-nums text-slate-700 dark:text-zinc-300">
                            {pct}
                            {checks > 0 && (
                              <span className="text-[10px] text-slate-400 dark:text-zinc-500 ml-1">
                                ({checks})
                              </span>
                            )}
                          </td>
                          <td className="px-3">
                            <select
                              aria-label={`Check mode for ${node.hostname} port ${svc.port}`}
                              value={svc.checkMode ?? 'auto'}
                              onChange={(e) => {
                                const val = e.target.value;
                                handleUpdateService(node, index, {
                                  checkMode:
                                    val === 'auto' ? undefined : (val as ServiceCheckMode),
                                });
                              }}
                              className="h-7 px-1.5 rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-[11px] text-slate-800 dark:text-zinc-200"
                            >
                              <option value="auto">Auto ({effectiveMode.toUpperCase()})</option>
                              <option value="tcp">TCP</option>
                              <option value="http">HTTP</option>
                              <option value="https">HTTPS</option>
                            </select>
                          </td>
                          <td className="px-2 text-center">
                            <input
                              type="checkbox"
                              aria-label={`Monitor ${svc.service} on ${node.hostname}`}
                              checked={isSvcPolled}
                              disabled={node.monitorEnabled === false}
                              onChange={(e) =>
                                handleUpdateService(node, index, {
                                  monitored: e.target.checked,
                                })
                              }
                              className="accent-cyan-500 cursor-pointer disabled:opacity-40"
                            />
                          </td>
                          <td className="px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onCheckSingleNode(node.id)}
                                disabled={checking}
                                className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-50 text-[11px] font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
                              >
                                {isChecking ? '...' : 'Check'}
                              </button>
                              <button
                                type="button"
                                onClick={() => onInspectNode(node.id)}
                                aria-label={`Inspect ${node.hostname}`}
                                className="h-7 w-7 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-500 dark:text-zinc-300 inline-flex items-center justify-center cursor-pointer"
                              >
                                <ArrowUpRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filteredServices.length > MONITOR_PAGE_SIZE && (
                  <div className="px-4 py-2.5 border-t border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 flex items-center justify-between text-xs text-slate-600 dark:text-zinc-400">
                    <span className="font-mono tabular-nums">
                      Showing {servicePageStart + 1}–{Math.min(servicePageStart + MONITOR_PAGE_SIZE, filteredServices.length)} of {filteredServices.length} services
                    </span>
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={safeServicePage <= 1}
                        onClick={() => setServicePage((p) => Math.max(1, p - 1))}
                        className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                      >
                        Prev
                      </button>
                      <span className="px-2 font-mono tabular-nums">
                        {safeServicePage} / {totalServicePages}
                      </span>
                      <button
                        type="button"
                        disabled={safeServicePage >= totalServicePages}
                        onClick={() => setServicePage((p) => Math.min(totalServicePages, p + 1))}
                        className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right: Alert & State-Transition Feed */}
          <div className="xl:col-span-4 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Alert &amp; Transition Log
                </h2>
              </div>

              <button
                type="button"
                onClick={onClearEvents}
                disabled={events.length === 0}
                className="h-7 px-2 rounded text-[11px] font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-40 flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Clear
              </button>
            </div>

            <div className="px-4 py-2 border-b border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900/60 flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1">
                {(['map', 'all'] as const).map((scope) => (
                  <button
                    key={scope}
                    type="button"
                    onClick={() => setEventScope(scope)}
                    className={`px-2 py-0.5 rounded font-medium cursor-pointer ${
                      eventScope === scope
                        ? 'bg-slate-900 text-white dark:bg-neutral-800 dark:text-white'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {scope === 'map' ? 'Active Map' : 'All Maps'}
                  </button>
                ))}
              </div>

              <select
                value={severityFilter}
                onChange={(e) =>
                  setSeverityFilter(e.target.value as 'all' | MonitorSeverity)
                }
                aria-label="Filter alert severity"
                className="h-6 px-2 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-[11px] text-slate-700 dark:text-zinc-200"
              >
                <option value="all">All events</option>
                <option value="critical">Down only</option>
                <option value="warning">Warnings</option>
                <option value="resolved">Recovered</option>
                <option value="info">Port changes</option>
              </select>
            </div>

            {filteredEvents.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-zinc-400 space-y-1">
                <p className="font-medium text-slate-700 dark:text-zinc-300">
                  No state transitions logged yet
                </p>
                <p>
                  Start continuous monitoring or run a manual check to record latency alerts, service outages, and HTTP status changes.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-200 dark:divide-neutral-800 max-h-[540px] overflow-y-auto">
                {filteredEvents.map((evt) => (
                  <li key={evt.id}>
                    <button
                      type="button"
                      onClick={() => {
                        if (evt.mapId === map.id) onInspectNode(evt.nodeId);
                      }}
                      className="w-full text-left px-4 py-3 hover:bg-slate-50 dark:hover:bg-neutral-900/60 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`font-semibold ${SEVERITY_TEXT_CLASS[evt.severity]}`}>
                            {SEVERITY_LABELS[evt.severity]}
                          </span>
                          <span className="font-medium text-slate-900 dark:text-white truncate">
                            {evt.hostname}
                          </span>
                        </div>
                        <span className="font-mono tabular-nums text-[11px] text-slate-400 dark:text-zinc-500 shrink-0">
                          {formatTime(evt.timestamp)}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600 dark:text-zinc-400">
                        {evt.message}
                      </p>
                      <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-400 dark:text-zinc-500">
                        {evt.ip}
                        {evt.servicePort
                          ? ` · ${evt.serviceName ?? 'port'}:${evt.servicePort}`
                          : ''}
                        {' · '}
                        {evt.previousStatus} → {evt.nextStatus}
                        {evt.simulated ? ' · preview demo' : ''}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
