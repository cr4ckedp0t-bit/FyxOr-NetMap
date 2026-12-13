import {
  Cloud,
  Cpu,
  Database,
  GitBranch,
  HardDrive,
  Laptop,
  Monitor,
  Network,
  Radio,
  Router,
  Server,
  Shield,
  Smartphone,
} from 'lucide-react';
import type { DeviceRole, NodeStatus, OsFamily } from '../types/network';

export function DeviceIcon({ role, className = 'w-4 h-4' }: { role: DeviceRole; className?: string }) {
  switch (role) {
    case 'router':
      return <Router className={className} />;
    case 'switch':
      return <Network className={className} />;
    case 'firewall':
      return <Shield className={className} />;
    case 'database':
      return <Database className={className} />;
    case 'load_balancer':
      return <GitBranch className={className} />;
    case 'workstation':
      return <Monitor className={className} />;
    case 'laptop':
      return <Laptop className={className} />;
    case 'phone':
      return <Smartphone className={className} />;
    case 'access_point':
      return <Radio className={className} />;
    case 'storage':
      return <HardDrive className={className} />;
    case 'cloud_gateway':
      return <Cloud className={className} />;
    case 'iot':
      return <Cpu className={className} />;
    case 'server':
    default:
      return <Server className={className} />;
  }
}

export const ROLE_LABELS: Record<DeviceRole, string> = {
  router: 'Router',
  switch: 'Switch',
  firewall: 'Firewall',
  server: 'Server',
  database: 'Database',
  load_balancer: 'Load Balancer',
  workstation: 'Workstation',
  laptop: 'Laptop',
  phone: 'Phone / Mobile',
  access_point: 'Access Point',
  storage: 'Storage / NAS',
  cloud_gateway: 'Cloud / WAN',
  iot: 'IoT / Sensor',
};

export interface ChipStyle {
  socketClass: string;
  borderClass: string;
  pinHex: string;
  accentHex: string;
}

export const ROLE_CHIP_STYLES: Record<DeviceRole, ChipStyle> = {
  cloud_gateway: {
    socketClass: 'bg-cyan-500/15 text-cyan-700 dark:bg-cyan-500/15 dark:text-cyan-400 border-cyan-500/35',
    borderClass: 'border-cyan-600/35 dark:border-cyan-500/40',
    pinHex: '#06b6d4',
    accentHex: '#22d3ee',
  },
  firewall: {
    socketClass: 'bg-rose-500/15 text-rose-700 dark:bg-rose-500/15 dark:text-rose-400 border-rose-500/35',
    borderClass: 'border-rose-600/35 dark:border-rose-500/40',
    pinHex: '#f43f5e',
    accentHex: '#fb7185',
  },
  router: {
    socketClass: 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/15 dark:text-amber-400 border-amber-500/35',
    borderClass: 'border-amber-600/35 dark:border-amber-500/40',
    pinHex: '#f59e0b',
    accentHex: '#fbbf24',
  },
  switch: {
    socketClass: 'bg-sky-500/15 text-sky-700 dark:bg-sky-500/15 dark:text-sky-400 border-sky-500/35',
    borderClass: 'border-sky-600/35 dark:border-sky-500/40',
    pinHex: '#0ea5e9',
    accentHex: '#38bdf8',
  },
  load_balancer: {
    socketClass: 'bg-violet-500/15 text-violet-700 dark:bg-violet-500/15 dark:text-violet-400 border-violet-500/35',
    borderClass: 'border-violet-600/35 dark:border-violet-500/40',
    pinHex: '#8b5cf6',
    accentHex: '#a78bfa',
  },
  server: {
    socketClass: 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400 border-emerald-500/35',
    borderClass: 'border-emerald-600/35 dark:border-emerald-500/40',
    pinHex: '#10b981',
    accentHex: '#34d399',
  },
  database: {
    socketClass: 'bg-indigo-500/15 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-400 border-indigo-500/35',
    borderClass: 'border-indigo-600/35 dark:border-indigo-500/40',
    pinHex: '#6366f1',
    accentHex: '#818cf8',
  },
  storage: {
    socketClass: 'bg-teal-500/15 text-teal-700 dark:bg-teal-500/15 dark:text-teal-400 border-teal-500/35',
    borderClass: 'border-teal-600/35 dark:border-teal-500/40',
    pinHex: '#14b8a6',
    accentHex: '#2dd4bf',
  },
  access_point: {
    socketClass: 'bg-orange-500/15 text-orange-700 dark:bg-orange-500/15 dark:text-orange-400 border-orange-500/35',
    borderClass: 'border-orange-600/35 dark:border-orange-500/40',
    pinHex: '#f97316',
    accentHex: '#fb923c',
  },
  workstation: {
    socketClass: 'bg-lime-500/15 text-lime-700 dark:bg-lime-500/15 dark:text-lime-400 border-lime-500/35',
    borderClass: 'border-lime-600/35 dark:border-lime-500/40',
    pinHex: '#84cc16',
    accentHex: '#a3e635',
  },
  laptop: {
    socketClass: 'bg-yellow-500/15 text-yellow-700 dark:bg-yellow-500/15 dark:text-yellow-400 border-yellow-500/35',
    borderClass: 'border-yellow-600/35 dark:border-yellow-500/40',
    pinHex: '#eab308',
    accentHex: '#facc15',
  },
  phone: {
    socketClass: 'bg-pink-500/15 text-pink-700 dark:bg-pink-500/15 dark:text-pink-400 border-pink-500/35',
    borderClass: 'border-pink-600/35 dark:border-pink-500/40',
    pinHex: '#ec4899',
    accentHex: '#f472b6',
  },
  iot: {
    socketClass: 'bg-fuchsia-500/15 text-fuchsia-700 dark:bg-fuchsia-500/15 dark:text-fuchsia-400 border-fuchsia-500/35',
    borderClass: 'border-fuchsia-600/35 dark:border-fuchsia-500/40',
    pinHex: '#d946ef',
    accentHex: '#e879f9',
  },
};

export const OS_LABELS: Record<OsFamily, string> = {
  linux: 'Linux',
  bsd: 'BSD',
  windows: 'Windows',
  macos: 'macOS',
  ios: 'iOS',
  android: 'Android',
  cisco_ios: 'Cisco IOS',
  junos: 'Junos',
  embedded: 'Embedded',
  unknown: 'Unknown OS',
};

export const STATUS_META: Record<NodeStatus, { label: string; textClass: string; borderClass: string; strokeColor: string }> = {
  up: {
    label: 'Up',
    textClass: 'text-emerald-700 dark:text-emerald-400',
    borderClass: 'border-emerald-600/40 dark:border-emerald-500/40',
    strokeColor: '#16a34a',
  },
  degraded: {
    label: 'Degraded',
    textClass: 'text-amber-700 dark:text-amber-400',
    borderClass: 'border-amber-600/50 dark:border-amber-500/50',
    strokeColor: '#d97706',
  },
  down: {
    label: 'Down',
    textClass: 'text-red-700 dark:text-red-400',
    borderClass: 'border-red-600/50 dark:border-red-500/50',
    strokeColor: '#dc2626',
  },
  unknown: {
    label: 'Unknown',
    textClass: 'text-slate-600 dark:text-zinc-400',
    borderClass: 'border-slate-300 dark:border-neutral-700',
    strokeColor: '#64748b',
  },
};
