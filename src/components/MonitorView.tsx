import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Bell,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  MonitorConfig,
  MonitorEvent,
  MonitorSeverity,
  NetworkNode,
  NodeStatus,
  TopologyMap,
} from '../types/network';
import type { ProbeCapabilityMode } from '../hooks/useNetworkMonitor';
import { isPrivateOrLocalTarget } from '../hooks/useNetworkMonitor';
import { DeviceIcon, ROLE_CHIP_STYLES, STATUS_META } from './DeviceIcon';

interface MonitorViewProps {
  map: TopologyMap;
  config: MonitorConfig;
  events: MonitorEvent[];
  checking: boolean;
  checkingNodeIds: string[];
  lastSweepAt: string | null;
  lastSweepDurationMs: number | null;
  probeCapability: ProbeCapabilityMode;
  sweepNotice: string | null;
  onUpdateConfig: (updater: (prev: MonitorConfig) => MonitorConfig) => void;
  onRunSweep: () => void;
  onCheckSingleNode: (nodeId: string) => void;
  onUpdateNode: (node: NetworkNode) => void;
  onClearEvents: () => void;
  onInspectNode: (nodeId: string) => void;
  onJumpToDiscover: () => void;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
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

export function MonitorView({
  map,
  config,
  events,
  checking,
  checkingNodeIds,
  lastSweepAt,
  lastSweepDurationMs,
  probeCapability,
  sweepNotice,
  onUpdateConfig,
  onRunSweep,
  onCheckSingleNode,
  onUpdateNode,
  onClearEvents,
  onInspectNode,
  onJumpToDiscover,
}: MonitorViewProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'issues' | NodeStatus>('all');
  const [eventScope, setEventScope] = useState<'map' | 'all'>('map');
  const [severityFilter, setSeverityFilter] = useState<'all' | MonitorSeverity>('all');

  const stats = useMemo(() => {
    const monitored = map.nodes.filter((n) => n.monitorEnabled !== false);
    const up = monitored.filter((n) => n.status === 'up').length;
    const degraded = monitored.filter((n) => n.status === 'degraded').length;
    const down = monitored.filter((n) => n.status === 'down').length;
    const issues = degraded + down;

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
      avgRtt,
      availability,
      totalChecks,
      privateCount,
    };
  }, [map.nodes]);

  const filteredNodes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return map.nodes.filter((n) => {
      if (statusFilter === 'issues' && n.status !== 'degraded' && n.status !== 'down') {
        return false;
      }
      if (
        statusFilter !== 'all' &&
        statusFilter !== 'issues' &&
        n.status !== statusFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        n.hostname.toLowerCase().includes(q) ||
        n.ip.toLowerCase().includes(q) ||
        n.subnet.toLowerCase().includes(q)
      );
    });
  }, [map.nodes, query, statusFilter]);

  const filteredEvents = useMemo(() => {
    return events.filter((e) => {
      if (eventScope === 'map' && e.mapId !== map.id) return false;
      if (severityFilter !== 'all' && e.severity !== severityFilter) return false;
      return true;
    });
  }, [events, eventScope, map.id, severityFilter]);

  const capabilitySummary =
    probeCapability === 'local-server'
      ? 'Live LAN & Public TCP probing active via local server'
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
              Network Monitor
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
              {map.name} · {stats.monitoredCount} of {stats.totalNodes} hosts polled ·{' '}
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
                checked={config.alertOnPortChange}
                onChange={(e) =>
                  onUpdateConfig((prev) => ({ ...prev, alertOnPortChange: e.target.checked }))
                }
                className="accent-cyan-500 rounded cursor-pointer"
              />
              <span>Alert on port state changes</span>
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
        {(sweepNotice || (probeCapability === 'cloud-only' && stats.privateCount > 0 && !config.previewSimulation)) && (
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
            <div className="text-xs font-medium text-slate-500 dark:text-zinc-400">Hosts Up</div>
            <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-emerald-700 dark:text-emerald-400">
              {stats.up}
              <span className="text-sm font-normal text-slate-400 dark:text-zinc-500">
                {' '}
                / {stats.monitoredCount}
              </span>
            </div>
          </div>

          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-4">
            <div className="text-xs font-medium text-slate-500 dark:text-zinc-400">
              Degraded / Down
            </div>
            <div
              className={`mt-1.5 font-mono tabular-nums text-2xl font-semibold ${
                stats.down > 0
                  ? 'text-red-700 dark:text-red-400'
                  : stats.degraded > 0
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-900 dark:text-white'
              }`}
            >
              {stats.issues}
              <span className="text-xs font-normal text-slate-500 dark:text-zinc-400 ml-2">
                {stats.degraded} degraded · {stats.down} down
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
              Observed Availability
            </div>
            <div className="mt-1.5 font-mono tabular-nums text-2xl font-semibold text-slate-900 dark:text-white">
              {stats.availability !== null ? `${stats.availability}%` : '—'}
              {stats.totalChecks > 0 && (
                <span className="text-xs font-normal text-slate-500 dark:text-zinc-400 ml-2">
                  {stats.totalChecks} checks
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Main 2-Column Workspace */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Host Telemetry Table */}
          <div className="xl:col-span-8 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Live Host Telemetry
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Filter host or IP..."
                    className="h-8 w-44 pl-8 pr-2.5 text-xs rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100"
                  />
                </div>

                <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900">
                  {(['all', 'issues', 'up', 'degraded', 'down'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setStatusFilter(st)}
                      className={`px-2.5 py-1 text-[11px] font-medium rounded-md capitalize cursor-pointer whitespace-nowrap ${
                        statusFilter === st
                          ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                          : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filteredNodes.length === 0 ? (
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
                    {filteredNodes.map((node) => {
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
              </div>
            )}
          </div>

          {/* Right: Alert & State-Transition Feed */}
          <div className="xl:col-span-4 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Alert & Transition Log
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
                  Start continuous monitoring or run a manual check to record latency alerts, outages, and port changes.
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
                        {evt.ip} · {evt.previousStatus} → {evt.nextStatus}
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
