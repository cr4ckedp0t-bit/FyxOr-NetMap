import { useState } from 'react';
import { MonitorDown, WifiOff } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="h-9 px-3 text-xs font-medium rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
      >
        <MonitorDown className="w-3.5 h-3.5" />
        Install Desktop App
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowGuide(true)}
          className="h-9 px-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-neutral-800 flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <MonitorDown className="w-3.5 h-3.5" />
          Install App
        </button>

        {showGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-sm rounded-xl bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 p-6">
              <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                Install FyxOr NetMap
              </h3>
              <p className="mt-2 text-sm text-slate-600 dark:text-zinc-400">
                Tap Share in Safari, then choose Add to Home Screen.
              </p>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-4 w-full h-9 rounded-lg bg-slate-900 dark:bg-cyan-500 dark:text-black text-white text-xs font-medium cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}

export function OfflineBanner() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-white dark:bg-neutral-950 px-3.5 py-2 text-xs font-medium text-amber-700 dark:text-amber-300">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — local maps remain editable; live probes require connectivity.</span>
    </div>
  );
}
