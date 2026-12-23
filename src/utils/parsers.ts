import type { DeviceRole, NetworkLink, NetworkNode, OsFamily, ServicePort, TopologyMap } from '../types/network';

export interface ParsedImportResult {
  format: 'json' | 'nmap_xml' | 'nmap_text' | 'traceroute' | 'arp' | 'csv';
  nodes: NetworkNode[];
  links: NetworkLink[];
  warnings: string[];
}

export function deriveSubnetFromIp(ip: string): string {
  const parts = ip.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d+$/.test(p))) {
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  return 'External';
}

export function inferRoleFromServices(services: ServicePort[], hostname = ''): DeviceRole {
  const host = hostname.toLowerCase();
  if (host.includes('fw') || host.includes('firewall') || host.includes('pfsense') || host.includes('opnsense')) return 'firewall';
  if (host.includes('gw') || host.includes('rtr') || host.includes('router') || host.includes('edge')) return 'router';
  if (host.includes('sw') || host.includes('switch')) return 'switch';
  if (host.includes('lb') || host.includes('haproxy') || host.includes('envoy')) return 'load_balancer';
  if (host.includes('db') || host.includes('pg') || host.includes('mysql') || host.includes('mongo') || host.includes('redis')) return 'database';
  if (host.includes('nas') || host.includes('san') || host.includes('storage')) return 'storage';
  if (host.includes('ap-') || host.includes('wifi') || host.includes('wlan')) return 'access_point';
  if (/(iphone|ipad|pixel|galaxy|android|oneplus|xiaomi|redmi|poco|moto|motorola|huawei|honor|oppo|vivo|realme|phone|mobile|\bsm-[gsafn]\d)/i.test(host)) {
    return 'phone';
  }
  if (/(macbook|mbp|mba|laptop|notebook|thinkpad|ideapad|yoga|xps|latitude|inspiron|elitebook|probook|pavilion|envy|spectre|zenbook|vivobook|zephyrus|chromebook|surface|framework|matebook|\bgram\b)/i.test(host)) {
    return 'laptop';
  }

  const ports = new Set(services.filter((s) => s.state === 'open').map((s) => s.port));
  if (ports.has(62078) || ports.has(5555)) return 'phone';
  if (ports.has(548) && !ports.has(80) && !ports.has(443)) return 'laptop';
  if (ports.has(179)) return 'router';
  if (ports.has(5432) || ports.has(3306) || ports.has(27017) || ports.has(6379)) return 'database';
  if (ports.has(2049) || ports.has(445)) return 'storage';
  if (ports.has(80) || ports.has(443) || ports.has(8080) || ports.has(22) || ports.has(53)) return 'server';
  return 'workstation';
}

export function inferOsFromString(text: string): OsFamily {
  const lower = text.toLowerCase();
  if (lower.includes('iphone') || lower.includes('ipad') || /\bios\b/.test(lower)) return 'ios';
  if (lower.includes('android') || lower.includes('pixel') || lower.includes('galaxy')) return 'android';
  if (lower.includes('cisco') || lower.includes('ios')) return 'cisco_ios';
  if (lower.includes('junos') || lower.includes('juniper')) return 'junos';
  if (lower.includes('freebsd') || lower.includes('openbsd') || lower.includes('pfsense') || lower.includes('opnsense')) return 'bsd';
  if (lower.includes('windows') || lower.includes('microsoft')) return 'windows';
  if (lower.includes('mac os') || lower.includes('macos') || lower.includes('macbook') || lower.includes('darwin') || lower.includes('apple')) return 'macos';
  if (lower.includes('linux') || lower.includes('ubuntu') || lower.includes('debian') || lower.includes('rhel') || lower.includes('centos')) return 'linux';
  if (lower.includes('embedded') || lower.includes('routeros') || lower.includes('vyos') || lower.includes('ubiquiti')) return 'embedded';
  return 'unknown';
}

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_NODES = 500;
const MAX_IMPORT_LINKS = 2000;

const VALID_ROLES = new Set<DeviceRole>([
  'router',
  'switch',
  'firewall',
  'server',
  'database',
  'load_balancer',
  'workstation',
  'laptop',
  'phone',
  'access_point',
  'storage',
  'cloud_gateway',
  'iot',
]);

const VALID_OS = new Set<OsFamily>([
  'linux',
  'bsd',
  'windows',
  'macos',
  'ios',
  'android',
  'cisco_ios',
  'junos',
  'embedded',
  'unknown',
]);

const VALID_LINK_TYPES = new Set<NetworkLink['type']>(['ethernet', 'fiber', 'trunk', 'tunnel', 'wireless']);

function cleanText(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maxLen) || fallback;
}

function clampCoord(val: unknown, fallback: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(-50000, Math.min(50000, Math.round(num)));
}

export function sanitizeImportedTopology(
  rawNodes: unknown[],
  rawLinks: unknown[]
): { nodes: NetworkNode[]; links: NetworkLink[]; warnings: string[] } {
  const warnings: string[] = [];
  const limitedNodes = rawNodes.slice(0, MAX_IMPORT_NODES);
  if (rawNodes.length > MAX_IMPORT_NODES) {
    warnings.push(`Truncated imported nodes to ${MAX_IMPORT_NODES} entries.`);
  }

  const seenNodeIds = new Set<string>();
  const nodes: NetworkNode[] = [];

  limitedNodes.forEach((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const item = raw as Record<string, unknown>;
    let id = cleanText(item.id, 96, `imp-${idx}-${Date.now()}`);
    if (seenNodeIds.has(id) || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      id = `imp-${idx}-${Date.now()}`;
    }
    seenNodeIds.add(id);

    const ip = cleanText(item.ip, 64, '0.0.0.0');
    const hostname = cleanText(item.hostname, 128, ip);
    const mac = cleanText(item.mac, 32) || undefined;
    const vendor = cleanText(item.vendor, 96) || undefined;
    const subnet = cleanText(item.subnet, 64, deriveSubnetFromIp(ip));
    const roleRaw = cleanText(item.role, 32) as DeviceRole;
    const osRaw = cleanText(item.os, 32) as OsFamily;
    const statusRaw = cleanText(item.status, 16);
    const status: NetworkNode['status'] =
      statusRaw === 'up' || statusRaw === 'degraded' || statusRaw === 'down' ? statusRaw : 'unknown';

    const rawServices = Array.isArray(item.services) ? item.services.slice(0, 256) : [];
    const services: ServicePort[] = [];
    for (const sRaw of rawServices) {
      if (!sRaw || typeof sRaw !== 'object') continue;
      const sObj = sRaw as Record<string, unknown>;
      const port = Number(sObj.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
      const protocol = sObj.protocol === 'udp' ? 'udp' : 'tcp';
      const state = sObj.state === 'closed' || sObj.state === 'filtered' ? sObj.state : 'open';
      const latencyMs =
        typeof sObj.latencyMs === 'number' && Number.isFinite(sObj.latencyMs) && sObj.latencyMs >= 0
          ? Math.round(sObj.latencyMs * 10) / 10
          : undefined;
      const checkMode =
        sObj.checkMode === 'http' || sObj.checkMode === 'https' || sObj.checkMode === 'tcp'
          ? sObj.checkMode
          : undefined;
      const httpStatus =
        typeof sObj.httpStatus === 'number' && Number.isInteger(sObj.httpStatus) && sObj.httpStatus >= 100 && sObj.httpStatus <= 599
          ? sObj.httpStatus
          : undefined;
      const tlsDaysRemaining =
        typeof sObj.tlsDaysRemaining === 'number' &&
        Number.isFinite(sObj.tlsDaysRemaining) &&
        sObj.tlsDaysRemaining >= -3650 &&
        sObj.tlsDaysRemaining <= 36500
          ? Math.trunc(sObj.tlsDaysRemaining)
          : undefined;
      const tlsExpiresAt = cleanText(sObj.tlsExpiresAt, 48) || undefined;
      const tlsIssuer = cleanText(sObj.tlsIssuer, 80) || undefined;
      const tlsSubject = cleanText(sObj.tlsSubject, 80) || undefined;
      const svcLatencyHistory = Array.isArray(sObj.latencyHistory)
        ? sObj.latencyHistory
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
            .slice(-24)
        : undefined;
      const svcUptimeChecks =
        typeof sObj.uptimeChecks === 'number' && Number.isInteger(sObj.uptimeChecks) && sObj.uptimeChecks >= 0
          ? sObj.uptimeChecks
          : undefined;
      const svcUptimeSuccesses =
        typeof sObj.uptimeSuccesses === 'number' &&
        Number.isInteger(sObj.uptimeSuccesses) &&
        sObj.uptimeSuccesses >= 0
          ? Math.min(sObj.uptimeSuccesses, svcUptimeChecks ?? sObj.uptimeSuccesses)
          : undefined;

      services.push({
        port,
        protocol,
        service: cleanText(sObj.service, 48, 'tcp'),
        version: cleanText(sObj.version, 96) || undefined,
        state,
        latencyMs,
        monitored: typeof sObj.monitored === 'boolean' ? sObj.monitored : undefined,
        checkMode,
        httpStatus,
        tlsDaysRemaining,
        tlsExpiresAt,
        tlsIssuer,
        tlsSubject,
        latencyHistory: svcLatencyHistory,
        uptimeChecks: svcUptimeChecks,
        uptimeSuccesses: svcUptimeSuccesses,
        lastChecked: cleanText(sObj.lastChecked, 48) || undefined,
        lastError: cleanText(sObj.lastError, 160) || undefined,
      });
    }

    const latencyMs =
      typeof item.latencyMs === 'number' && Number.isFinite(item.latencyMs) && item.latencyMs >= 0
        ? Math.round(item.latencyMs * 10) / 10
        : undefined;

    const latencyHistory = Array.isArray(item.latencyHistory)
      ? item.latencyHistory
          .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
          .slice(-24)
      : undefined;

    const degradedThresholdMs =
      typeof item.degradedThresholdMs === 'number' &&
      Number.isFinite(item.degradedThresholdMs) &&
      item.degradedThresholdMs >= 5 &&
      item.degradedThresholdMs <= 10000
        ? Math.round(item.degradedThresholdMs)
        : undefined;

    const uptimeChecks =
      typeof item.uptimeChecks === 'number' && Number.isInteger(item.uptimeChecks) && item.uptimeChecks >= 0
        ? item.uptimeChecks
        : undefined;

    const uptimeSuccesses =
      typeof item.uptimeSuccesses === 'number' && Number.isInteger(item.uptimeSuccesses) && item.uptimeSuccesses >= 0
        ? Math.min(item.uptimeSuccesses, uptimeChecks ?? item.uptimeSuccesses)
        : undefined;

    nodes.push({
      id,
      hostname,
      ip,
      mac,
      vendor,
      subnet,
      vlan: cleanText(item.vlan, 32) || undefined,
      role: VALID_ROLES.has(roleRaw) ? roleRaw : inferRoleFromServices(services, hostname),
      os: VALID_OS.has(osRaw) ? osRaw : 'unknown',
      osVersion: cleanText(item.osVersion, 96) || undefined,
      status,
      latencyMs,
      latencyHistory,
      services,
      notes: cleanText(item.notes, 512) || undefined,
      isPublicHost: typeof item.isPublicHost === 'boolean' ? item.isPublicHost : undefined,
      monitorEnabled: typeof item.monitorEnabled === 'boolean' ? item.monitorEnabled : undefined,
      degradedThresholdMs,
      uptimeChecks,
      uptimeSuccesses,
      lastError: cleanText(item.lastError, 160) || undefined,
      x: clampCoord(item.x, 200 + (idx % 5) * 180),
      y: clampCoord(item.y, 160 + Math.floor(idx / 5) * 140),
      lastChecked: cleanText(item.lastChecked, 48) || undefined,
    });
  });

  const links: NetworkLink[] = [];
  const seenLinkIds = new Set<string>();
  for (const rawLink of rawLinks.slice(0, MAX_IMPORT_LINKS)) {
    if (!rawLink || typeof rawLink !== 'object' || Array.isArray(rawLink)) continue;
    const item = rawLink as Record<string, unknown>;
    const source = cleanText(item.source, 96);
    const target = cleanText(item.target, 96);
    if (!source || !target || !seenNodeIds.has(source) || !seenNodeIds.has(target) || source === target) continue;
    let id = cleanText(item.id, 96, `link-${links.length}-${Date.now()}`);
    if (seenLinkIds.has(id) || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      id = `link-${links.length}-${Date.now()}`;
    }
    seenLinkIds.add(id);
    const typeRaw = cleanText(item.type, 24) as NetworkLink['type'];
    const latencyMs =
      typeof item.latencyMs === 'number' && Number.isFinite(item.latencyMs) && item.latencyMs >= 0
        ? Math.round(item.latencyMs * 10) / 10
        : undefined;
    links.push({
      id,
      source,
      target,
      type: VALID_LINK_TYPES.has(typeRaw) ? typeRaw : 'ethernet',
      bandwidth: cleanText(item.bandwidth, 24) || undefined,
      latencyMs,
      label: cleanText(item.label, 48) || undefined,
    });
  }

  return { nodes, links, warnings };
}

export function parseNetworkInput(raw: string): ParsedImportResult {
  if (raw.length > MAX_IMPORT_BYTES) {
    throw new Error('Import input exceeds the 5 MB safety limit.');
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('Paste Nmap XML, Nmap text output, traceroute, ARP table, CSV, or FyxOr NetMap JSON.');
  }

  // 1. JSON Topology
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed = JSON.parse(trimmed) as { nodes?: unknown; links?: unknown };
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.nodes)) {
      const sanitized = sanitizeImportedTopology(
        parsed.nodes,
        Array.isArray(parsed.links) ? parsed.links : []
      );
      if (sanitized.nodes.length === 0) {
        throw new Error('No valid host objects found in JSON "nodes" array.');
      }
      return {
        format: 'json',
        nodes: sanitized.nodes,
        links: sanitized.links,
        warnings: sanitized.warnings,
      };
    }
    throw new Error('JSON must contain a "nodes" array.');
  }

  // 2. Nmap XML
  if (trimmed.startsWith('<') && trimmed.includes('<nmaprun')) {
    return parseNmapXml(trimmed);
  }

  // 3. Traceroute output
  if (/^\s*1\s+/m.test(trimmed) && /\d+\.\d+\s*ms/i.test(trimmed)) {
    return parseTraceroute(trimmed);
  }

  // 4. Nmap normal text output
  if (trimmed.includes('Nmap scan report for')) {
    return parseNmapText(trimmed);
  }

  // 5. ARP output (e.g. ? (192.168.1.1) at aa:bb:cc:dd:ee:ff)
  if (/\(\d+\.\d+\.\d+\.\d+\)\s+at\s+[0-9a-f:]{11,17}/i.test(trimmed)) {
    return parseArpOutput(trimmed);
  }

  // 6. CSV / IP list
  return parseCsvOrIpList(trimmed);
}

function parseNmapXml(xmlText: string): ParsedImportResult {
  if (/<!ENTITY\b/i.test(xmlText)) {
    throw new Error('XML entity declarations are not permitted in imported scan files.');
  }
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('Malformed Nmap XML document.');
  }
  const hostEls = Array.from(doc.querySelectorAll('host')).slice(0, MAX_IMPORT_NODES);
  if (hostEls.length === 0) {
    throw new Error('No <host> entries found in Nmap XML.');
  }

  const nodes: NetworkNode[] = [];
  const links: NetworkLink[] = [];
  const warnings: string[] = [];

  hostEls.forEach((hostEl, idx) => {
    const statusAttr = hostEl.querySelector('status')?.getAttribute('state') ?? 'up';
    const ipv4 = hostEl.querySelector('address[addrtype="ipv4"]')?.getAttribute('addr') ?? '';
    const ipv6 = hostEl.querySelector('address[addrtype="ipv6"]')?.getAttribute('addr') ?? '';
    const macEl = hostEl.querySelector('address[addrtype="mac"]');
    const mac = macEl?.getAttribute('addr') ?? undefined;
    const vendor = macEl?.getAttribute('vendor') ?? undefined;
    const ip = ipv4 || ipv6;
    if (!ip) return;

    const hostname =
      hostEl.querySelector('hostnames hostname')?.getAttribute('name') ??
      `host-${ip.replace(/[.:]/g, '-')}`;

    const services: ServicePort[] = Array.from(hostEl.querySelectorAll('ports port')).map((portEl) => {
      const port = Number(portEl.getAttribute('portid') || 0);
      const protocol = portEl.getAttribute('protocol') === 'udp' ? 'udp' : 'tcp';
      const stateRaw = portEl.querySelector('state')?.getAttribute('state') ?? 'open';
      const state = stateRaw === 'open' ? 'open' : stateRaw === 'filtered' ? 'filtered' : 'closed';
      const serviceEl = portEl.querySelector('service');
      const service = serviceEl?.getAttribute('name') ?? 'unknown';
      const product = serviceEl?.getAttribute('product') ?? '';
      const versionNum = serviceEl?.getAttribute('version') ?? '';
      const version = [product, versionNum].filter(Boolean).join(' ') || undefined;
      return { port, protocol, service, version, state };
    });

    const osName = hostEl.querySelector('os osmatch')?.getAttribute('name') ?? '';
    const os = inferOsFromString(osName);
    const role = inferRoleFromServices(services, hostname);

    nodes.push({
      id: `nmap-${idx}-${Date.now()}`,
      hostname,
      ip,
      mac,
      vendor,
      subnet: deriveSubnetFromIp(ip),
      role,
      os,
      osVersion: osName || undefined,
      status: statusAttr === 'down' ? 'down' : 'up',
      services,
      x: 200 + (idx % 5) * 180,
      y: 160 + Math.floor(idx / 5) * 140,
    });
  });

  // Connect hosts in same subnet to first router/gateway or switch found, or star hub
  linkBySubnetHeuristic(nodes, links);

  return { format: 'nmap_xml', nodes, links, warnings };
}

function parseNmapText(text: string): ParsedImportResult {
  const blocks = text.split(/Nmap scan report for\s+/i).slice(1);
  if (blocks.length === 0) {
    throw new Error('Could not find Nmap scan report sections.');
  }

  const nodes: NetworkNode[] = [];
  const links: NetworkLink[] = [];

  blocks.forEach((block, idx) => {
    const lines = block.split(/\r?\n/);
    const header = lines[0]?.trim() ?? '';
    const parenMatch = header.match(/^([^\s]+)\s+\(([^)]+)\)/);
    const hostname = parenMatch ? parenMatch[1] : header;
    const ip = parenMatch ? parenMatch[2] : header.match(/\d+\.\d+\.\d+\.\d+/)?.[0] ?? header;

    const services: ServicePort[] = [];
    let osVersion: string | undefined;
    let mac: string | undefined;
    let vendor: string | undefined;
    let latencyMs: number | undefined;

    for (const line of lines.slice(1)) {
      const latMatch = line.match(/Host is up\s*\(([0-9.]+)s latency\)/i);
      if (latMatch) {
        latencyMs = Math.round(Number(latMatch[1]) * 10000) / 10;
      }
      const portMatch = line.match(/^(\d+)\/(tcp|udp)\s+(open|filtered|closed)\s+([^\s]+)(?:\s+(.*))?$/i);
      if (portMatch) {
        services.push({
          port: Number(portMatch[1]),
          protocol: portMatch[2].toLowerCase() === 'udp' ? 'udp' : 'tcp',
          service: portMatch[4],
          version: portMatch[5]?.trim() || undefined,
          state: portMatch[3].toLowerCase() as 'open' | 'filtered' | 'closed',
        });
      }
      const macMatch = line.match(/^MAC Address:\s*([0-9A-Fa-f:]+)(?:\s+\(([^)]+)\))?/);
      if (macMatch) {
        mac = macMatch[1];
        vendor = macMatch[2];
      }
      const osMatch = line.match(/^OS details:\s*(.+)$/i) || line.match(/^Running:\s*(.+)$/i);
      if (osMatch) {
        osVersion = osMatch[1].trim();
      }
    }

    const os = inferOsFromString(osVersion ?? '');
    const role = inferRoleFromServices(services, hostname);

    nodes.push({
      id: `nmtxt-${idx}-${Date.now()}`,
      hostname,
      ip,
      mac,
      vendor,
      subnet: deriveSubnetFromIp(ip),
      role,
      os,
      osVersion,
      status: 'up',
      latencyMs,
      services,
      x: 200 + (idx % 5) * 180,
      y: 160 + Math.floor(idx / 5) * 140,
    });
  });

  linkBySubnetHeuristic(nodes, links);
  return { format: 'nmap_text', nodes, links, warnings: [] };
}

function parseTraceroute(text: string): ParsedImportResult {
  const lines = text.split(/\r?\n/);
  const nodes: NetworkNode[] = [];
  const links: NetworkLink[] = [];
  const warnings: string[] = [];

  let prevNodeId: string | null = null;
  let hopIndex = 0;

  for (const line of lines) {
    const hopMatch = line.match(/^\s*(\d+)\s+(.+)$/);
    if (!hopMatch) continue;
    const hopNum = Number(hopMatch[1]);
    const rest = hopMatch[2].trim();

    if (rest.startsWith('* * *')) {
      warnings.push(`Hop ${hopNum} timed out (* * *) and was skipped.`);
      continue;
    }

    const hostIpMatch = rest.match(/([^\s()]+)\s+\((\d+\.\d+\.\d+\.\d+)\)/);
    const bareIpMatch = rest.match(/(\d+\.\d+\.\d+\.\d+)/);
    const ip = hostIpMatch?.[2] ?? bareIpMatch?.[1];
    if (!ip) continue;

    const hostname = hostIpMatch?.[1] ?? `hop-${hopNum}-${ip}`;
    const rttMatches = Array.from(rest.matchAll(/([0-9.]+)\s*ms/gi)).map((m) => Number(m[1]));
    const avgRtt =
      rttMatches.length > 0
        ? Math.round((rttMatches.reduce((a, b) => a + b, 0) / rttMatches.length) * 10) / 10
        : undefined;

    const id = `tr-${hopNum}-${Date.now()}-${hopIndex}`;
    const isLast = hopNum === lines.filter((l) => /^\s*\d+\s+/.test(l)).length;
    nodes.push({
      id,
      hostname,
      ip,
      subnet: deriveSubnetFromIp(ip),
      role: isLast ? 'server' : hopNum === 1 ? 'firewall' : 'router',
      os: hopNum === 1 ? 'bsd' : 'cisco_ios',
      status: 'up',
      latencyMs: avgRtt,
      services: [],
      x: 160 + hopIndex * 180,
      y: 340 + (hopIndex % 2 === 0 ? -35 : 35),
    });

    if (prevNodeId) {
      links.push({
        id: `trl-${hopNum}-${Date.now()}`,
        source: prevNodeId,
        target: id,
        type: 'fiber',
        latencyMs: avgRtt,
        label: `hop ${hopNum}`,
      });
    }
    prevNodeId = id;
    hopIndex++;
  }

  if (nodes.length === 0) {
    throw new Error('No traceroute hops with IPv4 addresses could be parsed.');
  }
  return { format: 'traceroute', nodes, links, warnings };
}

function parseArpOutput(text: string): ParsedImportResult {
  const lines = text.split(/\r?\n/);
  const nodes: NetworkNode[] = [];
  const links: NetworkLink[] = [];

  lines.forEach((line, idx) => {
    const match = line.match(/^([^\s]+)\s+\((\d+\.\d+\.\d+\.\d+)\)\s+at\s+([0-9a-f:]+)/i);
    if (!match) return;
    const rawHost = match[1] === '?' ? `host-${match[2].split('.').pop()}` : match[1];
    const ip = match[2];
    const mac = match[3];
    nodes.push({
      id: `arp-${idx}-${Date.now()}`,
      hostname: rawHost,
      ip,
      mac,
      subnet: deriveSubnetFromIp(ip),
      role: ip.endsWith('.1') ? 'router' : 'workstation',
      os: 'unknown',
      status: 'up',
      services: [],
      x: 200 + (idx % 5) * 170,
      y: 180 + Math.floor(idx / 5) * 130,
    });
  });

  if (nodes.length === 0) {
    throw new Error('No ARP entries matched.');
  }
  linkBySubnetHeuristic(nodes, links);
  return { format: 'arp', nodes, links, warnings: [] };
}

function parseCsvOrIpList(text: string): ParsedImportResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const nodes: NetworkNode[] = [];
  const links: NetworkLink[] = [];

  lines.forEach((line, idx) => {
    if (idx === 0 && line.toLowerCase().includes('hostname') && line.toLowerCase().includes('ip')) {
      return;
    }
    const parts = line.split(',').map((s) => s.trim());
    const ipCandidate = parts.find((p) => /^\d+\.\d+\.\d+\.\d+$/.test(p));
    if (!ipCandidate) return;

    const hostname = parts[0] && parts[0] !== ipCandidate ? parts[0] : `host-${ipCandidate}`;
    const roleRaw = (parts[2] ?? '').toLowerCase() as DeviceRole;
    const validRoles: DeviceRole[] = ['router', 'switch', 'firewall', 'server', 'database', 'load_balancer', 'workstation', 'laptop', 'phone', 'access_point', 'storage', 'cloud_gateway', 'iot'];
    const role: DeviceRole = validRoles.includes(roleRaw) ? roleRaw : ipCandidate.endsWith('.1') ? 'router' : 'server';
    const os = parts[3] ? inferOsFromString(parts[3]) : 'unknown';

    nodes.push({
      id: `csv-${idx}-${Date.now()}`,
      hostname,
      ip: ipCandidate,
      subnet: parts[4] || deriveSubnetFromIp(ipCandidate),
      role,
      os,
      status: 'up',
      services: [],
      x: 200 + (idx % 5) * 170,
      y: 180 + Math.floor(idx / 5) * 130,
    });
  });

  if (nodes.length === 0) {
    throw new Error('No valid IPv4 addresses or host records found.');
  }
  linkBySubnetHeuristic(nodes, links);
  return { format: 'csv', nodes, links, warnings: [] };
}

function linkBySubnetHeuristic(nodes: NetworkNode[], links: NetworkLink[]) {
  if (nodes.length < 2) return;
  const gateway =
    nodes.find((n) => n.role === 'firewall' || n.role === 'router' || n.ip.endsWith('.1')) ?? nodes[0];

  for (const node of nodes) {
    if (node.id === gateway.id) continue;
    links.push({
      id: `auto-${gateway.id}-${node.id}`,
      source: gateway.id,
      target: node.id,
      type: 'ethernet',
    });
  }
}

export function exportTopologyAsSvg(map: TopologyMap, isDark: boolean): string {
  const nodes = map.nodes;
  if (nodes.length === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400"><rect width="100%" height="100%" fill="#0f172a"/><text x="400" y="200" text-anchor="middle" fill="#94a3b8" font-family="sans-serif">Empty Topology</text></svg>`;
  }

  const safeCoord = (val: unknown) => {
    const num = typeof val === 'number' ? val : Number(val);
    return Number.isFinite(num) ? Math.round(num) : 0;
  };

  const xs = nodes.map((n) => safeCoord(n.x));
  const ys = nodes.map((n) => safeCoord(n.y));
  const minX = Math.min(...xs) - 140;
  const maxX = Math.max(...xs) + 140;
  const minY = Math.min(...ys) - 110;
  const maxY = Math.max(...ys) + 110;
  const width = Math.max(800, maxX - minX);
  const height = Math.max(500, maxY - minY);

  const bg = isDark ? '#000000' : '#f8fafc';
  const cardBg = isDark ? '#0a0a0f' : '#ffffff';
  const stroke = isDark ? '#27272a' : '#cbd5e1';
  const textPrimary = isDark ? '#fafafa' : '#0f172a';
  const textMuted = isDark ? '#a1a1aa' : '#475569';

  const roleAccentMap: Record<string, string> = {
    cloud_gateway: '#22d3ee',
    firewall: '#fb7185',
    router: '#fbbf24',
    switch: '#38bdf8',
    load_balancer: '#a78bfa',
    server: '#34d399',
    database: '#818cf8',
    storage: '#2dd4bf',
    access_point: '#fb923c',
    workstation: '#a3e635',
    laptop: '#facc15',
    phone: '#f472b6',
    iot: '#e879f9',
  };

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const linkSvg = map.links
    .map((l) => {
      const s = nodeMap.get(l.source);
      const t = nodeMap.get(l.target);
      if (!s || !t) return '';
      const sx = safeCoord(s.x);
      const sy = safeCoord(s.y);
      const tx = safeCoord(t.x);
      const ty = safeCoord(t.y);
      const dash = l.type === 'wireless' || l.type === 'tunnel' ? 'stroke-dasharray="6 4"' : '';
      const linkStroke =
        l.type === 'fiber'
          ? '#22d3ee'
          : l.type === 'trunk'
            ? '#fbbf24'
            : l.type === 'tunnel'
              ? '#a78bfa'
              : l.type === 'wireless'
                ? '#34d399'
                : stroke;
      return `<line x1="${sx}" y1="${sy}" x2="${tx}" y2="${ty}" stroke="${linkStroke}" stroke-width="2" ${dash} />`;
    })
    .join('\n');

  const nodeSvg = nodes
    .map((n) => {
      const nx = safeCoord(n.x);
      const ny = safeCoord(n.y);
      const statusColor =
        n.status === 'up' ? '#16a34a' : n.status === 'degraded' ? '#d97706' : n.status === 'down' ? '#dc2626' : '#64748b';
      const chipAccent = roleAccentMap[n.role] ?? stroke;
      return `
      <g transform="translate(${nx}, ${ny})">
        <rect x="-70" y="-28" width="140" height="56" rx="8" fill="${cardBg}" stroke="${chipAccent}" stroke-opacity="0.55" stroke-width="1.5" />
        <rect x="-60" y="-14" width="8" height="28" rx="2" fill="${chipAccent}" />
        <circle cx="56" cy="-14" r="3.5" fill="${statusColor}" />
        <text x="-44" y="-6" fill="${textPrimary}" font-size="11" font-weight="600" font-family="sans-serif">${escapeXml(String(n.hostname ?? '').slice(0, 15))}</text>
        <text x="-44" y="13" fill="${textMuted}" font-size="10" font-family="monospace">${escapeXml(String(n.ip ?? ''))}</text>
      </g>`;
    })
    .join('\n');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${width} ${height}" width="${width}" height="${height}">
  <rect x="${minX}" y="${minY}" width="${width}" height="${height}" fill="${bg}" />
  ${linkSvg}
  ${nodeSvg}
</svg>`;
}

export function exportTopologyAsMarkdown(map: TopologyMap): string {
  const escMdCell = (val: string) =>
    val
      .replace(/[\r\n]+/g, ' ')
      .replace(/\|/g, '\\|')
      .replace(/`/g, '\\`')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const lines = [
    `# ${escMdCell(map.name)}`,
    '',
    escMdCell(map.description),
    '',
    `Hosts: ${map.nodes.length} · Links: ${map.links.length}`,
    '',
    '## Host Inventory',
    '',
    '| Hostname | IP Address | Role | OS | Status | Open Ports |',
    '| --- | --- | --- | --- | --- | --- |',
    ...map.nodes.map((n) => {
      const ports = n.services
        .filter((s) => s.state === 'open')
        .map((s) => `${s.port}/${s.protocol} (${escMdCell(s.service)})`)
        .join(', ') || '—';
      return `| ${escMdCell(n.hostname)} | \`${escMdCell(n.ip)}\` | ${escMdCell(n.role)} | ${escMdCell(n.osVersion || n.os)} | ${escMdCell(n.status.toUpperCase())} | ${ports} |`;
    }),
  ];
  return lines.join('\n');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
