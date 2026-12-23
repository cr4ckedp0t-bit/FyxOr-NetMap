import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  ChevronDown,
  Compass,
  Cpu,
  DraftingCompass,
  Layers,
  Radar,
  Radio,
  Server,
  Tv,
  Upload,
} from 'lucide-react';
import type { PresentationStyle } from './TopologyCanvas';
import type { ThreeSceneMode } from '../three/buildTopologyWorld';

declare const __APP_VERSION__: string;

const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.7.2';

export type WorkspaceView = 'topology' | 'walkthrough' | 'monitor' | 'packets' | 'inventory' | 'discover' | 'import';

interface TopBarProps {
  activeView: WorkspaceView;
  topologyPresentation: PresentationStyle;
  threeSceneMode: ThreeSceneMode;
  onSelectView: (view: WorkspaceView) => void;
  onSelectTopology2D: (style: PresentationStyle) => void;
  onSelectTopology3D: (mode: ThreeSceneMode) => void;
  onOpenExport: () => void;
  onEnterKiosk: () => void;
  monitoringEnabled?: boolean;
  monitorIssueCount?: number;
  packetCaptureActive?: boolean;
}

export function TopBar({
  activeView,
  topologyPresentation,
  threeSceneMode,
  onSelectView,
  onSelectTopology2D,
  onSelectTopology3D,
  onOpenExport,
  onEnterKiosk,
  monitoringEnabled = false,
  monitorIssueCount = 0,
  packetCaptureActive = false,
}: TopBarProps) {
  const [openMenu, setOpenMenu] = useState<'topology' | 'monitor' | 'inventory' | null>(null);
  const topologyDropdownRef = useRef<HTMLDivElement>(null);
  const monitorDropdownRef = useRef<HTMLDivElement>(null);
  const inventoryDropdownRef = useRef<HTMLDivElement>(null);

  const isTopologyGroupActive = activeView === 'topology' || activeView === 'walkthrough';
  const isMonitorGroupActive = activeView === 'monitor' || activeView === 'packets';
  const isInventoryGroupActive = activeView === 'inventory' || activeView === 'discover' || activeView === 'import';
  const topologyMenuOpen = openMenu === 'topology';
  const monitorMenuOpen = openMenu === 'monitor';
  const inventoryMenuOpen = openMenu === 'inventory';

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      const inTopology = topologyDropdownRef.current?.contains(target) ?? false;
      const inMonitor = monitorDropdownRef.current?.contains(target) ?? false;
      const inInventory = inventoryDropdownRef.current?.contains(target) ?? false;
      if (!inTopology && !inMonitor && !inInventory) {
        setOpenMenu(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpenMenu(null);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openMenu]);

  return (
    <header className="relative z-40 h-14 shrink-0 border-b border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-6 flex items-center justify-between gap-8">
      <button
        type="button"
        onClick={() => {
          setOpenMenu(null);
          onSelectView('topology');
        }}
        className="flex items-baseline gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 rounded"
      >
        <span className="font-display text-lg font-bold tracking-normal [word-spacing:0.24em] text-slate-900 dark:text-white">
          FyxOr NetMap
        </span>
        <span className="font-mono text-xs font-semibold tabular-nums text-blue-600 dark:text-sky-400">
          v{APP_VERSION}
        </span>
      </button>

      <nav className="flex items-center gap-6" aria-label="Primary">
        <div ref={topologyDropdownRef} className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={topologyMenuOpen}
            onClick={() => setOpenMenu((curr) => (curr === 'topology' ? null : 'topology'))}
            className={`py-1.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
              isTopologyGroupActive
                ? 'border-cyan-500 text-slate-950 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            Topology
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-150 ${
                topologyMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {topologyMenuOpen && (
            <div
              role="menu"
              aria-label="Topology Views"
              className="absolute left-0 top-full mt-2 w-64 rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl py-1.5 z-50"
            >
              <div className="px-3 pt-1.5 pb-1 text-[10px] font-mono uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                2D Canvas
              </div>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'topology' && topologyPresentation === 'blueprint'}
                onClick={() => {
                  onSelectTopology2D('blueprint');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-500 ${
                  activeView === 'topology' && topologyPresentation === 'blueprint'
                    ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <DraftingCompass className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight">2D Blueprint</div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    Orthogonal schematic drafting map
                  </div>
                </div>
                {activeView === 'topology' && topologyPresentation === 'blueprint' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                )}
              </button>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'topology' && topologyPresentation === 'circuit'}
                onClick={() => {
                  onSelectTopology2D('circuit');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cyan-500 ${
                  activeView === 'topology' && topologyPresentation === 'circuit'
                    ? 'bg-cyan-50 dark:bg-cyan-950/50 text-cyan-800 dark:text-cyan-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Cpu className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight">2D Circuit</div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    Black silicon topology canvas
                  </div>
                </div>
                {activeView === 'topology' && topologyPresentation === 'circuit' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                )}
              </button>

              <div className="my-1.5 border-t border-slate-100 dark:border-neutral-800" />

              <div className="px-3 pt-1 pb-1 text-[10px] font-mono uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                3D Walk
              </div>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'walkthrough' && threeSceneMode === 'floor'}
                onClick={() => {
                  onSelectTopology3D('floor');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  activeView === 'walkthrough' && threeSceneMode === 'floor'
                    ? 'bg-cyan-50 dark:bg-cyan-950/50 text-cyan-800 dark:text-cyan-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Compass className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight">3D Campus Walk</div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    Walkable floor &amp; flyover view
                  </div>
                </div>
                {activeView === 'walkthrough' && threeSceneMode === 'floor' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                )}
              </button>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'walkthrough' && threeSceneMode === 'layers'}
                onClick={() => {
                  onSelectTopology3D('layers');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  activeView === 'walkthrough' && threeSceneMode === 'layers'
                    ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Layers className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight">3D Layer Stack</div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    4-tier glass blueprint stack
                  </div>
                </div>
                {activeView === 'walkthrough' && threeSceneMode === 'layers' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                )}
              </button>
            </div>
          )}
        </div>

        <div ref={monitorDropdownRef} className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={monitorMenuOpen}
            onClick={() => setOpenMenu((curr) => (curr === 'monitor' ? null : 'monitor'))}
            className={`py-1.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
              isMonitorGroupActive
                ? 'border-cyan-500 text-slate-950 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            Monitor
            {monitorIssueCount > 0 && (
              <span className="font-mono text-xs tabular-nums text-amber-600 dark:text-amber-400">
                ({monitorIssueCount})
              </span>
            )}
            {monitorIssueCount === 0 && packetCaptureActive && (
              <span className="font-mono text-[11px] text-cyan-600 dark:text-cyan-400">
                Live
              </span>
            )}
            {monitorIssueCount === 0 && !packetCaptureActive && monitoringEnabled && (
              <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                On
              </span>
            )}
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-150 ${
                monitorMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {monitorMenuOpen && (
            <div
              role="menu"
              aria-label="Monitoring Views"
              className="absolute left-0 top-full mt-2 w-64 rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl py-1.5 z-50"
            >
              <div className="px-3 pt-1.5 pb-1 text-[10px] font-mono uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                Telemetry &amp; Capture
              </div>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'monitor'}
                onClick={() => {
                  onSelectView('monitor');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  activeView === 'monitor'
                    ? 'bg-cyan-50 dark:bg-cyan-950/50 text-cyan-800 dark:text-cyan-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Activity className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight flex items-center gap-1.5">
                    <span>Monitor</span>
                    {monitorIssueCount > 0 && (
                      <span className="font-mono text-[11px] tabular-nums text-amber-600 dark:text-amber-400">
                        ({monitorIssueCount})
                      </span>
                    )}
                    {monitorIssueCount === 0 && monitoringEnabled && (
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        On
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    Host health, latency &amp; alerts
                  </div>
                </div>
                {activeView === 'monitor' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                )}
              </button>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'packets'}
                onClick={() => {
                  onSelectView('packets');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  activeView === 'packets'
                    ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Radio className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight flex items-center gap-1.5">
                    <span>Packets</span>
                    {packetCaptureActive && (
                      <span className="font-mono text-[10px] text-cyan-600 dark:text-cyan-400">
                        Live
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    Live packet capture &amp; inspection
                  </div>
                </div>
                {activeView === 'packets' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                )}
              </button>
            </div>
          )}
        </div>

        <div ref={inventoryDropdownRef} className="relative">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={inventoryMenuOpen}
            onClick={() => setOpenMenu((curr) => (curr === 'inventory' ? null : 'inventory'))}
            className={`py-1.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
              isInventoryGroupActive
                ? 'border-cyan-500 text-slate-950 dark:text-white'
                : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
            }`}
          >
            Inventory
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-150 ${
                inventoryMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {inventoryMenuOpen && (
            <div
              role="menu"
              aria-label="Inventory and Discovery Views"
              className="absolute left-0 top-full mt-2 w-64 rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl py-1.5 z-50"
            >
              <div className="px-3 pt-1.5 pb-1 text-[10px] font-mono uppercase tracking-wider text-slate-400 dark:text-zinc-500">
                Assets &amp; Ingestion
              </div>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'inventory'}
                onClick={() => {
                  onSelectView('inventory');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  activeView === 'inventory'
                    ? 'bg-cyan-50 dark:bg-cyan-950/50 text-cyan-800 dark:text-cyan-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Server className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight">Inventory</div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    Host table, ports &amp; CSV export
                  </div>
                </div>
                {activeView === 'inventory' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                )}
              </button>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'discover'}
                onClick={() => {
                  onSelectView('discover');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  activeView === 'discover'
                    ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-800 dark:text-sky-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Radar className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight">Discover</div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    LAN, subnet &amp; SNMP scanner
                  </div>
                </div>
                {activeView === 'discover' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
                )}
              </button>

              <button
                type="button"
                role="menuitemradio"
                aria-checked={activeView === 'import'}
                onClick={() => {
                  onSelectView('import');
                  setOpenMenu(null);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                  activeView === 'import'
                    ? 'bg-cyan-50 dark:bg-cyan-950/50 text-cyan-800 dark:text-cyan-300'
                    : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-900'
                }`}
              >
                <Upload className="w-4 h-4 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium leading-tight">Import</div>
                  <div className="text-[11px] text-slate-500 dark:text-zinc-400 leading-tight mt-0.5">
                    Load Nmap, JSON &amp; scan files
                  </div>
                </div>
                {activeView === 'import' && (
                  <Check className="w-3.5 h-3.5 shrink-0 text-cyan-600 dark:text-cyan-400" />
                )}
              </button>
            </div>
          )}
        </div>
      </nav>

      <div className="shrink-0 flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setOpenMenu(null);
            onEnterKiosk();
          }}
          title="Launch frameless Kiosk / Wallboard mode (?kiosk=1)"
          className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
        >
          <Tv className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
          Wallboard
        </button>
        <button
          type="button"
          onClick={onOpenExport}
          className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
        >
          Export Map
        </button>
      </div>
    </header>
  );
}
