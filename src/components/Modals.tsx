import React, { useEffect, useState } from 'react';
import { Box, Check, Copy, Download, Globe, Loader2, MonitorDown, Terminal, X } from 'lucide-react';
import type { DeviceRole, NetworkNode, NodeStatus, OsFamily, TopologyMap } from '../types/network';
import { OS_LABELS, ROLE_LABELS } from './DeviceIcon';
import { deriveSubnetFromIp, exportTopologyAsMarkdown, exportTopologyAsSvg } from '../utils/parsers';
import { triggerProtectedDownload } from '../utils/authClient';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { ThreeSceneMode } from '../three/buildTopologyWorld';
import { DEPLOY_COMMANDS } from './SelfHostQuickstartPanel';

declare const __APP_VERSION__: string;
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.7.2';

interface AddHostModalProps {
  existingNodes: NetworkNode[];
  onClose: () => void;
  onAddHost: (node: NetworkNode, connectToNodeId?: string) => void;
}

export function AddHostModal({ existingNodes, onClose, onAddHost }: AddHostModalProps) {
  const [hostname, setHostname] = useState('app-node-01');
  const [ip, setIp] = useState('10.20.0.80');
  const [subnet, setSubnet] = useState('');
  const [role, setRole] = useState<DeviceRole>('server');
  const [os, setOs] = useState<OsFamily>('linux');
  const [status, setStatus] = useState<NodeStatus>('up');
  const [portsRaw, setPortsRaw] = useState('22/ssh, 443/https');
  const [parentId, setParentId] = useState(existingNodes[0]?.id ?? '');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const sanitizeField = (val: string, maxLen: number) =>
      val.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);

    const cleanIp = sanitizeField(ip, 64);
    const cleanHost = sanitizeField(hostname, 128) || cleanIp;
    const cleanSubnet = sanitizeField(subnet, 64) || deriveSubnetFromIp(cleanIp);
    if (!cleanHost || !cleanIp) return;

    const services = portsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 64)
      .map((entry) => {
        const [portStr, svcName] = entry.split('/');
        const port = Number(portStr);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
        return {
          port,
          protocol: 'tcp' as const,
          service: sanitizeField(svcName ?? '', 40) || 'tcp',
          state: 'open' as const,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const parent = existingNodes.find((n) => n.id === parentId);
    const node: NetworkNode = {
      id: `host-${Date.now()}`,
      hostname: cleanHost,
      ip: cleanIp,
      subnet: cleanSubnet,
      role,
      os,
      status,
      services,
      x: parent ? parent.x + Math.round((Math.random() - 0.5) * 200) : 600,
      y: parent ? parent.y + 130 : 340,
    };
    onAddHost(node, parentId || undefined);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-host-modal-title"
        className="w-full max-w-md bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between">
          <h2 id="add-host-modal-title" className="font-display text-base font-semibold text-slate-900 dark:text-white">
            Add Host to Topology
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1">
                Hostname
              </label>
              <input
                type="text"
                required
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                IP Address
              </label>
              <input
                type="text"
                required
                value={ip}
                onChange={(e) => setIp(e.target.value)}
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Role
              </label>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as DeviceRole)}
                className="w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs"
              >
                {(Object.keys(ROLE_LABELS) as DeviceRole[]).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                OS
              </label>
              <select
                value={os}
                onChange={(e) => setOs(e.target.value as OsFamily)}
                className="w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs"
              >
                {(Object.keys(OS_LABELS) as OsFamily[]).map((o) => (
                  <option key={o} value={o}>
                    {OS_LABELS[o]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Status
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as NodeStatus)}
                className="w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs"
              >
                <option value="up">Up</option>
                <option value="degraded">Degraded</option>
                <option value="down">Down</option>
                <option value="unknown">Unknown</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Subnet (optional)
              </label>
              <input
                type="text"
                value={subnet}
                onChange={(e) => setSubnet(e.target.value)}
                placeholder="Auto from IP"
                className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                Connect Uplink To
              </label>
              <select
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className="w-full h-9 px-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs"
              >
                <option value="">None (Standalone)</option>
                {existingNodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.hostname} ({n.ip})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Open Ports (comma-separated)
            </label>
            <input
              type="text"
              value={portsRaw}
              onChange={(e) => setPortsRaw(e.target.value)}
              placeholder="22/ssh, 80/http, 443/https"
              className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-xs"
            />
          </div>

          <div className="pt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-slate-200 dark:border-neutral-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-50 dark:hover:bg-neutral-900 text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="h-9 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
            >
              Add Host
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface ExportModalProps {
  map: TopologyMap;
  isDark: boolean;
  defaultThreeSceneMode?: ThreeSceneMode;
  onClose: () => void;
  onResetWorkspace: () => void;
}

export function ExportModal({
  map,
  isDark,
  defaultThreeSceneMode = 'layers',
  onClose,
  onResetWorkspace,
}: ExportModalProps) {
  const [copied, setCopied] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [selfHostCmdTab, setSelfHostCmdTab] = useState<'docker_run' | 'docker_compose' | 'linux_tarball'>('docker_run');
  const [exportSceneMode, setExportSceneMode] = useState<ThreeSceneMode>(defaultThreeSceneMode);
  const [exporting3d, setExporting3d] = useState<'glb' | 'html' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const { isInstallable, isInstalled, install } = usePWAInstall();

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const downloadBlob = (content: BlobPart, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const slug =
    map.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'fyxor-topology';

  const handleExportGlb = async () => {
    setExportError(null);
    setExporting3d('glb');
    try {
      const { exportTopologyAsGlb } = await import('../three/export3d');
      const glbBytes = await exportTopologyAsGlb(map, isDark, exportSceneMode);
      const suffix = exportSceneMode === 'layers' ? '3d-layer-stack' : '3d-campus';
      downloadBlob(glbBytes as BlobPart, `${slug}-${suffix}.glb`, 'model/gltf-binary');
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Failed to generate 3D GLB scene.');
    } finally {
      setExporting3d(null);
    }
  };

  const handleExportWalkHtml = async () => {
    setExportError(null);
    setExporting3d('html');
    try {
      const { exportTopologyAsWalkableHtml } = await import('../three/export3d');
      const html = await exportTopologyAsWalkableHtml(map, isDark, exportSceneMode);
      const suffix = exportSceneMode === 'layers' ? '3d-layer-stack' : '3d-walk';
      downloadBlob(html, `${slug}-${suffix}.html`, 'text/html;charset=utf-8');
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Failed to generate walkable 3D HTML scene.'
      );
    } finally {
      setExporting3d(null);
    }
  };

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(map, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setExportError('Clipboard access was blocked by the browser.');
    }
  };

  const linuxInstallCmd =
    'mkdir -p ~/fyxor-netmap && tar -xzf "$(ls -t ~/Downloads/fyxor-netmap*linux*.tar.gz | head -n1)" -C ~/fyxor-netmap && cd "$(dirname "$(find ~/fyxor-netmap -maxdepth 2 -name install-linux.sh -print -quit)")" && chmod +x install-linux.sh && ./install-linux.sh';
  const desktopEntryContent = `[Desktop Entry]
Type=Application
Name=FyxOr NetMap
GenericName=Network Topology Mapper
Comment=Interactive network topology mapper, host discovery console, and service inspector
Exec=fyxor-netmap %U
Icon=fyxor-netmap
Terminal=false
Categories=Network;System;Utility;
StartupNotify=true
StartupWMClass=FyxOr NetMap
`;

  const activeSelfHostCmd =
    selfHostCmdTab === 'linux_tarball'
      ? linuxInstallCmd
      : DEPLOY_COMMANDS[selfHostCmdTab].command;

  const handleCopySelfHostCmd = async () => {
    try {
      await navigator.clipboard.writeText(activeSelfHostCmd);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      setExportError('Clipboard access was blocked by the browser.');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        className="w-full max-w-md max-h-[90vh] flex flex-col bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-neutral-800 flex items-center justify-between shrink-0">
          <div>
            <h2 id="export-modal-title" className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Export Topology
            </h2>
            <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
              {map.name} · {map.nodes.length} host{map.nodes.length === 1 ? '' : 's'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 dark:text-zinc-400 hover:bg-slate-100 dark:hover:bg-neutral-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-3 overflow-y-auto">
          <button
            type="button"
            onClick={() => downloadBlob(exportTopologyAsSvg(map, isDark), `${slug}.svg`, 'image/svg+xml')}
            className="w-full h-11 px-4 rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-50 dark:hover:bg-neutral-900 flex items-center justify-between text-sm font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            <span>Vector Diagram (SVG)</span>
            <Download className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
          </button>

          <div className="rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900/60 p-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-slate-600 dark:text-zinc-400">
                3D Export Scene
              </span>
              <div className="inline-flex rounded-md border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 p-0.5">
                <button
                  type="button"
                  onClick={() => setExportSceneMode('layers')}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded cursor-pointer transition-colors ${
                    exportSceneMode === 'layers'
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  3D Layer Stack
                </button>
                <button
                  type="button"
                  onClick={() => setExportSceneMode('floor')}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded cursor-pointer transition-colors ${
                    exportSceneMode === 'floor'
                      ? 'bg-slate-900 text-white dark:bg-neutral-700 dark:text-white'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  3D Campus
                </button>
              </div>
            </div>

            <button
              type="button"
              disabled={exporting3d !== null}
              onClick={handleExportWalkHtml}
              className="w-full h-10 px-3.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-800 dark:text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-60 flex items-center justify-between text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
            >
              <span className="flex items-center gap-2">
                <Globe className="w-4 h-4" />
                {exporting3d === 'html'
                  ? 'Building Standalone 3D Scene...'
                  : `Interactive ${exportSceneMode === 'layers' ? '3D Layer Stack' : '3D Campus'} (HTML)`}
              </span>
              {exporting3d === 'html' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              disabled={exporting3d !== null}
              onClick={handleExportGlb}
              className="w-full h-10 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:bg-slate-50 dark:hover:bg-neutral-900 disabled:opacity-60 flex items-center justify-between text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
            >
              <span className="flex items-center gap-2">
                <Box className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
                {exporting3d === 'glb'
                  ? 'Generating 3D GLB Model...'
                  : `${exportSceneMode === 'layers' ? '3D Layer Stack' : '3D Campus'} Model (GLB)`}
              </span>
              {exporting3d === 'glb' ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-500 dark:text-zinc-400" />
              ) : (
                <Download className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
              )}
            </button>
          </div>

          {exportError && (
            <div className="px-3 py-2 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
              {exportError}
            </div>
          )}

          <button
            type="button"
            onClick={() => downloadBlob(JSON.stringify(map, null, 2), `${slug}.json`, 'application/json')}
            className="w-full h-11 px-4 rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-50 dark:hover:bg-neutral-900 flex items-center justify-between text-sm font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            <span>FyxOr NetMap Topology Data (JSON)</span>
            <Download className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
          </button>

          <button
            type="button"
            onClick={() => downloadBlob(exportTopologyAsMarkdown(map), `${slug}-inventory.md`, 'text/markdown')}
            className="w-full h-11 px-4 rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-50 dark:hover:bg-neutral-900 flex items-center justify-between text-sm font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            <span>Host Inventory Report (Markdown)</span>
            <Download className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
          </button>

          <button
            type="button"
            onClick={handleCopyJson}
            className="w-full h-11 px-4 rounded-lg bg-slate-900 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 hover:bg-slate-800 text-white flex items-center justify-center gap-2 text-sm font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
          >
            {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied JSON to Clipboard' : 'Copy Topology JSON'}
          </button>

          <div className="pt-3 border-t border-slate-200 dark:border-neutral-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900 dark:text-zinc-100">
                Self-Host Quick Deploy (v{APP_VERSION})
              </div>
              <div className="inline-flex rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 p-0.5 text-[11px]">
                {(
                  [
                    ['docker_run', 'Docker'],
                    ['docker_compose', 'Compose'],
                    ['linux_tarball', 'Linux'],
                  ] as const
                ).map(([tabKey, label]) => (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => {
                      setSelfHostCmdTab(tabKey);
                      setCopiedCmd(false);
                    }}
                    className={`px-2 py-0.5 rounded font-medium cursor-pointer ${
                      selfHostCmdTab === tabKey
                        ? 'bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-xs'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="relative rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-black/60">
              <pre className="p-2.5 pr-20 text-[11px] leading-relaxed font-mono text-slate-700 dark:text-zinc-300 overflow-x-auto max-h-32">
                <code>{activeSelfHostCmd}</code>
              </pre>
              <button
                type="button"
                onClick={handleCopySelfHostCmd}
                className="absolute top-2 right-2 h-7 px-2 rounded-md border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-[11px] font-medium text-slate-700 dark:text-zinc-200 flex items-center gap-1 cursor-pointer"
              >
                {copiedCmd ? (
                  <>
                    <Check className="w-3 h-3 text-emerald-500" />
                    Copied
                  </>
                ) : (
                  <>
                    <Terminal className="w-3 h-3 text-slate-500" />
                    Copy
                  </>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={() => void triggerProtectedDownload(`/api/download/fyxor-netmap.zip?v=${APP_VERSION}`, `fyxor-netmap-v${APP_VERSION}.zip`)}
              className="w-full h-10 px-4 rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 flex items-center justify-between text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
            >
              <span>Download Full App Source &amp; Build (.zip)</span>
              <Download className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => void triggerProtectedDownload(`/api/download/linux-bundle.tar.gz?v=${APP_VERSION}`, `fyxor-netmap-linux-v${APP_VERSION}.tar.gz`)}
              className="w-full h-10 px-4 rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-50 dark:hover:bg-neutral-900 text-slate-800 dark:text-zinc-200 flex items-center justify-between text-xs font-medium cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
            >
              <span>Download Local Linux Installer (.tar.gz)</span>
              <Download className="w-4 h-4 text-slate-500 dark:text-zinc-400" />
            </button>

            {isInstallable && !isInstalled && (
              <button
                type="button"
                onClick={install}
                className="w-full h-10 px-4 rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-50 dark:hover:bg-neutral-900 flex items-center justify-between text-xs font-medium cursor-pointer"
              >
                <span>Install Browser App Window (PWA)</span>
                <MonitorDown className="w-4 h-4 text-slate-500" />
              </button>
            )}

            <button
              type="button"
              onClick={() => downloadBlob(desktopEntryContent, 'fyxor-netmap.desktop', 'application/x-desktop')}
              className="w-full h-10 px-4 rounded-lg border border-slate-200 dark:border-neutral-800 hover:bg-slate-50 dark:hover:bg-neutral-900 flex items-center justify-between text-xs font-medium cursor-pointer"
            >
              <span>Linux Launcher Entry (.desktop)</span>
              <Download className="w-4 h-4 text-slate-500" />
            </button>
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-neutral-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Changes auto-save in browser storage</span>
            <button
              type="button"
              onClick={() => {
                onResetWorkspace();
                onClose();
              }}
              className="text-red-600 dark:text-red-400 hover:underline font-medium cursor-pointer"
            >
              Reset Presets
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
