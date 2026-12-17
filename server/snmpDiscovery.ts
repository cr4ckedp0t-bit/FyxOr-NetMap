import crypto from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';

export interface SnmpInterfaceInfo {
  ifIndex: number;
  name: string;
  descr: string;
  operStatus: 'up' | 'down' | 'testing' | 'unknown';
  speedMbps: number | null;
  mac?: string;
}

export interface SnmpNeighborInfo {
  protocol: 'LLDP' | 'CDP';
  localIfIndex: number | null;
  localPort: string;
  remoteName: string;
  remotePort: string;
  remotePlatform?: string;
  remoteIp?: string;
  remoteChassisId?: string;
}

export interface SnmpFdbEntry {
  mac: string;
  ifIndex: number;
  portName: string;
}

export interface SnmpDeviceResult {
  ip: string;
  sysName: string;
  sysDescr: string;
  sysObjectId: string;
  sysLocation?: string;
  sysUptimeSec: number | null;
  role: 'switch' | 'router' | 'firewall' | 'access_point' | 'server' | 'storage' | 'iot';
  vendor?: string;
  os: 'cisco_ios' | 'junos' | 'linux' | 'bsd' | 'windows' | 'embedded' | 'unknown';
  interfaces: SnmpInterfaceInfo[];
  neighbors: SnmpNeighborInfo[];
  fdbEntries: SnmpFdbEntry[];
  latencyMs: number;
}

export interface SnmpDiscoveryResponse {
  queriedCount: number;
  respondedCount: number;
  durationMs: number;
  devices: SnmpDeviceResult[];
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node ASN.1 BER Encoder / Decoder for SNMPv2c (GET / GETNEXT / GETBULK)
// Works cleanly on Node 18+ with zero native dependencies.
// ---------------------------------------------------------------------------

const TAG_INTEGER = 0x02;
const TAG_OCTET_STRING = 0x04;
const TAG_NULL = 0x05;
const TAG_OID = 0x06;
const TAG_SEQUENCE = 0x30;
const TAG_IP_ADDRESS = 0x40;
const TAG_COUNTER32 = 0x41;
const TAG_GAUGE32 = 0x42;
const TAG_TIMETICKS = 0x43;
const TAG_OPAQUE = 0x44;
const TAG_COUNTER64 = 0x46;
const TAG_NO_SUCH_OBJECT = 0x80;
const TAG_NO_SUCH_INSTANCE = 0x81;
const TAG_END_OF_MIB = 0x82;

const PDU_GET = 0xa0;
const PDU_GETNEXT = 0xa1;
const PDU_RESPONSE = 0xa2;
const PDU_GETBULK = 0xa5;

interface BerValue {
  tag: number;
  raw: Buffer;
  value: string | number | Buffer | null;
}

interface Varbind {
  oid: string;
  tag: number;
  raw: Buffer;
  value: string | number | Buffer | null;
}

function encodeLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len]);
  const bytes: number[] = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function encodeTlv(tag: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), encodeLength(payload.length), payload]);
}

function encodeInteger(num: number): Buffer {
  let n = Math.trunc(num);
  if (n === 0) return encodeTlv(TAG_INTEGER, Buffer.from([0]));
  const bytes: number[] = [];
  const negative = n < 0;
  if (negative) {
    while (n !== -1) {
      bytes.unshift(n & 0xff);
      n >>= 8;
    }
    if ((bytes[0] & 0x80) === 0) bytes.unshift(0xff);
  } else {
    while (n > 0) {
      bytes.unshift(n & 0xff);
      n >>>= 8;
    }
    if ((bytes[0] & 0x80) !== 0) bytes.unshift(0x00);
  }
  return encodeTlv(TAG_INTEGER, Buffer.from(bytes));
}

function encodeOctetString(str: string): Buffer {
  return encodeTlv(TAG_OCTET_STRING, Buffer.from(str, 'utf8'));
}

function encodeNull(): Buffer {
  return Buffer.from([TAG_NULL, 0x00]);
}

function encodeOid(oid: string): Buffer {
  const parts = oid
    .replace(/^\./, '')
    .split('.')
    .map((p) => Number(p));
  if (parts.length < 2 || parts.some((p) => !Number.isInteger(p) || p < 0)) {
    throw new Error(`Invalid OID: ${oid}`);
  }
  const out: number[] = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    let val = parts[i];
    if (val < 128) {
      out.push(val);
    } else {
      const sub: number[] = [val & 0x7f];
      val >>>= 7;
      while (val > 0) {
        sub.unshift((val & 0x7f) | 0x80);
        val >>>= 7;
      }
      out.push(...sub);
    }
  }
  return encodeTlv(TAG_OID, Buffer.from(out));
}

function encodeSnmpPacket(
  community: string,
  pduType: number,
  requestId: number,
  oids: string[],
  maxRepetitions = 12
): Buffer {
  const varbindList = Buffer.concat(
    oids.map((oid) => encodeTlv(TAG_SEQUENCE, Buffer.concat([encodeOid(oid), encodeNull()])))
  );
  const pduBody = Buffer.concat([
    encodeInteger(requestId),
    encodeInteger(0), // error-status / non-repeaters
    encodeInteger(pduType === PDU_GETBULK ? maxRepetitions : 0), // error-index / max-repetitions
    encodeTlv(TAG_SEQUENCE, varbindList),
  ]);
  const msgBody = Buffer.concat([
    encodeInteger(1), // SNMPv2c
    encodeOctetString(community),
    encodeTlv(pduType, pduBody),
  ]);
  return encodeTlv(TAG_SEQUENCE, msgBody);
}

function readLength(buf: Buffer, offset: number): { length: number; nextOffset: number } | null {
  if (offset >= buf.length) return null;
  const first = buf[offset];
  if ((first & 0x80) === 0) {
    return { length: first, nextOffset: offset + 1 };
  }
  const numBytes = first & 0x7f;
  if (numBytes === 0 || numBytes > 4 || offset + 1 + numBytes > buf.length) return null;
  let length = 0;
  for (let i = 0; i < numBytes; i++) {
    length = (length << 8) | buf[offset + 1 + i];
  }
  return { length, nextOffset: offset + 1 + numBytes };
}

function readTlv(buf: Buffer, offset: number): { tag: number; payload: Buffer; nextOffset: number } | null {
  if (offset >= buf.length) return null;
  const tag = buf[offset];
  const lenInfo = readLength(buf, offset + 1);
  if (!lenInfo) return null;
  const end = lenInfo.nextOffset + lenInfo.length;
  if (end > buf.length) return null;
  return {
    tag,
    payload: buf.subarray(lenInfo.nextOffset, end),
    nextOffset: end,
  };
}

function decodeSignedInt(buf: Buffer): number {
  if (buf.length === 0) return 0;
  let val = (buf[0] & 0x80) !== 0 ? -1 : 0;
  for (let i = 0; i < buf.length; i++) {
    val = (val << 8) | buf[i];
  }
  return val;
}

function decodeUnsignedInt(buf: Buffer): number {
  let val = 0;
  for (let i = 0; i < buf.length; i++) {
    val = val * 256 + buf[i];
  }
  return val;
}

function decodeOid(buf: Buffer): string {
  if (buf.length === 0 || buf.length > 512) return '';
  const first = buf[0];
  const out: number[] = [Math.floor(first / 40), first % 40];
  let acc = 0;
  let arcBytes = 0;
  for (let i = 1; i < buf.length && out.length < 128; i++) {
    const b = buf[i];
    arcBytes += 1;
    if (arcBytes > 5) return '';
    acc = acc * 128 + (b & 0x7f);
    if ((b & 0x80) === 0) {
      out.push(acc);
      acc = 0;
      arcBytes = 0;
    }
  }
  return out.join('.');
}

function decodeBerValue(tag: number, payload: Buffer): BerValue {
  switch (tag) {
    case TAG_INTEGER:
      return { tag, raw: payload, value: decodeSignedInt(payload) };
    case TAG_COUNTER32:
    case TAG_GAUGE32:
    case TAG_TIMETICKS:
    case TAG_COUNTER64:
      return { tag, raw: payload, value: decodeUnsignedInt(payload) };
    case TAG_OID:
      return { tag, raw: payload, value: decodeOid(payload) };
    case TAG_IP_ADDRESS:
      return {
        tag,
        raw: payload,
        value: payload.length === 4 ? `${payload[0]}.${payload[1]}.${payload[2]}.${payload[3]}` : null,
      };
    case TAG_OCTET_STRING:
    case TAG_OPAQUE:
      return { tag, raw: payload, value: payload.toString('utf8') };
    case TAG_NULL:
    case TAG_NO_SUCH_OBJECT:
    case TAG_NO_SUCH_INSTANCE:
    case TAG_END_OF_MIB:
      return { tag, raw: payload, value: null };
    default:
      return { tag, raw: payload, value: payload };
  }
}

function decodeSnmpResponse(buf: Buffer): { requestId: number; errorStatus: number; varbinds: Varbind[] } | null {
  if (buf.length === 0 || buf.length > 65535) return null;
  const outer = readTlv(buf, 0);
  if (!outer || outer.tag !== TAG_SEQUENCE) return null;

  const ver = readTlv(outer.payload, 0);
  if (!ver) return null;
  const comm = readTlv(outer.payload, ver.nextOffset);
  if (!comm) return null;
  const pdu = readTlv(outer.payload, comm.nextOffset);
  if (!pdu || pdu.tag !== PDU_RESPONSE) return null;

  const reqIdTlv = readTlv(pdu.payload, 0);
  if (!reqIdTlv) return null;
  const errStatusTlv = readTlv(pdu.payload, reqIdTlv.nextOffset);
  if (!errStatusTlv) return null;
  const errIndexTlv = readTlv(pdu.payload, errStatusTlv.nextOffset);
  if (!errIndexTlv) return null;
  const vbListTlv = readTlv(pdu.payload, errIndexTlv.nextOffset);
  if (!vbListTlv || vbListTlv.tag !== TAG_SEQUENCE) return null;

  const varbinds: Varbind[] = [];
  let cursor = 0;
  while (cursor < vbListTlv.payload.length && varbinds.length < 256) {
    const vb = readTlv(vbListTlv.payload, cursor);
    if (!vb || vb.tag !== TAG_SEQUENCE) break;
    cursor = vb.nextOffset;
    const oidTlv = readTlv(vb.payload, 0);
    if (!oidTlv || oidTlv.tag !== TAG_OID) continue;
    const valTlv = readTlv(vb.payload, oidTlv.nextOffset);
    if (!valTlv) continue;
    const decoded = decodeBerValue(valTlv.tag, valTlv.payload);
    varbinds.push({
      oid: decodeOid(oidTlv.payload),
      tag: decoded.tag,
      raw: decoded.raw,
      value: decoded.value,
    });
  }

  return {
    requestId: decodeSignedInt(reqIdTlv.payload),
    errorStatus: decodeSignedInt(errStatusTlv.payload),
    varbinds,
  };
}

class SnmpClient {
  private socket: dgram.Socket;
  private reqCounter = crypto.randomInt(1000, 0x3fffffff);
  private pending = new Map<
    number,
    {
      resolve: (vbs: Varbind[]) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  constructor(
    private host: string,
    private port: number,
    private community: string,
    private timeoutMs: number
  ) {
    this.socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    this.socket.on('message', (msg, rinfo) => {
      // Only accept SNMP responses originating from the queried host and port
      const senderIp = rinfo.address.replace(/^::ffff:/i, '');
      if (senderIp !== this.host || rinfo.port !== this.port) return;
      const parsed = decodeSnmpResponse(msg);
      if (!parsed) return;
      const entry = this.pending.get(parsed.requestId);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(parsed.requestId);
      entry.resolve(parsed.varbinds);
    });
    this.socket.on('error', () => {
      // Handled per-request by timeouts
    });
  }

  private sendPdu(pduType: number, oids: string[], maxRepetitions = 12): Promise<Varbind[]> {
    return new Promise((resolve, reject) => {
      const reqId = ++this.reqCounter;
      let packet: Buffer;
      try {
        packet = encodeSnmpPacket(this.community, pduType, reqId, oids, maxRepetitions);
      } catch (err) {
        reject(err instanceof Error ? err : new Error('SNMP encode error'));
        return;
      }

      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error('SNMP timeout'));
      }, this.timeoutMs);

      this.pending.set(reqId, { resolve, reject, timer });
      this.socket.send(packet, this.port, this.host, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(reqId);
          reject(err);
        }
      });
    });
  }

  async get(oids: string[]): Promise<Varbind[]> {
    try {
      return await this.sendPdu(PDU_GET, oids);
    } catch {
      return [];
    }
  }

  async walk(rootOid: string, maxItems = 96): Promise<Varbind[]> {
    const results: Varbind[] = [];
    const prefix = `${rootOid}.`;
    let currentOid = rootOid;
    let safetySteps = 0;

    while (results.length < maxItems && safetySteps < 20) {
      safetySteps += 1;
      let vbs: Varbind[];
      try {
        vbs = await this.sendPdu(PDU_GETBULK, [currentOid], 12);
      } catch {
        // Fallback to single GETNEXT if device doesn't support GETBULK
        try {
          vbs = await this.sendPdu(PDU_GETNEXT, [currentOid]);
        } catch {
          break;
        }
      }

      if (vbs.length === 0) break;
      let advanced = false;
      for (const vb of vbs) {
        if (
          vb.tag === TAG_END_OF_MIB ||
          vb.tag === TAG_NO_SUCH_OBJECT ||
          vb.tag === TAG_NO_SUCH_INSTANCE
        ) {
          return results;
        }
        if (!vb.oid.startsWith(prefix)) {
          return results;
        }
        if (vb.oid === currentOid) {
          return results;
        }
        results.push(vb);
        currentOid = vb.oid;
        advanced = true;
        if (results.length >= maxItems) break;
      }
      if (!advanced) break;
    }

    return results;
  }

  close(): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
    }
    this.pending.clear();
    try {
      this.socket.close();
    } catch {
      // ignore
    }
  }
}

// ---------------------------------------------------------------------------
// OID Helpers & Inference
// ---------------------------------------------------------------------------

function formatMac(raw: Buffer): string | undefined {
  if (raw.length !== 6) return undefined;
  let allZero = true;
  for (let i = 0; i < 6; i++) {
    if (raw[i] !== 0) {
      allZero = false;
      break;
    }
  }
  if (allZero) return undefined;
  return Array.from(raw)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(':')
    .toUpperCase();
}

function cleanDisplayString(vb: Varbind | undefined): string {
  if (!vb) return '';
  if (vb.tag === TAG_OCTET_STRING) {
    // Detect binary MACs encoded in LLDP PortId / ChassisId
    const printable = vb.raw.every((b) => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126));
    if (!printable && vb.raw.length === 6) {
      return formatMac(vb.raw) ?? '';
    }
    if (!printable) {
      return Array.from(vb.raw)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join(':');
    }
    return vb.raw.toString('utf8').replace(/\0/g, '').trim();
  }
  return vb.value !== null && vb.value !== undefined ? String(vb.value).trim() : '';
}

function inferSnmpVendorAndOs(
  sysDescr: string,
  sysObjectId: string,
  sysServices: number,
  interfaceCount: number
): {
  vendor?: string;
  os: SnmpDeviceResult['os'];
  role: SnmpDeviceResult['role'];
} {
  const lower = sysDescr.toLowerCase();
  let vendor: string | undefined;
  let os: SnmpDeviceResult['os'] = 'unknown';

  if (lower.includes('cisco') || sysObjectId.startsWith('1.3.6.1.4.1.9.')) {
    vendor = 'Cisco';
    os = 'cisco_ios';
  } else if (lower.includes('juniper') || lower.includes('junos') || sysObjectId.startsWith('1.3.6.1.4.1.2636.')) {
    vendor = 'Juniper';
    os = 'junos';
  } else if (lower.includes('ubiquiti') || lower.includes('unifi') || lower.includes('edgeswitch') || lower.includes('edgerouter') || sysObjectId.startsWith('1.3.6.1.4.1.41112.') || sysObjectId.startsWith('1.3.6.1.4.1.4413.')) {
    vendor = 'Ubiquiti';
    os = 'linux';
  } else if (lower.includes('mikrotik') || lower.includes('routeros') || sysObjectId.startsWith('1.3.6.1.4.1.14988.')) {
    vendor = 'MikroTik';
    os = 'linux';
  } else if (lower.includes('aruba') || lower.includes('procurve') || lower.includes('hewlett') || sysObjectId.startsWith('1.3.6.1.4.1.11.')) {
    vendor = 'HPE Aruba';
    os = 'embedded';
  } else if (lower.includes('fortinet') || lower.includes('fortigate') || sysObjectId.startsWith('1.3.6.1.4.1.12356.')) {
    vendor = 'Fortinet';
    os = 'linux';
  } else if (lower.includes('palo alto') || lower.includes('pan-os') || sysObjectId.startsWith('1.3.6.1.4.1.25461.')) {
    vendor = 'Palo Alto';
    os = 'linux';
  } else if (lower.includes('pfsense') || lower.includes('opnsense') || lower.includes('freebsd')) {
    vendor = lower.includes('opnsense') ? 'OPNsense' : lower.includes('pfsense') ? 'pfSense' : 'FreeBSD';
    os = 'bsd';
  } else if (lower.includes('netgear') || sysObjectId.startsWith('1.3.6.1.4.1.4526.')) {
    vendor = 'Netgear';
    os = 'embedded';
  } else if (lower.includes('tp-link') || lower.includes('omada') || sysObjectId.startsWith('1.3.6.1.4.1.11863.')) {
    vendor = 'TP-Link';
    os = 'embedded';
  } else if (lower.includes('synology') || lower.includes('qnap') || lower.includes('truenas')) {
    vendor = lower.includes('synology') ? 'Synology' : lower.includes('qnap') ? 'QNAP' : 'TrueNAS';
    os = lower.includes('truenas') && lower.includes('freebsd') ? 'bsd' : 'linux';
  } else if (lower.includes('windows')) {
    vendor = 'Microsoft';
    os = 'windows';
  } else if (lower.includes('linux')) {
    os = 'linux';
  }

  let role: SnmpDeviceResult['role'] = 'server';
  if (lower.includes('fortigate') || lower.includes('firewall') || lower.includes('pfsense') || lower.includes('opnsense') || lower.includes('pan-os') || lower.includes('asa')) {
    role = 'firewall';
  } else if (lower.includes('access point') || lower.includes('uap') || lower.includes('u6-') || lower.includes('wireless') || lower.includes('ap-')) {
    role = 'access_point';
  } else if (lower.includes('switch') || lower.includes('catalyst') || lower.includes('procurve') || lower.includes('usw') || lower.includes('edgeswitch') || lower.includes('nexus') || ((sysServices & 2) !== 0 && interfaceCount >= 6)) {
    role = 'switch';
  } else if (lower.includes('router') || lower.includes('edgerouter') || lower.includes('routeros') || lower.includes('gateway') || (sysServices & 4) !== 0) {
    role = 'router';
  } else if (lower.includes('synology') || lower.includes('qnap') || lower.includes('truenas') || lower.includes('nas')) {
    role = 'storage';
  } else if (lower.includes('printer') || lower.includes('ups') || lower.includes('camera')) {
    role = 'iot';
  }

  return { vendor, os, role };
}

export async function querySnmpHost(
  ip: string,
  community: string,
  port = 161,
  timeoutMs = 1500
): Promise<SnmpDeviceResult | null> {
  const started = Date.now();
  const client = new SnmpClient(ip, port, community, timeoutMs);

  try {
    // Step 1: System MIB scalar probe
    const sysOids = [
      '1.3.6.1.2.1.1.1.0', // sysDescr
      '1.3.6.1.2.1.1.2.0', // sysObjectID
      '1.3.6.1.2.1.1.3.0', // sysUpTime
      '1.3.6.1.2.1.1.5.0', // sysName
      '1.3.6.1.2.1.1.6.0', // sysLocation
      '1.3.6.1.2.1.1.7.0', // sysServices
    ];

    const sysVbs = await client.get(sysOids);
    if (sysVbs.length === 0) return null;

    const byOid = new Map(sysVbs.map((vb) => [vb.oid, vb]));
    const sysDescr = cleanDisplayString(byOid.get('1.3.6.1.2.1.1.1.0'));
    const sysObjectId = cleanDisplayString(byOid.get('1.3.6.1.2.1.1.2.0'));
    const sysUpTimeRaw = byOid.get('1.3.6.1.2.1.1.3.0')?.value;
    const sysName = cleanDisplayString(byOid.get('1.3.6.1.2.1.1.5.0')) || ip;
    const sysLocation = cleanDisplayString(byOid.get('1.3.6.1.2.1.1.6.0')) || undefined;
    const sysServices = typeof byOid.get('1.3.6.1.2.1.1.7.0')?.value === 'number'
      ? Number(byOid.get('1.3.6.1.2.1.1.7.0')?.value)
      : 0;

    if (!sysDescr && !sysObjectId && sysName === ip) {
      return null;
    }

    const latencyMs = Math.max(1, Date.now() - started);

    // Step 2: Walk IF-MIB, LLDP-MIB, CDP-MIB, and BRIDGE-MIB in parallel
    const [
      ifDescrVbs,
      ifNameVbs,
      ifSpeedVbs,
      ifHighSpeedVbs,
      ifOperVbs,
      ifPhysVbs,
      lldpLocPortVbs,
      lldpRemSysNameVbs,
      lldpRemPortIdVbs,
      lldpRemPortDescVbs,
      lldpRemSysDescVbs,
      lldpRemChassisVbs,
      cdpDeviceIdVbs,
      cdpDevicePortVbs,
      cdpPlatformVbs,
      cdpAddressVbs,
      bridgePortIfVbs,
      fdbPortVbs,
    ] = await Promise.all([
      client.walk('1.3.6.1.2.1.2.2.1.2', 64), // ifDescr
      client.walk('1.3.6.1.2.1.31.1.1.1.1', 64), // ifName
      client.walk('1.3.6.1.2.1.2.2.1.5', 64), // ifSpeed
      client.walk('1.3.6.1.2.1.31.1.1.1.15', 64), // ifHighSpeed (Mbps)
      client.walk('1.3.6.1.2.1.2.2.1.8', 64), // ifOperStatus
      client.walk('1.3.6.1.2.1.2.2.1.6', 64), // ifPhysAddress
      client.walk('1.0.8802.1.1.2.1.3.7.1.3', 64), // lldpLocPortId
      client.walk('1.0.8802.1.1.2.1.4.1.1.9', 64), // lldpRemSysName
      client.walk('1.0.8802.1.1.2.1.4.1.1.7', 64), // lldpRemPortId
      client.walk('1.0.8802.1.1.2.1.4.1.1.8', 64), // lldpRemPortDesc
      client.walk('1.0.8802.1.1.2.1.4.1.1.10', 64), // lldpRemSysDesc
      client.walk('1.0.8802.1.1.2.1.4.1.1.5', 64), // lldpRemChassisId
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.6', 48), // cdpCacheDeviceId
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.7', 48), // cdpCacheDevicePort
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.8', 48), // cdpCachePlatform
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.4', 48), // cdpCacheAddress
      client.walk('1.3.6.1.2.1.17.1.4.1.2', 64), // dot1dBasePortIfIndex
      client.walk('1.3.6.1.2.1.17.4.3.1.2', 96), // dot1dTpFdbPort
    ]);

    // Build interface map by ifIndex
    const ifMap = new Map<number, SnmpInterfaceInfo>();
    const ensureIf = (idx: number): SnmpInterfaceInfo => {
      let item = ifMap.get(idx);
      if (!item) {
        item = {
          ifIndex: idx,
          name: `if${idx}`,
          descr: `if${idx}`,
          operStatus: 'unknown',
          speedMbps: null,
        };
        ifMap.set(idx, item);
      }
      return item;
    };

    const tailInt = (oid: string): number | null => {
      const last = oid.split('.').pop();
      const n = Number(last);
      return Number.isInteger(n) && n >= 0 ? n : null;
    };

    for (const vb of ifDescrVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const item = ensureIf(idx);
      const val = cleanDisplayString(vb);
      if (val) {
        item.descr = val;
        if (item.name === `if${idx}`) item.name = val;
      }
    }
    for (const vb of ifNameVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const val = cleanDisplayString(vb);
      if (val) ensureIf(idx).name = val;
    }
    for (const vb of ifSpeedVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const bps = typeof vb.value === 'number' ? vb.value : 0;
      if (bps > 0) ensureIf(idx).speedMbps = Math.round(bps / 1_000_000);
    }
    for (const vb of ifHighSpeedVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const mbps = typeof vb.value === 'number' ? vb.value : 0;
      if (mbps > 0) ensureIf(idx).speedMbps = mbps;
    }
    for (const vb of ifOperVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const code = typeof vb.value === 'number' ? vb.value : 0;
      ensureIf(idx).operStatus = code === 1 ? 'up' : code === 2 ? 'down' : code === 3 ? 'testing' : 'unknown';
    }
    for (const vb of ifPhysVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const mac = formatMac(vb.raw);
      if (mac) ensureIf(idx).mac = mac;
    }

    const interfaces = Array.from(ifMap.values())
      .filter((i) => !/^lo\d*$/i.test(i.name) && !/loopback/i.test(i.descr))
      .sort((a, b) => a.ifIndex - b.ifIndex)
      .slice(0, 64);

    // Build LLDP local port map
    const lldpLocPorts = new Map<number, string>();
    for (const vb of lldpLocPortVbs) {
      const idx = tailInt(vb.oid);
      if (idx !== null) {
        lldpLocPorts.set(idx, cleanDisplayString(vb));
      }
    }

    // Parse LLDP neighbors (suffix is timeMark.localPortNum.remIndex)
    const lldpByKey = new Map<string, Partial<SnmpNeighborInfo>>();
    const lldpSuffix = (oid: string, root: string): { key: string; localPortNum: number | null } | null => {
      if (!oid.startsWith(`${root}.`)) return null;
      const suffix = oid.slice(root.length + 1);
      const parts = suffix.split('.');
      if (parts.length < 3) return null;
      const localPortNum = Number(parts[1]);
      return {
        key: `${parts[1]}.${parts[2]}`,
        localPortNum: Number.isInteger(localPortNum) ? localPortNum : null,
      };
    };

    const ensureLldp = (key: string, localPortNum: number | null) => {
      let item = lldpByKey.get(key);
      if (!item) {
        const localPort =
          (localPortNum !== null ? lldpLocPorts.get(localPortNum) || ifMap.get(localPortNum)?.name : undefined) ||
          (localPortNum !== null ? `Port ${localPortNum}` : 'Unknown');
        item = {
          protocol: 'LLDP',
          localIfIndex: localPortNum,
          localPort,
        };
        lldpByKey.set(key, item);
      }
      return item;
    };

    for (const vb of lldpRemSysNameVbs) {
      const meta = lldpSuffix(vb.oid, '1.0.8802.1.1.2.1.4.1.1.9');
      if (!meta) continue;
      ensureLldp(meta.key, meta.localPortNum).remoteName = cleanDisplayString(vb);
    }
    for (const vb of lldpRemPortIdVbs) {
      const meta = lldpSuffix(vb.oid, '1.0.8802.1.1.2.1.4.1.1.7');
      if (!meta) continue;
      ensureLldp(meta.key, meta.localPortNum).remotePort = cleanDisplayString(vb);
    }
    for (const vb of lldpRemPortDescVbs) {
      const meta = lldpSuffix(vb.oid, '1.0.8802.1.1.2.1.4.1.1.8');
      if (!meta) continue;
      const entry = ensureLldp(meta.key, meta.localPortNum);
      if (!entry.remotePort) entry.remotePort = cleanDisplayString(vb);
    }
    for (const vb of lldpRemSysDescVbs) {
      const meta = lldpSuffix(vb.oid, '1.0.8802.1.1.2.1.4.1.1.10');
      if (!meta) continue;
      ensureLldp(meta.key, meta.localPortNum).remotePlatform = cleanDisplayString(vb).slice(0, 120);
    }
    for (const vb of lldpRemChassisVbs) {
      const meta = lldpSuffix(vb.oid, '1.0.8802.1.1.2.1.4.1.1.5');
      if (!meta) continue;
      ensureLldp(meta.key, meta.localPortNum).remoteChassisId = cleanDisplayString(vb);
    }

    // Parse CDP neighbors (suffix is ifIndex.deviceIndex)
    const cdpByKey = new Map<string, Partial<SnmpNeighborInfo>>();
    const cdpSuffix = (oid: string, root: string): { key: string; ifIndex: number | null } | null => {
      if (!oid.startsWith(`${root}.`)) return null;
      const parts = oid.slice(root.length + 1).split('.');
      if (parts.length < 2) return null;
      const ifIndex = Number(parts[0]);
      return {
        key: `${parts[0]}.${parts[1]}`,
        ifIndex: Number.isInteger(ifIndex) ? ifIndex : null,
      };
    };

    const ensureCdp = (key: string, ifIndex: number | null) => {
      let item = cdpByKey.get(key);
      if (!item) {
        item = {
          protocol: 'CDP',
          localIfIndex: ifIndex,
          localPort: (ifIndex !== null ? ifMap.get(ifIndex)?.name : undefined) || (ifIndex !== null ? `if${ifIndex}` : 'Unknown'),
        };
        cdpByKey.set(key, item);
      }
      return item;
    };

    for (const vb of cdpDeviceIdVbs) {
      const meta = cdpSuffix(vb.oid, '1.3.6.1.4.1.9.9.23.1.2.1.1.6');
      if (!meta) continue;
      ensureCdp(meta.key, meta.ifIndex).remoteName = cleanDisplayString(vb);
    }
    for (const vb of cdpDevicePortVbs) {
      const meta = cdpSuffix(vb.oid, '1.3.6.1.4.1.9.9.23.1.2.1.1.7');
      if (!meta) continue;
      ensureCdp(meta.key, meta.ifIndex).remotePort = cleanDisplayString(vb);
    }
    for (const vb of cdpPlatformVbs) {
      const meta = cdpSuffix(vb.oid, '1.3.6.1.4.1.9.9.23.1.2.1.1.8');
      if (!meta) continue;
      ensureCdp(meta.key, meta.ifIndex).remotePlatform = cleanDisplayString(vb).slice(0, 120);
    }
    for (const vb of cdpAddressVbs) {
      const meta = cdpSuffix(vb.oid, '1.3.6.1.4.1.9.9.23.1.2.1.1.4');
      if (!meta) continue;
      if (vb.raw.length === 4) {
        ensureCdp(meta.key, meta.ifIndex).remoteIp = `${vb.raw[0]}.${vb.raw[1]}.${vb.raw[2]}.${vb.raw[3]}`;
      }
    }

    const neighbors: SnmpNeighborInfo[] = [];
    for (const item of [...lldpByKey.values(), ...cdpByKey.values()]) {
      const remoteName = (item.remoteName || item.remoteChassisId || item.remoteIp || '').trim();
      if (!remoteName) continue;
      neighbors.push({
        protocol: item.protocol ?? 'LLDP',
        localIfIndex: item.localIfIndex ?? null,
        localPort: item.localPort || 'Unknown',
        remoteName,
        remotePort: item.remotePort || 'port',
        remotePlatform: item.remotePlatform,
        remoteIp: item.remoteIp,
        remoteChassisId: item.remoteChassisId,
      });
    }

    // Parse BRIDGE-MIB MAC forwarding table (dot1dTpFdbPort)
    const bridgePortToIfIndex = new Map<number, number>();
    for (const vb of bridgePortIfVbs) {
      const bridgePort = tailInt(vb.oid);
      const ifIndex = typeof vb.value === 'number' ? vb.value : null;
      if (bridgePort !== null && ifIndex !== null) {
        bridgePortToIfIndex.set(bridgePort, ifIndex);
      }
    }

    const fdbEntries: SnmpFdbEntry[] = [];
    const fdbPrefix = '1.3.6.1.2.1.17.4.3.1.2.';
    for (const vb of fdbPortVbs) {
      if (!vb.oid.startsWith(fdbPrefix)) continue;
      const octets = vb.oid
        .slice(fdbPrefix.length)
        .split('.')
        .map((n) => Number(n));
      if (octets.length !== 6 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) continue;
      const bridgePort = typeof vb.value === 'number' ? vb.value : 0;
      if (bridgePort <= 0) continue;
      const ifIndex = bridgePortToIfIndex.get(bridgePort) ?? bridgePort;
      const mac = octets.map((o) => o.toString(16).padStart(2, '0')).join(':').toUpperCase();
      fdbEntries.push({
        mac,
        ifIndex,
        portName: ifMap.get(ifIndex)?.name ?? `Port ${ifIndex}`,
      });
    }

    const { vendor, os, role } = inferSnmpVendorAndOs(sysDescr, sysObjectId, sysServices, interfaces.length);

    return {
      ip,
      sysName,
      sysDescr: sysDescr.slice(0, 240),
      sysObjectId,
      sysLocation,
      sysUptimeSec: typeof sysUpTimeRaw === 'number' ? Math.floor(sysUpTimeRaw / 100) : null,
      role,
      vendor,
      os,
      interfaces,
      neighbors,
      fdbEntries: fdbEntries.slice(0, 96),
      latencyMs,
    };
  } finally {
    client.close();
  }
}

export async function runSnmpSweep(
  ips: string[],
  community: string,
  port = 161,
  timeoutMs = 1500
): Promise<SnmpDiscoveryResponse> {
  const started = Date.now();
  const limitedIps = ips.slice(0, 64);
  const devices: SnmpDeviceResult[] = [];

  const concurrency = 16;
  for (let i = 0; i < limitedIps.length; i += concurrency) {
    const batch = limitedIps.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map((ip) => querySnmpHost(ip, community, port, timeoutMs).catch(() => null))
    );
    for (const dev of settled) {
      if (dev) devices.push(dev);
    }
  }

  return {
    queriedCount: limitedIps.length,
    respondedCount: devices.length,
    durationMs: Math.max(1, Date.now() - started),
    devices,
  };
}
