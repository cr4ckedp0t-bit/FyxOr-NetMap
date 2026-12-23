import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Play,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { apiFetch } from '../utils/authClient';
import type { ReadinessResponse } from '../types/network';

type DeployTab = 'docker_run' | 'docker_compose' | 'linux_systemd';

const COLLAPSE_STORAGE_KEY = 'fyxor_selfhost_quickstart_collapsed';

export const DEPLOY_COMMANDS: Record<
  DeployTab,
  { label: string; summary: string; command: string }
> = {
  docker_run: {
    label: 'Docker Run',
    summary: 'Pre-built multi-arch image (amd64 & arm64) with host networking for LAN & live NIC capture.',
    command: `docker run -d \\
  --name fyxor-netmap \\
  --restart unless-stopped \\
  --network host \\
  --cap-add NET_RAW \\
  --cap-add NET_ADMIN \\
  -e FYXOR_ALLOW_LOCAL_SCAN=1 \\
  -e FYXOR_ADMIN_PASSWORD=change-me-strong-pass \\
  -v fyxor_data:/data \\
  ghcr.io/cr4ckedp0t-bit/fyxor-netmap:latest`,
  },
  docker_compose: {
    label: 'Docker Compose',
    summary: 'Clone the repository and launch with persistent /data storage and an admin passcode.',
    command: `git clone https://github.com/cr4ckedp0t-bit/FyxOr-NetMap.git
cd FyxOr-NetMap
FYXOR_ADMIN_PASSWORD=change-me-strong-pass docker compose up -d`,
  },
  linux_systemd: {
    label: 'Linux Systemd',
    summary: 'Headless Ubuntu / Debian / Fedora installer with systemd service and self-signed HTTPS.',
    command: `git clone https://github.com/cr4ckedp0t-bit/FyxOr-NetMap.git
cd FyxOr-NetMap
chmod +x install-linux.sh
./install-linux.sh --headless --https --port 34710`,
  },
};

const FIX_COMMANDS = {
  lanScan: 'FYXOR_ALLOW_LOCAL_SCAN=1',
  tcpdumpCap: 'sudo setcap cap_net_raw,cap_net_admin=eip $(command -v tcpdump)',
  adminPass: 'FYXOR_ADMIN_PASSWORD=change-me-strong-pass',
};

interface SelfHostQuickstartPanelProps {
  backendMode: 'checking' | 'local_server' | 'local_agent' | 'cloud_only';
  cidrInput: string;
  lanScanning: boolean;
  quickMapping: boolean;
  quickMapError?: string | null;
  scanningElapsedSec: number;
  onQuickMapLan: (enableDaemon: boolean) => void;
  onJumpToMonitor?: () => void;
}

export function SelfHostQuickstartPanel({
  backendMode,
  cidrInput,
  lanScanning,
  quickMapping,
  quickMapError,
  scanningElapsedSec,
  onQuickMapLan,
  onJumpToMonitor,
}: SelfHostQuickstartPanelProps) {
  const [readiness, setReadiness] = useState<ReadinessResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deployTab, setDeployTab] = useState<DeployTab>('docker_run');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [enableDaemonAfterMap, setEnableDaemonAfterMap] = useState(true);
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(COLLAPSE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  const fetchReadiness = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/readiness', { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`Readiness check returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as ReadinessResponse;
      setReadiness(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch server readiness.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchReadiness();
  }, [fetchReadiness, backendMode]);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1800);
    } catch {
      // Clipboard blocked
    }
  };

  const initialLoading = loading && !readiness;
  const scannerReady = backendMode === 'local_server' || backendMode === 'local_agent';
  const lanReady = Boolean(readiness?.checks.lanScanEnabled || backendMode === 'local_agent');
  const captureReady = Boolean(readiness?.checks.liveCaptureReady);
  const authEnabled = Boolean(readiness?.checks.authEnabled);
  const httpsEnabled = Boolean(readiness?.checks.httpsEnabled);
  const daemonEnabled = Boolean(readiness?.checks.daemonEnabled);
  const readyCount = [lanReady, captureReady, authEnabled, daemonEnabled].filter(Boolean).length;

  const runtimeSummary = readiness
    ? [
        `v${readiness.version}`,
        `Node ${readiness.nodeVersion}`,
        readiness.cloudRuntime
          ? 'Cloud Preview'
          : backendMode === 'local_agent'
            ? 'Local Agent'
            : 'Self-Hosted Server',
        `${readyCount}/4 ready`,
      ].join(' · ')
    : loading
      ? 'Checking runtime readiness...'
      : 'Readiness unavailable';

  const activeDeploy = DEPLOY_COMMANDS[deployTab];

  return (
    <section className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl overflow-hidden">
      {/* Header row */}
      <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
            Self-Host Quickstart &amp; Readiness
          </div>
          <div className="text-xs text-slate-500 dark:text-zinc-400 font-mono tabular-nums mt-0.5">
            {runtimeSummary}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void fetchReadiness()}
            disabled={loading}
            className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium text-slate-700 dark:text-zinc-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Recheck
          </button>
          <button
            type="button"
            onClick={toggleCollapsed}
            aria-expanded={!collapsed}
            className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium text-slate-700 dark:text-zinc-200 flex items-center gap-1 cursor-pointer"
          >
            {collapsed ? (
              <>
                Expand <ChevronDown className="w-3.5 h-3.5" />
              </>
            ) : (
              <>
                Hide <ChevronUp className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          {error && (
            <div className="px-5 py-2.5 border-t border-slate-200 dark:border-neutral-800 bg-amber-500/5 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {readiness?.nodeVulnerable26 && (
            <div className="px-5 py-2.5 border-t border-amber-500/30 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                Node.js <span className="font-mono tabular-nums">{readiness.nodeVersion}</span> is affected by a V8 JSON parser issue (CVE-2026-143945). Upgrade to Node 26.15.1+ or Node 22 LTS.
              </span>
            </div>
          )}

          {/* 4-Item Live Readiness Strip (hairline divided, single elevation, zero pills) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border-t border-slate-200 dark:border-neutral-800 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 dark:divide-neutral-800">
            {/* 1. LAN Discovery */}
            <div className="p-4 flex flex-col justify-between gap-2">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    LAN Discovery
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      initialLoading
                        ? 'text-slate-500 dark:text-zinc-400'
                        : lanReady
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {initialLoading
                      ? 'Checking...'
                      : lanReady
                        ? 'Ready'
                        : readiness?.cloudRuntime
                          ? 'Cloud Preview'
                          : 'Restricted'}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-600 dark:text-zinc-300 font-mono tabular-nums truncate">
                  {initialLoading
                    ? 'Inspecting interfaces...'
                    : lanReady
                      ? cidrInput || readiness?.detectedInterfaces?.[0]?.cidr || 'Private subnet ready'
                      : readiness?.cloudRuntime
                        ? 'Deploy locally to reach LAN'
                        : 'Set env var to scan subnet'}
                </div>
              </div>
              {!initialLoading && !lanReady && !readiness?.cloudRuntime && (
                <button
                  type="button"
                  onClick={() => void copyText('fix-lan', FIX_COMMANDS.lanScan)}
                  className="text-left text-[11px] font-mono text-cyan-700 dark:text-cyan-400 hover:underline flex items-center gap-1 cursor-pointer truncate"
                  title={FIX_COMMANDS.lanScan}
                >
                  {copiedId === 'fix-lan' ? (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  ) : (
                    <Copy className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate">
                    {copiedId === 'fix-lan' ? 'Copied env var' : FIX_COMMANDS.lanScan}
                  </span>
                </button>
              )}
            </div>

            {/* 2. Live Packet Capture */}
            <div className="p-4 flex flex-col justify-between gap-2">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    Live Capture
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      initialLoading
                        ? 'text-slate-500 dark:text-zinc-400'
                        : captureReady
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : readiness?.cloudRuntime
                            ? 'text-slate-600 dark:text-zinc-400'
                            : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    {initialLoading
                      ? 'Checking...'
                      : captureReady
                        ? 'Ready'
                        : readiness?.cloudRuntime
                          ? 'Simulator'
                          : 'Setup needed'}
                  </span>
                </div>
                <div
                  className="mt-1 text-xs text-slate-600 dark:text-zinc-300 truncate"
                  title={readiness?.checks.liveCaptureReason ?? undefined}
                >
                  {initialLoading
                    ? 'Probing tcpdump...'
                    : captureReady
                      ? 'tcpdump non-root capture active'
                      : readiness?.cloudRuntime
                        ? 'Live NIC runs on Linux / Docker'
                        : readiness?.checks.liveCaptureReason || 'Grant setcap to tcpdump'}
                </div>
              </div>
              {!initialLoading && !captureReady && !readiness?.cloudRuntime && (
                <button
                  type="button"
                  onClick={() => void copyText('fix-cap', FIX_COMMANDS.tcpdumpCap)}
                  className="text-left text-[11px] font-mono text-cyan-700 dark:text-cyan-400 hover:underline flex items-center gap-1 cursor-pointer truncate"
                  title={FIX_COMMANDS.tcpdumpCap}
                >
                  {copiedId === 'fix-cap' ? (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  ) : (
                    <Copy className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate">
                    {copiedId === 'fix-cap' ? 'Copied setcap fix' : 'Copy setcap command'}
                  </span>
                </button>
              )}
            </div>

            {/* 3. Admin Passcode & HTTPS */}
            <div className="p-4 flex flex-col justify-between gap-2">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    Access Control
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      initialLoading
                        ? 'text-slate-500 dark:text-zinc-400'
                        : authEnabled
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-zinc-400'
                    }`}
                  >
                    {initialLoading ? 'Checking...' : authEnabled ? 'Protected' : 'Open LAN'}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-600 dark:text-zinc-300 truncate">
                  {initialLoading
                    ? 'Checking auth & TLS...'
                    : authEnabled
                      ? httpsEnabled
                        ? 'Passcode active · HTTPS enabled'
                        : 'Passcode active · HTTP'
                      : httpsEnabled
                        ? 'No passcode set · HTTPS enabled'
                        : 'Optional passcode not configured'}
                </div>
              </div>
              {!initialLoading && !authEnabled && (
                <button
                  type="button"
                  onClick={() => void copyText('fix-auth', FIX_COMMANDS.adminPass)}
                  className="text-left text-[11px] font-mono text-cyan-700 dark:text-cyan-400 hover:underline flex items-center gap-1 cursor-pointer truncate"
                  title={FIX_COMMANDS.adminPass}
                >
                  {copiedId === 'fix-auth' ? (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  ) : (
                    <Copy className="w-3 h-3 shrink-0" />
                  )}
                  <span className="truncate">
                    {copiedId === 'fix-auth' ? 'Copied passcode env' : FIX_COMMANDS.adminPass}
                  </span>
                </button>
              )}
            </div>

            {/* 4. 24/7 Monitor Daemon */}
            <div className="p-4 flex flex-col justify-between gap-2">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    24/7 Daemon
                  </span>
                  <span
                    className={`text-xs font-medium ${
                      initialLoading
                        ? 'text-slate-500 dark:text-zinc-400'
                        : daemonEnabled
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-600 dark:text-zinc-400'
                    }`}
                  >
                    {initialLoading ? 'Checking...' : daemonEnabled ? 'Running' : 'Paused'}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-600 dark:text-zinc-300 font-mono tabular-nums truncate">
                  {readiness
                    ? `${readiness.checks.savedMapCount} saved map${readiness.checks.savedMapCount === 1 ? '' : 's'}`
                    : 'Background uptime & TLS checks'}
                </div>
              </div>
              {onJumpToMonitor && (
                <button
                  type="button"
                  onClick={onJumpToMonitor}
                  className="text-left text-[11px] font-medium text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
                >
                  {daemonEnabled ? 'View Monitor & Alerts →' : 'Configure Daemon & Webhooks →'}
                </button>
              )}
            </div>
          </div>

          {/* One-Click Scan & Map My LAN Bar (when scanner is ready locally) */}
          {scannerReady && (
            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/40 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                    First-Run Express Setup · Target{' '}
                    <span className="font-mono tabular-nums text-cyan-700 dark:text-cyan-400">
                      {cidrInput || '192.168.1.0/24'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-zinc-400">
                    <span>Discovers live hosts and opens a new Radial 2D Blueprint map automatically.</span>
                    {backendMode === 'local_server' && (
                      <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-zinc-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={enableDaemonAfterMap}
                          onChange={(e) => setEnableDaemonAfterMap(e.target.checked)}
                          className="rounded border-slate-300 dark:border-neutral-700 accent-cyan-600"
                        />
                        <span>Enable 24/7 monitoring after mapping</span>
                      </label>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onQuickMapLan(backendMode === 'local_server' && enableDaemonAfterMap)}
                  disabled={lanScanning || !cidrInput.trim()}
                  className="h-9 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 shrink-0 cursor-pointer"
                >
                  {quickMapping ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span className="font-mono tabular-nums">
                        Mapping LAN ({scanningElapsedSec}s)...
                      </span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      Scan &amp; Map My LAN Now
                    </>
                  )}
                </button>
              </div>
              {quickMapError && (
                <div className="text-xs text-red-700 dark:text-red-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{quickMapError}</span>
                </div>
              )}
            </div>
          )}

          {/* 60-Second Self-Host Deploy Commands */}
          <div className="px-5 py-4 border-t border-slate-200 dark:border-neutral-800 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-zinc-100">
                <Terminal className="w-3.5 h-3.5 text-cyan-600 dark:text-cyan-400" />
                <span>Deploy on Your Own Machine (60-Second Setup)</span>
              </div>

              <div className="inline-flex rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 p-0.5">
                {(Object.keys(DEPLOY_COMMANDS) as DeployTab[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDeployTab(key)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                      deployTab === key
                        ? 'bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {DEPLOY_COMMANDS[key].label}
                  </button>
                ))}
              </div>
            </div>

            <div className="text-xs text-slate-500 dark:text-zinc-400">{activeDeploy.summary}</div>

            <div className="relative rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-black/60">
              <pre className="p-3 pr-24 text-[11px] leading-relaxed font-mono text-slate-800 dark:text-zinc-200 overflow-x-auto">
                <code>{activeDeploy.command}</code>
              </pre>
              <button
                type="button"
                onClick={() => void copyText(`deploy-${deployTab}`, activeDeploy.command)}
                className="absolute top-2 right-2 h-7 px-2.5 rounded-md border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-[11px] font-medium text-slate-700 dark:text-zinc-200 flex items-center gap-1.5 cursor-pointer"
              >
                {copiedId === `deploy-${deployTab}` ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    Copy
                  </>
                )}
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
