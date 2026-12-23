import type { LanScanResponse, NetworkLink, NetworkNode } from '../types/network';

import { LOCAL_AGENT_URL } from './lanAgentConstants';
export { LOCAL_AGENT_URL };

export const PORT_SCAN_PRESETS: Array<{ id: string; label: string; spec: string; description: string }> = [
  { id: 'common', label: 'Common Services (10 ports)', spec: '22,53,80,139,443,445,3389,5432,8080,9100', description: 'Fastest sweep (~1.5s)' },
  { id: 'well_known', label: 'Well-Known (1–1024)', spec: '1-1024', description: '1,024 system & standard ports' },
  { id: 'extended', label: 'Extended (1–4096)', spec: '1-4096', description: '4,096 ports (MySQL, RDP, dev apps)' },
  { id: 'deep', label: 'Deep Scan (1–10000)', spec: '1-10000', description: '10,000 ports (Docker, Postgres, K8s, proxies)' },
  { id: 'full', label: 'Full TCP (1–65535)', spec: '1-65535', description: 'All 65,535 TCP ports per live host' },
  { id: 'custom', label: 'Custom Port Range...', spec: '1-2048,3306,5432,8000-9500', description: 'Comma-separated ports and ranges' },
];

export function countPortsInSpec(spec: string): number {
  const seen = new Uint8Array(65536);
  let count = 0;
  for (const token of spec.split(/[,\s]+/)) {
    const clean = token.trim();
    if (!clean) continue;
    const rangeMatch = clean.match(/^(\d{1,5})\s*-\s*(\d{1,5})$/);
    if (rangeMatch) {
      const a = Math.max(1, Math.min(65535, Number(rangeMatch[1])));
      const b = Math.max(1, Math.min(65535, Number(rangeMatch[2])));
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      for (let p = start; p <= end; p += 1) {
        if (seen[p] === 0) {
          seen[p] = 1;
          count += 1;
        }
      }
    } else if (/^\d{1,5}$/.test(clean)) {
      const p = Number(clean);
      if (p >= 1 && p <= 65535 && seen[p] === 0) {
        seen[p] = 1;
        count += 1;
      }
    }
  }
  return count;
}

const CLIENT_PORT_SERVICE_NAMES: Record<number, string> = {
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

export function inferServiceName(port: number): string {
  return CLIENT_PORT_SERVICE_NAMES[port] ?? `tcp-${port}`;
}

export function buildLanAgentScript(): string {
  return `#!/usr/bin/env node
/**
 * FyxOr NetMap - Local LAN Scanner Agent (Zero Dependencies)
 * Binds strictly to 127.0.0.1:47821 so the FyxOr NetMap web app
 * can discover real machines on your local subnet via ARP + TCP + rDNS.
 * Supports scanning up to all 65,535 TCP ports per live host.
 *
 * Run: node fyxor-lan-agent.mjs
 */
import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.FYXOR_AGENT_PORT || 47821);
const HOST = '127.0.0.1';

const PORT_SERVICE_NAMES = {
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

const MAC_OUI_TABLE = {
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

function lookupMacVendor(mac) {
  if (!mac) return null;
  const hex = mac.replace(/[^0-9a-f]/gi, '').toLowerCase();
  if (hex.length < 6) return null;
  const oui = hex.slice(0, 6);
  const known = MAC_OUI_TABLE[oui];
  if (known) return { vendor: known.vendor, category: known.category, isRandomizedMac: false };
  const firstByte = Number.parseInt(hex.slice(0, 2), 16);
  if (Number.isFinite(firstByte) && (firstByte & 0x02) !== 0) {
    if (hex.startsWith('0242')) return { vendor: 'Docker Container', category: 'virtual', isRandomizedMac: false };
    return { vendor: 'Private Wi-Fi MAC', category: 'randomized', isRandomizedMac: true };
  }
  return null;
}

async function isLocalMachineLaptop() {
  if (process.platform === 'linux') {
    try {
      const chassis = (await fs.readFile('/sys/class/dmi/id/chassis_type', 'utf8')).trim();
      if (['8', '9', '10', '11', '14', '30', '31', '32'].includes(chassis)) return true;
    } catch {
      // DMI optional
    }
    try {
      const supplies = await fs.readdir('/sys/class/power_supply');
      if (supplies.some((s) => /^BAT\\d*$/i.test(s))) return true;
    } catch {
      // Power supply optional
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

function parsePortSpec(input, fallback, maxPorts = 65535) {
  const seen = new Uint8Array(65536);
  const out = [];
  const addPort = (p) => {
    if (Number.isInteger(p) && p >= 1 && p <= 65535 && seen[p] === 0 && out.length < maxPorts) {
      seen[p] = 1;
      out.push(p);
    }
  };
  const parseToken = (token) => {
    const clean = String(token).trim();
    if (!clean) return;
    const rangeMatch = clean.match(/^(\\d{1,5})\\s*-\\s*(\\d{1,5})$/);
    if (rangeMatch) {
      const a = Math.max(1, Math.min(65535, Number(rangeMatch[1])));
      const b = Math.max(1, Math.min(65535, Number(rangeMatch[2])));
      const start = Math.min(a, b);
      const end = Math.max(a, b);
      for (let p = start; p <= end && out.length < maxPorts; p += 1) addPort(p);
      return;
    }
    if (/^\\d{1,5}$/.test(clean)) addPort(Number(clean));
  };

  if (typeof input === 'string') {
    for (const part of input.split(/[,\\s]+/)) {
      parseToken(part);
      if (out.length >= maxPorts) break;
    }
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (typeof item === 'number') addPort(item);
      else if (typeof item === 'string') {
        for (const part of item.split(/[,\\s]+/)) {
          parseToken(part);
          if (out.length >= maxPorts) break;
        }
      }
      if (out.length >= maxPorts) break;
    }
  }
  return out.length > 0 ? out : fallback;
}

function isMetadataOrUnsafeIp(ip) {
  const clean = String(ip).trim();
  if (!net.isIPv4(clean)) return true;
  const [a, b] = clean.split('.').map(Number);
  return a === 0 || (a === 169 && b === 254) || a >= 224;
}

function ipv4ToInt(ip) {
  const parts = ip.split('.').map(Number);
  return (((parts[0] << 24) >>> 0) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIpv4(num) {
  return [(num >>> 24) & 255, (num >>> 16) & 255, (num >>> 8) & 255, num & 255].join('.');
}

function netmaskToPrefix(mask) {
  const n = ipv4ToInt(mask || '255.255.255.0');
  let count = 0;
  for (let i = 31; i >= 0; i -= 1) {
    if ((n & (1 << i)) !== 0) count += 1;
    else break;
  }
  return count;
}

function getInterfacePriority(name) {
  const lower = String(name || '').toLowerCase();
  if (/^(docker|br-|veth|virbr|cni|flannel|kube|podman|lxc|incus)/.test(lower)) return 3;
  if (/^(tun|tap|wg|tailscale|zt|utun|ppp|vmnet|vbox)/.test(lower)) return 2;
  if (/^(wl|wlan|wifi|wi-fi|en|eth|ethernet)/.test(lower)) return 0;
  return 1;
}

function getLocalInterfaces() {
  const ifaces = os.networkInterfaces();
  const out = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal || isMetadataOrUnsafeIp(info.address)) continue;
      const rawPrefix = netmaskToPrefix(info.netmask);
      const scanPrefix = Math.max(24, Math.min(30, rawPrefix));
      const maskInt = (~0 << (32 - scanPrefix)) >>> 0;
      const networkIp = intToIpv4((ipv4ToInt(info.address) & maskInt) >>> 0);
      out.push({
        name,
        address: info.address,
        netmask: info.netmask,
        cidr: \`\${networkIp}/\${scanPrefix}\`,
      });
    }
  }
  out.sort((a, b) => getInterfacePriority(a.name) - getInterfacePriority(b.name));
  return out;
}

async function readArpNeighbors() {
  const arpMap = new Map();
  try {
    const raw = await fs.readFile('/proc/net/arp', 'utf8');
    for (const line of raw.split(/\\r?\\n/).slice(1)) {
      const cols = line.trim().split(/\\s+/);
      if (cols.length >= 4 && net.isIPv4(cols[0]) && cols[2] !== '0x0' && cols[3] !== '00:00:00:00:00:00') {
        arpMap.set(cols[0], cols[3].toLowerCase());
      }
    }
  } catch {}

  try {
    const { stdout } = await execFileAsync('ip', ['-4', 'neigh', 'show'], { timeout: 1500 });
    for (const line of stdout.split(/\\r?\\n/)) {
      const m = line.match(/^(\\d+\\.\\d+\\.\\d+\\.\\d+)\\s+.*?\\blladdr\\s+([0-9a-f:]{17})\\s+(\\S+)/i);
      if (m && !/^(FAILED|INCOMPLETE)$/i.test(m[3]) && m[2] !== '00:00:00:00:00:00') {
        arpMap.set(m[1], m[2].toLowerCase());
      }
    }
  } catch {
    if (arpMap.size === 0) {
      try {
        const { stdout } = await execFileAsync('arp', ['-an'], { timeout: 1500 });
        for (const line of stdout.split(/\\r?\\n/)) {
          const m = line.match(/\\((\\d+\\.\\d+\\.\\d+\\.\\d+)\\)\\s+at\\s+([0-9a-f:]{17})/i);
          if (m && m[2] !== '00:00:00:00:00:00') arpMap.set(m[1], m[2].toLowerCase());
        }
      } catch {}
    }
  }
  return arpMap;
}

function probeLanPort(ip, port, timeoutMs = 260) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    let banner = '';
    let bannerTimer = null;
    const socket = net.createConnection({ host: ip, port, timeout: timeoutMs });
    const finish = (open, alive) => {
      if (settled) return;
      settled = true;
      if (bannerTimer) clearTimeout(bannerTimer);
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
      const rounded = Math.max(0.1, Math.round(elapsedMs * 10) / 10);
      socket.destroy();
      resolve({ port, open, alive, latencyMs: alive ? rounded : null, banner: banner ? banner.slice(0, 96) : undefined });
    };
    socket.on('connect', () => {
      bannerTimer = setTimeout(() => finish(true, true), 50);
    });
    socket.on('data', (chunk) => {
      banner += chunk.toString('utf8').replace(/[\\r\\n]+/g, ' ').trim();
      finish(true, true);
    });
    socket.on('error', (err) => finish(false, err && err.code === 'ECONNREFUSED'));
    socket.on('timeout', () => finish(false, false));
  });
}

function probeMonitorPort(ip, port, timeoutMs = 600) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    const socket = net.createConnection({ host: ip, port, timeout: timeoutMs });
    const finish = (open, alive) => {
      if (settled) return;
      settled = true;
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
      const rounded = Math.max(0.1, Math.round(elapsedMs * 10) / 10);
      socket.destroy();
      resolve({ port, open, alive, latencyMs: alive ? rounded : null });
    };
    socket.on('connect', () => finish(true, true));
    socket.on('error', (err) => finish(false, Boolean(err && err.code === 'ECONNREFUSED')));
    socket.on('timeout', () => finish(false, false));
  });
}

function probeMonitorHttp(ip, hostname, port, useHttps, timeoutMs = 1500) {
  const checkMode = useHttps ? 'https' : 'http';
  if (/[\\r\\n\\s\\x00-\\x1f]/.test(String(hostname || ''))) {
    return Promise.resolve({ port, open: false, alive: false, latencyMs: null, checkMode, httpStatus: null, error: 'Invalid hostname header.' });
  }
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    let settled = false;
    const budgetMs = Math.max(timeoutMs, 1500);
    let reqRef = null;
    const finish = (open, alive, httpStatus, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
      const rounded = Math.max(0.1, Math.round(elapsedMs * 10) / 10);
      resolve({ port, open, alive, latencyMs: alive ? rounded : null, checkMode, httpStatus, error });
    };
    const deadlineTimer = setTimeout(() => {
      if (reqRef) reqRef.destroy();
      finish(false, false, null, 'HTTP request timed out');
    }, budgetMs + 400);
    const transport = useHttps ? https : http;
    const req = transport.request(
      {
        host: ip,
        port,
        path: '/',
        method: 'HEAD',
        timeout: budgetMs,
        servername: useHttps && !net.isIP(hostname) ? hostname : undefined,
        rejectUnauthorized: false,
        headers: { Host: hostname, Connection: 'close' },
      },
      (resp) => {
        const code = typeof resp.statusCode === 'number' ? resp.statusCode : null;
        resp.resume();
        finish(true, true, code, code !== null && code >= 400 ? \`HTTP \${code}\` : undefined);
      }
    );
    reqRef = req;
    req.on('timeout', () => {
      req.destroy();
      finish(false, false, null, 'HTTP request timed out');
    });
    req.on('error', (err) => {
      req.destroy();
      finish(false, Boolean(err && err.code === 'ECONNREFUSED'), null, err && err.code ? err.code : 'HTTP check failed');
    });
    req.end();
  });
}

async function probePortBatch(ip, ports, concurrency, timeoutMs, collectAll = false) {
  const openPorts = [];
  const allResults = [];
  let alive = false;
  let minLatency = null;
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
          service: PORT_SERVICE_NAMES[res.port] || 'tcp',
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
  if (collectAll) allResults.sort((a, b) => a.port - b.port);
  return { openPorts, allResults, alive, minLatency };
}

function decodeDnsName(buf, startOffset) {
  const labels = [];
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

function queryMdnsPtr(ip, timeoutMs = 350) {
  return new Promise((resolve) => {
    const parts = ip.split('.');
    if (parts.length !== 4) {
      resolve(null);
      return;
    }
    const revLabels = [...parts.reverse(), 'in-addr', 'arpa'];
    const nameChunks = [];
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
    const finish = (val) => {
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
              finish(ptrDec.name.replace(/\\.+$/, ''));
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

async function discoverLanHostname(ip) {
  const [rdns, mdns] = await Promise.all([
    Promise.race([
      dns.reverse(ip).then((res) => res[0] || null).catch(() => null),
      new Promise((resolve) => setTimeout(() => resolve(null), 350)),
    ]),
    queryMdnsPtr(ip, 350),
  ]);
  const direct = (mdns || rdns || '').replace(/\\.+$/, '').trim();
  if (direct) return direct;

  if (process.platform === 'linux') {
    try {
      const { stdout } = await execFileAsync('avahi-resolve', ['-a', ip], { timeout: 350 });
      const parts = stdout.trim().split(/\\s+/);
      if (parts.length >= 2 && parts[1]) return parts[1].replace(/\\.+$/, '');
    } catch {
      // Avahi CLI optional
    }
  }
  return null;
}

function sanitizeNetworkLabel(input, maxLen = 80) {
  return String(input || '').replace(/[\\x00-\\x1f\\x7f]+/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, maxLen);
}

function buildMdnsPtrQuery(serviceName) {
  const labels = serviceName.split('.').filter(Boolean);
  const nameChunks = [];
  for (const label of labels) {
    const lb = Buffer.from(label, 'utf8');
    nameChunks.push(Buffer.from([lb.length]), lb);
  }
  nameChunks.push(Buffer.from([0x00]));
  const header = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const footer = Buffer.from([0x00, 0x0c, 0x80, 0x01]);
  return Buffer.concat([header, ...nameChunks, footer]);
}

function discoverSsdpDevices(targetIpSet, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const found = new Map();
    let settled = false;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let retryTimer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
      try { sock.close(); } catch {}
      resolve(found);
    };

    const timer = setTimeout(finish, timeoutMs);
    sock.on('error', () => finish());
    sock.on('message', (msg, rinfo) => {
      if (!targetIpSet.has(rinfo.address) || found.size >= 512) return;
      const text = msg.toString('utf8');
      const serverMatch = text.match(/^SERVER:\\s*(.+)$/im);
      const stMatch = text.match(/^ST:\\s*(.+)$/im);
      const usnMatch = text.match(/^USN:\\s*(.+)$/im);
      const existing = found.get(rinfo.address) || { services: new Set() };
      if (serverMatch && !existing.serverInfo) existing.serverInfo = sanitizeNetworkLabel(serverMatch[1], 100);
      if (stMatch) existing.services.add(sanitizeNetworkLabel(stMatch[1], 80));
      if (usnMatch) existing.services.add(sanitizeNetworkLabel(usnMatch[1], 80));
      found.set(rinfo.address, existing);
    });

    const payloads = [
      'M-SEARCH * HTTP/1.1\\r\\nHOST: 239.255.255.250:1900\\r\\nMAN: "ssdp:discover"\\r\\nMX: 1\\r\\nST: ssdp:all\\r\\n\\r\\n',
      'M-SEARCH * HTTP/1.1\\r\\nHOST: 239.255.255.250:1900\\r\\nMAN: "ssdp:discover"\\r\\nMX: 1\\r\\nST: urn:dial-multiscreen-org:service:dial:1\\r\\n\\r\\n',
    ].map((p) => Buffer.from(p, 'utf8'));

    const sendAll = () => {
      for (const payload of payloads) {
        try { sock.send(payload, 1900, '239.255.255.250'); } catch {}
      }
    };

    try {
      sock.bind(0, () => {
        try { sock.setMulticastTTL(2); } catch {}
        sendAll();
        retryTimer = setTimeout(sendAll, 320);
      });
    } catch {
      finish();
    }
  });
}

function discoverMdnsDevices(targetIpSet, timeoutMs = 1600) {
  return new Promise((resolve) => {
    const found = new Map();
    let settled = false;
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let retryTimer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (retryTimer) clearTimeout(retryTimer);
      try { sock.close(); } catch {}
      resolve(found);
    };

    const timer = setTimeout(finish, timeoutMs);
    const recordHint = (ip, hostname, service) => {
      if (!targetIpSet.has(ip) || found.size >= 512) return;
      const entry = found.get(ip) || { services: new Set() };
      if (hostname) {
        const cleanHost = sanitizeNetworkLabel(hostname.replace(/\\.+$/, ''), 96);
        if (cleanHost && !cleanHost.startsWith('_') && !entry.hostname) entry.hostname = cleanHost;
      }
      if (service) entry.services.add(sanitizeNetworkLabel(service, 80));
      found.set(ip, entry);
    };

    sock.on('error', () => finish());
    sock.on('message', (msg, rinfo) => {
      try {
        if (targetIpSet.has(rinfo.address)) recordHint(rinfo.address);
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

        const discoveredServices = [];
        let senderHost;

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
            const ip = \`\${msg[offset]}.\${msg[offset + 1]}.\${msg[offset + 2]}.\${msg[offset + 3]}\`;
            recordHint(ip, nameDec.name);
            if (ip === rinfo.address && !senderHost) senderHost = nameDec.name;
          } else if (rtype === 12) {
            const ptrDec = decodeDnsName(msg, offset);
            if (ptrDec?.name) {
              discoveredServices.push(nameDec.name);
              discoveredServices.push(ptrDec.name);
            }
          } else if (rtype === 33 && rdlen > 6) {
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
      } catch {}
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
        try { sock.send(q, 5353, '224.0.0.251'); } catch {}
      }
    };

    try {
      sock.bind(0, () => {
        try { sock.setMulticastTTL(2); } catch {}
        sendAll();
        retryTimer = setTimeout(sendAll, 360);
      });
    } catch {
      finish();
    }
  });
}

async function discoverAvahiCachedDevices(targetIpSet) {
  const found = new Map();
  if (process.platform !== 'linux') return found;
  try {
    const { stdout } = await execFileAsync('avahi-browse', ['-a', '-r', '-t', '-p'], {
      timeout: 1100,
      maxBuffer: 512 * 1024,
    });
    for (const line of stdout.split(/\\r?\\n/)) {
      if (!line.startsWith('=')) continue;
      const parts = line.split(';');
      if (parts.length < 9) continue;
      const instance = parts[3] || '';
      const svcType = parts[4] || '';
      const host = parts[6] || '';
      const ip = parts[7] || '';
      if (!targetIpSet.has(ip)) continue;
      const entry = found.get(ip) || { services: new Set() };
      if (!entry.hostname && host) entry.hostname = sanitizeNetworkLabel(host.replace(/\\.+$/, ''), 96);
      if (svcType) entry.services.add(sanitizeNetworkLabel(svcType, 80));
      if (instance) entry.services.add(sanitizeNetworkLabel(instance, 80));
      found.set(ip, entry);
    }
  } catch {}
  return found;
}

async function sendUdpWakeSweep(targetIps) {
  const sock = dgram.createSocket('udp4');
  sock.on('error', () => {});
  const wakePayload = Buffer.from([0x00]);
  const waveSize = 32;
  try {
    for (let i = 0; i < targetIps.length; i += waveSize) {
      const wave = targetIps.slice(i, i + waveSize);
      for (const ip of wave) {
        try { sock.send(wakePayload, 9, ip); } catch {}
      }
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    try { sock.close(); } catch {}
  }
}

async function pingLanHost(ip) {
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
    const rttMatch = stdout.match(/time[=<]\\s*([\\d.]+)\\s*ms/i);
    if (rttMatch) {
      const parsed = Number(rttMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed * 10) / 10;
    }
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1_000_000;
    return Math.max(0.1, Math.round(elapsedMs * 10) / 10);
  } catch {
    return null;
  }
}

async function scanSubnet(cidrInput, requestedPorts) {
  const startedAt = Date.now();
  const interfaces = getLocalInterfaces();
  const targetCidr = cidrInput || interfaces[0]?.cidr;
  if (!targetCidr) throw new Error('No active IPv4 LAN interface detected and no CIDR provided.');
  const match = String(targetCidr).trim().match(/^(\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3})\\/(\\d{1,2})$/);
  if (!match) throw new Error('CIDR must look like 192.168.1.0/24.');
  const baseIp = match[1];
  const prefix = Number(match[2]);
  if (!net.isIPv4(baseIp) || prefix < 16 || prefix > 30 || isMetadataOrUnsafeIp(baseIp)) {
    throw new Error('Invalid or unsupported CIDR range.');
  }

  const effectivePrefix = Math.max(24, prefix);
  const maskInt = (~0 << (32 - effectivePrefix)) >>> 0;
  const networkInt = (ipv4ToInt(baseIp) & maskInt) >>> 0;
  const hostCount = Math.min(254, (1 << (32 - effectivePrefix)) - 2);
  const normalizedCidr = \`\${intToIpv4(networkInt)}/\${effectivePrefix}\`;

  const targetIps = [];
  for (let i = 1; i <= hostCount; i += 1) {
    const candidate = intToIpv4((networkInt + i) >>> 0);
    if (!isMetadataOrUnsafeIp(candidate)) targetIps.push(candidate);
  }
  const targetIpSet = new Set(targetIps);

  const localIps = new Set(interfaces.map((i) => i.address));
  const localHostname = os.hostname();
  const ports = requestedPorts.length > 0 ? requestedPorts : [22, 53, 80, 139, 443, 445, 3389, 5432, 8080, 9100];
  const discoveryPorts = [22, 80, 443, 445, 3000, 3389, 5555, 5900, 6466, 7000, 8001, 8008, 8009, 8060, 62078];
  const localIsLaptop = await isLocalMachineLaptop();
  const hostState = new Map();

  // Snapshot existing ARP cache BEFORE scanning 254 IPs
  const arpBefore = await readArpNeighbors();

  // Parallel SSDP/UPnP (Smart TVs), mDNS/Bonjour (iPhones, Androids, Apple TV, Chromecast), and Avahi browse
  const multicastPromise = Promise.all([
    discoverSsdpDevices(targetIpSet, 1600),
    discoverMdnsDevices(targetIpSet, 1700),
    discoverAvahiCachedDevices(targetIpSet),
  ]);

  // Phase 1A: Paced UDP wake sweep for Layer-2 ARP resolution
  await sendUdpWakeSweep(targetIps);
  await new Promise((r) => setTimeout(r, 140));
  const arpAfterUdp = await readArpNeighbors();

  // Phase 1B: Batched ICMP ping wake sweep
  const pingBatchSize = 32;
  for (let i = 0; i < targetIps.length; i += pingBatchSize) {
    const batch = targetIps.slice(i, i + pingBatchSize);
    await Promise.all(
      batch.map(async (ip) => {
        const rtt = await pingLanHost(ip);
        if (rtt !== null) {
          const prev = hostState.get(ip);
          hostState.set(ip, {
            openPorts: prev?.openPorts || [],
            aliveViaTcp: Boolean(prev?.aliveViaTcp),
            aliveViaIcmp: true,
            minLatency: prev?.minLatency !== null && prev?.minLatency !== undefined ? Math.min(prev.minLatency, rtt) : rtt,
          });
        }
      })
    );
  }
  const arpAfterPing = await readArpNeighbors();

  // Phase 1C: TCP reachability probes (420ms timeout + controlled batches for Wi-Fi DTIM sleep devices)
  const batchSize = 24;
  for (let i = 0; i < targetIps.length; i += batchSize) {
    const batch = targetIps.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (ip) => {
        const quick = await Promise.all(discoveryPorts.map((p) => probeLanPort(ip, p, 420)));
        const latencies = quick.map((r) => r.latencyMs).filter((ms) => ms !== null);
        const minLatency = latencies.length ? Math.min(...latencies) : null;
        if (quick.some((r) => r.alive)) {
          const prev = hostState.get(ip);
          const mergedMin =
            prev?.minLatency !== null && prev?.minLatency !== undefined && minLatency !== null
              ? Math.min(prev.minLatency, minLatency)
              : minLatency ?? prev?.minLatency ?? null;
          hostState.set(ip, {
            openPorts: prev?.openPorts || [],
            aliveViaTcp: true,
            aliveViaIcmp: Boolean(prev?.aliveViaIcmp),
            minLatency: mergedMin,
          });
        }
      })
    );
  }

  await new Promise((r) => setTimeout(r, 220));
  const [ssdpMap, mdnsMap, avahiMap] = await multicastPromise;
  const arpAfterTcp = await readArpNeighbors();

  const arpMerged = new Map();
  for (const [ip, mac] of arpAfterUdp.entries()) arpMerged.set(ip, mac);
  for (const [ip, mac] of arpAfterPing.entries()) arpMerged.set(ip, mac);
  for (const [ip, mac] of arpAfterTcp.entries()) arpMerged.set(ip, mac);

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
      const verifiedMac = arpVerify.get(ip) || arpBefore.get(ip);
      if (verifiedMac && (arpVerify.has(ip) || hostState.has(ip) || ssdpMap.has(ip) || mdnsMap.has(ip) || avahiMap.has(ip))) {
        arpMerged.set(ip, verifiedMac);
      }
    }
  }
  for (const [ip, mac] of arpBefore.entries()) {
    if (!arpMerged.has(ip) && (hostState.has(ip) || ssdpMap.has(ip) || mdnsMap.has(ip) || avahiMap.has(ip))) {
      arpMerged.set(ip, mac);
    }
  }

  const discoveredIps = new Set();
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

  // Phase 2: Bounded-concurrency deep port sweep only on discovered live hosts
  const stealthPriorityPortSet = new Set([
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
      : rdns || (isGateway ? \`gateway-\${ip.split('.').slice(2).join('-')}\` : \`host-\${ip.split('.').slice(2).join('-')}\`);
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
    const tvRegex = /(smart[\\s_-]?tv|\\btv\\b|roku|webos|tizen|bravia|chromecast|googlecast|_googlecast|androidtv|_androidtvremote|fire[\\s_-]?tv|apple[\\s_-]?tv|vizio|hisense|tcl|shield|dial-multiscreen|mediarenderer|samsung.*upnp|lg.*tv)/i;
    const phoneNameRegex = /(iphone|ipad|pixel|galaxy|android|oneplus|xiaomi|redmi|poco|moto|motorola|huawei|honor|oppo|vivo|realme|\\bphone\\b|\\bmobile\\b|\\bsm-[gsafn]\\d)/i;
    const mdnsPhoneHint = /(_apple-mobdev2|_rdlink)/i.test(multicastLower);
    const laptopNameRegex = /(macbook|mbp|mba|laptop|notebook|thinkpad|ideapad|yoga|xps|latitude|inspiron|elitebook|probook|pavilion|envy|spectre|zenbook|vivobook|zephyrus|chromebook|surface|framework|matebook|\\bgram\\b)/i;
    const desktopMacRegex = /(imac|mac-mini|macmini|mac-studio|mac-pro)/i;
    const desktopPcRegex = /(desktop|tower|optiplex|workstation|server|nas|proxmox|homelab|docker|k8s|\\bpi\\b|raspberry)/i;

    const isSmartTv =
      !isLocalHost &&
      !isGateway &&
      (hasTvPort ||
        tvRegex.test(hostLower) ||
        tvRegex.test(multicastLower) ||
        (vendorInfo?.vendor && /^(LG Electronics|Roku|Vizio|Amazon Fire TV|Sony)$/i.test(vendorInfo.vendor) && !hasServerOrDesktopPort));

    let role = 'workstation';
    let osGuess = 'unknown';
    let osVersion = isLocalHost ? \`\${os.type()} \${os.release().split('.')[0]}\` : undefined;

    if (isGateway || (portNums.has(53) && (portNums.has(80) || portNums.has(443)))) {
      role = 'router';
      osGuess = 'embedded';
    } else if (isSmartTv) {
      role = 'iot';
      if (portNums.has(6466) || portNums.has(6467) || /androidtv|google tv|shield/i.test(\`\${hostLower} \${multicastLower}\`)) {
        osGuess = 'android';
        osVersion = 'Smart TV (Android / Google TV)';
      } else if (portNums.has(8060) || /roku/i.test(\`\${hostLower} \${multicastLower} \${vendorInfo?.vendor || ''}\`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV (Roku OS)';
      } else if (portNums.has(3001) || /webos|lg electronics/i.test(\`\${hostLower} \${multicastLower} \${vendorInfo?.vendor || ''}\`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV (LG WebOS)';
      } else if (portNums.has(8001) || portNums.has(8002) || portNums.has(9197) || /tizen|samsung/i.test(\`\${hostLower} \${multicastLower} \${vendorInfo?.vendor || ''}\`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV (Samsung Tizen)';
      } else if (portNums.has(8008) || portNums.has(8009) || /chromecast|googlecast/i.test(\`\${hostLower} \${multicastLower}\`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV / Google Cast';
      } else if (portNums.has(7000) || portNums.has(7100) || /airplay|apple.?tv/i.test(\`\${hostLower} \${multicastLower}\`)) {
        osGuess = 'embedded';
        osVersion = 'Smart TV / AirPlay';
      } else {
        osGuess = 'embedded';
        osVersion = vendorInfo?.vendor ? \`Smart TV (\${vendorInfo.vendor})\` : 'Smart TV / Media';
      }
    } else if (!isLocalHost && (portNums.has(62078) || mdnsPhoneHint || /\\b(iphone|ipad)\\b|iphone|ipad/i.test(hostLower))) {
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
      osVersion = \`\${vendorInfo.vendor} Mobile\`;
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
    } else if (!isLocalHost && vendorInfo?.category === 'laptop_oem' && !desktopPcRegex.test(hostLower) && !hasDatabasePort && !hasIotPort && !hasWebServerPair) {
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
      if (isLocalHost) osGuess = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
      else if (portNums.has(445) || portNums.has(3389) || portNums.has(139)) osGuess = 'windows';
      else if (vendorInfo?.category === 'apple' || portNums.has(548)) osGuess = 'macos';
      else if (portNums.has(22)) osGuess = 'linux';
      else if (portNums.has(9100)) osGuess = 'embedded';
    }

    const detectionMethod = isLocalHost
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

  return {
    cidr: normalizedCidr,
    localIp: hosts.find((h) => h.isLocalHost)?.ip ?? interfaces[0]?.address,
    gatewayIp: hosts.find((h) => h.isGateway)?.ip,
    scannedCount: targetIps.length,
    totalPortsScanned: ports.length,
    durationMs: Date.now() - startedAt,
    hosts,
  };
}

const ALLOWED_ORIGIN_LIST = String(process.env.FYXOR_ALLOWED_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function isAllowedHostHeader(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return true;
  const clean = hostHeader.trim().toLowerCase();
  return /^(127\\.0\\.0\\.1|localhost|\\[::1\\])(:\\d{1,5})?$/.test(clean);
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase())) {
      return true;
    }
    if (parsed.protocol === 'https:' && /^ais-(dev|pre)-[a-z0-9-]+\\.[a-z0-9-]+\\.run\\.app$/i.test(parsed.hostname)) {
      return true;
    }
    return ALLOWED_ORIGIN_LIST.includes(parsed.origin);
  } catch {
    return false;
  }
}

function buildSecurityCorsHeaders(origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Origin',
  };
  if (origin && isAllowedOrigin(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type';
    headers['Access-Control-Allow-Private-Network'] = 'true';
  }
  return headers;
}

function sendJson(res, status, data, origin) {
  res.writeHead(status, buildSecurityCorsHeaders(origin));
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error('Request body timed out'));
    }, 10000);
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      totalBytes += buf.length;
      if (totalBytes > 65536) {
        clearTimeout(timer);
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    req.on('end', () => {
      clearTimeout(timer);
      try {
        const buf = Buffer.concat(chunks);
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let i = 0; i < buf.length; i += 1) {
          const b = buf[i];
          if (inString) {
            if (escaped) escaped = false;
            else if (b === 0x5c) escaped = true;
            else if (b === 0x22) inString = false;
            continue;
          }
          if (b === 0x22) inString = true;
          else if (b === 0x7b || b === 0x5b) {
            depth += 1;
            if (depth > 16) {
              reject(new Error('JSON nesting depth exceeds maximum allowed'));
              return;
            }
          } else if (b === 0x7d || b === 0x5d) {
            if (depth > 0) depth -= 1;
          }
        }
        const raw = buf.toString('utf8');
        const parsed = raw ? JSON.parse(raw) : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('Request body must be a JSON object'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
  });
}

const HOSTNAME_REGEX = /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
let activeAgentScan = false;
let activeAgentMonitorSweeps = 0;
let requestTimestamps = [];

function checkRateLimit(maxPerMin = 60) {
  const now = Date.now();
  requestTimestamps = requestTimestamps.filter((t) => now - t < 60000);
  if (requestTimestamps.length >= maxPerMin) return false;
  requestTimestamps.push(now);
  return true;
}

const server = http.createServer(async (req, res) => {
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;

  if (!isAllowedHostHeader(req.headers.host)) {
    sendJson(res, 403, { error: 'Invalid Host header.' });
    return;
  }

  if (origin && !isAllowedOrigin(origin)) {
    sendJson(res, 403, { error: 'Origin is not permitted to access this local scanner agent.' });
    return;
  }

  if (req.headers['sec-fetch-site'] === 'cross-site' && !origin) {
    sendJson(res, 403, { error: 'Cross-site request blocked.' });
    return;
  }

  if (req.method === 'OPTIONS') {
    if (!origin || !isAllowedOrigin(origin)) {
      res.writeHead(403, { 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    res.writeHead(204, {
      ...buildSecurityCorsHeaders(origin),
      'Access-Control-Max-Age': '86400',
    });
    res.end();
    return;
  }

  let pathname = '/';
  try {
    pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
  } catch {
    sendJson(res, 400, { error: 'Invalid request URL.' }, origin);
    return;
  }

  try {
    if (req.method === 'GET' && pathname === '/health') {
      sendJson(
        res,
        200,
        {
          ok: true,
          localLanScan: true,
          hostname: os.hostname(),
          interfaces: getLocalInterfaces(),
        },
        origin
      );
      return;
    }

    if (req.method === 'POST' && (pathname === '/scan' || pathname === '/probe-host' || pathname === '/monitor-check')) {
      if (!checkRateLimit(pathname === '/monitor-check' ? 60 : 25)) {
        sendJson(res, 429, { error: 'Too many requests. Please wait a moment.' }, origin);
        return;
      }
      const ctype = String(req.headers['content-type'] || '').toLowerCase();
      if (!ctype.includes('application/json')) {
        sendJson(res, 415, { error: 'Content-Type must be application/json.' }, origin);
        return;
      }
    }

    if (req.method === 'POST' && pathname === '/scan') {
      if (activeAgentScan) {
        sendJson(res, 429, { error: 'A local subnet scan is already running. Please wait.' }, origin);
        return;
      }
      res.setTimeout(0);
      activeAgentScan = true;
      try {
        const body = await readJsonBody(req);
        const ports = parsePortSpec(body.portRange ?? body.ports, [22, 53, 80, 139, 443, 445, 3389, 5432, 8080, 9100], 65535);
        const result = await scanSubnet(body.cidr, ports);
        sendJson(res, 200, result, origin);
      } finally {
        activeAgentScan = false;
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/probe-host') {
      res.setTimeout(0);
      const body = await readJsonBody(req);
      const target = typeof body.target === 'string' ? body.target.trim().toLowerCase() : '';
      if (!target || target.length > 253 || target.includes('%')) throw new Error('Target host is invalid.');
      let ip = target;
      if (net.isIP(target)) {
        if (net.isIPv6(target) || isMetadataOrUnsafeIp(target)) {
          throw new Error('Target IP is reserved or unsafe.');
        }
      } else {
        if (!HOSTNAME_REGEX.test(target)) throw new Error('Target hostname is invalid.');
        const addresses = await dns.lookup(target, { all: true, verbatim: true });
        if (!addresses || addresses.length === 0) throw new Error('Hostname could not be resolved.');
        for (const entry of addresses) {
          if (net.isIPv4(entry.address) && isMetadataOrUnsafeIp(entry.address)) {
            throw new Error('Resolved IP is reserved or unsafe.');
          }
        }
        const v4 = addresses.find((a) => net.isIPv4(a.address));
        if (!v4) throw new Error('No routable IPv4 address resolved for target.');
        ip = v4.address;
      }
      if (isMetadataOrUnsafeIp(ip)) throw new Error('Target IP is reserved or unsafe.');
      const ports = parsePortSpec(body.portRange ?? body.ports, [22, 53, 80, 443, 8080], 65535);
      if (ports.length > 500) {
        if (activeAgentScan) {
          sendJson(res, 429, { error: 'Another wide port scan is already running. Please wait.' }, origin);
          return;
        }
        activeAgentScan = true;
      }
      try {
        const collectAll = ports.length <= 100;
        const batch = await probePortBatch(ip, ports, 220, ports.length > 1024 ? 175 : 260, collectAll);
        const portResults = collectAll
          ? batch.allResults
          : batch.openPorts.map((p) => ({ port: p.port, open: true, latencyMs: p.latencyMs, banner: p.banner }));
        const latencies = batch.openPorts.filter((p) => p.latencyMs !== null).map((p) => p.latencyMs);
        sendJson(
          res,
          200,
          {
            target,
            ip,
            reachable: batch.alive || batch.openPorts.length > 0,
            avgLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
            ports: portResults,
            tls: null,
            http: null,
            totalPortsScanned: ports.length,
            checkedAt: new Date().toISOString(),
          },
          origin
        );
      } finally {
        if (ports.length > 500) {
          activeAgentScan = false;
        }
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/monitor-check') {
      if (activeAgentMonitorSweeps >= 2) {
        sendJson(res, 429, { error: 'Monitor sweep already in progress.' }, origin);
        return;
      }
      const startedAt = Date.now();
      const body = await readJsonBody(req);
      const rawTargets = Array.isArray(body.targets) ? body.targets : null;
      if (!rawTargets || rawTargets.length === 0) {
        sendJson(res, 400, { error: 'Provide a non-empty targets array.' }, origin);
        return;
      }
      activeAgentMonitorSweeps += 1;
      try {
        const targets = rawTargets.slice(0, 64);
        const results = new Array(targets.length);
        let cursor = 0;
        const workers = Array.from({ length: Math.min(12, targets.length) }, async () => {
          while (cursor < targets.length) {
            const idx = cursor;
            cursor += 1;
            const rawItem = targets[idx];
            const item = rawItem && typeof rawItem === 'object' && !Array.isArray(rawItem) ? rawItem : {};
            const id = typeof item.id === 'string' ? item.id.trim().slice(0, 96) : \`t-\${idx}\`;
            const host = typeof item.host === 'string' ? item.host.trim().toLowerCase().slice(0, 253) : '';
            const thresholdRaw = Number(item.degradedThresholdMs);
            const thresholdMs = Number.isFinite(thresholdRaw) && thresholdRaw >= 5 && thresholdRaw <= 10000 ? thresholdRaw : 50;
            const ports = parsePortSpec(item.ports, [22, 53, 80, 443, 8080], 8);
            const allowedPortSet = new Set(ports);
            const httpsSet = new Set(Array.isArray(item.httpsPorts) ? item.httpsPorts.filter((p) => Number.isInteger(p) && allowedPortSet.has(p)) : []);
            const httpSet = new Set(Array.isArray(item.httpPorts) ? item.httpPorts.filter((p) => Number.isInteger(p) && allowedPortSet.has(p) && !httpsSet.has(p)) : []);
            if (!host || host.includes('%')) {
              results[idx] = { id, host, resolvedIp: null, reachable: false, status: 'unknown', latencyMs: null, openPorts: [], closedPorts: [], skippedReason: 'invalid_target', error: 'Invalid host.' };
              continue;
            }
            try {
              let ip = host;
              if (net.isIP(host)) {
                if (net.isIPv6(host) || isMetadataOrUnsafeIp(host)) throw new Error('Target IP is reserved or unsafe.');
              } else {
                if (!HOSTNAME_REGEX.test(host)) throw new Error('Invalid hostname.');
                const addrs = await dns.lookup(host, { all: true, verbatim: true });
                const v4 = addrs && addrs.find((a) => net.isIPv4(a.address) && !isMetadataOrUnsafeIp(a.address));
                if (!v4) throw new Error('Hostname could not be resolved.');
                ip = v4.address;
              }
              const checks = await Promise.all(
                ports.map(async (p) => {
                  if (httpsSet.has(p)) return probeMonitorHttp(ip, host, p, true, 1400);
                  if (httpSet.has(p)) return probeMonitorHttp(ip, host, p, false, 1400);
                  const tcp = await probeMonitorPort(ip, p, 600);
                  return { ...tcp, checkMode: 'tcp', httpStatus: null, error: undefined };
                })
              );
              const openPorts = checks.filter((c) => c.open).map((c) => c.port).sort((a, b) => a - b);
              const closedPorts = checks.filter((c) => !c.open).map((c) => c.port).sort((a, b) => a - b);
              const alive = checks.filter((c) => c.alive && c.latencyMs !== null);
              const reachable = alive.length > 0;
              const latencyMs = reachable ? Math.round(Math.min(...alive.map((c) => c.latencyMs)) * 10) / 10 : null;
              const hasHttpFailure = checks.some((c) => c.open && typeof c.httpStatus === 'number' && c.httpStatus >= 400);
              const status = !reachable ? 'down' : hasHttpFailure || (latencyMs !== null && latencyMs > thresholdMs) ? 'degraded' : 'up';
              const portResults = checks.map((c) => ({ port: c.port, open: c.open, latencyMs: c.open ? c.latencyMs : null, checkMode: c.checkMode, httpStatus: c.httpStatus, error: c.error }));
              results[idx] = { id, host, resolvedIp: ip, reachable, status, latencyMs, openPorts, closedPorts, portResults };
            } catch (err) {
              results[idx] = { id, host, resolvedIp: null, reachable: false, status: 'down', latencyMs: null, openPorts: [], closedPorts: [], skippedReason: 'invalid_target', error: err instanceof Error ? err.message : 'Check failed' };
            }
          }
        });
        await Promise.all(workers);
        sendJson(res, 200, { checkedAt: new Date().toISOString(), localLanScan: true, durationMs: Date.now() - startedAt, source: 'agent', results }, origin);
      } finally {
        activeAgentMonitorSweeps = Math.max(0, activeAgentMonitorSweeps - 1);
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found' }, origin);
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : 'Agent request failed' }, origin);
  }
});

server.listen(PORT, HOST, () => {
  console.log(\`FyxOr NetMap Local LAN Agent listening on http://\${HOST}:\${PORT}\`);
  const ifaces = getLocalInterfaces();
  if (ifaces.length > 0) {
    console.log('Detected LAN subnets:', ifaces.map((i) => \`\${i.name}=\${i.cidr}\`).join(', '));
  }
});
`;
}

export function lanScanToTopology(scan: LanScanResponse): { nodes: NetworkNode[]; links: NetworkLink[] } {
  const now = Date.now();
  const gatewayHost = scan.hosts.find((h) => h.isGateway) ?? scan.hosts[0];
  const nodes: NetworkNode[] = [];
  const links: NetworkLink[] = [];

  const nonGatewayHosts = scan.hosts.filter((h) => h !== gatewayHost);
  const cols = Math.max(2, Math.min(4, Math.ceil(Math.sqrt(Math.max(1, nonGatewayHosts.length)))));

  scan.hosts.forEach((h) => {
    const id = `lan-${h.ip.replace(/\./g, '-')}-${now}`;
    let x = 600;
    let y = 140;

    if (h !== gatewayHost) {
      const idx = nonGatewayHosts.indexOf(h);
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      x = 260 + col * 280;
      y = 320 + row * 180;
    }

    nodes.push({
      id,
      hostname: h.hostname,
      ip: h.ip,
      mac: h.mac,
      vendor: h.vendor,
      subnet: scan.cidr,
      role: h.role,
      os: h.os,
      osVersion: h.osVersion,
      status: 'up',
      latencyMs: h.latencyMs,
      services: h.openPorts.map((p) => ({
        port: p.port,
        protocol: 'tcp',
        service: p.service,
        version: p.banner,
        state: 'open',
        latencyMs: p.latencyMs,
      })),
      notes: `Discovered via ${h.detectionMethod.toUpperCase()}${h.isLocalHost ? ' (This machine)' : ''}`,
      x,
      y,
      lastChecked: new Date().toISOString(),
    });
  });

  if (gatewayHost) {
    const gwNode = nodes.find((n) => n.ip === gatewayHost.ip);
    if (gwNode) {
      nodes.forEach((n, idx) => {
        if (n.id === gwNode.id) return;
        links.push({
          id: `lanl-${idx}-${now}`,
          source: gwNode.id,
          target: n.id,
          type: 'ethernet',
          bandwidth: '1G',
        });
      });
    }
  }

  return { nodes, links };
}
