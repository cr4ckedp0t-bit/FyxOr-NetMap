import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response } from 'express';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { LocalDiscoveryPoller } from './server/adapters/localPoller';
import {
  COMMUNITY_EDITION_LIMITS,
  type IDiscoveryPoller,
  type IMetricsStore,
  type IWorkspaceStore,
} from './server/adapters/types';
import {
  probeLiveCaptureCapability,
  startLivePacketCapture,
  validateCaptureInterface,
  validateCapturePreset,
} from './server/liveCapture';
import { MetricsHistoryStore, type MetricsRange } from './server/metricsHistory';
import {
  runSnmpSweep,
  type SnmpAuthOptions,
  type SnmpAuthProtocol,
  type SnmpSecurityLevel,
  type SnmpVersion,
} from './server/snmpDiscovery';
import { WorkspaceStoreAndDaemon, type DaemonProbeOutcome, type DaemonProbeTarget } from './server/storageAndDaemon';

const execFileAsync = promisify(execFile);
const deflateRawAsync = promisify(zlib.deflateRaw);
const scryptAsync = promisify(crypto.scrypt);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.basename(__dirname) === 'dist' ? path.resolve(__dirname, '..') : __dirname;

// Load .env from the app root without overriding explicit process/systemd environment variables
dotenv.config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const PORT = Number(process.env.PORT) || 3000;
const BIND_HOST = process.env.HOST?.trim() || '0.0.0.0';
const HOSTNAME_REGEX = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function parseIpv6Hextets(ip: string): number[] | null {
  const clean = ip.split('%')[0].trim().toLowerCase();
  if (!net.isIPv6(clean)) return null;

  let working = clean;
  const lastColon = working.lastIndexOf(':');
  if (lastColon !== -1 && working.slice(lastColon + 1).includes('.')) {
    const ipv4Part = working.slice(lastColon + 1);
    if (!net.isIPv4(ipv4Part)) return null;
    const octets = ipv4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = working.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (sides.length === 1 && missing !== 0) return null;
  if (sides.length === 2 && missing < 1) return null;

  const full = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;
  const hextets = full.map((h) => Number.parseInt(h, 16));
  if (hextets.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return hextets;
}

function hextetsToIpv4(h6: number, h7: number): string {
  return [(h6 >>> 8) & 255, h6 & 255, (h7 >>> 8) & 255, h7 & 255].join('.');
}

function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.split('%')[0].trim().toLowerCase();
  if (net.isIPv4(normalized)) {
    return isPrivateOrReservedIPv4(normalized);
  }
  const h = parseIpv6Hextets(normalized);
  if (!h) return true;

  const allZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  // :: (unspecified) or ::1 (loopback)
  if (allZeroPrefix && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
  // IPv4-mapped (::ffff:a.b.c.d or ::ffff:7f00:1) or IPv4-compatible (::a.b.c.d)
  if (allZeroPrefix && (h[5] === 0xffff || h[5] === 0)) {
    return isPrivateOrReservedIPv4(hextetsToIpv4(h[6], h[7]));
  }
  // NAT64 64:ff9b::/96 or 64:ff9b:1::/48
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isPrivateOrReservedIPv4(hextetsToIpv4(h[6], h[7]));
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;
  // 100::/64 discard prefix
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  // 2001:db8::/32 documentation & 2001::/32 Teredo & 2002::/16 6to4
  if (h[0] === 0x2001 && (h[1] === 0x0db8 || h[1] === 0)) return true;
  if (h[0] === 0x2002) return true;
  // fc00::/7 ULA, fe80::/10 link-local, ff00::/8 multicast
  if ((h[0] & 0xfe00) === 0xfc00) return true;
  if ((h[0] & 0xffc0) === 0xfe80) return true;
  if ((h[0] & 0xff00) === 0xff00) return true;
  return false;
}

function isMetadataOrUnsafeIp(ip: string): boolean {
  const normalized = ip.split('%')[0].trim().toLowerCase();
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // cloud metadata & link-local
    if (a >= 224) return true; // multicast & reserved
    return false;
  }
  const h = parseIpv6Hextets(normalized);
  if (!h) return true;
  const allZeroPrefix = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  // :: (unspecified)
  if (allZeroPrefix && h[5] === 0 && h[6] === 0 && h[7] === 0) return true;
  // IPv4-mapped (::ffff:a.b.c.d) & IPv4-compatible (::a.b.c.d)
  if (allZeroPrefix && (h[5] === 0xffff || h[5] === 0)) {
    return isMetadataOrUnsafeIp(hextetsToIpv4(h[6], h[7]));
  }
  // NAT64 (64:ff9b::/96 & 64:ff9b:1::/48)
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isMetadataOrUnsafeIp(hextetsToIpv4(h[6], h[7]));
  }
  if (h[0] === 0x0064 && h[1] === 0xff9b && h[2] === 0x0001) return true;
  // 6to4 (2002::/16) — check embedded IPv4 in hextets 1 & 2
  if (h[0] === 0x2002) {
    return isMetadataOrUnsafeIp(hextetsToIpv4(h[1], h[2]));
  }
  if ((h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xff00) === 0xff00) return true;
  return false;
}

function isCloudRuntime(): boolean {
  return Boolean(
    process.env.K_SERVICE ||
      process.env.CLOUD_RUN_JOB ||
      process.env.FUNCTION_TARGET ||
      process.env.GAE_APPLICATION
  );
}

function isLoopbackClient(req: Request): boolean {
  if (req.headers['x-forwarded-for'] || req.headers['forwarded'] || req.headers['x-real-ip']) {
    return false;
  }
  const addr = req.socket.remoteAddress ?? '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isEnvTruthy(value: string | undefined): boolean {
  const norm = (value ?? '').trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes';
}

function isLocalScanPermitted(req: Request): boolean {
  if (isCloudRuntime()) return false;
  return isLoopbackClient(req) || isEnvTruthy(process.env.FYXOR_ALLOW_LOCAL_SCAN);
}

async function resolveTarget(
  target: string,
  allowPrivateLan: boolean
): Promise<{ ip: string; family: 4 | 6; hostname: string }> {
  const clean = target.trim().toLowerCase();
  if (!clean || clean.length > 253 || clean.includes('%')) {
    throw new Error('Target host is invalid.');
  }

  if (net.isIP(clean)) {
    if (allowPrivateLan) {
      if (isMetadataOrUnsafeIp(clean)) {
        throw new Error('Link-local metadata and reserved multicast IP ranges cannot be probed.');
      }
    } else if (isPrivateOrReservedIp(clean)) {
      throw new Error('Private, loopback, and reserved IP ranges cannot be probed from the cloud server.');
    }
    return {
      ip: clean,
      family: net.isIPv6(clean) ? 6 : 4,
      hostname: clean,
    };
  }

  if (
    !HOSTNAME_REGEX.test(clean) ||
    (!allowPrivateLan && (clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.internal')))
  ) {
    throw new Error(
      allowPrivateLan
        ? 'Please enter a valid hostname or IP address.'
        : 'Please enter a valid public domain name or public IP address.'
    );
  }

  const addresses = await dns.lookup(clean, { all: true, verbatim: true });
  if (!addresses || addresses.length === 0) {
    throw new Error('Hostname could not be resolved.');
  }

  for (const entry of addresses) {
    if (allowPrivateLan) {
      if (isMetadataOrUnsafeIp(entry.address)) {
        throw new Error('Resolved address is a link-local metadata or reserved IP.');
      }
    } else if (isPrivateOrReservedIp(entry.address)) {
      throw new Error('Resolved address belongs to a private or reserved network.');
    }
  }

  const preferred = addresses.find((a) => a.family === 4) ?? addresses[0];
  return {
    ip: preferred.address,
    family: preferred.family === 6 ? 6 : 4,
    hostname: clean,
  };
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIpv4(num: number): string {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

function netmaskToPrefix(mask: string): number {
  const n = ipv4ToInt(mask);
  let count = 0;
  for (let i = 31; i >= 0; i -= 1) {
    if ((n & (1 << i)) !== 0) count += 1;
    else break;
  }
  return count;
}

function getInterfacePriority(name: string): number {
  const lower = name.toLowerCase();
  if (/^(docker|br-|veth|virbr|cni|flannel|kube|podman|lxc|incus)/.test(lower)) return 3;
  if (/^(tun|tap|wg|tailscale|zt|utun|ppp|vmnet|vbox)/.test(lower)) return 2;
  if (/^(wl|wlan|wifi|wi-fi|en|eth|ethernet)/.test(lower)) return 0;
  return 1;
}

function getLocalInterfaces(): Array<{ name: string; address: string; netmask: string; cidr: string }> {
  const ifaces = os.networkInterfaces();
  const out: Array<{ name: string; address: string; netmask: string; cidr: string }> = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      if (isMetadataOrUnsafeIp(info.address)) continue;
      const rawPrefix = netmaskToPrefix(info.netmask || '255.255.255.0');
      const scanPrefix = Math.max(24, Math.min(30, rawPrefix));
      const maskInt = scanPrefix === 0 ? 0 : (~0 << (32 - scanPrefix)) >>> 0;
      const networkIp = intToIpv4((ipv4ToInt(info.address) & maskInt) >>> 0);
      out.push({
        name,
        address: info.address,
        netmask: info.netmask,
        cidr: `${networkIp}/${scanPrefix}`,
      });
    }
  }
  out.sort((a, b) => getInterfacePriority(a.name) - getInterfacePriority(b.name));
  return out;
}

async function readArpNeighbors(): Promise<Map<string, string>> {
  const arpMap = new Map<string, string>();
  try {
    const raw = await fs.readFile('/proc/net/arp', 'utf8');
    const lines = raw.split(/\r?\n/).slice(1);
    for (const line of lines) {
      const cols = line.trim().split(/\s+/);
      if (cols.length >= 4) {
        const ip = cols[0];
        const flags = cols[2];
        const mac = cols[3].toLowerCase();
        if (net.isIPv4(ip) && flags !== '0x0' && mac !== '00:00:00:00:00:00') {
          arpMap.set(ip, mac);
        }
      }
    }
  } catch {
    // Fallback below on non-proc systems
  }

  // Always merge `ip neigh show` (Linux) when available so STALE/DELAY/PROBE neighbors with valid MACs are included
  try {
    const { stdout } = await execFileAsync('ip', ['-4', 'neigh', 'show'], { timeout: 1500 });
    for (const line of stdout.split(/\r?\n/)) {
      const match = line.match(/^(\d+\.\d+\.\d+\.\d+)\s+.*?\blladdr\s+([0-9a-f:]{17})\s+(\S+)/i);
      if (match && !/^(FAILED|INCOMPLETE)$/i.test(match[3]) && match[2] !== '00:00:00:00:00:00') {
        arpMap.set(match[1], match[2].toLowerCase());
      }
    }
  } catch {
    if (arpMap.size === 0) {
      try {
        const { stdout } = await execFileAsync('arp', ['-an'], { timeout: 1500 });
        for (const line of stdout.split(/\r?\n/)) {
          const match = line.match(/\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-f:]{17})/i);
          if (match && match[2] !== '00:00:00:00:00:00') {
            arpMap.set(match[1], match[2].toLowerCase());
          }
        }
      } catch {
        // Ignore if neither ip nor arp binary is available
      }
    }
  }
  return arpMap;
}

const PORT_SERVICE_NAMES: Record<number, string> = {
  21: 'ftp',
  22: 'ssh',
  23: 'telnet',
  25: 'smtp',
  53: 'domain',
  80: 'http',
  110: 'pop3',
  111: 'rpcbind',
  123: 'ntp',
  139: 'netbios-ssn',
  143: 'imap',
  161: 'snmp',
  389: 'ldap',
  443: 'https',
  445: 'microsoft-ds',
  514: 'syslog',
  548: 'afp',
  587: 'submission',
  631: 'ipp',
  873: 'rsync',
  993: 'imaps',
  995: 'pop3s',
  1080: 'socks',
  1194: 'openvpn',
  1400: 'sonos',
  1433: 'ms-sql-s',
  1521: 'oracle',
  1883: 'mqtt',
  1900: 'ssdp-upnp',
  2049: 'nfs',
  2375: 'docker',
  2376: 'docker-tls',
  3000: 'http-dev',
  3001: 'webos-tv',
  3128: 'squid-http',
  3283: 'net-assistant',
  3306: 'mysql',
  3389: 'ms-wbt-server',
  3689: 'daap',
  4369: 'epmd',
  5000: 'upnp',
  5060: 'sip',
  5353: 'mdns',
  5432: 'postgresql',
  5555: 'adb-wifi',
  5672: 'amqp',
  5900: 'vnc',
  6379: 'redis',
  6443: 'kubernetes-api',
  6466: 'android-tv',
  6467: 'android-tv-remote',
  7000: 'airplay',
  7001: 'afs3',
  7100: 'airplay-mirror',
  8000: 'http-alt',
  8001: 'samsung-tv',
  8002: 'samsung-tv-tls',
  8008: 'chromecast',
  8009: 'googlecast',
  8060: 'roku-ecp',
  8080: 'http-proxy',
  8081: 'http-alt',
  8443: 'https-alt',
  8888: 'http-alt',
  9000: 'cslistener',
  9080: 'smart-tv',
  9090: 'prometheus',
  9100: 'jetdirect',
  9197: 'samsung-upnp',
  9200: 'elasticsearch',
  9443: 'https-alt',
  10000: 'webmin',
  11211: 'memcache',
  27017: 'mongodb',
  49152: 'upnp-media',
  51820: 'wireguard',
  55000: 'smart-tv-control',
  62078: 'iphone-sync',
};

const MAC_OUI_TABLE: Record<
  string,
  { vendor: string; category: 'apple' | 'android_mobile' | 'laptop_oem' | 'network' | 'iot' | 'virtual' | 'compute' }
> = {
  // Apple
  '001cb3': { vendor: 'Apple', category: 'apple' },
  '0023df': { vendor: 'Apple', category: 'apple' },
  '002500': { vendor: 'Apple', category: 'apple' },
  '0026bb': { vendor: 'Apple', category: 'apple' },
  '0050e4': { vendor: 'Apple', category: 'apple' },
  '040cce': { vendor: 'Apple', category: 'apple' },
  '041552': { vendor: 'Apple', category: 'apple' },
  '04489a': { vendor: 'Apple', category: 'apple' },
  '04d3cf': { vendor: 'Apple', category: 'apple' },
  '086698': { vendor: 'Apple', category: 'apple' },
  '0c3021': { vendor: 'Apple', category: 'apple' },
  '0c4de9': { vendor: 'Apple', category: 'apple' },
  '1040f3': { vendor: 'Apple', category: 'apple' },
  '14109f': { vendor: 'Apple', category: 'apple' },
  '18af61': { vendor: 'Apple', category: 'apple' },
  '1c36bb': { vendor: 'Apple', category: 'apple' },
  '20a2e4': { vendor: 'Apple', category: 'apple' },
  '24a074': { vendor: 'Apple', category: 'apple' },
  '28cfe9': { vendor: 'Apple', category: 'apple' },
  '2c1f23': { vendor: 'Apple', category: 'apple' },
  '3035ad': { vendor: 'Apple', category: 'apple' },
  '34363b': { vendor: 'Apple', category: 'apple' },
  '38c986': { vendor: 'Apple', category: 'apple' },
  '3c0630': { vendor: 'Apple', category: 'apple' },
  '40331a': { vendor: 'Apple', category: 'apple' },
  '40b395': { vendor: 'Apple', category: 'apple' },
  '44d884': { vendor: 'Apple', category: 'apple' },
  '48437c': { vendor: 'Apple', category: 'apple' },
  '4c57ca': { vendor: 'Apple', category: 'apple' },
  '50ead6': { vendor: 'Apple', category: 'apple' },
  '542696': { vendor: 'Apple', category: 'apple' },
  '5855ca': { vendor: 'Apple', category: 'apple' },
  '5c969d': { vendor: 'Apple', category: 'apple' },
  '60c547': { vendor: 'Apple', category: 'apple' },
  '64200c': { vendor: 'Apple', category: 'apple' },
  '68ab1e': { vendor: 'Apple', category: 'apple' },
  '6c4008': { vendor: 'Apple', category: 'apple' },
  '701124': { vendor: 'Apple', category: 'apple' },
  '74e1b6': { vendor: 'Apple', category: 'apple' },
  '7831c1': { vendor: 'Apple', category: 'apple' },
  '7c6df8': { vendor: 'Apple', category: 'apple' },
  '80ea96': { vendor: 'Apple', category: 'apple' },
  '84fcfe': { vendor: 'Apple', category: 'apple' },
  '8866a5': { vendor: 'Apple', category: 'apple' },
  '8c8590': { vendor: 'Apple', category: 'apple' },
  '90b21f': { vendor: 'Apple', category: 'apple' },
  '94f6a3': { vendor: 'Apple', category: 'apple' },
  '9801a7': { vendor: 'Apple', category: 'apple' },
  '9c207b': { vendor: 'Apple', category: 'apple' },
  'a0999b': { vendor: 'Apple', category: 'apple' },
  'a483e7': { vendor: 'Apple', category: 'apple' },
  'a85b78': { vendor: 'Apple', category: 'apple' },
  'acbc32': { vendor: 'Apple', category: 'apple' },
  'b03495': { vendor: 'Apple', category: 'apple' },
  'b4f0ab': { vendor: 'Apple', category: 'apple' },
  'b8c111': { vendor: 'Apple', category: 'apple' },
  'bc52b7': { vendor: 'Apple', category: 'apple' },
  'c0847a': { vendor: 'Apple', category: 'apple' },
  'c4b301': { vendor: 'Apple', category: 'apple' },
  'c82a14': { vendor: 'Apple', category: 'apple' },
  'cc088d': { vendor: 'Apple', category: 'apple' },
  'd0034b': { vendor: 'Apple', category: 'apple' },
  'd49a20': { vendor: 'Apple', category: 'apple' },
  'd89695': { vendor: 'Apple', category: 'apple' },
  'dc2b2a': { vendor: 'Apple', category: 'apple' },
  'e0b9ba': { vendor: 'Apple', category: 'apple' },
  'e4ce8f': { vendor: 'Apple', category: 'apple' },
  'e80688': { vendor: 'Apple', category: 'apple' },
  'ec3586': { vendor: 'Apple', category: 'apple' },
  'f01898': { vendor: 'Apple', category: 'apple' },
  'f4f15a': { vendor: 'Apple', category: 'apple' },
  'f81edf': { vendor: 'Apple', category: 'apple' },
  'fc253f': { vendor: 'Apple', category: 'apple' },
  // Samsung
  '0007ab': { vendor: 'Samsung', category: 'android_mobile' },
  '0012fb': { vendor: 'Samsung', category: 'android_mobile' },
  '001377': { vendor: 'Samsung', category: 'android_mobile' },
  '001599': { vendor: 'Samsung', category: 'android_mobile' },
  '001632': { vendor: 'Samsung', category: 'android_mobile' },
  '0017d5': { vendor: 'Samsung', category: 'android_mobile' },
  '0018af': { vendor: 'Samsung', category: 'android_mobile' },
  '001a8a': { vendor: 'Samsung', category: 'android_mobile' },
  '001b98': { vendor: 'Samsung', category: 'android_mobile' },
  '001d25': { vendor: 'Samsung', category: 'android_mobile' },
  '001df6': { vendor: 'Samsung', category: 'android_mobile' },
  '001e7d': { vendor: 'Samsung', category: 'android_mobile' },
  '002119': { vendor: 'Samsung', category: 'android_mobile' },
  '002339': { vendor: 'Samsung', category: 'android_mobile' },
  '002454': { vendor: 'Samsung', category: 'android_mobile' },
  '002566': { vendor: 'Samsung', category: 'android_mobile' },
  '00265f': { vendor: 'Samsung', category: 'android_mobile' },
  '0808c2': { vendor: 'Samsung', category: 'android_mobile' },
  '0c1420': { vendor: 'Samsung', category: 'android_mobile' },
  '101dc0': { vendor: 'Samsung', category: 'android_mobile' },
  '1449e0': { vendor: 'Samsung', category: 'android_mobile' },
  '18227e': { vendor: 'Samsung', category: 'android_mobile' },
  '1c62b8': { vendor: 'Samsung', category: 'android_mobile' },
  '2013e0': { vendor: 'Samsung', category: 'android_mobile' },
  '244b81': { vendor: 'Samsung', category: 'android_mobile' },
  '2827bf': { vendor: 'Samsung', category: 'android_mobile' },
  '3096fb': { vendor: 'Samsung', category: 'android_mobile' },
  '34145f': { vendor: 'Samsung', category: 'android_mobile' },
  '380195': { vendor: 'Samsung', category: 'android_mobile' },
  '400e85': { vendor: 'Samsung', category: 'android_mobile' },
  '44783e': { vendor: 'Samsung', category: 'android_mobile' },
  '4c3c16': { vendor: 'Samsung', category: 'android_mobile' },
  '5001bb': { vendor: 'Samsung', category: 'android_mobile' },
  '5440ad': { vendor: 'Samsung', category: 'android_mobile' },
  '58c38b': { vendor: 'Samsung', category: 'android_mobile' },
  '5ca39d': { vendor: 'Samsung', category: 'android_mobile' },
  '60a10a': { vendor: 'Samsung', category: 'android_mobile' },
  '64b853': { vendor: 'Samsung', category: 'android_mobile' },
  '684898': { vendor: 'Samsung', category: 'android_mobile' },
  '6cf373': { vendor: 'Samsung', category: 'android_mobile' },
  '70f927': { vendor: 'Samsung', category: 'android_mobile' },
  '781fdb': { vendor: 'Samsung', category: 'android_mobile' },
  '7ca1ae': { vendor: 'Samsung', category: 'android_mobile' },
  '8018a7': { vendor: 'Samsung', category: 'android_mobile' },
  '8425db': { vendor: 'Samsung', category: 'android_mobile' },
  '88329b': { vendor: 'Samsung', category: 'android_mobile' },
  '8cf5a3': { vendor: 'Samsung', category: 'android_mobile' },
  '90187c': { vendor: 'Samsung', category: 'android_mobile' },
  '94350a': { vendor: 'Samsung', category: 'android_mobile' },
  '9852b1': { vendor: 'Samsung', category: 'android_mobile' },
  'a00798': { vendor: 'Samsung', category: 'android_mobile' },
  'a407b6': { vendor: 'Samsung', category: 'android_mobile' },
  'a80600': { vendor: 'Samsung', category: 'android_mobile' },
  'ac5f3e': { vendor: 'Samsung', category: 'android_mobile' },
  'b4ef39': { vendor: 'Samsung', category: 'android_mobile' },
  'b85e7b': { vendor: 'Samsung', category: 'android_mobile' },
  'bc1485': { vendor: 'Samsung', category: 'android_mobile' },
  'c0bdd1': { vendor: 'Samsung', category: 'android_mobile' },
  'c44202': { vendor: 'Samsung', category: 'android_mobile' },
  'c8ba94': { vendor: 'Samsung', category: 'android_mobile' },
  'cc07ab': { vendor: 'Samsung', category: 'android_mobile' },
  'd0176a': { vendor: 'Samsung', category: 'android_mobile' },
  'd487d8': { vendor: 'Samsung', category: 'android_mobile' },
  'd857ef': { vendor: 'Samsung', category: 'android_mobile' },
  'dcf090': { vendor: 'Samsung', category: 'android_mobile' },
  'e09971': { vendor: 'Samsung', category: 'android_mobile' },
  'e4121d': { vendor: 'Samsung', category: 'android_mobile' },
  'e8508b': { vendor: 'Samsung', category: 'android_mobile' },
  'ec1f72': { vendor: 'Samsung', category: 'android_mobile' },
  'f025b7': { vendor: 'Samsung', category: 'android_mobile' },
  'f409d8': { vendor: 'Samsung', category: 'android_mobile' },
  'f8042e': { vendor: 'Samsung', category: 'android_mobile' },
  'fc1910': { vendor: 'Samsung', category: 'android_mobile' },
  // Google Pixel
  '001a11': { vendor: 'Google', category: 'android_mobile' },
  '3c5ab4': { vendor: 'Google', category: 'android_mobile' },
  '546009': { vendor: 'Google', category: 'android_mobile' },
  '6c2f2c': { vendor: 'Google', category: 'android_mobile' },
  '94eb2c': { vendor: 'Google', category: 'android_mobile' },
  'a47733': { vendor: 'Google', category: 'android_mobile' },
  'd86c63': { vendor: 'Google', category: 'android_mobile' },
  'f4f5d8': { vendor: 'Google', category: 'android_mobile' },
  'f4f5e8': { vendor: 'Google', category: 'android_mobile' },
  'f88fca': { vendor: 'Google', category: 'android_mobile' },
  // Xiaomi / Redmi / POCO
  '04cf8c': { vendor: 'Xiaomi', category: 'android_mobile' },
  '0c1daf': { vendor: 'Xiaomi', category: 'android_mobile' },
  '102ab3': { vendor: 'Xiaomi', category: 'android_mobile' },
  '14f65a': { vendor: 'Xiaomi', category: 'android_mobile' },
  '185936': { vendor: 'Xiaomi', category: 'android_mobile' },
  '286c07': { vendor: 'Xiaomi', category: 'android_mobile' },
  '34ce00': { vendor: 'Xiaomi', category: 'android_mobile' },
  '38a4ed': { vendor: 'Xiaomi', category: 'android_mobile' },
  '50642b': { vendor: 'Xiaomi', category: 'android_mobile' },
  '584498': { vendor: 'Xiaomi', category: 'android_mobile' },
  '640980': { vendor: 'Xiaomi', category: 'android_mobile' },
  '64b473': { vendor: 'Xiaomi', category: 'android_mobile' },
  '742344': { vendor: 'Xiaomi', category: 'android_mobile' },
  '7811dc': { vendor: 'Xiaomi', category: 'android_mobile' },
  '7c1dd9': { vendor: 'Xiaomi', category: 'android_mobile' },
  '9c99a0': { vendor: 'Xiaomi', category: 'android_mobile' },
  'a45046': { vendor: 'Xiaomi', category: 'android_mobile' },
  'b0e235': { vendor: 'Xiaomi', category: 'android_mobile' },
  'c40bcb': { vendor: 'Xiaomi', category: 'android_mobile' },
  'd4970b': { vendor: 'Xiaomi', category: 'android_mobile' },
  'f0b429': { vendor: 'Xiaomi', category: 'android_mobile' },
  'f48b32': { vendor: 'Xiaomi', category: 'android_mobile' },
  'f8a45f': { vendor: 'Xiaomi', category: 'android_mobile' },
  // OnePlus / OPPO / Motorola / Huawei
  '1c77f6': { vendor: 'OnePlus / OPPO', category: 'android_mobile' },
  '38f9d3': { vendor: 'OnePlus / OPPO', category: 'android_mobile' },
  '4c6371': { vendor: 'OnePlus / OPPO', category: 'android_mobile' },
  '64a2f9': { vendor: 'OnePlus', category: 'android_mobile' },
  '94652d': { vendor: 'OnePlus', category: 'android_mobile' },
  'a091c8': { vendor: 'OnePlus / OPPO', category: 'android_mobile' },
  'c0eefb': { vendor: 'OnePlus', category: 'android_mobile' },
  '1c56fe': { vendor: 'Motorola', category: 'android_mobile' },
  '34bb26': { vendor: 'Motorola', category: 'android_mobile' },
  '408805': { vendor: 'Motorola', category: 'android_mobile' },
  '60beb5': { vendor: 'Motorola', category: 'android_mobile' },
  '84100d': { vendor: 'Motorola', category: 'android_mobile' },
  '9068c3': { vendor: 'Motorola', category: 'android_mobile' },
  'a470d6': { vendor: 'Motorola', category: 'android_mobile' },
  'cc3d82': { vendor: 'Motorola', category: 'android_mobile' },
  'e0757d': { vendor: 'Motorola', category: 'android_mobile' },
  'f8e079': { vendor: 'Motorola', category: 'android_mobile' },
  '001882': { vendor: 'Huawei', category: 'android_mobile' },
  '001e10': { vendor: 'Huawei', category: 'android_mobile' },
  '00259e': { vendor: 'Huawei', category: 'android_mobile' },
  '101b54': { vendor: 'Huawei', category: 'android_mobile' },
  '240995': { vendor: 'Huawei', category: 'android_mobile' },
  '283152': { vendor: 'Huawei', category: 'android_mobile' },
  '4846fb': { vendor: 'Huawei', category: 'android_mobile' },
  '60de44': { vendor: 'Huawei', category: 'android_mobile' },
  '80b686': { vendor: 'Huawei', category: 'android_mobile' },
  'ac853d': { vendor: 'Huawei', category: 'android_mobile' },
  'e0247f': { vendor: 'Huawei', category: 'android_mobile' },
  // Virtualization / Network / Compute / IoT
  '525400': { vendor: 'QEMU / KVM', category: 'virtual' },
  '005056': { vendor: 'VMware', category: 'virtual' },
  '000c29': { vendor: 'VMware', category: 'virtual' },
  '080027': { vendor: 'VirtualBox', category: 'virtual' },
  '00155d': { vendor: 'Microsoft Hyper-V', category: 'virtual' },
  '0242ac': { vendor: 'Docker', category: 'virtual' },
  '7483c2': { vendor: 'Ubiquiti', category: 'network' },
  'b4fbe4': { vendor: 'Ubiquiti', category: 'network' },
  'fcecda': { vendor: 'Ubiquiti', category: 'network' },
  '18e829': { vendor: 'Ubiquiti', category: 'network' },
  '24a43c': { vendor: 'Ubiquiti', category: 'network' },
  '4c5e0c': { vendor: 'MikroTik', category: 'network' },
  '6c3b6b': { vendor: 'MikroTik', category: 'network' },
  'd4ca6d': { vendor: 'MikroTik', category: 'network' },
  'e48d8c': { vendor: 'MikroTik', category: 'network' },
  '50c7bf': { vendor: 'TP-Link', category: 'network' },
  '60e327': { vendor: 'TP-Link', category: 'network' },
  '98dac4': { vendor: 'TP-Link', category: 'network' },
  'b0be76': { vendor: 'TP-Link', category: 'network' },
  '001132': { vendor: 'Synology', category: 'compute' },
  // Laptop / PC / Wireless OEMs
  '001500': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '001b77': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '00216a': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '0024d6': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '0024d7': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '3c970e': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '4851b7': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '5c514f': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '605718': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '74e543': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '7c7a91': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '8086f2': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '843a4b': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '8c8d28': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '94659c': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'a0a8cd': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'a4c3f0': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'b46bfc': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'bc7737': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'c8f733': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'dc5360': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'e09467': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'e4b318': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'f0d5bf': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  'f8633f': { vendor: 'Intel Wireless', category: 'laptop_oem' },
  '00215d': { vendor: 'Lenovo', category: 'laptop_oem' },
  '00247e': { vendor: 'Lenovo', category: 'laptop_oem' },
  '28d244': { vendor: 'Lenovo', category: 'laptop_oem' },
  '54ee75': { vendor: 'Lenovo', category: 'laptop_oem' },
  '606c66': { vendor: 'Lenovo', category: 'laptop_oem' },
  '705a0f': { vendor: 'Lenovo', category: 'laptop_oem' },
  '8c1645': { vendor: 'Lenovo', category: 'laptop_oem' },
  '98fa9b': { vendor: 'Lenovo', category: 'laptop_oem' },
  'c85b76': { vendor: 'Lenovo', category: 'laptop_oem' },
  'e86a64': { vendor: 'Lenovo', category: 'laptop_oem' },
  'f0def1': { vendor: 'Lenovo', category: 'laptop_oem' },
  '281878': { vendor: 'Microsoft Surface', category: 'laptop_oem' },
  '6045bd': { vendor: 'Microsoft Surface', category: 'laptop_oem' },
  '7c1e52': { vendor: 'Microsoft Surface', category: 'laptop_oem' },
  '985fd3': { vendor: 'Microsoft Surface', category: 'laptop_oem' },
  'c49ded': { vendor: 'Microsoft Surface', category: 'laptop_oem' },
  'd8e2df': { vendor: 'Microsoft Surface', category: 'laptop_oem' },
  '8c04ba': { vendor: 'Framework', category: 'laptop_oem' },
  'dc41a9': { vendor: 'Framework', category: 'laptop_oem' },
  '001422': { vendor: 'Dell', category: 'compute' },
  '141877': { vendor: 'Dell', category: 'compute' },
  '24b6fd': { vendor: 'Dell', category: 'compute' },
  '3417eb': { vendor: 'Dell', category: 'compute' },
  '5c260a': { vendor: 'Dell', category: 'compute' },
  '848f69': { vendor: 'Dell', category: 'compute' },
  'f8b156': { vendor: 'Dell', category: 'compute' },
  '101f74': { vendor: 'HP', category: 'compute' },
  '2c4138': { vendor: 'HP', category: 'compute' },
  '3c5282': { vendor: 'HP', category: 'compute' },
  '40a8f0': { vendor: 'HP', category: 'compute' },
  '9457a5': { vendor: 'HP', category: 'compute' },
  'ec9a74': { vendor: 'HP', category: 'compute' },
  '049226': { vendor: 'ASUS', category: 'compute' },
  '1c872c': { vendor: 'ASUS', category: 'compute' },
  '38d547': { vendor: 'ASUS', category: 'compute' },
  'ac9e17': { vendor: 'ASUS', category: 'compute' },
  '002622': { vendor: 'Acer', category: 'compute' },
  '206a8a': { vendor: 'Acer', category: 'compute' },
  'c03896': { vendor: 'Acer', category: 'compute' },
  'b827eb': { vendor: 'Raspberry Pi', category: 'iot' },
  'dca632': { vendor: 'Raspberry Pi', category: 'iot' },
  'e45f01': { vendor: 'Raspberry Pi', category: 'iot' },
  '28cdc1': { vendor: 'Raspberry Pi', category: 'iot' },
  '240ac4': { vendor: 'Espressif IoT', category: 'iot' },
  '30aea4': { vendor: 'Espressif IoT', category: 'iot' },
  '84cca8': { vendor: 'Espressif IoT', category: 'iot' },
  'a4cf12': { vendor: 'Espressif IoT', category: 'iot' },
  'cc50e3': { vendor: 'Espressif IoT', category: 'iot' },
  // Smart TVs & Streaming Media (LG, Sony, Roku, Vizio, Amazon Fire TV, TCL, Hisense, Sonos)
  '00e091': { vendor: 'LG Electronics', category: 'iot' },
  '14c913': { vendor: 'LG Electronics', category: 'iot' },
  '203dbd': { vendor: 'LG Electronics', category: 'iot' },
  '2c54cf': { vendor: 'LG Electronics', category: 'iot' },
  '3c438e': { vendor: 'LG Electronics', category: 'iot' },
  '58a2b5': { vendor: 'LG Electronics', category: 'iot' },
  '64995d': { vendor: 'LG Electronics', category: 'iot' },
  '785dc8': { vendor: 'LG Electronics', category: 'iot' },
  'a823fe': { vendor: 'LG Electronics', category: 'iot' },
  'b4e62a': { vendor: 'LG Electronics', category: 'iot' },
  'c4366c': { vendor: 'LG Electronics', category: 'iot' },
  'cc2d8c': { vendor: 'LG Electronics', category: 'iot' },
  '00041f': { vendor: 'Sony', category: 'iot' },
  '0013a9': { vendor: 'Sony', category: 'iot' },
  '045d4b': { vendor: 'Sony', category: 'iot' },
  '104fa8': { vendor: 'Sony', category: 'iot' },
  '30f9ed': { vendor: 'Sony', category: 'iot' },
  '544249': { vendor: 'Sony', category: 'iot' },
  '78843c': { vendor: 'Sony', category: 'iot' },
  'ac9b0a': { vendor: 'Sony', category: 'iot' },
  'd8d43c': { vendor: 'Sony', category: 'iot' },
  '080581': { vendor: 'Roku', category: 'iot' },
  '20efbd': { vendor: 'Roku', category: 'iot' },
  '84eaed': { vendor: 'Roku', category: 'iot' },
  'ac3a7a': { vendor: 'Roku', category: 'iot' },
  'b0a737': { vendor: 'Roku', category: 'iot' },
  'b83e59': { vendor: 'Roku', category: 'iot' },
  'c83a6b': { vendor: 'Roku', category: 'iot' },
  'cc6da0': { vendor: 'Roku', category: 'iot' },
  'd04d2c': { vendor: 'Roku', category: 'iot' },
  'd83134': { vendor: 'Roku', category: 'iot' },
  'dc3a5e': { vendor: 'Roku', category: 'iot' },
  '00253c': { vendor: 'Vizio', category: 'iot' },
  '34a84e': { vendor: 'Vizio', category: 'iot' },
  'a48d3b': { vendor: 'Vizio', category: 'iot' },
  'c49880': { vendor: 'Vizio', category: 'iot' },
  '00bb3a': { vendor: 'Amazon Fire TV', category: 'iot' },
  '0c47c9': { vendor: 'Amazon Fire TV', category: 'iot' },
  '34d270': { vendor: 'Amazon Fire TV', category: 'iot' },
  '40b4cd': { vendor: 'Amazon Fire TV', category: 'iot' },
  '44650d': { vendor: 'Amazon Fire TV', category: 'iot' },
  '50dce7': { vendor: 'Amazon Fire TV', category: 'iot' },
  '6854fd': { vendor: 'Amazon Fire TV', category: 'iot' },
  '74c246': { vendor: 'Amazon Fire TV', category: 'iot' },
  '84d6d0': { vendor: 'Amazon Fire TV', category: 'iot' },
  'a002dc': { vendor: 'Amazon Fire TV', category: 'iot' },
  'fc65de': { vendor: 'Amazon Fire TV', category: 'iot' },
  '000e58': { vendor: 'Sonos', category: 'iot' },
  '5caafd': { vendor: 'Sonos', category: 'iot' },
  '7828ca': { vendor: 'Sonos', category: 'iot' },
  '949f3e': { vendor: 'Sonos', category: 'iot' },
  'b8e937': { vendor: 'Sonos', category: 'iot' },
};

interface MacVendorLookup {
  vendor: string;
  category: 'apple' | 'android_mobile' | 'laptop_oem' | 'network' | 'iot' | 'virtual' | 'compute' | 'randomized';
  isRandomizedMac: boolean;
}

function lookupMacVendor(mac?: string): MacVendorLookup | null {
  if (!mac) return null;
  const hex = mac.replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (hex.length < 6) return null;
  const oui = hex.slice(0, 6);
  const known = MAC_OUI_TABLE[oui];
  if (known) {
    return { vendor: known.vendor, category: known.category, isRandomizedMac: false };
  }
  const firstByte = Number.parseInt(hex.slice(0, 2), 16);
  if (Number.isFinite(firstByte) && (firstByte & 0x02) !== 0) {
    if (hex.startsWith('0242')) {
      return { vendor: 'Docker Container', category: 'virtual', isRandomizedMac: false };
    }
    return { vendor: 'Private Wi-Fi MAC', category: 'randomized', isRandomizedMac: true };
  }
  return null;
}

async function isLocalMachineLaptop(): Promise<boolean> {
  if (process.platform === 'linux') {
    try {
      const chassis = (await fs.readFile('/sys/class/dmi/id/chassis_type', 'utf8')).trim();
      if (['8', '9', '10', '11', '14', '30', '31', '32'].includes(chassis)) {
        return true;
      }
    } catch {
      // DMI optional
    }
    try {
      const supplies = await fs.readdir('/sys/class/power_supply');
      if (supplies.some((s) => /^BAT\d*$/i.test(s))) {
        return true;
      }
    } catch {
      // Power supply sysfs optional
    }
  } else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('sysctl', ['-n', 'hw.model'], { timeout: 300 });
      if (/macbook/i.test(stdout)) return true;
    } catch {
      // Ignore
    }
  }
  return false;
}

function parsePortSpec(input: unknown, fallback: number[], maxPorts = 65535): number[] {
  const seen = new Uint8Array(65536);
  const out: number[] = [];

  const addPort = (p: number) => {
    if (Number.isInteger(p) && p >= 1 && p <= 65535 && seen[p] === 0 && out.length < maxPorts) {
      seen[p] = 1;
      out.push(p);
    }
  };

  const parseToken = (token: string) => {
    const clean = token.trim();
    if (!clean) return;
    const rangeMatch = clean.match(/^(\d{1,5})\s*-\s*(\d{1,5})$/);
    if (rangeMatch) {
      const a = Math.max(1, Math.min(65535, Number(rangeMatch[1])));
      const b = Math.max(1, Math.min(65535, Number(rangeMatch[2])));
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      for (let p = start; p <= end && out.length < maxPorts; p += 1) {
        addPort(p);
      }
      return;
    }
    if (/^\d{1,5}$/.test(clean)) {
      addPort(Number(clean));
    }
  };

  if (typeof input === 'string') {
    for (const part of input.split(/[,\s]+/)) {
      parseToken(part);
      if (out.length >= maxPorts) break;
    }
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'number') {
        addPort(item);
      } else if (typeof item === 'string') {
        for (const part of item.split(/[,\s]+/)) {
          parseToken(part);
          if (out.length >= maxPorts) break;
        }
      }
      if (out.length >= maxPorts) break;
    }
  }

  return out.length > 0 ? out : fallback;
}

function probeLanPort(
  ip: string,
  port: number,
  timeoutMs = 300
): Promise<{ port: number; open: boolean; alive: boolean; latencyMs: number | null; banner?: string }> {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let banner = '';
    const socket = net.createConnection({ host: ip, port, timeout: timeoutMs });

    const finish = (open: boolean, alive: boolean) => {
      if (settled) return;
      settled = true;
      const elapsed = Math.max(1, Date.now() - started);
      socket.destroy();
      resolve({
        port,
        open,
        alive,
        latencyMs: alive ? elapsed : null,
        banner: banner ? banner.slice(0, 96) : undefined,
      });
    };

    socket.on('connect', () => {
      setTimeout(() => finish(true, true), 60);
    });

    socket.on('data', (chunk) => {
      banner += chunk.toString('utf8').replace(/[\r\n]+/g, ' ').trim();
      finish(true, true);
    });

    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED') {
        finish(false, true);
      } else {
        finish(false, false);
      }
    });

    socket.on('timeout', () => finish(false, false));
  });
}

function decodeDnsName(buf: Buffer, startOffset: number): { name: string; nextOffset: number } | null {
  const labels: string[] = [];
  let offset = startOffset;
  let jumped = false;
  let finalNextOffset = startOffset;
  let guard = 0;

  while (offset < buf.length && guard < 32) {
    guard += 1;
    const len = buf[offset];
    if (len === 0) {
      if (!jumped) finalNextOffset = offset + 1;
      return { name: labels.join('.'), nextOffset: finalNextOffset };
    }
    if ((len & 0xc0) === 0xc0) {
      if (offset + 1 >= buf.length) return null;
      const ptr = ((len & 0x3f) << 8) | buf[offset + 1];
      if (!jumped) finalNextOffset = offset + 2;
      offset = ptr;
      jumped = true;
      continue;
    }
    if (offset + 1 + len > buf.length) return null;
    labels.push(buf.subarray(offset + 1, offset + 1 + len).toString('utf8'));
    offset += 1 + len;
    if (!jumped) finalNextOffset = offset;
  }
  return null;
}

function queryMdnsPtr(ip: string, timeoutMs = 350): Promise<string | null> {
  return new Promise((resolve) => {
    const parts = ip.split('.');
    if (parts.length !== 4) {
      resolve(null);
      return;
    }
    const revLabels = [...parts.reverse(), 'in-addr', 'arpa'];
    const nameChunks: Buffer[] = [];
    for (const label of revLabels) {
      const lb = Buffer.from(label, 'utf8');
      nameChunks.push(Buffer.from([lb.length]), lb);
    }
    nameChunks.push(Buffer.from([0x00]));
    const header = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const footer = Buffer.from([0x00, 0x0c, 0x00, 0x01]);
    const query = Buffer.concat([header, ...nameChunks, footer]);

    let settled = false;
    const sock = dgram.createSocket('udp4');
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        // Ignore
      }
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on('error', () => finish(null));
    sock.on('message', (msg) => {
      try {
        if (msg.length < 12) return;
        const anCount = msg.readUInt16BE(6);
        if (anCount === 0) return;
        let offset = 12;
        const qdCount = msg.readUInt16BE(4);
        for (let q = 0; q < qdCount; q += 1) {
          const decoded = decodeDnsName(msg, offset);
          if (!decoded) return;
          offset = decoded.nextOffset + 4;
        }
        for (let a = 0; a < anCount && offset + 10 <= msg.length; a += 1) {
          const nameDec = decodeDnsName(msg, offset);
          if (!nameDec) break;
          offset = nameDec.nextOffset;
          if (offset + 10 > msg.length) break;
          const rtype = msg.readUInt16BE(offset);
          const rdlen = msg.readUInt16BE(offset + 8);
          offset += 10;
          if (rtype === 12 && offset + rdlen <= msg.length) {
            const ptrDec = decodeDnsName(msg, offset);
            if (ptrDec?.name) {
              finish(ptrDec.name.replace(/\.+$/, ''));
              return;
            }
          }
          offset += rdlen;
        }
      } catch {
        // Ignore malformed packet
      }
    });

    try {
      sock.send(query, 5353, ip, (err) => {
        if (err) finish(null);
      });
    } catch {
      finish(null);
    }
  });
}

async function discoverLanHostname(ip: string): Promise<string | null> {
  const [rdns, mdns] = await Promise.all([
    Promise.race([
      dns.reverse(ip).then((res) => res[0] ?? null).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 350)),
    ]),
    queryMdnsPtr(ip, 350),
  ]);
  const direct = (mdns || rdns || '').replace(/\.+$/, '').trim();
  if (direct) return direct;

  if (process.platform === 'linux') {
    try {
      const { stdout } = await execFileAsync('avahi-resolve', ['-a', ip], { timeout: 350 });
      const parts = stdout.trim().split(/\s+/);
      if (parts.length >= 2 && parts[1]) {
        return parts[1].replace(/\.+$/, '');
      }
    } catch {
      // Avahi CLI optional
    }
  }
  return null;
}

async function probePortBatch(
  ip: string,
  ports: number[],
  concurrency: number,
  timeoutMs: number,
  collectAll = false
): Promise<{
  openPorts: Array<{ port: number; service: string; latencyMs: number | null; banner?: string }>;
  allResults: Array<{ port: number; open: boolean; latencyMs: number | null; banner?: string }>;
  alive: boolean;
  minLatency: number | null;
}> {
  const openPorts: Array<{ port: number; service: string; latencyMs: number | null; banner?: string }> = [];
  const allResults: Array<{ port: number; open: boolean; latencyMs: number | null; banner?: string }> = [];
  let alive = false;
  let minLatency: number | null = null;
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, ports.length)) }, async () => {
    while (cursor < ports.length) {
      const idx = cursor;
      cursor += 1;
      const port = ports[idx];
      const res = await probeLanPort(ip, port, timeoutMs);
      if (res.alive) {
        alive = true;
        if (res.latencyMs !== null && (minLatency === null || res.latencyMs < minLatency)) {
          minLatency = res.latencyMs;
        }
      }
      if (res.open) {
        openPorts.push({
          port: res.port,
          service: PORT_SERVICE_NAMES[res.port] ?? 'tcp',
          latencyMs: res.latencyMs,
          banner: res.banner,
        });
      }
      if (collectAll) {
        allResults.push({
          port: res.port,
          open: res.open,
          latencyMs: res.open ? res.latencyMs : null,
          banner: res.banner,
        });
      }
    }
  });

  await Promise.all(workers);
  openPorts.sort((a, b) => a.port - b.port);
  if (collectAll) {
    allResults.sort((a, b) => a.port - b.port);
  }
  return { openPorts, allResults, alive, minLatency };
}

function sanitizeNetworkLabel(input: string, maxLen = 80): string {
  return input.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function buildMdnsPtrQuery(serviceName: string): Buffer {
  const labels = serviceName.split('.').filter(Boolean);
  const nameChunks: Buffer[] = [];
  for (const label of labels) {
    const lb = Buffer.from(label, 'utf8');
    nameChunks.push(Buffer.from([lb.length]), lb);
  }
  nameChunks.push(Buffer.from([0x00]));
  const header = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  // QTYPE=PTR (12), QCLASS=IN (1) with unicast-response bit (0x8001) so devices reply directly to our ephemeral port
  const footer = Buffer.from([0x00, 0x0c, 0x80, 0x01]);
  return Buffer.concat([header, ...nameChunks, footer]);
}

interface MulticastDeviceHint {
  hostname?: string;
  serverInfo?: string;
  services: Set<string>;
}

function discoverSsdpDevices(
  targetIpSet: Set<string>,
  timeoutMs = 1500
): Promise<Map<string, MulticastDeviceHint>> {
  return new Promise((resolve) => {
    const found = new Map<string, MulticastDeviceHint>();
    let settled = false;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      try {
        sock.close();
      } catch {
        // Ignore close errors
      }
      resolve(found);
    };

    const timer = setTimeout(finish, timeoutMs);
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    sock.on('error', () => finish());
    sock.on('message', (msg, rinfo) => {
      if (!targetIpSet.has(rinfo.address) || found.size >= 512) return;
      const text = msg.toString('utf8');
      const serverMatch = text.match(/^SERVER:\s*(.+)$/im);
      const stMatch = text.match(/^ST:\s*(.+)$/im);
      const usnMatch = text.match(/^USN:\s*(.+)$/im);
      const existing = found.get(rinfo.address) ?? { services: new Set<string>() };
      if (serverMatch && !existing.serverInfo) {
        existing.serverInfo = sanitizeNetworkLabel(serverMatch[1], 100);
      }
      if (stMatch) {
        existing.services.add(sanitizeNetworkLabel(stMatch[1], 80));
      }
      if (usnMatch) {
        existing.services.add(sanitizeNetworkLabel(usnMatch[1], 80));
      }
      found.set(rinfo.address, existing);
    });

    const payloads = [
      'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: ssdp:all\r\n\r\n',
      'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:dial-multiscreen-org:service:dial:1\r\n\r\n',
    ].map((p) => Buffer.from(p, 'utf8'));

    const sendAll = () => {
      for (const payload of payloads) {
        try {
          sock.send(payload, 1900, '239.255.255.250');
        } catch {
          // Ignore multicast send failure
        }
      }
    };

    try {
      sock.bind(0, () => {
        try {
          sock.setMulticastTTL(2);
        } catch {
          // Optional
        }
        sendAll();
        retryTimer = setTimeout(sendAll, 320);
      });
    } catch {
      finish();
    }
  });
}

function discoverMdnsDevices(
  targetIpSet: Set<string>,
  timeoutMs = 1600
): Promise<Map<string, MulticastDeviceHint>> {
  return new Promise((resolve) => {
    const found = new Map<string, MulticastDeviceHint>();
    let settled = false;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(retryTimer);
      try {
        sock.close();
      } catch {
        // Ignore
      }
      resolve(found);
    };

    const timer = setTimeout(finish, timeoutMs);
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const recordHint = (ip: string, hostname?: string, service?: string) => {
      if (!targetIpSet.has(ip) || found.size >= 512) return;
      const entry = found.get(ip) ?? { services: new Set<string>() };
      if (hostname) {
        const cleanHost = sanitizeNetworkLabel(hostname.replace(/\.+$/, ''), 96);
        if (cleanHost && !cleanHost.startsWith('_') && !entry.hostname) {
          entry.hostname = cleanHost;
        }
      }
      if (service) {
        entry.services.add(sanitizeNetworkLabel(service, 80));
      }
      found.set(ip, entry);
    };

    sock.on('error', () => finish());
    sock.on('message', (msg, rinfo) => {
      try {
        if (targetIpSet.has(rinfo.address)) {
          recordHint(rinfo.address);
        }
        if (msg.length < 12) return;
        const qdCount = msg.readUInt16BE(4);
        const totalRr = msg.readUInt16BE(6) + msg.readUInt16BE(8) + msg.readUInt16BE(10);
        if (totalRr === 0) return;

        let offset = 12;
        for (let q = 0; q < qdCount && offset < msg.length; q += 1) {
          const decoded = decodeDnsName(msg, offset);
          if (!decoded) return;
          offset = decoded.nextOffset + 4;
        }

        const discoveredServices: string[] = [];
        let senderHost: string | undefined;

        for (let r = 0; r < totalRr && offset + 10 <= msg.length; r += 1) {
          const nameDec = decodeDnsName(msg, offset);
          if (!nameDec) break;
          offset = nameDec.nextOffset;
          if (offset + 10 > msg.length) break;
          const rtype = msg.readUInt16BE(offset);
          const rdlen = msg.readUInt16BE(offset + 8);
          offset += 10;
          if (offset + rdlen > msg.length) break;

          if (rtype === 1 && rdlen === 4) {
            // A record: maps a .local hostname directly to an IPv4 address
            const ip = `${msg[offset]}.${msg[offset + 1]}.${msg[offset + 2]}.${msg[offset + 3]}`;
            recordHint(ip, nameDec.name);
            if (ip === rinfo.address && !senderHost) {
              senderHost = nameDec.name;
            }
          } else if (rtype === 12) {
            // PTR record
            const ptrDec = decodeDnsName(msg, offset);
            if (ptrDec?.name) {
              discoveredServices.push(nameDec.name);
              discoveredServices.push(ptrDec.name);
            }
          } else if (rtype === 33 && rdlen > 6) {
            // SRV record: target hostname
            const srvTarget = decodeDnsName(msg, offset + 6);
            if (srvTarget?.name) {
              if (!senderHost) senderHost = srvTarget.name;
              discoveredServices.push(nameDec.name);
            }
          }
          offset += rdlen;
        }

        if (targetIpSet.has(rinfo.address)) {
          for (const svc of discoveredServices.slice(0, 12)) {
            recordHint(rinfo.address, senderHost, svc);
          }
        }
      } catch {
        // Ignore malformed mDNS frame
      }
    });

    const queries = [
      '_services._dns-sd._udp.local',
      '_airplay._tcp.local',
      '_raop._tcp.local',
      '_googlecast._tcp.local',
      '_companion-link._tcp.local',
      '_apple-mobdev2._tcp.local',
      '_androidtvremote2._tcp.local',
      '_hap._tcp.local',
      '_spotify-connect._tcp.local',
    ].map(buildMdnsPtrQuery);

    const sendAll = () => {
      for (const q of queries) {
        try {
          sock.send(q, 5353, '224.0.0.251');
        } catch {
          // Ignore multicast send failure
        }
      }
    };

    try {
      sock.bind(0, () => {
        try {
          sock.setMulticastTTL(2);
        } catch {
          // Optional
        }
        sendAll();
        retryTimer = setTimeout(sendAll, 360);
      });
    } catch {
      finish();
    }
  });
}

async function discoverAvahiCachedDevices(
  targetIpSet: Set<string>
): Promise<Map<string, MulticastDeviceHint>> {
  const found = new Map<string, MulticastDeviceHint>();
  if (process.platform !== 'linux') return found;
  try {
    const { stdout } = await execFileAsync('avahi-browse', ['-a', '-r', '-t', '-p'], {
      timeout: 1100,
      maxBuffer: 512 * 1024,
    });
    for (const line of stdout.split(/\r?\n/)) {
      if (!line.startsWith('=')) continue;
      const parts = line.split(';');
      // =;iface;IPv4;instance;type;domain;hostname;ip;port;txt
      if (parts.length < 9) continue;
      const instance = parts[3] || '';
      const svcType = parts[4] || '';
      const host = parts[6] || '';
      const ip = parts[7] || '';
      if (!targetIpSet.has(ip)) continue;
      const entry = found.get(ip) ?? { services: new Set<string>() };
      if (!entry.hostname && host) {
        entry.hostname = sanitizeNetworkLabel(host.replace(/\.+$/, ''), 96);
      }
      if (svcType) entry.services.add(sanitizeNetworkLabel(svcType, 80));
      if (instance) entry.services.add(sanitizeNetworkLabel(instance, 80));
      found.set(ip, entry);
    }
  } catch {
    // avahi-browse is optional
  }
  return found;
}

async function sendUdpWakeSweep(targetIps: string[]): Promise<void> {
  const sock = dgram.createSocket('udp4');
  sock.on('error', () => {
    // Ignore transient UDP socket errors
  });
  const wakePayload = Buffer.from([0x00]);
  const waveSize = 32;
  try {
    for (let i = 0; i < targetIps.length; i += waveSize) {
      const wave = targetIps.slice(i, i + waveSize);
      for (const ip of wave) {
        try {
          sock.send(wakePayload, 9, ip);
        } catch {
          // Ignore unreachable host errors
        }
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    try {
      sock.close();
    } catch {
      // Ignore
    }
  }
}

async function pingLanHost(ip: string): Promise<number | null> {
  if (!net.isIPv4(ip)) return null;
  const started = process.hrtime.bigint();
  try {
    const args =
      process.platform === 'win32'
        ? ['-n', '1', '-w', '600', ip]
        : process.platform === 'darwin'
          ? ['-c', '1', '-W', '600', ip]
          : ['-c', '1', '-W', '1', ip];
    const { stdout } = await execFileAsync('ping', args, { timeout: 1150 });
    const rttMatch = stdout.match(/time[=<]\s*([\d.]+)\s*ms/i);
    if (rttMatch) {
      const parsed = Number(rttMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.round(parsed * 10) / 10;
      }
    }
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
    return Math.max(0.1, Math.round(elapsedMs * 10) / 10);
  } catch {
    return null;
  }
}

async function scanLocalSubnet(cidrInput: string, requestedPorts: number[]) {
  const startedAt = Date.now();
  const match = cidrInput.trim().match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\/(\d{1,2})$/);
  if (!match) {
    throw new Error('CIDR must be in IPv4 format such as 192.168.1.0/24.');
  }
  const baseIp = match[1];
  const prefix = Number(match[2]);
  if (!net.isIPv4(baseIp) || prefix < 16 || prefix > 30) {
    throw new Error('CIDR prefix must be between /16 and /30.');
  }
  if (isMetadataOrUnsafeIp(baseIp)) {
    throw new Error('Link-local metadata and multicast ranges cannot be scanned.');
  }

  // Clamp scan window to at most /24 (254 host addresses) around baseIp so sweeps complete quickly
  const effectivePrefix = Math.max(24, prefix);
  const maskInt = (~0 << (32 - effectivePrefix)) >>> 0;
  const networkInt = (ipv4ToInt(baseIp) & maskInt) >>> 0;
  const hostCount = Math.min(254, (1 << (32 - effectivePrefix)) - 2);
  const normalizedCidr = `${intToIpv4(networkInt)}/${effectivePrefix}`;

  const targetIps: string[] = [];
  for (let i = 1; i <= hostCount; i += 1) {
    const candidate = intToIpv4((networkInt + i) >>> 0);
    if (!isMetadataOrUnsafeIp(candidate)) {
      targetIps.push(candidate);
    }
  }
  const targetIpSet = new Set(targetIps);

  const localInterfaces = getLocalInterfaces();
  const localIps = new Set(localInterfaces.map((iface) => iface.address));
  const localHostname = os.hostname();
  const ports = requestedPorts.length > 0 ? requestedPorts : [22, 80, 443, 445, 3389, 8080];
  // Includes mobile (iOS 62078, Android ADB 5555) & Smart TV / streaming ports (LG 3000, AirPlay 7000, Samsung 8001, Cast 8008/8009, Roku 8060, Android TV 6466)
  const discoveryPorts = [22, 80, 443, 445, 3000, 3389, 5555, 5900, 6466, 7000, 8001, 8008, 8009, 8060, 62078];
  const localIsLaptop = await isLocalMachineLaptop();

  const hostState = new Map<
    string,
    {
      openPorts: Array<{ port: number; service: string; latencyMs: number | null; banner?: string }>;
      aliveViaTcp: boolean;
      aliveViaIcmp: boolean;
      minLatency: number | null;
    }
  >();

  // Snapshot existing ARP neighbors BEFORE scanning 254 IPs (prevents Linux gc_thresh cache eviction from dropping sleeping phones/TVs)
  const arpBefore = await readArpNeighbors();

  // Launch active SSDP/UPnP (Smart TVs), mDNS/Bonjour (iPhones, Androids, Apple TV, Chromecast), and Avahi browse in parallel
  const multicastPromise = Promise.all([
    discoverSsdpDevices(targetIpSet, 1600),
    discoverMdnsDevices(targetIpSet, 1700),
    discoverAvahiCachedDevices(targetIpSet),
  ]);

  // Phase 1A: Paced UDP ARP-trigger wake sweep (triggers Layer-2 ARP resolution even on stealth-firewall phones/TVs)
  await sendUdpWakeSweep(targetIps);
  await new Promise((r) => setTimeout(r, 140));
  const arpAfterUdp = await readArpNeighbors();

  // Phase 1B: Batched ICMP ping sweep (wakes Wi-Fi DTIM power-save phones & Smart TVs and records RTT)
  const pingBatchSize = 32;
  for (let i = 0; i < targetIps.length; i += pingBatchSize) {
    const batch = targetIps.slice(i, i + pingBatchSize);
    await Promise.all(
      batch.map(async (ip) => {
        const rtt = await pingLanHost(ip);
        if (rtt !== null) {
          const prev = hostState.get(ip);
          hostState.set(ip, {
            openPorts: prev?.openPorts ?? [],
            aliveViaTcp: Boolean(prev?.aliveViaTcp),
            aliveViaIcmp: true,
            minLatency: prev?.minLatency !== null && prev?.minLatency !== undefined ? Math.min(prev.minLatency, rtt) : rtt,
          });
        }
      })
    );
  }
  const arpAfterPing = await readArpNeighbors();

  // Phase 1C: TCP reachability probes (420ms timeout + smaller batches so Wi-Fi devices have time to wake & reply)
  const batchSize = 24;
  for (let i = 0; i < targetIps.length; i += batchSize) {
    const batch = targetIps.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (ip) => {
        const quick = await Promise.all(discoveryPorts.map((p) => probeLanPort(ip, p, 420)));
        const latencies = quick.map((r) => r.latencyMs).filter((ms): ms is number => ms !== null);
        const minLatency = latencies.length > 0 ? Math.min(...latencies) : null;
        if (quick.some((r) => r.alive)) {
          const prev = hostState.get(ip);
          const mergedMin =
            prev?.minLatency !== null && prev?.minLatency !== undefined && minLatency !== null
              ? Math.min(prev.minLatency, minLatency)
              : minLatency ?? prev?.minLatency ?? null;
          hostState.set(ip, {
            openPorts: prev?.openPorts ?? [],
            aliveViaTcp: true,
            aliveViaIcmp: Boolean(prev?.aliveViaIcmp),
            minLatency: mergedMin,
          });
        }
      })
    );
  }

  // Allow lagging Wi-Fi DTIM ARP replies to settle before final neighbor table read
  await new Promise((r) => setTimeout(r, 220));
  const [ssdpMap, mdnsMap, avahiMap] = await multicastPromise;
  const arpAfterTcp = await readArpNeighbors();

  // Merge all ARP snapshots taken during the scan (before/after UDP/after ping/after TCP)
  const arpMerged = new Map<string, string>();
  for (const [ip, mac] of arpAfterUdp.entries()) arpMerged.set(ip, mac);
  for (const [ip, mac] of arpAfterPing.entries()) arpMerged.set(ip, mac);
  for (const [ip, mac] of arpAfterTcp.entries()) arpMerged.set(ip, mac);

  // Re-verify any pre-existing ARP neighbors in this subnet that might have been evicted during the 254-IP sweep
  const preExistingToVerify = targetIps.filter((ip) => arpBefore.has(ip) && !arpMerged.has(ip) && !hostState.has(ip));
  if (preExistingToVerify.length > 0) {
    await sendUdpWakeSweep(preExistingToVerify);
    await Promise.all(
      preExistingToVerify.map(async (ip) => {
        const rtt = await pingLanHost(ip);
        if (rtt !== null) {
          hostState.set(ip, { openPorts: [], aliveViaTcp: false, aliveViaIcmp: true, minLatency: rtt });
        }
      })
    );
    await new Promise((r) => setTimeout(r, 150));
    const arpVerify = await readArpNeighbors();
    for (const ip of preExistingToVerify) {
      const verifiedMac = arpVerify.get(ip) ?? arpBefore.get(ip);
      if (verifiedMac && (arpVerify.has(ip) || hostState.has(ip) || ssdpMap.has(ip) || mdnsMap.has(ip) || avahiMap.has(ip))) {
        arpMerged.set(ip, verifiedMac);
      }
    }
  }
  // Ensure MAC is populated for any host discovered via multicast/ping/TCP even if evicted later
  for (const [ip, mac] of arpBefore.entries()) {
    if (!arpMerged.has(ip) && (hostState.has(ip) || ssdpMap.has(ip) || mdnsMap.has(ip) || avahiMap.has(ip))) {
      arpMerged.set(ip, mac);
    }
  }

  const discoveredIps = new Set<string>();
  for (const ip of targetIps) {
    if (
      hostState.has(ip) ||
      arpMerged.has(ip) ||
      ssdpMap.has(ip) ||
      mdnsMap.has(ip) ||
      avahiMap.has(ip) ||
      localIps.has(ip)
    ) {
      discoveredIps.add(ip);
    }
  }

  const orderedIps = Array.from(discoveredIps).sort((a, b) => ipv4ToInt(a) - ipv4ToInt(b));

  // Phase 2: Deep port sweep ONLY on discovered live hosts using bounded concurrency
  // For stealth-firewall hosts (0 TCP responses in Phase 1) during Full 65,535 scans, scan a priority list of standard/mobile/TV ports so full scans don't stall for minutes on silent drops
  const stealthPriorityPortSet = new Set<number>([
    ...Object.keys(PORT_SERVICE_NAMES).map(Number),
    ...discoveryPorts,
    81, 82, 444, 554, 1900, 3001, 5001, 5357, 6467, 7100, 8002, 8082, 8088, 8090, 8123, 9080, 9197, 49152, 49153, 52235, 55000,
  ]);
  const portTimeout = ports.length > 1024 ? 170 : 260;
  const portConcurrency = ports.length > 1024 ? 220 : 64;
  for (const ip of orderedIps) {
    const prev = hostState.get(ip);
    const effectivePorts =
      ports.length > 4096 && !prev?.aliveViaTcp
        ? ports.filter((p) => stealthPriorityPortSet.has(p))
        : ports;
    const scanRes = await probePortBatch(ip, effectivePorts.length > 0 ? effectivePorts : discoveryPorts, portConcurrency, portTimeout, false);
    hostState.set(ip, {
      openPorts: scanRes.openPorts,
      aliveViaTcp: Boolean(prev?.aliveViaTcp || scanRes.alive),
      aliveViaIcmp: Boolean(prev?.aliveViaIcmp),
      minLatency: scanRes.minLatency ?? prev?.minLatency ?? null,
    });
  }

  const reverseNames = await Promise.all(orderedIps.map((ip) => discoverLanHostname(ip)));

  const hosts = orderedIps.map((ip, idx) => {
    const state = hostState.get(ip);
    const mac = arpMerged.get(ip);
    const vendorInfo = lookupMacVendor(mac);
    const ssdpInfo = ssdpMap.get(ip);
    const mdnsInfo = mdnsMap.get(ip);
    const avahiInfo = avahiMap.get(ip);
    const openPorts = state?.openPorts ?? [];
    const portNums = new Set(openPorts.map((p) => p.port));
    const isLocalHost = localIps.has(ip);
    const lastOctet = Number(ip.split('.')[3]);
    const isGateway = !isLocalHost && (lastOctet === 1 || lastOctet === 254);

    const multicastServices = [
      ...(ssdpInfo ? Array.from(ssdpInfo.services) : []),
      ...(ssdpInfo?.serverInfo ? [ssdpInfo.serverInfo] : []),
      ...(mdnsInfo ? Array.from(mdnsInfo.services) : []),
      ...(avahiInfo ? Array.from(avahiInfo.services) : []),
    ].join(' ');
    const multicastLower = multicastServices.toLowerCase();

    const rdns = reverseNames[idx] || avahiInfo?.hostname || mdnsInfo?.hostname || null;
    const hostname = isLocalHost
      ? localHostname
      : rdns || (isGateway ? `gateway-${ip.split('.').slice(2).join('-')}` : `host-${ip.split('.').slice(2).join('-')}`);
    const hostLower = hostname.toLowerCase();

    const hasServerOrDesktopPort =
      portNums.has(22) ||
      portNums.has(80) ||
      portNums.has(443) ||
      portNums.has(139) ||
      portNums.has(445) ||
      portNums.has(3389) ||
      portNums.has(5432) ||
      portNums.has(3306) ||
      portNums.has(6379) ||
      portNums.has(27017) ||
      portNums.has(8080) ||
      portNums.has(3000);
    const hasTvPort =
      portNums.has(7000) ||
      portNums.has(7100) ||
      portNums.has(8001) ||
      portNums.has(8002) ||
      portNums.has(8008) ||
      portNums.has(8009) ||
      portNums.has(8060) ||
      portNums.has(3001) ||
      portNums.has(6466) ||
      portNums.has(6467) ||
      portNums.has(9197) ||
      portNums.has(55000);
    const hasIotPort = portNums.has(9100) || portNums.has(631) || portNums.has(1883) || portNums.has(1400) || hasTvPort;
    const hasDatabasePort = portNums.has(5432) || portNums.has(3306) || portNums.has(6379) || portNums.has(27017);
    const hasWebServerPair = portNums.has(80) && portNums.has(443);

    const tvRegex =
      /(smart[\s_-]?tv|\btv\b|roku|webos|tizen|bravia|chromecast|googlecast|_googlecast|androidtv|_androidtvremote|fire[\s_-]?tv|apple[\s_-]?tv|vizio|hisense|tcl|shield|dial-multiscreen|mediarenderer|samsung.*upnp|lg.*tv)/i;
    const phoneNameRegex =
      /(iphone|ipad|pixel|galaxy|android|oneplus|xiaomi|redmi|poco|moto|motorola|huawei|honor|oppo|vivo|realme|\bphone\b|\bmobile\b|\bsm-[gsafn]\d)/i;
    const mdnsPhoneHint = /(_apple-mobdev2|_rdlink)/i.test(multicastLower);
    const laptopNameRegex =
      /(macbook|mbp|mba|laptop|notebook|thinkpad|ideapad|yoga|xps|latitude|inspiron|elitebook|probook|pavilion|envy|spectre|zenbook|vivobook|zephyrus|chromebook|surface|framework|matebook|\bgram\b)/i;
    const desktopMacRegex = /(imac|mac-mini|macmini|mac-studio|mac-pro)/i;
    const desktopPcRegex = /(desktop|tower|optiplex|workstation|server|nas|proxmox|homelab|docker|k8s|\bpi\b|raspberry)/i;

    const isSmartTv =
      !isLocalHost &&
      !isGateway &&
      (hasTvPort ||
        tvRegex.test(hostLower) ||
        tvRegex.test(multicastLower) ||
        (vendorInfo?.vendor && /^(LG Electronics|Roku|Vizio|Amazon Fire TV|Sony)$/i.test(vendorInfo.vendor) && !hasServerOrDesktopPort));

    let role: 'router' | 'database' | 'server' | 'workstation' | 'laptop' | 'phone' | 'access_point' | 'storage' | 'iot' = 'workstation';
    let osGuess: 'linux' | 'windows' | 'macos' | 'ios' | 'android' | 'embedded' | 'unknown' = 'unknown';
    let osVersion: string | undefined = isLocalHost ? `${os.type()} ${os.release().split('.')[0]}` : undefined;

    if (isGateway || (portNums.has(53) && (portNums.has(80) || portNums.has(443)))) {
      role = 'router';
      osGuess = 'embedded';
    } else if (isSmartTv) {
      role = 'iot';
      if (portNums.has(6466) || portNums.has(6467) || /androidtv|google tv|shield/i.test(`${hostLower} ${multicastLower}`)) {
        osGuess = 'android';
        osVersion = 'Smart TV (Android / Google TV)';
      } else if (portNums.has(8060) || /roku/i.test(`${hostLower} ${multicastLower} ${vendorInfo?.vendor ?? ''}`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV (Roku OS)';
      } else if (portNums.has(3001) || /webos|lg electronics/i.test(`${hostLower} ${multicastLower} ${vendorInfo?.vendor ?? ''}`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV (LG WebOS)';
      } else if (portNums.has(8001) || portNums.has(8002) || portNums.has(9197) || /tizen|samsung/i.test(`${hostLower} ${multicastLower} ${vendorInfo?.vendor ?? ''}`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV (Samsung Tizen)';
      } else if (portNums.has(8008) || portNums.has(8009) || /chromecast|googlecast/i.test(`${hostLower} ${multicastLower}`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV / Google Cast';
      } else if (portNums.has(7000) || portNums.has(7100) || /airplay|apple.?tv/i.test(`${hostLower} ${multicastLower}`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV / AirPlay';
      } else {
        osGuess = 'embedded';
        osVersion = vendorInfo?.vendor ? `Smart TV (${vendorInfo.vendor})` : 'Smart TV / Media';
      }
    } else if (!isLocalHost && (portNums.has(62078) || mdnsPhoneHint || /\b(iphone|ipad)\b|iphone|ipad/i.test(hostLower))) {
      role = 'phone';
      osGuess = 'ios';
      osVersion = portNums.has(62078) ? 'iOS (Lockdownd)' : 'iOS';
    } else if (!isLocalHost && (portNums.has(5555) || phoneNameRegex.test(hostLower))) {
      role = 'phone';
      osGuess = 'android';
      osVersion = portNums.has(5555) ? 'Android (ADB Wi-Fi)' : 'Android';
    } else if (!isLocalHost && vendorInfo?.category === 'android_mobile' && !hasServerOrDesktopPort && !hasIotPort) {
      role = 'phone';
      osGuess = 'android';
      osVersion = `${vendorInfo.vendor} Mobile`;
    } else if (!isLocalHost && vendorInfo?.isRandomizedMac && !hasServerOrDesktopPort && !hasIotPort) {
      role = 'phone';
      osGuess = 'unknown';
      osVersion = 'Private Wi-Fi MAC';
    } else if (isLocalHost && localIsLaptop) {
      role = 'laptop';
    } else if (!isLocalHost && laptopNameRegex.test(hostLower)) {
      role = 'laptop';
      if (/macbook|mbp|mba/.test(hostLower) || vendorInfo?.category === 'apple') {
        osGuess = 'macos';
        osVersion = 'Apple macOS';
      } else if (/chromebook/.test(hostLower)) {
        osGuess = 'linux';
        osVersion = 'ChromeOS / Linux';
      }
    } else if (!isLocalHost && vendorInfo?.category === 'apple' && !desktopMacRegex.test(hostLower) && !hasDatabasePort && !hasWebServerPair) {
      role = 'laptop';
      osGuess = 'macos';
      osVersion = 'Apple macOS';
    } else if (
      !isLocalHost &&
      vendorInfo?.category === 'laptop_oem' &&
      !desktopPcRegex.test(hostLower) &&
      !hasDatabasePort &&
      !hasIotPort &&
      !hasWebServerPair
    ) {
      role = 'laptop';
    } else if (hasDatabasePort) {
      role = 'database';
    } else if (hasIotPort || (vendorInfo?.category === 'iot' && !hasServerOrDesktopPort)) {
      role = 'iot';
      osGuess = 'embedded';
    } else if ((portNums.has(445) || portNums.has(3389)) && !portNums.has(80) && !portNums.has(443) && !portNums.has(22)) {
      role = 'workstation';
    } else if (portNums.has(22) || portNums.has(80) || portNums.has(443) || portNums.has(8080) || portNums.has(3000)) {
      role = 'server';
    }

    if (osGuess === 'unknown') {
      if (isLocalHost) {
        osGuess = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
      } else if (portNums.has(445) || portNums.has(3389) || portNums.has(139)) {
        osGuess = 'windows';
      } else if (vendorInfo?.category === 'apple' || portNums.has(548)) {
        osGuess = 'macos';
      } else if (portNums.has(22)) {
        osGuess = 'linux';
      } else if (portNums.has(9100)) {
        osGuess = 'embedded';
      }
    }

    const detectionMethod: 'arp' | 'tcp' | 'arp+tcp' | 'local' = isLocalHost
      ? 'local'
      : mac && (state?.aliveViaTcp || state?.aliveViaIcmp)
        ? 'arp+tcp'
        : mac
          ? 'arp'
          : 'tcp';

    return {
      ip,
      hostname,
      mac,
      vendor: vendorInfo?.vendor,
      latencyMs: isLocalHost ? 0.1 : state?.minLatency ?? null,
      isLocalHost,
      isGateway,
      role,
      os: osGuess,
      osVersion,
      openPorts,
      detectionMethod,
    };
  });

  const gatewayIp = hosts.find((h) => h.isGateway)?.ip;
  const localIp = hosts.find((h) => h.isLocalHost)?.ip ?? localInterfaces[0]?.address;

  return {
    cidr: normalizedCidr,
    localIp,
    gatewayIp,
    scannedCount: targetIps.length,
    totalPortsScanned: ports.length,
    durationMs: Date.now() - startedAt,
    hosts,
  };
}

function checkTcpPort(ip: string, port: number, timeoutMs = 1800): Promise<{ port: number; open: boolean; latencyMs: number | null; banner?: string }> {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    let banner = '';

    const socket = net.createConnection({ host: ip, port, timeout: timeoutMs });

    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      const elapsed = Date.now() - started;
      socket.destroy();
      resolve({
        port,
        open,
        latencyMs: open ? elapsed : null,
        banner: banner ? banner.slice(0, 120) : undefined,
      });
    };

    socket.on('connect', () => {
      // Brief wait for spontaneous banners like SSH/SMTP, otherwise close quickly
      setTimeout(() => finish(true), 120);
    });

    socket.on('data', (chunk) => {
      banner += chunk.toString('utf8').replace(/[\r\n]+/g, ' ').trim();
      finish(true);
    });

    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
  });
}

function inspectTlsCert(ip: string, servername: string, port = 443): Promise<{ subject?: string; issuer?: string; validTo?: string; protocol?: string } | null> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host: ip,
        port,
        servername: net.isIP(servername) ? undefined : servername,
        timeout: 2200,
        rejectUnauthorized: false,
      },
      () => {
        try {
          const cert = socket.getPeerCertificate();
          const protocol = socket.getProtocol() ?? undefined;
          socket.end();
          if (!cert || Object.keys(cert).length === 0) {
            resolve(null);
            return;
          }
          resolve({
            subject: typeof cert.subject?.CN === 'string' ? cert.subject.CN : undefined,
            issuer: typeof cert.issuer?.O === 'string' ? cert.issuer.O : typeof cert.issuer?.CN === 'string' ? cert.issuer.CN : undefined,
            validTo: typeof cert.valid_to === 'string' ? cert.valid_to : undefined,
            protocol,
          });
        } catch {
          socket.destroy();
          resolve(null);
        }
      }
    );
    socket.on('timeout', () => {
      socket.destroy();
      resolve(null);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(null);
    });
  });
}

const ALLOWED_SERVER_ORIGINS = String(process.env.FYXOR_ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function isValidHostHeaderSyntax(hostHeader: string): boolean {
  return /^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i.test(
    hostHeader.trim()
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAllowedApiOrigin(
  originHeader: string | undefined,
  reqHostHeader: string | undefined,
  forwardedHostHeader?: string | undefined
): boolean {
  if (!originHeader) return true;
  if (originHeader === 'null') return false;
  try {
    const parsed = new URL(originHeader);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const hostLower = parsed.hostname.toLowerCase();
    if (ALLOWED_SERVER_ORIGINS.includes(parsed.origin)) {
      return true;
    }
    const candidateHosts: string[] = [];
    if (reqHostHeader && isValidHostHeaderSyntax(reqHostHeader)) {
      candidateHosts.push(reqHostHeader.trim().toLowerCase());
    }
    if (isCloudRuntime() && forwardedHostHeader) {
      const firstFwd = forwardedHostHeader.split(',')[0].trim();
      if (firstFwd && isValidHostHeaderSyntax(firstFwd)) {
        candidateHosts.push(firstFwd.toLowerCase());
      }
    }
    if (candidateHosts.includes(parsed.host.toLowerCase())) {
      if (!isCloudRuntime() || /\.run\.app$/i.test(hostLower)) {
        return true;
      }
    }
    // Allow matching loopback host even without port mismatch only when no Host header is present
    if (!reqHostHeader && ['localhost', '127.0.0.1', '[::1]'].includes(hostLower)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const probeRateBuckets = new Map<string, number[]>();
const monitorRateBuckets = new Map<string, number[]>();
const downloadRateBuckets = new Map<string, number[]>();
const workspaceRateBuckets = new Map<string, number[]>();
const packetsRateBuckets = new Map<string, number[]>();
const authRateBuckets = new Map<string, number[]>();
const PROBE_RATE_WINDOW_MS = 60_000;
const PROBE_RATE_MAX = 30;
const MONITOR_RATE_MAX = 60;
const DOWNLOAD_RATE_MAX = 12;
const WORKSPACE_RATE_MAX = 45;
const PACKETS_RATE_MAX = 20;
const AUTH_RATE_MAX = 5;
let activeHeavyScanCount = 0;
let activeMonitorSweepCount = 0;
let activeDownloadCount = 0;
let activeSnmpSweepCount = 0;

// ---------------------------------------------------------------------------
// Optional Server-Side Admin Passcode Auth (enabled when FYXOR_ADMIN_PASSWORD is set)
// ---------------------------------------------------------------------------

const ADMIN_PASSCODE_RAW = (process.env.FYXOR_ADMIN_PASSWORD ?? '').trim();
const ADMIN_AUTH_ENABLED = ADMIN_PASSCODE_RAW.length > 0;
const ADMIN_PASSCODE_SALT = ADMIN_AUTH_ENABLED ? crypto.randomBytes(16) : null;
const ADMIN_PASSCODE_HASH =
  ADMIN_AUTH_ENABLED && ADMIN_PASSCODE_SALT
    ? crypto.scryptSync(ADMIN_PASSCODE_RAW, ADMIN_PASSCODE_SALT, 32)
    : null;
const SESSION_SIGNING_KEY = process.env.FYXOR_SESSION_SECRET?.trim()
  ? crypto.createHash('sha256').update(process.env.FYXOR_SESSION_SECRET.trim()).digest()
  : crypto.randomBytes(32);
const SESSION_TTL_SEC = 12 * 60 * 60;
const revokedSessionJtis = new Map<string, number>();
const oneTimeTickets = new Map<string, { purpose: 'packets' | 'download'; expiresAt: number }>();

async function verifyAdminPasscode(candidate: string): Promise<boolean> {
  if (!ADMIN_AUTH_ENABLED || !ADMIN_PASSCODE_SALT || !ADMIN_PASSCODE_HASH) return false;
  if (!candidate || candidate.length > 256) return false;
  const derived = (await scryptAsync(candidate, ADMIN_PASSCODE_SALT, 32)) as Buffer;
  return crypto.timingSafeEqual(derived, ADMIN_PASSCODE_HASH);
}

function issueAdminSessionToken(): { token: string; expiresInSec: number } {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    sub: 'admin',
    jti: crypto.randomBytes(12).toString('hex'),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SEC,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(body).digest('base64url');
  return { token: `${body}.${sig}`, expiresInSec: SESSION_TTL_SEC };
}

function verifyAdminSessionToken(token: string | undefined): { jti: string; exp: number } | null {
  if (!token || typeof token !== 'string' || token.length > 512) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(body).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      sub?: unknown;
      jti?: unknown;
      exp?: unknown;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      parsed.sub !== 'admin' ||
      typeof parsed.jti !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    if (revokedSessionJtis.has(parsed.jti)) return null;
    return { jti: parsed.jti, exp: parsed.exp };
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string') return undefined;
  const match = auth.match(/^Bearer\s+([A-Za-z0-9_.-]+)$/);
  return match ? match[1] : undefined;
}

function issueOneTimeTicket(purpose: 'packets' | 'download'): string {
  const now = Date.now();
  for (const [key, meta] of oneTimeTickets.entries()) {
    if (meta.expiresAt <= now) oneTimeTickets.delete(key);
  }
  if (oneTimeTickets.size >= 64) {
    const oldest = oneTimeTickets.keys().next().value;
    if (oldest !== undefined) oneTimeTickets.delete(oldest);
  }
  const ticket = crypto.randomBytes(24).toString('base64url');
  oneTimeTickets.set(ticket, { purpose, expiresAt: now + 30_000 });
  return ticket;
}

function consumeOneTimeTicket(ticket: unknown, expectedPurpose: 'packets' | 'download'): boolean {
  if (typeof ticket !== 'string' || !ticket || ticket.length > 64) return false;
  const entry = oneTimeTickets.get(ticket);
  if (!entry) return false;
  oneTimeTickets.delete(ticket);
  return entry.purpose === expectedPurpose && entry.expiresAt > Date.now();
}

function getClientIpKey(req: Request): string {
  if (isCloudRuntime()) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[xff.length - 1] : xff;
    if (typeof raw === 'string' && raw.trim()) {
      const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
      const rightmost = parts[parts.length - 1];
      if (rightmost && net.isIP(rightmost)) {
        return rightmost;
      }
    }
  }
  return req.socket.remoteAddress ?? 'local';
}

function checkBucketRateLimit(
  buckets: Map<string, number[]>,
  req: Request,
  maxRequests: number
): boolean {
  const clientKey = getClientIpKey(req);
  const now = Date.now();
  const prev = (buckets.get(clientKey) ?? []).filter((ts) => now - ts < PROBE_RATE_WINDOW_MS);
  if (prev.length >= maxRequests) {
    buckets.set(clientKey, prev);
    return false;
  }
  prev.push(now);
  buckets.delete(clientKey);
  buckets.set(clientKey, prev);
  if (buckets.size > 512) {
    for (const [k, stamps] of buckets.entries()) {
      const fresh = stamps.filter((ts) => now - ts < PROBE_RATE_WINDOW_MS);
      if (fresh.length === 0) {
        buckets.delete(k);
      }
    }
    while (buckets.size > 512) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }
  return true;
}

function checkProbeRateLimit(req: Request): boolean {
  return checkBucketRateLimit(probeRateBuckets, req, PROBE_RATE_MAX);
}

function checkMonitorRateLimit(req: Request): boolean {
  return checkBucketRateLimit(monitorRateBuckets, req, MONITOR_RATE_MAX);
}

function checkDownloadRateLimit(req: Request): boolean {
  return checkBucketRateLimit(downloadRateBuckets, req, DOWNLOAD_RATE_MAX);
}

function checkWorkspaceRateLimit(req: Request): boolean {
  return checkBucketRateLimit(workspaceRateBuckets, req, WORKSPACE_RATE_MAX);
}

function checkPacketsRateLimit(req: Request): boolean {
  return checkBucketRateLimit(packetsRateBuckets, req, PACKETS_RATE_MAX);
}

function checkAuthRateLimit(req: Request): boolean {
  return checkBucketRateLimit(authRateBuckets, req, AUTH_RATE_MAX);
}

function probeMonitorPort(
  ip: string,
  port: number,
  timeoutMs: number
): Promise<{ port: number; open: boolean; alive: boolean; latencyMs: number | null }> {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    const socket = net.createConnection({ host: ip, port, timeout: timeoutMs });

    const finish = (open: boolean, alive: boolean) => {
      if (settled) return;
      settled = true;
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
      const rounded = Math.max(0.1, Math.round(elapsedMs * 10) / 10);
      socket.destroy();
      resolve({
        port,
        open,
        alive,
        latencyMs: alive ? rounded : null,
      });
    };

    socket.on('connect', () => finish(true, true));
    socket.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED') {
        finish(false, true);
      } else {
        finish(false, false);
      }
    });
    socket.on('timeout', () => finish(false, false));
  });
}

function probeMonitorHttp(
  ip: string,
  hostname: string,
  port: number,
  useHttps: boolean,
  timeoutMs: number
): Promise<{
  port: number;
  open: boolean;
  alive: boolean;
  latencyMs: number | null;
  checkMode: 'http' | 'https';
  httpStatus: number | null;
  tlsDaysRemaining?: number | null;
  tlsExpiresAt?: string | null;
  tlsIssuer?: string;
  tlsSubject?: string;
  error?: string;
}> {
  const checkMode: 'http' | 'https' = useHttps ? 'https' : 'http';
  if (/[\r\n\s\x00-\x1f]/.test(hostname)) {
    return Promise.resolve({
      port,
      open: false,
      alive: false,
      latencyMs: null,
      checkMode,
      httpStatus: null,
      error: 'Invalid hostname header.',
    });
  }
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    const budgetMs = Math.max(timeoutMs, 1500);
    let reqRef: http.ClientRequest | null = null;

    const finish = (
      open: boolean,
      alive: boolean,
      httpStatus: number | null,
      error?: string,
      tlsMeta?: {
        tlsDaysRemaining: number | null;
        tlsExpiresAt: string | null;
        tlsIssuer?: string;
        tlsSubject?: string;
      }
    ) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
      const rounded = Math.max(0.1, Math.round(elapsedMs * 10) / 10);
      resolve({
        port,
        open,
        alive,
        latencyMs: alive ? rounded : null,
        checkMode,
        httpStatus,
        ...(tlsMeta ?? {}),
        error,
      });
    };

    const deadlineTimer = setTimeout(() => {
      reqRef?.destroy();
      finish(false, false, null, 'HTTP request timed out');
    }, budgetMs + 400);

    const reqOpts: http.RequestOptions & https.RequestOptions = {
      host: ip,
      port,
      path: '/',
      method: 'HEAD',
      timeout: budgetMs,
      servername: useHttps && !net.isIP(hostname) ? hostname : undefined,
      rejectUnauthorized: false,
      headers: {
        Host: hostname,
        Connection: 'close',
      },
    };

    const transport = useHttps ? https : http;
    const req = transport.request(reqOpts, (resp) => {
      const code = typeof resp.statusCode === 'number' ? resp.statusCode : null;
      let tlsMeta:
        | {
            tlsDaysRemaining: number | null;
            tlsExpiresAt: string | null;
            tlsIssuer?: string;
            tlsSubject?: string;
          }
        | undefined;
      if (useHttps) {
        try {
          const tlsSocket = resp.socket as tls.TLSSocket | undefined;
          const cert = tlsSocket && typeof tlsSocket.getPeerCertificate === 'function'
            ? tlsSocket.getPeerCertificate()
            : null;
          if (cert && typeof cert.valid_to === 'string' && cert.valid_to) {
            const parsedExpiry = Date.parse(cert.valid_to);
            if (Number.isFinite(parsedExpiry)) {
              const daysRemaining = Math.floor((parsedExpiry - Date.now()) / 86_400_000);
              const issuerRaw =
                typeof cert.issuer?.O === 'string'
                  ? cert.issuer.O
                  : typeof cert.issuer?.CN === 'string'
                    ? cert.issuer.CN
                    : undefined;
              const subjectRaw = typeof cert.subject?.CN === 'string' ? cert.subject.CN : undefined;
              tlsMeta = {
                tlsDaysRemaining: daysRemaining,
                tlsExpiresAt: new Date(parsedExpiry).toISOString(),
                tlsIssuer: issuerRaw ? issuerRaw.replace(/[\r\n\x00-\x1f]/g, ' ').trim().slice(0, 80) : undefined,
                tlsSubject: subjectRaw ? subjectRaw.replace(/[\r\n\x00-\x1f]/g, ' ').trim().slice(0, 80) : undefined,
              };
            }
          }
        } catch {
          // Ignore certificate inspection failure on non-standard TLS sockets
        }
      }
      resp.resume();
      const certExpiredError =
        tlsMeta && typeof tlsMeta.tlsDaysRemaining === 'number' && tlsMeta.tlsDaysRemaining <= 0
          ? 'TLS cert expired'
          : undefined;
      finish(
        true,
        true,
        code,
        code !== null && code >= 400 ? `HTTP ${code}` : certExpiredError,
        tlsMeta
      );
    });
    reqRef = req;

    req.on('timeout', () => {
      req.destroy();
      finish(false, false, null, 'HTTP request timed out');
    });

    req.on('error', (err: NodeJS.ErrnoException) => {
      req.destroy();
      if (err.code === 'ECONNREFUSED') {
        finish(false, true, null, 'Connection refused');
      } else {
        finish(false, false, null, err.code || 'HTTP check failed');
      }
    });

    req.end();
  });
}

async function loadTlsConfig(): Promise<https.ServerOptions | null> {
  if (isCloudRuntime()) return null;
  const certPath = process.env.FYXOR_HTTPS_CERT?.trim();
  const keyPath = process.env.FYXOR_HTTPS_KEY?.trim();
  const caPath = process.env.FYXOR_HTTPS_CA?.trim();

  if (!certPath && !keyPath) return null;
  if (!certPath || !keyPath) {
    throw new Error('Both FYXOR_HTTPS_CERT and FYXOR_HTTPS_KEY must be set to enable HTTPS.');
  }

  const [cert, key, ca] = await Promise.all([
    fs.readFile(path.resolve(certPath)),
    fs.readFile(path.resolve(keyPath)),
    caPath ? fs.readFile(path.resolve(caPath)) : Promise.resolve(undefined),
  ]);

  return {
    cert,
    key,
    ...(ca ? { ca } : {}),
    minVersion: 'TLSv1.2',
  };
}

function assertSafeJsonNesting(buf: Buffer, maxDepth: number): void {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < buf.length; i += 1) {
    const b = buf[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (b === 0x5c) {
        escaped = true;
      } else if (b === 0x22) {
        inString = false;
      }
      continue;
    }
    if (b === 0x22) {
      inString = true;
    } else if (b === 0x7b || b === 0x5b) {
      depth += 1;
      if (depth > maxDepth) {
        const err = new Error('JSON nesting depth exceeds maximum allowed.') as Error & {
          status?: number;
          type?: string;
        };
        err.status = 400;
        err.type = 'json.depth.exceeded';
        throw err;
      }
    } else if (b === 0x7d || b === 0x5d) {
      if (depth > 0) depth -= 1;
    }
  }
}

function isVulnerableNode26JsonRuntime(versionStr: string): boolean {
  const parts = versionStr.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return false;
  const [major, minor, patch] = parts;
  return major === 26 && (minor < 15 || (minor === 15 && patch < 1));
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  const tlsOptions = await loadTlsConfig();
  const tlsEnabled = Boolean(tlsOptions);
  const httpServer = tlsOptions ? https.createServer(tlsOptions, app) : http.createServer(app);

  // Lightweight gzip compression for JSON API & static text assets (skips SSE & binary downloads)
  app.use((req, res, next) => {
    const acceptEncoding = req.headers['accept-encoding'];
    if (
      typeof acceptEncoding !== 'string' ||
      !acceptEncoding.includes('gzip') ||
      req.path === '/api/packets/stream' ||
      req.path.startsWith('/api/download/')
    ) {
      next();
      return;
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    let gzip: zlib.Gzip | null = null;
    let decided = false;

    const shouldCompress = (): boolean => {
      if (res.getHeader('Content-Encoding')) return false;
      const ct = String(res.getHeader('Content-Type') || '');
      if (!ct) return false;
      return /(?:json|text|javascript|ecmascript|css|svg|xml|manifest)/i.test(ct);
    };

    const ensureGzip = (chunkLen: number): zlib.Gzip | null => {
      if (decided) return gzip;
      decided = true;
      if (chunkLen < 1024 || !shouldCompress()) {
        return null;
      }
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      gzip = zlib.createGzip({ level: 4 });
      gzip.on('data', (compressed: Buffer) => {
        if (!res.destroyed) origWrite(compressed);
      });
      gzip.on('drain', () => {
        res.emit('drain');
      });
      gzip.on('error', () => {
        if (!res.writableEnded) origEnd();
      });
      gzip.on('end', () => {
        if (!res.writableEnded) origEnd();
      });
      res.once('close', () => {
        gzip?.destroy();
      });
      return gzip;
    };

    res.write = ((chunk: unknown, encodingOrCb?: unknown, cb?: unknown) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : typeof chunk === 'string' ? Buffer.from(chunk, (typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8') as BufferEncoding) : null;
      if (buf && !res.headersSent) {
        const stream = ensureGzip(buf.length);
        if (stream) return stream.write(buf);
      } else if (gzip && buf) {
        return gzip.write(buf);
      }
      return origWrite(chunk as never, encodingOrCb as never, cb as never);
    }) as typeof res.write;

    res.end = ((chunk?: unknown, encodingOrCb?: unknown, cb?: unknown) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : typeof chunk === 'string' ? Buffer.from(chunk, (typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8') as BufferEncoding) : null;
      if (buf && !decided) {
        const stream = ensureGzip(buf.length);
        if (stream) {
          stream.end(buf);
          return res;
        }
      } else if (gzip) {
        if (buf) gzip.end(buf);
        else gzip.end();
        return res;
      }
      return origEnd(chunk as never, encodingOrCb as never, cb as never);
    }) as typeof res.end;

    next();
  });

  // Baseline browser & API security headers (iframe-compatible CSP without X-Frame-Options)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "object-src 'none'; base-uri 'self'; form-action 'self'");
    if (tlsEnabled && req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    next();
  });

  // Cross-site request, CORP, content-type, and optional admin auth guard on API routes
  app.use('/api', (req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const secFetchSite = req.headers['sec-fetch-site'];
    const isDownloadGet =
      req.method === 'GET' &&
      (req.path === '/download/linux-bundle.tar.gz' || req.path === '/download/fyxor-netmap.zip');
    if (!isDownloadGet && secFetchSite === 'cross-site') {
      res.status(403).json({ error: 'Cross-site API access is blocked.' });
      return;
    }
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
    const reqHost = typeof req.headers.host === 'string' ? req.headers.host : undefined;
    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : undefined;
    if (!isAllowedApiOrigin(origin, reqHost, forwardedHost)) {
      res.status(403).json({ error: 'Untrusted request origin.' });
      return;
    }
    if ((req.method === 'POST' || req.method === 'PUT') && !req.is('application/json')) {
      res.status(415).json({ error: 'Requests must use Content-Type: application/json.' });
      return;
    }

    if (ADMIN_AUTH_ENABLED) {
      const isPublicAuthRoute =
        (req.method === 'GET' && (req.path === '/health' || req.path === '/auth/status')) ||
        (req.method === 'POST' && req.path === '/auth/login');

      if (!isPublicAuthRoute) {
        const bearerOk = verifyAdminSessionToken(extractBearerToken(req)) !== null;
        const packetTicketOk =
          req.method === 'GET' &&
          req.path === '/packets/stream' &&
          consumeOneTimeTicket(req.query.ticket, 'packets');
        const downloadTicketOk =
          isDownloadGet && consumeOneTimeTicket(req.query.ticket, 'download');

        if (!bearerOk && !packetTicketOk && !downloadTicketOk) {
          res.setHeader('Cache-Control', 'no-store');
          res.status(401).json({ error: 'Authentication required.', authRequired: true });
          return;
        }
      }
    }

    next();
  });

  // Parse JSON strictly AFTER cross-site origin & admin auth checks, with pre-parse nesting guards
  app.use(
    '/api/auth/login',
    express.json({
      limit: '4kb',
      verify: (_req, _res, buf) => assertSafeJsonNesting(buf, 8),
    })
  );
  app.use(
    '/api/workspace',
    express.json({
      limit: '2mb',
      verify: (_req, _res, buf) => assertSafeJsonNesting(buf, 32),
    })
  );
  app.use(
    '/api',
    express.json({
      limit: '64kb',
      verify: (_req, _res, buf) => assertSafeJsonNesting(buf, 24),
    })
  );

  const metricsStore: IMetricsStore = new MetricsHistoryStore(isCloudRuntime);
  await metricsStore.init();

  const discoveryPoller: IDiscoveryPoller = new LocalDiscoveryPoller(
    async (t: DaemonProbeTarget, allowLocal: boolean, timeoutMs: number): Promise<DaemonProbeOutcome> => {
      if (!t.host) {
        return { id: t.id, reachable: false, status: 'unknown', latencyMs: null, skippedReason: 'invalid_target' };
      }
      try {
        const resolved = await resolveTarget(t.host, allowLocal);
        const ports = t.ports.length > 0 ? t.ports.slice(0, 6) : [22, 53, 80, 443, 8080];
        const httpsSet = new Set(t.httpsPorts);
        const httpSet = new Set(t.httpPorts);
        const checks = await Promise.all(
          ports.map(async (port) => {
            if (httpsSet.has(port)) return probeMonitorHttp(resolved.ip, resolved.hostname, port, true, timeoutMs);
            if (httpSet.has(port)) return probeMonitorHttp(resolved.ip, resolved.hostname, port, false, timeoutMs);
            const tcp = await probeMonitorPort(resolved.ip, port, timeoutMs);
            return {
              ...tcp,
              checkMode: 'tcp' as const,
              httpStatus: null as number | null,
              tlsDaysRemaining: undefined as number | null | undefined,
              tlsExpiresAt: undefined as string | null | undefined,
              tlsIssuer: undefined as string | undefined,
              tlsSubject: undefined as string | undefined,
              error: undefined as string | undefined,
            };
          })
        );
        const alive = checks.filter((c) => c.alive && c.latencyMs !== null);
        const reachable = alive.length > 0;
        const latencyMs = reachable
          ? Math.round(Math.min(...alive.map((c) => c.latencyMs as number)) * 10) / 10
          : null;
        const hasHttpFail = checks.some((c) => c.open && typeof c.httpStatus === 'number' && c.httpStatus >= 400);
        const hasCertExpired = checks.some(
          (c) => c.open && typeof c.tlsDaysRemaining === 'number' && c.tlsDaysRemaining <= 0
        );
        const status: DaemonProbeOutcome['status'] = !reachable
          ? 'down'
          : hasHttpFail || hasCertExpired || (latencyMs !== null && latencyMs > t.degradedThresholdMs)
            ? 'degraded'
            : 'up';
        return {
          id: t.id,
          reachable,
          status,
          latencyMs,
          portResults: checks.map((c) => ({
            port: c.port,
            open: c.open,
            latencyMs: c.open ? c.latencyMs : null,
            checkMode: c.checkMode,
            httpStatus: c.httpStatus,
            tlsDaysRemaining: c.tlsDaysRemaining,
            tlsExpiresAt: c.tlsExpiresAt,
            tlsIssuer: c.tlsIssuer,
            tlsSubject: c.tlsSubject,
            error: c.error,
          })),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Probe failed';
        const isCloudPrivate = /private|loopback|reserved|cloud server/i.test(msg);
        return {
          id: t.id,
          reachable: false,
          status: isCloudPrivate ? 'unknown' : 'down',
          latencyMs: null,
          error: msg,
          skippedReason: isCloudPrivate ? 'cloud_private_ip' : undefined,
        };
      }
    }
  );

  const workspaceStore: IWorkspaceStore = new WorkspaceStoreAndDaemon({
    isCloudRuntime,
    allowLocalLanScan: () => !isCloudRuntime(),
    poller: discoveryPoller,
    onMetricSample: (sample) => metricsStore.recordSample(sample),
    probeTargets: (targets: DaemonProbeTarget[]) =>
      discoveryPoller.probeTargets(targets, {
        allowLocal: !isCloudRuntime(),
        concurrency: 12,
        jitterMs: 20,
      }),
  });
  await workspaceStore.init();

  app.get('/api/health', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      version: '2.7.2',
      edition: COMMUNITY_EDITION_LIMITS.edition,
      limits: COMMUNITY_EDITION_LIMITS,
      pollerMode: discoveryPoller.mode,
      https: tlsEnabled,
      authRequired: ADMIN_AUTH_ENABLED,
      features: [
        '3d-walk',
        'glb-export',
        'monitoring',
        'background-daemon',
        'webhooks',
        'packets',
        'live-capture',
        'ssdp-mdns-lan',
        'snmp-lldp-cdp',
        'snmpv3',
        'metrics-history-30d',
        'pluggable-adapters',
        'https',
      ],
    });
  });

  app.get('/api/auth/status', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const authenticated =
      !ADMIN_AUTH_ENABLED || verifyAdminSessionToken(extractBearerToken(req)) !== null;
    res.json({
      authRequired: ADMIN_AUTH_ENABLED,
      authenticated,
    });
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!ADMIN_AUTH_ENABLED) {
      res.json({ authRequired: false, authenticated: true });
      return;
    }
    if (!checkAuthRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many sign-in attempts. Wait one minute and try again.' });
      return;
    }
    if (!isPlainObject(req.body) || typeof req.body.password !== 'string') {
      res.status(400).json({ error: 'Passcode is required.' });
      return;
    }
    if (!(await verifyAdminPasscode(req.body.password))) {
      res.status(401).json({ error: 'Invalid server passcode.' });
      return;
    }
    const session = issueAdminSessionToken();
    res.json({
      authenticated: true,
      token: session.token,
      expiresInSec: session.expiresInSec,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const verified = verifyAdminSessionToken(extractBearerToken(req));
    if (verified) {
      const nowSec = Math.floor(Date.now() / 1000);
      for (const [jti, exp] of revokedSessionJtis.entries()) {
        if (exp <= nowSec) revokedSessionJtis.delete(jti);
      }
      if (revokedSessionJtis.size >= 1024) {
        const oldest = revokedSessionJtis.keys().next().value;
        if (oldest !== undefined) revokedSessionJtis.delete(oldest);
      }
      revokedSessionJtis.set(verified.jti, verified.exp);
    }
    res.json({ ok: true });
  });

  app.post('/api/download/ticket', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ticket: issueOneTimeTicket('download') });
  });

  app.get('/api/capabilities', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const permitted = isLocalScanPermitted(req);
    res.json({
      localLanScan: permitted,
      hostname: permitted ? os.hostname() : undefined,
      interfaces: permitted ? getLocalInterfaces() : [],
    });
  });

  app.get('/api/readiness', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const cloud = isCloudRuntime();
    const lanScanEnabled = isLocalScanPermitted(req);
    const wsState = workspaceStore.getState();
    const captureCap = cloud
      ? { available: false, canCapture: false, reason: 'Live NIC capture runs on self-hosted Linux/Docker hosts.' }
      : await probeLiveCaptureCapability(false).catch(() => ({
          available: false,
          canCapture: false,
          reason: 'Unable to probe tcpdump capability.',
        }));

    res.json({
      version: '2.7.2',
      cloudRuntime: cloud,
      nodeVersion: process.versions.node,
      nodeVulnerable26: isVulnerableNode26JsonRuntime(process.versions.node),
      checks: {
        lanScanEnabled,
        liveCaptureReady: Boolean(captureCap.canCapture),
        liveCaptureReason: captureCap.reason,
        authEnabled: ADMIN_AUTH_ENABLED,
        httpsEnabled: tlsEnabled,
        daemonEnabled: Boolean(wsState.backgroundMonitor?.enabled),
        savedMapCount: wsState.maps.length,
      },
      detectedInterfaces: lanScanEnabled ? getLocalInterfaces() : [],
    });
  });

  const BUNDLE_CANDIDATES = [
    'dist',
    'desktop',
    'docs',
    'public',
    'server',
    'src',
    '.github',
    'index.html',
    'package.json',
    'tsconfig.json',
    'vite.config.ts',
    'server.ts',
    'install-linux.sh',
    'Dockerfile',
    '.dockerignore',
    'docker-compose.yml',
    '.env.example',
    '.gitignore',
    'README.md',
    'LICENSE',
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'metadata.json',
  ];

  async function resolveBundleItems(): Promise<string[]> {
    const items: string[] = [];
    for (const item of BUNDLE_CANDIDATES) {
      try {
        await fs.access(path.join(ROOT_DIR, item));
        items.push(item);
      } catch {
        // Skip optional paths not present
      }
    }
    return items;
  }

  const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[i] = c >>> 0;
    }
    return table;
  })();

  function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
  const SENSITIVE_ARCHIVE_EXTENSIONS = [
    '.log',
    '.pem',
    '.key',
    '.crt',
    '.cer',
    '.der',
    '.p12',
    '.pfx',
    '.kdbx',
    '.jks',
    '.keystore',
    '.ppk',
    '.ovpn',
    '.secret',
    '.bak',
    '.sqlite',
    '.sqlite3',
    '.db',
    '.zip',
    '.tar.gz',
  ];

  function isExcludedBundleName(base: string): boolean {
    const lower = base.toLowerCase();
    if (
      base === 'node_modules' ||
      base === 'release' ||
      base === 'dev-dist' ||
      base === '.git' ||
      base === 'certs' ||
      base === 'ssl' ||
      base === 'tls' ||
      base === 'workspace-store.json' ||
      base === 'workspace-store.json.tmp' ||
      base === 'metrics-history.json' ||
      base === 'metrics-history.json.tmp' ||
      base === '.env' ||
      (base.startsWith('.env.') && base !== '.env.example') ||
      base === '.npmrc' ||
      base === '.pypirc' ||
      base === '.DS_Store' ||
      base.startsWith('id_rsa') ||
      base.startsWith('id_ed25519')
    ) {
      return true;
    }
    return SENSITIVE_ARCHIVE_EXTENSIONS.some((ext) => lower.endsWith(ext));
  }

  async function collectBundleFiles(
    relPath: string,
    out: Array<{ name: string; data: Buffer; mode: number; mtime: Date }>,
    budget: { totalBytes: number }
  ): Promise<void> {
    const absPath = path.resolve(ROOT_DIR, relPath);
    if (absPath !== ROOT_DIR && !absPath.startsWith(ROOT_DIR + path.sep)) return;
    const stat = await fs.lstat(absPath);
    if (stat.isSymbolicLink()) return;
    const base = path.basename(relPath);
    if (isExcludedBundleName(base)) {
      return;
    }
    if (stat.isDirectory()) {
      const entries = await fs.readdir(absPath);
      entries.sort();
      for (const entry of entries) {
        await collectBundleFiles(path.posix.join(relPath.replace(/\\/g, '/'), entry), out, budget);
      }
      return;
    }
    if (stat.isFile()) {
      if (budget.totalBytes + stat.size > MAX_BUNDLE_BYTES) {
        throw new Error('Archive exceeds maximum bundle size limit.');
      }
      const data = await fs.readFile(absPath);
      budget.totalBytes += data.length;
      out.push({
        name: relPath.replace(/\\/g, '/'),
        data,
        mode: stat.mode,
        mtime: stat.mtime,
      });
    }
  }

  function toDosDateTime(date: Date): { time: number; dosDate: number } {
    const year = Math.max(1980, Math.min(2107, date.getFullYear()));
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const seconds = Math.floor(date.getSeconds() / 2);
    const time = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
    const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
    return { time, dosDate };
  }

  async function buildZipArchive(files: Array<{ name: string; data: Buffer; mode: number; mtime: Date }>): Promise<Buffer> {
    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;

    for (const file of files) {
      const nameBuf = Buffer.from(file.name, 'utf8');
      const compressed = (await deflateRawAsync(file.data, { level: 6 })) as Buffer;
      const crc = crc32(file.data);
      const isExecutable = (file.mode & 0o111) !== 0 || file.name.endsWith('.sh');
      const externalAttrs = ((isExecutable ? 0o100755 : 0o100644) << 16) >>> 0;
      const { time, dosDate } = toDosDateTime(file.mtime);

      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);
      localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
      localHeader.writeUInt16LE(8, 8); // deflate
      localHeader.writeUInt16LE(time, 10);
      localHeader.writeUInt16LE(dosDate, 12);
      localHeader.writeUInt32LE(crc, 14);
      localHeader.writeUInt32LE(compressed.length, 18);
      localHeader.writeUInt32LE(file.data.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28);

      localChunks.push(localHeader, nameBuf, compressed);

      const centralHeader = Buffer.alloc(46);
      centralHeader.writeUInt32LE(0x02014b50, 0);
      centralHeader.writeUInt16LE(0x0314, 4); // Unix + PKZIP 2.0
      centralHeader.writeUInt16LE(20, 6);
      centralHeader.writeUInt16LE(0x0800, 8);
      centralHeader.writeUInt16LE(8, 10);
      centralHeader.writeUInt16LE(time, 12);
      centralHeader.writeUInt16LE(dosDate, 14);
      centralHeader.writeUInt32LE(crc, 16);
      centralHeader.writeUInt32LE(compressed.length, 20);
      centralHeader.writeUInt32LE(file.data.length, 24);
      centralHeader.writeUInt16LE(nameBuf.length, 28);
      centralHeader.writeUInt16LE(0, 30);
      centralHeader.writeUInt16LE(0, 32);
      centralHeader.writeUInt16LE(0, 34);
      centralHeader.writeUInt16LE(0, 36);
      centralHeader.writeUInt32LE(externalAttrs, 38);
      centralHeader.writeUInt32LE(offset, 42);

      centralChunks.push(centralHeader, nameBuf);
      offset += localHeader.length + nameBuf.length + compressed.length;
    }

    const centralDir = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(files.length, 8);
    eocd.writeUInt16LE(files.length, 10);
    eocd.writeUInt32LE(centralDir.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localChunks, centralDir, eocd]);
  }

  app.get('/api/download/linux-bundle.tar.gz', async (req: Request, res: Response) => {
    if (!checkDownloadRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many archive download requests. Please wait a minute.' });
      return;
    }
    if (activeDownloadCount >= 2) {
      res.status(429).json({ error: 'Archive packaging busy. Please retry shortly.' });
      return;
    }
    activeDownloadCount += 1;
    let released = false;
    const releaseSlot = () => {
      if (!released) {
        released = true;
        activeDownloadCount = Math.max(0, activeDownloadCount - 1);
      }
    };

    const items = await resolveBundleItems();
    if (items.length === 0 || !items.includes('install-linux.sh')) {
      releaseSlot();
      res.status(404).json({
        error:
          'Source installer bundle is not included in slim container images. Download the pre-built release archive from GitHub Releases.',
      });
      return;
    }

    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="fyxor-netmap-linux.tar.gz"');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    const tarProc = spawn(
      'tar',
      [
        '--no-dereference',
        '--exclude=node_modules',
        '--exclude=release',
        '--exclude=dev-dist',
        '--exclude=.git',
        '--exclude=certs',
        '--exclude=ssl',
        '--exclude=tls',
        '--exclude=workspace-store.json',
        '--exclude=workspace-store.json.tmp',
        '--exclude=metrics-history.json',
        '--exclude=metrics-history.json.tmp',
        '--exclude=.env',
        '--exclude=.env.local',
        '--exclude=.env.production',
        '--exclude=.env.development',
        '--exclude=.env.staging',
        '--exclude=.env.test',
        '--exclude=.env.secret',
        '--exclude=.env.bak',
        '--exclude=.env.backup',
        '--exclude=.env.old',
        '--exclude=.env.save',
        '--exclude=.npmrc',
        '--exclude=.pypirc',
        '--exclude=.DS_Store',
        '--exclude=id_rsa*',
        '--exclude=id_ed25519*',
        '--exclude=*.log',
        '--exclude=*.pem',
        '--exclude=*.key',
        '--exclude=*.crt',
        '--exclude=*.cer',
        '--exclude=*.der',
        '--exclude=*.p12',
        '--exclude=*.pfx',
        '--exclude=*.kdbx',
        '--exclude=*.jks',
        '--exclude=*.keystore',
        '--exclude=*.ppk',
        '--exclude=*.ovpn',
        '--exclude=*.secret',
        '--exclude=*.bak',
        '--exclude=*.sqlite*',
        '--exclude=*.db',
        '--exclude=*.zip',
        '--exclude=*.tar.gz',
        '-czf',
        '-',
        ...items,
      ],
      { cwd: ROOT_DIR, stdio: ['ignore', 'pipe', 'ignore'] }
    );

    const tarKillTimer = setTimeout(() => {
      tarProc.kill();
    }, 30_000);

    tarProc.stdout.pipe(res);

    tarProc.on('error', () => {
      clearTimeout(tarKillTimer);
      releaseSlot();
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to package Linux installer archive.' });
      } else {
        res.end();
      }
    });

    tarProc.on('close', () => {
      clearTimeout(tarKillTimer);
      releaseSlot();
    });

    req.on('close', () => {
      clearTimeout(tarKillTimer);
      releaseSlot();
      if (!res.writableEnded) {
        tarProc.kill();
      }
    });
  });

  app.get('/api/download/fyxor-netmap.zip', async (req: Request, res: Response) => {
    if (!checkDownloadRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many archive download requests. Please wait a minute.' });
      return;
    }
    if (activeDownloadCount >= 2) {
      res.status(429).json({ error: 'Archive packaging busy. Please retry shortly.' });
      return;
    }
    activeDownloadCount += 1;
    try {
      const items = await resolveBundleItems();
      if (items.length === 0 || !items.includes('install-linux.sh')) {
        res.status(404).json({
          error:
            'Source bundle is not included in slim container images. Clone the repository or download from GitHub Releases.',
        });
        return;
      }

      const files: Array<{ name: string; data: Buffer; mode: number; mtime: Date }> = [];
      const budget = { totalBytes: 0 };
      for (const item of items) {
        await collectBundleFiles(item, files, budget);
      }

      const zipBuf = await buildZipArchive(files);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="fyxor-netmap-latest.zip"');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.send(zipBuf);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to package application ZIP archive.' });
      }
    } finally {
      activeDownloadCount = Math.max(0, activeDownloadCount - 1);
    }
  });

  app.use('/api/probe', (req, res, next) => {
    if (!checkProbeRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many probe requests. Please wait a moment and try again.' });
      return;
    }
    next();
  });

  app.post('/api/probe/lan', async (req: Request, res: Response) => {
    if (!isLocalScanPermitted(req)) {
      res.status(403).json({
        error:
          'Local LAN scanning is unavailable from the hosted cloud server. Run the FyxOr Local Scanner Agent or Desktop App on your machine.',
      });
      return;
    }

    if (!isPlainObject(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }

    if (activeHeavyScanCount >= 1) {
      res.status(429).json({ error: 'A local network scan is already running. Please wait for it to finish.' });
      return;
    }

    res.setTimeout(0);
    activeHeavyScanCount += 1;

    try {
      const cidr = typeof req.body.cidr === 'string' ? req.body.cidr.trim() : '';
      const defaultPorts = [22, 53, 80, 139, 443, 445, 3389, 5432, 8080, 9100];
      const ports = parsePortSpec(req.body.portRange ?? req.body.ports, defaultPorts, 65535);

      const scan = await scanLocalSubnet(cidr, ports);
      res.json(scan);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Local subnet scan failed.';
      res.status(400).json({ error: message });
    } finally {
      activeHeavyScanCount = Math.max(0, activeHeavyScanCount - 1);
    }
  });

  app.post('/api/probe/dns', async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    try {
      const allowLocal = isLocalScanPermitted(req);
      const target = typeof req.body.target === 'string' ? req.body.target.trim() : '';
      const resolved = await resolveTarget(target, allowLocal);

      const records: {
        a: string[];
        aaaa: string[];
        mx: Array<{ exchange: string; priority: number }>;
        ns: string[];
        ptr: string[];
        txt: string[];
      } = {
        a: [],
        aaaa: [],
        mx: [],
        ns: [],
        ptr: [],
        txt: [],
      };

      if (net.isIP(resolved.hostname)) {
        if (net.isIPv4(resolved.hostname)) records.a = [resolved.hostname];
        else records.aaaa = [resolved.hostname];
        records.ptr = await dns.reverse(resolved.hostname).catch(() => []);
      } else {
        const [a, aaaa, mx, ns, txt, ptr] = await Promise.all([
          dns.resolve4(resolved.hostname).catch(() => []),
          dns.resolve6(resolved.hostname).catch(() => []),
          dns.resolveMx(resolved.hostname).catch(() => []),
          dns.resolveNs(resolved.hostname).catch(() => []),
          dns.resolveTxt(resolved.hostname).catch(() => [] as string[][]),
          dns.reverse(resolved.ip).catch(() => []),
        ]);
        records.a = a.filter((ip) => (allowLocal ? !isMetadataOrUnsafeIp(ip) : !isPrivateOrReservedIp(ip)));
        records.aaaa = aaaa.filter((ip) => (allowLocal ? !isMetadataOrUnsafeIp(ip) : !isPrivateOrReservedIp(ip)));
        records.mx = mx.slice(0, 8);
        records.ns = ns.slice(0, 8);
        records.ptr = ptr.slice(0, 4);
        records.txt = txt.slice(0, 6).map((chunks) => chunks.join(''));
      }

      res.json({
        target: resolved.hostname,
        primaryIp: resolved.ip,
        family: resolved.family,
        records,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'DNS lookup failed.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/probe/host', async (req: Request, res: Response) => {
    if (!isPlainObject(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    let acquiredHeavySlot = false;
    try {
      const allowLocal = isLocalScanPermitted(req);
      const target = typeof req.body.target === 'string' ? req.body.target.trim() : '';
      const maxPorts = allowLocal ? 65535 : 2048;
      const ports = parsePortSpec(req.body.portRange ?? req.body.ports, [22, 53, 80, 443, 8080, 8443], maxPorts);

      if (ports.length === 0) {
        res.status(400).json({ error: 'At least one valid port (1–65535) is required.' });
        return;
      }

      if (ports.length > 500) {
        if (activeHeavyScanCount >= 1) {
          res.status(429).json({ error: 'Another wide port scan is already in progress. Please wait.' });
          return;
        }
        activeHeavyScanCount += 1;
        acquiredHeavySlot = true;
      }

      if (ports.length > 100) {
        res.setTimeout(0);
      }

      const resolved = await resolveTarget(target, allowLocal);
      const collectAll = ports.length <= 100;
      const batchRes =
        ports.length <= 20
          ? {
              allResults: await Promise.all(ports.map((port) => checkTcpPort(resolved.ip, port, 1800))),
              alive: false,
            }
          : await probePortBatch(
              resolved.ip,
              ports,
              allowLocal ? 220 : 64,
              ports.length > 1024 ? (allowLocal ? 175 : 550) : allowLocal ? 240 : 750,
              collectAll
            );

      const portResults =
        ports.length <= 20
          ? batchRes.allResults
          : collectAll
            ? batchRes.allResults
            : (batchRes as { openPorts: Array<{ port: number; service: string; latencyMs: number | null; banner?: string }> }).openPorts.map(
                (p) => ({
                  port: p.port,
                  open: true,
                  latencyMs: p.latencyMs,
                  banner: p.banner,
                })
              );

      const openHttps = portResults.find((p) => p.port === 443 && p.open);
      const tlsInfo = openHttps ? await inspectTlsCert(resolved.ip, resolved.hostname, 443) : null;

      let httpServerHeader: string | undefined;
      let httpStatus: number | undefined;
      if (openHttps || portResults.some((p) => p.port === 80 && p.open)) {
        const isHttps = Boolean(openHttps);
        try {
          const mod = isHttps ? await import('node:https') : await import('node:http');
          const httpMeta = await new Promise<{ status?: number; server?: string }>((resolveHttp) => {
            let settled = false;
            let reqHeadRef: http.ClientRequest | null = null;
            const settle = (out: { status?: number; server?: string }) => {
              if (settled) return;
              settled = true;
              clearTimeout(deadline);
              resolveHttp(out);
            };
            const deadline = setTimeout(() => {
              reqHeadRef?.destroy();
              settle({});
            }, 2500);
            const reqHead = mod.request(
              {
                host: resolved.ip,
                port: isHttps ? 443 : 80,
                path: '/',
                method: 'HEAD',
                timeout: 2000,
                servername: isHttps && !net.isIP(resolved.hostname) ? resolved.hostname : undefined,
                rejectUnauthorized: false,
                headers: {
                  Host: resolved.hostname,
                  Connection: 'close',
                },
              },
              (resp) => {
                const srv = resp.headers['server'];
                resp.resume();
                settle({
                  status: resp.statusCode,
                  server: typeof srv === 'string' ? srv.slice(0, 128) : undefined,
                });
              }
            );
            reqHeadRef = reqHead;
            reqHead.on('timeout', () => {
              reqHead.destroy();
              settle({});
            });
            reqHead.on('error', () => {
              reqHead.destroy();
              settle({});
            });
            reqHead.end();
          });
          httpStatus = httpMeta.status;
          httpServerHeader = httpMeta.server;
        } catch {
          // Ignore HTTP header failure when TCP was already measured
        }
      }

      const openLatencies = portResults.filter((r) => r.open && r.latencyMs !== null).map((r) => r.latencyMs as number);
      const avgLatencyMs =
        openLatencies.length > 0
          ? Math.round(openLatencies.reduce((acc, v) => acc + v, 0) / openLatencies.length)
          : null;

      res.json({
        target: resolved.hostname,
        ip: resolved.ip,
        reachable: openLatencies.length > 0 || batchRes.alive,
        avgLatencyMs,
        ports: portResults,
        tls: tlsInfo,
        http: httpStatus ? { status: httpStatus, server: httpServerHeader } : null,
        totalPortsScanned: ports.length,
        checkedAt: new Date().toISOString(),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Host probe failed.';
      res.status(400).json({ error: message });
    } finally {
      if (acquiredHeavySlot) {
        activeHeavyScanCount = Math.max(0, activeHeavyScanCount - 1);
      }
    }
  });

  app.post('/api/monitor/check', async (req: Request, res: Response) => {
    if (!checkMonitorRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Monitor polling rate limit reached. Increase poll interval.' });
      return;
    }
    if (!isPlainObject(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    if (activeMonitorSweepCount >= 2) {
      res.status(429).json({ error: 'Monitor sweep already in progress.' });
      return;
    }

    const rawTargets = Array.isArray(req.body.targets) ? req.body.targets : null;
    if (!rawTargets || rawTargets.length === 0) {
      res.status(400).json({ error: 'Provide a non-empty targets array to monitor.' });
      return;
    }

    const allowLocal = isLocalScanPermitted(req);
    const startedAt = Date.now();
    const targets = rawTargets.slice(0, COMMUNITY_EDITION_LIMITS.maxMonitoredNodes);
    activeMonitorSweepCount += 1;

    try {
      const results = new Array<{
        id: string;
        host: string;
        resolvedIp: string | null;
        reachable: boolean;
        status: 'up' | 'degraded' | 'down' | 'unknown';
        latencyMs: number | null;
        openPorts: number[];
        closedPorts: number[];
        portResults?: Array<{
          port: number;
          open: boolean;
          latencyMs: number | null;
          checkMode?: 'tcp' | 'http' | 'https';
          httpStatus?: number | null;
          error?: string;
        }>;
        skippedReason?: 'cloud_private_ip' | 'invalid_target' | 'dns_failed';
        error?: string;
      }>(targets.length);

      let cursor = 0;
      const workerCount = Math.min(12, targets.length);
      const timeoutMs = allowLocal ? 650 : 1200;

      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < targets.length) {
          const idx = cursor;
          cursor += 1;
          const item = targets[idx] as Record<string, unknown> | null;
          const id = typeof item?.id === 'string' ? item.id.trim().slice(0, 96) : `t-${idx}`;
          const host = typeof item?.host === 'string' ? item.host.trim().slice(0, 253) : '';
          const thresholdRaw = Number(item?.degradedThresholdMs);
          const thresholdMs =
            Number.isFinite(thresholdRaw) && thresholdRaw >= 5 && thresholdRaw <= 10000
              ? thresholdRaw
              : 50;
          const ports = parsePortSpec(item?.ports, [22, 53, 80, 443, 8080], 8);
          const allowedPortSet = new Set(ports);
          const httpsSet = new Set(
            Array.isArray(item?.httpsPorts)
              ? item.httpsPorts.filter((p): p is number => Number.isInteger(p) && allowedPortSet.has(p))
              : []
          );
          const httpSet = new Set(
            Array.isArray(item?.httpPorts)
              ? item.httpPorts.filter(
                  (p): p is number =>
                    Number.isInteger(p) && allowedPortSet.has(p) && !httpsSet.has(p)
                )
              : []
          );

          if (!host) {
            results[idx] = {
              id,
              host,
              resolvedIp: null,
              reachable: false,
              status: 'unknown',
              latencyMs: null,
              openPorts: [],
              closedPorts: [],
              skippedReason: 'invalid_target',
              error: 'Missing target host.',
            };
            continue;
          }

          try {
            const resolved = await resolveTarget(host, allowLocal);
            const checks = await Promise.all(
              ports.map(async (port) => {
                if (httpsSet.has(port)) {
                  return probeMonitorHttp(resolved.ip, resolved.hostname, port, true, timeoutMs);
                }
                if (httpSet.has(port)) {
                  return probeMonitorHttp(resolved.ip, resolved.hostname, port, false, timeoutMs);
                }
                const tcp = await probeMonitorPort(resolved.ip, port, timeoutMs);
                return {
                  ...tcp,
                  checkMode: 'tcp' as const,
                  httpStatus: null as number | null,
                  tlsDaysRemaining: undefined as number | null | undefined,
                  tlsExpiresAt: undefined as string | null | undefined,
                  tlsIssuer: undefined as string | undefined,
                  tlsSubject: undefined as string | undefined,
                  error: undefined as string | undefined,
                };
              })
            );

            const openPorts = checks.filter((c) => c.open).map((c) => c.port).sort((a, b) => a - b);
            const closedPorts = checks.filter((c) => !c.open).map((c) => c.port).sort((a, b) => a - b);
            const aliveChecks = checks.filter((c) => c.alive && c.latencyMs !== null);
            const reachable = aliveChecks.length > 0;
            const latencyMs = reachable
              ? Math.round(
                  Math.min(...aliveChecks.map((c) => c.latencyMs as number)) * 10
                ) / 10
              : null;

            const hasHttpFailure = checks.some(
              (c) => c.open && typeof c.httpStatus === 'number' && c.httpStatus >= 400
            );
            const hasExpiredCert = checks.some(
              (c) => c.open && typeof c.tlsDaysRemaining === 'number' && c.tlsDaysRemaining <= 0
            );
            const status: 'up' | 'degraded' | 'down' = !reachable
              ? 'down'
              : hasHttpFailure || hasExpiredCert || (latencyMs !== null && latencyMs > thresholdMs)
                ? 'degraded'
                : 'up';

            results[idx] = {
              id,
              host,
              resolvedIp: resolved.ip,
              reachable,
              status,
              latencyMs,
              openPorts,
              closedPorts,
              portResults: checks.map((c) => ({
                port: c.port,
                open: c.open,
                latencyMs: c.open ? c.latencyMs : null,
                checkMode: c.checkMode,
                httpStatus: c.httpStatus,
                tlsDaysRemaining: c.tlsDaysRemaining,
                tlsExpiresAt: c.tlsExpiresAt,
                tlsIssuer: c.tlsIssuer,
                tlsSubject: c.tlsSubject,
                error: c.error,
              })),
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'Target check failed.';
            const isCloudPrivate = /private|loopback|reserved|cloud server/i.test(msg);
            const isDns = /resolved/i.test(msg);
            results[idx] = {
              id,
              host,
              resolvedIp: null,
              reachable: false,
              status: isCloudPrivate ? 'unknown' : 'down',
              latencyMs: null,
              openPorts: [],
              closedPorts: [],
              skippedReason: isCloudPrivate ? 'cloud_private_ip' : isDns ? 'dns_failed' : 'invalid_target',
              error: msg,
            };
          }
        }
      });

      await Promise.all(workers);

      // Record reachability/latency (and optional SNMP CPU/RAM/Bandwidth if enabled on LAN) into 30-day metrics history
      const snmpCfg = workspaceStore.getSnmpTelemetryAuth();
      const snmpByNodeId =
        allowLocal && snmpCfg.enabled
          ? await discoveryPoller.querySnmpMetricsBatch(
              results
                .filter((r) => r && r.reachable && !r.skippedReason && r.resolvedIp && net.isIPv4(r.resolvedIp))
                .map((r) => ({ id: r.id, ip: r.resolvedIp! })),
              snmpCfg.auth,
              snmpCfg.port,
              1100,
              8
            )
          : new Map();

      const sampleTs = Date.now();
      for (const r of results) {
        if (!r || r.skippedReason) continue;
        const snmpMetrics = snmpByNodeId.get(r.id);
        metricsStore.recordSample({
          nodeId: r.id,
          hostname: r.host,
          ip: r.resolvedIp || r.host,
          ts: sampleTs,
          reachable: r.reachable,
          latencyMs: r.latencyMs,
          cpuPct: snmpMetrics?.cpuPct ?? null,
          memPct: snmpMetrics?.memPct ?? null,
          interfaceCounters: snmpMetrics?.interfaces,
        });
      }

      res.setHeader('Cache-Control', 'no-store');
      res.json({
        checkedAt: new Date().toISOString(),
        localLanScan: allowLocal,
        durationMs: Date.now() - startedAt,
        source: 'server',
        results,
      });
    } finally {
      activeMonitorSweepCount = Math.max(0, activeMonitorSweepCount - 1);
    }
  });

  // -------------------------------------------------------------------------
  // Server-Side Workspace Persistence, Background Daemon & Webhook Alerts
  // -------------------------------------------------------------------------

  app.get('/api/workspace', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...workspaceStore.getState(),
      cloudRuntime: isCloudRuntime(),
    });
  });

  app.put('/api/workspace', async (req: Request, res: Response) => {
    if (!checkWorkspaceRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Workspace sync rate limit reached. Please retry shortly.' });
      return;
    }
    if (!isPlainObject(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }
    try {
      const saved = await workspaceStore.saveWorkspace({
        maps: req.body.maps,
        activeMapId: req.body.activeMapId,
        backgroundMonitor: req.body.backgroundMonitor,
        snmpTelemetry: req.body.snmpTelemetry,
        alertChannels: req.body.alertChannels,
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ...saved,
        cloudRuntime: isCloudRuntime(),
      });
    } catch {
      res.status(500).json({ error: 'Failed to persist workspace on server.' });
    }
  });

  // -------------------------------------------------------------------------
  // 30-Day Historical Metrics (Bandwidth / Latency / CPU / Memory)
  // -------------------------------------------------------------------------

  app.get('/api/metrics/summary', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      updatedAt: new Date().toISOString(),
      retentionDays: 30,
      nodes: metricsStore.getSummary(),
    });
  });

  app.get('/api/metrics/node/:nodeId', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawId = typeof req.params.nodeId === 'string' ? req.params.nodeId.trim().slice(0, 96) : '';
    if (!rawId || rawId === '__proto__' || rawId === 'constructor' || rawId === 'prototype') {
      res.status(400).json({ error: 'Invalid nodeId.' });
      return;
    }
    const rawRange = typeof req.query.range === 'string' ? req.query.range : '24h';
    const range: MetricsRange = rawRange === '7d' || rawRange === '30d' ? rawRange : '24h';
    const history = metricsStore.getNodeHistory(rawId, range);
    if (!history) {
      res.json({
        nodeId: rawId,
        hostname: rawId,
        ip: '',
        range,
        points: [],
        interfaces: [],
        stats: {
          sampleCount: 0,
          uptimePct: null,
          avgLatencyMs: null,
          p95LatencyMs: null,
          maxLatencyMs: null,
          avgRxMbps: null,
          peakRxMbps: null,
          avgTxMbps: null,
          peakTxMbps: null,
          avgCpuPct: null,
          maxCpuPct: null,
          avgMemPct: null,
          maxMemPct: null,
        },
      });
      return;
    }
    res.json(history);
  });

  app.delete('/api/metrics/history', async (req: Request, res: Response) => {
    if (!checkWorkspaceRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Rate limit reached. Try again shortly.' });
      return;
    }
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId.trim().slice(0, 96) : undefined;
    if (nodeId && (nodeId === '__proto__' || nodeId === 'constructor' || nodeId === 'prototype')) {
      res.status(400).json({ error: 'Invalid nodeId.' });
      return;
    }
    await metricsStore.clearHistory(nodeId || undefined);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.post('/api/monitor/daemon/sweep', async (req: Request, res: Response) => {
    if (isCloudRuntime()) {
      res.status(403).json({ error: '24/7 background monitor daemon is available on self-hosted servers.' });
      return;
    }
    if (!checkMonitorRateLimit(req)) {
      res.status(429).json({ error: 'Rate limit reached. Try again shortly.' });
      return;
    }
    await workspaceStore.runDaemonSweep();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...workspaceStore.getState(),
      cloudRuntime: isCloudRuntime(),
    });
  });

  app.delete('/api/monitor/daemon/events', async (req: Request, res: Response) => {
    if (!checkWorkspaceRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Rate limit reached. Try again shortly.' });
      return;
    }
    await workspaceStore.clearDaemonEvents();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true });
  });

  app.post('/api/alerts/test', async (req: Request, res: Response) => {
    if (isCloudRuntime()) {
      res.status(403).json({ error: 'Webhook alert delivery is available on self-hosted servers.' });
      return;
    }
    if (!checkProbeRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many alert tests. Please wait a minute.' });
      return;
    }
    if (!isPlainObject(req.body) || typeof req.body.channelId !== 'string') {
      res.status(400).json({ error: 'Provide a valid channelId.' });
      return;
    }
    const result = await workspaceStore.sendTestAlert(req.body.channelId.trim().slice(0, 64));
    res.setHeader('Cache-Control', 'no-store');
    res.status(result.ok ? 200 : 400).json(result);
  });

  // -------------------------------------------------------------------------
  // SNMPv2c & SNMPv3 (USM) / LLDP / CDP / BRIDGE-MIB Layer-2 Discovery
  // -------------------------------------------------------------------------

  app.post('/api/probe/snmp', async (req: Request, res: Response) => {
    if (!isLocalScanPermitted(req)) {
      res.status(403).json({
        error: 'SNMP / LLDP / CDP switch discovery requires a local FyxOr NetMap server on your LAN.',
      });
      return;
    }
    if (!checkProbeRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'SNMP discovery rate limit reached. Please wait a minute.' });
      return;
    }
    if (activeSnmpSweepCount >= 2) {
      res.status(429).json({ error: 'An SNMP discovery sweep is already running. Please wait a moment.' });
      return;
    }
    if (!isPlainObject(req.body)) {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return;
    }

    const rawTarget = typeof req.body.target === 'string' ? req.body.target.trim().slice(0, 1024) : '';
    const snmpVersion: SnmpVersion = req.body.version === '3' ? '3' : '2c';
    let snmpAuth: SnmpAuthOptions;

    if (snmpVersion === '3') {
      const username = typeof req.body.username === 'string' ? req.body.username.trim().slice(0, 64) : '';
      if (!username || !/^[\x20-\x7e]{1,64}$/.test(username)) {
        res.status(400).json({ error: 'SNMPv3 username must be 1–64 printable ASCII characters.' });
        return;
      }
      const securityLevel: SnmpSecurityLevel =
        req.body.securityLevel === 'noAuthNoPriv'
          ? 'noAuthNoPriv'
          : req.body.securityLevel === 'authNoPriv'
            ? 'authNoPriv'
            : 'authPriv';
      const authProtocol: SnmpAuthProtocol =
        req.body.authProtocol === 'SHA256' || req.body.authProtocol === 'MD5'
          ? req.body.authProtocol
          : 'SHA1';
      const authPassword =
        typeof req.body.authPassword === 'string' ? req.body.authPassword.trim().slice(0, 128) : '';
      const privPassword =
        typeof req.body.privPassword === 'string' ? req.body.privPassword.trim().slice(0, 128) : '';
      const contextName =
        typeof req.body.contextName === 'string' ? req.body.contextName.trim().slice(0, 64) : '';

      if (securityLevel === 'authNoPriv' || securityLevel === 'authPriv') {
        if (authPassword.length < 8 || !/^[\x20-\x7e]{8,128}$/.test(authPassword)) {
          res.status(400).json({ error: 'SNMPv3 auth passphrase must be 8–128 printable ASCII characters.' });
          return;
        }
      }
      if (securityLevel === 'authPriv') {
        if (privPassword.length < 8 || !/^[\x20-\x7e]{8,128}$/.test(privPassword)) {
          res.status(400).json({ error: 'SNMPv3 privacy passphrase must be 8–128 printable ASCII characters.' });
          return;
        }
      }
      if (contextName && !/^[\x20-\x7e]{1,64}$/.test(contextName)) {
        res.status(400).json({ error: 'SNMPv3 context name must contain printable ASCII characters only.' });
        return;
      }

      snmpAuth = {
        version: '3',
        username,
        securityLevel,
        authProtocol,
        authPassword: securityLevel === 'noAuthNoPriv' ? '' : authPassword,
        privProtocol: securityLevel === 'authPriv' ? 'AES128' : 'NONE',
        privPassword: securityLevel === 'authPriv' ? privPassword : '',
        contextName,
      };
    } else {
      const community =
        typeof req.body.community === 'string' && req.body.community.trim()
          ? req.body.community.trim().slice(0, 64)
          : 'public';
      if (!/^[\x20-\x7e]{1,64}$/.test(community)) {
        res.status(400).json({ error: 'SNMP community string must contain printable ASCII characters only.' });
        return;
      }
      snmpAuth = { version: '2c', community };
    }

    const portRaw = Number(req.body.port ?? 161);
    const snmpPort = Number.isInteger(portRaw) && portRaw >= 1 && portRaw <= 65535 ? portRaw : 161;

    const targetIps: string[] = [];
    const tokens = rawTarget
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 64);

    for (const token of tokens) {
      const cidrMatch = token.match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
      if (cidrMatch) {
        const baseIp = cidrMatch[1];
        const prefix = Number(cidrMatch[2]);
        if (!net.isIPv4(baseIp) || prefix < 24 || prefix > 32) {
          res.status(400).json({ error: 'SNMP CIDR target must be IPv4 between /24 and /32.' });
          return;
        }
        const parts = baseIp.split('.').map(Number);
        const baseInt = (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
        const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
        const network = (baseInt & mask) >>> 0;
        const hostCount = Math.min(64, Math.max(1, (1 << (32 - prefix)) - (prefix <= 30 ? 2 : 0)));
        const startOffset = prefix <= 30 ? 1 : 0;
        for (let i = 0; i < hostCount; i++) {
          const ipInt = (network + startOffset + i) >>> 0;
          const ipStr = `${(ipInt >>> 24) & 255}.${(ipInt >>> 16) & 255}.${(ipInt >>> 8) & 255}.${ipInt & 255}`;
          if (!isMetadataOrUnsafeIp(ipStr)) targetIps.push(ipStr);
        }
      } else if (net.isIPv4(token)) {
        if (isMetadataOrUnsafeIp(token)) {
          res.status(400).json({ error: 'Link-local metadata and multicast IPs cannot be queried.' });
          return;
        }
        targetIps.push(token);
      } else {
        res.status(400).json({ error: `Invalid SNMP target "${token}". Enter an IPv4 address, list, or /24-/30 CIDR.` });
        return;
      }
    }

    const uniqueIps = Array.from(new Set(targetIps)).slice(0, 64);
    if (uniqueIps.length === 0) {
      res.status(400).json({ error: 'Enter at least one valid IPv4 switch/router address or subnet.' });
      return;
    }

    activeSnmpSweepCount += 1;
    try {
      res.setTimeout(0);
      const sweep = await runSnmpSweep(uniqueIps, snmpAuth, snmpPort, 1500);
      res.setHeader('Cache-Control', 'no-store');
      res.json(sweep);
    } catch {
      res.status(500).json({ error: 'SNMP discovery sweep failed.' });
    } finally {
      activeSnmpSweepCount = Math.max(0, activeSnmpSweepCount - 1);
    }
  });

  // -------------------------------------------------------------------------
  // Live NIC Packet Capture (tcpdump SSE stream)
  // -------------------------------------------------------------------------

  app.get('/api/packets/capabilities', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!checkPacketsRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many packet capability checks. Please wait a moment.' });
      return;
    }
    if (!isLocalScanPermitted(req)) {
      res.json({
        available: false,
        binary: null,
        canCapture: false,
        reason: isCloudRuntime()
          ? 'Live NIC packet capture is available on a self-hosted Linux FyxOr NetMap server.'
          : 'Remote LAN live packet capture requires FYXOR_ALLOW_LOCAL_SCAN=1 (or =true) on the FyxOr server.',
        interfaces: [],
      });
      return;
    }
    const force = req.query.refresh === '1';
    const cap = await probeLiveCaptureCapability(force);
    res.json(cap);
  });

  app.post('/api/packets/ticket', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isLocalScanPermitted(req)) {
      res.status(403).json({
        error: isCloudRuntime()
          ? 'Live NIC packet capture is disabled in cloud preview mode.'
          : 'Remote LAN live capture requires FYXOR_ALLOW_LOCAL_SCAN=1 on the host server.',
      });
      return;
    }
    if (!checkPacketsRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many live capture requests. Please wait a moment.' });
      return;
    }
    res.json({ ticket: issueOneTimeTicket('packets') });
  });

  app.get('/api/packets/stream', async (req: Request, res: Response) => {
    if (!isLocalScanPermitted(req)) {
      res.status(403).json({
        error: isCloudRuntime()
          ? 'Live NIC packet capture is disabled in cloud preview mode.'
          : 'Remote LAN live capture requires FYXOR_ALLOW_LOCAL_SCAN=1 on the host server.',
      });
      return;
    }
    if (!checkPacketsRateLimit(req)) {
      res.setHeader('Retry-After', '60');
      res.status(429).json({ error: 'Too many live capture connection attempts. Please wait a minute.' });
      return;
    }

    const iface = validateCaptureInterface(typeof req.query.iface === 'string' ? req.query.iface : 'any');
    if (!iface) {
      res.status(400).json({ error: 'Invalid network interface name.' });
      return;
    }

    const preset = validateCapturePreset(typeof req.query.preset === 'string' ? req.query.preset : 'all');
    const rawHost = typeof req.query.host === 'string' ? req.query.host.trim() : '';
    if (rawHost && !net.isIPv4(rawHost)) {
      res.status(400).json({ error: 'Host filter must be a valid IPv4 address.' });
      return;
    }
    const hostFilter = rawHost || undefined;

    const rawPortStr = typeof req.query.port === 'string' ? req.query.port.trim() : '';
    let portFilter: number | undefined;
    if (rawPortStr) {
      const parsedPort = Number(rawPortStr);
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        res.status(400).json({ error: 'Port filter must be a number between 1 and 65535.' });
        return;
      }
      portFilter = parsedPort;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const sendEvent = (eventName: string, data: unknown) => {
      if (res.writableEnded) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // Batch live packets over 200ms windows (cap 120 frames/batch) so busy LANs never stall the browser
    let packetBatch: unknown[] = [];
    const MAX_BATCH_SIZE = 120;
    let backpressured = false;
    res.on('drain', () => {
      backpressured = false;
    });
    const flushBatch = () => {
      if (packetBatch.length === 0 || res.writableEnded || backpressured) return;
      const toSend = packetBatch;
      packetBatch = [];
      const ok = res.write(`event: packets\ndata: ${JSON.stringify(toSend)}\n\n`);
      if (!ok) backpressured = true;
    };
    const batchTimer = setInterval(flushBatch, 200);

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 15000);

    const cleanupTimers = () => {
      clearInterval(batchTimer);
      clearInterval(heartbeat);
    };

    try {
      const handle = await startLivePacketCapture({
        iface,
        preset,
        hostFilter,
        portFilter,
        onPacket: (packet) => {
          if (packetBatch.length >= MAX_BATCH_SIZE) {
            packetBatch.shift();
          }
          packetBatch.push(packet);
        },
        onStatus: (status) => {
          flushBatch();
          sendEvent('status', status);
          if (status.state === 'error' || status.state === 'closed') {
            cleanupTimers();
            if (!res.writableEnded) res.end();
          }
        },
      });

      req.on('close', () => {
        cleanupTimers();
        handle.stop();
      });
    } catch (err) {
      cleanupTimers();
      sendEvent('status', {
        state: 'error',
        message: err instanceof Error ? err.message : 'Unable to start live packet capture.',
      });
      if (!res.writableEnded) res.end();
    }
  });

  const docsDir = path.resolve(ROOT_DIR, 'docs');
  const hasDocsDir = await fs
    .stat(docsDir)
    .then((stat) => stat.isDirectory())
    .catch(() => false);
  if (hasDocsDir) {
    app.get(['/docs', '/docs/', '/linkedin-carousel.html'], (_req: Request, res: Response) => {
      res.redirect(302, '/docs/linkedin-carousel.html');
    });
    app.use(
      '/docs',
      express.static(docsDir, {
        dotfiles: 'deny',
        index: false,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          }
        },
      })
    );
  }

  if (process.env.NODE_ENV !== 'production') {
    app.get('/@vite/client', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(`
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if (typeof document !== 'undefined') {
  document.querySelectorAll('style[data-vite-dev-id]').forEach((el) => {
    const id = el.getAttribute('data-vite-dev-id');
    if (id) sheetsMap.set(id, el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    const id = el.getAttribute('data-vite-dev-id');
    if (id) linkSheetsMap.set(id, el);
  });
}
let lastInsertedStyle;
export function updateStyle(id, content) {
  if (typeof document === 'undefined' || linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    if (!lastInsertedStyle) {
      document.head.appendChild(style);
      setTimeout(() => {
        lastInsertedStyle = undefined;
      }, 0);
    } else {
      lastInsertedStyle.insertAdjacentElement('afterend', style);
    }
    lastInsertedStyle = style;
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (typeof document === 'undefined') return;
  if (linkSheetsMap.has(id)) {
    document
      .querySelectorAll('link[rel="stylesheet"][data-vite-dev-id="' + CSS.escape(id) + '"]')
      .forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (!url || (url[0] !== '.' && url[0] !== '/')) return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
const BaseHTMLElement = typeof HTMLElement !== 'undefined' ? HTMLElement : class {};
export class ErrorOverlay extends BaseHTMLElement {}
`);
    });

    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: false,
        ws: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.get('/server.mjs', (_req: Request, res: Response) => {
      res.status(404).end();
    });
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            // Vite emits content-hashed filenames in dist/assets/
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.use('/api', (_req: Request, res: Response) => {
      res.status(404).json({ error: 'API endpoint not found.' });
    });
    const distIndex = path.join(distDir, 'index.html');
    const hasDistIndex = await fs
      .access(distIndex)
      .then(() => true)
      .catch(() => false);
    if (!hasDistIndex) {
      console.warn(
        `[STARTUP WARNING] Missing ${distIndex}. Run "npm run build" before starting in production mode.`
      );
    }
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (!hasDistIndex) {
        res.status(503).type('text/plain').send('FyxOr NetMap client bundle missing. Run "npm run build" and restart.');
        return;
      }
      res.sendFile(distIndex);
    });
  }

  // Catch JSON parse or unexpected server errors without leaking stack traces
  app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    if (res.headersSent) return;
    if (err && typeof err === 'object' && 'type' in err) {
      const errType = (err as { type?: string }).type;
      if (errType === 'json.depth.exceeded') {
        res.status(400).json({ error: 'JSON nesting depth exceeds maximum allowed.' });
        return;
      }
      if (errType === 'entity.parse.failed') {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
      }
      if (errType === 'entity.too.large') {
        res.status(413).json({ error: 'Request payload too large.' });
        return;
      }
    }
    res.status(500).json({ error: 'Internal server error.' });
  });

  httpServer.listen(PORT, BIND_HOST, () => {
    const proto = tlsEnabled ? 'https' : 'http';
    const lanScan = isEnvTruthy(process.env.FYXOR_ALLOW_LOCAL_SCAN) ? 'enabled' : 'loopback-only';
    console.log(
      `FyxOr NetMap v2.7.2 listening on ${proto}://${BIND_HOST}:${PORT} (auth: ${ADMIN_AUTH_ENABLED ? 'enabled' : 'disabled'}, remote-lan-scan: ${lanScan})`
    );
    if (isVulnerableNode26JsonRuntime(process.versions.node)) {
      console.warn(
        `[SECURITY WARNING] Detected Node.js v${process.versions.node}, which is affected by CVE-2026-143945 (V8 JSON.parse memory corruption). Upgrade to Node.js 26.15.1+ or Node.js 22 LTS immediately.`
      );
    }
    const isLoopbackBind = BIND_HOST === '127.0.0.1' || BIND_HOST === '::1' || BIND_HOST === 'localhost';
    if (!isCloudRuntime() && !isLoopbackBind && !ADMIN_AUTH_ENABLED) {
      console.warn(
        `[SECURITY WARNING] Binding ${BIND_HOST}:${PORT} without FYXOR_ADMIN_PASSWORD exposes scanning, live capture, and workspace APIs to anyone on the reachable network. Set FYXOR_ADMIN_PASSWORD in .env or Docker environment.`
      );
    }
  });

  const redirectPortRaw = Number(process.env.FYXOR_HTTPS_REDIRECT_PORT);
  if (
    tlsEnabled &&
    Number.isInteger(redirectPortRaw) &&
    redirectPortRaw >= 1 &&
    redirectPortRaw <= 65535 &&
    redirectPortRaw !== PORT
  ) {
    const redirectServer = http.createServer((req, res) => {
      const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
      if (!hostHeader || !isValidHostHeaderSyntax(hostHeader)) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Invalid Host header');
        return;
      }
      const hostname = hostHeader.startsWith('[')
        ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
        : hostHeader.split(':')[0];
      const rawUrl =
        typeof req.url === 'string' &&
        req.url.startsWith('/') &&
        !req.url.startsWith('//') &&
        !/[\x00-\x1f\x7f\\]/.test(req.url)
          ? req.url
          : '/';
      const portSuffix = PORT === 443 ? '' : `:${PORT}`;
      res.writeHead(308, {
        Location: `https://${hostname}${portSuffix}${rawUrl}`,
        'Cache-Control': 'no-store',
      });
      res.end();
    });
    redirectServer.listen(redirectPortRaw, BIND_HOST, () => {
      console.log(`FyxOr NetMap HTTP->HTTPS redirect listening on http://${BIND_HOST}:${redirectPortRaw}`);
    });
  }

  let shuttingDown = false;
  const handleGracefulShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void Promise.allSettled([workspaceStore.close(), metricsStore.flushToDisk()]).finally(() => {
      httpServer.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 2000).unref();
    });
  };
  process.once('SIGINT', handleGracefulShutdown);
  process.once('SIGTERM', handleGracefulShutdown);
}

createServer().catch((err) => {
  console.error('Failed to start FyxOr NetMap server:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
