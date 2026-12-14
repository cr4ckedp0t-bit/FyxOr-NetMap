import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { PRESET_TOPOLOGIES } from './data/presets';
import type { LayoutMode, NetworkLink, NetworkNode, TopologyMap } from './types/network';
import { applyTopologyLayout, resolveChipOverlaps } from './utils/layouts';
import { TopBar, type WorkspaceView } from './components/TopBar';
import { TopologyCanvas } from './components/TopologyCanvas';
import { HostInspector } from './components/HostInspector';

const Walkthrough3DView = lazy(() =>
  import('./components/Walkthrough3DView').then((mod) => ({ default: mod.Walkthrough3DView }))
);
import { MonitorView } from './components/MonitorView';
import { PacketSnifferView } from './components/PacketSnifferView';
import { DiscoveryView } from './components/DiscoveryView';
import { InventoryView } from './components/InventoryView';
import { ImportView } from './components/ImportView';
import { AddHostModal, ExportModal } from './components/Modals';
import { OfflineBanner } from './components/PWAInstallButton';

import { useNetworkMonitor } from './hooks/useNetworkMonitor';
import { usePacketSniffer } from './hooks/usePacketSniffer';
import { sanitizeImportedTopology } from './utils/parsers';

const STORAGE_KEY = 'fyxor_netmap_workspace_v2';
const LEGACY_STORAGE_KEY = 'fyxor_netmap_workspace_v1';
const THEME_KEY = 'fyxor_netmap_theme';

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
        : 'hierarchical';
    out.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 120) : 'Saved Topology',
      description: typeof item.description === 'string' ? item.description.slice(0, 300) : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt.slice(0, 48) : new Date().toISOString(),
      layoutMode,
      nodes: sanitizedGraph.nodes,
      links: sanitizedGraph.links,
    });
  }
  return out;
}

function loadInitialMaps(): TopologyMap[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeStoredMaps(JSON.parse(raw));
      if (parsed.length > 0) return parsed;
    }
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const parsed = sanitizeStoredMaps(JSON.parse(legacyRaw));
      if (parsed.length > 0) {
        const presetIds = new Set(PRESET_TOPOLOGIES.map((p) => p.id));
        const customMaps = parsed.filter((m) => !presetIds.has(m.id));
        return [...PRESET_TOPOLOGIES, ...customMaps];
      }
    }
  } catch {
    // fallback to presets
  }
  return PRESET_TOPOLOGIES;
}

export default function App() {
  const [maps, setMaps] = useState<TopologyMap[]>(loadInitialMaps);
  const [activeMapId, setActiveMapId] = useState<string>(() => loadInitialMaps()[0].id);
  const [activeView, setActiveView] = useState<WorkspaceView>('topology');
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [walkthroughInspectorOpen, setWalkthroughInspectorOpen] = useState(false);
  const [tracedNodeIds, setTracedNodeIds] = useState<string[]>([]);
  const [tracedLinkIds, setTracedLinkIds] = useState<string[]>([]);
  const [showAddHost, setShowAddHost] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [isDark, setIsDark] = useState<boolean>(() => {
    const saved = localStorage.getItem(THEME_KEY);
    return saved ? saved === 'dark' : true;
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
  }, [isDark]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(maps));
    } catch {
      // ignore storage quota failures
    }
  }, [maps]);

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

  const handleMoveNode = (nodeId: string, x: number, y: number) => {
    updateActiveMap((m) => ({
      ...m,
      nodes: m.nodes.map((n) => (n.id === nodeId ? { ...n, x, y } : n)),
    }));
  };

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
      layoutMode: 'hierarchical',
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
    mapTitle?: string
  ) => {
    const laidOutNodes = applyTopologyLayout(nodes, links, 'hierarchical');
    if (mode === 'new') {
      const newMap: TopologyMap = {
        id: `map-${Date.now()}`,
        name: mapTitle || `Discovered Map ${maps.length + 1}`,
        description: 'Generated from network discovery or scan import.',
        updatedAt: new Date().toISOString(),
        layoutMode: 'hierarchical',
        nodes: laidOutNodes,
        links,
      };
      setMaps((prev) => [...prev, newMap]);
      setActiveMapId(newMap.id);
    } else {
      updateActiveMap((m) => {
        const mergedNodes = [...m.nodes, ...laidOutNodes];
        const mergedLinks = [...m.links, ...links];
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
      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onOpenExport={() => setShowExport(true)}
        monitoringEnabled={monitor.config.enabled}
        monitorIssueCount={monitorIssueCount}
        packetCaptureActive={packetSniffer.capturing}
      />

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
            />

            {(selectedNode || selectedLink) && (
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
              />
            </Suspense>

            {walkthroughInspectorOpen && selectedNode && (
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
          <MonitorView
            map={activeMap}
            config={monitor.config}
            events={monitor.events}
            checking={monitor.checking}
            checkingNodeIds={monitor.checkingNodeIds}
            lastSweepAt={monitor.lastSweepAt}
            lastSweepDurationMs={monitor.lastSweepDurationMs}
            probeCapability={monitor.probeCapability}
            sweepNotice={monitor.sweepNotice}
            onUpdateConfig={monitor.setConfig}
            onRunSweep={() => void monitor.runMonitorSweep()}
            onCheckSingleNode={(id) => void monitor.checkSingleNode(id)}
            onUpdateNode={handleUpdateNode}
            onClearEvents={monitor.clearEvents}
            onInspectNode={(id) => {
              setSelectedNodeId(id);
              setSelectedLinkId(null);
              setActiveView('topology');
            }}
            onJumpToDiscover={() => setActiveView('discover')}
          />
        )}

        {activeView === 'packets' && (
          <PacketSnifferView
            map={activeMap}
            packets={packetSniffer.packets}
            timeline={packetSniffer.timeline}
            capturing={packetSniffer.capturing}
            profile={packetSniffer.profile}
            speedMultiplier={packetSniffer.speedMultiplier}
            interfaceId={packetSniffer.interfaceId}
            interfaces={packetSniffer.interfaces}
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
        )}

        {activeView === 'inventory' && (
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
        )}

        {activeView === 'discover' && (
          <DiscoveryView onCommitDiscovered={handleCommitNodesAndLinks} />
        )}

        {activeView === 'import' && (
          <ImportView onCommitImported={handleCommitNodesAndLinks} />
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
          onClose={() => setShowExport(false)}
          onResetWorkspace={handleResetWorkspace}
        />
      )}

      <OfflineBanner />
    </div>
  );
}
