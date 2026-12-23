import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  HelpCircle,
  Layers,
  Link2,
  Map as MapIcon,
  Maximize2,
  Moon,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  X,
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
  presentationStyle?: PresentationStyle;
  onChangePresentationStyle?: (style: PresentationStyle) => void;
  onOpen3DLayerStack?: () => void;
  kioskMode?: boolean;
}

function StatusGlyph({ status }: { status: NodeStatus }) {
  if (status === 'up') return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  if (status === 'degraded') return <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />;
  if (status === 'down') return <XCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />;
  return <HelpCircle className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400 shrink-0" />;
}

export type PresentationStyle = 'circuit' | 'blueprint';

interface OrthogonalRoute {
  d: string;
  labelX: number;
  labelY: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

function buildRoundedOrthoPath(points: Array<{ x: number; y: number }>, radius = 8): string {
  if (points.length < 2) return '';
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];

    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;

    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);

    if (len1 < 1 || len2 < 1) {
      d += ` L ${curr.x} ${curr.y}`;
      continue;
    }

    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (v1x / len1) * r;
    const p1y = curr.y - (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;

    d += ` L ${p1x} ${p1y} Q ${curr.x} ${curr.y} ${p2x} ${p2y}`;
  }
  const last = points[points.length - 1];
  d += ` L ${last.x} ${last.y}`;
  return d;
}

function computeOrthogonalRoute(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  linkIndex: number
): OrthogonalRoute {
  const halfW = 98;
  const halfH = 40;
  const dx = tx - sx;
  const dy = ty - sy;
  const stagger = ((linkIndex % 5) - 2) * 10;

  if (Math.abs(dy) >= Math.abs(dx) * 0.6) {
    const dirY = dy >= 0 ? 1 : -1;
    const startY = Math.abs(dy) > halfH * 2.2 ? sy + dirY * halfH : sy;
    const endY = Math.abs(dy) > halfH * 2.2 ? ty - dirY * halfH : ty;
    const minY = Math.min(startY, endY);
    const maxY = Math.max(startY, endY);
    const midY =
      maxY - minY > 36
        ? Math.max(minY + 14, Math.min(maxY - 14, (startY + endY) / 2 + stagger))
        : (startY + endY) / 2;

    const pts =
      Math.abs(dx) < 2
        ? [
            { x: sx, y: startY },
            { x: tx, y: endY },
          ]
        : [
            { x: sx, y: startY },
            { x: sx, y: midY },
            { x: tx, y: midY },
            { x: tx, y: endY },
          ];

    return {
      d: buildRoundedOrthoPath(pts),
      labelX: (sx + tx) / 2,
      labelY: midY,
      startX: sx,
      startY,
      endX: tx,
      endY,
    };
  }

  const dirX = dx >= 0 ? 1 : -1;
  const startX = Math.abs(dx) > halfW * 2.1 ? sx + dirX * halfW : sx;
  const endX = Math.abs(dx) > halfW * 2.1 ? tx - dirX * halfW : tx;
  const minX = Math.min(startX, endX);
  const maxX = Math.max(startX, endX);
  const midX =
    maxX - minX > 36
      ? Math.max(minX + 14, Math.min(maxX - 14, (startX + endX) / 2 + stagger))
      : (startX + endX) / 2;

  const pts =
    Math.abs(dy) < 2
      ? [
          { x: startX, y: sy },
          { x: endX, y: ty },
        ]
      : [
          { x: startX, y: sy },
          { x: midX, y: sy },
          { x: midX, y: ty },
          { x: endX, y: ty },
        ];

  return {
    d: buildRoundedOrthoPath(pts),
    labelX: midX,
    labelY: (sy + ty) / 2,
    startX,
    startY: sy,
    endX,
    endY: ty,
  };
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
  presentationStyle: controlledPresentationStyle,
  onChangePresentationStyle,
  onOpen3DLayerStack,
  kioskMode = false,
}: TopologyCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [searchQuery, setSearchQuery] = useState('');
  const [showSubnets, setShowSubnets] = useState(true);
  const [showLinkLabels, setShowLinkLabels] = useState(true);
  const [internalPresentationStyle, setInternalPresentationStyle] = useState<PresentationStyle>('blueprint');
  const presentationStyle = controlledPresentationStyle ?? internalPresentationStyle;
  const setPresentationStyle = useCallback(
    (next: PresentationStyle) => {
      setInternalPresentationStyle(next);
      onChangePresentationStyle?.(next);
    },
    [onChangePresentationStyle]
  );
  const [connectMode, setConnectMode] = useState(false);
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [focusedSubnet, setFocusedSubnet] = useState<string | null>(null);
  const [collapsedSubnets, setCollapsedSubnets] = useState<string[]>([]);
  const [showMinimap, setShowMinimap] = useState(true);
  const [viewportSize, setViewportSize] = useState({ width: 1200, height: 720 });
  const minimapDraggingRef = useRef(false);

  const isBlueprint = presentationStyle === 'blueprint';
  const isDenseMap = map.nodes.length >= 25;

  const [dragState, setDragState] = useState<
    | { type: 'pan'; startX: number; startY: number; origPanX: number; origPanY: number }
    | { type: 'node'; nodeId: string; startX: number; startY: number; origX: number; origY: number }
    | null
  >(null);

  const nodeMap = useMemo(() => new Map(map.nodes.map((n) => [n.id, n])), [map.nodes]);
  const tracedNodeSet = useMemo(() => new Set(tracedPathNodeIds), [tracedPathNodeIds]);
  const tracedLinkSet = useMemo(() => new Set(tracedPathLinkIds), [tracedPathLinkIds]);
  const collapsedSubnetSet = useMemo(() => new Set(collapsedSubnets), [collapsedSubnets]);
  const adjacencyMap = useMemo(() => {
    const adj = new Map<string, Set<string>>();
    for (const l of map.links) {
      let a = adj.get(l.source);
      if (!a) {
        a = new Set<string>();
        adj.set(l.source, a);
      }
      a.add(l.target);
      let b = adj.get(l.target);
      if (!b) {
        b = new Set<string>();
        adj.set(l.target, b);
      }
      b.add(l.source);
    }
    return adj;
  }, [map.links]);
  const pendingDragRafRef = useRef<number | null>(null);
  const pendingDragPayloadRef = useRef<{ type: 'pan'; x: number; y: number } | { type: 'node'; nodeId: string; x: number; y: number } | null>(null);

  useEffect(() => {
    setFocusedSubnet(null);
    setCollapsedSubnets([]);
    setHoveredNodeId(null);
  }, [map.id]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setViewportSize({ width: r.width, height: r.height });
      }
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  const subnetSummaries = useMemo(() => {
    const groups = new Map<string, NetworkNode[]>();
    for (const n of map.nodes) {
      if (!n.subnet || n.subnet === 'External') continue;
      const arr = groups.get(n.subnet) ?? [];
      arr.push(n);
      groups.set(n.subnet, arr);
    }
    return Array.from(groups.entries())
      .filter(([, group]) => group.length >= 2)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([subnet, group]) => {
        const minX = Math.min(...group.map((n) => n.x)) - 104;
        const maxX = Math.max(...group.map((n) => n.x)) + 104;
        const minY = Math.min(...group.map((n) => n.y)) - 58;
        const maxY = Math.max(...group.map((n) => n.y)) + 58;
        const cx = group.reduce((s, n) => s + n.x, 0) / group.length;
        const cy = group.reduce((s, n) => s + n.y, 0) / group.length;
        const rawVlan = group.find((n) => n.vlan)?.vlan ?? '';
        const parenMatch = rawVlan.match(/\(([^)]+)\)/);
        const shortLabel = parenMatch ? parenMatch[1] : rawVlan || subnet.replace(/\/\d+$/, '');
        let up = 0;
        let degraded = 0;
        let down = 0;
        for (const n of group) {
          if (n.status === 'down') down++;
          else if (n.status === 'degraded') degraded++;
          else if (n.status === 'up') up++;
        }
        return {
          subnet,
          vlan: rawVlan,
          shortLabel,
          nodes: group,
          count: group.length,
          up,
          degraded,
          down,
          cx: Math.round(cx),
          cy: Math.round(cy),
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
        };
      });
  }, [map.nodes]);

  const subnetZones = useMemo(() => {
    if (!showSubnets) return [];
    return subnetSummaries.filter((z) => !collapsedSubnetSet.has(z.subnet));
  }, [subnetSummaries, showSubnets, collapsedSubnetSet]);

  const collapsedClusterCards = useMemo(
    () => subnetSummaries.filter((z) => collapsedSubnetSet.has(z.subnet)),
    [subnetSummaries, collapsedSubnetSet]
  );

  const visibleNodes = useMemo(
    () => map.nodes.filter((n) => !collapsedSubnetSet.has(n.subnet)),
    [map.nodes, collapsedSubnetSet]
  );

  // Build visible edges: normal links between expanded nodes + aggregated trunk links touching collapsed clusters
  const renderLinks = useMemo(() => {
    if (collapsedSubnetSet.size === 0) {
      return map.links
        .map((link) => {
          const s = nodeMap.get(link.source);
          const t = nodeMap.get(link.target);
          if (!s || !t) return null;
          return {
            id: link.id,
            sourceId: s.id,
            targetId: t.id,
            sx: s.x,
            sy: s.y,
            tx: t.x,
            ty: t.y,
            link,
            isClusterTrunk: false,
            aggregatedCount: 1,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null);
    }

    const clusterCenterBySubnet = new Map(collapsedClusterCards.map((c) => [c.subnet, { x: c.cx, y: c.cy }]));
    const aggregated = new Map<
      string,
      {
        id: string;
        sourceId: string;
        targetId: string;
        sx: number;
        sy: number;
        tx: number;
        ty: number;
        link: NetworkLink;
        isClusterTrunk: boolean;
        aggregatedCount: number;
      }
    >();

    for (const link of map.links) {
      const s = nodeMap.get(link.source);
      const t = nodeMap.get(link.target);
      if (!s || !t) continue;
      const sCollapsed = collapsedSubnetSet.has(s.subnet);
      const tCollapsed = collapsedSubnetSet.has(t.subnet);
      if (sCollapsed && tCollapsed && s.subnet === t.subnet) continue;

      const sKey = sCollapsed ? `cluster:${s.subnet}` : s.id;
      const tKey = tCollapsed ? `cluster:${t.subnet}` : t.id;
      const sPos = sCollapsed ? clusterCenterBySubnet.get(s.subnet) : { x: s.x, y: s.y };
      const tPos = tCollapsed ? clusterCenterBySubnet.get(t.subnet) : { x: t.x, y: t.y };
      if (!sPos || !tPos) continue;

      if (!sCollapsed && !tCollapsed) {
        aggregated.set(link.id, {
          id: link.id,
          sourceId: sKey,
          targetId: tKey,
          sx: sPos.x,
          sy: sPos.y,
          tx: tPos.x,
          ty: tPos.y,
          link,
          isClusterTrunk: false,
          aggregatedCount: 1,
        });
      } else {
        const pairKey = sKey < tKey ? `${sKey}__${tKey}` : `${tKey}__${sKey}`;
        const existing = aggregated.get(pairKey);
        if (existing) {
          existing.aggregatedCount += 1;
        } else {
          aggregated.set(pairKey, {
            id: `trunk:${pairKey}`,
            sourceId: sKey,
            targetId: tKey,
            sx: sPos.x,
            sy: sPos.y,
            tx: tPos.x,
            ty: tPos.y,
            link,
            isClusterTrunk: true,
            aggregatedCount: 1,
          });
        }
      }
    }
    return Array.from(aggregated.values());
  }, [map.links, nodeMap, collapsedSubnetSet, collapsedClusterCards]);

  const MIN_ZOOM = 0.1;
  const MAX_ZOOM = 2.2;

  const isOverviewZoom = zoom < 0.62;
  const allSubnetsCollapsed =
    subnetSummaries.length >= 2 && collapsedSubnets.length >= subnetSummaries.length;

  const zoomAroundCenter = useCallback(
    (nextZoomRaw: number) => {
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoomRaw));
      if (!containerRef.current) {
        setZoom(nextZoom);
        return;
      }
      const rect = containerRef.current.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height / 2;
      setZoom((prevZoom) => {
        const scale = nextZoom / prevZoom;
        setPan((prevPan) => ({
          x: cx - (cx - prevPan.x) * scale,
          y: cy - (cy - prevPan.y) * scale,
        }));
        return nextZoom;
      });
    },
    []
  );

  const fitBoundsToRect = useCallback(
    (points: Array<{ x: number; y: number }>, maxZoomCap = 1.15, topInset = 0) => {
      if (points.length === 0 || !containerRef.current) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        return;
      }
      const rect = containerRef.current.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const minX = Math.min(...points.map((p) => p.x)) - 140;
      const maxX = Math.max(...points.map((p) => p.x)) + 140;
      const minY = Math.min(...points.map((p) => p.y)) - 94;
      const maxY = Math.max(...points.map((p) => p.y)) + 94;

      const availW = Math.max(200, rect.width);
      const availH = Math.max(200, rect.height - topInset);
      const contentW = Math.max(200, maxX - minX);
      const contentH = Math.max(200, maxY - minY);
      const padFactor = points.length >= 40 ? 0.92 : 0.88;
      const rawFit = Math.min(availW / contentW, availH / contentH) * padFactor;
      const nextZoom = Math.min(maxZoomCap, Math.max(MIN_ZOOM, rawFit));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;

      setZoom(nextZoom);
      setPan({
        x: rect.width / 2 - cx * nextZoom,
        y: topInset + availH / 2 - cy * nextZoom,
      });
    },
    []
  );

  const handleFitView = useCallback(() => {
    setFocusedSubnet(null);
    const pts: Array<{ x: number; y: number }> = [
      ...visibleNodes.map((n) => ({ x: n.x, y: n.y })),
      ...collapsedClusterCards.map((c) => ({ x: c.cx, y: c.cy })),
    ];
    fitBoundsToRect(pts, 1.15, isDenseMap && subnetSummaries.length >= 2 ? 44 : 0);
  }, [visibleNodes, collapsedClusterCards, fitBoundsToRect, isDenseMap, subnetSummaries.length]);

  const handleFocusSubnet = useCallback(
    (subnet: string | null) => {
      if (!subnet || subnet === focusedSubnet) {
        setFocusedSubnet(null);
        const pts: Array<{ x: number; y: number }> = [
          ...visibleNodes.map((n) => ({ x: n.x, y: n.y })),
          ...collapsedClusterCards.map((c) => ({ x: c.cx, y: c.cy })),
        ];
        fitBoundsToRect(pts, 1.15, isDenseMap && subnetSummaries.length >= 2 ? 44 : 0);
        return;
      }
      // Expand the subnet if it was collapsed so the user immediately sees its hosts cleanly
      setCollapsedSubnets((prev) => prev.filter((s) => s !== subnet));
      setFocusedSubnet(subnet);
      const zone = subnetSummaries.find((z) => z.subnet === subnet);
      if (zone) {
        fitBoundsToRect(
          zone.nodes.map((n) => ({ x: n.x, y: n.y })),
          1.12,
          56
        );
      }
    },
    [focusedSubnet, subnetSummaries, visibleNodes, collapsedClusterCards, fitBoundsToRect, isDenseMap]
  );

  const handleToggleClusterAll = useCallback(() => {
    setFocusedSubnet(null);
    if (allSubnetsCollapsed) {
      setCollapsedSubnets([]);
      requestAnimationFrame(() => {
        fitBoundsToRect(
          map.nodes.map((n) => ({ x: n.x, y: n.y })),
          1.15,
          isDenseMap && subnetSummaries.length >= 2 ? 44 : 0
        );
      });
    } else {
      const allSubs = subnetSummaries.map((z) => z.subnet);
      setCollapsedSubnets(allSubs);
      requestAnimationFrame(() => {
        const subSet = new Set(allSubs);
        const pts: Array<{ x: number; y: number }> = [
          ...map.nodes.filter((n) => !subSet.has(n.subnet)).map((n) => ({ x: n.x, y: n.y })),
          ...subnetSummaries.map((z) => ({ x: z.cx, y: z.cy })),
        ];
        fitBoundsToRect(pts, 1.08, 48);
      });
    }
  }, [allSubnetsCollapsed, subnetSummaries, map.nodes, fitBoundsToRect, isDenseMap]);

  // Compute a lightweight bounding fingerprint so re-running Layout or switching maps fits automatically
  const layoutBoundsKey = useMemo(() => {
    if (map.nodes.length === 0) return 'empty';
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of map.nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    return `${map.id}:${map.layoutMode}:${map.nodes.length}:${Math.round(minX / 80)}:${Math.round(maxX / 80)}:${Math.round(minY / 80)}:${Math.round(maxY / 80)}`;
  }, [map.id, map.layoutMode, map.nodes]);

  const lastFittedBoundsKeyRef = useRef<string>('');
  useEffect(() => {
    if (dragState?.type === 'node') return;
    if (lastFittedBoundsKeyRef.current === layoutBoundsKey) return;
    lastFittedBoundsKeyRef.current = layoutBoundsKey;
    const id = requestAnimationFrame(() => handleFitView());
    return () => cancelAnimationFrame(id);
  }, [layoutBoundsKey, dragState?.type, handleFitView]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (connectMode) {
        setConnectMode(false);
        setConnectSourceId(null);
        return;
      }
      if (focusedSubnet !== null) {
        setFocusedSubnet(null);
        return;
      }
      if (searchQuery) {
        setSearchQuery('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [connectMode, focusedSubnet, searchQuery]);

  const handleFocusNode = useCallback((node: NetworkNode) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const targetZoom = 1.02;
    setZoom(targetZoom);
    setPan({
      x: rect.width / 2 - node.x * targetZoom,
      y: rect.height / 2 - node.y * targetZoom,
    });
  }, []);

  // Compute full world bounds for the interactive Mini-Map radar
  const worldBounds = useMemo(() => {
    if (map.nodes.length === 0) return { minX: 0, maxX: 1000, minY: 0, maxY: 600 };
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const n of map.nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }
    return {
      minX: minX - 180,
      maxX: maxX + 180,
      minY: minY - 120,
      maxY: maxY + 120,
    };
  }, [map.nodes]);

  const handleMinimapJump = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      const svgRect = e.currentTarget.getBoundingClientRect();
      const relX = Math.max(0, Math.min(1, (e.clientX - svgRect.left) / Math.max(1, svgRect.width)));
      const relY = Math.max(0, Math.min(1, (e.clientY - svgRect.top) / Math.max(1, svgRect.height)));
      const worldX = worldBounds.minX + relX * (worldBounds.maxX - worldBounds.minX);
      const worldY = worldBounds.minY + relY * (worldBounds.maxY - worldBounds.minY);
      setPan({
        x: viewportSize.width / 2 - worldX * zoom,
        y: viewportSize.height / 2 - worldY * zoom,
      });
    },
    [worldBounds, viewportSize, zoom]
  );

  const downNodes = useMemo(() => map.nodes.filter((n) => n.status === 'down'), [map.nodes]);
  const [downCycleIdx, setDownCycleIdx] = useState(0);
  const handleJumpNextDown = useCallback(() => {
    if (downNodes.length === 0) return;
    const target = downNodes[downCycleIdx % downNodes.length];
    setDownCycleIdx((i) => (i + 1) % downNodes.length);
    setCollapsedSubnets((prev) => prev.filter((s) => s !== target.subnet));
    onSelectLink(null);
    onSelectNode(target.id);
    handleFocusNode(target);
  }, [downNodes, downCycleIdx, onSelectLink, onSelectNode, handleFocusNode]);

  const activeFocusNodeId = hoveredNodeId ?? selectedNodeId;
  const activeNeighborSet = useMemo(() => {
    if (!activeFocusNodeId) return null;
    return adjacencyMap.get(activeFocusNodeId) ?? new Set<string>();
  }, [activeFocusNodeId, adjacencyMap]);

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
    const delta = e.deltaY < 0 ? 1.1 : 0.91;
    const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * delta));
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
      {!kioskMode && (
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
              className="h-9 w-52 pl-8 pr-8 text-sm rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-cyan-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear filter"
                className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200 absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="hidden xl:flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400 tabular-nums pl-1">
            <span>
              {map.nodes.length} {isBlueprint ? 'hosts' : 'chips'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {map.links.length} {isBlueprint ? 'links' : 'traces'}
            </span>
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
          <div
            className="flex items-center rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 p-0.5"
            role="group"
            aria-label="2D presentation style"
          >
            {(
              [
                { id: 'blueprint', label: 'Blueprint' },
                { id: 'circuit', label: 'Circuit' },
              ] as Array<{ id: PresentationStyle; label: string }>
            ).map((style) => (
              <button
                key={style.id}
                type="button"
                onClick={() => setPresentationStyle(style.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                  presentationStyle === style.id
                    ? style.id === 'blueprint'
                      ? 'bg-sky-600 text-white shadow-xs'
                      : 'bg-white dark:bg-neutral-800 text-slate-950 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                }`}
              >
                {style.label}
              </button>
            ))}
          </div>

          {onOpen3DLayerStack && (
            <button
              type="button"
              onClick={onOpen3DLayerStack}
              title="Open 4-tier interactive 3D Layer Stack"
              className="h-9 px-2.5 text-xs font-medium rounded-lg border border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-300 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
            >
              <Layers className="w-3.5 h-3.5" />
              3D Stack
            </button>
          )}

          <div
            className="flex items-center rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 p-0.5"
            role="group"
            aria-label="Topology layout mode"
          >
            {(
              [
                { id: 'radial', label: 'Radial' },
                { id: 'hierarchical', label: 'Hierarchy' },
                { id: 'force', label: 'Force' },
                { id: 'subnet_grid', label: 'Subnets' },
              ] as Array<{ id: LayoutMode; label: string }>
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => onChangeLayout(mode.id)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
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
            className="h-9 px-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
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
            className={`h-9 px-3 text-xs font-medium rounded-lg border flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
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
            className="h-9 px-3 text-xs font-medium rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Host
          </button>

          <button
            type="button"
            onClick={() => setShowSubnets((s) => !s)}
            title="Toggle subnet boundaries"
            className={`h-9 px-2.5 text-xs font-medium rounded-lg border flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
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
            className="h-9 w-9 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 flex items-center justify-center shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </div>
      )}

      {/* Main Black Silicon / Blueprint Canvas */}
      <div
        ref={containerRef}
        onPointerDown={handlePointerDownCanvas}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onWheel={handleWheel}
        className={`relative flex-1 overflow-hidden select-none cursor-grab active:cursor-grabbing ${
          isBlueprint
            ? isDark
              ? 'bg-black'
              : 'bg-[#f2f7fc]'
            : 'bg-slate-50 dark:bg-black'
        }`}
        style={
          isBlueprint
            ? {
                backgroundImage: isDark
                  ? 'linear-gradient(to right, rgba(56,189,248,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(56,189,248,0.16) 1px, transparent 1px), linear-gradient(to right, rgba(56,189,248,0.06) 1px, transparent 1px), linear-gradient(to bottom, rgba(56,189,248,0.06) 1px, transparent 1px)'
                  : 'linear-gradient(to right, rgba(29,78,216,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(29,78,216,0.16) 1px, transparent 1px), linear-gradient(to right, rgba(29,78,216,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(29,78,216,0.07) 1px, transparent 1px)',
                backgroundSize: `${120 * zoom}px ${120 * zoom}px, ${120 * zoom}px ${120 * zoom}px, ${24 * zoom}px ${24 * zoom}px, ${24 * zoom}px ${24 * zoom}px`,
                backgroundPosition: `${pan.x}px ${pan.y}px`,
              }
            : {
                backgroundImage: isDark
                  ? 'radial-gradient(rgba(255,255,255,0.09) 1px, transparent 1px)'
                  : 'radial-gradient(rgba(15,23,42,0.10) 1px, transparent 1px)',
                backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
                backgroundPosition: `${pan.x}px ${pan.y}px`,
              }
        }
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
            {subnetZones.map((zone) => {
              const zoneDimmed = focusedSubnet !== null && focusedSubnet !== zone.subnet;
              return (
                <div
                  key={zone.subnet}
                  className={
                    isBlueprint
                      ? `absolute pointer-events-none border transition-opacity ${
                          isDark
                            ? 'border-sky-400/35 bg-sky-950/15'
                            : 'border-blue-600/30 bg-blue-50/45'
                        }`
                      : 'absolute rounded-xl border border-dashed border-slate-300 dark:border-neutral-800 bg-slate-200/20 dark:bg-white/[0.018] pointer-events-none transition-opacity'
                  }
                  style={{
                    left: zone.x,
                    top: zone.y,
                    width: zone.width,
                    height: zone.height,
                    opacity: zoneDimmed ? 0.25 : 1,
                  }}
                >
                  {isBlueprint && (
                    <>
                      <span
                        className={`absolute -top-px -left-px w-2.5 h-2.5 border-t-2 border-l-2 ${
                          isDark ? 'border-sky-400/75' : 'border-blue-600/70'
                        }`}
                      />
                      <span
                        className={`absolute -top-px -right-px w-2.5 h-2.5 border-t-2 border-r-2 ${
                          isDark ? 'border-sky-400/75' : 'border-blue-600/70'
                        }`}
                      />
                      <span
                        className={`absolute -bottom-px -left-px w-2.5 h-2.5 border-b-2 border-l-2 ${
                          isDark ? 'border-sky-400/75' : 'border-blue-600/70'
                        }`}
                      />
                      <span
                        className={`absolute -bottom-px -right-px w-2.5 h-2.5 border-b-2 border-r-2 ${
                          isDark ? 'border-sky-400/75' : 'border-blue-600/70'
                        }`}
                      />
                    </>
                  )}
                  <div
                    className={`px-3 py-1.5 flex items-center justify-between gap-2 text-[11px] font-mono ${
                      isBlueprint
                        ? isDark
                          ? 'text-sky-300/80'
                          : 'text-blue-700/85'
                        : 'text-slate-500 dark:text-zinc-400'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          isBlueprint
                            ? isDark
                              ? 'font-semibold tracking-wider text-sky-200 uppercase'
                              : 'font-semibold tracking-wider text-blue-800 uppercase'
                            : 'font-medium text-slate-700 dark:text-zinc-200'
                        }
                      >
                        {isBlueprint ? `ZONE // ${zone.shortLabel} (${zone.subnet})` : `${zone.shortLabel} · ${zone.subnet}`}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {zone.count} {isBlueprint ? 'nodes' : 'chips'}
                      </span>
                      {zone.down > 0 && (
                        <span className="text-red-500 font-semibold">{zone.down} down</span>
                      )}
                    </div>
                    {isDenseMap && (
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          setCollapsedSubnets((prev) =>
                            prev.includes(zone.subnet) ? prev : [...prev, zone.subnet]
                          );
                          if (focusedSubnet === zone.subnet) setFocusedSubnet(null);
                        }}
                        className="pointer-events-auto px-1.5 py-0.5 rounded border border-current/25 text-[10px] hover:bg-white/10 cursor-pointer"
                      >
                        Collapse
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Traces SVG Layer */}
            <svg
              className="overflow-visible absolute top-0 left-0 w-1 h-1 pointer-events-none"
              aria-hidden="true"
            >
              {renderLinks.map((edge, linkIndex) => {
                const { link, sx, sy, tx, ty, isClusterTrunk, aggregatedCount } = edge;
                const isSelected = !isClusterTrunk && selectedLinkId === link.id;
                const isTraced = !isClusterTrunk && tracedLinkSet.has(link.id);
                const isConnectedToFocus =
                  !isClusterTrunk &&
                  activeFocusNodeId !== null &&
                  (edge.sourceId === activeFocusNodeId || edge.targetId === activeFocusNodeId);

                const srcNode = !isClusterTrunk ? nodeMap.get(edge.sourceId) : undefined;
                const tgtNode = !isClusterTrunk ? nodeMap.get(edge.targetId) : undefined;
                const searchDimmed =
                  matchingNodeIds !== null &&
                  (!srcNode || !matchingNodeIds.has(srcNode.id)) &&
                  (!tgtNode || !matchingNodeIds.has(tgtNode.id));
                const traceDimmed = tracedLinkSet.size > 0 && !isTraced;
                const subnetDimmed =
                  focusedSubnet !== null &&
                  (!srcNode || srcNode.subnet !== focusedSubnet) &&
                  (!tgtNode || tgtNode.subnet !== focusedSubnet);
                const hoverDimmed =
                  isDenseMap && activeFocusNodeId !== null && !isConnectedToFocus && !isSelected && !isTraced;

                let linkOpacity = 1;
                if (searchDimmed || traceDimmed) linkOpacity = 0.14;
                else if (hoverDimmed) linkOpacity = 0.12;
                else if (subnetDimmed) linkOpacity = 0.16;
                else if (isDenseMap && isOverviewZoom && !isClusterTrunk && !isSelected && !isTraced && !isConnectedToFocus) {
                  linkOpacity = 0.44;
                }

                const stroke = getLinkStroke(link, isSelected, isTraced);
                const dash =
                  link.type === 'tunnel'
                    ? '7 5'
                    : link.type === 'wireless'
                      ? '2 4'
                      : undefined;
                const baseStrokeWidth = isClusterTrunk
                  ? 3.2
                  : isTraced || isConnectedToFocus
                    ? 3
                    : isSelected
                      ? 2.8
                      : link.type === 'trunk'
                        ? 2.4
                        : 1.75;
                const strokeWidth = isOverviewZoom
                  ? Math.min(4.2, baseStrokeWidth / Math.max(0.45, zoom))
                  : baseStrokeWidth;
                const ortho = isBlueprint
                  ? computeOrthogonalRoute(sx, sy, tx, ty, linkIndex)
                  : null;
                const midX = ortho ? ortho.labelX : (sx + tx) / 2;
                const midY = ortho ? ortho.labelY : (sy + ty) / 2;
                const badgeText = isClusterTrunk
                  ? aggregatedCount > 1
                    ? `${aggregatedCount}× ${link.bandwidth || 'trunk'}`
                    : link.bandwidth || 'trunk'
                  : link.label || link.bandwidth || (link.latencyMs !== undefined ? `${link.latencyMs}ms` : '');

                return (
                  <g key={edge.id} style={{ opacity: linkOpacity }}>
                    {ortho ? (
                      <>
                        {!isClusterTrunk && (
                          <path
                            d={ortho.d}
                            fill="none"
                            stroke="transparent"
                            strokeWidth={14}
                            className="pointer-events-auto cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectNode(null);
                              onSelectLink(link.id);
                            }}
                          />
                        )}
                        <path
                          d={ortho.d}
                          fill="none"
                          stroke={stroke}
                          strokeWidth={strokeWidth}
                          strokeDasharray={dash}
                          strokeLinecap="square"
                          strokeLinejoin="round"
                        />
                        <circle cx={ortho.startX} cy={ortho.startY} r={3} fill={stroke} />
                        <circle cx={ortho.endX} cy={ortho.endY} r={3} fill={stroke} />
                      </>
                    ) : (
                      <>
                        {!isClusterTrunk && (
                          <line
                            x1={sx}
                            y1={sy}
                            x2={tx}
                            y2={ty}
                            stroke="transparent"
                            strokeWidth={14}
                            className="pointer-events-auto cursor-pointer"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectNode(null);
                              onSelectLink(link.id);
                            }}
                          />
                        )}
                        <line
                          x1={sx}
                          y1={sy}
                          x2={tx}
                          y2={ty}
                          stroke={stroke}
                          strokeWidth={strokeWidth}
                          strokeDasharray={dash}
                          strokeLinecap="round"
                        />
                      </>
                    )}
                    {showLinkLabels &&
                      badgeText &&
                      (!isOverviewZoom || isClusterTrunk || isSelected || isTraced || isConnectedToFocus) && (
                        <g transform={`translate(${midX}, ${midY})`}>
                          <rect
                            x={isClusterTrunk ? -36 : -28}
                            y={-9}
                            width={isClusterTrunk ? 72 : 56}
                            height={18}
                            rx={isBlueprint ? 2 : 4}
                            fill={
                              isBlueprint
                                ? isDark
                                  ? '#050507'
                                  : '#eff6ff'
                                : isDark
                                  ? '#050507'
                                  : '#f8fafc'
                            }
                            stroke={
                              isBlueprint
                                ? isDark
                                  ? '#38bdf8'
                                  : '#2563eb'
                                : isDark
                                  ? '#27272a'
                                  : '#e2e8f0'
                            }
                            strokeOpacity={isBlueprint ? 0.55 : 1}
                            strokeWidth={1}
                          />
                          <text
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill={
                              isBlueprint
                                ? isDark
                                  ? '#bae6fd'
                                  : '#1e3a8a'
                                : isDark
                                  ? '#a1a1aa'
                                  : '#475569'
                            }
                            fontSize={9.5}
                            fontFamily="JetBrains Mono, monospace"
                          >
                            {badgeText}
                          </text>
                        </g>
                      )}
                  </g>
                );
              })}
            </svg>

            {/* Collapsed Subnet Super-Chips */}
            {collapsedClusterCards.map((cluster) => (
              <div
                key={`cluster-${cluster.subnet}`}
                role="button"
                tabIndex={0}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  handleFocusSubnet(cluster.subnet);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleFocusSubnet(cluster.subnet);
                  }
                }}
                style={{
                  left: cluster.cx,
                  top: cluster.cy,
                  transform: 'translate(-50%, -50%)',
                }}
                className={`group absolute w-64 border-2 text-left cursor-pointer transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                  isBlueprint
                    ? isDark
                      ? 'rounded-xs bg-neutral-950/95 border-sky-400/70'
                      : 'rounded-xs bg-white/95 border-blue-600/60'
                    : 'rounded-xl bg-white dark:bg-neutral-950 border-cyan-500/60'
                } ${cluster.down > 0 ? 'chip-down-flash' : ''}`}
              >
                <div
                  className={`px-3 py-1.5 border-b flex items-center justify-between text-[10px] font-mono uppercase tracking-wider ${
                    isBlueprint
                      ? isDark
                        ? 'border-sky-400/30 bg-sky-950/60 text-sky-200'
                        : 'border-blue-600/20 bg-blue-50 text-blue-800'
                      : 'border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-600 dark:text-zinc-300'
                  }`}
                >
                  <span className="flex items-center gap-1.5 font-semibold truncate">
                    <Layers className="w-3.5 h-3.5 shrink-0 text-cyan-500" />
                    {cluster.shortLabel}
                  </span>
                  <span className="tabular-nums">{cluster.count} hosts</span>
                </div>
                <div className="px-3 py-2.5">
                  <div className="font-mono text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {cluster.subnet}
                  </div>
                  <div className="mt-2 flex items-center gap-2 text-[11px] font-mono tabular-nums">
                    <span className="text-emerald-600 dark:text-emerald-400">{cluster.up} up</span>
                    {cluster.degraded > 0 && (
                      <span className="text-amber-600 dark:text-amber-400">{cluster.degraded} deg</span>
                    )}
                    {cluster.down > 0 && (
                      <span className="text-red-600 dark:text-red-400 font-bold">{cluster.down} down</span>
                    )}
                    <span className="ml-auto text-[10px] text-cyan-600 dark:text-cyan-400 group-hover:underline">
                      Expand
                    </span>
                  </div>
                </div>
              </div>
            ))}

            {/* Multicolor Chip / Blueprint Schematic Nodes Layer */}
            {visibleNodes.map((node) => {
              const isSelected = selectedNodeId === node.id;
              const isConnectSource = connectSourceId === node.id;
              const isTraced = tracedNodeSet.has(node.id);
              const isDown = node.status === 'down';
              const isFocusedNeighbor =
                activeFocusNodeId !== null &&
                (node.id === activeFocusNodeId || (activeNeighborSet?.has(node.id) ?? false));

              const searchDimmed = matchingNodeIds !== null && !matchingNodeIds.has(node.id);
              const traceDimmed = tracedNodeSet.size > 0 && !isTraced;
              const subnetDimmed = focusedSubnet !== null && node.subnet !== focusedSubnet;
              const hoverDimmed =
                isDenseMap && activeFocusNodeId !== null && !isFocusedNeighbor && !isSelected && !isTraced;

              let nodeOpacity = 1;
              if (searchDimmed || traceDimmed) nodeOpacity = 0.22;
              else if (subnetDimmed) nodeOpacity = isDown ? 0.72 : 0.24;
              else if (hoverDimmed) nodeOpacity = isDown ? 0.8 : 0.42;

              const statusMeta = STATUS_META[node.status];
              const chipStyle = ROLE_CHIP_STYLES[node.role];
              const openPortCount = node.services.filter((s) => s.state === 'open').length;

              return (
                <div
                  key={node.id}
                  role="button"
                  tabIndex={0}
                  onPointerEnter={() => {
                    if (isDenseMap) setHoveredNodeId(node.id);
                  }}
                  onPointerLeave={() => {
                    if (isDenseMap) setHoveredNodeId((prev) => (prev === node.id ? null : prev));
                  }}
                  onPointerDown={(e) => handlePointerDownNode(e, node)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    handleFocusNode(node);
                  }}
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
                    opacity: nodeOpacity,
                  }}
                  className={
                    isBlueprint
                      ? `group absolute w-48 rounded-xs border text-left transition-shadow cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                          isDark ? 'bg-neutral-950/95' : 'bg-white/95'
                        } ${
                          isDown
                            ? 'chip-down-flash border-2 border-red-500'
                            : isConnectSource
                              ? 'border-cyan-400 ring-2 ring-cyan-500/40'
                              : isSelected || isTraced
                                ? isDark
                                  ? 'border-sky-300 ring-2 ring-sky-400/50'
                                  : 'border-blue-600 ring-2 ring-blue-500/35'
                                : isDark
                                  ? 'border-sky-400/55 hover:border-sky-300'
                                  : 'border-blue-700/40 hover:border-blue-600'
                        }`
                      : `group absolute w-48 rounded-lg border bg-white dark:bg-neutral-950 px-3 py-2.5 text-left transition-shadow cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                          isDown
                            ? 'chip-down-flash border-2 border-red-500'
                            : isConnectSource
                              ? 'border-cyan-400 ring-2 ring-cyan-500/40'
                              : isSelected || isTraced
                                ? 'border-white ring-2 ring-cyan-400/50 dark:border-cyan-400'
                                : `${chipStyle.borderClass} hover:border-slate-400 dark:hover:border-zinc-500`
                        }`
                  }
                >
                  {isOverviewZoom ? (
                    <div className={isBlueprint ? 'px-2.5 py-2' : ''}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{
                              backgroundColor:
                                isDown
                                  ? '#ff2a43'
                                  : node.status === 'degraded'
                                    ? '#f59e0b'
                                    : isBlueprint
                                      ? '#38bdf8'
                                      : chipStyle.accentHex,
                            }}
                          />
                          <span
                            className={`text-[15px] font-bold leading-tight truncate ${
                              isDown
                                ? 'text-red-500 dark:text-red-400'
                                : isBlueprint
                                  ? isDark
                                    ? 'text-sky-50'
                                    : 'text-slate-950'
                                  : 'text-slate-900 dark:text-white'
                            }`}
                          >
                            {node.hostname}
                          </span>
                        </span>
                      </div>
                      <div
                        className={`mt-1 font-mono text-[13px] font-medium tabular-nums truncate ${
                          isBlueprint
                            ? isDark
                              ? 'text-sky-300'
                              : 'text-blue-700'
                            : 'text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        {node.ip}
                      </div>
                    </div>
                  ) : isBlueprint ? (
                    <>
                      {/* Schematic header strip */}
                      <div
                        className={`flex items-center justify-between gap-1.5 px-2.5 py-1 border-b text-[10px] font-mono uppercase tracking-wider ${
                          isDown
                            ? 'border-red-500/50 bg-red-950/60 text-red-300'
                            : isDark
                              ? 'border-sky-400/25 bg-sky-950/65 text-sky-300'
                              : 'border-blue-700/15 bg-blue-50/90 text-blue-800'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 min-w-0 truncate">
                          <DeviceIcon role={node.role} className="w-3 h-3 shrink-0" />
                          <span className="truncate">{ROLE_LABELS[node.role]}</span>
                        </span>
                        <StatusGlyph status={node.status} />
                      </div>
                      <div className="px-2.5 py-2">
                        <div
                          className={`text-xs font-semibold truncate ${
                            isDown
                              ? 'text-red-500 dark:text-red-400'
                              : isDark
                                ? 'text-sky-50'
                                : 'text-slate-900'
                          }`}
                        >
                          {node.hostname}
                        </div>
                        <div
                          className={`mt-0.5 font-mono text-[11px] tabular-nums truncate ${
                            isBlueprint
                              ? isDark
                                ? 'text-sky-300'
                                : 'text-blue-700'
                              : 'text-slate-600 dark:text-zinc-300'
                          }`}
                        >
                          {node.ip}
                        </div>
                        <div
                          className={`mt-1 flex items-center justify-between gap-1 text-[10px] font-mono ${
                            isDark ? 'text-sky-300/65' : 'text-slate-500'
                          }`}
                        >
                          <span className="truncate">{OS_LABELS[node.os]}</span>
                          {openPortCount > 0 && <span className="tabular-nums">{openPortCount}p</span>}
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      {/* Top & Bottom Microchip Pins */}
                      <div
                        className="pointer-events-none absolute -top-1 left-5 right-5 h-1 opacity-75"
                        style={{
                          backgroundImage: `linear-gradient(to right, ${isDown ? '#ff2a43' : chipStyle.pinHex} 6px, transparent 6px)`,
                          backgroundSize: '36px 100%',
                        }}
                        aria-hidden="true"
                      />
                      <div
                        className="pointer-events-none absolute -bottom-1 left-5 right-5 h-1 opacity-75"
                        style={{
                          backgroundImage: `linear-gradient(to right, ${isDown ? '#ff2a43' : chipStyle.pinHex} 6px, transparent 6px)`,
                          backgroundSize: '36px 100%',
                        }}
                        aria-hidden="true"
                      />

                      <div className="flex items-start gap-2.5">
                        <div
                          className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 mt-0.5 ${
                            isDown
                              ? 'bg-red-500/15 text-red-500 border-red-500/50'
                              : chipStyle.socketClass
                          }`}
                        >
                          <DeviceIcon role={node.role} className="w-3.5 h-3.5" />
                        </div>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span
                              className={`text-xs font-semibold truncate ${
                                isDown ? 'text-red-500 dark:text-red-400' : 'text-slate-900 dark:text-white'
                              }`}
                            >
                              {node.hostname}
                            </span>
                            <StatusGlyph status={node.status} />
                          </div>

                          <div className="mt-0.5 font-mono text-[11px] text-slate-600 dark:text-zinc-300 tabular-nums truncate">
                            {node.ip}
                          </div>

                          <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-zinc-400 truncate">
                            <span
                              className={isDown ? statusMeta.textClass : undefined}
                              style={{ color: !isDown && isDark ? chipStyle.accentHex : undefined }}
                            >
                              {isDown ? 'DOWN' : ROLE_LABELS[node.role]}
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
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Top-Center Zone Quick-Focus Strip for Large Topologies */}
        {isDenseMap && subnetSummaries.length >= 2 && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute top-3 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-2rem)] overflow-x-auto flex items-center gap-1 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg p-1 shadow-lg"
          >
            <button
              type="button"
              onClick={() => handleFocusSubnet(null)}
              className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                focusedSubnet === null
                  ? 'bg-cyan-600 text-white dark:bg-cyan-500 dark:text-black'
                  : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
            >
              All ({map.nodes.length})
            </button>
            {subnetSummaries.map((zone) => {
              const active = focusedSubnet === zone.subnet;
              return (
                <button
                  key={zone.subnet}
                  type="button"
                  onClick={() => handleFocusSubnet(zone.subnet)}
                  title={`Focus ${zone.subnet} (${zone.count} hosts)`}
                  className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer transition-colors ${
                    active
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
                  }`}
                >
                  <span>{zone.shortLabel}</span>
                  <span className="font-mono text-[10.5px] opacity-75 tabular-nums">{zone.count}</span>
                  {zone.down > 0 && (
                    <span className="px-1 py-0.2 rounded bg-red-600 text-white font-mono text-[10px] leading-tight tabular-nums">
                      {zone.down}!
                    </span>
                  )}
                </button>
              );
            })}
            {downNodes.length > 0 && (
              <>
                <div className="w-px h-4 bg-slate-200 dark:bg-neutral-800 mx-0.5 shrink-0" />
                <button
                  type="button"
                  onClick={handleJumpNextDown}
                  title="Jump to next down host"
                  className="px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap shrink-0 bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/40 hover:bg-red-500/25 cursor-pointer"
                >
                  Down ({downNodes.length})
                </button>
              </>
            )}
          </div>
        )}

        {/* Active Trace Banner */}
        {tracedPathNodeIds.length > 0 && (
          <div className="absolute top-16 left-4 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-3.5 py-2 flex items-center gap-3 text-xs z-20">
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
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute bottom-4 left-4 z-20 flex items-center gap-1.5 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg p-1"
        >
          <button
            type="button"
            onClick={() => zoomAroundCenter(zoom * 0.85)}
            aria-label="Zoom out"
            className="w-8 h-8 rounded flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <input
            type="range"
            min={Math.round(MIN_ZOOM * 100)}
            max={Math.round(MAX_ZOOM * 100)}
            step={2}
            value={Math.round(zoom * 100)}
            onChange={(e) => zoomAroundCenter(Number(e.target.value) / 100)}
            aria-label="Scale topology view"
            className="w-24 accent-cyan-500 cursor-pointer"
          />
          <button
            type="button"
            onClick={() => zoomAroundCenter(zoom * 1.18)}
            aria-label="Zoom in"
            className="w-8 h-8 rounded flex items-center justify-center text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <span className="w-10 text-center text-xs font-mono tabular-nums text-slate-600 dark:text-zinc-300">
            {Math.round(zoom * 100)}%
          </span>
          <div className="w-px h-5 bg-slate-200 dark:bg-neutral-800" />
          <button
            type="button"
            onClick={handleFitView}
            title="Scale entire topology to fit viewport"
            className="h-8 px-2.5 rounded text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 flex items-center gap-1 cursor-pointer"
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Fit
          </button>
          <button
            type="button"
            onClick={() => zoomAroundCenter(1)}
            title="Reset scale to 100%"
            className="h-8 px-2 rounded text-xs font-mono text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer"
          >
            1:1
          </button>
          {isDenseMap && subnetSummaries.length >= 2 && (
            <button
              type="button"
              onClick={handleToggleClusterAll}
              title={allSubnetsCollapsed ? 'Expand all subnet hosts' : 'Collapse subnets into summary clusters'}
              className={`h-8 px-2.5 rounded text-xs font-medium flex items-center gap-1 cursor-pointer ${
                collapsedSubnets.length > 0
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-600 dark:text-zinc-300 hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              {allSubnetsCollapsed ? 'Expand All' : 'Cluster'}
            </button>
          )}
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
          {isDenseMap && (
            <button
              type="button"
              onClick={() => setShowMinimap((v) => !v)}
              title="Toggle mini-map radar"
              className={`h-8 px-2 rounded text-xs font-medium flex items-center gap-1 cursor-pointer ${
                showMinimap
                  ? 'bg-slate-100 dark:bg-neutral-800 text-slate-900 dark:text-white'
                  : 'text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-neutral-900'
              }`}
            >
              <MapIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* Bottom-Right Interactive Mini-Map Radar (for dense maps) */}
        {isDenseMap && showMinimap && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="hidden md:block absolute bottom-16 right-4 z-20 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-1.5 shadow-lg"
          >
            <svg
              width={196}
              height={116}
              viewBox={`${worldBounds.minX} ${worldBounds.minY} ${Math.max(1, worldBounds.maxX - worldBounds.minX)} ${Math.max(1, worldBounds.maxY - worldBounds.minY)}`}
              className="block rounded bg-slate-100 dark:bg-black cursor-crosshair"
              onPointerDown={(e) => {
                minimapDraggingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                handleMinimapJump(e);
              }}
              onPointerMove={(e) => {
                if (minimapDraggingRef.current) handleMinimapJump(e);
              }}
              onPointerUp={(e) => {
                minimapDraggingRef.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
            >
              {map.links.map((link) => {
                const s = nodeMap.get(link.source);
                const t = nodeMap.get(link.target);
                if (!s || !t) return null;
                return (
                  <line
                    key={`mm-${link.id}`}
                    x1={s.x}
                    y1={s.y}
                    x2={t.x}
                    y2={t.y}
                    stroke={isDark ? '#1e293b' : '#cbd5e1'}
                    strokeWidth={18}
                  />
                );
              })}
              {map.nodes.map((n) => (
                <circle
                  key={`mm-n-${n.id}`}
                  cx={n.x}
                  cy={n.y}
                  r={n.status === 'down' ? 46 : 26}
                  fill={
                    n.status === 'down'
                      ? '#ff2a43'
                      : n.status === 'degraded'
                        ? '#f59e0b'
                        : isBlueprint
                          ? '#38bdf8'
                          : ROLE_CHIP_STYLES[n.role].accentHex
                  }
                />
              ))}
              {/* Current Viewport Rectangle */}
              <rect
                x={-pan.x / zoom}
                y={-pan.y / zoom}
                width={viewportSize.width / zoom}
                height={viewportSize.height / zoom}
                fill="rgba(34,211,238,0.10)"
                stroke="#22d3ee"
                strokeWidth={24}
              />
            </svg>
          </div>
        )}

        {/* Bottom-Right Trace Legend */}
        <div className="hidden md:flex absolute bottom-4 right-4 z-20 items-center gap-4 bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-lg px-3.5 py-2 text-[11px] text-slate-600 dark:text-zinc-400">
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
