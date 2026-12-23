import { useState } from 'react';
import { Activity, Plus, Radio, Route, Trash2, X } from 'lucide-react';
import { apiFetch } from '../utils/authClient';
import type {
  CapabilitiesResponse,
  DeviceRole,
  HostProbeResponse,
  LinkType,
  NetworkLink,
  NetworkNode,
  NodeStatus,
  OsFamily,
  ServiceCheckMode,
  ServicePort,
} from '../types/network';
import {
  countPortsInSpec,
  inferServiceName,
  LOCAL_AGENT_URL,
  PORT_SCAN_PRESETS,
} from '../utils/lanAgentScript';
import { DeviceIcon, OS_LABELS, ROLE_CHIP_STYLES, ROLE_LABELS, STATUS_META } from './DeviceIcon';

interface HostInspectorProps {
  node: NetworkNode | null;
  link: NetworkLink | null;
  allNodes: NetworkNode[];
  allLinks: NetworkLink[];
  defaultThresholdMs?: number;
  checkingMonitor?: boolean;
  onRunMonitorCheck?: (nodeId: string) => void;
  onClose: () => void;
  onUpdateNode: (node: NetworkNode) => void;
  onDeleteNode: (nodeId: string) => void;
  onUpdateLink: (link: NetworkLink) => void;
  onDeleteLink: (linkId: string) => void;
  onTracePathToNode: (nodeId: string) => void;
  onCapturePacketsForNode?: (node: NetworkNode) => void;
  onSelectNode: (nodeId: string) => void;
}

function isRfc1918OrLocal(host: string): boolean {
  if (/^(10\.|127\.|192\.168\.|169\.254\.)/.test(host)) return true;
  const m = host.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return false;
}

export function HostInspector({
  node,
  link,
  allNodes,
  allLinks,
  defaultThresholdMs = 50,
  checkingMonitor = false,
  onRunMonitorCheck,
  onClose,
  onUpdateNode,
  onDeleteNode,
  onUpdateLink,
  onDeleteLink,
  onTracePathToNode,
  onCapturePacketsForNode,
  onSelectNode,
}: HostInspectorProps) {
  const [probing, setProbing] = useState(false);
  const [probeNotice, setProbeNotice] = useState<string | null>(null);
  const [probePreset, setProbePreset] = useState<string>('recorded');
  const [customPortSpec, setCustomPortSpec] = useState('1-2048,3306,5432,8000-9500');
  const [newPort, setNewPort] = useState('');
  const [newService, setNewService] = useState('');
  const [newProtocol, setNewProtocol] = useState<'tcp' | 'udp'>('tcp');

  if (link && !node) {
    const src = allNodes.find((n) => n.id === link.source);
    const dst = allNodes.find((n) => n.id === link.target);
    return (
      <aside className="w-80 shrink-0 border-l border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 flex flex-col overflow-y-auto">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-zinc-100">
              Link Properties
            </h2>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              {src?.hostname ?? link.source} — {dst?.hostname ?? link.target}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              Medium / Type
            </label>
            <select
              value={link.type}
              onChange={(e) => onUpdateLink({ ...link, type: e.target.value as LinkType })}
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100"
            >
              <option value="ethernet">Ethernet</option>
              <option value="fiber">Fiber Optic</option>
              <option value="trunk">802.1Q Trunk</option>
              <option value="tunnel">VPN / Tunnel</option>
              <option value="wireless">Wireless</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              Bandwidth
            </label>
            <input
              type="text"
              value={link.bandwidth ?? ''}
              placeholder="e.g. 10G, 1G, 100M"
              onChange={(e) => onUpdateLink({ ...link, bandwidth: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs text-slate-900 dark:text-zinc-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              Interface / Label
            </label>
            <input
              type="text"
              value={link.label ?? ''}
              placeholder="e.g. eth0 / wg0"
              onChange={(e) => onUpdateLink({ ...link, label: e.target.value })}
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs text-slate-900 dark:text-zinc-100"
            />
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-neutral-800">
            <button
              type="button"
              onClick={() => onDeleteLink(link.id)}
              className="w-full h-9 px-3 rounded-lg border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Remove Link
            </button>
          </div>
        </div>
      </aside>
    );
  }

  if (!node) return null;

  const connectedLinks = allLinks.filter((l) => l.source === node.id || l.target === node.id);

  const selectedPresetObj = PORT_SCAN_PRESETS.find((p) => p.id === probePreset);
  const effectivePortSpec =
    probePreset === 'custom' ? customPortSpec.trim() : selectedPresetObj?.spec;

  const handleProbeHost = async () => {
    setProbing(true);
    setProbeNotice(null);

    const probeTarget = node.isPublicHost || !isRfc1918OrLocal(node.ip) ? node.ip : node.ip || node.hostname;
    const isPrivateOnly = isRfc1918OrLocal(node.ip) || node.hostname.endsWith('.local') || !node.hostname.includes('.');
    const portsToProbe =
      node.services.length > 0
        ? node.services.map((s) => s.port).slice(0, 32)
        : [22, 53, 80, 443, 8080];

    if (probePreset !== 'recorded' && (!effectivePortSpec || countPortsInSpec(effectivePortSpec) === 0)) {
      setProbeNotice('Enter at least one valid port or range (1-65535).');
      setProbing(false);
      return;
    }

    let probeEndpoint = '/api/probe/host';
    let hasLocalServer = false;
    let hasLocalAgent = false;

    try {
      const capRes = await apiFetch('/api/capabilities');
      if (capRes.ok) {
        const cap = (await capRes.json()) as CapabilitiesResponse;
        hasLocalServer = Boolean(cap.localLanScan);
      }
    } catch {
      // Ignore
    }

    if (!hasLocalServer) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 900);
        const agentRes = await fetch(`${LOCAL_AGENT_URL}/health`, { signal: ctrl.signal });
        clearTimeout(t);
        hasLocalAgent = agentRes.ok;
      } catch {
        // Ignore
      }
    }

    if (hasLocalAgent && (isPrivateOnly || (effectivePortSpec && countPortsInSpec(effectivePortSpec) > 2048))) {
      probeEndpoint = `${LOCAL_AGENT_URL}/probe-host`;
    } else if (isPrivateOnly && !hasLocalServer) {
      await new Promise((r) => setTimeout(r, 350));
      const simulatedRtt = node.status === 'down' ? null : Math.round((0.5 + Math.random() * 4.5) * 10) / 10;
      const nextHistory = simulatedRtt !== null ? [...(node.latencyHistory ?? []), simulatedRtt].slice(-24) : node.latencyHistory;
      onUpdateNode({
        ...node,
        latencyMs: simulatedRtt,
        latencyHistory: nextHistory,
        lastChecked: new Date().toISOString(),
      });
      setProbeNotice('Cloud preview cannot reach RFC1918 LAN IPs. Start the Local Scanner in Discover for live local probes.');
      setProbing(false);
      return;
    }

    try {
      const payload =
        probePreset === 'recorded'
          ? { target: probeTarget, ports: portsToProbe }
          : { target: probeTarget, portRange: effectivePortSpec };

      const res = await apiFetch(probeEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as HostProbeResponse & { error?: string };
      if (!res.ok) {
        setProbeNotice(data.error ?? 'Live probe could not reach target.');
        setProbing(false);
        return;
      }

      const isWideScan = (data.totalPortsScanned ?? data.ports.length) > 100;
      let updatedServices: ServicePort[];

      if (isWideScan) {
        const merged = new Map<number, ServicePort>();
        for (const existing of node.services) {
          merged.set(existing.port, existing);
        }
        for (const p of data.ports) {
          if (!p.open) continue;
          const existing = merged.get(p.port);
          merged.set(p.port, {
            port: p.port,
            protocol: existing?.protocol ?? 'tcp',
            service: existing?.service ?? inferServiceName(p.port),
            version: p.banner || (p.port === 443 && data.http?.server ? data.http.server : existing?.version),
            state: 'open',
            latencyMs: p.latencyMs,
          });
        }
        updatedServices = Array.from(merged.values()).sort((a, b) => a.port - b.port);
      } else {
        const probedMap = new Map(data.ports.map((p) => [p.port, p]));
        const nextList: ServicePort[] = data.ports.map((p) => {
          const existing = node.services.find((s) => s.port === p.port);
          return {
            port: p.port,
            protocol: existing?.protocol ?? 'tcp',
            service: existing?.service ?? inferServiceName(p.port),
            version: p.banner || (p.port === 443 && data.http?.server ? data.http.server : existing?.version),
            state: p.open ? 'open' : 'closed',
            latencyMs: p.latencyMs,
          };
        });
        for (const existing of node.services) {
          if (!probedMap.has(existing.port)) {
            nextList.push(existing);
          }
        }
        updatedServices = nextList.sort((a, b) => a.port - b.port);
      }

      const nextStatus: NodeStatus = data.reachable ? 'up' : 'down';
      const nextHistory =
        data.avgLatencyMs !== null
          ? [...(node.latencyHistory ?? []), data.avgLatencyMs].slice(-24)
          : node.latencyHistory;

      const openPortSet = new Set(updatedServices.filter((s) => s.state === 'open').map((s) => s.port));
      const hostLower = node.hostname.toLowerCase();
      let nextRole = node.role;
      let nextOs = node.os;
      let nextOsVersion = node.osVersion;

      if (openPortSet.has(62078)) {
        if (nextRole === 'workstation' || nextRole === 'server' || nextRole === 'laptop') nextRole = 'phone';
        if (nextOs === 'unknown' || nextOs === 'linux') nextOs = 'ios';
        if (!nextOsVersion) nextOsVersion = 'iOS (Lockdownd)';
      } else if (openPortSet.has(5555)) {
        if (nextRole === 'workstation' || nextRole === 'server' || nextRole === 'laptop') nextRole = 'phone';
        if (nextOs === 'unknown' || nextOs === 'linux') nextOs = 'android';
        if (!nextOsVersion) nextOsVersion = 'Android (ADB Wi-Fi)';
      } else if (
        openPortSet.has(548) ||
        /(macbook|mbp|mba|laptop|notebook|thinkpad|ideapad|yoga|xps|latitude|inspiron|elitebook|probook|pavilion|envy|spectre|zenbook|vivobook|zephyrus|chromebook|surface|framework|matebook|\bgram\b)/i.test(
          hostLower
        )
      ) {
        if (nextRole === 'workstation' || nextRole === 'server') nextRole = 'laptop';
        if (openPortSet.has(548) || /macbook|mbp|mba/.test(hostLower)) {
          if (nextOs === 'unknown' || nextOs === 'linux') nextOs = 'macos';
          if (!nextOsVersion) nextOsVersion = 'Apple macOS';
        }
      }

      onUpdateNode({
        ...node,
        ip: data.ip,
        role: nextRole,
        os: nextOs,
        osVersion: nextOsVersion,
        status: nextStatus,
        latencyMs: data.avgLatencyMs,
        latencyHistory: nextHistory,
        services: updatedServices,
        lastChecked: data.checkedAt,
      });

      const openCount = data.ports.filter((p) => p.open).length;
      const scannedCount = data.totalPortsScanned ?? data.ports.length;
      setProbeNotice(
        data.reachable
          ? `Checked ${scannedCount.toLocaleString()} TCP port${scannedCount === 1 ? '' : 's'} — ${openCount} open${data.avgLatencyMs !== null ? ` (${data.avgLatencyMs} ms avg)` : ''}.`
          : `Checked ${scannedCount.toLocaleString()} TCP port${scannedCount === 1 ? '' : 's'} — no open ports responded.`
      );
    } catch {
      setProbeNotice('Network error while running live probe.');
    } finally {
      setProbing(false);
    }
  };

  const handleAddService = () => {
    const portNum = Number(newPort);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return;
    const svc: ServicePort = {
      port: portNum,
      protocol: newProtocol,
      service: newService.trim() || 'custom',
      state: 'open',
    };
    onUpdateNode({
      ...node,
      services: [...node.services, svc],
    });
    setNewPort('');
    setNewService('');
  };

  const statusMeta = STATUS_META[node.status];
  const chipStyle = ROLE_CHIP_STYLES[node.role];

  return (
    <aside className="w-96 shrink-0 border-l border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 flex flex-col overflow-y-auto">
      {/* Inspector Header */}
      <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 flex items-start justify-between gap-3">
        <div className="min-w-0 flex items-start gap-2.5">
          <div className={`w-8 h-8 rounded-md border flex items-center justify-center shrink-0 ${chipStyle.socketClass}`}>
            <DeviceIcon role={node.role} className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white truncate">
              {node.hostname}
            </h2>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
              <span className="font-mono tabular-nums">{node.ip}</span>
              <span aria-hidden="true">·</span>
              <span className={`font-medium ${statusMeta.textClass}`}>{statusMeta.label}</span>
              {node.latencyMs !== null && node.latencyMs !== undefined && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{node.latencyMs} ms</span>
                </>
              )}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close inspector"
          className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:hover:bg-neutral-900 shrink-0 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Diagnostic Actions */}
      <div className="px-5 py-3 border-b border-slate-200 dark:border-neutral-800 space-y-2.5">
        <div>
          <label htmlFor="inspector-port-preset" className="block text-[11px] font-medium text-slate-500 dark:text-zinc-400 mb-1">
            Probe Port Range
          </label>
          <select
            id="inspector-port-preset"
            value={probePreset}
            onChange={(e) => setProbePreset(e.target.value)}
            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
          >
            <option value="recorded">Recorded Services ({Math.min(32, node.services.length || 5)} ports)</option>
            {PORT_SCAN_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </div>

        {probePreset === 'custom' && (
          <input
            type="text"
            value={customPortSpec}
            onChange={(e) => setCustomPortSpec(e.target.value)}
            placeholder="1-2048,3306,5432,8000-9500"
            className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs text-slate-900 dark:text-zinc-100"
          />
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleProbeHost}
            disabled={probing}
            className="flex-1 h-9 px-3 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 disabled:opacity-60 text-white text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Activity className="w-3.5 h-3.5" />
            {probing ? 'Scanning...' : 'Probe Host'}
          </button>
          <button
            type="button"
            onClick={() => onTracePathToNode(node.id)}
            className="flex-1 h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-slate-800 dark:text-zinc-200 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Route className="w-3.5 h-3.5" />
            Trace Path
          </button>
        </div>

        {onCapturePacketsForNode && (
          <button
            type="button"
            onClick={() => onCapturePacketsForNode(node)}
            className="w-full h-9 px-3 rounded-lg border border-cyan-500/35 bg-cyan-500/10 hover:bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 text-xs font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Capture Packets ({node.ip || node.hostname})</span>
          </button>
        )}
      </div>

      {probeNotice && (
        <div className="px-5 py-2.5 bg-slate-50 dark:bg-neutral-900 border-b border-slate-200 dark:border-neutral-800 text-xs text-slate-600 dark:text-zinc-300">
          {probeNotice}
        </div>
      )}

      {/* Continuous Monitoring & Telemetry */}
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-neutral-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
            Monitoring &amp; RTT History
          </h3>
          {onRunMonitorCheck && (
            <button
              type="button"
              onClick={() => onRunMonitorCheck(node.id)}
              disabled={checkingMonitor}
              className="h-6 px-2 rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-50 text-[11px] font-medium text-slate-700 dark:text-zinc-200 cursor-pointer"
            >
              {checkingMonitor ? 'Checking...' : 'Check Now'}
            </button>
          )}
        </div>

        {(node.latencyHistory?.length ?? 0) > 0 && (() => {
          const pts = (node.latencyHistory ?? []).slice(-24);
          const width = 320;
          const height = 34;
          const pad = 3;
          const maxV = Math.max(...pts, 5);
          const minV = Math.min(...pts, 0);
          const span = Math.max(1, maxV - minV);
          const polyPts = pts
            .map((v, i) => {
              const x = pts.length === 1 ? width / 2 : (i / (pts.length - 1)) * (width - 8) + 4;
              const y = height - pad - ((v - minV) / span) * (height - pad * 2);
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join(' ');
          return (
            <div className="rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900/60 px-2.5 py-2">
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className="w-full h-8 overflow-visible"
                aria-label="Recent RTT sparkline"
              >
                {pts.length > 1 && (
                  <polyline
                    fill="none"
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className={
                      node.status === 'down'
                        ? 'stroke-red-500'
                        : node.status === 'degraded'
                          ? 'stroke-amber-500'
                          : 'stroke-cyan-500'
                    }
                    points={polyPts}
                  />
                )}
              </svg>
              <div className="mt-1 flex items-center justify-between font-mono tabular-nums text-[10px] text-slate-500 dark:text-zinc-400">
                <span>
                  {pts.length} sample{pts.length === 1 ? '' : 's'} · min {Math.min(...pts)} ms · max{' '}
                  {Math.max(...pts)} ms
                </span>
                <span>
                  {(node.uptimeChecks ?? 0) > 0
                    ? `${Math.round(((node.uptimeSuccesses ?? 0) / (node.uptimeChecks ?? 1)) * 1000) / 10}% up`
                    : 'No sweeps yet'}
                </span>
              </div>
            </div>
          );
        })()}

        {node.lastError && (
          <p className="text-[11px] text-amber-700 dark:text-amber-400">
            {node.lastError}
          </p>
        )}

        <div className="flex items-center justify-between gap-3 pt-0.5">
          <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={node.monitorEnabled !== false}
              onChange={(e) =>
                onUpdateNode({ ...node, monitorEnabled: e.target.checked })
              }
              className="accent-cyan-500 cursor-pointer"
            />
            <span>Include in polling</span>
          </label>

          <label className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
            <span>Warn ms</span>
            <input
              type="number"
              min={5}
              max={10000}
              value={node.degradedThresholdMs ?? ''}
              placeholder={String(defaultThresholdMs)}
              onChange={(e) => {
                const raw = e.target.value.trim();
                if (!raw) {
                  onUpdateNode({ ...node, degradedThresholdMs: undefined });
                  return;
                }
                const num = Number(raw);
                if (!Number.isFinite(num)) return;
                onUpdateNode({
                  ...node,
                  degradedThresholdMs: Math.max(5, Math.min(10000, Math.round(num))),
                });
              }}
              className="w-16 h-7 px-2 rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono tabular-nums text-xs text-slate-900 dark:text-zinc-100"
            />
          </label>
        </div>
      </div>

      {/* Identity & Network Properties */}
      <div className="p-5 space-y-4 border-b border-slate-200 dark:border-neutral-800">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              Hostname
            </label>
            <input
              type="text"
              value={node.hostname}
              onChange={(e) => onUpdateNode({ ...node, hostname: e.target.value })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              IP Address
            </label>
            <input
              type="text"
              value={node.ip}
              onChange={(e) => onUpdateNode({ ...node, ip: e.target.value })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs text-slate-900 dark:text-zinc-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              Device Role
            </label>
            <select
              value={node.role}
              onChange={(e) => onUpdateNode({ ...node, role: e.target.value as DeviceRole })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
            >
              {(Object.keys(ROLE_LABELS) as DeviceRole[]).map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              Status
            </label>
            <select
              value={node.status}
              onChange={(e) => onUpdateNode({ ...node, status: e.target.value as NodeStatus })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
            >
              <option value="up">Up</option>
              <option value="degraded">Degraded</option>
              <option value="down">Down</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              OS Family
            </label>
            <select
              value={node.os}
              onChange={(e) => onUpdateNode({ ...node, os: e.target.value as OsFamily })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
            >
              {(Object.keys(OS_LABELS) as OsFamily[]).map((os) => (
                <option key={os} value={os}>
                  {OS_LABELS[os]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              Subnet (CIDR)
            </label>
            <input
              type="text"
              value={node.subnet}
              onChange={(e) => onUpdateNode({ ...node, subnet: e.target.value })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs text-slate-900 dark:text-zinc-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              OS Version
            </label>
            <input
              type="text"
              value={node.osVersion ?? ''}
              placeholder="e.g. Debian 12, iOS"
              onChange={(e) => onUpdateNode({ ...node, osVersion: e.target.value })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
              MAC / VLAN
            </label>
            <input
              type="text"
              value={node.mac ?? node.vlan ?? ''}
              placeholder="00:1b:..."
              onChange={(e) => onUpdateNode({ ...node, mac: e.target.value })}
              className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs text-slate-900 dark:text-zinc-100"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
            Hardware / Wi-Fi Vendor
          </label>
          <input
            type="text"
            value={node.vendor ?? ''}
            placeholder="e.g. Apple, Samsung, Google, Private Wi-Fi MAC"
            onChange={(e) => onUpdateNode({ ...node, vendor: e.target.value })}
            className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
          />
        </div>
      </div>

      {/* Services & Ports Table */}
      <div className="p-5 border-b border-slate-200 dark:border-neutral-800">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
            Detected Services ({node.services.length})
          </h3>
        </div>

        {node.services.length > 0 ? (
          <div className="border border-slate-200 dark:border-neutral-800 rounded-lg divide-y divide-slate-200 dark:divide-neutral-800 mb-3">
            {node.services.map((svc, idx) => {
              const svcHealthy =
                svc.state === 'open' &&
                (typeof svc.httpStatus !== 'number' || svc.httpStatus < 400) &&
                (typeof svc.tlsDaysRemaining !== 'number' || svc.tlsDaysRemaining > 0);
              const svcChecks = svc.uptimeChecks ?? 0;
              const svcSuccesses = svc.uptimeSuccesses ?? 0;
              const svcPct =
                svcChecks > 0 ? `${Math.round((svcSuccesses / svcChecks) * 1000) / 10}%` : null;
              return (
                <div key={`${svc.port}-${svc.protocol}-${idx}`} className="px-3 py-2 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex items-center gap-1.5">
                      <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-zinc-100 shrink-0">
                        {svc.port}/{svc.protocol}
                      </span>
                      <span className="text-slate-600 dark:text-zinc-300 truncate">
                        {svc.service}
                        {svc.version ? ` · ${svc.version}` : ''}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`font-medium ${
                          svcHealthy
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : svc.state === 'open' || svc.state === 'filtered'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {svc.state === 'open' && typeof svc.httpStatus === 'number'
                          ? `HTTP ${svc.httpStatus}`
                          : svc.state}
                      </span>
                      {typeof svc.tlsDaysRemaining === 'number' && (
                        <span
                          title={`TLS cert${svc.tlsIssuer ? ` (${svc.tlsIssuer})` : ''}${svc.tlsExpiresAt ? ` expires ${new Date(svc.tlsExpiresAt).toLocaleDateString()}` : ''}`}
                          className={`font-mono tabular-nums text-[10px] ${
                            svc.tlsDaysRemaining <= 0
                              ? 'text-red-600 dark:text-red-400 font-semibold'
                              : svc.tlsDaysRemaining <= 14
                                ? 'text-amber-600 dark:text-amber-400 font-semibold'
                                : 'text-slate-500 dark:text-zinc-400'
                          }`}
                        >
                          {svc.tlsDaysRemaining <= 0 ? 'TLS Exp' : `TLS ${svc.tlsDaysRemaining}d`}
                        </span>
                      )}
                      {svc.latencyMs !== null && svc.latencyMs !== undefined && (
                        <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-zinc-400">
                          {svc.latencyMs} ms
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove port ${svc.port}`}
                        onClick={() =>
                          onUpdateNode({
                            ...node,
                            services: node.services.filter((_, i) => i !== idx),
                          })
                        }
                        className="p-0.5 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
                    <label className="flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={node.monitorEnabled !== false && svc.monitored !== false}
                        disabled={node.monitorEnabled === false}
                        onChange={(e) =>
                          onUpdateNode({
                            ...node,
                            services: node.services.map((item, i) =>
                              i === idx ? { ...item, monitored: e.target.checked } : item
                            ),
                          })
                        }
                        className="accent-cyan-500 cursor-pointer disabled:opacity-40"
                      />
                      <span>Watch</span>
                    </label>

                    <div className="flex items-center gap-2">
                      {svcPct && (
                        <span className="font-mono tabular-nums">
                          {svcPct} ({svcChecks})
                        </span>
                      )}
                      <select
                        aria-label={`Check mode for port ${svc.port}`}
                        value={svc.checkMode ?? 'auto'}
                        onChange={(e) => {
                          const val = e.target.value;
                          onUpdateNode({
                            ...node,
                            services: node.services.map((item, i) =>
                              i === idx
                                ? {
                                    ...item,
                                    checkMode: val === 'auto' ? undefined : (val as ServiceCheckMode),
                                  }
                                : item
                            ),
                          });
                        }}
                        className="h-6 px-1.5 rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-[10px] text-slate-700 dark:text-zinc-300"
                      >
                        <option value="auto">Auto</option>
                        <option value="tcp">TCP</option>
                        <option value="http">HTTP</option>
                        <option value="https">HTTPS</option>
                      </select>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-slate-500 dark:text-zinc-400 mb-3">
            No open ports recorded. Add ports below or run Probe Host.
          </p>
        )}

        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={1}
            max={65535}
            placeholder="Port"
            value={newPort}
            onChange={(e) => setNewPort(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddService();
              }
            }}
            className="w-16 h-8 px-2 rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs text-slate-900 dark:text-zinc-100"
          />
          <select
            value={newProtocol}
            onChange={(e) => setNewProtocol(e.target.value as 'tcp' | 'udp')}
            className="w-16 h-8 px-1.5 rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
          >
            <option value="tcp">tcp</option>
            <option value="udp">udp</option>
          </select>
          <input
            type="text"
            placeholder="Service (e.g. ssh)"
            value={newService}
            onChange={(e) => setNewService(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAddService();
              }
            }}
            className="flex-1 min-w-0 h-8 px-2 rounded border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
          />
          <button
            type="button"
            onClick={handleAddService}
            aria-label="Add service port"
            className="h-8 px-2.5 rounded bg-slate-900 dark:bg-neutral-800 text-white hover:bg-slate-800 dark:hover:bg-neutral-700 text-xs flex items-center cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Connected Neighbors */}
      <div className="p-5 border-b border-slate-200 dark:border-neutral-800">
        <h3 className="text-xs font-semibold text-slate-900 dark:text-zinc-100 mb-2.5">
          Connected Neighbors ({connectedLinks.length})
        </h3>
        {connectedLinks.length === 0 ? (
          <p className="text-xs text-slate-500 dark:text-zinc-400">
            Isolated host. Use Connect in the toolbar to link this node.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 dark:divide-neutral-800 border border-slate-200 dark:border-neutral-800 rounded-lg">
            {connectedLinks.map((l) => {
              const peerId = l.source === node.id ? l.target : l.source;
              const peer = allNodes.find((n) => n.id === peerId);
              if (!peer) return null;
              return (
                <li key={l.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => onSelectNode(peer.id)}
                    className="text-left min-w-0 hover:underline cursor-pointer"
                  >
                    <div className="font-medium text-slate-900 dark:text-zinc-100 truncate">
                      {peer.hostname}
                    </div>
                    <div className="font-mono text-[11px] text-slate-500 dark:text-zinc-400">
                      {peer.ip} · {l.type}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteLink(l.id)}
                    aria-label={`Unlink ${peer.hostname}`}
                    className="text-slate-400 hover:text-red-600 p-1 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Notes & Delete */}
      <div className="p-5 space-y-4">
        <div>
          <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
            Operator Notes
          </label>
          <textarea
            rows={2}
            value={node.notes ?? ''}
            onChange={(e) => onUpdateNode({ ...node, notes: e.target.value })}
            placeholder="Hardware rack location, incident notes..."
            className="w-full p-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100"
          />
        </div>

        <button
          type="button"
          onClick={() => onDeleteNode(node.id)}
          className="w-full h-9 px-3 rounded-lg border border-red-200 dark:border-red-900/50 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Delete Host from Map
        </button>
      </div>
    </aside>
  );
}
