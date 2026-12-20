import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import type {
  MetricsRange,
  MetricSamplePoint,
  NetworkNode,
  NodeMetricsHistoryResponse,
  NodeMetricsSummary,
} from '../types/network';
import { apiFetch } from '../utils/authClient';

interface MetricsHistoryPanelProps {
  nodes: NetworkNode[];
  selectedNodeId: string | null;
  onSelectNodeId: (nodeId: string) => void;
  summariesByNodeId: Record<string, NodeMetricsSummary>;
  snmpEnabled: boolean;
  onOpenSnmpConfig: () => void;
  refreshNonce: number;
  onHistoryCleared: () => void;
}

interface ChartSeriesConfig {
  key: 'latencyMs' | 'rxMbps' | 'txMbps' | 'cpuPct' | 'memPct';
  label: string;
  unit: string;
  stroke: string;
  fill: string;
}

function formatAxisTime(ts: number, range: MetricsRange): string {
  const d = new Date(ts);
  if (range === '24h') {
    return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatTooltipTime(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRate(mbps: number | null | undefined): string {
  if (mbps === null || mbps === undefined) return '—';
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(2)} Gbps`;
  if (mbps >= 10) return `${mbps.toFixed(1)} Mbps`;
  return `${mbps.toFixed(2)} Mbps`;
}

function TimeSeriesChartCard({
  title,
  subtitle,
  points,
  series,
  range,
  fixedMax,
  emptyHint,
  actionLabel,
  onAction,
}: {
  title: string;
  subtitle: string;
  points: MetricSamplePoint[];
  series: ChartSeriesConfig[];
  range: MetricsRange;
  fixedMax?: number;
  emptyHint: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const hasData = useMemo(
    () =>
      points.some((p) =>
        series.some((s) => p[s.key] !== null && p[s.key] !== undefined)
      ),
    [points, series]
  );

  const width = 640;
  const height = 168;
  const padL = 44;
  const padR = 14;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const yMax = useMemo(() => {
    if (fixedMax !== undefined) return fixedMax;
    let maxVal = 0;
    for (const p of points) {
      for (const s of series) {
        const v = p[s.key];
        if (typeof v === 'number' && v > maxVal) maxVal = v;
      }
    }
    if (maxVal <= 0) return 10;
    // Nice ceiling
    const mag = Math.pow(10, Math.floor(Math.log10(maxVal)));
    return Math.ceil((maxVal * 1.15) / (mag / 2)) * (mag / 2);
  }, [points, series, fixedMax]);

  const xForIndex = (i: number) => {
    if (points.length <= 1) return padL + plotW / 2;
    return padL + (i / (points.length - 1)) * plotW;
  };

  const yForVal = (val: number) => {
    const clamped = Math.max(0, Math.min(yMax, val));
    return padT + plotH - (clamped / Math.max(0.0001, yMax)) * plotH;
  };

  const seriesPaths = useMemo(() => {
    const xAt = (i: number) => {
      if (points.length <= 1) return padL + plotW / 2;
      return padL + (i / (points.length - 1)) * plotW;
    };
    const yAt = (val: number) => {
      const clamped = Math.max(0, Math.min(yMax, val));
      return padT + plotH - (clamped / Math.max(0.0001, yMax)) * plotH;
    };
    const baseY = (padT + plotH).toFixed(1);

    return series.map((s) => {
      let line = '';
      let inSegment = false;
      const valid: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < points.length; i++) {
        const val = points[i][s.key];
        if (val === null || val === undefined) {
          inSegment = false;
          continue;
        }
        const x = xAt(i);
        const y = yAt(val);
        line += inSegment ? ` L ${x.toFixed(1)} ${y.toFixed(1)}` : ` M ${x.toFixed(1)} ${y.toFixed(1)}`;
        inSegment = true;
        valid.push({ x, y });
      }
      const area =
        valid.length >= 2
          ? `${valid.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ')} L ${valid[valid.length - 1].x.toFixed(1)} ${baseY} L ${valid[0].x.toFixed(1)} ${baseY} Z`
          : '';
      return { series: s, line: line.trim(), area };
    });
  }, [points, series, yMax, plotW, plotH]);

  const hoveredPoint = hoverIdx !== null && hoverIdx >= 0 && hoverIdx < points.length ? points[hoverIdx] : null;
  const gridTicks = [0, 0.5, 1];
  const xTickIndices =
    points.length >= 4
      ? [0, Math.floor(points.length / 3), Math.floor((points.length * 2) / 3), points.length - 1]
      : points.length > 0
        ? [0, points.length - 1]
        : [];

  return (
    <div className="rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-4 space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold text-slate-900 dark:text-zinc-100">{title}</h3>
          <p className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-400 mt-0.5">
            {subtitle}
          </p>
        </div>

        <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums">
          {series.map((s) => {
            const val = hoveredPoint ? hoveredPoint[s.key] : null;
            return (
              <span key={s.key} className="inline-flex items-center gap-1.5 text-slate-700 dark:text-zinc-300">
                <span
                  className="w-2.5 h-0.5 rounded-full inline-block"
                  style={{ backgroundColor: s.stroke }}
                />
                <span>{s.label}</span>
                {hoveredPoint && (
                  <strong className="text-slate-900 dark:text-white">
                    {val !== null && val !== undefined ? `${val}${s.unit}` : '—'}
                  </strong>
                )}
              </span>
            );
          })}
          {hoveredPoint && (
            <span className="text-slate-400 dark:text-zinc-500 pl-1 border-l border-slate-200 dark:border-neutral-800">
              {formatTooltipTime(hoveredPoint.ts)}
            </span>
          )}
        </div>
      </div>

      {!hasData ? (
        <div className="h-[140px] flex flex-col items-center justify-center text-center px-4 rounded-md border border-dashed border-slate-200 dark:border-neutral-800 bg-slate-50/50 dark:bg-neutral-900/30">
          <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md">{emptyHint}</p>
          {actionLabel && onAction && (
            <button
              type="button"
              onClick={onAction}
              className="mt-2.5 h-7 px-3 rounded-md border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-[11px] font-medium text-cyan-700 dark:text-cyan-400 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <SlidersHorizontal className="w-3 h-3" />
              {actionLabel}
            </button>
          )}
        </div>
      ) : (
        <div className="relative w-full">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-44 select-none overflow-visible"
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              if (points.length === 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const frac = Math.max(0, Math.min(1, (relX - padL) / plotW));
              const idx = Math.round(frac * (points.length - 1));
              setHoverIdx(idx);
            }}
          >
            {/* Horizontal grid lines & Y axis labels */}
            {gridTicks.map((t) => {
              const y = padT + plotH * (1 - t);
              const labelVal = yMax * t;
              const formatted =
                labelVal >= 100
                  ? Math.round(labelVal).toString()
                  : labelVal >= 10
                    ? labelVal.toFixed(0)
                    : labelVal.toFixed(1);
              return (
                <g key={t}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={width - padR}
                    y2={y}
                    className="stroke-slate-200 dark:stroke-neutral-800"
                    strokeDasharray={t === 0 ? undefined : '2 3'}
                    strokeWidth={1}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-slate-400 dark:fill-zinc-500 text-[10px] font-mono"
                  >
                    {formatted}
                  </text>
                </g>
              );
            })}

            {/* Area fills */}
            {seriesPaths.map(({ series: s, area }) => {
              if (!area) return null;
              return <path key={`${s.key}-area`} d={area} fill={s.fill} />;
            })}

            {/* Lines */}
            {seriesPaths.map(({ series: s, line }) => {
              if (!line) return null;
              return (
                <path
                  key={`${s.key}-line`}
                  d={line}
                  fill="none"
                  stroke={s.stroke}
                  strokeWidth={1.75}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              );
            })}

            {/* Single-point markers when only 1 sample exists */}
            {points.length === 1 &&
              series.map((s) => {
                const v = points[0][s.key];
                if (v === null || v === undefined) return null;
                return (
                  <circle
                    key={`${s.key}-single`}
                    cx={xForIndex(0)}
                    cy={yForVal(v)}
                    r={3.5}
                    fill={s.stroke}
                  />
                );
              })}

            {/* Hover crosshair */}
            {hoverIdx !== null && hoveredPoint && (
              <g>
                <line
                  x1={xForIndex(hoverIdx)}
                  y1={padT}
                  x2={xForIndex(hoverIdx)}
                  y2={padT + plotH}
                  className="stroke-slate-400 dark:stroke-zinc-500"
                  strokeDasharray="2 2"
                  strokeWidth={1}
                />
                {series.map((s) => {
                  const v = hoveredPoint[s.key];
                  if (v === null || v === undefined) return null;
                  return (
                    <circle
                      key={`${s.key}-dot`}
                      cx={xForIndex(hoverIdx)}
                      cy={yForVal(v)}
                      r={3.5}
                      fill={s.stroke}
                      className="stroke-white dark:stroke-neutral-950"
                      strokeWidth={1.5}
                    />
                  );
                })}
              </g>
            )}

            {/* X-axis timestamps */}
            {Array.from(new Set(xTickIndices)).map((idx) => (
              <text
                key={idx}
                x={xForIndex(idx)}
                y={height - 6}
                textAnchor={idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle'}
                className="fill-slate-400 dark:fill-zinc-500 text-[10px] font-mono"
              >
                {formatAxisTime(points[idx].ts, range)}
              </text>
            ))}
          </svg>
        </div>
      )}
    </div>
  );
}

export function MetricsHistoryPanel({
  nodes,
  selectedNodeId,
  onSelectNodeId,
  summariesByNodeId,
  snmpEnabled,
  onOpenSnmpConfig,
  refreshNonce,
  onHistoryCleared,
}: MetricsHistoryPanelProps) {
  const [range, setRange] = useState<MetricsRange>('24h');
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<NodeMetricsHistoryResponse | null>(null);
  const [clearing, setClearing] = useState(false);

  const effectiveNodeId = useMemo(() => {
    if (selectedNodeId && nodes.some((n) => n.id === selectedNodeId)) return selectedNodeId;
    return nodes[0]?.id ?? null;
  }, [nodes, selectedNodeId]);

  const activeNode = useMemo(
    () => nodes.find((n) => n.id === effectiveNodeId) ?? null,
    [nodes, effectiveNodeId]
  );

  const fetchHistory = useCallback(async () => {
    if (!effectiveNodeId) {
      setHistory(null);
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch(
        `/api/metrics/node/${encodeURIComponent(effectiveNodeId)}?range=${range}`,
        { cache: 'no-store' }
      );
      if (res.ok) {
        const data = (await res.json()) as NodeMetricsHistoryResponse;
        setHistory(data);
      }
    } catch {
      // Ignore transient offline error
    } finally {
      setLoading(false);
    }
  }, [effectiveNodeId, range]);

  useEffect(() => {
    void fetchHistory();
  }, [fetchHistory, refreshNonce]);

  const handleExportCsv = () => {
    if (!history || history.points.length === 0) return;
    const header = 'timestamp_iso,uptime_pct,latency_ms,rx_mbps,tx_mbps,cpu_pct,mem_pct';
    const rows = history.points.map((p) =>
      [
        new Date(p.ts).toISOString(),
        p.uptimePct,
        p.latencyMs ?? '',
        p.rxMbps ?? '',
        p.txMbps ?? '',
        p.cpuPct ?? '',
        p.memPct ?? '',
      ].join(',')
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeHost = (activeNode?.hostname || history.nodeId).replace(/[^a-zA-Z0-9._-]+/g, '_');
    a.download = `fyxor-metrics-${safeHost}-${range}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleClearNodeHistory = async () => {
    if (!effectiveNodeId || clearing) return;
    setClearing(true);
    try {
      const res = await apiFetch(
        `/api/metrics/history?nodeId=${encodeURIComponent(effectiveNodeId)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        onHistoryCleared();
        await fetchHistory();
      }
    } finally {
      setClearing(false);
    }
  };

  if (nodes.length === 0) {
    return (
      <div className="p-8 text-center text-xs text-slate-500 dark:text-zinc-400">
        No hosts on the active map yet. Discover devices or add hosts to start recording 30-day metrics.
      </div>
    );
  }

  const points = history?.points ?? [];
  const stats = history?.stats;
  const interfaces = history?.interfaces ?? [];

  return (
    <div className="p-5 space-y-4">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Select host for historical metrics"
            value={effectiveNodeId ?? ''}
            onChange={(e) => onSelectNodeId(e.target.value)}
            className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-medium text-slate-900 dark:text-zinc-100 max-w-[260px]"
          >
            {nodes.map((n) => {
              const s = summariesByNodeId[n.id];
              const count = s ? s.points24h : 0;
              return (
                <option key={n.id} value={n.id}>
                  {n.hostname} ({n.ip}){count > 0 ? ` · ${count} pts` : ''}
                </option>
              );
            })}
          </select>

          <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900">
            {(['24h', '7d', '30d'] as const).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`px-2.5 py-1 text-[11px] font-mono font-medium rounded-md cursor-pointer ${
                  range === r
                    ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void fetchHistory()}
            disabled={loading}
            className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={points.length === 0}
            className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => void handleClearNodeHistory()}
            disabled={clearing || points.length === 0}
            title="Clear stored history for this host"
            className="h-8 w-8 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-red-500/10 text-slate-500 hover:text-red-500 inline-flex items-center justify-center cursor-pointer disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">Uptime ({range})</div>
          <div className="mt-0.5 text-lg font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
            {stats?.uptimePct !== null && stats?.uptimePct !== undefined ? `${stats.uptimePct}%` : '—'}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-500">
            {stats?.sampleCount ?? 0} samples retained
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">Latency (Avg / P95)</div>
          <div className="mt-0.5 text-lg font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
            {stats?.avgLatencyMs !== null && stats?.avgLatencyMs !== undefined ? `${stats.avgLatencyMs} ms` : '—'}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-500">
            P95 {stats?.p95LatencyMs ?? '—'} ms · Max {stats?.maxLatencyMs ?? '—'} ms
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">Peak Bandwidth (Rx / Tx)</div>
          <div className="mt-0.5 text-lg font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
            {formatRate(stats?.peakRxMbps)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-500">
            Tx peak {formatRate(stats?.peakTxMbps)}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 px-3.5 py-2.5">
          <div className="text-[11px] text-slate-500 dark:text-zinc-400">CPU / Memory (Avg)</div>
          <div className="mt-0.5 text-lg font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
            {stats?.avgCpuPct !== null && stats?.avgCpuPct !== undefined ? `${stats.avgCpuPct}%` : '—'}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-zinc-500">
            RAM avg {stats?.avgMemPct !== null && stats?.avgMemPct !== undefined ? `${stats.avgMemPct}%` : '—'} · Max CPU {stats?.maxCpuPct ?? '—'}%
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="space-y-4">
        <TimeSeriesChartCard
          title="Interface Bandwidth (Mbps)"
          subtitle={
            stats?.avgRxMbps !== null && stats?.avgRxMbps !== undefined
              ? `Avg Rx ${formatRate(stats.avgRxMbps)} · Avg Tx ${formatRate(stats.avgTxMbps)} · 64-bit IF-MIB counters`
              : 'Polled via SNMPv2c / SNMPv3 IF-MIB interface octet deltas'
          }
          points={points}
          range={range}
          series={[
            { key: 'rxMbps', label: 'Rx', unit: ' Mbps', stroke: '#06b6d4', fill: 'rgba(6, 182, 212, 0.12)' },
            { key: 'txMbps', label: 'Tx', unit: ' Mbps', stroke: '#f59e0b', fill: 'rgba(245, 158, 11, 0.08)' },
          ]}
          emptyHint={
            snmpEnabled
              ? 'Waiting for two consecutive SNMP polls on this host to compute Rx/Tx throughput deltas. Ensure SNMPv2c/v3 is enabled on this device.'
              : 'Enable SNMPv2c / SNMPv3 telemetry polling in Daemon & Alerts to graph 30-day switch & server interface bandwidth.'
          }
          actionLabel={!snmpEnabled ? 'Configure SNMP Telemetry' : undefined}
          onAction={!snmpEnabled ? onOpenSnmpConfig : undefined}
        />

        <TimeSeriesChartCard
          title="Response Latency (ms)"
          subtitle={
            stats?.avgLatencyMs !== null && stats?.avgLatencyMs !== undefined
              ? `Avg ${stats.avgLatencyMs} ms · P95 ${stats.p95LatencyMs ?? '—'} ms · Max ${stats.maxLatencyMs ?? '—'} ms`
              : 'Recorded automatically on every monitor sweep and 24/7 daemon cycle'
          }
          points={points}
          range={range}
          series={[
            { key: 'latencyMs', label: 'RTT', unit: ' ms', stroke: '#10b981', fill: 'rgba(16, 185, 129, 0.12)' },
          ]}
          emptyHint="No latency samples recorded for this host in the selected window yet. Run a check or enable the 24/7 daemon to build 30-day history."
        />

        <TimeSeriesChartCard
          title="CPU & Memory Utilization (%)"
          subtitle={
            stats?.avgCpuPct !== null && stats?.avgCpuPct !== undefined
              ? `CPU avg ${stats.avgCpuPct}% (max ${stats.maxCpuPct ?? '—'}%) · RAM avg ${stats.avgMemPct ?? '—'}%`
              : 'Polled via HOST-RESOURCES-MIB & UCD-SNMP-MIB'
          }
          points={points}
          range={range}
          fixedMax={100}
          series={[
            { key: 'cpuPct', label: 'CPU', unit: '%', stroke: '#8b5cf6', fill: 'rgba(139, 92, 246, 0.12)' },
            { key: 'memPct', label: 'RAM', unit: '%', stroke: '#0ea5e9', fill: 'rgba(14, 165, 233, 0.08)' },
          ]}
          emptyHint={
            snmpEnabled
              ? 'No CPU/RAM OIDs returned by this host yet (HOST-RESOURCES-MIB hrProcessorLoad or UCD-SNMP-MIB required).'
              : 'Enable SNMPv2c / SNMPv3 telemetry polling in Daemon & Alerts to record 30-day CPU and RAM graphs.'
          }
          actionLabel={!snmpEnabled ? 'Configure SNMP Telemetry' : undefined}
          onAction={!snmpEnabled ? onOpenSnmpConfig : undefined}
        />
      </div>

      {/* Per-Interface Live Rate Breakdown */}
      {interfaces.length > 0 && (
        <div className="rounded-lg border border-slate-200 dark:border-neutral-800 overflow-hidden">
          <div className="px-4 py-2.5 bg-slate-50 dark:bg-neutral-900 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-900 dark:text-zinc-100">
              SNMP Interface Rates ({interfaces.length} active ports)
            </span>
            <span className="font-mono text-[11px] text-slate-500 dark:text-zinc-400">
              Sorted by live throughput
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50/70 dark:bg-neutral-900/50 border-b border-slate-200 dark:border-neutral-800 text-slate-500 dark:text-zinc-400">
                <tr>
                  <th className="text-left font-medium px-4 py-2">Interface</th>
                  <th className="text-left font-medium px-3 py-2">Link</th>
                  <th className="text-right font-medium px-3 py-2">Speed</th>
                  <th className="text-right font-medium px-3 py-2">Rx</th>
                  <th className="text-right font-medium px-4 py-2">Tx</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-neutral-800">
                {interfaces.slice(0, 12).map((iface) => (
                  <tr key={iface.ifIndex} className="h-9">
                    <td className="px-4 font-mono text-slate-900 dark:text-zinc-100">{iface.name}</td>
                    <td
                      className={`px-3 font-medium ${
                        iface.operStatus === 'up'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-400 dark:text-zinc-500'
                      }`}
                    >
                      {iface.operStatus}
                    </td>
                    <td className="px-3 text-right font-mono tabular-nums text-slate-600 dark:text-zinc-400">
                      {iface.speedMbps ? `${iface.speedMbps} Mbps` : '—'}
                    </td>
                    <td className="px-3 text-right font-mono tabular-nums text-cyan-700 dark:text-cyan-400">
                      {formatRate(iface.rxMbps)}
                    </td>
                    <td className="px-4 text-right font-mono tabular-nums text-amber-700 dark:text-amber-400">
                      {formatRate(iface.txMbps)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
