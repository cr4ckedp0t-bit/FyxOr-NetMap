import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ENTERPRISE_100_PRESET, PRESET_TOPOLOGIES } from './data/presets';
import type {
  AlertChannel,
  BackgroundMonitorConfig,
  DaemonStatusSnapshot,
  LayoutMode,
  MonitorEvent,
  NetworkLink,
  NetworkNode,
  ServerWorkspaceResponse,
  SnmpTelemetryConfig,
  SnmpTelemetrySavePayload,
  TopologyMap,
} from './types/network';
import { applyTopologyLayout, resolveChipOverlaps } from './utils/layouts';
import { TopBar, type WorkspaceView } from './components/TopBar';
import { TopologyCanvas, type PresentationStyle } from './components/TopologyCanvas';
import { HostInspector } from './components/HostInspector';
import { KioskOverlay, type KioskStage } from './components/KioskOverlay';
import type { ThreeSceneMode } from './three/buildTopologyWorld';

const Walkthrough3DView = lazy(() =>
  import('./components/Walkthrough3DView').then((mod) => ({ default: mod.Walkthrough3DView }))
);
const MonitorView = lazy(() =>
  import('./components/MonitorView').then((mod) => ({ default: mod.MonitorView }))
);
const PacketSnifferView = lazy(() =>
  import('./components/PacketSnifferView').then((mod) => ({ default: mod.PacketSnifferView }))
);
const DiscoveryView = lazy(() =>
  import('./components/DiscoveryView').then((mod) => ({ default: mod.DiscoveryView }))
);
const InventoryView = lazy(() =>
  import('./components/InventoryView').then((mod) => ({ default: mod.InventoryView }))
);
const ImportView = lazy(() =>
  import('./components/ImportView').then((mod) => ({ default: mod.ImportView }))
);
import { AddHostModal, ExportModal } from './components/Modals';
import { OfflineBanner } from './components/PWAInstallButton';

import { useNetworkMonitor } from './hooks/useNetworkMonitor';
import { usePacketSniffer } from './hooks/usePacketSniffer';
import { sanitizeImportedTopology } from './utils/parsers';
import { apiFetch, onUnauthorized, setAuthToken } from './utils/authClient';

const STORAGE_KEY = 'fyxor_netmap_workspace_v2';
const LEGACY_STORAGE_KEY = 'fyxor_netmap_workspace_v1';
const THEME_KEY = 'fyxor_netmap_theme';
const SEEDED_100_KEY = 'fyxor_seeded_enterprise_100_v1';
const DEFAULT_RADIAL_KEY = 'fyxor_default_radial_v1';

function applyRadialDefaultToMaps(list: TopologyMap[]): TopologyMap[] {
  return list.map((m) =>
    m.layoutMode === 'radial'
      ? m
      : {
          ...m,
          layoutMode: 'radial',
          nodes: m.nodes.length > 0 ? applyTopologyLayout(m.nodes, m.links, 'radial') : m.nodes,
        }
  );
}

function sanitizeStoredMaps(rawList: unknown): TopologyMap[] {
  if (!Array.isArray(rawList)) return [];
  const validLayouts = new Set<LayoutMode>(['hierarchical', 'force', 'radial', 'subnet_grid']);
  const out: TopologyMap[] = [];
  for (const raw of rawList.slice(0, 24)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 80) : `map-${out.length}`;
    if (id === '__proto__' || id === 'constructor' || id === 'prototype') continue;
    const sanitizedGraph = sanitizeImportedTopology(
      Array.isArray(item.nodes) ? item.nodes : [],
      Array.isArray(item.links) ? item.links : []
    );
    const layoutMode =
      typeof item.layoutMode === 'string' && validLayouts.has(item.layoutMode as LayoutMode)
        ? (item.layoutMode as LayoutMode)
        : 'radial';
    let finalNodes = sanitizedGraph.nodes;
    if (id === ENTERPRISE_100_PRESET.id && finalNodes.length >= 40) {
      let minX = Infinity;
      let maxX = -Infinity;
      for (const n of finalNodes) {
        if (n.x < minX) minX = n.x;
        if (n.x > maxX) maxX = n.x;
      }
      if (maxX - minX > 4500) {
        finalNodes = applyTopologyLayout(finalNodes, sanitizedGraph.links, layoutMode);
      }
    }
    out.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : 'Saved Topology',
      description: typeof item.description === 'string' ? item.description.slice(0, 300) : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt.slice(0, 48) : new Date().toISOString(),
      layoutMode,
      nodes: finalNodes,
      links: sanitizedGraph.links,
    });
  }
  return out;
}

function loadInitialWorkspace(): {
  maps: TopologyMap[];
  initialActiveMapId: string;
  seeded100Now: boolean;
  migratedRadialNow: boolean;
} {
  const alreadySeeded100 = (() => {
    try {
      return localStorage.getItem(SEEDED_100_KEY) === '1';
    } catch {
      return false;
    }
  })();

  const alreadyMigratedRadial = (() => {
    try {
      return localStorage.getItem(DEFAULT_RADIAL_KEY) === '1';
    } catch {
      return false;
    }
  })();

  let loaded: TopologyMap[] = PRESET_TOPOLOGIES;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeStoredMaps(JSON.parse(raw));
      if (parsed.length > 0) loaded = parsed;
    } else {
      const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacyRaw) {
        const parsed = sanitizeStoredMaps(JSON.parse(legacyRaw));
        if (parsed.length > 0) {
          const presetIds = new Set(PRESET_TOPOLOGIES.map((p) => p.id));
          const customMaps = parsed.filter((m) => !presetIds.has(m.id));
          loaded = [...PRESET_TOPOLOGIES, ...customMaps];
        }
      }
    }
  } catch {
    loaded = PRESET_TOPOLOGIES;
  }

  let seeded100Now = false;
  if (!alreadySeeded100) {
    if (!loaded.some((m) => m.id === ENTERPRISE_100_PRESET.id)) {
      loaded = [loaded[0], ENTERPRISE_100_PRESET, ...loaded.slice(1)].filter(Boolean);
    }
    seeded100Now = true;
    try {
      localStorage.setItem(SEEDED_100_KEY, '1');
    } catch {
      // ignore storage failure
    }
  }

  let migratedRadialNow = false;
  if (!alreadyMigratedRadial) {
    loaded = applyRadialDefaultToMaps(loaded);
    migratedRadialNow = true;
    try {
      localStorage.setItem(DEFAULT_RADIAL_KEY, '1');
    } catch {
      // ignore storage failure
    }
  }

  return {
    maps: loaded,
    initialActiveMapId: seeded100Now ? ENTERPRISE_100_PRESET.id : loaded[0].id,
    seeded100Now,
    migratedRadialNow,
  };
}

export default function App() {
  const initialWorkspaceRef = useRef<{
    maps: TopologyMap[];
    initialActiveMapId: string;
    seeded100Now: boolean;
    migratedRadialNow: boolean;
  } | null>(null);
  if (initialWorkspaceRef.current === null) {
    initialWorkspaceRef.current = loadInitialWorkspace();
  }
  const [maps, setMaps] = useState<TopologyMap[]>(() => initialWorkspaceRef.current?.maps ?? PRESET_TOPOLOGIES);
  const [activeMapId, setActiveMapId] = useState<string>(
    () => initialWorkspaceRef.current?.initialActiveMapId ?? PRESET_TOPOLOGIES[0].id
  );
  const [activeView, setActiveView] = useState<WorkspaceView>('topology');
  const [topologyPresentation, setTopologyPresentation] = useState<PresentationStyle>('blueprint');
  const [threeSceneMode, setThreeSceneMode] = useState<ThreeSceneMode>('floor');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [walkthroughInspectorOpen, setWalkthroughInspectorOpen] = useState(false);
  const [tracedNodeIds, setTracedNodeIds] = useState<string[]>([]);
  const [tracedLinkIds, setTracedLinkIds] = useState<string[]>([]);
  const [showAddHost, setShowAddHost] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [scaleLimitNotice, setScaleLimitNotice] = useState<string | null>(null);
  const COMMUNITY_MAX_NODES = 100;
  const [isDark, setIsDark] = useState<boolean>(() => {
    const saved = localStorage.getItem(THEME_KEY);
    return saved ? saved === 'dark' : true;
  });
  const [backgroundMonitor, setBackgroundMonitor] = useState<BackgroundMonitorConfig>({
    enabled: false,
    mapId: null,
    intervalSec: 60,
    defaultThresholdMs: 50,
    alertOnRecovery: true,
  });
  const [snmpTelemetry, setSnmpTelemetry] = useState<SnmpTelemetryConfig>({
    enabled: false,
    version: '3',
    port: 161,
    username: '',
    securityLevel: 'authPriv',
    authProtocol: 'SHA256',
    privProtocol: 'AES128',
    hasCommunity: false,
    hasAuthPassword: false,
    hasPrivPassword: false,
  });
  const [alertChannels, setAlertChannels] = useState<AlertChannel[]>([]);
  const [daemonStatus, setDaemonStatus] = useState<DaemonStatusSnapshot | null>(null);
  const [daemonEvents, setDaemonEvents] = useState<MonitorEvent[]>([]);
  const [cloudRuntime, setCloudRuntime] = useState<boolean>(false);
  const [serverSyncedAt, setServerSyncedAt] = useState<string | null>(null);
  const [authLocked, setAuthLocked] = useState<boolean>(false);
  const [passcodeInput, setPasscodeInput] = useState<string>('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState<boolean>(false);
  const [kioskMode, setKioskMode] = useState<boolean>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const raw = (params.get('kiosk') ?? '').trim().toLowerCase();
      return raw === '1' || raw === 'true' || raw === 'yes';
    } catch {
      return false;
    }
  });
  const [kioskStage, setKioskStage] = useState<KioskStage>('blueprint');
  const [kioskAutoCycle, setKioskAutoCycle] = useState<boolean>(true);
  const [kioskCycleSec, setKioskCycleSec] = useState<number>(() => {
    try {
      const raw = Number(new URLSearchParams(window.location.search).get('rotate'));
      if (raw === 15 || raw === 20 || raw === 30 || raw === 60) return raw;
    } catch {
      // ignore invalid query params
    }
    return 20;
  });
  const serverHydratedRef = useRef(false);

  const applyKioskStage = useCallback((nextStage: KioskStage) => {
    setKioskStage(nextStage);
    if (nextStage === 'blueprint') {
      setTopologyPresentation('blueprint');
      setActiveView('topology');
    } else if (nextStage === 'layers') {
      setThreeSceneMode('layers');
      setActiveView('walkthrough');
    } else {
      setActiveView('monitor');
    }
  }, []);

  const handleEnterKiosk = useCallback(() => {
    setSelectedNodeId(null);
    setSelectedLinkId(null);
    setWalkthroughInspectorOpen(false);
    setShowAddHost(false);
    setShowExport(false);
    setKioskMode(true);
    setKioskAutoCycle(true);
    applyKioskStage(
      activeView === 'walkthrough' && threeSceneMode === 'layers'
        ? 'layers'
        : activeView === 'monitor'
          ? 'monitor'
          : 'blueprint'
    );
  }, [activeView, threeSceneMode, applyKioskStage]);

  const handleExitKiosk = useCallback(() => {
    setKioskMode(false);
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    if (!kioskMode) return;
    applyKioskStage(kioskStage);
  }, [kioskMode, kioskStage, applyKioskStage]);

  useEffect(() => {
    if (!kioskMode || !kioskAutoCycle) return;
    const order: KioskStage[] = ['blueprint', 'layers', 'monitor'];
    const timer = window.setInterval(() => {
      setKioskStage((prev) => {
        const idx = order.indexOf(prev);
        return order[(idx + 1) % order.length];
      });
    }, kioskCycleSec * 1000);
    return () => window.clearInterval(timer);
  }, [kioskMode, kioskAutoCycle, kioskCycleSec]);

  useEffect(() => {
    if (!kioskMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleExitKiosk();
      } else if (
        e.key === ' ' &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement)
      ) {
        e.preventDefault();
        setKioskAutoCycle((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [kioskMode, handleExitKiosk]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  }, [isDark]);

  const mapsRef = useRef<TopologyMap[]>(maps);
  mapsRef.current = maps;

  // Debounce localStorage persistence so high-frequency node drags never stall the main thread
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(maps));
      } catch {
        // ignore storage quota failures
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [maps]);

  useEffect(() => {
    const flushLocalStorage = () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(mapsRef.current));
      } catch {
        // ignore storage quota failures
      }
    };
    window.addEventListener('beforeunload', flushLocalStorage);
    return () => window.removeEventListener('beforeunload', flushLocalStorage);
  }, []);

  useEffect(() => {
    return onUnauthorized(() => {
      setAuthLocked(true);
    });
  }, []);

  const hydrateWorkspaceFromServer = useCallback(async () => {
    try {
      const statusRes = await apiFetch('/api/auth/status', { cache: 'no-store' });
      if (statusRes.ok) {
        const statusData = (await statusRes.json()) as {
          authRequired?: boolean;
          authenticated?: boolean;
        };
        if (statusData.authRequired && !statusData.authenticated) {
          setAuthLocked(true);
          return;
        }
        setAuthLocked(false);
      }

      const res = await apiFetch('/api/workspace', { cache: 'no-store' });
      if (!res.ok) {
        serverHydratedRef.current = true;
        return;
      }
      const data = (await res.json()) as ServerWorkspaceResponse;
      setCloudRuntime(Boolean(data.cloudRuntime));
      if (data.backgroundMonitor) setBackgroundMonitor(data.backgroundMonitor);
      if (data.snmpTelemetry) setSnmpTelemetry(data.snmpTelemetry);
      if (Array.isArray(data.alertChannels)) setAlertChannels(data.alertChannels);
      if (data.daemonStatus) setDaemonStatus(data.daemonStatus);
      if (Array.isArray(data.daemonEvents)) setDaemonEvents(data.daemonEvents);
      if (data.updatedAt) setServerSyncedAt(data.updatedAt);

      const serverMaps = sanitizeStoredMaps(data.maps);
      if (serverMaps.length > 0) {
        const seededNow = Boolean(initialWorkspaceRef.current?.seeded100Now);
        const migratedRadial = Boolean(initialWorkspaceRef.current?.migratedRadialNow);
        const withSeeded =
          seededNow && !serverMaps.some((m) => m.id === ENTERPRISE_100_PRESET.id)
            ? [serverMaps[0], ENTERPRISE_100_PRESET, ...serverMaps.slice(1)]
            : serverMaps;
        const mergedMaps = migratedRadial ? applyRadialDefaultToMaps(withSeeded) : withSeeded;
        setMaps(mergedMaps);
        if (seededNow) {
          setActiveMapId(ENTERPRISE_100_PRESET.id);
        } else if (data.activeMapId && mergedMaps.some((m) => m.id === data.activeMapId)) {
          setActiveMapId(data.activeMapId);
        }
      }
    } catch {
      // Offline or unavailable: continue using localStorage cache
    } finally {
      serverHydratedRef.current = true;
    }
  }, []);

  // Hydrate maps, background monitor config, and alert channels from server storage on startup
  useEffect(() => {
    void hydrateWorkspaceFromServer();
  }, [hydrateWorkspaceFromServer]);

  const handleUnlockServer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcodeInput.trim() || authSubmitting) return;
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passcodeInput }),
      });
      const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (!res.ok || !data.token) {
        setAuthError(data.error ?? 'Invalid passcode.');
        return;
      }
      setAuthToken(data.token);
      setPasscodeInput('');
      setAuthLocked(false);
      await hydrateWorkspaceFromServer();
    } catch {
      setAuthError('Unable to reach FyxOr NetMap server.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  // Debounced auto-sync of saved maps and activeMapId to server disk
  useEffect(() => {
    if (!serverHydratedRef.current || authLocked) return;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await apiFetch('/api/workspace', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ maps, activeMapId }),
          });
          if (res.ok) {
            const data = (await res.json()) as ServerWorkspaceResponse;
            if (data.updatedAt) setServerSyncedAt(data.updatedAt);
            if (data.daemonStatus) setDaemonStatus(data.daemonStatus);
          }
        } catch {
          // Offline fallback handled by localStorage
        }
      })();
    }, 900);
    return () => window.clearTimeout(timer);
  }, [maps, activeMapId, authLocked]);

  const handleSaveDaemonAndAlerts = useCallback(
    async (
      bg: BackgroundMonitorConfig,
      channels: AlertChannel[],
      snmp: SnmpTelemetrySavePayload
    ): Promise<boolean> => {
      try {
        const res = await apiFetch('/api/workspace', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            maps,
            activeMapId,
            backgroundMonitor: bg,
            snmpTelemetry: snmp,
            alertChannels: channels,
          }),
        });
        if (!res.ok) return false;
        const data = (await res.json()) as ServerWorkspaceResponse;
        setBackgroundMonitor(data.backgroundMonitor);
        if (data.snmpTelemetry) setSnmpTelemetry(data.snmpTelemetry);
        setAlertChannels(data.alertChannels);
        setDaemonStatus(data.daemonStatus);
        setDaemonEvents(data.daemonEvents ?? []);
        if (data.updatedAt) setServerSyncedAt(data.updatedAt);
        return true;
      } catch {
        return false;
      }
    },
    [maps, activeMapId]
  );

  const handleTriggerDaemonSweep = useCallback(async () => {
    try {
      const res = await apiFetch('/api/monitor/daemon/sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as ServerWorkspaceResponse;
        setDaemonStatus(data.daemonStatus);
        setDaemonEvents(data.daemonEvents ?? []);
        const updatedMaps = sanitizeStoredMaps(data.maps);
        if (updatedMaps.length > 0) setMaps(updatedMaps);
        if (data.updatedAt) setServerSyncedAt(data.updatedAt);
      }
    } catch {
      // ignore network error
    }
  }, []);

  const handleTestAlertChannel = useCallback(
    async (channelId: string): Promise<{ ok: boolean; detail: string }> => {
      try {
        const res = await apiFetch('/api/alerts/test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channelId }),
        });
        const data = (await res.json()) as { ok?: boolean; detail?: string; error?: string };
        return {
          ok: Boolean(res.ok && data.ok),
          detail: data.detail ?? data.error ?? `HTTP ${res.status}`,
        };
      } catch {
        return { ok: false, detail: 'Network error sending test alert.' };
      }
    },
    []
  );

  const activeMap = useMemo(
    () => maps.find((m) => m.id === activeMapId) ?? maps[0],
    [maps, activeMapId]
  );

  const handleUpdateNodesBatch = useCallback(
    (mapId: string, updater: (node: NetworkNode) => NetworkNode) => {
      setMaps((prev) =>
        prev.map((m) =>
          m.id === mapId
            ? { ...m, nodes: m.nodes.map(updater), updatedAt: new Date().toISOString() }
            : m
        )
      );
    },
    []
  );

  const monitor = useNetworkMonitor({
    activeMap,
    onUpdateNodesBatch: handleUpdateNodesBatch,
  });

  const packetSniffer = usePacketSniffer({
    activeMap,
    isPacketsViewActive: activeView === 'packets',
  });

  const monitorIssueCount = useMemo(
    () =>
      activeMap.nodes.filter(
        (n) => n.monitorEnabled !== false && (n.status === 'degraded' || n.status === 'down')
      ).length,
    [activeMap.nodes]
  );

  const combinedMonitorEvents = useMemo(() => {
    const seen = new Set<string>();
    const merged: MonitorEvent[] = [];
    for (const evt of [...daemonEvents, ...monitor.events]) {
      if (seen.has(evt.id)) continue;
      seen.add(evt.id);
      merged.push(evt);
    }
    return merged
      .sort((a, b) => (b.timestamp > a.timestamp ? 1 : b.timestamp < a.timestamp ? -1 : 0))
      .slice(0, 200);
  }, [daemonEvents, monitor.events]);

  const handleClearAllMonitorEvents = useCallback(() => {
    monitor.clearEvents();
    setDaemonEvents([]);
    void apiFetch('/api/monitor/daemon/events', { method: 'DELETE' }).catch(() => {});
  }, [monitor]);

  const selectedNode = useMemo(
    () => activeMap.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [activeMap.nodes, selectedNodeId]
  );

  const selectedLink = useMemo(
    () => activeMap.links.find((l) => l.id === selectedLinkId) ?? null,
    [activeMap.links, selectedLinkId]
  );

  const updateActiveMap = (updater: (prev: TopologyMap) => TopologyMap) => {
    setMaps((prev) =>
      prev.map((m) => (m.id === activeMap.id ? { ...updater(m), updatedAt: new Date().toISOString() } : m))
    );
  };

  const activeMapIdRef = useRef(activeMap.id);
  activeMapIdRef.current = activeMap.id;

  const handleMoveNode = useCallback((nodeId: string, x: number, y: number) => {
    const targetMapId = activeMapIdRef.current;
    const nowIso = new Date().toISOString();
    setMaps((prev) =>
      prev.map((m) =>
        m.id === targetMapId
          ? {
              ...m,
              updatedAt: nowIso,
              nodes: m.nodes.map((n) => (n.id === nodeId ? { ...n, x, y } : n)),
            }
          : m
      )
    );
  }, []);

  const handleUpdateNode = (updated: NetworkNode) => {
    updateActiveMap((m) => ({
      ...m,
      nodes: m.nodes.map((n) => (n.id === updated.id ? updated : n)),
    }));
  };

  const handleDeleteNode = (nodeId: string) => {
    updateActiveMap((m) => ({
      ...m,
      nodes: m.nodes.filter((n) => n.id !== nodeId),
      links: m.links.filter((l) => l.source !== nodeId && l.target !== nodeId),
    }));
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
  };

  const handleAddLink = (sourceId: string, targetId: string) => {
    const exists = activeMap.links.some(
      (l) => (l.source === sourceId && l.target === targetId) || (l.source === targetId && l.target === sourceId)
    );
    if (exists) return;
    const newLink: NetworkLink = {
      id: `link-${Date.now()}`,
      source: sourceId,
      target: targetId,
      type: 'ethernet',
      bandwidth: '1G',
    };
    updateActiveMap((m) => ({
      ...m,
      links: [...m.links, newLink],
    }));
  };

  const handleUpdateLink = (updated: NetworkLink) => {
    updateActiveMap((m) => ({
      ...m,
      links: m.links.map((l) => (l.id === updated.id ? updated : l)),
    }));
  };

  const handleDeleteLink = (linkId: string) => {
    updateActiveMap((m) => ({
      ...m,
      links: m.links.filter((l) => l.id !== linkId),
    }));
    if (selectedLinkId === linkId) setSelectedLinkId(null);
  };

  const handleChangeLayout = (mode: LayoutMode) => {
    updateActiveMap((m) => ({
      ...m,
      layoutMode: mode,
      nodes: applyTopologyLayout(m.nodes, m.links, mode),
    }));
  };

  const handleCreateNewMap = () => {
    const newMap: TopologyMap = {
      id: `map-${Date.now()}`,
      name: `Custom Map ${maps.length + 1}`,
      description: 'User-created network topology.',
      updatedAt: new Date().toISOString(),
      layoutMode: 'radial',
      nodes: [],
      links: [],
    };
    setMaps((prev) => [...prev, newMap]);
    setActiveMapId(newMap.id);
    setSelectedNodeId(null);
    setSelectedLinkId(null);
    setTracedNodeIds([]);
    setTracedLinkIds([]);
  };

  const handleDeleteMap = (mapId: string) => {
    if (maps.length <= 1) return;
    const nextMaps = maps.filter((m) => m.id !== mapId);
    if (nextMaps.length === maps.length) return;
    setMaps(nextMaps);
    if (activeMap.id === mapId) {
      setActiveMapId(nextMaps[0].id);
      setSelectedNodeId(null);
      setSelectedLinkId(null);
      setWalkthroughInspectorOpen(false);
      setTracedNodeIds([]);
      setTracedLinkIds([]);
    }
  };

  const handleAddHost = (node: NetworkNode, connectToNodeId?: string) => {
    if (activeMap.nodes.length >= COMMUNITY_MAX_NODES) {
      setScaleLimitNotice(
        `Community Edition supports up to ${COMMUNITY_MAX_NODES} nodes per map. Remove a host or upgrade to NetMap ENT for 5,000+ node scale.`
      );
      return;
    }
    updateActiveMap((m) => ({
      ...m,
      nodes: resolveChipOverlaps([...m.nodes, node]),
      links: connectToNodeId
        ? [
            ...m.links,
            {
              id: `link-${Date.now()}`,
              source: connectToNodeId,
              target: node.id,
              type: 'ethernet',
              bandwidth: '1G',
            },
          ]
        : m.links,
    }));
    setSelectedNodeId(node.id);
    setActiveView('topology');
  };

  const handleCommitNodesAndLinks = (
    nodes: NetworkNode[],
    links: NetworkLink[],
    mode: 'merge' | 'new',
    mapTitle?: string,
    options?: { enableDaemon?: boolean }
  ) => {
    if (mode === 'new') {
      const cappedNodes = nodes.slice(0, COMMUNITY_MAX_NODES);
      const allowedIds = new Set(cappedNodes.map((n) => n.id));
      const cappedLinks = links.filter((l) => allowedIds.has(l.source) && allowedIds.has(l.target));
      if (nodes.length > COMMUNITY_MAX_NODES) {
        setScaleLimitNotice(
          `Imported ${COMMUNITY_MAX_NODES} of ${nodes.length} hosts (Community Edition limit is ${COMMUNITY_MAX_NODES} nodes per map). NetMap ENT supports 5,000+ nodes across distributed collectors.`
        );
      }
      const laidOutNodes = applyTopologyLayout(cappedNodes, cappedLinks, 'radial');
      const newMap: TopologyMap = {
        id: `map-${Date.now()}`,
        name: mapTitle || `Discovered Map ${maps.length + 1}`,
        description: 'Generated from network discovery or scan import.',
        updatedAt: new Date().toISOString(),
        layoutMode: 'radial',
        nodes: laidOutNodes,
        links: cappedLinks,
      };
      const nextMaps = [...maps, newMap];
      setMaps(nextMaps);
      setActiveMapId(newMap.id);

      if (options?.enableDaemon) {
        const nextBg: BackgroundMonitorConfig = {
          ...backgroundMonitor,
          enabled: true,
          mapId: newMap.id,
        };
        setBackgroundMonitor(nextBg);
        void (async () => {
          try {
            const res = await apiFetch('/api/workspace', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                maps: nextMaps,
                activeMapId: newMap.id,
                backgroundMonitor: nextBg,
                alertChannels,
              }),
            });
            if (res.ok) {
              const data = (await res.json()) as ServerWorkspaceResponse;
              setBackgroundMonitor(data.backgroundMonitor);
              setDaemonStatus(data.daemonStatus);
              setDaemonEvents(data.daemonEvents ?? []);
              if (data.updatedAt) setServerSyncedAt(data.updatedAt);
            }
          } catch {
            // Will retry on next workspace sync
          }
        })();
      }
    } else {
      const remaining = Math.max(0, COMMUNITY_MAX_NODES - activeMap.nodes.length);
      if (remaining === 0) {
        setScaleLimitNotice(
          `This map is already at the Community Edition limit of ${COMMUNITY_MAX_NODES} nodes. Create a new map or use NetMap ENT for larger topologies.`
        );
        return;
      }
      const acceptedNodes = nodes.slice(0, remaining);
      if (nodes.length > remaining) {
        setScaleLimitNotice(
          `Merged ${acceptedNodes.length} of ${nodes.length} hosts to stay within the ${COMMUNITY_MAX_NODES}-node Community Edition limit.`
        );
      }
      const laidOutNodes = applyTopologyLayout(acceptedNodes, links, 'radial');
      updateActiveMap((m) => {
        const mergedNodes = [...m.nodes, ...laidOutNodes].slice(0, COMMUNITY_MAX_NODES);
        const allowedIds = new Set(mergedNodes.map((n) => n.id));
        const mergedLinks = [...m.links, ...links].filter(
          (l) => allowedIds.has(l.source) && allowedIds.has(l.target)
        );
        return {
          ...m,
          nodes: applyTopologyLayout(mergedNodes, mergedLinks, m.layoutMode),
          links: mergedLinks,
        };
      });
    }
    setSelectedNodeId(null);
    setSelectedLinkId(null);
    setActiveView('topology');
  };

  const handleTracePath = (targetNodeId: string) => {
    const rootNode =
      activeMap.nodes.find((n) => n.role === 'cloud_gateway' || n.role === 'firewall' || n.role === 'router') ??
      activeMap.nodes[0];
    if (!rootNode || rootNode.id === targetNodeId) {
      setTracedNodeIds(rootNode ? [rootNode.id] : []);
      setTracedLinkIds([]);
      return;
    }

    // BFS shortest path from root gateway to target node
    const adj = new Map<string, Array<{ peerId: string; linkId: string }>>();
    for (const n of activeMap.nodes) adj.set(n.id, []);
    for (const l of activeMap.links) {
      adj.get(l.source)?.push({ peerId: l.target, linkId: l.id });
      adj.get(l.target)?.push({ peerId: l.source, linkId: l.id });
    }

    const visited = new Set<string>([rootNode.id]);
    const prev = new Map<string, { parentId: string; linkId: string }>();
    const queue = [rootNode.id];
    let found = false;

    while (queue.length > 0 && !found) {
      const curr = queue.shift()!;
      for (const edge of adj.get(curr) ?? []) {
        if (visited.has(edge.peerId)) continue;
        visited.add(edge.peerId);
        prev.set(edge.peerId, { parentId: curr, linkId: edge.linkId });
        if (edge.peerId === targetNodeId) {
          found = true;
          break;
        }
        queue.push(edge.peerId);
      }
    }

    if (!found) {
      setTracedNodeIds([targetNodeId]);
      setTracedLinkIds([]);
      return;
    }

    const nodePath: string[] = [];
    const linkPath: string[] = [];
    let cursor: string | undefined = targetNodeId;
    while (cursor) {
      nodePath.unshift(cursor);
      const step = prev.get(cursor);
      if (!step) break;
      linkPath.unshift(step.linkId);
      cursor = step.parentId;
    }
    setTracedNodeIds(nodePath);
    setTracedLinkIds(linkPath);
  };

  const handleResetWorkspace = () => {
    setMaps(PRESET_TOPOLOGIES);
    setActiveMapId(PRESET_TOPOLOGIES[0].id);
    setSelectedNodeId(null);
    setSelectedLinkId(null);
    setTracedNodeIds([]);
    setTracedLinkIds([]);
  };

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col bg-slate-50 dark:bg-black text-slate-900 dark:text-zinc-100">
      {!kioskMode && (
        <TopBar
          activeView={activeView}
          topologyPresentation={topologyPresentation}
          threeSceneMode={threeSceneMode}
          onSelectView={setActiveView}
          onSelectTopology2D={(style) => {
            setTopologyPresentation(style);
            setActiveView('topology');
          }}
          onSelectTopology3D={(mode) => {
            setThreeSceneMode(mode);
            setActiveView('walkthrough');
          }}
          onOpenExport={() => setShowExport(true)}
          onEnterKiosk={handleEnterKiosk}
          monitoringEnabled={monitor.config.enabled}
          monitorIssueCount={monitorIssueCount}
          packetCaptureActive={packetSniffer.capturing}
        />
      )}

      {scaleLimitNotice && (
        <div className="px-4 py-2 bg-amber-50 dark:bg-amber-950/60 border-b border-amber-200 dark:border-amber-800/70 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-3">
          <span>{scaleLimitNotice}</span>
          <button
            type="button"
            onClick={() => setScaleLimitNotice(null)}
            className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-[11px] font-medium shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <main className="flex-1 flex min-h-0 overflow-hidden">
        {activeView === 'topology' && (
          <>
            <TopologyCanvas
              map={activeMap}
              maps={maps}
              selectedNodeId={selectedNodeId}
              selectedLinkId={selectedLinkId}
              tracedPathNodeIds={tracedNodeIds}
              tracedPathLinkIds={tracedLinkIds}
              isDark={isDark}
              onToggleTheme={() => setIsDark((d) => !d)}
              onSelectMap={(id) => {
                setActiveMapId(id);
                setSelectedNodeId(null);
                setSelectedLinkId(null);
                setTracedNodeIds([]);
                setTracedLinkIds([]);
              }}
              onCreateNewMap={handleCreateNewMap}
              onDeleteMap={handleDeleteMap}
              onSelectNode={setSelectedNodeId}
              onSelectLink={setSelectedLinkId}
              onMoveNode={handleMoveNode}
              onAddLink={handleAddLink}
              onChangeLayout={handleChangeLayout}
              onOpenAddHost={() => setShowAddHost(true)}
              onJumpToDiscover={() => setActiveView('discover')}
              onJumpToImport={() => setActiveView('import')}
              onClearTrace={() => {
                setTracedNodeIds([]);
                setTracedLinkIds([]);
              }}
              presentationStyle={topologyPresentation}
              onChangePresentationStyle={setTopologyPresentation}
              onOpen3DLayerStack={() => {
                setThreeSceneMode('layers');
                setActiveView('walkthrough');
              }}
              kioskMode={kioskMode}
            />

            {!kioskMode && (selectedNode || selectedLink) && (
              <HostInspector
                node={selectedNode}
                link={selectedLink}
                allNodes={activeMap.nodes}
                allLinks={activeMap.links}
                defaultThresholdMs={monitor.config.defaultThresholdMs}
                checkingMonitor={monitor.checking}
                onRunMonitorCheck={(id) => void monitor.checkSingleNode(id)}
                onClose={() => {
                  setSelectedNodeId(null);
                  setSelectedLinkId(null);
                }}
                onUpdateNode={handleUpdateNode}
                onDeleteNode={handleDeleteNode}
                onUpdateLink={handleUpdateLink}
                onDeleteLink={handleDeleteLink}
                onTracePathToNode={handleTracePath}
                onCapturePacketsForNode={(targetNode) => {
                  packetSniffer.focusNodeForCapture(targetNode);
                  setActiveView('packets');
                }}
                onSelectNode={(id) => {
                  setSelectedLinkId(null);
                  setSelectedNodeId(id);
                }}
              />
            )}
          </>
        )}

        {activeView === 'walkthrough' && (
          <>
            <Suspense
              fallback={
                <div className="flex-1 flex items-center justify-center bg-slate-100 dark:bg-neutral-950 text-xs text-slate-600 dark:text-zinc-400">
                  Building 3D topology environment...
                </div>
              }
            >
              <Walkthrough3DView
                map={activeMap}
                maps={maps}
                selectedNodeId={selectedNodeId}
                inspectorOpen={walkthroughInspectorOpen && Boolean(selectedNode)}
                isDark={isDark}
                onSelectMap={(id) => {
                  setActiveMapId(id);
                  setSelectedNodeId(null);
                  setSelectedLinkId(null);
                  setWalkthroughInspectorOpen(false);
                  setTracedNodeIds([]);
                  setTracedLinkIds([]);
                }}
                onDeleteMap={handleDeleteMap}
                onSelectNode={(id) => {
                  setSelectedLinkId(null);
                  setSelectedNodeId(id);
                  setWalkthroughInspectorOpen(Boolean(id));
                }}
                onToggleInspector={(open) => {
                  setWalkthroughInspectorOpen((prev) => (typeof open === 'boolean' ? open : !prev));
                }}
                sceneMode={threeSceneMode}
                onChangeSceneMode={setThreeSceneMode}
                kioskMode={kioskMode}
              />
            </Suspense>

            {!kioskMode && walkthroughInspectorOpen && selectedNode && (
              <HostInspector
                node={selectedNode}
                link={null}
                allNodes={activeMap.nodes}
                allLinks={activeMap.links}
                defaultThresholdMs={monitor.config.defaultThresholdMs}
                checkingMonitor={monitor.checking}
                onRunMonitorCheck={(id) => void monitor.checkSingleNode(id)}
                onClose={() => setWalkthroughInspectorOpen(false)}
                onUpdateNode={handleUpdateNode}
                onDeleteNode={(id) => {
                  handleDeleteNode(id);
                  setWalkthroughInspectorOpen(false);
                }}
                onUpdateLink={handleUpdateLink}
                onDeleteLink={handleDeleteLink}
                onTracePathToNode={(id) => {
                  handleTracePath(id);
                  setActiveView('topology');
                }}
                onCapturePacketsForNode={(targetNode) => {
                  packetSniffer.focusNodeForCapture(targetNode);
                  setWalkthroughInspectorOpen(false);
                  setActiveView('packets');
                }}
                onSelectNode={(id) => {
                  setSelectedLinkId(null);
                  setSelectedNodeId(id);
                  setWalkthroughInspectorOpen(true);
                }}
              />
            )}
          </>
        )}

        {activeView === 'monitor' && (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-black text-xs text-slate-500 dark:text-zinc-400">
                Loading monitor console...
              </div>
            }
          >
            <MonitorView
              map={activeMap}
              maps={maps}
              config={monitor.config}
              events={combinedMonitorEvents}
              checking={monitor.checking}
              checkingNodeIds={monitor.checkingNodeIds}
              lastSweepAt={monitor.lastSweepAt}
              lastSweepDurationMs={monitor.lastSweepDurationMs}
              probeCapability={monitor.probeCapability}
              sweepNotice={monitor.sweepNotice}
              backgroundMonitor={backgroundMonitor}
              snmpTelemetry={snmpTelemetry}
              alertChannels={alertChannels}
              daemonStatus={daemonStatus}
              cloudRuntime={cloudRuntime}
              serverSyncedAt={serverSyncedAt}
              onUpdateConfig={monitor.setConfig}
              onRunSweep={() => void monitor.runMonitorSweep()}
              onCheckSingleNode={(id) => void monitor.checkSingleNode(id)}
              onUpdateNode={handleUpdateNode}
              onClearEvents={handleClearAllMonitorEvents}
              onInspectNode={(id) => {
                setSelectedNodeId(id);
                setSelectedLinkId(null);
                setActiveView('topology');
              }}
              onJumpToDiscover={() => setActiveView('discover')}
              onSaveDaemonAndAlerts={handleSaveDaemonAndAlerts}
              onTriggerDaemonSweep={handleTriggerDaemonSweep}
              onTestAlertChannel={handleTestAlertChannel}
            />
          </Suspense>
        )}

        {activeView === 'packets' && (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-black text-xs text-slate-500 dark:text-zinc-400">
                Loading packet analyzer...
              </div>
            }
          >
            <PacketSnifferView
              map={activeMap}
              packets={packetSniffer.packets}
              timeline={packetSniffer.timeline}
              capturing={packetSniffer.capturing}
              captureSource={packetSniffer.captureSource}
              liveCapability={packetSniffer.liveCapability}
              liveInterface={packetSniffer.liveInterface}
              livePreset={packetSniffer.livePreset}
              liveHostFilter={packetSniffer.liveHostFilter}
              livePortFilter={packetSniffer.livePortFilter}
              liveStatusMessage={packetSniffer.liveStatusMessage}
              focusNodeId={packetSniffer.focusNodeId}
              displayFilter={packetSniffer.displayFilter}
              profile={packetSniffer.profile}
              speedMultiplier={packetSniffer.speedMultiplier}
              interfaceId={packetSniffer.interfaceId}
              interfaces={packetSniffer.interfaces}
              onChangeCaptureSource={packetSniffer.setCaptureSource}
              onChangeLiveInterface={packetSniffer.setLiveInterface}
              onChangeLivePreset={packetSniffer.setLivePreset}
              onChangeLiveHostFilter={packetSniffer.setLiveHostFilter}
              onChangeLivePortFilter={packetSniffer.setLivePortFilter}
              onChangeDisplayFilter={packetSniffer.setDisplayFilter}
              onFocusNodeForCapture={packetSniffer.focusNodeForCapture}
              onRefreshLiveCapability={() => void packetSniffer.refreshLiveCapability()}
              onChangeProfile={packetSniffer.setProfile}
              onChangeSpeed={packetSniffer.setSpeedMultiplier}
              onChangeInterface={packetSniffer.setInterfaceId}
              onToggleCapturing={packetSniffer.toggleCapturing}
              onCaptureBurst={packetSniffer.captureBurst}
              onClearBuffer={packetSniffer.clearBuffer}
              onInspectNode={(id) => {
                setSelectedNodeId(id);
                setSelectedLinkId(null);
                setActiveView('topology');
              }}
            />
          </Suspense>
        )}

        {activeView === 'inventory' && (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-black text-xs text-slate-500 dark:text-zinc-400">
                Loading inventory table...
              </div>
            }
          >
            <InventoryView
              map={activeMap}
              onInspectNode={(id) => {
                setSelectedNodeId(id);
                setSelectedLinkId(null);
                setActiveView('topology');
              }}
              onOpenAddHost={() => {
                setActiveView('topology');
                setShowAddHost(true);
              }}
            />
          </Suspense>
        )}

        {activeView === 'discover' && (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-black text-xs text-slate-500 dark:text-zinc-400">
                Loading discovery console...
              </div>
            }
          >
            <DiscoveryView
              existingNodes={activeMap.nodes}
              onCommitDiscovered={handleCommitNodesAndLinks}
              onJumpToMonitor={() => setActiveView('monitor')}
            />
          </Suspense>
        )}

        {activeView === 'import' && (
          <Suspense
            fallback={
              <div className="flex-1 flex items-center justify-center bg-slate-50 dark:bg-black text-xs text-slate-500 dark:text-zinc-400">
                Loading import tools...
              </div>
            }
          >
            <ImportView onCommitImported={handleCommitNodesAndLinks} />
          </Suspense>
        )}
      </main>

      {showAddHost && (
        <AddHostModal
          existingNodes={activeMap.nodes}
          onClose={() => setShowAddHost(false)}
          onAddHost={handleAddHost}
        />
      )}

      {showExport && (
        <ExportModal
          map={activeMap}
          isDark={isDark}
          defaultThreeSceneMode={activeView === 'walkthrough' ? threeSceneMode : 'layers'}
          onClose={() => setShowExport(false)}
          onResetWorkspace={handleResetWorkspace}
        />
      )}

      {authLocked && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4">
          <form
            onSubmit={handleUnlockServer}
            className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-2xl p-6 space-y-4"
          >
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-zinc-100">
                FyxOr NetMap Server Locked
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400 mt-1">
                Enter the server passcode configured in <span className="font-mono">FYXOR_ADMIN_PASSWORD</span> to access saved maps, SNMP discovery, and live packet capture.
              </p>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 dark:text-zinc-300 mb-1">
                Server Passcode
              </label>
              <input
                type="password"
                autoFocus
                autoComplete="current-password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="Enter passcode..."
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
            </div>
            {authError && (
              <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-md px-3 py-2">
                {authError}
              </div>
            )}
            <button
              type="submit"
              disabled={authSubmitting || !passcodeInput.trim()}
              className="w-full h-9 rounded-lg bg-slate-900 dark:bg-cyan-500 text-white dark:text-black text-xs font-semibold hover:bg-slate-800 dark:hover:bg-cyan-400 disabled:opacity-50 cursor-pointer"
            >
              {authSubmitting ? 'Verifying...' : 'Unlock Server'}
            </button>
          </form>
        </div>
      )}

      {kioskMode && (
        <KioskOverlay
          map={activeMap}
          stage={kioskStage}
          autoCycle={kioskAutoCycle}
          cycleSec={kioskCycleSec}
          onSelectStage={applyKioskStage}
          onToggleAutoCycle={() => setKioskAutoCycle((prev) => !prev)}
          onChangeCycleSec={setKioskCycleSec}
          onExit={handleExitKiosk}
        />
      )}

      <OfflineBanner />
    </div>
  );
}
