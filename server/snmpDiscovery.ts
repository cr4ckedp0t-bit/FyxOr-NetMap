import crypto from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';

export type SnmpVersion = '2c' | '3';
export type SnmpSecurityLevel = 'noAuthNoPriv' | 'authNoPriv' | 'authPriv';
export type SnmpAuthProtocol = 'SHA256' | 'SHA1' | 'MD5';
export type SnmpPrivProtocol = 'AES128' | 'NONE';

export interface SnmpAuthOptions {
  version: SnmpVersion;
  community?: string;
  username?: string;
  securityLevel?: SnmpSecurityLevel;
  authProtocol?: SnmpAuthProtocol;
  authPassword?: string;
  privProtocol?: SnmpPrivProtocol;
  privPassword?: string;
  contextName?: string;
}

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
  snmpVersion: SnmpVersion;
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
  snmpVersion: SnmpVersion;
  devices: SnmpDeviceResult[];
}

export interface SnmpInterfaceCounterSample {
  ifIndex: number;
  name: string;
  operStatus: 'up' | 'down' | 'testing' | 'unknown';
  speedMbps: number | null;
  inOctets: bigint;
  outOctets: bigint;
  is64Bit: boolean;
}

export interface SnmpHostTelemetryResult {
  ip: string;
  cpuPct: number | null;
  memPct: number | null;
  sysUptimeSec: number | null;
  interfaces: SnmpInterfaceCounterSample[];
  latencyMs: number;
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node ASN.1 BER Encoder / Decoder for SNMPv2c & SNMPv3 (USM)
// Works cleanly on Node 18.19+ with zero native dependencies.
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
const PDU_REPORT = 0xa8;

const SNMPV3_MSG_FLAG_AUTH = 0x01;
const SNMPV3_MSG_FLAG_PRIV = 0x02;
const SNMPV3_MSG_FLAG_REPORTABLE = 0x04;
const SNMPV3_SECURITY_MODEL_USM = 3;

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

interface ParsedSnmpMessage {
  version: number;
  msgId?: number;
  requestId: number;
  pduType: number;
  errorStatus: number;
  varbinds: Varbind[];
  engineId?: Buffer;
  engineBoots?: number;
  engineTime?: number;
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

function encodeOctetString(input: string | Buffer): Buffer {
  return encodeTlv(TAG_OCTET_STRING, Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8'));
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

function encodePdu(pduType: number, requestId: number, oids: string[], maxRepetitions = 12): Buffer {
  const varbindList = Buffer.concat(
    oids.map((oid) => encodeTlv(TAG_SEQUENCE, Buffer.concat([encodeOid(oid), encodeNull()])))
  );
  const pduBody = Buffer.concat([
    encodeInteger(requestId),
    encodeInteger(0), // error-status / non-repeaters
    encodeInteger(pduType === PDU_GETBULK ? maxRepetitions : 0), // error-index / max-repetitions
    encodeTlv(TAG_SEQUENCE, varbindList),
  ]);
  return encodeTlv(pduType, pduBody);
}

function encodeSnmpV2Packet(
  community: string,
  pduType: number,
  requestId: number,
  oids: string[],
  maxRepetitions = 12
): Buffer {
  const msgBody = Buffer.concat([
    encodeInteger(1), // SNMPv2c
    encodeOctetString(community),
    encodePdu(pduType, requestId, oids, maxRepetitions),
  ]);
  return encodeTlv(TAG_SEQUENCE, msgBody);
}

// ---------------------------------------------------------------------------
// RFC 3414 / RFC 7860 / RFC 3826 SNMPv3 USM Key Localization, HMAC, AES-128-CFB
// ---------------------------------------------------------------------------

function getAuthAlgoSpec(proto: SnmpAuthProtocol): { hashAlg: 'sha256' | 'sha1' | 'md5'; macLen: number } {
  switch (proto) {
    case 'SHA256':
      return { hashAlg: 'sha256', macLen: 24 };
    case 'MD5':
      return { hashAlg: 'md5', macLen: 12 };
    case 'SHA1':
    default:
      return { hashAlg: 'sha1', macLen: 12 };
  }
}

function deriveMasterKey(passphrase: string, hashAlg: 'sha256' | 'sha1' | 'md5'): Buffer {
  const passBuf = Buffer.from(passphrase, 'utf8');
  if (passBuf.length === 0) {
    throw new Error('SNMPv3 passphrase cannot be empty');
  }

  // Build an ~64 KiB repeating chunk so hashing 1,048,576 bytes takes < 3ms
  const repeats = Math.max(1, Math.floor(65536 / passBuf.length));
  const chunk = Buffer.allocUnsafe(passBuf.length * repeats);
  for (let i = 0; i < repeats; i++) {
    passBuf.copy(chunk, i * passBuf.length);
  }

  const hash = crypto.createHash(hashAlg);
  let remaining = 1_048_576;
  while (remaining > 0) {
    if (remaining >= chunk.length) {
      hash.update(chunk);
      remaining -= chunk.length;
    } else {
      hash.update(chunk.subarray(0, remaining));
      remaining = 0;
    }
  }
  return hash.digest();
}

function deriveLocalizedKey(
  passphrase: string,
  engineId: Buffer,
  hashAlg: 'sha256' | 'sha1' | 'md5'
): Buffer {
  const ku = deriveMasterKey(passphrase, hashAlg);
  return crypto.createHash(hashAlg).update(ku).update(engineId).update(ku).digest();
}

function computeUsmHmac(
  hashAlg: 'sha256' | 'sha1' | 'md5',
  macLen: number,
  authKey: Buffer,
  message: Buffer
): Buffer {
  return crypto.createHmac(hashAlg, authKey).update(message).digest().subarray(0, macLen);
}

function encryptAes128Cfb(
  privKey: Buffer,
  engineBoots: number,
  engineTime: number,
  salt: Buffer,
  plaintext: Buffer
): Buffer {
  const key = privKey.subarray(0, 16);
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(engineBoots >>> 0, 0);
  iv.writeUInt32BE(engineTime >>> 0, 4);
  salt.copy(iv, 8, 0, 8);
  const cipher = crypto.createCipheriv('aes-128-cfb', key, iv);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

function decryptAes128Cfb(
  privKey: Buffer,
  engineBoots: number,
  engineTime: number,
  salt: Buffer,
  ciphertext: Buffer
): Buffer {
  const key = privKey.subarray(0, 16);
  const iv = Buffer.alloc(16);
  iv.writeUInt32BE(engineBoots >>> 0, 0);
  iv.writeUInt32BE(engineTime >>> 0, 4);
  salt.copy(iv, 8, 0, 8);
  const decipher = crypto.createDecipheriv('aes-128-cfb', key, iv);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

interface SnmpV3SessionKeys {
  engineId: Buffer;
  engineBoots: number;
  engineTime: number;
  engineTimeSyncedAtMs: number;
  authKey?: Buffer;
  privKey?: Buffer;
  hashAlg: 'sha256' | 'sha1' | 'md5';
  macLen: number;
  saltCounter: number;
  saltPrefix: Buffer;
}

function encodeSnmpV3Packet(params: {
  msgId: number;
  requestId: number;
  pduType: number;
  oids: string[];
  maxRepetitions?: number;
  username: string;
  securityLevel: SnmpSecurityLevel;
  contextName: string;
  engineId: Buffer;
  engineBoots: number;
  engineTime: number;
  authKey?: Buffer;
  privKey?: Buffer;
  hashAlg?: 'sha256' | 'sha1' | 'md5';
  macLen?: number;
  privSalt?: Buffer;
}): Buffer {
  const useAuth = params.securityLevel === 'authNoPriv' || params.securityLevel === 'authPriv';
  const usePriv = params.securityLevel === 'authPriv';
  const macLen = useAuth ? (params.macLen ?? 12) : 0;

  let flags = SNMPV3_MSG_FLAG_REPORTABLE;
  if (useAuth) flags |= SNMPV3_MSG_FLAG_AUTH;
  if (usePriv) flags |= SNMPV3_MSG_FLAG_PRIV;

  const headerData = encodeTlv(
    TAG_SEQUENCE,
    Buffer.concat([
      encodeInteger(params.msgId),
      encodeInteger(65507),
      encodeOctetString(Buffer.from([flags])),
      encodeInteger(SNMPV3_SECURITY_MODEL_USM),
    ])
  );

  const pdu = encodePdu(params.pduType, params.requestId, params.oids, params.maxRepetitions ?? 12);
  const scopedPdu = encodeTlv(
    TAG_SEQUENCE,
    Buffer.concat([
      encodeOctetString(params.engineId),
      encodeOctetString(params.contextName),
      pdu,
    ])
  );

  let privParams: Buffer = Buffer.alloc(0);
  let msgData = scopedPdu;
  if (usePriv) {
    if (!params.privKey || !params.privSalt) {
      throw new Error('Missing SNMPv3 privacy key or salt');
    }
    privParams = params.privSalt;
    const encrypted = encryptAes128Cfb(
      params.privKey,
      params.engineBoots,
      params.engineTime,
      privParams,
      scopedPdu
    );
    msgData = encodeOctetString(encrypted);
  }

  // Use a unique non-zero placeholder pattern? No: RFC 3414 requires all-zero placeholder for HMAC.
  // Track exact offset of the authParams bytes inside the final packet cleanly!
  const authPlaceholder = Buffer.alloc(macLen, 0);
  const usmBeforeAuth = Buffer.concat([
    encodeOctetString(params.engineId),
    encodeInteger(params.engineBoots),
    encodeInteger(params.engineTime),
    encodeOctetString(params.username),
  ]);
  const authTlvHeader = Buffer.concat([Buffer.from([TAG_OCTET_STRING]), encodeLength(macLen)]);
  const usmAfterAuth = encodeOctetString(privParams);

  const usmSeqPayload = Buffer.concat([usmBeforeAuth, authTlvHeader, authPlaceholder, usmAfterAuth]);
  const usmSeq = encodeTlv(TAG_SEQUENCE, usmSeqPayload);
  const usmSeqHeaderLen = usmSeq.length - usmSeqPayload.length;
  const secParamsTlv = encodeOctetString(usmSeq);
  const secParamsHeaderLen = secParamsTlv.length - usmSeq.length;

  const versionTlv = encodeInteger(3);
  const msgBody = Buffer.concat([versionTlv, headerData, secParamsTlv, msgData]);
  const fullPacket = encodeTlv(TAG_SEQUENCE, msgBody);

  if (useAuth) {
    if (!params.authKey || !params.hashAlg) {
      throw new Error('Missing SNMPv3 auth key');
    }
    const outerHeaderLen = fullPacket.length - msgBody.length;
    const authValueOffset =
      outerHeaderLen +
      versionTlv.length +
      headerData.length +
      secParamsHeaderLen +
      usmSeqHeaderLen +
      usmBeforeAuth.length +
      authTlvHeader.length;

    const mac = computeUsmHmac(params.hashAlg, macLen, params.authKey, fullPacket);
    mac.copy(fullPacket, authValueOffset, 0, macLen);
  }

  return fullPacket;
}

// ---------------------------------------------------------------------------
// ASN.1 BER Decoding
// ---------------------------------------------------------------------------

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
    length = length * 256 + buf[offset + 1 + i];
  }
  if (!Number.isSafeInteger(length) || length < 0) return null;
  return { length, nextOffset: offset + 1 + numBytes };
}

function readTlv(
  buf: Buffer,
  offset: number
): { tag: number; payload: Buffer; payloadStart: number; nextOffset: number } | null {
  if (offset < 0 || offset >= buf.length) return null;
  const tag = buf[offset];
  const lenInfo = readLength(buf, offset + 1);
  if (!lenInfo) return null;
  const end = lenInfo.nextOffset + lenInfo.length;
  if (end < lenInfo.nextOffset || end > buf.length) return null;
  return {
    tag,
    payload: buf.subarray(lenInfo.nextOffset, end),
    payloadStart: lenInfo.nextOffset,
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

function decodeBigUint(buf: Buffer): bigint {
  let val = 0n;
  for (let i = 0; i < buf.length; i++) {
    val = (val << 8n) | BigInt(buf[i]);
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

function decodePduBody(pduTag: number, payload: Buffer): {
  requestId: number;
  pduType: number;
  errorStatus: number;
  varbinds: Varbind[];
} | null {
  if (pduTag !== PDU_RESPONSE && pduTag !== PDU_REPORT) return null;
  const reqIdTlv = readTlv(payload, 0);
  if (!reqIdTlv) return null;
  const errStatusTlv = readTlv(payload, reqIdTlv.nextOffset);
  if (!errStatusTlv) return null;
  const errIndexTlv = readTlv(payload, errStatusTlv.nextOffset);
  if (!errIndexTlv) return null;
  const vbListTlv = readTlv(payload, errIndexTlv.nextOffset);
  if (!vbListTlv || vbListTlv.tag !== TAG_SEQUENCE) return null;

  const varbinds: Varbind[] = [];
  let cursor = 0;
  while (cursor < vbListTlv.payload.length && varbinds.length < 256) {
    const vb = readTlv(vbListTlv.payload, cursor);
    if (!vb || vb.tag !== TAG_SEQUENCE || vb.nextOffset <= cursor) break;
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
    pduType: pduTag,
    errorStatus: decodeSignedInt(errStatusTlv.payload),
    varbinds,
  };
}

function decodeSnmpResponse(
  buf: Buffer,
  v3Session?: {
    securityLevel: SnmpSecurityLevel;
    keys: SnmpV3SessionKeys | null;
    allowUnauthenticatedReport?: boolean;
  }
): ParsedSnmpMessage | null {
  if (buf.length === 0 || buf.length > 65535) return null;
  const outer = readTlv(buf, 0);
  if (!outer || outer.tag !== TAG_SEQUENCE) return null;

  const ver = readTlv(outer.payload, 0);
  if (!ver || ver.tag !== TAG_INTEGER) return null;
  const version = decodeSignedInt(ver.payload);

  // SNMPv2c (1) or SNMPv1 (0)
  if (version === 1 || version === 0) {
    const comm = readTlv(outer.payload, ver.nextOffset);
    if (!comm) return null;
    const pdu = readTlv(outer.payload, comm.nextOffset);
    if (!pdu) return null;
    const decoded = decodePduBody(pdu.tag, pdu.payload);
    if (!decoded) return null;
    return {
      version,
      ...decoded,
    };
  }

  // SNMPv3 (3)
  if (version === 3) {
    const headerTlv = readTlv(outer.payload, ver.nextOffset);
    if (!headerTlv || headerTlv.tag !== TAG_SEQUENCE) return null;
    const msgIdTlv = readTlv(headerTlv.payload, 0);
    if (!msgIdTlv) return null;
    const maxSizeTlv = readTlv(headerTlv.payload, msgIdTlv.nextOffset);
    if (!maxSizeTlv) return null;
    const flagsTlv = readTlv(headerTlv.payload, maxSizeTlv.nextOffset);
    if (!flagsTlv || flagsTlv.payload.length < 1) return null;
    const msgId = decodeSignedInt(msgIdTlv.payload);
    const msgFlags = flagsTlv.payload[0];
    const hasAuthFlag = (msgFlags & SNMPV3_MSG_FLAG_AUTH) !== 0;
    const hasPrivFlag = (msgFlags & SNMPV3_MSG_FLAG_PRIV) !== 0;

    const secParamsTlv = readTlv(outer.payload, headerTlv.nextOffset);
    if (!secParamsTlv || secParamsTlv.tag !== TAG_OCTET_STRING) return null;
    const usmSeq = readTlv(secParamsTlv.payload, 0);
    if (!usmSeq || usmSeq.tag !== TAG_SEQUENCE) return null;

    const engIdTlv = readTlv(usmSeq.payload, 0);
    if (!engIdTlv) return null;
    const engBootsTlv = readTlv(usmSeq.payload, engIdTlv.nextOffset);
    if (!engBootsTlv) return null;
    const engTimeTlv = readTlv(usmSeq.payload, engBootsTlv.nextOffset);
    if (!engTimeTlv) return null;
    const userTlv = readTlv(usmSeq.payload, engTimeTlv.nextOffset);
    if (!userTlv) return null;
    const authParamsTlv = readTlv(usmSeq.payload, userTlv.nextOffset);
    if (!authParamsTlv) return null;
    const privParamsTlv = readTlv(usmSeq.payload, authParamsTlv.nextOffset);
    if (!privParamsTlv) return null;

    const engineId = Buffer.from(engIdTlv.payload);
    const engineBoots = Math.max(0, decodeSignedInt(engBootsTlv.payload));
    const engineTime = Math.max(0, decodeSignedInt(engTimeTlv.payload));

    // Verify HMAC if auth is expected or present on non-discovery packets
    const expectAuth =
      v3Session &&
      (v3Session.securityLevel === 'authNoPriv' || v3Session.securityLevel === 'authPriv');
    if (expectAuth && hasAuthFlag && v3Session?.keys?.authKey) {
      const macLen = v3Session.keys.macLen;
      if (authParamsTlv.payload.length !== macLen) return null;
      const authAbsOffset =
        outer.payloadStart +
        secParamsTlv.payloadStart +
        usmSeq.payloadStart +
        authParamsTlv.payloadStart;
      if (authAbsOffset < 0 || authAbsOffset + macLen > buf.length) return null;
      const copy = Buffer.from(buf);
      copy.fill(0, authAbsOffset, authAbsOffset + macLen);
      const expectedMac = computeUsmHmac(
        v3Session.keys.hashAlg,
        macLen,
        v3Session.keys.authKey,
        copy
      );
      if (!crypto.timingSafeEqual(authParamsTlv.payload, expectedMac)) {
        return null;
      }
    }

    const msgDataTlv = readTlv(outer.payload, secParamsTlv.nextOffset);
    if (!msgDataTlv) return null;

    let scopedPduBuf: Buffer;
    if (hasPrivFlag) {
      if (msgDataTlv.tag !== TAG_OCTET_STRING || !v3Session?.keys?.privKey || privParamsTlv.payload.length !== 8) {
        return null;
      }
      try {
        scopedPduBuf = decryptAes128Cfb(
          v3Session.keys.privKey,
          engineBoots,
          engineTime,
          privParamsTlv.payload,
          msgDataTlv.payload
        );
      } catch {
        return null;
      }
    } else {
      if (msgDataTlv.tag !== TAG_SEQUENCE) return null;
      scopedPduBuf = outer.payload.subarray(secParamsTlv.nextOffset, msgDataTlv.nextOffset);
    }

    const scopedSeq = readTlv(scopedPduBuf, 0);
    if (!scopedSeq || scopedSeq.tag !== TAG_SEQUENCE) return null;
    const ctxEngTlv = readTlv(scopedSeq.payload, 0);
    if (!ctxEngTlv) return null;
    const ctxNameTlv = readTlv(scopedSeq.payload, ctxEngTlv.nextOffset);
    if (!ctxNameTlv) return null;
    const pduTlv = readTlv(scopedSeq.payload, ctxNameTlv.nextOffset);
    if (!pduTlv) return null;

    const decoded = decodePduBody(pduTlv.tag, pduTlv.payload);
    if (!decoded) return null;

    // Enforce authentication and verified HMAC key on non-report responses if auth is required
    if (expectAuth && decoded.pduType !== PDU_REPORT && (!hasAuthFlag || !v3Session?.keys?.authKey)) {
      return null;
    }
    if (
      v3Session?.securityLevel === 'authPriv' &&
      decoded.pduType !== PDU_REPORT &&
      !hasPrivFlag
    ) {
      return null;
    }

    return {
      version: 3,
      msgId,
      engineId,
      engineBoots,
      engineTime,
      ...decoded,
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Unified SNMPv2c + SNMPv3 Client
// ---------------------------------------------------------------------------

function normalizeAuthOptions(auth: string | SnmpAuthOptions): SnmpAuthOptions {
  if (typeof auth === 'string') {
    return { version: '2c', community: auth || 'public' };
  }
  if (auth.version === '3') {
    const securityLevel: SnmpSecurityLevel =
      auth.securityLevel === 'authPriv'
        ? 'authPriv'
        : auth.securityLevel === 'authNoPriv'
          ? 'authNoPriv'
          : 'noAuthNoPriv';
    return {
      version: '3',
      username: (auth.username || '').trim(),
      securityLevel,
      authProtocol:
        auth.authProtocol === 'SHA256' || auth.authProtocol === 'MD5' ? auth.authProtocol : 'SHA1',
      authPassword: auth.authPassword || '',
      privProtocol: securityLevel === 'authPriv' ? 'AES128' : 'NONE',
      privPassword: auth.privPassword || '',
      contextName: (auth.contextName || '').trim(),
    };
  }
  return {
    version: '2c',
    community: (auth.community || 'public').trim() || 'public',
  };
}

class SnmpClient {
  private socket: dgram.Socket;
  private reqCounter = crypto.randomInt(1000, 0x3fffffff);
  private msgCounter = crypto.randomInt(1000, 0x3fffffff);
  private v3Keys: SnmpV3SessionKeys | null = null;
  private v3DiscoveryPromise: Promise<boolean> | null = null;
  private auth: SnmpAuthOptions;

  private pending = new Map<
    number,
    {
      resolve: (msg: ParsedSnmpMessage) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();

  constructor(
    private host: string,
    private port: number,
    auth: string | SnmpAuthOptions,
    private timeoutMs: number
  ) {
    this.auth = normalizeAuthOptions(auth);
    this.socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    this.socket.on('message', (msg, rinfo) => {
      // Only accept SNMP responses originating from the queried host and port
      const senderIp = rinfo.address.replace(/^::ffff:/i, '');
      if (senderIp !== this.host || rinfo.port !== this.port) return;
      const parsed = decodeSnmpResponse(
        msg,
        this.auth.version === '3'
          ? {
              securityLevel: this.auth.securityLevel ?? 'noAuthNoPriv',
              keys: this.v3Keys,
              allowUnauthenticatedReport: true,
            }
          : undefined
      );
      if (!parsed) return;

      // Match by msgId for SNMPv3 reports/responses (reports often have requestId 0) or requestId
      const lookupKey =
        this.auth.version === '3' && parsed.msgId !== undefined
          ? parsed.msgId
          : parsed.requestId;
      const entry = this.pending.get(lookupKey) ?? this.pending.get(parsed.requestId);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(lookupKey);
      this.pending.delete(parsed.requestId);
      entry.resolve(parsed);
    });
    this.socket.on('error', () => {
      // Handled per-request by timeouts
    });
  }

  private getCurrentEngineTime(): number {
    if (!this.v3Keys) return 0;
    const elapsedSec = Math.floor((Date.now() - this.v3Keys.engineTimeSyncedAtMs) / 1000);
    return this.v3Keys.engineTime + Math.max(0, elapsedSec);
  }

  private nextPrivSalt(): Buffer {
    if (!this.v3Keys) return crypto.randomBytes(8);
    this.v3Keys.saltCounter = (this.v3Keys.saltCounter + 1) >>> 0;
    const salt = Buffer.alloc(8);
    this.v3Keys.saltPrefix.copy(salt, 0, 0, 4);
    salt.writeUInt32BE(this.v3Keys.saltCounter, 4);
    return salt;
  }

  private async ensureV3EngineDiscovered(): Promise<boolean> {
    if (this.auth.version !== '3') return true;
    if (this.v3Keys) return true;
    if (this.v3DiscoveryPromise) return this.v3DiscoveryPromise;

    this.v3DiscoveryPromise = (async () => {
      const msgId = ++this.msgCounter;
      const reqId = ++this.reqCounter;
      const discoveryPacket = encodeSnmpV3Packet({
        msgId,
        requestId: reqId,
        pduType: PDU_GET,
        oids: [],
        username: '',
        securityLevel: 'noAuthNoPriv',
        contextName: '',
        engineId: Buffer.alloc(0),
        engineBoots: 0,
        engineTime: 0,
      });

      try {
        const reply = await this.sendRawPacket(msgId, discoveryPacket);
        if (!reply.engineId || reply.engineId.length === 0) return false;

        const secLevel = this.auth.securityLevel ?? 'noAuthNoPriv';
        const authProto = this.auth.authProtocol ?? 'SHA1';
        const { hashAlg, macLen } = getAuthAlgoSpec(authProto);

        let authKey: Buffer | undefined;
        let privKey: Buffer | undefined;
        if (secLevel === 'authNoPriv' || secLevel === 'authPriv') {
          if (!this.auth.authPassword) return false;
          authKey = deriveLocalizedKey(this.auth.authPassword, reply.engineId, hashAlg);
        }
        if (secLevel === 'authPriv') {
          const privPass = this.auth.privPassword || this.auth.authPassword || '';
          if (!privPass) return false;
          privKey = deriveLocalizedKey(privPass, reply.engineId, hashAlg);
        }

        this.v3Keys = {
          engineId: reply.engineId,
          engineBoots: reply.engineBoots ?? 0,
          engineTime: reply.engineTime ?? 0,
          engineTimeSyncedAtMs: Date.now(),
          authKey,
          privKey,
          hashAlg,
          macLen,
          saltCounter: crypto.randomInt(1, 0x7fffffff),
          saltPrefix: crypto.randomBytes(4),
        };
        return true;
      } catch {
        return false;
      }
    })();

    return this.v3DiscoveryPromise;
  }

  private sendRawPacket(matchId: number, packet: Buffer): Promise<ParsedSnmpMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(matchId);
        reject(new Error('SNMP timeout'));
      }, this.timeoutMs);

      this.pending.set(matchId, { resolve, reject, timer });
      this.socket.send(packet, this.port, this.host, (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(matchId);
          reject(err);
        }
      });
    });
  }

  private async sendPdu(pduType: number, oids: string[], maxRepetitions = 12): Promise<Varbind[]> {
    if (this.auth.version === '3') {
      const ok = await this.ensureV3EngineDiscovered();
      if (!ok || !this.v3Keys) {
        throw new Error('SNMPv3 engine discovery failed');
      }

      const attempt = async (retryOnTimeWindow: boolean): Promise<Varbind[]> => {
        const keys = this.v3Keys!;
        const msgId = ++this.msgCounter;
        const reqId = ++this.reqCounter;
        const packet = encodeSnmpV3Packet({
          msgId,
          requestId: reqId,
          pduType,
          oids,
          maxRepetitions,
          username: this.auth.username || '',
          securityLevel: this.auth.securityLevel ?? 'noAuthNoPriv',
          contextName: this.auth.contextName || '',
          engineId: keys.engineId,
          engineBoots: keys.engineBoots,
          engineTime: this.getCurrentEngineTime(),
          authKey: keys.authKey,
          privKey: keys.privKey,
          hashAlg: keys.hashAlg,
          macLen: keys.macLen,
          privSalt: this.auth.securityLevel === 'authPriv' ? this.nextPrivSalt() : undefined,
        });

        const reply = await this.sendRawPacket(msgId, packet);
        if (reply.pduType === PDU_REPORT) {
          // Sync authoritative engine boots/time on usmStatsNotInTimeWindows (1.3.6.1.6.3.15.1.1.2.0)
          const isTimeWindow = reply.varbinds.some((vb) => vb.oid.startsWith('1.3.6.1.6.3.15.1.1.2'));
          if (retryOnTimeWindow && isTimeWindow && reply.engineBoots !== undefined && reply.engineTime !== undefined) {
            keys.engineBoots = reply.engineBoots;
            keys.engineTime = reply.engineTime;
            keys.engineTimeSyncedAtMs = Date.now();
            return attempt(false);
          }
          throw new Error('SNMPv3 USM report error');
        }
        return reply.varbinds;
      };

      return attempt(true);
    }

    const reqId = ++this.reqCounter;
    const packet = encodeSnmpV2Packet(
      this.auth.community || 'public',
      pduType,
      reqId,
      oids,
      maxRepetitions
    );
    const reply = await this.sendRawPacket(reqId, packet);
    return reply.varbinds;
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

function tailInt(oid: string): number | null {
  const last = oid.split('.').pop();
  const n = Number(last);
  return Number.isInteger(n) && n >= 0 ? n : null;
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
  } else if (
    lower.includes('ubiquiti') ||
    lower.includes('unifi') ||
    lower.includes('edgeswitch') ||
    lower.includes('edgerouter') ||
    sysObjectId.startsWith('1.3.6.1.4.1.41112.') ||
    sysObjectId.startsWith('1.3.6.1.4.1.4413.')
  ) {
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
  if (
    lower.includes('fortigate') ||
    lower.includes('firewall') ||
    lower.includes('pfsense') ||
    lower.includes('opnsense') ||
    lower.includes('pan-os') ||
    lower.includes('asa')
  ) {
    role = 'firewall';
  } else if (
    lower.includes('access point') ||
    lower.includes('uap') ||
    lower.includes('u6-') ||
    lower.includes('wireless') ||
    lower.includes('ap-')
  ) {
    role = 'access_point';
  } else if (
    lower.includes('switch') ||
    lower.includes('catalyst') ||
    lower.includes('procurve') ||
    lower.includes('usw') ||
    lower.includes('edgeswitch') ||
    lower.includes('nexus') ||
    ((sysServices & 2) !== 0 && interfaceCount >= 6)
  ) {
    role = 'switch';
  } else if (
    lower.includes('router') ||
    lower.includes('edgerouter') ||
    lower.includes('routeros') ||
    lower.includes('gateway') ||
    (sysServices & 4) !== 0
  ) {
    role = 'router';
  } else if (lower.includes('synology') || lower.includes('qnap') || lower.includes('truenas') || lower.includes('nas')) {
    role = 'storage';
  } else if (lower.includes('printer') || lower.includes('ups') || lower.includes('camera')) {
    role = 'iot';
  }

  return { vendor, os, role };
}

// ---------------------------------------------------------------------------
// Full Layer-2 & System Discovery (SNMPv2c + SNMPv3)
// ---------------------------------------------------------------------------

export async function querySnmpHost(
  ip: string,
  auth: string | SnmpAuthOptions,
  port = 161,
  timeoutMs = 1500
): Promise<SnmpDeviceResult | null> {
  const started = Date.now();
  const normalizedAuth = normalizeAuthOptions(auth);
  const client = new SnmpClient(ip, port, normalizedAuth, timeoutMs);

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
    const sysServices =
      typeof byOid.get('1.3.6.1.2.1.1.7.0')?.value === 'number'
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
      client.walk('1.3.6.1.2.1.2.2.1.2', 64),
      client.walk('1.3.6.1.2.1.31.1.1.1.1', 64),
      client.walk('1.3.6.1.2.1.2.2.1.5', 64),
      client.walk('1.3.6.1.2.1.31.1.1.1.15', 64),
      client.walk('1.3.6.1.2.1.2.2.1.8', 64),
      client.walk('1.3.6.1.2.1.2.2.1.6', 64),
      client.walk('1.0.8802.1.1.2.1.3.7.1.3', 64),
      client.walk('1.0.8802.1.1.2.1.4.1.1.9', 64),
      client.walk('1.0.8802.1.1.2.1.4.1.1.7', 64),
      client.walk('1.0.8802.1.1.2.1.4.1.1.8', 64),
      client.walk('1.0.8802.1.1.2.1.4.1.1.10', 64),
      client.walk('1.0.8802.1.1.2.1.4.1.1.5', 64),
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.6', 48),
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.7', 48),
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.8', 48),
      client.walk('1.3.6.1.4.1.9.9.23.1.2.1.1.4', 48),
      client.walk('1.3.6.1.2.1.17.1.4.1.2', 64),
      client.walk('1.3.6.1.2.1.17.4.3.1.2', 96),
    ]);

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
      snmpVersion: normalizedAuth.version,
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
  auth: string | SnmpAuthOptions,
  port = 161,
  timeoutMs = 1500
): Promise<SnmpDiscoveryResponse> {
  const started = Date.now();
  const normalizedAuth = normalizeAuthOptions(auth);
  const limitedIps = ips.slice(0, 64);
  const devices: SnmpDeviceResult[] = [];

  const concurrency = 16;
  for (let i = 0; i < limitedIps.length; i += concurrency) {
    const batch = limitedIps.slice(i, i + concurrency);
    const settled = await Promise.all(
      batch.map((ip) => querySnmpHost(ip, normalizedAuth, port, timeoutMs).catch(() => null))
    );
    for (const dev of settled) {
      if (dev) devices.push(dev);
    }
  }

  return {
    queriedCount: limitedIps.length,
    respondedCount: devices.length,
    durationMs: Math.max(1, Date.now() - started),
    snmpVersion: normalizedAuth.version,
    devices,
  };
}

// ---------------------------------------------------------------------------
// Lightweight SNMP Host Telemetry Poller (CPU %, RAM %, Interface Octets)
// ---------------------------------------------------------------------------

export async function querySnmpHostMetrics(
  ip: string,
  auth: SnmpAuthOptions,
  port = 161,
  timeoutMs = 1400
): Promise<SnmpHostTelemetryResult | null> {
  const started = Date.now();
  const normalizedAuth = normalizeAuthOptions(auth);
  const client = new SnmpClient(ip, port, normalizedAuth, timeoutMs);

  try {
    // Quick scalar probe: sysUpTime + UCD-SNMP CPU idle & memory stats
    const scalarVbs = await client.get([
      '1.3.6.1.2.1.1.3.0', // sysUpTime
      '1.3.6.1.4.1.2021.11.11.0', // UCD ssCpuIdle
      '1.3.6.1.4.1.2021.4.5.0', // UCD memTotalReal
      '1.3.6.1.4.1.2021.4.6.0', // UCD memAvailReal
      '1.3.6.1.4.1.2021.4.14.0', // UCD memBuffer
      '1.3.6.1.4.1.2021.4.15.0', // UCD memCached
    ]);

    if (scalarVbs.length === 0) return null;
    const scalarMap = new Map(scalarVbs.map((vb) => [vb.oid, vb]));
    const uptimeVal = scalarMap.get('1.3.6.1.2.1.1.3.0')?.value;
    const sysUptimeSec = typeof uptimeVal === 'number' ? Math.floor(uptimeVal / 100) : null;

    // Poll HOST-RESOURCES CPU/RAM & IF-MIB counters in parallel
    const [
      hrCpuVbs,
      hrStorTypeVbs,
      hrStorSizeVbs,
      hrStorUsedVbs,
      ifNameVbs,
      ifDescrVbs,
      ifOperVbs,
      ifHighSpeedVbs,
      ifHcInVbs,
      ifHcOutVbs,
    ] = await Promise.all([
      client.walk('1.3.6.1.2.1.25.3.3.1.2', 32), // hrProcessorLoad
      client.walk('1.3.6.1.2.1.25.2.3.1.2', 24), // hrStorageType
      client.walk('1.3.6.1.2.1.25.2.3.1.5', 24), // hrStorageSize
      client.walk('1.3.6.1.2.1.25.2.3.1.6', 24), // hrStorageUsed
      client.walk('1.3.6.1.2.1.31.1.1.1.1', 48), // ifName
      client.walk('1.3.6.1.2.1.2.2.1.2', 48), // ifDescr
      client.walk('1.3.6.1.2.1.2.2.1.8', 48), // ifOperStatus
      client.walk('1.3.6.1.2.1.31.1.1.1.15', 48), // ifHighSpeed
      client.walk('1.3.6.1.2.1.31.1.1.1.6', 48), // ifHCInOctets (64-bit)
      client.walk('1.3.6.1.2.1.31.1.1.1.10', 48), // ifHCOutOctets (64-bit)
    ]);

    // Fallback to 32-bit counters only if 64-bit counters were not supported
    let ifIn32Vbs: Varbind[] = [];
    let ifOut32Vbs: Varbind[] = [];
    if (ifHcInVbs.length === 0 && ifHcOutVbs.length === 0) {
      [ifIn32Vbs, ifOut32Vbs] = await Promise.all([
        client.walk('1.3.6.1.2.1.2.2.1.10', 48),
        client.walk('1.3.6.1.2.1.2.2.1.16', 48),
      ]);
    }

    // 1. CPU %
    let cpuPct: number | null = null;
    const cpuLoads = hrCpuVbs
      .map((vb) => (typeof vb.value === 'number' ? vb.value : null))
      .filter((n): n is number => n !== null && n >= 0 && n <= 100);
    if (cpuLoads.length > 0) {
      cpuPct = Math.round((cpuLoads.reduce((a, b) => a + b, 0) / cpuLoads.length) * 10) / 10;
    } else {
      const idle = scalarMap.get('1.3.6.1.4.1.2021.11.11.0')?.value;
      if (typeof idle === 'number' && idle >= 0 && idle <= 100) {
        cpuPct = Math.round((100 - idle) * 10) / 10;
      }
    }

    // 2. Memory %
    let memPct: number | null = null;
    const memTotal = scalarMap.get('1.3.6.1.4.1.2021.4.5.0')?.value;
    const memAvail = scalarMap.get('1.3.6.1.4.1.2021.4.6.0')?.value;
    if (typeof memTotal === 'number' && memTotal > 0 && typeof memAvail === 'number' && memAvail >= 0) {
      const memBuf = typeof scalarMap.get('1.3.6.1.4.1.2021.4.14.0')?.value === 'number'
        ? Number(scalarMap.get('1.3.6.1.4.1.2021.4.14.0')?.value)
        : 0;
      const memCache = typeof scalarMap.get('1.3.6.1.4.1.2021.4.15.0')?.value === 'number'
        ? Number(scalarMap.get('1.3.6.1.4.1.2021.4.15.0')?.value)
        : 0;
      const used = Math.max(0, memTotal - memAvail - memBuf - memCache);
      memPct = Math.min(100, Math.max(0, Math.round((used / memTotal) * 1000) / 10));
    } else {
      // Fallback: HOST-RESOURCES-MIB hrStorageRam (1.3.6.1.2.1.25.2.1.2)
      const ramIndices = new Set<number>();
      for (const vb of hrStorTypeVbs) {
        if (String(vb.value) === '1.3.6.1.2.1.25.2.1.2') {
          const idx = tailInt(vb.oid);
          if (idx !== null) ramIndices.add(idx);
        }
      }
      if (ramIndices.size > 0) {
        const sizeMap = new Map<number, number>();
        const usedMap = new Map<number, number>();
        for (const vb of hrStorSizeVbs) {
          const idx = tailInt(vb.oid);
          if (idx !== null && typeof vb.value === 'number' && vb.value > 0) sizeMap.set(idx, vb.value);
        }
        for (const vb of hrStorUsedVbs) {
          const idx = tailInt(vb.oid);
          if (idx !== null && typeof vb.value === 'number' && vb.value >= 0) usedMap.set(idx, vb.value);
        }
        for (const idx of ramIndices) {
          const size = sizeMap.get(idx);
          const used = usedMap.get(idx);
          if (size && size > 0 && used !== undefined) {
            memPct = Math.min(100, Math.max(0, Math.round((used / size) * 1000) / 10));
            break;
          }
        }
      }
    }

    // 3. Interface Counters
    const ifMap = new Map<
      number,
      {
        name: string;
        descr: string;
        operStatus: 'up' | 'down' | 'testing' | 'unknown';
        speedMbps: number | null;
        inOctets?: bigint;
        outOctets?: bigint;
        is64Bit: boolean;
      }
    >();

    const ensureIf = (idx: number) => {
      let item = ifMap.get(idx);
      if (!item) {
        item = {
          name: `if${idx}`,
          descr: `if${idx}`,
          operStatus: 'unknown',
          speedMbps: null,
          is64Bit: false,
        };
        ifMap.set(idx, item);
      }
      return item;
    };

    for (const vb of ifDescrVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const val = cleanDisplayString(vb);
      if (val) {
        const item = ensureIf(idx);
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
    for (const vb of ifOperVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const code = typeof vb.value === 'number' ? vb.value : 0;
      ensureIf(idx).operStatus = code === 1 ? 'up' : code === 2 ? 'down' : code === 3 ? 'testing' : 'unknown';
    }
    for (const vb of ifHighSpeedVbs) {
      const idx = tailInt(vb.oid);
      if (idx === null) continue;
      const mbps = typeof vb.value === 'number' ? vb.value : 0;
      if (mbps > 0) ensureIf(idx).speedMbps = mbps;
    }

    const use64 = ifHcInVbs.length > 0 || ifHcOutVbs.length > 0;
    for (const vb of use64 ? ifHcInVbs : ifIn32Vbs) {
      const idx = tailInt(vb.oid);
      if (idx === null || vb.raw.length === 0) continue;
      const item = ensureIf(idx);
      item.inOctets = decodeBigUint(vb.raw);
      item.is64Bit = use64;
    }
    for (const vb of use64 ? ifHcOutVbs : ifOut32Vbs) {
      const idx = tailInt(vb.oid);
      if (idx === null || vb.raw.length === 0) continue;
      const item = ensureIf(idx);
      item.outOctets = decodeBigUint(vb.raw);
      item.is64Bit = use64;
    }

    const interfaces: SnmpInterfaceCounterSample[] = [];
    for (const [ifIndex, item] of ifMap.entries()) {
      if (/^lo\d*$/i.test(item.name) || /loopback/i.test(item.descr)) continue;
      if (item.inOctets === undefined && item.outOctets === undefined) continue;
      interfaces.push({
        ifIndex,
        name: item.name,
        operStatus: item.operStatus,
        speedMbps: item.speedMbps,
        inOctets: item.inOctets ?? 0n,
        outOctets: item.outOctets ?? 0n,
        is64Bit: item.is64Bit,
      });
    }

    return {
      ip,
      cpuPct,
      memPct,
      sysUptimeSec,
      interfaces: interfaces.slice(0, 48),
      latencyMs: Math.max(1, Date.now() - started),
    };
  } finally {
    client.close();
  }
}
