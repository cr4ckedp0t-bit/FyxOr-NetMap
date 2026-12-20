import { execFile, spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type LiveCaptureFilterPreset =
  | 'all'
  | 'tcp'
  | 'udp'
  | 'dns'
  | 'http_https'
  | 'ssh'
  | 'icmp_arp'
  | 'snmp';

export interface LiveCaptureCapability {
  available: boolean;
  binary: string | null;
  canCapture: boolean;
  reason?: string;
  interfaces: Array<{ name: string; address: string; cidr: string }>;
}

export interface SerializedLivePacket {
  id: number;
  timestampMs: number;
  relativeTimeSec: number;
  interfaceName: string;
  sourceIp: string;
  destinationIp: string;
  sourceHost: string;
  destinationHost: string;
  sourceMac: string;
  destinationMac: string;
  sourcePort: number | null;
  destinationPort: number | null;
  protocol:
    | 'TCP'
    | 'UDP'
    | 'TLSv1.3'
    | 'HTTP'
    | 'DNS'
    | 'SSH'
    | 'ARP'
    | 'ICMP'
    | 'PostgreSQL'
    | 'SNMP'
    | 'BGP'
    | 'SMB';
  transport: 'TCP' | 'UDP' | 'ICMP' | 'ARP';
  length: number;
  info: string;
  tcpFlags?: string[];
  ttl: number;
  anomaly?: 'retransmission' | 'port_scan' | 'rst_rejected' | 'dns_nxdomain' | 'http_error';
  streamKey: string;
  payloadPreview: string;
  rawBytesHex: string;
  layers: Array<{
    id: string;
    name: string;
    summary: string;
    offsetStart: number;
    offsetEnd: number;
    fields: Array<{ label: string; value: string; offsetStart: number; offsetEnd: number }>;
  }>;
}

const VALID_PRESET_BPF: Record<LiveCaptureFilterPreset, string[]> = {
  all: [],
  tcp: ['tcp'],
  udp: ['udp'],
  dns: ['udp', 'port', '53', 'or', 'tcp', 'port', '53'],
  http_https: ['tcp', 'port', '80', 'or', 'tcp', 'port', '443', 'or', 'tcp', 'port', '8080', 'or', 'tcp', 'port', '8443'],
  ssh: ['tcp', 'port', '22'],
  icmp_arp: ['icmp', 'or', 'arp'],
  snmp: ['udp', 'port', '161', 'or', 'udp', 'port', '162'],
};

const TCPDUMP_CANDIDATES = ['/usr/bin/tcpdump', '/usr/sbin/tcpdump', '/sbin/tcpdump', 'tcpdump'];

let cachedBinary: string | null | undefined;
let activeStreams = 0;
const MAX_CONCURRENT_STREAMS = 2;
let cachedCapability: { value: LiveCaptureCapability; expiresAt: number } | null = null;
let capabilityInFlight: Promise<LiveCaptureCapability> | null = null;

export function getHostCaptureInterfaces(): Array<{ name: string; address: string; cidr: string }> {
  const ifaces = os.networkInterfaces();
  const out: Array<{ name: string; address: string; cidr: string }> = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.family !== 'IPv4' || info.internal) continue;
      out.push({
        name,
        address: info.address,
        cidr: info.cidr ?? `${info.address}/24`,
      });
    }
  }
  return out;
}

export async function findTcpdumpBinary(): Promise<string | null> {
  if (cachedBinary !== undefined) return cachedBinary;
  for (const bin of TCPDUMP_CANDIDATES) {
    try {
      await execFileAsync(bin, ['--version'], { timeout: 1500 });
      cachedBinary = bin;
      return bin;
    } catch {
      // Try next candidate
    }
  }
  cachedBinary = null;
  return null;
}

export async function probeLiveCaptureCapability(forceRefresh = false): Promise<LiveCaptureCapability> {
  if (!forceRefresh && cachedCapability && Date.now() < cachedCapability.expiresAt) {
    return cachedCapability.value;
  }
  if (capabilityInFlight) {
    return capabilityInFlight;
  }
  capabilityInFlight = runLiveCaptureCapabilityProbe()
    .then((result) => {
      cachedCapability = { value: result, expiresAt: Date.now() + 5000 };
      return result;
    })
    .finally(() => {
      capabilityInFlight = null;
    });
  return capabilityInFlight;
}

async function runLiveCaptureCapabilityProbe(): Promise<LiveCaptureCapability> {
  const interfaces = getHostCaptureInterfaces();
  const binary = await findTcpdumpBinary();
  if (!binary) {
    return {
      available: false,
      binary: null,
      canCapture: false,
      reason: 'tcpdump is not installed on this host (install with: sudo apt-get install -y tcpdump).',
      interfaces,
    };
  }

  // Quick non-blocking permission probe (-D lists capture interfaces; -c 1 with short timeout or getcap check)
  try {
    const testIface = interfaces[0]?.name ?? 'any';
    await new Promise<void>((resolve, reject) => {
      const child = spawn(binary, ['-i', testIface, '-n', '-c', '1', '-s', '64'], {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      let settled = false;
      const done = (ok: boolean, msg?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        if (ok) resolve();
        else reject(new Error(msg || 'Permission denied'));
      };
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        if (/listening on/i.test(stderr)) {
          done(true);
        } else if (/permission|operation not permitted|can't open|you don't have permission/i.test(stderr)) {
          done(false, stderr.trim());
        }
      });
      child.on('error', (err) => done(false, err.message));
      child.on('exit', (code) => {
        if (code === 0 || /listening on/i.test(stderr)) done(true);
        else done(false, stderr.trim() || `tcpdump exited with code ${code}`);
      });
      const timer = setTimeout(() => {
        // Still running without permission error means capture opened cleanly
        done(!/permission|operation not permitted/i.test(stderr), stderr.trim());
      }, 450);
    });

    return {
      available: true,
      binary,
      canCapture: true,
      interfaces,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : '';
    const needsCap = /permission|operation not permitted/i.test(raw);
    return {
      available: true,
      binary,
      canCapture: false,
      reason: needsCap
        ? `tcpdump found (${binary}), but lacks capture capability. Run: sudo setcap cap_net_raw,cap_net_admin=eip ${binary} (and if using systemd, add AmbientCapabilities=CAP_NET_RAW CAP_NET_ADMIN to fyxor-netmap.service).`
        : raw || 'Live capture unavailable on this host.',
      interfaces,
    };
  }
}

export function validateCaptureInterface(rawIface: string | undefined): string | null {
  const clean = (rawIface || '').trim();
  if (!clean || clean === 'any') return 'any';
  if (!/^[a-zA-Z0-9_.:-]{1,32}$/.test(clean) || clean.startsWith('-')) return null;
  const known = Object.keys(os.networkInterfaces());
  return known.includes(clean) ? clean : null;
}

export function validateCapturePreset(rawPreset: string | undefined): LiveCaptureFilterPreset {
  if (rawPreset && Object.prototype.hasOwnProperty.call(VALID_PRESET_BPF, rawPreset)) {
    return rawPreset as LiveCaptureFilterPreset;
  }
  return 'all';
}

export function buildSafeBpfTokens(
  preset: LiveCaptureFilterPreset,
  hostFilter?: string,
  portFilter?: number
): string[] {
  const clauses: string[][] = [];
  const presetTokens = VALID_PRESET_BPF[preset];
  if (presetTokens.length > 0) {
    clauses.push(['(', ...presetTokens, ')']);
  }

  const cleanHost = (hostFilter || '').trim();
  if (cleanHost) {
    if (net.isIPv4(cleanHost)) {
      clauses.push(['host', cleanHost]);
    }
  }

  if (
    typeof portFilter === 'number' &&
    Number.isInteger(portFilter) &&
    portFilter >= 1 &&
    portFilter <= 65535
  ) {
    clauses.push(['port', String(portFilter)]);
  }

  if (clauses.length === 0) return [];
  const tokens: string[] = [];
  clauses.forEach((clause, idx) => {
    if (idx > 0) tokens.push('and');
    tokens.push(...clause);
  });
  return tokens;
}

function inferAppProtocol(
  transport: 'TCP' | 'UDP' | 'ICMP' | 'ARP',
  srcPort: number | null,
  dstPort: number | null
): SerializedLivePacket['protocol'] {
  if (transport === 'ARP') return 'ARP';
  if (transport === 'ICMP') return 'ICMP';
  const ports = [srcPort, dstPort].filter((p): p is number => p !== null);
  if (ports.includes(53) || ports.includes(5353)) return 'DNS';
  if (ports.includes(443) || ports.includes(8443)) return 'TLSv1.3';
  if (ports.includes(80) || ports.includes(8080) || ports.includes(8000) || ports.includes(3000)) return 'HTTP';
  if (ports.includes(22)) return 'SSH';
  if (ports.includes(5432)) return 'PostgreSQL';
  if (ports.includes(161) || ports.includes(162)) return 'SNMP';
  if (ports.includes(179)) return 'BGP';
  if (ports.includes(445) || ports.includes(139)) return 'SMB';
  return transport;
}

function parseEndpoint(token: string): { ip: string; port: number | null } {
  const clean = token.replace(/:$/, '').trim();
  // IPv4 with port: 192.168.1.10.443
  const ipv4Port = clean.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})\.(\d{1,5})$/);
  if (ipv4Port) {
    return { ip: ipv4Port[1], port: Number(ipv4Port[2]) };
  }
  if (net.isIPv4(clean)) {
    return { ip: clean, port: null };
  }
  // IPv6 with port: fe80::1.5353
  const ipv6Port = clean.match(/^([0-9a-fA-F:]+)\.(\d{1,5})$/);
  if (ipv6Port && net.isIPv6(ipv6Port[1])) {
    return { ip: ipv6Port[1], port: Number(ipv6Port[2]) };
  }
  return { ip: clean, port: null };
}

function parseTcpFlags(flagStr: string): string[] {
  const out: string[] = [];
  if (flagStr.includes('S')) out.push('SYN');
  if (flagStr.includes('.')) out.push('ACK');
  if (flagStr.includes('P')) out.push('PSH');
  if (flagStr.includes('F')) out.push('FIN');
  if (flagStr.includes('R')) out.push('RST');
  if (flagStr.includes('U')) out.push('URG');
  return out;
}

function parseTcpdumpPacketBlock(
  headerLines: string[],
  hexBytes: number[],
  seqId: number,
  startedAtMs: number,
  ifaceName: string
): SerializedLivePacket | null {
  if (headerLines.length === 0) return null;
  const joined = headerLines.join(' ').replace(/\s+/g, ' ').trim();

  // Extract timestamp (epoch.micros from -tt)
  const tsMatch = joined.match(/^(\d+)\.(\d+)\s+(.*)$/);
  const timestampMs = tsMatch
    ? Number(tsMatch[1]) * 1000 + Math.floor(Number(tsMatch[2].slice(0, 3)))
    : Date.now();
  const rest = tsMatch ? tsMatch[3] : joined;

  // MAC addresses (from -e): aa:bb:cc:dd:ee:ff > 11:22:33:44:55:66
  const macMatch = rest.match(/([0-9a-f]{2}(?::[0-9a-f]{2}){5})\s*>\s*([0-9a-f]{2}(?::[0-9a-f]{2}){5})/i);
  const sourceMac = macMatch ? macMatch[1].toUpperCase() : '00:00:00:00:00:00';
  const destinationMac = macMatch ? macMatch[2].toUpperCase() : 'FF:FF:FF:FF:FF:FF';

  const lenMatch = rest.match(/length\s+(\d+)/i);
  const length = lenMatch ? Number(lenMatch[1]) : Math.max(hexBytes.length, 60);
  const ttlMatch = rest.match(/ttl\s+(\d+)/i);
  const ttl = ttlMatch ? Number(ttlMatch[1]) : 64;

  const cleanCtrl = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim();
  let transport: 'TCP' | 'UDP' | 'ICMP' | 'ARP' = 'TCP';
  let sourceIp = '0.0.0.0';
  let destinationIp = '0.0.0.0';
  let sourcePort: number | null = null;
  let destinationPort: number | null = null;
  let tcpFlags: string[] | undefined;
  let info = cleanCtrl(rest.slice(0, 140));
  let anomaly: SerializedLivePacket['anomaly'];

  if (/\bARP,\b/i.test(rest) || /\bethertype\s+ARP\b/i.test(rest)) {
    transport = 'ARP';
    const whoHas = rest.match(/Request who-has\s+([^\s,]+)(?:\s+\([^)]+\))?\s+tell\s+([^\s,]+)/i);
    const reply = rest.match(/Reply\s+([^\s,]+)\s+is-at\s+([^\s,]+)/i);
    if (whoHas) {
      sourceIp = whoHas[2];
      destinationIp = whoHas[1];
      info = `Who has ${whoHas[1]}? Tell ${whoHas[2]}`;
    } else if (reply) {
      sourceIp = reply[1];
      destinationIp = 'Broadcast';
      info = `${reply[1]} is at ${reply[2]}`;
    } else {
      info = rest.replace(/^.*?ARP,?\s*/i, 'ARP ').slice(0, 120);
    }
  } else {
    const flowMatch = rest.match(
      /(\d{1,3}(?:\.\d{1,3}){3}(?:\.\d{1,5})?|[0-9a-fA-F:]{4,}(?:\.\d{1,5})?)\s*>\s*(\d{1,3}(?:\.\d{1,3}){3}(?:\.\d{1,5})?|[0-9a-fA-F:]{4,}(?:\.\d{1,5})?):\s*(.*)$/
    );
    if (flowMatch) {
      const src = parseEndpoint(flowMatch[1]);
      const dst = parseEndpoint(flowMatch[2]);
      sourceIp = src.ip;
      sourcePort = src.port;
      destinationIp = dst.ip;
      destinationPort = dst.port;
      const tail = flowMatch[3].trim();

      if (/\bICMP/i.test(tail) || /\bproto ICMP\b/i.test(rest)) {
        transport = 'ICMP';
        info = tail.slice(0, 120) || 'ICMP packet';
      } else if (/\bUDP\b/i.test(tail) || /\bproto UDP\b/i.test(rest)) {
        transport = 'UDP';
        info = tail.slice(0, 120) || `UDP ${sourcePort ?? ''} → ${destinationPort ?? ''}`;
        if (/NXDomain/i.test(tail)) anomaly = 'dns_nxdomain';
      } else {
        transport = 'TCP';
        const fMatch = tail.match(/Flags\s+\[([^\]]+)\]/i);
        if (fMatch) {
          tcpFlags = parseTcpFlags(fMatch[1]);
          if (tcpFlags.includes('RST')) anomaly = 'rst_rejected';
        }
        info = tail.slice(0, 120) || `TCP ${sourcePort ?? ''} → ${destinationPort ?? ''}`;
      }
    } else {
      return null;
    }
  }

  const protocol = inferAppProtocol(transport, sourcePort, destinationPort);
  const sortedEndpoints = [
    `${sourceIp}:${sourcePort ?? 0}`,
    `${destinationIp}:${destinationPort ?? 0}`,
  ].sort();
  const streamKey = `${transport.toLowerCase()}-${sortedEndpoints[0]}-${sortedEndpoints[1]}`;

  const rawBuf = Buffer.from(hexBytes.slice(0, 256));
  const printablePayload = rawBuf
    .toString('latin1')
    .replace(/[^\x20-\x7e]/g, '.')
    .replace(/\.{4,}/g, ' ... ')
    .slice(0, 160);

  const l2End = Math.min(14, rawBuf.length);
  const l3End = Math.min(34, rawBuf.length);
  const l4End = Math.min(transport === 'TCP' ? 54 : 42, rawBuf.length);

  const layers: SerializedLivePacket['layers'] = [
    {
      id: 'l1-frame',
      name: `Frame ${seqId} (${length} bytes on wire, live NIC ${ifaceName})`,
      summary: `Live capture on ${ifaceName}, ${rawBuf.length} bytes sampled`,
      offsetStart: 0,
      offsetEnd: rawBuf.length,
      fields: [
        { label: 'Interface', value: ifaceName, offsetStart: 0, offsetEnd: Math.min(4, rawBuf.length) },
        { label: 'Frame Length', value: `${length} bytes`, offsetStart: 0, offsetEnd: rawBuf.length },
      ],
    },
    {
      id: 'l2-eth',
      name: 'Ethernet II',
      summary: `Src: ${sourceMac}, Dst: ${destinationMac}`,
      offsetStart: 0,
      offsetEnd: l2End,
      fields: [
        { label: 'Destination MAC', value: destinationMac, offsetStart: 0, offsetEnd: Math.min(6, l2End) },
        { label: 'Source MAC', value: sourceMac, offsetStart: Math.min(6, l2End), offsetEnd: Math.min(12, l2End) },
      ],
    },
    {
      id: transport === 'ARP' ? 'l3-arp' : 'l3-ip',
      name: transport === 'ARP' ? 'Address Resolution Protocol (ARP)' : 'Internet Protocol',
      summary: `Src: ${sourceIp}, Dst: ${destinationIp}${transport !== 'ARP' ? `, TTL: ${ttl}` : ''}`,
      offsetStart: l2End,
      offsetEnd: l3End,
      fields: [
        { label: 'Source Address', value: sourceIp, offsetStart: l2End, offsetEnd: Math.min(l2End + 10, l3End) },
        { label: 'Destination Address', value: destinationIp, offsetStart: Math.min(l2End + 10, l3End), offsetEnd: l3End },
        { label: 'Time to Live', value: String(ttl), offsetStart: l2End, offsetEnd: l3End },
      ],
    },
  ];

  if (transport === 'TCP' || transport === 'UDP' || transport === 'ICMP') {
    layers.push({
      id: transport === 'TCP' ? 'l4-tcp' : transport === 'UDP' ? 'l4-udp' : 'l4-icmp',
      name:
        transport === 'TCP'
          ? 'Transmission Control Protocol'
          : transport === 'UDP'
            ? 'User Datagram Protocol'
            : 'Internet Control Message Protocol',
      summary:
        sourcePort !== null && destinationPort !== null
          ? `Src Port: ${sourcePort}, Dst Port: ${destinationPort}${tcpFlags?.length ? ` [${tcpFlags.join(', ')}]` : ''}`
          : info.slice(0, 72),
      offsetStart: l3End,
      offsetEnd: l4End,
      fields: [
        ...(sourcePort !== null
          ? [{ label: 'Source Port', value: String(sourcePort), offsetStart: l3End, offsetEnd: Math.min(l3End + 2, l4End) }]
          : []),
        ...(destinationPort !== null
          ? [{ label: 'Destination Port', value: String(destinationPort), offsetStart: Math.min(l3End + 2, l4End), offsetEnd: Math.min(l3End + 4, l4End) }]
          : []),
        ...(tcpFlags?.length
          ? [{ label: 'TCP Flags', value: tcpFlags.join(', '), offsetStart: l3End, offsetEnd: l4End }]
          : []),
      ],
    });
  }

  if (rawBuf.length > l4End) {
    layers.push({
      id: 'l7-app',
      name: `${protocol} Payload`,
      summary: info.slice(0, 96),
      offsetStart: l4End,
      offsetEnd: rawBuf.length,
      fields: [
        { label: 'Summary', value: info, offsetStart: l4End, offsetEnd: rawBuf.length },
      ],
    });
  }

  return {
    id: seqId,
    timestampMs,
    relativeTimeSec: Math.max(0, Math.round(((timestampMs - startedAtMs) / 1000) * 1000) / 1000),
    interfaceName: ifaceName,
    sourceIp,
    destinationIp,
    sourceHost: sourceIp,
    destinationHost: destinationIp,
    sourceMac,
    destinationMac,
    sourcePort,
    destinationPort,
    protocol,
    transport,
    length,
    info: cleanCtrl(info),
    tcpFlags,
    ttl,
    anomaly,
    streamKey,
    payloadPreview: printablePayload || cleanCtrl(info),
    rawBytesHex: rawBuf.toString('hex'),
    layers,
  };
}

export interface LiveCaptureHandle {
  stop: () => void;
}

export async function startLivePacketCapture(options: {
  iface: string;
  preset: LiveCaptureFilterPreset;
  hostFilter?: string;
  portFilter?: number;
  onPacket: (packet: SerializedLivePacket) => void;
  onStatus: (status: { state: 'listening' | 'error' | 'closed'; message: string }) => void;
}): Promise<LiveCaptureHandle> {
  if (activeStreams >= MAX_CONCURRENT_STREAMS) {
    throw new Error('Maximum concurrent live packet captures reached. Close an existing live stream first.');
  }

  const binary = await findTcpdumpBinary();
  if (!binary) {
    throw new Error('tcpdump is not installed on this host.');
  }

  const bpfTokens = buildSafeBpfTokens(options.preset, options.hostFilter, options.portFilter);
  const args = ['-i', options.iface, '-l', '-n', '-tt', '-e', '-v', '-xx', '-s', '192', ...bpfTokens];

  activeStreams += 1;
  let stopped = false;
  let seqId = 0;
  const startedAtMs = Date.now();

  const child: ChildProcess = spawn(binary, args, {
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Safety cap: stop any live capture after 10 minutes to prevent forgotten background sniffers
  const maxSessionTimer = setTimeout(() => {
    options.onStatus({
      state: 'closed',
      message: 'Live capture paused after 10-minute session limit. Click Start to resume.',
    });
    stop();
  }, 10 * 60 * 1000);

  let lineRemainder = '';
  let currentHeaderLines: string[] = [];
  let currentHexBytes: number[] = [];

  const flushPacket = () => {
    if (currentHeaderLines.length === 0) return;
    seqId += 1;
    const pkt = parseTcpdumpPacketBlock(
      currentHeaderLines,
      currentHexBytes,
      seqId,
      startedAtMs,
      options.iface
    );
    currentHeaderLines = [];
    currentHexBytes = [];
    if (pkt) {
      options.onPacket(pkt);
    }
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    if (stopped) return;
    lineRemainder += chunk.toString('utf8');
    if (lineRemainder.length > 65536) {
      lineRemainder = lineRemainder.slice(-16384);
    }
    const lines = lineRemainder.split(/\r?\n/);
    lineRemainder = lines.pop() ?? '';

    for (const line of lines) {
      if (!line.trim()) continue;
      // Hex dump line from -xx: "\t0x0000:  4500 003c ..."
      const hexMatch = line.match(/^\s+0x[0-9a-f]+:\s+([0-9a-f ]+)$/i);
      if (hexMatch) {
        const cleaned = hexMatch[1].replace(/\s+/g, '');
        for (let i = 0; i + 1 < cleaned.length && currentHexBytes.length < 256; i += 2) {
          const byteVal = parseInt(cleaned.slice(i, i + 2), 16);
          if (!Number.isNaN(byteVal)) currentHexBytes.push(byteVal);
        }
        continue;
      }

      // New packet starts with an epoch timestamp at column 0 (e.g. "1734400000.123456 ...")
      if (/^\d{9,}\.\d+\s/.test(line)) {
        flushPacket();
        currentHeaderLines.push(line.slice(0, 512));
      } else if (currentHeaderLines.length > 0 && currentHeaderLines.length < 16) {
        currentHeaderLines.push(line.trim().slice(0, 512));
      }
    }
  });

  let stderrBuf = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stopped) return;
    if (stderrBuf.length < 4096) {
      stderrBuf += chunk.toString('utf8').slice(0, 4096 - stderrBuf.length);
    }
    if (/listening on/i.test(stderrBuf)) {
      options.onStatus({
        state: 'listening',
        message: `Live capture active on ${options.iface}`,
      });
    } else if (/permission|operation not permitted|no such device|syntax error/i.test(stderrBuf)) {
      options.onStatus({
        state: 'error',
        message: stderrBuf.trim().slice(0, 220),
      });
    }
  });

  child.on('error', (err) => {
    if (!stopped) {
      options.onStatus({ state: 'error', message: err.message.slice(0, 180) });
    }
    cleanup();
  });

  child.on('exit', () => {
    flushPacket();
    if (!stopped) {
      options.onStatus({
        state: 'closed',
        message: stderrBuf.trim()
          ? stderrBuf.trim().slice(0, 220)
          : 'Live capture process ended.',
      });
    }
    cleanup();
  });

  function cleanup() {
    if (stopped) return;
    stopped = true;
    clearTimeout(maxSessionTimer);
    activeStreams = Math.max(0, activeStreams - 1);
  }

  function stop() {
    if (stopped) return;
    cleanup();
    try {
      child.kill('SIGTERM');
      const forceKill = setTimeout(() => {
        try {
          if (child.exitCode === null && !child.killed) {
            child.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
      }, 1500);
      forceKill.unref?.();
    } catch {
      // ignore
    }
  }

  return { stop };
}
