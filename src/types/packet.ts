export type PacketProtocol =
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

export type TrafficProfile = 'normal' | 'web_burst' | 'east_west' | 'anomaly_scan';

export interface PacketField {
  label: string;
  value: string;
  offsetStart: number;
  offsetEnd: number;
}

export interface PacketLayer {
  id: string;
  name: string;
  summary: string;
  offsetStart: number;
  offsetEnd: number;
  fields: PacketField[];
}

export interface CapturedPacket {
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
  protocol: PacketProtocol;
  transport: 'TCP' | 'UDP' | 'ICMP' | 'ARP';
  length: number;
  info: string;
  tcpFlags?: string[];
  seqNum?: number;
  ackNum?: number;
  ttl: number;
  anomaly?: 'retransmission' | 'port_scan' | 'rst_rejected' | 'dns_nxdomain' | 'http_error';
  streamKey: string;
  payloadPreview: string;
  rawBytes: Uint8Array;
  layers: PacketLayer[];
}

export interface TrafficTalkerStat {
  key: string;
  source: string;
  destination: string;
  packets: number;
  bytes: number;
  lastProtocol: PacketProtocol;
}

export interface TrafficTimelineBucket {
  tsSec: number;
  packets: number;
  bytes: number;
  anomalies: number;
}
