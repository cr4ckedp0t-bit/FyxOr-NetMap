declare const __APP_VERSION__: string;

const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.6.3';

export type WorkspaceView = 'topology' | 'walkthrough' | 'monitor' | 'packets' | 'inventory' | 'discover' | 'import';

interface TopBarProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
  onOpenExport: () => void;
  monitoringEnabled?: boolean;
  monitorIssueCount?: number;
  packetCaptureActive?: boolean;
}

const NAV_ITEMS: Array<{ id: WorkspaceView; label: string }> = [
  { id: 'topology', label: 'Topology' },
  { id: 'walkthrough', label: '3D Walk' },
  { id: 'monitor', label: 'Monitor' },
  { id: 'packets', label: 'Packets' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'discover', label: 'Discover' },
  { id: 'import', label: 'Import' },
];

export function TopBar({
  activeView,
  onSelectView,
  onOpenExport,
  monitoringEnabled = false,
  monitorIssueCount = 0,
  packetCaptureActive = false,
}: TopBarProps) {
  return (
    <header className="h-14 shrink-0 border-b border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 px-6 flex items-center justify-between gap-8">
      <button
        type="button"
        onClick={() => onSelectView('topology')}
        className="flex items-baseline gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 rounded"
      >
        <span className="font-display text-lg font-bold tracking-normal [word-spacing:0.24em] text-slate-900 dark:text-white">
          FyxOr NetMap
        </span>
        <span className="font-mono text-xs font-semibold tabular-nums text-blue-600 dark:text-sky-400">
          v{APP_VERSION}
        </span>
      </button>

      <nav className="flex items-center gap-6 overflow-x-auto" aria-label="Primary">
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectView(item.id)}
              className={`py-1.5 text-sm font-medium whitespace-nowrap shrink-0 border-b-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                active
                  ? 'border-cyan-500 text-slate-950 dark:text-white'
                  : 'border-transparent text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
              }`}
            >
              {item.label}
              {item.id === 'monitor' && monitorIssueCount > 0 && (
                <span className="ml-1.5 font-mono text-xs tabular-nums text-amber-600 dark:text-amber-400">
                  ({monitorIssueCount})
                </span>
              )}
              {item.id === 'monitor' && monitorIssueCount === 0 && monitoringEnabled && (
                <span className="ml-1.5 font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                  On
                </span>
              )}
              {item.id === 'packets' && packetCaptureActive && (
                <span className="ml-1.5 font-mono text-[11px] text-cyan-600 dark:text-cyan-400">
                  Live
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="shrink-0">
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
