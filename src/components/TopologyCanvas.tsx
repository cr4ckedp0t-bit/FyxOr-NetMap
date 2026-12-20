import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  HelpCircle,
  Link2,
  Maximize2,
  Moon,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  XCircle,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  LayoutMode,
  NetworkLink,
  NetworkNode,
  NodeStatus,
  TopologyMap,
} from '../types/network';
import { DeviceIcon, OS_LABELS, ROLE_CHIP_STYLES, ROLE_LABELS, STATUS_META } from './DeviceIcon';
import { MapSelectorDropdown } from './MapSelectorDropdown';
import { PWAInstallButton } from './PWAInstallButton';

interface TopologyCanvasProps {
  map: TopologyMap;
  maps: TopologyMap[];
  selectedNodeId: string | null;
  selectedLinkId: string | null;
  tracedPathNodeIds: string[];
  tracedPathLinkIds: string[];
  isDark: boolean;
  onToggleTheme: () => void;
  onSelectMap: (mapId: string) => void;
  onCreateNewMap: () => void;
  onDeleteMap: (mapId: string) => void;
  onSelectNode: (nodeId: string | null) => void;
  onSelectLink: (linkId: string | null) => void;
  onMoveNode: (nodeId: string, x: number, y: number) => void;
  onAddLink: (sourceId: string, targetId: string) => void;
  onChangeLayout: (mode: LayoutMode) => void;
  onOpenAddHost: () => void;
  onJumpToDiscover: () => void;
  onJumpToImport: () => void;
  onClearTrace: () => void;
}

function StatusGlyph({ status }: { status: NodeStatus }) {
  if (status === 'up') return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  if (status === 'degraded') return <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />;
  if (status === 'down') return <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />;
  return <HelpCircle className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400 shrink-0" />;
}

export function TopologyCanvas({
  map,
  maps,
  selectedNodeId,
  selectedLinkId,
  tracedPathNodeIds,
  tracedPathLinkIds,
  isDark,
  onToggleTheme,
  onSelectMap,
  onCreateNewMap,
  onDeleteMap,
  onSelectNode,
  onSelectLink,
  onMoveNode,
  onAddLink,
  onChangeLayout,
  onOpenAddHost,
  onJumpToDiscover,
  onJumpToImport,
  onClearTrace,
}: TopologyCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [searchQuery, setSearchQuery] = useState('');
  const [showSubnets, setShowSubnets] = useState(true);
  const [showLinkLabels, setShowLinkLabels] = useState(true);
  const [connectMode, setConnectMode] = useState(false);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);

  const [dragState, setDragState] = useState<
    | { type: 'pan'; startX: number; startY: number; origPanX: number; origPanY: number }
    | { type: 'node'; nodeId: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);

  const nodeMap = useMemo(() => new Map(map.nodes.map((n) => [n.id, n])), [map.nodes]);
  const tracedNodeSet = useMemo(() => new Set(tracedPathNodeIds), [tracedPathNodeIds]);
  const tracedLinkSet = useMemo(() => new Set(tracedPathLinkIds), [tracedPathLinkIds]);
  const pendingDragRafRef = useRef<number | null>(null);
  const pendingDragPayloadRef = useRef<{ type: 'pan'; x: number; y: number } | { type: 'node'; nodeId: string; x: number; y: number } | null>(null);

  useEffect(() => {
    return () => {
      if (pendingDragRafRef.current !== null) {
        cancelAnimationFrame(pendingDragRafRef.current);
      }
    };
  }, []);

  const matchingNodeIds = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return null;
    const matched = new Set<string>();
    for (const n of map.nodes) {
      const portMatch = n.services.some(
        (s) => String(s.port) === q || s.service.toLowerCase().includes(q)
      );
      if (
        n.hostname.toLowerCase().includes(q) ||
        n.ip.toLowerCase().includes(q) ||
        n.subnet.toLowerCase().includes(q) ||
        (n.osVersion ?? '').toLowerCase().includes(q) ||
        n.role.toLowerCase().includes(q) ||
        n.status.toLowerCase() === q ||
        portMatch
      ) {
        matched.add(n.id);
      }
    }
    return matched;
  }, [map.nodes, searchQuery]);

  const subnetZones = useMemo(() => {
    if (!showSubnets) return [];
    const groups = new Map<string, NetworkNode[]>();
    for (const n of map.nodes) {
      if (!n.subnet || n.subnet === 'External') continue;
      const arr = groups.get(n.subnet) ?? [];
      arr.push(n);
      groups.set(n.subnet, arr);
    }
    return Array.from(groups.entries())
      .filter(([, group]) => group.length >= 2)
      .map(([subnet, group]) => {
        const minX = Math.min(...group.map((n) => n.x)) - 104;
        const maxX = Math.max(...group.map((n) => n.x)) + 104;
        const minY = Math.min(...group.map((n) => n.y)) - 58;
        const maxY = Math.max(...group.map((n) => n.y)) + 58;
        return {
          subnet,
          count: group.length,
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
        };
      });
  }, [map.nodes, showSubnets]);

  const handleFitView = useCallback(() => {
    if (map.nodes.length === 0 || !containerRef.current) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const rect = containerRef.current.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const minX = Math.min(...map.nodes.map((n) => n.x)) - 140;
    const maxX = Math.max(...map.nodes.map((n) => n.x)) + 140;
    const minY = Math.min(...map.nodes.map((n) => n.y)) - 95;
    const maxY = Math.max(...map.nodes.map((n) => n.y)) + 95;

    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(200, maxY - minY);
    const nextZoom = Math.min(1.15, Math.max(0.38, Math.min(rect.width / contentW, rect.height / contentH) * 0.9));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    setZoom(nextZoom);
    setPan({
      x: rect.width / 2 - cx * nextZoom,
      y: rect.height / 2 - cy * nextZoom,
    });
  }, [map.nodes]);

  useEffect(() => {
    const id = requestAnimationFrame(() => handleFitView());
    return () => cancelAnimationFrame(id);
    // Fit view when switching active map or layout mode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map.id, map.layoutMode]);

  const handlePointerDownCanvas = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (connectMode) {
      setConnectSourceId(null);
      return;
    }
    onSelectNode(null);
    onSelectLink(null);
    setDragState({
      type: 'pan',
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    });
  };

  const handlePointerDownNode = (e: React.PointerEvent<HTMLDivElement>, node: NetworkNode) => {
    e.stopPropagation();
    if (connectMode) {
      if (!connectSourceId) {
        setConnectSourceId(node.id);
      } else if (connectSourceId !== node.id) {
        onAddLink(connectSourceId, node.id);
        setConnectSourceId(null);
        setConnectMode(false);
      } else {
        setConnectSourceId(null);
      }
      return;
    }
    onSelectLink(null);
    onSelectNode(node.id);
    setDragState({
      type: 'node',
      nodeId: node.id,
      startX: e.clientX,
      startY: e.clientY,
      origX: node.x,
      origY: node.y,
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragState) return;
    if (dragState.type === 'pan') {
      pendingDragPayloadRef.current = {
        type: 'pan',
        x: dragState.origPanX + (e.clientX - dragState.startX),
        y: dragState.origPanY + (e.clientY - dragState.startY),
      };
    } else if (dragState.type === 'node') {
      const dx = (e.clientX - dragState.startX) / zoom;
      const dy = (e.clientY - dragState.startY) / zoom;
      pendingDragPayloadRef.current = {
        type: 'node',
        nodeId: dragState.nodeId,
        x: Math.round(dragState.origX + dx),
        y: Math.round(dragState.origY + dy),
      };
    }
    if (pendingDragRafRef.current === null) {
      pendingDragRafRef.current = requestAnimationFrame(() => {
        pendingDragRafRef.current = null;
        const payload = pendingDragPayloadRef.current;
        if (!payload) return;
        if (payload.type === 'pan') {
          setPan({ x: payload.x, y: payload.y });
        } else {
          onMoveNode(payload.nodeId, payload.x, payload.y);
        }
      });
    }
  };

  const handlePointerUp = () => {
    if (pendingDragRafRef.current !== null) {
      cancelAnimationFrame(pendingDragRafRef.current);
      pendingDragRafRef.current = null;
      const payload = pendingDragPayloadRef.current;
      if (payload) {
        if (payload.type === 'pan') {
          setPan({ x: payload.x, y: payload.y });
        } else {
          onMoveNode(payload.nodeId, payload.x, payload.y);
        }
      }
    }
    pendingDragPayloadRef.current = null;
    setDragState(null);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const delta = e.deltaY < 0 ? 1.08 : 0.92;
    const nextZoom = Math.min(2, Math.max(0.35, zoom * delta));
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const scale = nextZoom / zoom;
    setPan({
      x: mx - (mx - pan.x) * scale,
      y: my - (my - pan.y) * scale,
    });
    setZoom(nextZoom);
  };

  const getLinkStroke = (link: NetworkLink, isSelected: boolean, isTraced: boolean) => {
    if (isTraced) return '#22d3ee';
    if (isSelected) return '#f8fafc';
    switch (link.type) {
      case 'fiber':
        return isDark ? '#22d3ee' : '#0891b2';
      case 'trunk':
        return isDark ? '#fbbf24' : '#d97706';
      case 'tunnel':
        return isDark ? '#a78bfa' : '#7c3aed';
      case 'wireless':
        return isDark ? '#34d399' : '#059669';
      default:
        return isDark ? '#60a5fa' : '#475569';
    }
  };

  const upCount = map.nodes.filter((n) => n.status === 'up').length;
  const issueCount = map.nodes.filter((n) => n.status === 'degraded' || n.status === 'down').length;

  return (
    <div className="flex-1 flex flex-col min-w-0 min-h-0">
      {/* Workspace Toolbar */}
      <div className="shrink-0 border-b border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5">
            <MapSelectorDropdown
              activeMap={map}
              maps={maps}
              onSelectMap={onSelectMap}
              onCreateNewMap={onCreateNewMap}
              onDeleteMap={onDeleteMap}
            />
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 dark:text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter IP, host, port, OS..."
              aria-label="Filter topology nodes"
              className="h-9 w-52 pl-8 pr-3 text-sm rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
          </div>

          <div className="hidden xl:flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400 tabular-nums pl-1">
            <span>{map.nodes.length} chips</span>
            <span aria-hidden="true">·</span>
            <span>{map.links.length} traces</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-700 dark:text-emerald-400">{upCount} up</span>
            {issueCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-amber-700 dark:text-amber-400">{issueCount} attention</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 p-0.5">
            {(
              [
                { id: 'hierarchical', label: 'Hierarchy' },
                { id: 'force', label: 'Force' },
                { id: 'radial', label: 'Radial' },
                { id: 'subnet_grid', label: 'Subnets' },
              ] as Array<{ id: LayoutMode; label: string }>
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => onChangeLayout(mode.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  map.layoutMode === mode.id
                    ? 'bg-white dark:bg-neutral-800 text-slate-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onChangeLayout(map.layoutMode)}
            title="Re-run auto-layout"
            className="h-9 px-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Layout
          </button>

          <button
            type="button"
            onClick={() => {
              setConnectMode((prev) => !prev);
              setConnectSourceId(null);
            }}
            className={`h-9 px-3 text-xs font-medium rounded-lg border flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              connectMode
                ? 'border-cyan-500 bg-cyan-50 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300'
                : 'border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            {connectMode ? (connectSourceId ? 'Select Target' : 'Select Source') : 'Connect'}
          </button>

          <button
            type="button"
            onClick={onOpenAddHost}
            className="h-9 px-3 text-xs font-medium rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Host
          </button>

          <button
            type="button"
            onClick={() => setShowSubnets((s) => !s)}
            title="Toggle subnet boundaries"
            className={`h-9 px-2.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer ${
              showSubnets
                ? 'border-slate-300 dark:border-neutral-700 bg-slate-100 dark:bg-neutral-800 text-slate-900 dark:text-zinc-100'
                : 'border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-500 dark:text-zinc-400'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Zones
          </button>

          <PWAInstallButton />

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to black mode'}
            className="h-9 w-9 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 flex items-center justify-center shrink-0 cursor-pointer"
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Main Black Silicon Canvas */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDownCanvas}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onWheel={handleWheel}
        className="relative flex-1 overflow-hidden bg-slate-50 dark:bg-black select-none cursor-grab active:cursor-grabbing"
        style={{
          backgroundImage: isDark
            ? 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)'
            : 'radial-gradient(rgba(15,23,42,0.10) 1px, transparent 1px)',
          backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
      >
        {map.nodes.length === 0 ? (
          <div className="absolute inset-0 flex items-center justify-center p-6 pointer-events-none">
            <div className="max-w-md w-full bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-8 text-center pointer-events-auto">
              <Compass className="w-8 h-8 text-cyan-500 mx-auto mb-3" />
              <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                No hosts mapped yet
              </h2>
              <p className="mt-2 text-sm text-slate-600 dark:text-zinc-400">
                Place hosts manually, sweep a CIDR subnet or live public domain, or paste Nmap XML and traceroute output to generate a topology.
              </p>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={onOpenAddHost}
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-cyan-500 text-black hover:bg-cyan-400 cursor-pointer whitespace-nowrap"
                >
                  Add First Host
                </button>
                <button
                  type="button"
                  onClick={onJumpToDiscover}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 cursor-pointer whitespace-nowrap"
                >
                  Discover Network
                </button>
                <button
                  type="button"
                  onClick={onJumpToImport}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 cursor-pointer whitespace-nowrap"
                >
                  Import Nmap / Trace
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div
            className="absolute inset-0 origin-top-left"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            }}
          >
            {/* Subnet Boundary Zones */}
            {subnetZones.map((zone) => (
              <div
                key={zone.subnet}
                className="absolute rounded-xl border border-dashed border-slate-300 dark:border-neutral-800 bg-slate-200/20 dark:bg-white/[0.018] pointer-events-none"
                style={{
                  left: zone.x,
                  top: zone.y,
                  width: zone.width,
                  height: zone.height,
                }}
              >
                <div className="px-3 py-1.5 flex items-center gap-2 text-[11px] font-mono text-slate-500 dark:text-zinc-400">
                  <span className="font-medium text-slate-700 dark:text-zinc-200">{zone.subnet}</span>
                  <span aria-hidden="true">·</span>
                  <span>{zone.count} chips</span>
                </div>
              </div>
            ))}

            {/* Traces SVG Layer */}
            <svg
              className="overflow-visible absolute top-0 left-0 w-1 h-1 pointer-events-none"
              aria-hidden="true"
            >
              {map.links.map((link) => {
                const source = nodeMap.get(link.source);
                const target = nodeMap.get(link.target);
                if (!source || !target) return null;
                const isSelected = selectedLinkId === link.id;
                const isTraced = tracedLinkSet.has(link.id);
                const dimmed =
                  (matchingNodeIds !== null &&
                    !matchingNodeIds.has(source.id) &&
                    !matchingNodeIds.has(target.id)) ||
                  (tracedLinkSet.size > 0 && !isTraced);

                const stroke = getLinkStroke(link, isSelected, isTraced);
                const dash =
                  link.type === 'tunnel'
                    ? '7 5'
                    : link.type === 'wireless'
                      ? '2 4'
                      : undefined;
                const strokeWidth = isTraced ? 3 : isSelected ? 2.8 : link.type === 'trunk' ? 2.4 : 1.75;
                const midX = (source.x + target.x) / 2;
                const midY = (source.y + target.y) / 2;

                return (
                  <g key={link.id} style={{ opacity: dimmed ? 0.18 : 1 }}>
                    <line
                      x1={source.x}
                      y1={source.y}
                      x2={target.x}
                      y2={target.y}
                      stroke="transparent"
                      strokeWidth={14}
                      className="pointer-events-auto cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectNode(null);
                        onSelectLink(link.id);
                      }}
                    />
                    <line
                      x1={source.x}
                      y1={source.y}
                      x2={target.x}
                      y2={target.y}
                      stroke={stroke}
                      strokeWidth={strokeWidth}
                      strokeDasharray={dash}
                      strokeLinecap="round"
                    />
                    {showLinkLabels && (link.bandwidth || link.label || link.latencyMs !== undefined) && (
                      <g transform={`translate(${midX}, ${midY})`}>
                        <rect
                          x={-26}
                          y={-9}
                          width={52}
                          height={18}
                          rx={4}
                          fill={isDark ? '#050507' : '#f8fafc'}
                          stroke={isDark ? '#27272a' : '#e2e8f0'}
                          strokeWidth={1}
                        />
                        <text
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill={isDark ? '#a1a1aa' : '#475569'}
                          fontSize={9.5}
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {link.label || link.bandwidth || `${link.latencyMs}ms`}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </svg>

            {/* Multicolor Chip Nodes Layer */}
            {map.nodes.map((node) => {
              const isSelected = selectedNodeId === node.id;
              const isConnectSource = connectSourceId === node.id;
              const isTraced = tracedNodeSet.has(node.id);
              const dimmed =
                (matchingNodeIds !== null && !matchingNodeIds.has(node.id)) ||
                (tracedNodeSet.size > 0 && !isTraced);
              const statusMeta = STATUS_META[node.status];
              const chipStyle = ROLE_CHIP_STYLES[node.role];
              const openPortCount = node.services.filter((s) => s.state === 'open').length;

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  onPointerDown={(e) => handlePointerDownNode(e, node)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectNode(node.id);
                    }
                  }}
                  style={{
                    left: node.x,
                    top: node.y,
                    transform: 'translate(-50%, -50%)',
                    opacity: dimmed ? 0.25 : 1,
                  }}
                  className={`group absolute w-48 rounded-lg border bg-white dark:bg-neutral-950 px-3 py-2.5 text-left transition-shadow cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                    isConnectSource
                      ? 'border-cyan-400 ring-2 ring-cyan-500/40'
                      : isSelected || isTraced
                        ? 'border-white ring-2 ring-cyan-400/50 dark:border-cyan-400'
                        : node.status === 'down'
                          ? statusMeta.borderClass
                          : `${chipStyle.borderClass} hover:border-slate-400 dark:hover:border-zinc-500`
                  }`}
                >
                  {/* Top & Bottom Microchip Pins (single CSS gradient bar each to minimize DOM nodes) */}
                  <div
                    className="pointer-events-none absolute -top-1 left-5 right-5 h-1 opacity-75"
                    style={{
                      backgroundImage: `linear-gradient(to right, ${chipStyle.pinHex} 6px, transparent 6px)`,
                      backgroundSize: '36px 100%',
                    }}
                    aria-hidden="true"
                  />
                  <div
                    className="pointer-events-none absolute -bottom-1 left-5 right-5 h-1 opacity-75"
                    style={{
                      backgroundImage: `linear-gradient(to right, ${chipStyle.pinHex} 6px, transparent 6px)`,
                      backgroundSize: '36px 100%',
                    }}
                    aria-hidden="true"
                  />

                  <div className="flex items-start gap-2.5">
                    <div
                      className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 mt-0.5 ${chipStyle.socketClass}`}
                    >
                      <DeviceIcon role={node.role} className="w-3.5 h-3.5" />
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {node.hostname}
                        </span>
                        <StatusGlyph status={node.status} />
                      </div>

                      <div className="mt-0.5 font-mono text-[11px] text-slate-600 dark:text-zinc-300 tabular-nums truncate">
                        {node.ip}
                      </div>

                      <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-zinc-400 truncate">
                        <span style={{ color: isDark ? chipStyle.accentHex : undefined }}>
                          {ROLE_LABELS[node.role]}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{OS_LABELS[node.os]}</span>
                        {openPortCount > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">{openPortCount}p</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Active Trace Banner */}
        {tracedPathNodeIds.length > 0 && (
          <div className="absolute top-4 left-4 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-3.5 py-2 flex items-center gap-3 text-xs">
            <span className="font-medium text-slate-900 dark:text-zinc-100">
              Path Trace ({tracedPathNodeIds.length} hops)
            </span>
            <button
              type="button"
              onClick={onClearTrace}
              className="text-cyan-600 dark:text-cyan-400 hover:underline font-medium cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}

        {/* Bottom-Left Canvas Controls */}
        <div className="absolute bottom-4 left-4 flex items-center gap-1.5 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg p-1">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2, z + 0.12))}
            aria-label="Zoom in"
            className="w-8 h-8 rounded flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <span className="px-1.5 text-xs font-mono tabular-nums text-slate-600 dark:text-zinc-300">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.35, z - 0.12))}
            aria-label="Zoom out"
            className="w-8 h-8 rounded flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <div className="w-px h-5 bg-slate-200 dark:bg-neutral-800" />
          <button
            type="button"
            onClick={handleFitView}
            title="Fit topology to viewport"
            className="h-8 px-2.5 rounded text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 flex items-center gap-1 cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Fit
          </button>
          <button
            type="button"
            onClick={() => setShowLinkLabels((v) => !v)}
            className={`h-8 px-2.5 rounded text-xs font-medium cursor-pointer ${
              showLinkLabels
                ? 'bg-slate-100 dark:bg-neutral-800 text-slate-900 dark:text-white'
                : 'text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-neutral-900'
            }`}
          >
            Link Info
          </button>
        </div>

        {/* Bottom-Right Trace Legend */}
        <div className="hidden md:flex absolute bottom-4 right-4 items-center gap-4 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-3.5 py-2 text-[11px] text-slate-600 dark:text-zinc-400">
          <span className="flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-cyan-400 inline-block" /> Fiber
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-blue-400 inline-block" /> Ethernet
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-amber-400 inline-block" /> Trunk
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-4 border-t-2 border-dashed border-violet-400 inline-block" /> Tunnel
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-4 border-t-2 border-dotted border-emerald-400 inline-block" /> Wireless
          </span>
        </div>
      </div>
    </div>
  );
}
