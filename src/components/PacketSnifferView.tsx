import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
  Filter,
  GitBranch,
  Pause,
  Play,
  Radio,
  Search,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  LiveCaptureCapability,
  LiveCaptureFilterPreset,
  NetworkNode,
  TopologyMap,
} from '../types/network';
import type {
  CapturedPacket,
  PacketProtocol,
  TrafficProfile,
  TrafficTalkerStat,
  TrafficTimelineBucket,
} from '../types/packet';
import type { PacketCaptureSource } from '../hooks/usePacketSniffer';
import {
  exportPacketsAsJson,
  exportPacketsAsPcap,
  formatHexDumpLines,
  matchesDisplayFilter,
} from '../utils/packetSimulator';

interface PacketSnifferViewProps {
  map: TopologyMap;
  packets: CapturedPacket[];
  timeline: TrafficTimelineBucket[];
  capturing: boolean;
  captureSource: PacketCaptureSource;
  liveCapability: LiveCaptureCapability | null;
  liveInterface: string;
  livePreset: LiveCaptureFilterPreset;
  liveHostFilter: string;
  livePortFilter: string;
  liveStatusMessage: string | null;
  focusNodeId: string | null;
  displayFilter: string;
  profile: TrafficProfile;
  speedMultiplier: 1 | 3 | 8;
  interfaceId: string;
  interfaces: Array<{ id: string; label: string; subnet: string | null }>;
  onChangeCaptureSource: (source: PacketCaptureSource) => void;
  onChangeLiveInterface: (iface: string) => void;
  onChangeLivePreset: (preset: LiveCaptureFilterPreset) => void;
  onChangeLiveHostFilter: (host: string) => void;
  onChangeLivePortFilter: (port: string) => void;
  onChangeDisplayFilter: (expr: string) => void;
  onFocusNodeForCapture: (node: NetworkNode | null) => void;
  onRefreshLiveCapability: () => void;
  onChangeProfile: (profile: TrafficProfile) => void;
  onChangeSpeed: (speed: 1 | 3 | 8) => void;
  onChangeInterface: (id: string) => void;
  onToggleCapturing: () => void;
  onCaptureBurst: (count?: number) => void;
  onClearBuffer: () => void;
  onInspectNode: (nodeId: string) => void;
}

const PROTOCOL_TEXT_CLASS: Record<PacketProtocol, string> = {
  'TLSv1.3': 'text-emerald-700 dark:text-emerald-400',
  HTTP: 'text-cyan-700 dark:text-cyan-400',
  DNS: 'text-sky-700 dark:text-sky-400',
  TCP: 'text-slate-700 dark:text-zinc-300',
  UDP: 'text-indigo-700 dark:text-indigo-400',
  SSH: 'text-violet-700 dark:text-violet-400',
  PostgreSQL: 'text-blue-700 dark:text-blue-400',
  SNMP: 'text-teal-700 dark:text-teal-400',
  BGP: 'text-amber-700 dark:text-amber-400',
  SMB: 'text-orange-700 dark:text-orange-400',
  ARP: 'text-amber-700 dark:text-amber-400',
  ICMP: 'text-rose-700 dark:text-rose-400',
};

const PROTOCOL_BAR_CLASS: Record<PacketProtocol, string> = {
  'TLSv1.3': 'bg-emerald-500',
  HTTP: 'bg-cyan-500',
  DNS: 'bg-sky-500',
  TCP: 'bg-slate-500 dark:bg-zinc-400',
  UDP: 'bg-indigo-500',
  SSH: 'bg-violet-500',
  PostgreSQL: 'bg-blue-500',
  SNMP: 'bg-teal-500',
  BGP: 'bg-amber-500',
  SMB: 'bg-orange-500',
  ARP: 'bg-amber-400',
  ICMP: 'bg-rose-500',
};

const ANOMALY_LABEL: Record<NonNullable<CapturedPacket['anomaly']>, string> = {
  port_scan: 'SYN Scan',
  retransmission: 'Retransmit',
  rst_rejected: 'RST Rejected',
  dns_nxdomain: 'NXDOMAIN',
  http_error: 'HTTP Error',
};

const QUICK_FILTER_PRESETS: Array<{ label: string; expr: string }> = [
  { label: 'All', expr: '' },
  { label: 'TCP', expr: 'tcp' },
  { label: 'UDP', expr: 'udp' },
  { label: 'TLS / HTTP', expr: 'tls || http' },
  { label: 'DNS', expr: 'dns' },
  { label: 'ARP / ICMP', expr: 'arp || icmp' },
  { label: 'Anomalies', expr: 'alert' },
];

function formatBytesCompact(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerBlobDownload(data: BlobPart, mimeType: string, filename: string) {
  const blob = new Blob([data], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function TrafficSparkline({ buckets }: { buckets: TrafficTimelineBucket[] }) {
  const visible = buckets.slice(-40);
  if (visible.length === 0) {
    return (
      <div className="flex-1 min-h-[56px] flex items-center justify-center text-[11px] font-mono text-slate-400 dark:text-zinc-600">
        No traffic sampled yet
      </div>
    );
  }

  const width = 420;
  const height = 68;
  const padX = 6;
  const padY = 6;
  const maxPps = Math.max(...visible.map((b) => b.packets), 4);
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const coords = visible.map((b, idx) => {
    const x = visible.length === 1 ? width / 2 : padX + (idx / (visible.length - 1)) * innerW;
    const y = height - padY - (b.packets / maxPps) * innerH;
    return { x, y, bucket: b };
  });

  const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath =
    coords.length > 1
      ? `M ${coords[0].x.toFixed(1)} ${height - padY} L ${coords
          .map((c) => `${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
          .join(' L ')} L ${coords[coords.length - 1].x.toFixed(1)} ${height - padY} Z`
      : '';

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full flex-1 min-h-[56px] max-h-[76px] overflow-visible"
      aria-label="Real-time packet throughput timeline"
    >
      <line
        x1={padX}
        y1={height - padY}
        x2={width - padX}
        y2={height - padY}
        className="stroke-slate-200 dark:stroke-neutral-800"
        strokeWidth={1}
      />
      <line
        x1={padX}
        y1={padY + innerH / 2}
        x2={width - padX}
        y2={padY + innerH / 2}
        className="stroke-slate-100 dark:stroke-neutral-900"
        strokeWidth={1}
        strokeDasharray="3 3"
      />
      {areaPath && (
        <path d={areaPath} className="fill-cyan-500/10 dark:fill-cyan-400/10" />
      )}
      {coords.length > 1 && (
        <polyline
          fill="none"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="stroke-cyan-600 dark:stroke-cyan-400"
          points={polyline}
        />
      )}
      {coords.map((c, idx) =>
        c.bucket.anomalies > 0 ? (
          <circle
            key={`${c.bucket.tsSec}-${idx}`}
            cx={c.x}
            cy={c.y}
            r={2.5}
            className="fill-amber-500 stroke-white dark:stroke-neutral-950"
            strokeWidth={1}
          />
        ) : null
      )}
    </svg>
  );
}

export function PacketSnifferView({
  map,
  packets,
  timeline,
  capturing,
  captureSource,
  liveCapability,
  liveInterface,
  livePreset,
  liveHostFilter,
  livePortFilter,
  liveStatusMessage,
  focusNodeId,
  displayFilter,
  profile,
  speedMultiplier,
  interfaceId,
  interfaces,
  onChangeCaptureSource,
  onChangeLiveInterface,
  onChangeLivePreset,
  onChangeLiveHostFilter,
  onChangeLivePortFilter,
  onChangeDisplayFilter,
  onFocusNodeForCapture,
  onRefreshLiveCapability,
  onChangeProfile,
  onChangeSpeed,
  onChangeInterface,
  onToggleCapturing,
  onCaptureBurst,
  onClearBuffer,
  onInspectNode,
}: PacketSnifferViewProps) {
  const [followedStreamKey, setFollowedStreamKey] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [selectedPacketId, setSelectedPacketId] = useState<number | null>(null);
  const [expandedLayers, setExpandedLayers] = useState<Record<string, boolean>>({
    'l1-frame': false,
    'l2-eth': false,
    'l3-ip': true,
    'l3-arp': true,
    'l4-tcp': true,
    'l4-udp': true,
    'l4-icmp': true,
    'l7-app': true,
  });
  const [highlightRange, setHighlightRange] = useState<[number, number] | null>(null);
  const [payloadTab, setPayloadTab] = useState<'hex' | 'stream'>('hex');

  const tableScrollRef = useRef<HTMLDivElement | null>(null);

  const nodeIdByIp = useMemo(() => {
    const lookup = new Map<string, string>();
    for (const n of map.nodes) {
      if (n.ip) lookup.set(n.ip, n.id);
    }
    return lookup;
  }, [map.nodes]);

  const focusedNode = useMemo(
    () => (focusNodeId ? map.nodes.find((n) => n.id === focusNodeId) ?? null : null),
    [focusNodeId, map.nodes]
  );

  const filteredPackets = useMemo(() => {
    return packets.filter((pkt) => {
      if (followedStreamKey && pkt.streamKey !== followedStreamKey) return false;
      return matchesDisplayFilter(pkt, displayFilter);
    });
  }, [displayFilter, followedStreamKey, packets]);

  const MAX_VISIBLE_ROWS = 200;
  const visiblePackets = useMemo(() => {
    if (filteredPackets.length <= MAX_VISIBLE_ROWS) return filteredPackets;
    return filteredPackets.slice(filteredPackets.length - MAX_VISIBLE_ROWS);
  }, [filteredPackets]);

  const selectedPacket = useMemo(() => {
    if (filteredPackets.length === 0) return null;
    if (selectedPacketId !== null) {
      const found = filteredPackets.find((p) => p.id === selectedPacketId);
      if (found) return found;
    }
    return filteredPackets[filteredPackets.length - 1];
  }, [filteredPackets, selectedPacketId]);

  // Reset byte highlight when switching packet selection
  useEffect(() => {
    setHighlightRange(null);
  }, [selectedPacket?.id]);

  // Keep packet table pinned to bottom when auto-scrolling
  useEffect(() => {
    if (!autoScroll || !tableScrollRef.current) return;
    tableScrollRef.current.scrollTop = tableScrollRef.current.scrollHeight;
  }, [autoScroll, filteredPackets.length]);

  const stats = useMemo(() => {
    const recentBuckets = timeline.slice(-6);
    const totalRecentPkts = recentBuckets.reduce((s, b) => s + b.packets, 0);
    const totalRecentBytes = recentBuckets.reduce((s, b) => s + b.bytes, 0);
    const secSpan = Math.max(1, recentBuckets.length);
    const pps = capturing ? totalRecentPkts / secSpan : 0;
    const kbps = capturing ? totalRecentBytes / 1024 / secSpan : 0;

    const protoCounts = new Map<PacketProtocol, { count: number; bytes: number }>();
    const talkerMap = new Map<string, TrafficTalkerStat>();
    const streamSet = new Set<string>();
    let totalBytes = 0;
    let anomalyCount = 0;

    for (const pkt of filteredPackets) {
      totalBytes += pkt.length;
      if (pkt.anomaly) anomalyCount += 1;
      streamSet.add(pkt.streamKey);

      const pEntry = protoCounts.get(pkt.protocol) ?? { count: 0, bytes: 0 };
      pEntry.count += 1;
      pEntry.bytes += pkt.length;
      protoCounts.set(pkt.protocol, pEntry);

      const tKey = `${pkt.sourceIp}->${pkt.destinationIp}`;
      const existingTalker = talkerMap.get(tKey);
      if (existingTalker) {
        existingTalker.packets += 1;
        existingTalker.bytes += pkt.length;
        existingTalker.lastProtocol = pkt.protocol;
      } else {
        talkerMap.set(tKey, {
          key: tKey,
          source: pkt.sourceHost || pkt.sourceIp,
          destination: pkt.destinationHost || pkt.destinationIp,
          packets: 1,
          bytes: pkt.length,
          lastProtocol: pkt.protocol,
        });
      }
    }

    const protocols = Array.from(protoCounts.entries())
      .map(([protocol, val]) => ({
        protocol,
        count: val.count,
        bytes: val.bytes,
        pct: filteredPackets.length > 0 ? Math.round((val.count / filteredPackets.length) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    const topTalkers = Array.from(talkerMap.values())
      .sort((a, b) => b.packets - a.packets || b.bytes - a.bytes)
      .slice(0, 12);

    const peakPps = timeline.reduce((m, b) => Math.max(m, b.packets), 0);

    return {
      pps,
      kbps,
      totalBytes,
      anomalyCount,
      uniqueStreams: streamSet.size,
      uniqueTalkers: talkerMap.size,
      protocols,
      topTalkers,
      peakPps,
      topProtocol: protocols[0] ?? null,
    };
  }, [capturing, filteredPackets, timeline]);

  const hexLines = useMemo(() => {
    if (!selectedPacket) return [];
    return formatHexDumpLines(selectedPacket.rawBytes);
  }, [selectedPacket]);

  const streamPackets = useMemo(() => {
    if (!selectedPacket) return [];
    return packets.filter((p) => p.streamKey === selectedPacket.streamKey);
  }, [packets, selectedPacket]);

  const activeInterfaceObj = interfaces.find((i) => i.id === interfaceId) ?? interfaces[0];

  const handlePacketKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (filteredPackets.length === 0) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const currIdx = selectedPacket
      ? filteredPackets.findIndex((p) => p.id === selectedPacket.id)
      : filteredPackets.length - 1;
    const nextIdx =
      e.key === 'ArrowDown'
        ? Math.min(filteredPackets.length - 1, currIdx + 1)
        : Math.max(0, currIdx - 1);
    setSelectedPacketId(filteredPackets[nextIdx].id);
    setAutoScroll(false);
  };

  const handleExportPcap = () => {
    const target = filteredPackets.length > 0 ? filteredPackets : packets;
    if (target.length === 0) return;
    const bytes = exportPacketsAsPcap(target);
    const safeName = map.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    triggerBlobDownload(bytes.buffer as ArrayBuffer, 'application/vnd.tcpdump.pcap', `${safeName}-capture.pcap`);
  };

  const handleExportJson = () => {
    const target = filteredPackets.length > 0 ? filteredPackets : packets;
    if (target.length === 0) return;
    const json = exportPacketsAsJson(target);
    const safeName = map.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    triggerBlobDownload(json, 'application/json', `${safeName}-packets.json`);
  };

  const toggleLayer = (layerId: string) => {
    setExpandedLayers((prev) => ({ ...prev, [layerId]: !prev[layerId] }));
  };

  const srcNodeId = selectedPacket ? nodeIdByIp.get(selectedPacket.sourceIp) : undefined;
  const dstNodeId = selectedPacket ? nodeIdByIp.get(selectedPacket.destinationIp) : undefined;

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-y-auto bg-slate-50 dark:bg-black px-4 py-2 gap-2">
      {/* Header Row */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
          <h1 className="text-sm font-semibold text-slate-900 dark:text-white tracking-tight whitespace-nowrap">
            Packet Sniffer &amp; Traffic Analysis
          </h1>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400 font-mono tabular-nums truncate">
            {map.name} · {captureSource === 'live' ? `Live NIC (${liveInterface})` : (activeInterfaceObj?.label ?? 'All segments')} · {packets.length} captured ({filteredPackets.length} shown)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <div className="flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-neutral-800 p-0.5 bg-white dark:bg-neutral-950">
            <button
              type="button"
              onClick={() => onChangeCaptureSource('live')}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                captureSource === 'live'
                  ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-black'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              Live NIC
            </button>
            <button
              type="button"
              onClick={() => onChangeCaptureSource('simulated')}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                captureSource === 'simulated'
                  ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                  : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              Simulated
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleCapturing}
            disabled={captureSource === 'live' && (!liveCapability || !liveCapability.canCapture)}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap ${
              capturing
                ? 'bg-amber-500 text-black hover:bg-amber-400'
                : 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400'
            }`}
          >
            {capturing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
            {capturing ? 'Pause' : 'Start'}
          </button>

          {captureSource === 'simulated' && (
            <button
              type="button"
              onClick={() => onCaptureBurst(15)}
              className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-neutral-900 inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Zap className="w-3 h-3 text-cyan-600 dark:text-cyan-400" />
              +15 Burst
            </button>
          )}

          <button
            type="button"
            onClick={onClearBuffer}
            disabled={packets.length === 0}
            className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Trash2 className="w-3 h-3" />
            Clear
          </button>

          <button
            type="button"
            onClick={handleExportPcap}
            disabled={packets.length === 0}
            className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Download className="w-3 h-3" />
            .pcap
          </button>

          <button
            type="button"
            onClick={handleExportJson}
            disabled={packets.length === 0}
            className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-slate-700 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-neutral-900 disabled:opacity-40 inline-flex items-center gap-1 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
          >
            <Download className="w-3 h-3" />
            JSON
          </button>
        </div>
      </div>

      {/* Capture Controls & Display Filter Bar */}
      <section className="shrink-0 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg p-2 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {map.nodes.length > 0 && (
              <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-400">
                <span className="font-medium text-slate-700 dark:text-zinc-300">Target Host</span>
                <select
                  aria-label="Target host for packet capture"
                  value={focusNodeId ?? ''}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    if (!nextId) {
                      onFocusNodeForCapture(null);
                      return;
                    }
                    const found = map.nodes.find((n) => n.id === nextId) ?? null;
                    onFocusNodeForCapture(found);
                  }}
                  className="px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 max-w-[220px] focus:outline-none focus:ring-1 focus:ring-cyan-500"
                >
                  <option value="">All Map Hosts ({map.nodes.length})</option>
                  {map.nodes.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.hostname} ({n.ip})
                    </option>
                  ))}
                </select>
              </label>
            )}

            {captureSource === 'simulated' ? (
              <>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-400">
                  <span className="font-medium text-slate-700 dark:text-zinc-300">Interface</span>
                  <select
                    value={interfaceId}
                    onChange={(e) => onChangeInterface(e.target.value)}
                    className="px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  >
                    {interfaces.map((iface) => (
                      <option key={iface.id} value={iface.id}>
                        {iface.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-400">
                  <span className="font-medium text-slate-700 dark:text-zinc-300">Traffic Mix</span>
                  <select
                    value={profile}
                    onChange={(e) => onChangeProfile(e.target.value as TrafficProfile)}
                    className="px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  >
                    <option value="normal">Normal Enterprise Mix</option>
                    <option value="web_burst">Web &amp; TLSv1.3 Burst</option>
                    <option value="east_west">East-West DB &amp; Control</option>
                    <option value="anomaly_scan">Anomaly &amp; Port Scan</option>
                  </select>
                </label>

                <div className="flex items-center gap-0.5 rounded-md border border-slate-200 dark:border-neutral-800 p-0.5 bg-slate-50 dark:bg-neutral-900">
                  <span className="px-1.5 text-[10px] font-medium text-slate-500 dark:text-zinc-400">Rate</span>
                  {([1, 3, 8] as const).map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      onClick={() => onChangeSpeed(spd)}
                      className={`px-1.5 py-0.5 text-[10px] font-mono rounded transition-colors cursor-pointer ${
                        speedMultiplier === spd
                          ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black font-semibold'
                          : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <>
                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-400">
                  <span className="font-medium text-slate-700 dark:text-zinc-300">Host NIC</span>
                  <select
                    value={liveInterface}
                    onChange={(e) => onChangeLiveInterface(e.target.value)}
                    disabled={capturing}
                    className="px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  >
                    <option value="any">any (All NICs)</option>
                    {(liveCapability?.interfaces ?? []).map((iface) => (
                      <option key={iface.name} value={iface.name}>
                        {iface.name} ({iface.address})
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-400">
                  <span className="font-medium text-slate-700 dark:text-zinc-300">BPF Preset</span>
                  <select
                    value={livePreset}
                    onChange={(e) => onChangeLivePreset(e.target.value as LiveCaptureFilterPreset)}
                    disabled={capturing}
                    className="px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  >
                    <option value="all">All Traffic</option>
                    <option value="tcp">TCP Only</option>
                    <option value="udp">UDP Only</option>
                    <option value="dns">DNS (53)</option>
                    <option value="http_https">HTTP / HTTPS</option>
                    <option value="ssh">SSH (22)</option>
                    <option value="icmp_arp">ICMP &amp; ARP</option>
                    <option value="snmp">SNMP (161/162)</option>
                  </select>
                </label>

                <input
                  type="text"
                  value={liveHostFilter}
                  onChange={(e) => onChangeLiveHostFilter(e.target.value)}
                  disabled={capturing}
                  placeholder="Host IPv4 (optional)"
                  className="w-36 px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                />

                <input
                  type="text"
                  value={livePortFilter}
                  onChange={(e) => onChangeLivePortFilter(e.target.value.replace(/[^0-9]/g, '').slice(0, 5))}
                  disabled={capturing}
                  placeholder="Port"
                  className="w-16 px-2 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 disabled:opacity-50 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                />

                <button
                  type="button"
                  onClick={onRefreshLiveCapability}
                  className="px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer whitespace-nowrap"
                >
                  Re-check NIC
                </button>
              </>
            )}
          </div>

          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-zinc-300 cursor-pointer select-none whitespace-nowrap">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="rounded border-slate-300 dark:border-neutral-700 text-cyan-600 focus:ring-cyan-500"
            />
            Auto-scroll live tail
          </label>
        </div>

        {captureSource === 'live' && (liveStatusMessage || (liveCapability && !liveCapability.canCapture)) && (
          <div className="px-2 py-1 rounded border border-amber-500/30 bg-amber-500/5 text-[11px] font-mono text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
            <span className="truncate">
              {liveStatusMessage || liveCapability?.reason}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative flex-1 min-w-[220px]">
            <Filter className="w-3 h-3 text-slate-400 dark:text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={displayFilter}
              onChange={(e) => onChangeDisplayFilter(e.target.value)}
              placeholder="Display filter: tcp && port == 443 || dns || ip.addr == 10.10.0.1 || tcp.flags == SYN || alert"
              aria-label="Wireshark-style packet display filter"
              className="w-full pl-7 pr-7 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
            />
            {displayFilter && (
              <button
                type="button"
                onClick={() => onChangeDisplayFilter('')}
                aria-label="Clear display filter"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {QUICK_FILTER_PRESETS.map((preset) => {
              const active = displayFilter.trim().toLowerCase() === preset.expr;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => onChangeDisplayFilter(preset.expr)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'border-cyan-500 bg-cyan-500/10 text-cyan-800 dark:text-cyan-300'
                      : 'border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {focusedNode && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-[11px]">
            <span className="font-mono text-cyan-800 dark:text-cyan-300 truncate inline-flex items-center gap-1.5">
              <Radio className="w-3 h-3 shrink-0" />
              Capturing host: {focusedNode.hostname} ({focusedNode.ip})
              {captureSource === 'live' ? ' · BPF host filter active' : ' · Focused simulated capture'}
            </span>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => onInspectNode(focusedNode.id)}
                className="text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
              >
                Inspect on Map
                <ArrowUpRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => onFocusNodeForCapture(null)}
                className="text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <X className="w-3 h-3" />
                Clear Target
              </button>
            </div>
          </div>
        )}

        {followedStreamKey && (
          <div className="flex items-center justify-between gap-2 px-2.5 py-1 rounded-md bg-cyan-500/10 border border-cyan-500/30 text-[11px]">
            <span className="font-mono text-cyan-800 dark:text-cyan-300 truncate">
              Following stream: {followedStreamKey} ({filteredPackets.length} frames)
            </span>
            <button
              type="button"
              onClick={() => setFollowedStreamKey(null)}
              className="text-[11px] font-medium text-cyan-800 dark:text-cyan-300 hover:underline inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
            >
              <X className="w-3 h-3" />
              Exit Stream
            </button>
          </div>
        )}
      </section>

      {/* Compact Traffic KPI Strip */}
      <section className="shrink-0 grid grid-cols-2 lg:grid-cols-4 gap-2">
        <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-2.5 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
              Throughput
            </span>
            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-zinc-400 truncate">
              {stats.kbps.toFixed(1)} KB/s · {formatBytesCompact(stats.totalBytes)}
            </span>
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5">
            <span className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-white leading-tight">
              {stats.pps.toFixed(1)}
            </span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">pkt/s</span>
          </div>
        </div>

        <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-2.5 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
              Active Streams
            </span>
            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-zinc-400 truncate">
              {stats.uniqueTalkers} pairs
            </span>
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5">
            <span className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-white leading-tight">
              {stats.uniqueStreams}
            </span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">flows</span>
          </div>
        </div>

        <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-2.5 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
              Dominant Proto
            </span>
            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-zinc-400 truncate">
              {stats.topProtocol
                ? `${stats.topProtocol.count} · ${formatBytesCompact(stats.topProtocol.bytes)}`
                : 'Idle'}
            </span>
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5">
            <span className="text-base font-semibold font-mono text-slate-900 dark:text-white leading-tight truncate">
              {stats.topProtocol ? stats.topProtocol.protocol : '—'}
            </span>
            {stats.topProtocol && (
              <span className="text-[11px] font-mono tabular-nums text-cyan-700 dark:text-cyan-400">
                {stats.topProtocol.pct}%
              </span>
            )}
          </div>
        </div>

        <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-2.5 py-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
              Anomalies
            </span>
            <span className="text-[10px] text-slate-500 dark:text-zinc-400 truncate">
              Scans, RST, faults
            </span>
          </div>
          <div className="mt-0.5 flex items-baseline gap-1.5">
            <span
              className={`text-base font-semibold font-mono tabular-nums leading-tight ${
                stats.anomalyCount > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {stats.anomalyCount}
            </span>
            <span className="text-[11px] font-mono text-slate-500 dark:text-zinc-400">frames</span>
          </div>
        </div>
      </section>

      {/* Compact Analytics Chips Row (Strictly Bounded Height with Internal Scrollbars) */}
      <section className="shrink-0 grid grid-cols-1 md:grid-cols-12 gap-2">
        {/* Rolling Timeline Chart */}
        <div className="md:col-span-5 h-[108px] bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg p-2 flex flex-col min-h-0 overflow-hidden">
          <div className="shrink-0 flex items-center justify-between gap-2 mb-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 dark:text-zinc-200">
              <Activity className="w-3 h-3 text-cyan-600 dark:text-cyan-400" />
              Packet Rate Timeline
            </div>
            <span className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-zinc-400">
              Peak {stats.peakPps} pkt/s · amber = alert
            </span>
          </div>
          <TrafficSparkline buckets={timeline} />
        </div>

        {/* Protocol Distribution */}
        <div className="md:col-span-3 h-[108px] bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg p-2 flex flex-col min-h-0 overflow-hidden">
          <div className="shrink-0 flex items-center justify-between mb-1">
            <span className="text-[11px] font-semibold text-slate-800 dark:text-zinc-200">
              Protocol Mix
            </span>
            <span className="text-[10px] text-slate-500 dark:text-zinc-500">Click to filter</span>
          </div>
          {stats.protocols.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400 dark:text-zinc-600">
              No protocol data
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-1">
              {stats.protocols.map((row) => (
                <button
                  key={row.protocol}
                  type="button"
                  onClick={() =>
                    onChangeDisplayFilter(
                      displayFilter.toLowerCase() === `proto == ${row.protocol.toLowerCase()}`
                        ? ''
                        : `proto == ${row.protocol}`
                    )
                  }
                  className="w-full text-left group cursor-pointer"
                >
                  <div className="flex items-center justify-between text-[10px] font-mono leading-tight">
                    <span className={`font-medium ${PROTOCOL_TEXT_CLASS[row.protocol]}`}>
                      {row.protocol}
                    </span>
                    <span className="tabular-nums text-slate-500 dark:text-zinc-400 group-hover:text-slate-900 dark:group-hover:text-zinc-100">
                      {row.count} ({row.pct}%)
                    </span>
                  </div>
                  <div className="mt-0.5 h-1 w-full rounded-full bg-slate-100 dark:bg-neutral-900 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${PROTOCOL_BAR_CLASS[row.protocol]}`}
                      style={{ width: `${Math.max(4, row.pct)}%` }}
                    />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Top Talkers */}
        <div className="md:col-span-4 h-[108px] bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg p-2 flex flex-col min-h-0 overflow-hidden">
          <div className="shrink-0 flex items-center justify-between mb-1">
            <span className="text-[11px] font-semibold text-slate-800 dark:text-zinc-200">
              Top Talkers
            </span>
            <span className="text-[10px] text-slate-500 dark:text-zinc-500">Click pair to filter</span>
          </div>
          {stats.topTalkers.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400 dark:text-zinc-600">
              No active host pairs
            </div>
          ) : (
            <div className="flex-1 min-h-0 overflow-y-auto pr-1 divide-y divide-slate-100 dark:divide-neutral-900">
              {stats.topTalkers.map((t) => {
                const [srcIp, dstIp] = t.key.split('->');
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => onChangeDisplayFilter(`ip.src == ${srcIp} && ip.dst == ${dstIp}`)}
                    className="w-full py-1 px-1 flex items-center justify-between gap-2 text-left hover:bg-slate-50 dark:hover:bg-neutral-900/70 rounded transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-[11px] font-mono text-slate-800 dark:text-zinc-200 truncate leading-tight">
                        {t.source} → {t.destination}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500 dark:text-zinc-500 truncate leading-tight">
                        {srcIp} → {dstIp}
                      </div>
                    </div>
                    <div className="shrink-0 text-right font-mono tabular-nums leading-tight">
                      <div className="text-[11px] text-slate-900 dark:text-zinc-100">{t.packets} pkt</div>
                      <div className="text-[10px] text-slate-500 dark:text-zinc-400">
                        {formatBytesCompact(t.bytes)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Lower Workspace Split: Captured Frames + Dissector/Hex */}
      <div
        className={`flex-1 min-h-0 grid gap-2 ${
          selectedPacket
            ? 'grid-rows-[minmax(140px,1fr)_auto] lg:min-h-[280px] lg:grid-rows-[minmax(130px,1fr)_minmax(145px,1.05fr)]'
            : 'min-h-[160px] grid-rows-[minmax(160px,1fr)]'
        }`}
      >
      {/* Packet List Pane */}
      <section className="min-h-0 h-full bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg overflow-hidden flex flex-col">
        <div className="shrink-0 px-3 py-1.5 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-800 dark:text-zinc-200">
            <Search className="w-3 h-3 text-slate-400 dark:text-zinc-500" />
            Captured Frames
          </div>
          <span className="text-[10px] font-mono text-slate-500 dark:text-zinc-400 truncate">
            Select a row or use ↑ / ↓ keys to inspect headers
          </span>
        </div>

        <div
          ref={tableScrollRef}
          tabIndex={0}
          onKeyDown={handlePacketKeyDown}
          className="flex-1 min-h-0 overflow-y-auto overflow-x-auto focus:outline-none"
        >
          {filteredPackets.length === 0 ? (
            <div className="py-6 px-4 text-center">
              <p className="text-xs font-medium text-slate-700 dark:text-zinc-300">
                {packets.length === 0
                  ? 'Capture buffer is empty'
                  : 'No packets match the active display filter'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                {packets.length === 0
                  ? 'Start live capture or inject a single burst to inspect simulated network frames.'
                  : 'Clear or adjust the display filter expression to show captured traffic.'}
              </p>
              <div className="mt-2.5 flex items-center justify-center gap-2">
                {packets.length === 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={onToggleCapturing}
                      className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-slate-900 text-white dark:bg-cyan-500 dark:text-black cursor-pointer"
                    >
                      Start Capture
                    </button>
                    <button
                      type="button"
                      onClick={() => onCaptureBurst(15)}
                      className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-zinc-200 cursor-pointer"
                    >
                      Capture +15 Burst
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      onChangeDisplayFilter('');
                      setFollowedStreamKey(null);
                    }}
                    className="px-2.5 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-zinc-200 cursor-pointer"
                  >
                    Reset Filters
                  </button>
                )}
              </div>
            </div>
          ) : (
            <table className="w-full text-left border-collapse text-[11px]">
              <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-neutral-900 border-b border-slate-200 dark:border-neutral-800 text-[10px] uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                <tr>
                  <th className="py-1.5 px-2.5 font-medium w-12">No.</th>
                  <th className="py-1.5 px-2.5 font-medium w-20">Time</th>
                  <th className="py-1.5 px-2.5 font-medium">Source</th>
                  <th className="py-1.5 px-2.5 font-medium">Destination</th>
                  <th className="py-1.5 px-2.5 font-medium w-20">Protocol</th>
                  <th className="py-1.5 px-2.5 font-medium w-14 text-right">Len</th>
                  <th className="py-1.5 px-2.5 font-medium">Info</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-neutral-900 font-mono">
                {filteredPackets.length > MAX_VISIBLE_ROWS && (
                  <tr className="bg-slate-50/80 dark:bg-neutral-900/50 text-[10px] text-slate-500 dark:text-zinc-400">
                    <td colSpan={7} className="py-1 px-2.5 text-center font-sans">
                      Showing latest {MAX_VISIBLE_ROWS} of {filteredPackets.length} matching packets (all {filteredPackets.length} included in stats &amp; export).
                    </td>
                  </tr>
                )}
                {visiblePackets.map((pkt) => {
                  const isSelected = selectedPacket?.id === pkt.id;
                  return (
                    <tr
                      key={pkt.id}
                      onClick={() => {
                        setSelectedPacketId(pkt.id);
                        setAutoScroll(false);
                      }}
                      className={`cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-cyan-500/15 dark:bg-cyan-500/20 text-slate-950 dark:text-white'
                          : pkt.anomaly
                            ? 'bg-amber-500/5 hover:bg-amber-500/10 text-slate-800 dark:text-zinc-200'
                            : 'hover:bg-slate-50 dark:hover:bg-neutral-900/70 text-slate-800 dark:text-zinc-200'
                      }`}
                    >
                      <td className="py-1 px-2.5 tabular-nums text-slate-500 dark:text-zinc-400">
                        {pkt.id}
                      </td>
                      <td className="py-1 px-2.5 tabular-nums text-slate-500 dark:text-zinc-400">
                        {pkt.relativeTimeSec.toFixed(4)}
                      </td>
                      <td className="py-1 px-2.5 whitespace-nowrap">
                        <span className="text-slate-900 dark:text-zinc-100">{pkt.sourceIp}</span>
                        <span className="ml-1.5 text-[10px] font-sans text-slate-500 dark:text-zinc-500">
                          {pkt.sourceHost}
                        </span>
                      </td>
                      <td className="py-1 px-2.5 whitespace-nowrap">
                        <span className="text-slate-900 dark:text-zinc-100">{pkt.destinationIp}</span>
                        <span className="ml-1.5 text-[10px] font-sans text-slate-500 dark:text-zinc-500">
                          {pkt.destinationHost}
                        </span>
                      </td>
                      <td className={`py-1 px-2.5 font-semibold whitespace-nowrap ${PROTOCOL_TEXT_CLASS[pkt.protocol]}`}>
                        {pkt.protocol}
                      </td>
                      <td className="py-1 px-2.5 tabular-nums text-right text-slate-600 dark:text-zinc-400">
                        {pkt.length}
                      </td>
                      <td className="py-1 px-2.5 font-sans text-slate-700 dark:text-zinc-300 truncate max-w-md">
                        {pkt.anomaly && (
                          <span className="mr-1.5 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-400">
                            [{ANOMALY_LABEL[pkt.anomaly]}]
                          </span>
                        )}
                        {pkt.info}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {/* Bottom 2-Pane Dissector + Hex/Stream Inspector */}
      {selectedPacket && (
        <section className="min-h-0 h-full grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[minmax(0,1fr)] gap-2 overflow-hidden">
          {/* Protocol Header Dissector Tree */}
          <div className="lg:col-span-6 h-[220px] lg:h-full min-h-0 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg overflow-hidden flex flex-col">
            <div className="shrink-0 px-3 py-1.5 border-b border-slate-200 dark:border-neutral-800 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-slate-900 dark:text-white leading-tight truncate">
                  Protocol Dissector · Frame #{selectedPacket.id}
                </div>
                <div className="text-[10px] font-mono text-slate-500 dark:text-zinc-400 truncate">
                  {selectedPacket.sourceIp}
                  {selectedPacket.sourcePort !== null ? `:${selectedPacket.sourcePort}` : ''} →{' '}
                  {selectedPacket.destinationIp}
                  {selectedPacket.destinationPort !== null ? `:${selectedPacket.destinationPort}` : ''} ·{' '}
                  {selectedPacket.length} B
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    setFollowedStreamKey((curr) =>
                      curr === selectedPacket.streamKey ? null : selectedPacket.streamKey
                    )
                  }
                  className={`px-2 py-0.5 text-[10px] font-medium rounded border inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                    followedStreamKey === selectedPacket.streamKey
                      ? 'border-cyan-500 bg-cyan-500/15 text-cyan-800 dark:text-cyan-300'
                      : 'border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                  }`}
                >
                  <GitBranch className="w-3 h-3" />
                  {followedStreamKey === selectedPacket.streamKey ? 'Unfollow' : 'Follow Stream'}
                </button>

                {srcNodeId && (
                  <button
                    type="button"
                    onClick={() => onInspectNode(srcNodeId)}
                    className="px-1.5 py-0.5 text-[10px] font-medium rounded border border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                  >
                    Src
                    <ArrowUpRight className="w-2.5 h-2.5" />
                  </button>
                )}

                {dstNodeId && dstNodeId !== srcNodeId && (
                  <button
                    type="button"
                    onClick={() => onInspectNode(dstNodeId)}
                    className="px-1.5 py-0.5 text-[10px] font-medium rounded border border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 inline-flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                  >
                    Dst
                    <ArrowUpRight className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1 text-[11px]">
              {selectedPacket.layers.map((layer) => {
                const isOpen = Boolean(expandedLayers[layer.id]);
                const layerHighlighted =
                  highlightRange !== null &&
                  highlightRange[0] === layer.offsetStart &&
                  highlightRange[1] === layer.offsetEnd;

                return (
                  <div
                    key={layer.id}
                    className="border border-slate-200 dark:border-neutral-800 rounded-md overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        toggleLayer(layer.id);
                        setHighlightRange([layer.offsetStart, layer.offsetEnd]);
                      }}
                      className={`w-full px-2.5 py-1 flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                        layerHighlighted
                          ? 'bg-cyan-500/10 text-cyan-900 dark:text-cyan-200'
                          : 'bg-slate-50 dark:bg-neutral-900/70 hover:bg-slate-100 dark:hover:bg-neutral-900 text-slate-900 dark:text-zinc-100'
                      }`}
                    >
                      <div className="flex items-center gap-1 min-w-0">
                        {isOpen ? (
                          <ChevronDown className="w-3 h-3 shrink-0 text-slate-400" />
                        ) : (
                          <ChevronRight className="w-3 h-3 shrink-0 text-slate-400" />
                        )}
                        <span className="font-semibold truncate">{layer.name}</span>
                      </div>
                      <span className="text-[10px] font-mono text-slate-500 dark:text-zinc-400 truncate max-w-[50%]">
                        {layer.summary}
                      </span>
                    </button>

                    {isOpen && (
                      <div className="divide-y divide-slate-100 dark:divide-neutral-900 bg-white dark:bg-neutral-950">
                        {layer.fields.map((field) => {
                          const fieldActive =
                            highlightRange !== null &&
                            highlightRange[0] === field.offsetStart &&
                            highlightRange[1] === field.offsetEnd;
                          return (
                            <button
                              key={`${layer.id}-${field.label}`}
                              type="button"
                              onClick={() => setHighlightRange([field.offsetStart, field.offsetEnd])}
                              className={`w-full px-3 py-1 flex items-center justify-between gap-3 text-left font-mono transition-colors cursor-pointer ${
                                fieldActive
                                  ? 'bg-cyan-500/15 text-cyan-900 dark:text-cyan-200'
                                  : 'hover:bg-slate-50 dark:hover:bg-neutral-900/50'
                              }`}
                            >
                              <span className="font-sans text-slate-600 dark:text-zinc-400">
                                {field.label}
                              </span>
                              <span className="text-slate-900 dark:text-zinc-100 text-right truncate">
                                {field.value}
                                <span className="ml-1.5 text-[10px] text-slate-400 dark:text-zinc-500">
                                  [{field.offsetStart}..{Math.max(field.offsetStart, field.offsetEnd - 1)}]
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Hex & ASCII Dump + Stream Transcript */}
          <div className="lg:col-span-6 h-[220px] lg:h-full min-h-0 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg overflow-hidden flex flex-col">
            <div className="shrink-0 px-3 py-1.5 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setPayloadTab('hex')}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    payloadTab === 'hex'
                      ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                  }`}
                >
                  Hex &amp; ASCII ({selectedPacket.length} B)
                </button>
                <button
                  type="button"
                  onClick={() => setPayloadTab('stream')}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                    payloadTab === 'stream'
                      ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100'
                  }`}
                >
                  Stream Transcript ({streamPackets.length})
                </button>
              </div>

              {highlightRange && payloadTab === 'hex' && (
                <button
                  type="button"
                  onClick={() => setHighlightRange(null)}
                  className="text-[10px] font-mono text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  Bytes {highlightRange[0]}–{Math.max(highlightRange[0], highlightRange[1] - 1)} (clear)
                </button>
              )}
            </div>

            {payloadTab === 'hex' ? (
              <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto p-2 font-mono text-[11px] leading-4">
                {hexLines.map((line) => (
                  <div key={line.offset} className="flex items-start gap-2.5 whitespace-nowrap">
                    <span className="w-9 shrink-0 text-slate-400 dark:text-zinc-500 tabular-nums select-none">
                      {line.offset.toString(16).padStart(4, '0')}
                    </span>

                    <div className="flex gap-x-1 min-w-[248px]">
                      {line.hexCells.map((cell, idx) => {
                        const inRange =
                          highlightRange !== null &&
                          cell.byteIdx >= highlightRange[0] &&
                          cell.byteIdx < highlightRange[1];
                        return (
                          <button
                            key={cell.byteIdx}
                            type="button"
                            onClick={() => setHighlightRange([cell.byteIdx, cell.byteIdx + 1])}
                            className={`px-0.5 rounded cursor-pointer ${idx === 7 ? 'mr-1' : ''} ${
                              inRange
                                ? 'bg-cyan-500/25 text-cyan-900 dark:text-cyan-200 font-semibold'
                                : 'text-slate-800 dark:text-zinc-200 hover:bg-slate-100 dark:hover:bg-neutral-800'
                            }`}
                          >
                            {cell.hex}
                          </button>
                        );
                      })}
                    </div>

                    <div className="pl-2 border-l border-slate-200 dark:border-neutral-800 text-slate-600 dark:text-zinc-400 tracking-tight select-text">
                      {line.asciiCells.map((cell) => {
                        const inRange =
                          highlightRange !== null &&
                          cell.byteIdx >= highlightRange[0] &&
                          cell.byteIdx < highlightRange[1];
                        return (
                          <span
                            key={cell.byteIdx}
                            className={
                              inRange
                                ? 'bg-cyan-500/25 text-cyan-900 dark:text-cyan-200 font-semibold rounded-xs'
                                : undefined
                            }
                          >
                            {cell.ch}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5 font-mono text-[11px]">
                {streamPackets.map((sp) => (
                  <button
                    key={sp.id}
                    type="button"
                    onClick={() => setSelectedPacketId(sp.id)}
                    className={`w-full text-left p-2 rounded-md border transition-colors cursor-pointer ${
                      sp.id === selectedPacket.id
                        ? 'border-cyan-500 bg-cyan-500/10'
                        : 'border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900/60 hover:bg-slate-100 dark:hover:bg-neutral-900'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-zinc-400">
                      <span className="truncate">
                        #{sp.id} · {sp.sourceHost} ({sp.sourceIp}:{sp.sourcePort ?? '-'}) → {sp.destinationHost} (
                        {sp.destinationIp}:{sp.destinationPort ?? '-'})
                      </span>
                      <span className={`shrink-0 ${PROTOCOL_TEXT_CLASS[sp.protocol]}`}>{sp.protocol}</span>
                    </div>
                    <div className="mt-0.5 text-slate-900 dark:text-zinc-100 break-words">
                      {sp.payloadPreview || sp.info}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
      </div>
    </div>
  );
}
