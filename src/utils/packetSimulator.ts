import type { NetworkNode, TopologyMap } from '../types/network';
import type {
  CapturedPacket,
  PacketField,
  PacketLayer,
  PacketProtocol,
  TrafficProfile,
} from '../types/packet';

const SERVICE_TO_PROTOCOL: Record<number, PacketProtocol> = {
  22: 'SSH',
  53: 'DNS',
  80: 'HTTP',
  161: 'SNMP',
  179: 'BGP',
  443: 'TLSv1.3',
  445: 'SMB',
  5432: 'PostgreSQL',
  8080: 'HTTP',
  8443: 'TLSv1.3',
};

function hashStr(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function deriveMac(ip: string, explicit?: string): string {
  if (explicit && /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(explicit)) {
    return explicit.toLowerCase();
  }
  const h = hashStr(ip);
  const octets = [
    0x02,
    (h >>> 24) & 0xff,
    (h >>> 16) & 0xff,
    (h >>> 8) & 0xff,
    h & 0xff,
    ((h >>> 4) ^ 0x5a) & 0xff,
  ];
  return octets.map((b) => b.toString(16).padStart(2, '0')).join(':');
}

function macToBytes(mac: string): number[] {
  const parts = mac.split(':').map((p) => Number.parseInt(p, 16));
  if (parts.length !== 6 || parts.some((n) => Number.isNaN(n))) {
    return [0x02, 0x00, 0x00, 0x00, 0x00, 0x01];
  }
  return parts;
}

function ipToBytes(ip: string): number[] {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return [10, 0, 0, 1];
  }
  return parts;
}

function pushU16(buf: number[], val: number) {
  buf.push((val >>> 8) & 0xff, val & 0xff);
}

function pushU32(buf: number[], val: number) {
  buf.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
}

function encodeAscii(text: string, maxLen: number): number[] {
  const out: number[] = [];
  const clipped = text.slice(0, maxLen);
  for (let i = 0; i < clipped.length; i++) {
    out.push(clipped.charCodeAt(i) & 0xff);
  }
  return out;
}

function encodeDnsName(name: string): number[] {
  const out: number[] = [];
  for (const label of name.split('.').filter(Boolean)) {
    const clean = label.slice(0, 63);
    out.push(clean.length);
    for (let i = 0; i < clean.length; i++) {
      out.push(clean.charCodeAt(i) & 0xff);
    }
  }
  out.push(0x00);
  return out;
}

function computeIpv4Checksum(headerBytes: number[]): number {
  let sum = 0;
  for (let i = 0; i < headerBytes.length; i += 2) {
    const hi = headerBytes[i] ?? 0;
    const lo = headerBytes[i + 1] ?? 0;
    sum += (hi << 8) | lo;
  }
  while (sum >>> 16) {
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  return (~sum) & 0xffff;
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function fallbackNodes(): NetworkNode[] {
  return [
    {
      id: 'sim-gw',
      hostname: 'gw-edge-01',
      ip: '10.10.0.1',
      mac: '02:a1:10:00:00:01',
      subnet: '10.10.0.0/24',
      role: 'router',
      os: 'linux',
      status: 'up',
      services: [
        { port: 53, protocol: 'udp', service: 'domain', state: 'open' },
        { port: 179, protocol: 'tcp', service: 'bgp', state: 'open' },
        { port: 443, protocol: 'tcp', service: 'https', state: 'open' },
      ],
      x: 0,
      y: 0,
    },
    {
      id: 'sim-web',
      hostname: 'web-ingress-01',
      ip: '10.10.0.20',
      mac: '02:a1:10:00:00:14',
      subnet: '10.10.0.0/24',
      role: 'server',
      os: 'linux',
      status: 'up',
      services: [
        { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
        { port: 80, protocol: 'tcp', service: 'http', state: 'open' },
        { port: 443, protocol: 'tcp', service: 'https', state: 'open' },
      ],
      x: 100,
      y: 100,
    },
    {
      id: 'sim-db',
      hostname: 'pg-primary-01',
      ip: '10.10.0.45',
      mac: '02:a1:10:00:00:2d',
      subnet: '10.10.0.0/24',
      role: 'database',
      os: 'linux',
      status: 'up',
      services: [{ port: 5432, protocol: 'tcp', service: 'postgresql', state: 'open' }],
      x: 200,
      y: 100,
    },
  ];
}

export interface PacketGenerationContext {
  id: number;
  startTimestampMs: number;
  seqMap: Map<string, number>;
  scanPortCursor: number;
}

export function createPacketContext(): PacketGenerationContext {
  return {
    id: 1,
    startTimestampMs: Date.now(),
    seqMap: new Map<string, number>(),
    scanPortCursor: 20,
  };
}

export function getMapCaptureInterfaces(map: TopologyMap): Array<{ id: string; label: string; subnet: string | null }> {
  const subnets = Array.from(new Set(map.nodes.map((n) => n.subnet).filter(Boolean)));
  return [
    { id: 'any', label: `eth0 · All Map Segments (${map.nodes.length} hosts)`, subnet: null },
    ...subnets.slice(0, 8).map((subnet, idx) => ({
      id: `eth${idx + 1}`,
      label: `eth${idx + 1} · ${subnet}`,
      subnet,
    })),
  ];
}

export function generateSimulatedPacket(
  map: TopologyMap,
  ctx: PacketGenerationContext,
  options: {
    profile: TrafficProfile;
    interfaceSubnet: string | null;
    interfaceId: string;
    focusNodeId?: string | null;
  }
): CapturedPacket {
  const poolNodes =
    options.interfaceSubnet !== null
      ? map.nodes.filter((n) => n.subnet === options.interfaceSubnet)
      : map.nodes;
  const activeNodes = poolNodes.length >= 2 ? poolNodes : map.nodes.length >= 2 ? map.nodes : fallbackNodes();

  const allNodeById = new Map(map.nodes.map((n) => [n.id, n]));
  const nodeById = new Map(activeNodes.map((n) => [n.id, n]));
  const matchingLinks = map.links.filter((l) => nodeById.has(l.source) && nodeById.has(l.target));

  const focusedNode = options.focusNodeId ? allNodeById.get(options.focusNodeId) ?? null : null;

  let srcNode: NetworkNode;
  let dstNode: NetworkNode;
  if (focusedNode) {
    const neighborIds = map.links
      .filter((l) => l.source === focusedNode.id || l.target === focusedNode.id)
      .map((l) => (l.source === focusedNode.id ? l.target : l.source))
      .filter((id) => allNodeById.has(id) && id !== focusedNode.id);

    const peerPool =
      neighborIds.length > 0 && Math.random() < 0.78
        ? neighborIds.map((id) => allNodeById.get(id)!)
        : activeNodes.filter((n) => n.id !== focusedNode.id);

    const peer = peerPool.length > 0 ? pickRandom(peerPool) : focusedNode;
    if (Math.random() < 0.5) {
      srcNode = focusedNode;
      dstNode = peer;
    } else {
      srcNode = peer;
      dstNode = focusedNode;
    }
  } else if (matchingLinks.length > 0 && Math.random() < 0.72) {
    const link = pickRandom(matchingLinks);
    const a = nodeById.get(link.source)!;
    const b = nodeById.get(link.target)!;
    if (Math.random() < 0.5) {
      srcNode = a;
      dstNode = b;
    } else {
      srcNode = b;
      dstNode = a;
    }
  } else {
    srcNode = pickRandom(activeNodes);
    const others = activeNodes.filter((n) => n.id !== srcNode.id);
    dstNode = others.length > 0 ? pickRandom(others) : srcNode;
  }

  const srcMac = deriveMac(srcNode.ip, srcNode.mac);
  const dstMac = deriveMac(dstNode.ip, dstNode.mac);

  // Pick protocol & anomaly based on profile and destination open services
  const openServices = dstNode.services.filter((s) => s.state === 'open');
  let protocol: PacketProtocol = 'TCP';
  let transport: 'TCP' | 'UDP' | 'ICMP' | 'ARP' = 'TCP';
  let dstPort: number | null = 443;
  let srcPort: number | null = 49152 + Math.floor(Math.random() * 16000);
  let anomaly: CapturedPacket['anomaly'] | undefined;

  const roll = Math.random();
  if (options.profile === 'anomaly_scan' && roll < 0.52) {
    if (roll < 0.32) {
      protocol = 'TCP';
      transport = 'TCP';
      ctx.scanPortCursor = ctx.scanPortCursor >= 1024 ? 20 : ctx.scanPortCursor + 1;
      dstPort = ctx.scanPortCursor;
      anomaly = 'port_scan';
    } else if (roll < 0.44) {
      protocol = 'DNS';
      transport = 'UDP';
      dstPort = 53;
      anomaly = 'dns_nxdomain';
    } else {
      protocol = 'TCP';
      transport = 'TCP';
      dstPort = openServices[0]?.port ?? 443;
      anomaly = Math.random() < 0.5 ? 'retransmission' : 'rst_rejected';
    }
  } else if (options.profile === 'web_burst') {
    if (roll < 0.48) {
      protocol = 'TLSv1.3';
      transport = 'TCP';
      dstPort = 443;
    } else if (roll < 0.78) {
      protocol = 'HTTP';
      transport = 'TCP';
      dstPort = 80;
      if (Math.random() < 0.08) anomaly = 'http_error';
    } else if (roll < 0.94) {
      protocol = 'DNS';
      transport = 'UDP';
      dstPort = 53;
    } else {
      protocol = 'ICMP';
      transport = 'ICMP';
      srcPort = null;
      dstPort = null;
    }
  } else if (options.profile === 'east_west') {
    if (roll < 0.34) {
      protocol = 'PostgreSQL';
      transport = 'TCP';
      dstPort = 5432;
    } else if (roll < 0.54) {
      protocol = 'SMB';
      transport = 'TCP';
      dstPort = 445;
    } else if (roll < 0.72) {
      protocol = 'SSH';
      transport = 'TCP';
      dstPort = 22;
    } else if (roll < 0.86) {
      protocol = 'SNMP';
      transport = 'UDP';
      dstPort = 161;
    } else {
      protocol = 'BGP';
      transport = 'TCP';
      dstPort = 179;
    }
  } else {
    // Normal mix weighted by actual node services
    if (roll < 0.07) {
      protocol = 'ARP';
      transport = 'ARP';
      srcPort = null;
      dstPort = null;
    } else if (roll < 0.14) {
      protocol = 'ICMP';
      transport = 'ICMP';
      srcPort = null;
      dstPort = null;
    } else if (roll < 0.28) {
      protocol = 'DNS';
      transport = 'UDP';
      dstPort = 53;
    } else if (openServices.length > 0) {
      const chosen = pickRandom(openServices);
      dstPort = chosen.port;
      transport = chosen.protocol === 'udp' ? 'UDP' : 'TCP';
      protocol = SERVICE_TO_PROTOCOL[chosen.port] ?? (transport === 'UDP' ? 'UDP' : 'TCP');
      if (protocol === 'HTTP' && Math.random() < 0.06) anomaly = 'http_error';
      if (transport === 'TCP' && Math.random() < 0.03) anomaly = 'retransmission';
    } else {
      protocol = Math.random() < 0.5 ? 'TLSv1.3' : 'HTTP';
      transport = 'TCP';
      dstPort = protocol === 'TLSv1.3' ? 443 : 80;
    }
  }

  // Flip direction occasionally for response traffic
  const isResponse = transport !== 'ARP' && Math.random() < 0.38 && !anomaly;
  if (isResponse && srcPort !== null && dstPort !== null) {
    const tmpP = srcPort;
    srcPort = dstPort;
    dstPort = tmpP;
  }

  const nowMs = Date.now();
  const relSec = Math.max(0, (nowMs - ctx.startTimestampMs) / 1000);
  const packetId = ctx.id++;
  const ttl = srcNode.os === 'windows' ? 128 : srcNode.os === 'cisco_ios' ? 255 : 64;
  const ipIdent = (0x1000 + packetId * 37) & 0xffff;

  const bytes: number[] = [];
  const layers: PacketLayer[] = [];

  // Layer 2: Ethernet II (0..14)
  const ethDstBytes = protocol === 'ARP' && !isResponse ? [0xff, 0xff, 0xff, 0xff, 0xff, 0xff] : macToBytes(dstMac);
  const ethDstDisplay = protocol === 'ARP' && !isResponse ? 'ff:ff:ff:ff:ff:ff' : dstMac;
  const ethSrcBytes = macToBytes(srcMac);
  const etherType = transport === 'ARP' ? 0x0806 : 0x0800;

  bytes.push(...ethDstBytes, ...ethSrcBytes);
  pushU16(bytes, etherType);

  layers.push({
    id: 'l2-eth',
    name: 'Ethernet II',
    summary: `Src: ${srcMac} -> Dst: ${ethDstDisplay}`,
    offsetStart: 0,
    offsetEnd: 14,
    fields: [
      { label: 'Destination MAC', value: ethDstDisplay, offsetStart: 0, offsetEnd: 6 },
      { label: 'Source MAC', value: srcMac, offsetStart: 6, offsetEnd: 12 },
      {
        label: 'EtherType',
        value: etherType === 0x0806 ? '0x0806 (ARP)' : '0x0800 (IPv4)',
        offsetStart: 12,
        offsetEnd: 14,
      },
    ],
  });

  const streamKey =
    transport === 'TCP' || transport === 'UDP'
      ? [
          `${srcNode.ip}:${srcPort ?? 0}`,
          `${dstNode.ip}:${dstPort ?? 0}`,
        ]
          .sort()
          .join(' <-> ') + ` (${protocol})`
      : `${srcNode.ip} <-> ${dstNode.ip} (${protocol})`;

  let info = '';
  let payloadPreview = '';
  let tcpFlags: string[] | undefined;
  let seqNum: number | undefined;
  let ackNum: number | undefined;

  if (transport === 'ARP') {
    const arpStart = bytes.length;
    const isReply = isResponse;
    pushU16(bytes, 0x0001); // Ethernet
    pushU16(bytes, 0x0800); // IPv4
    bytes.push(6, 4); // HLEN, PLEN
    pushU16(bytes, isReply ? 2 : 1);
    bytes.push(...ethSrcBytes, ...ipToBytes(srcNode.ip));
    bytes.push(...(isReply ? macToBytes(dstMac) : [0, 0, 0, 0, 0, 0]), ...ipToBytes(dstNode.ip));
    const arpEnd = bytes.length;

    info = isReply
      ? `${srcNode.ip} is at ${srcMac}`
      : `Who has ${dstNode.ip}? Tell ${srcNode.ip}`;
    payloadPreview = info;

    layers.push({
      id: 'l3-arp',
      name: 'Address Resolution Protocol (ARP)',
      summary: isReply ? 'ARP Reply (Opcode 2)' : 'ARP Request (Opcode 1)',
      offsetStart: arpStart,
      offsetEnd: arpEnd,
      fields: [
        { label: 'Hardware Type', value: 'Ethernet (1)', offsetStart: arpStart, offsetEnd: arpStart + 2 },
        { label: 'Protocol Type', value: 'IPv4 (0x0800)', offsetStart: arpStart + 2, offsetEnd: arpStart + 4 },
        { label: 'Opcode', value: isReply ? 'reply (2)' : 'request (1)', offsetStart: arpStart + 6, offsetEnd: arpStart + 8 },
        { label: 'Sender MAC', value: srcMac, offsetStart: arpStart + 8, offsetEnd: arpStart + 14 },
        { label: 'Sender IP', value: srcNode.ip, offsetStart: arpStart + 14, offsetEnd: arpStart + 18 },
        { label: 'Target MAC', value: isReply ? dstMac : '00:00:00:00:00:00', offsetStart: arpStart + 18, offsetEnd: arpStart + 24 },
        { label: 'Target IP', value: dstNode.ip, offsetStart: arpStart + 24, offsetEnd: arpStart + 28 },
      ],
    });

    // Pad Ethernet frame to 60 bytes minimum
    while (bytes.length < 60) bytes.push(0x00);
  } else {
    // Build Layer 7 payload first so L3/L4 lengths & checksums are exact
    const appPayload: number[] = [];
    let appLayerBuilder: ((appStart: number) => PacketLayer) | null = null;

    if (protocol === 'DNS') {
      const txId = (0x4a00 + packetId) & 0xffff;
      const domains = [
        `${dstNode.hostname}.internal`,
        'api.telemetry.local',
        'auth.edge-gw.net',
        'metrics.cluster.lan',
        'cdn-pool-02.net',
      ];
      const qname = pickRandom(domains);
      const isResp = isResponse || anomaly === 'dns_nxdomain';
      const flags = anomaly === 'dns_nxdomain' ? 0x8183 : isResp ? 0x8180 : 0x0100;
      const qnameBytes = encodeDnsName(qname);

      pushU16(appPayload, txId);
      pushU16(appPayload, flags);
      pushU16(appPayload, 1); // QDCOUNT
      pushU16(appPayload, isResp && anomaly !== 'dns_nxdomain' ? 1 : 0); // ANCOUNT
      pushU16(appPayload, 0);
      pushU16(appPayload, 0);
      const qOffset = appPayload.length;
      appPayload.push(...qnameBytes);
      pushU16(appPayload, 1); // A record
      pushU16(appPayload, 1); // IN class
      if (isResp && anomaly !== 'dns_nxdomain') {
        pushU16(appPayload, 0xc00c); // pointer to question name
        pushU16(appPayload, 1);
        pushU16(appPayload, 1);
        pushU32(appPayload, 120);
        pushU16(appPayload, 4);
        appPayload.push(...ipToBytes(dstNode.ip));
      }

      info =
        anomaly === 'dns_nxdomain'
          ? `Standard query response 0x${txId.toString(16)} No such name A ${qname}`
          : isResp
            ? `Standard query response 0x${txId.toString(16)} A ${qname} A ${dstNode.ip}`
            : `Standard query 0x${txId.toString(16)} A ${qname}`;
      payloadPreview = info;

      appLayerBuilder = (appStart) => ({
        id: 'l7-dns',
        name: 'Domain Name System (DNS)',
        summary: isResp ? `Response (${anomaly === 'dns_nxdomain' ? 'NXDOMAIN' : 'NOERROR'})` : 'Standard Query',
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Transaction ID', value: `0x${txId.toString(16).padStart(4, '0')}`, offsetStart: appStart, offsetEnd: appStart + 2 },
          { label: 'Flags', value: `0x${flags.toString(16).padStart(4, '0')} (${anomaly === 'dns_nxdomain' ? 'NXDOMAIN' : isResp ? 'Response' : 'Query'})`, offsetStart: appStart + 2, offsetEnd: appStart + 4 },
          { label: 'Questions', value: '1', offsetStart: appStart + 4, offsetEnd: appStart + 6 },
          { label: 'Answer RRs', value: isResp && anomaly !== 'dns_nxdomain' ? '1' : '0', offsetStart: appStart + 6, offsetEnd: appStart + 8 },
          { label: 'Query Name', value: `${qname} (Type A, Class IN)`, offsetStart: appStart + qOffset, offsetEnd: appStart + qOffset + qnameBytes.length + 4 },
        ],
      });
    } else if (protocol === 'HTTP') {
      const httpText =
        anomaly === 'http_error'
          ? `HTTP/1.1 503 Service Unavailable\r\nServer: nginx/1.26\r\nContent-Length: 0\r\n\r\n`
          : isResponse
            ? `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nServer: HAProxy/2.8\r\n\r\n{"ok":true}`
            : `GET /api/v1/health HTTP/1.1\r\nHost: ${dstNode.hostname}\r\nUser-Agent: FyxOrProbe/2.3\r\n\r\n`;
      appPayload.push(...encodeAscii(httpText, 180));
      const firstLine = httpText.split('\r\n')[0];
      info = firstLine;
      payloadPreview = httpText.replace(/\r\n/g, ' | ');

      appLayerBuilder = (appStart) => ({
        id: 'l7-http',
        name: 'Hypertext Transfer Protocol (HTTP/1.1)',
        summary: firstLine,
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Start Line', value: firstLine, offsetStart: appStart, offsetEnd: Math.min(appStart + firstLine.length, appStart + appPayload.length) },
          { label: 'Host / Target', value: dstNode.hostname, offsetStart: appStart, offsetEnd: appStart + appPayload.length },
          { label: 'Payload Length', value: `${appPayload.length} bytes`, offsetStart: appStart, offsetEnd: appStart + appPayload.length },
        ],
      });
    } else if (protocol === 'TLSv1.3') {
      const isHandshake = Math.random() < 0.35;
      const contentType = isHandshake ? 0x16 : 0x17;
      const bodySize = isHandshake ? 78 : 96 + Math.floor(Math.random() * 64);
      appPayload.push(contentType, 0x03, 0x03);
      pushU16(appPayload, bodySize);
      if (isHandshake) {
        const hsType = isResponse ? 0x02 : 0x01; // ServerHello / ClientHello
        appPayload.push(hsType, 0x00, 0x00, bodySize - 4, 0x03, 0x03);
        const sni = encodeAscii(dstNode.hostname, 32);
        appPayload.push(...sni);
        while (appPayload.length < 5 + bodySize) {
          appPayload.push((appPayload.length * 19 + packetId) & 0xff);
        }
      } else {
        for (let i = 0; i < bodySize; i++) {
          appPayload.push(((i * 31 + packetId * 7) ^ 0xa5) & 0xff);
        }
      }
      const hsLabel = isHandshake ? (isResponse ? 'Server Hello' : 'Client Hello') : 'Application Data';
      info = `${hsLabel} (SNI=${dstNode.hostname}, TLS_AES_256_GCM_SHA384)`;
      payloadPreview = `TLSv1.3 Record 0x${contentType.toString(16)} · ${hsLabel} · ${bodySize} bytes`;

      appLayerBuilder = (appStart) => ({
        id: 'l7-tls',
        name: 'Transport Layer Security (TLSv1.3)',
        summary: hsLabel,
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Content Type', value: isHandshake ? 'Handshake (22)' : 'Application Data (23)', offsetStart: appStart, offsetEnd: appStart + 1 },
          { label: 'Record Version', value: 'TLS 1.2 compat (0x0303) / Negotiated TLS 1.3', offsetStart: appStart + 1, offsetEnd: appStart + 3 },
          { label: 'Record Length', value: `${bodySize} bytes`, offsetStart: appStart + 3, offsetEnd: appStart + 5 },
          { label: 'Cipher Suite', value: 'TLS_AES_256_GCM_SHA384 (0x1302)', offsetStart: appStart + 5, offsetEnd: appStart + appPayload.length },
        ],
      });
    } else if (protocol === 'SSH') {
      const sshBanner = Math.random() < 0.25 ? 'SSH-2.0-OpenSSH_9.2p1 Debian\r\n' : '';
      if (sshBanner) {
        appPayload.push(...encodeAscii(sshBanner, 64));
        info = `Protocol: ${sshBanner.trim()}`;
        payloadPreview = sshBanner.trim();
      } else {
        const len = 48;
        pushU32(appPayload, len - 4);
        appPayload.push(8); // padding len
        for (let i = 0; i < len - 5; i++) {
          appPayload.push(((i * 41 + packetId * 13) ^ 0x5c) & 0xff);
        }
        info = `Encrypted packet (len=${len})`;
        payloadPreview = `SSHv2 Binary Packet (${len} bytes encrypted)`;
      }
      appLayerBuilder = (appStart) => ({
        id: 'l7-ssh',
        name: 'SSH Protocol (SSH-2.0)',
        summary: info,
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Message', value: info, offsetStart: appStart, offsetEnd: appStart + appPayload.length },
          { label: 'Cipher', value: 'chacha20-poly1305@openssh.com', offsetStart: appStart, offsetEnd: appStart + appPayload.length },
        ],
      });
    } else if (protocol === 'PostgreSQL') {
      const sqlQuery = 'SELECT datname, numbackends FROM pg_stat_database;';
      const qBytes = encodeAscii(sqlQuery, 64);
      const msgType = isResponse ? 0x54 : 0x51; // 'T' RowDescription / 'Q' Query
      appPayload.push(msgType);
      pushU32(appPayload, qBytes.length + 5);
      appPayload.push(...qBytes, 0x00);
      info = isResponse ? 'RowDescription / DataRow (2 columns)' : `Simple query: ${sqlQuery}`;
      payloadPreview = info;

      appLayerBuilder = (appStart) => ({
        id: 'l7-pg',
        name: 'PostgreSQL Wire Protocol v3',
        summary: isResponse ? 'Response Row' : 'Simple Query',
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Type Byte', value: `${String.fromCharCode(msgType)} (0x${msgType.toString(16)})`, offsetStart: appStart, offsetEnd: appStart + 1 },
          { label: 'Message Length', value: `${appPayload.length - 1} bytes`, offsetStart: appStart + 1, offsetEnd: appStart + 5 },
          { label: 'SQL / Frame', value: info, offsetStart: appStart + 5, offsetEnd: appStart + appPayload.length },
        ],
      });
    } else if (protocol === 'SNMP') {
      // Simplified ASN.1 BER SNMPv3 GetRequest/Response bytes
      const oidText = '1.3.6.1.2.1.1.3.0';
      appPayload.push(0x30, 0x29, 0x02, 0x01, 0x03, 0xa0, 0x10);
      appPayload.push(...encodeAscii(oidText, 24));
      info = isResponse ? `get-response ${oidText} (sysUpTime)` : `get-request ${oidText}`;
      payloadPreview = `SNMPv3 ${info}`;
      appLayerBuilder = (appStart) => ({
        id: 'l7-snmp',
        name: 'Simple Network Management Protocol (SNMPv3)',
        summary: info,
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Version', value: 'SNMPv3 (3)', offsetStart: appStart + 2, offsetEnd: appStart + 5 },
          { label: 'PDU Type', value: isResponse ? 'GetResponse' : 'GetRequest', offsetStart: appStart + 5, offsetEnd: appStart + 7 },
          { label: 'MIB OID', value: `${oidText} (sysUpTimeInstance)`, offsetStart: appStart + 7, offsetEnd: appStart + appPayload.length },
        ],
      });
    } else if (protocol === 'BGP') {
      // 16-byte 0xff BGP marker + length (19) + type (4 KEEPALIVE)
      for (let i = 0; i < 16; i++) appPayload.push(0xff);
      pushU16(appPayload, 19);
      appPayload.push(4);
      info = 'KEEPALIVE Message (AS 65010)';
      payloadPreview = info;
      appLayerBuilder = (appStart) => ({
        id: 'l7-bgp',
        name: 'Border Gateway Protocol (BGP-4)',
        summary: 'KEEPALIVE',
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Marker', value: 'ffffffffffffffffffffffffffffffff', offsetStart: appStart, offsetEnd: appStart + 16 },
          { label: 'Length', value: '19 bytes', offsetStart: appStart + 16, offsetEnd: appStart + 18 },
          { label: 'Type', value: 'KEEPALIVE (4)', offsetStart: appStart + 18, offsetEnd: appStart + 19 },
        ],
      });
    } else if (protocol === 'SMB') {
      // SMB2 header magic 0xfe 'S' 'M' 'B'
      appPayload.push(0xfe, 0x53, 0x4d, 0x42, 0x40, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x05, 0x00);
      appPayload.push(...encodeAscii('\\\\share\\backups', 24));
      info = isResponse ? 'SMB2 Tree Connect Response' : 'SMB2 Tree Connect Request \\\\share\\backups';
      payloadPreview = info;
      appLayerBuilder = (appStart) => ({
        id: 'l7-smb',
        name: 'Server Message Block (SMB2)',
        summary: info,
        offsetStart: appStart,
        offsetEnd: appStart + appPayload.length,
        fields: [
          { label: 'Protocol ID', value: '0xFE534D42 (SMB2)', offsetStart: appStart, offsetEnd: appStart + 4 },
          { label: 'Command', value: 'Tree Connect (0x0003)', offsetStart: appStart + 12, offsetEnd: appStart + 14 },
          { label: 'Target Share', value: '\\\\share\\backups', offsetStart: appStart + 14, offsetEnd: appStart + appPayload.length },
        ],
      });
    } else if (transport === 'ICMP') {
      const isReply = isResponse;
      const icmpType = anomaly ? 3 : isReply ? 0 : 8;
      appPayload.push(icmpType, 0x00);
      pushU16(appPayload, 0x4d20 ^ (packetId & 0xff));
      pushU16(appPayload, 0x0001);
      pushU16(appPayload, packetId & 0xffff);
      appPayload.push(...encodeAscii('FyxOrICMPPayload01234567', 24));
      info =
        icmpType === 8
          ? `Echo (ping) request id=0x0001, seq=${packetId}, ttl=${ttl}`
          : icmpType === 0
            ? `Echo (ping) reply id=0x0001, seq=${packetId}, ttl=${ttl}`
            : `Destination unreachable (Port unreachable)`;
      payloadPreview = info;
    } else {
      // Generic TCP / UDP frame
      if (anomaly === 'port_scan') {
        // SYN scan has 0 payload bytes
      } else {
        appPayload.push(...encodeAscii(`FYXOR-PROTO:${protocol}:PKT=${packetId}`, 32));
      }
      payloadPreview = appPayload.length > 0 ? `${protocol} segment (${appPayload.length} bytes)` : 'Control segment (0 payload bytes)';
    }

    const l4HeaderLen = transport === 'TCP' ? 20 : transport === 'UDP' ? 8 : 0;
    const ipTotalLen = 20 + l4HeaderLen + appPayload.length;
    const ipProtoNum = transport === 'TCP' ? 6 : transport === 'UDP' ? 17 : 1;

    // Layer 3: IPv4 (14..34)
    const ipStart = bytes.length;
    const ipHeader: number[] = [
      0x45, // Version 4, IHL 5
      0x00, // DSCP/ECN
      (ipTotalLen >>> 8) & 0xff,
      ipTotalLen & 0xff,
      (ipIdent >>> 8) & 0xff,
      ipIdent & 0xff,
      0x40, // Flags: DF
      0x00, // Frag offset
      ttl,
      ipProtoNum,
      0x00, // Checksum placeholder
      0x00,
      ...ipToBytes(srcNode.ip),
      ...ipToBytes(dstNode.ip),
    ];
    const ipChecksum = computeIpv4Checksum(ipHeader);
    ipHeader[10] = (ipChecksum >>> 8) & 0xff;
    ipHeader[11] = ipChecksum & 0xff;
    bytes.push(...ipHeader);

    layers.push({
      id: 'l3-ip',
      name: 'Internet Protocol Version 4 (IPv4)',
      summary: `Src: ${srcNode.ip} -> Dst: ${dstNode.ip}, TTL: ${ttl}`,
      offsetStart: ipStart,
      offsetEnd: ipStart + 20,
      fields: [
        { label: 'Version / Header Length', value: '4 / 20 bytes (0x45)', offsetStart: ipStart, offsetEnd: ipStart + 1 },
        { label: 'Total Length', value: `${ipTotalLen} bytes`, offsetStart: ipStart + 2, offsetEnd: ipStart + 4 },
        { label: 'Identification', value: `0x${ipIdent.toString(16).padStart(4, '0')} (${ipIdent})`, offsetStart: ipStart + 4, offsetEnd: ipStart + 6 },
        { label: 'Flags', value: '0x4000 (Don\'t fragment)', offsetStart: ipStart + 6, offsetEnd: ipStart + 8 },
        { label: 'Time to Live (TTL)', value: String(ttl), offsetStart: ipStart + 8, offsetEnd: ipStart + 9 },
        { label: 'Protocol', value: `${ipProtoNum} (${transport})`, offsetStart: ipStart + 9, offsetEnd: ipStart + 10 },
        { label: 'Header Checksum', value: `0x${ipChecksum.toString(16).padStart(4, '0')}`, offsetStart: ipStart + 10, offsetEnd: ipStart + 12 },
        { label: 'Source Address', value: `${srcNode.ip} (${srcNode.hostname})`, offsetStart: ipStart + 12, offsetEnd: ipStart + 16 },
        { label: 'Destination Address', value: `${dstNode.ip} (${dstNode.hostname})`, offsetStart: ipStart + 16, offsetEnd: ipStart + 20 },
      ],
    });

    // Layer 4
    const l4Start = bytes.length;
    if (transport === 'TCP') {
      const prevSeq = ctx.seqMap.get(streamKey) ?? (100000 + (hashStr(streamKey) % 900000));
      seqNum = anomaly === 'retransmission' ? prevSeq : prevSeq + Math.max(1, appPayload.length);
      if (anomaly !== 'retransmission') {
        ctx.seqMap.set(streamKey, seqNum);
      }
      ackNum = prevSeq + 64;

      let flagsMask = 0x18; // PSH + ACK
      const flagNames: string[] = [];
      if (anomaly === 'port_scan') {
        flagsMask = 0x02; // SYN
        flagNames.push('SYN');
        ackNum = 0;
      } else if (anomaly === 'rst_rejected') {
        flagsMask = 0x14; // RST + ACK
        flagNames.push('RST', 'ACK');
      } else if (appPayload.length === 0) {
        flagsMask = 0x10;
        flagNames.push('ACK');
      } else {
        flagNames.push('PSH', 'ACK');
      }
      tcpFlags = flagNames;

      const sPort = srcPort ?? 49152;
      const dPort = dstPort ?? 443;
      const windowSize = 64240;
      const tcpChecksum = (sPort ^ dPort ^ ipChecksum ^ appPayload.length) & 0xffff;

      pushU16(bytes, sPort);
      pushU16(bytes, dPort);
      pushU32(bytes, seqNum);
      pushU32(bytes, ackNum);
      bytes.push(0x50, flagsMask); // Data offset 5 (20 bytes)
      pushU16(bytes, windowSize);
      pushU16(bytes, tcpChecksum);
      pushU16(bytes, 0x0000);

      if (!info) {
        info =
          anomaly === 'port_scan'
            ? `${sPort} -> ${dPort} [SYN] Seq=0 Win=${windowSize} (Port Scan Probe)`
            : anomaly === 'retransmission'
              ? `[TCP Retransmission] ${sPort} -> ${dPort} [${flagNames.join(', ')}] Seq=${seqNum} Ack=${ackNum} Len=${appPayload.length}`
              : anomaly === 'rst_rejected'
                ? `${sPort} -> ${dPort} [RST, ACK] Seq=${seqNum} Ack=${ackNum} (Connection Refused)`
                : `${sPort} -> ${dPort} [${flagNames.join(', ')}] Seq=${seqNum} Ack=${ackNum} Win=${windowSize} Len=${appPayload.length}`;
      }

      layers.push({
        id: 'l4-tcp',
        name: 'Transmission Control Protocol (TCP)',
        summary: `Src Port: ${sPort}, Dst Port: ${dPort}, [${flagNames.join(', ')}]`,
        offsetStart: l4Start,
        offsetEnd: l4Start + 20,
        fields: [
          { label: 'Source Port', value: String(sPort), offsetStart: l4Start, offsetEnd: l4Start + 2 },
          { label: 'Destination Port', value: String(dPort), offsetStart: l4Start + 2, offsetEnd: l4Start + 4 },
          { label: 'Sequence Number', value: String(seqNum), offsetStart: l4Start + 4, offsetEnd: l4Start + 8 },
          { label: 'Acknowledgment Number', value: String(ackNum), offsetStart: l4Start + 8, offsetEnd: l4Start + 12 },
          { label: 'Header Length', value: '20 bytes (5)', offsetStart: l4Start + 12, offsetEnd: l4Start + 13 },
          { label: 'Flags', value: `0x${flagsMask.toString(16).padStart(2, '0')} (${flagNames.join(', ')})`, offsetStart: l4Start + 13, offsetEnd: l4Start + 14 },
          { label: 'Window Size', value: String(windowSize), offsetStart: l4Start + 14, offsetEnd: l4Start + 16 },
          { label: 'Checksum', value: `0x${tcpChecksum.toString(16).padStart(4, '0')}`, offsetStart: l4Start + 16, offsetEnd: l4Start + 18 },
        ],
      });
    } else if (transport === 'UDP') {
      const sPort = srcPort ?? 51820;
      const dPort = dstPort ?? 53;
      const udpLen = 8 + appPayload.length;
      const udpChecksum = (sPort ^ dPort ^ udpLen ^ ipChecksum) & 0xffff;
      pushU16(bytes, sPort);
      pushU16(bytes, dPort);
      pushU16(bytes, udpLen);
      pushU16(bytes, udpChecksum);
      if (!info) {
        info = `${sPort} -> ${dPort} Len=${appPayload.length}`;
      }
      layers.push({
        id: 'l4-udp',
        name: 'User Datagram Protocol (UDP)',
        summary: `Src Port: ${sPort}, Dst Port: ${dPort}, Len: ${udpLen}`,
        offsetStart: l4Start,
        offsetEnd: l4Start + 8,
        fields: [
          { label: 'Source Port', value: String(sPort), offsetStart: l4Start, offsetEnd: l4Start + 2 },
          { label: 'Destination Port', value: String(dPort), offsetStart: l4Start + 2, offsetEnd: l4Start + 4 },
          { label: 'Length', value: `${udpLen} bytes`, offsetStart: l4Start + 4, offsetEnd: l4Start + 6 },
          { label: 'Checksum', value: `0x${udpChecksum.toString(16).padStart(4, '0')}`, offsetStart: l4Start + 6, offsetEnd: l4Start + 8 },
        ],
      });
    }

    const appStart = bytes.length;
    bytes.push(...appPayload);
    if (transport === 'ICMP') {
      const icmpType = appPayload[0];
      layers.push({
        id: 'l4-icmp',
        name: 'Internet Control Message Protocol (ICMP)',
        summary: info,
        offsetStart: appStart,
        offsetEnd: bytes.length,
        fields: [
          { label: 'Type', value: icmpType === 8 ? '8 (Echo request)' : icmpType === 0 ? '0 (Echo reply)' : '3 (Destination unreachable)', offsetStart: appStart, offsetEnd: appStart + 1 },
          { label: 'Code', value: '0', offsetStart: appStart + 1, offsetEnd: appStart + 2 },
          { label: 'Checksum', value: `0x${((appPayload[2] << 8) | appPayload[3]).toString(16).padStart(4, '0')}`, offsetStart: appStart + 2, offsetEnd: appStart + 4 },
          { label: 'Sequence Number', value: String(packetId), offsetStart: appStart + 6, offsetEnd: appStart + 8 },
        ],
      });
    } else if (appLayerBuilder && appPayload.length > 0) {
      layers.push(appLayerBuilder(appStart));
    }
  }

  const rawBytes = new Uint8Array(bytes);
  const frameLayer: PacketLayer = {
    id: 'l1-frame',
    name: 'Frame (Simulated Wire Capture)',
    summary: `${rawBytes.length} bytes on interface ${options.interfaceId}`,
    offsetStart: 0,
    offsetEnd: rawBytes.length,
    fields: [
      { label: 'Interface', value: options.interfaceId, offsetStart: 0, offsetEnd: rawBytes.length },
      { label: 'Frame Length', value: `${rawBytes.length} bytes (${rawBytes.length * 8} bits)`, offsetStart: 0, offsetEnd: rawBytes.length },
      { label: 'Protocols in Frame', value: `eth:ipv4:${transport.toLowerCase()}${protocol !== transport ? `:${protocol.toLowerCase()}` : ''}`, offsetStart: 0, offsetEnd: rawBytes.length },
    ],
  };

  return {
    id: packetId,
    timestampMs: nowMs,
    relativeTimeSec: relSec,
    interfaceName: options.interfaceId,
    sourceIp: srcNode.ip,
    destinationIp: dstNode.ip,
    sourceHost: srcNode.hostname,
    destinationHost: dstNode.hostname,
    sourceMac: srcMac,
    destinationMac: dstMac,
    sourcePort: srcPort,
    destinationPort: dstPort,
    protocol,
    transport,
    length: rawBytes.length,
    info,
    tcpFlags,
    seqNum,
    ackNum,
    ttl,
    anomaly,
    streamKey,
    payloadPreview,
    rawBytes,
    layers: [frameLayer, ...layers],
  };
}

function evaluateAtomicClause(pkt: CapturedPacket, rawClause: string): boolean {
  let clause = rawClause.trim();
  if (!clause) return true;

  let negated = false;
  while (clause.startsWith('!') || /^not\s+/i.test(clause)) {
    negated = !negated;
    clause = clause.startsWith('!') ? clause.slice(1).trim() : clause.replace(/^not\s+/i, '').trim();
  }

  const matchOp = clause.match(/^([a-z0-9_.]+)\s*(==|!=|contains)\s*["']?([^"']+)["']?$/i);
  let matched = false;
  if (matchOp) {
    const field = matchOp[1].toLowerCase();
    const op = matchOp[2].toLowerCase();
    const val = matchOp[3].trim().toLowerCase();

    const compareVal = (actual: string | number | null | undefined): boolean => {
      if (actual === null || actual === undefined) return false;
      const str = String(actual).toLowerCase();
      if (op === 'contains') return str.includes(val);
      return str === val;
    };

    if (field === 'ip.src') matched = compareVal(pkt.sourceIp);
    else if (field === 'ip.dst') matched = compareVal(pkt.destinationIp);
    else if (field === 'ip.addr') matched = compareVal(pkt.sourceIp) || compareVal(pkt.destinationIp);
    else if (field === 'host') matched = pkt.sourceHost.toLowerCase().includes(val) || pkt.destinationHost.toLowerCase().includes(val);
    else if (field === 'port' || field === 'tcp.port' || field === 'udp.port') {
      const pNum = Number(val);
      const transportMatch =
        field === 'port' ||
        (field === 'tcp.port' && pkt.transport === 'TCP') ||
        (field === 'udp.port' && pkt.transport === 'UDP');
      matched = transportMatch && (pkt.sourcePort === pNum || pkt.destinationPort === pNum);
    } else if (field === 'tcp.flags') {
      matched = Boolean(pkt.tcpFlags?.some((f) => f.toLowerCase() === val));
    } else if (field === 'eth.addr') {
      matched = compareVal(pkt.sourceMac) || compareVal(pkt.destinationMac);
    } else if (field === 'proto') {
      matched = pkt.protocol.toLowerCase() === val || pkt.transport.toLowerCase() === val;
    }

    if (op === '!=') matched = !matched;
  } else {
    const token = clause.toLowerCase();
    if (token === 'tcp') matched = pkt.transport === 'TCP';
    else if (token === 'udp') matched = pkt.transport === 'UDP';
    else if (token === 'icmp') matched = pkt.transport === 'ICMP';
    else if (token === 'arp') matched = pkt.transport === 'ARP';
    else if (token === 'tls' || token === 'tlsv1.3' || token === 'https') matched = pkt.protocol === 'TLSv1.3';
    else if (token === 'http') matched = pkt.protocol === 'HTTP';
    else if (token === 'dns') matched = pkt.protocol === 'DNS';
    else if (token === 'ssh') matched = pkt.protocol === 'SSH';
    else if (token === 'postgres' || token === 'postgresql') matched = pkt.protocol === 'PostgreSQL';
    else if (token === 'snmp') matched = pkt.protocol === 'SNMP';
    else if (token === 'bgp') matched = pkt.protocol === 'BGP';
    else if (token === 'smb') matched = pkt.protocol === 'SMB';
    else if (token === 'alert' || token === 'anomaly') matched = Boolean(pkt.anomaly);
    else {
      matched =
        pkt.sourceIp.toLowerCase().includes(token) ||
        pkt.destinationIp.toLowerCase().includes(token) ||
        pkt.sourceHost.toLowerCase().includes(token) ||
        pkt.destinationHost.toLowerCase().includes(token) ||
        pkt.protocol.toLowerCase().includes(token) ||
        pkt.info.toLowerCase().includes(token) ||
        String(pkt.sourcePort ?? '').includes(token) ||
        String(pkt.destinationPort ?? '').includes(token);
    }
  }

  return negated ? !matched : matched;
}

export function matchesDisplayFilter(pkt: CapturedPacket, filterExpression: string): boolean {
  const clean = filterExpression.trim();
  if (!clean) return true;

  // Support OR (|| / or) of AND (&& / and) clauses safely without eval
  const orGroups = clean.split(/\s*(?:\|\||\bor\b)\s*/i).filter(Boolean);
  if (orGroups.length === 0) return true;

  return orGroups.some((group) => {
    const andClauses = group.split(/\s*(?:&&|\band\b)\s*/i).filter(Boolean);
    return andClauses.every((clause) => evaluateAtomicClause(pkt, clause));
  });
}

export function formatHexDumpLines(bytes: Uint8Array): Array<{
  offset: number;
  hexCells: Array<{ byteIdx: number; hex: string }>;
  asciiCells: Array<{ byteIdx: number; ch: string }>;
}> {
  const lines: Array<{
    offset: number;
    hexCells: Array<{ byteIdx: number; hex: string }>;
    asciiCells: Array<{ byteIdx: number; ch: string }>;
  }> = [];

  for (let row = 0; row < bytes.length; row += 16) {
    const hexCells: Array<{ byteIdx: number; hex: string }> = [];
    const asciiCells: Array<{ byteIdx: number; ch: string }> = [];
    const limit = Math.min(16, bytes.length - row);
    for (let col = 0; col < limit; col++) {
      const idx = row + col;
      const b = bytes[idx];
      hexCells.push({ byteIdx: idx, hex: b.toString(16).padStart(2, '0') });
      asciiCells.push({ byteIdx: idx, ch: b >= 32 && b <= 126 ? String.fromCharCode(b) : '.' });
    }
    lines.push({ offset: row, hexCells, asciiCells });
  }
  return lines;
}

export function exportPacketsAsPcap(packets: CapturedPacket[]): Uint8Array {
  let totalBytes = 24;
  for (const pkt of packets) {
    totalBytes += 16 + pkt.rawBytes.length;
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  // Classic libpcap little-endian global header
  view.setUint32(0, 0xa1b2c3d4, true);
  view.setUint16(4, 2, true); // major version
  view.setUint16(6, 4, true); // minor version
  view.setInt32(8, 0, true); // GMT offset
  view.setUint32(12, 0, true); // sigfigs
  view.setUint32(16, 65535, true); // snaplen
  view.setUint32(20, 1, true); // LINKTYPE_ETHERNET

  let cursor = 24;
  for (const pkt of packets) {
    const tsSec = Math.floor(pkt.timestampMs / 1000);
    const tsUsec = Math.floor((pkt.timestampMs % 1000) * 1000);
    view.setUint32(cursor, tsSec, true);
    view.setUint32(cursor + 4, tsUsec, true);
    view.setUint32(cursor + 8, pkt.rawBytes.length, true);
    view.setUint32(cursor + 12, pkt.rawBytes.length, true);
    out.set(pkt.rawBytes, cursor + 16);
    cursor += 16 + pkt.rawBytes.length;
  }

  return out;
}

export function exportPacketsAsJson(packets: CapturedPacket[]): string {
  return JSON.stringify(
    packets.map((pkt) => ({
      id: pkt.id,
      timestamp: new Date(pkt.timestampMs).toISOString(),
      relativeTimeSec: Number(pkt.relativeTimeSec.toFixed(6)),
      interface: pkt.interfaceName,
      source: {
        ip: pkt.sourceIp,
        hostname: pkt.sourceHost,
        mac: pkt.sourceMac,
        port: pkt.sourcePort,
      },
      destination: {
        ip: pkt.destinationIp,
        hostname: pkt.destinationHost,
        mac: pkt.destinationMac,
        port: pkt.destinationPort,
      },
      protocol: pkt.protocol,
      transport: pkt.transport,
      length: pkt.length,
      ttl: pkt.ttl,
      tcpFlags: pkt.tcpFlags,
      anomaly: pkt.anomaly,
      info: pkt.info,
      layers: pkt.layers.map((l) => ({
        name: l.name,
        summary: l.summary,
        fields: l.fields.map((f) => ({ label: f.label, value: f.value })),
      })),
    })),
    null,
    2
  );
}
