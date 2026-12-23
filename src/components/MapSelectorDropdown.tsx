import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import type { TopologyMap } from '../types/network';

interface MapSelectorDropdownProps {
  activeMap: TopologyMap;
  maps: TopologyMap[];
  onSelectMap: (mapId: string) => void;
  onDeleteMap: (mapId: string) => void;
  onCreateNewMap?: () => void;
  direction?: 'down' | 'up';
  compact?: boolean;
}

export function MapSelectorDropdown({
  activeMap,
  maps,
  onSelectMap,
  onDeleteMap,
  onCreateNewMap,
  direction = 'down',
  compact = false,
}: MapSelectorDropdownProps) {
  const [open, setOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setConfirmDeleteId(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setConfirmDeleteId(null);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const canDelete = maps.length > 1;

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Active topology map"
        onClick={() => {
          setOpen((prev) => !prev);
          setConfirmDeleteId(null);
        }}
        className={`${
          compact
            ? 'h-8 px-2.5 text-xs rounded-md border-slate-300 dark:border-neutral-700'
            : 'h-9 px-3 text-sm rounded-lg border-slate-200 dark:border-neutral-800'
        } font-medium border bg-slate-50 dark:bg-neutral-900 text-slate-900 dark:text-zinc-100 hover:bg-slate-100 dark:hover:bg-neutral-800 flex items-center justify-between gap-2.5 min-w-[190px] max-w-[280px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500`}
      >
        <span className="truncate">
          {activeMap.name} ({activeMap.nodes.length})
        </span>
        {direction === 'up' ? (
          <ChevronUp className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400 shrink-0" />
        ) : (
          <ChevronDown className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400 shrink-0" />
        )}
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Topology maps"
          className={`absolute left-0 ${
            direction === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'
          } z-30 w-72 rounded-xl border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 shadow-xl overflow-hidden`}
        >
          <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-neutral-900 py-1">
            {maps.map((m) => {
              const isActive = m.id === activeMap.id;
              const isConfirming = confirmDeleteId === m.id;

              return (
                <li key={m.id} className="px-1.5 py-0.5">
                  {isConfirming ? (
                    <div className="px-2.5 py-2 rounded-lg bg-red-50 dark:bg-red-950/30 flex items-center justify-between gap-2 text-xs">
                      <span className="text-red-800 dark:text-red-300 font-medium truncate">
                        Remove &ldquo;{m.name}&rdquo;?
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteMap(m.id);
                            setConfirmDeleteId(null);
                          }}
                          className="px-2 py-1 rounded bg-red-600 hover:bg-red-500 text-white text-[11px] font-medium cursor-pointer"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1 rounded border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-300 text-[11px] font-medium cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      className={`flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors ${
                        isActive
                          ? 'bg-slate-100 dark:bg-neutral-900 text-slate-950 dark:text-white'
                          : 'text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-neutral-900/60'
                      }`}
                    >
                      <button
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        onClick={() => {
                          onSelectMap(m.id);
                          setOpen(false);
                          setConfirmDeleteId(null);
                        }}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left cursor-pointer py-0.5"
                      >
                        <Check
                          className={`w-3.5 h-3.5 shrink-0 ${
                            isActive
                              ? 'text-cyan-600 dark:text-cyan-400 opacity-100'
                              : 'opacity-0'
                          }`}
                        />
                        <span className="truncate font-medium">{m.name}</span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-400 dark:text-zinc-500 shrink-0">
                          ({m.nodes.length})
                        </span>
                      </button>

                      {canDelete && (
                        <button
                          type="button"
                          title={`Remove ${m.name}`}
                          aria-label={`Remove ${m.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteId(m.id);
                          }}
                          className="p-1.5 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-slate-200/70 dark:hover:bg-neutral-800 shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {onCreateNewMap && (
            <div className="border-t border-slate-200 dark:border-neutral-800 p-1.5">
              <button
                type="button"
                onClick={() => {
                  onCreateNewMap();
                  setOpen(false);
                  setConfirmDeleteId(null);
                }}
                className="w-full px-2.5 py-2 rounded-lg text-xs font-medium text-cyan-700 dark:text-cyan-400 hover:bg-slate-50 dark:hover:bg-neutral-900 flex items-center gap-2 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Blank Map
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
