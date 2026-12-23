import { useEffect, useState } from 'react';
import {
  Activity,
  DraftingCompass,
  Layers,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { TopologyMap } from '../types/network';

export type KioskStage = 'blueprint' | 'layers' | 'monitor';

interface KioskOverlayProps {
  map: TopologyMap;
  stage: KioskStage;
  autoCycle: boolean;
  cycleSec: number;
  onSelectStage: (stage: KioskStage) => void;
  onToggleAutoCycle: () => void;
  onChangeCycleSec: (sec: number) => void;
  onExit: () => void;
}

const STAGES: Array<{ id: KioskStage; label: string; icon: typeof DraftingCompass }> = [
  { id: 'blueprint', label: '2D Blueprint', icon: DraftingCompass },
  { id: 'layers', label: '3D Stack', icon: Layers },
  { id: 'monitor', label: 'Monitor', icon: Activity },
];

export function KioskOverlay({
  map,
  stage,
  autoCycle,
  cycleSec,
  onSelectStage,
  onToggleAutoCycle,
  onChangeCycleSec,
  onExit,
}: KioskOverlayProps) {
  const [nowText, setNowText] = useState<string>(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowText(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const upCount = map.nodes.filter((n) => n.status === 'up').length;
  const degradedCount = map.nodes.filter((n) => n.status === 'degraded').length;
  const downCount = map.nodes.filter((n) => n.status === 'down').length;
  const expiringCerts = map.nodes.reduce((sum, node) => {
    return (
      sum +
      node.services.filter(
        (svc) => typeof svc.tlsDaysRemaining === 'number' && svc.tlsDaysRemaining <= 14
      ).length
    );
  }, 0);

  const handleToggleFullscreen = () => {
    if (typeof document === 'undefined') return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void document.documentElement.requestFullscreen?.().catch(() => {});
    }
  };

  return (
    <>
      {/* Top-Left Wallboard Health Strip */}
      <div className="fixed top-3 left-3 z-40 flex items-center gap-3 rounded-xl border border-neutral-800 bg-neutral-950/92 px-3.5 py-2 text-xs text-zinc-100 shadow-2xl backdrop-blur-sm">
        <div className="flex items-center gap-2 pr-2.5 border-r border-neutral-800">
          <span className="font-display font-bold tracking-normal text-white whitespace-nowrap">
            FyxOr NetMap
          </span>
          <span className="font-mono text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
            Wallboard
          </span>
        </div>

        <span className="font-medium text-zinc-200 max-w-[200px] truncate">{map.name}</span>

        <div className="flex items-center gap-2.5 pl-2.5 border-l border-neutral-800 font-mono tabular-nums text-[11px]">
          <span className="text-emerald-400">{upCount} up</span>
          {degradedCount > 0 && <span className="text-amber-400">{degradedCount} warn</span>}
          <span className={downCount > 0 ? 'text-rose-400 font-semibold' : 'text-zinc-500'}>
            {downCount} down
          </span>
          {expiringCerts > 0 && (
            <span className="inline-flex items-center gap-1 text-amber-300">
              <ShieldAlert className="w-3.5 h-3.5" />
              {expiringCerts} TLS
            </span>
          )}
        </div>

        <span className="pl-2.5 border-l border-neutral-800 font-mono tabular-nums text-[11px] text-zinc-400">
          {nowText}
        </span>
      </div>

      {/* Bottom-Right Subtle Wallboard Controls */}
      <div className="fixed bottom-3 right-3 z-40 flex items-center gap-1.5 rounded-xl border border-neutral-800 bg-neutral-950/90 p-1.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-sm opacity-75 hover:opacity-100 transition-opacity">
        <div className="inline-flex items-center rounded-lg bg-neutral-900 p-0.5 border border-neutral-800">
          {STAGES.map((item) => {
            const Icon = item.icon;
            const active = stage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectStage(item.id)}
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                  active
                    ? 'bg-cyan-500 text-black font-semibold'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onToggleAutoCycle}
          title={autoCycle ? 'Pause auto-rotation (Space)' : 'Resume auto-rotation (Space)'}
          className="h-7 px-2 rounded-lg border border-neutral-800 bg-neutral-900 hover:bg-neutral-800 text-zinc-200 inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer"
        >
          {autoCycle ? <Pause className="w-3 h-3 text-cyan-400" /> : <Play className="w-3 h-3 text-emerald-400" />}
          {autoCycle ? 'Auto' : 'Paused'}
        </button>

        <select
          aria-label="Wallboard rotation interval"
          value={cycleSec}
          onChange={(e) => onChangeCycleSec(Number(e.target.value) || 20)}
          className="h-7 px-1.5 rounded-lg border border-neutral-800 bg-neutral-900 font-mono text-[11px] text-zinc-300 cursor-pointer"
        >
          <option value={15}>15s</option>
          <option value={20}>20s</option>
          <option value={30}>30s</option>
          <option value={60}>60s</option>
        </select>

        <button
          type="button"
          onClick={handleToggleFullscreen}
          title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
          className="h-7 w-7 rounded-lg border border-neutral-800 bg-neutral-900 hover:bg-neutral-800 text-zinc-300 inline-flex items-center justify-center cursor-pointer"
        >
          {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
        </button>

        <button
          type="button"
          onClick={onExit}
          title="Exit Wallboard mode (Esc)"
          className="h-7 px-2 rounded-lg border border-neutral-800 bg-neutral-900 hover:bg-rose-950/70 hover:border-rose-700/60 hover:text-rose-200 text-zinc-300 inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
          Exit
        </button>
      </div>
    </>
  );
}
