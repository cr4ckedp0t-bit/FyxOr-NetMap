import type { DeviceRole, LinkType, NetworkLink, NetworkNode, NodeStatus, OsFamily, TopologyMap } from '../types/network';
import { applyTopologyLayout } from '../utils/layouts';

function makeMac(prefix: string, idx: number): string {
  const hi = ((idx >> 8) & 0xff).toString(16).padStart(2, '0');
  const lo = (idx & 0xff).toString(16).padStart(2, '0');
  return `${prefix}:${hi}:${lo}`;
}

function makeLatencyHistory(base: number, idx: number): number[] {
  const jitter = ((idx % 5) - 2) * 0.12;
  return [
    Number(Math.max(0.2, base + jitter).toFixed(1)),
    Number(Math.max(0.2, base + 0.1 - jitter).toFixed(1)),
    Number(Math.max(0.2, base + jitter * 0.5).toFixed(1)),
    Number(Math.max(0.2, base + 0.2).toFixed(1)),
    Number(Math.max(0.2, base).toFixed(1)),
  ];
}

function buildEnterprise100Topology(): TopologyMap {
  const nodes: NetworkNode[] = [];
  const links: NetworkLink[] = [];
  let linkSeq = 1;

  const addNode = (spec: {
    id: string;
    hostname: string;
    ip: string;
    vendor: string;
    subnet: string;
    vlan?: string;
    role: DeviceRole;
    os: OsFamily;
    osVersion: string;
    status?: NodeStatus;
    latencyMs: number | null;
    services: NetworkNode['services'];
    notes?: string;
  }) => {
    const idx = nodes.length + 1;
    const status: NodeStatus = spec.status ?? 'up';
    nodes.push({
      id: spec.id,
      hostname: spec.hostname,
      ip: spec.ip,
      mac: makeMac('00:1b:44:7c', idx),
      vendor: spec.vendor,
      subnet: spec.subnet,
      vlan: spec.vlan,
      role: spec.role,
      os: spec.os,
      osVersion: spec.osVersion,
      status,
      latencyMs: spec.latencyMs,
      latencyHistory: spec.latencyMs !== null ? makeLatencyHistory(spec.latencyMs, idx) : [2.4, 3.8, 12.1],
      services: spec.services,
      notes: spec.notes,
      x: 0,
      y: 0,
    });
  };

  const addLink = (source: string, target: string, type: LinkType, bandwidth: string, latencyMs: number, label?: string) => {
    links.push({
      id: `e100-l${linkSeq++}`,
      source,
      target,
      type,
      bandwidth,
      latencyMs,
      ...(label ? { label } : {}),
    });
  };

  // --- TIER 4: EDGE & WAN (10 nodes) ---
  addNode({
    id: 'e100-isp-01',
    hostname: 'transit-isp-east',
    ip: '203.0.113.1',
    vendor: 'Juniper Networks',
    subnet: '203.0.113.0/29',
    role: 'cloud_gateway',
    os: 'junos',
    osVersion: 'Junos 23.4R1',
    latencyMs: 5.8,
    services: [{ port: 179, protocol: 'tcp', service: 'bgp', version: 'BGP-4', state: 'open' }],
  });
  addNode({
    id: 'e100-isp-02',
    hostname: 'transit-isp-west',
    ip: '203.0.113.2',
    vendor: 'Arista Networks',
    subnet: '203.0.113.0/29',
    role: 'cloud_gateway',
    os: 'linux',
    osVersion: 'EOS 4.31',
    latencyMs: 6.4,
    services: [{ port: 179, protocol: 'tcp', service: 'bgp', version: 'BGP-4', state: 'open' }],
  });
  addNode({
    id: 'e100-cloud-01',
    hostname: 'aws-tgw-us-east',
    ip: '203.0.113.5',
    vendor: 'AWS Direct Connect',
    subnet: '203.0.113.0/29',
    role: 'cloud_gateway',
    os: 'linux',
    osVersion: 'Nitro GW',
    latencyMs: 11.2,
    services: [{ port: 4500, protocol: 'udp', service: 'ipsec', state: 'open' }],
  });
  addNode({
    id: 'e100-cloud-02',
    hostname: 'gcp-interconnect-01',
    ip: '203.0.113.6',
    vendor: 'Google Cloud',
    subnet: '203.0.113.0/29',
    role: 'cloud_gateway',
    os: 'linux',
    osVersion: 'Cloud Router',
    latencyMs: 12.6,
    services: [{ port: 179, protocol: 'tcp', service: 'bgp', state: 'open' }],
  });
  addNode({
    id: 'e100-fw-01',
    hostname: 'fw-edge-primary',
    ip: '10.0.0.1',
    vendor: 'Palo Alto Networks',
    subnet: '10.0.0.0/24',
    vlan: 'VLAN 10 (Edge)',
    role: 'firewall',
    os: 'bsd',
    osVersion: 'PAN-OS 11.1',
    latencyMs: 1.1,
    services: [
      { port: 443, protocol: 'tcp', service: 'https-mgmt', state: 'open' },
      { port: 500, protocol: 'udp', service: 'ikev2', state: 'open' },
    ],
  });
  addNode({
    id: 'e100-fw-02',
    hostname: 'fw-edge-standby',
    ip: '10.0.0.2',
    vendor: 'Palo Alto Networks',
    subnet: '10.0.0.0/24',
    vlan: 'VLAN 10 (Edge)',
    role: 'firewall',
    os: 'bsd',
    osVersion: 'PAN-OS 11.1',
    latencyMs: 1.2,
    services: [
      { port: 443, protocol: 'tcp', service: 'https-mgmt', state: 'open' },
      { port: 500, protocol: 'udp', service: 'ikev2', state: 'open' },
    ],
  });
  addNode({
    id: 'e100-rtr-01',
    hostname: 'core-rtr-01',
    ip: '10.0.1.1',
    vendor: 'Cisco Systems',
    subnet: '10.0.1.0/24',
    vlan: 'VLAN 20 (Core)',
    role: 'router',
    os: 'cisco_ios',
    osVersion: 'IOS XE 17.9',
    latencyMs: 0.7,
    services: [
      { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
      { port: 161, protocol: 'udp', service: 'snmp', version: 'SNMPv3', state: 'open' },
    ],
  });
  addNode({
    id: 'e100-rtr-02',
    hostname: 'core-rtr-02',
    ip: '10.0.1.2',
    vendor: 'Cisco Systems',
    subnet: '10.0.1.0/24',
    vlan: 'VLAN 20 (Core)',
    role: 'router',
    os: 'cisco_ios',
    osVersion: 'IOS XE 17.9',
    latencyMs: 0.8,
    services: [
      { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
      { port: 161, protocol: 'udp', service: 'snmp', version: 'SNMPv3', state: 'open' },
    ],
  });
  addNode({
    id: 'e100-rtr-vpn',
    hostname: 'vpn-concentrator-01',
    ip: '10.0.1.10',
    vendor: 'Netgate',
    subnet: '10.0.1.0/24',
    vlan: 'VLAN 20 (Core)',
    role: 'router',
    os: 'bsd',
    osVersion: 'FreeBSD 14 / WireGuard',
    latencyMs: 1.6,
    services: [{ port: 51820, protocol: 'udp', service: 'wireguard', state: 'open' }],
  });
  addNode({
    id: 'e100-rtr-dr',
    hostname: 'wan-dr-router-01',
    ip: '10.0.1.11',
    vendor: 'Juniper Networks',
    subnet: '10.0.1.0/24',
    vlan: 'VLAN 20 (Core)',
    role: 'router',
    os: 'junos',
    osVersion: 'Junos 23.2',
    status: 'degraded',
    latencyMs: 18.4,
    notes: 'Secondary DR fiber circuit experiencing elevated jitter.',
    services: [{ port: 179, protocol: 'tcp', service: 'bgp', state: 'open' }],
  });

  // --- TIER 3: CORE & SWITCHING (24 nodes) ---
  addNode({
    id: 'e100-spine-01',
    hostname: 'sw-spine-01',
    ip: '10.0.2.1',
    vendor: 'Arista Networks',
    subnet: '10.0.1.0/24',
    vlan: 'VLAN 20 (Core)',
    role: 'switch',
    os: 'linux',
    osVersion: 'EOS 4.31',
    latencyMs: 0.4,
    services: [{ port: 22, protocol: 'tcp', service: 'ssh', state: 'open' }],
  });
  addNode({
    id: 'e100-spine-02',
    hostname: 'sw-spine-02',
    ip: '10.0.2.2',
    vendor: 'Arista Networks',
    subnet: '10.0.1.0/24',
    vlan: 'VLAN 20 (Core)',
    role: 'switch',
    os: 'linux',
    osVersion: 'EOS 4.31',
    latencyMs: 0.4,
    services: [{ port: 22, protocol: 'tcp', service: 'ssh', state: 'open' }],
  });

  const distSpecs = [
    { id: 'e100-dist-dmz', hostname: 'sw-dist-dmz-01', ip: '10.10.0.2', subnet: '10.10.0.0/24', vlan: 'VLAN 100 (DMZ)', vendor: 'Arista Networks' },
    { id: 'e100-dist-prod', hostname: 'sw-dist-prod-01', ip: '10.20.0.2', subnet: '10.20.0.0/24', vlan: 'VLAN 200 (Prod)', vendor: 'Cisco Systems' },
    { id: 'e100-dist-data', hostname: 'sw-dist-data-01', ip: '10.25.0.2', subnet: '10.25.0.0/24', vlan: 'VLAN 250 (Data)', vendor: 'Arista Networks' },
    { id: 'e100-dist-corp', hostname: 'sw-dist-corp-01', ip: '10.30.0.2', subnet: '10.30.0.0/24', vlan: 'VLAN 300 (Corp)', vendor: 'Cisco Systems' },
  ];
  for (const d of distSpecs) {
    addNode({
      ...d,
      role: 'switch',
      os: d.vendor.startsWith('Cisco') ? 'cisco_ios' : 'linux',
      osVersion: d.vendor.startsWith('Cisco') ? 'IOS XE 17.6' : 'EOS 4.30',
      latencyMs: 0.6,
      services: [
        { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
        { port: 161, protocol: 'udp', service: 'snmp', state: 'open' },
      ],
    });
  }

  const lbSpecs = [
    { id: 'e100-lb-01', hostname: 'haproxy-dmz-01', ip: '10.10.0.10', subnet: '10.10.0.0/24', vlan: 'VLAN 100 (DMZ)' },
    { id: 'e100-lb-02', hostname: 'haproxy-dmz-02', ip: '10.10.0.11', subnet: '10.10.0.0/24', vlan: 'VLAN 100 (DMZ)' },
    { id: 'e100-lb-03', hostname: 'envoy-api-gw-01', ip: '10.20.0.10', subnet: '10.20.0.0/24', vlan: 'VLAN 200 (Prod)' },
    { id: 'e100-lb-04', hostname: 'envoy-api-gw-02', ip: '10.20.0.11', subnet: '10.20.0.0/24', vlan: 'VLAN 200 (Prod)' },
  ];
  for (const lb of lbSpecs) {
    addNode({
      ...lb,
      vendor: 'F5 / Linux Virtual',
      role: 'load_balancer',
      os: 'linux',
      osVersion: 'Debian 12',
      latencyMs: 1.2,
      services: [
        { port: 443, protocol: 'tcp', service: 'https', version: 'TLS 1.3', state: 'open' },
        { port: 8404, protocol: 'tcp', service: 'metrics', state: 'open' },
      ],
    });
  }

  const torSpecs = [
    { id: 'e100-tor-app1', hostname: 'sw-tor-app-01', ip: '10.20.0.3', subnet: '10.20.0.0/24', vlan: 'VLAN 200 (Prod)', parent: 'e100-dist-prod' },
    { id: 'e100-tor-app2', hostname: 'sw-tor-app-02', ip: '10.20.0.4', subnet: '10.20.0.0/24', vlan: 'VLAN 200 (Prod)', parent: 'e100-dist-prod' },
    { id: 'e100-tor-db', hostname: 'sw-tor-db-01', ip: '10.25.0.3', subnet: '10.25.0.0/24', vlan: 'VLAN 250 (Data)', parent: 'e100-dist-data' },
    { id: 'e100-tor-stor', hostname: 'sw-tor-stor-01', ip: '10.25.0.4', subnet: '10.25.0.0/24', vlan: 'VLAN 250 (Data)', parent: 'e100-dist-data' },
    { id: 'e100-tor-eng', hostname: 'sw-flr-eng-01', ip: '10.30.0.3', subnet: '10.30.0.0/24', vlan: 'VLAN 300 (Corp)', parent: 'e100-dist-corp' },
    { id: 'e100-tor-sec', hostname: 'sw-flr-iot-01', ip: '10.40.0.3', subnet: '10.40.0.0/24', vlan: 'VLAN 400 (WLAN/IoT)', parent: 'e100-dist-corp' },
  ];
  for (const tor of torSpecs) {
    addNode({
      id: tor.id,
      hostname: tor.hostname,
      ip: tor.ip,
      vendor: 'Cisco Catalyst',
      subnet: tor.subnet,
      vlan: tor.vlan,
      role: 'switch',
      os: 'cisco_ios',
      osVersion: 'IOS XE 17.9',
      latencyMs: 0.8,
      services: [{ port: 22, protocol: 'tcp', service: 'ssh', state: 'open' }],
    });
  }

  for (let i = 1; i <= 8; i++) {
    const zone = i <= 4 ? `north-0${i}` : `south-0${i - 4}`;
    addNode({
      id: `e100-ap-0${i}`,
      hostname: `ap-${zone}`,
      ip: `10.40.0.${10 + i}`,
      vendor: 'Ubiquiti',
      subnet: '10.40.0.0/24',
      vlan: 'VLAN 400 (WLAN/IoT)',
      role: 'access_point',
      os: 'embedded',
      osVersion: 'UniFi OS 7.1',
      status: i === 7 ? 'degraded' : 'up',
      latencyMs: i === 7 ? 16.5 : 2.1 + (i % 3) * 0.3,
      notes: i === 7 ? 'Channel 149 interference above 45%.' : undefined,
      services: [{ port: 22, protocol: 'tcp', service: 'ssh', state: 'open' }],
    });
  }

  // --- TIER 2: COMPUTE & DATA (36 nodes) ---
  // 6 DMZ servers
  const dmzServers = [
    { id: 'e100-web-01', hostname: 'web-edge-01', ip: '10.10.0.21', svc: 'nginx 1.26', port: 443 },
    { id: 'e100-web-02', hostname: 'web-edge-02', ip: '10.10.0.22', svc: 'nginx 1.26', port: 443 },
    { id: 'e100-web-03', hostname: 'web-edge-03', ip: '10.10.0.23', svc: 'nginx 1.26', port: 443 },
    { id: 'e100-web-04', hostname: 'web-edge-04', ip: '10.10.0.24', svc: 'nginx 1.26', port: 443 },
    { id: 'e100-dns-01', hostname: 'ns-auth-01', ip: '10.10.0.53', svc: 'Unbound 1.20', port: 53 },
    { id: 'e100-dns-02', hostname: 'ns-auth-02', ip: '10.10.0.54', svc: 'Unbound 1.20', port: 53 },
  ];
  dmzServers.forEach((s, idx) => {
    addNode({
      id: s.id,
      hostname: s.hostname,
      ip: s.ip,
      vendor: 'Dell PowerEdge',
      subnet: '10.10.0.0/24',
      vlan: 'VLAN 100 (DMZ)',
      role: 'server',
      os: idx >= 4 ? 'bsd' : 'linux',
      osVersion: idx >= 4 ? 'FreeBSD 14.1' : 'Ubuntu 24.04 LTS',
      latencyMs: 1.6 + (idx % 3) * 0.2,
      services: [{ port: s.port, protocol: s.port === 53 ? 'udp' : 'tcp', service: s.port === 53 ? 'domain' : 'https', version: s.svc, state: 'open' }],
    });
  });

  // 12 Prod compute servers
  const prodServers = [
    'api-core-01', 'api-core-02', 'api-core-03', 'api-core-04',
    'k8s-worker-01', 'k8s-worker-02', 'k8s-worker-03', 'k8s-worker-04',
    'auth-idp-01', 'ci-runner-01', 'prom-metrics-01', 'siem-collector-01',
  ];
  prodServers.forEach((hostname, idx) => {
    const degraded = hostname === 'api-core-03' || hostname === 'k8s-worker-04';
    const down = hostname === 'ci-runner-01';
    addNode({
      id: `e100-srv-${String(idx + 1).padStart(2, '0')}`,
      hostname,
      ip: `10.20.0.${21 + idx}`,
      vendor: idx % 2 === 0 ? 'Dell PowerEdge' : 'HPE ProLiant',
      subnet: '10.20.0.0/24',
      vlan: 'VLAN 200 (Prod)',
      role: 'server',
      os: 'linux',
      osVersion: idx % 3 === 0 ? 'RHEL 9.4' : 'Ubuntu 24.04 LTS',
      status: down ? 'down' : degraded ? 'degraded' : 'up',
      latencyMs: down ? null : degraded ? 19.8 : 1.4 + (idx % 4) * 0.3,
      notes: down ? 'Node offline during scheduled kernel maintenance.' : degraded ? 'High CPU steal and elevated p99 RPC latency.' : undefined,
      services: [
        { port: 22, protocol: 'tcp', service: 'ssh', state: down ? 'closed' : 'open' },
        { port: 8080, protocol: 'tcp', service: 'http-alt', state: down ? 'closed' : 'open' },
      ],
    });
  });

  // 10 Database nodes
  const dbSpecs = [
    { hostname: 'pg-primary-01', port: 5432, svc: 'PostgreSQL 16.4' },
    { hostname: 'pg-replica-01', port: 5432, svc: 'PostgreSQL 16.4' },
    { hostname: 'pg-replica-02', port: 5432, svc: 'PostgreSQL 16.4' },
    { hostname: 'redis-cache-01', port: 6379, svc: 'Redis 7.2' },
    { hostname: 'redis-cache-02', port: 6379, svc: 'Redis 7.2' },
    { hostname: 'clickhouse-01', port: 8123, svc: 'ClickHouse 24.8' },
    { hostname: 'clickhouse-02', port: 8123, svc: 'ClickHouse 24.8' },
    { hostname: 'kafka-broker-01', port: 9092, svc: 'Apache Kafka 3.8' },
    { hostname: 'kafka-broker-02', port: 9092, svc: 'Apache Kafka 3.8' },
    { hostname: 'elastic-log-01', port: 9200, svc: 'OpenSearch 2.17' },
  ];
  dbSpecs.forEach((db, idx) => {
    const degraded = db.hostname === 'pg-replica-02';
    addNode({
      id: `e100-db-${String(idx + 1).padStart(2, '0')}`,
      hostname: db.hostname,
      ip: `10.25.0.${21 + idx}`,
      vendor: 'Supermicro',
      subnet: '10.25.0.0/24',
      vlan: 'VLAN 250 (Data)',
      role: 'database',
      os: 'linux',
      osVersion: 'RHEL 9.4',
      status: degraded ? 'degraded' : 'up',
      latencyMs: degraded ? 14.6 : 1.0 + (idx % 3) * 0.2,
      notes: degraded ? 'WAL replication lag at 1.8s.' : undefined,
      services: [{ port: db.port, protocol: 'tcp', service: db.svc.split(' ')[0].toLowerCase(), version: db.svc, state: 'open' }],
    });
  });

  // 8 Storage nodes
  const storageNames = [
    'san-nvme-01', 'san-nvme-02', 'nas-corp-01', 'nas-corp-02',
    'ceph-osd-01', 'ceph-osd-02', 'backup-vault-01', 'backup-vault-02',
  ];
  storageNames.forEach((hostname, idx) => {
    addNode({
      id: `e100-stor-${String(idx + 1).padStart(2, '0')}`,
      hostname,
      ip: `10.25.0.${51 + idx}`,
      vendor: idx < 4 ? 'NetApp / ZFS' : 'TrueNAS Enterprise',
      subnet: '10.25.0.0/24',
      vlan: 'VLAN 250 (Data)',
      role: 'storage',
      os: idx % 2 === 0 ? 'bsd' : 'linux',
      osVersion: idx % 2 === 0 ? 'TrueNAS CORE 13' : 'TrueNAS SCALE 24.04',
      latencyMs: 1.1 + (idx % 3) * 0.2,
      services: [
        { port: 2049, protocol: 'tcp', service: 'nfs', version: 'NFSv4.2', state: 'open' },
        { port: 445, protocol: 'tcp', service: 'smb', state: 'open' },
      ],
    });
  });

  // --- TIER 1: ENDPOINTS & IOT (30 nodes) ---
  // 18 Workstations
  const wsSpecs: Array<{ hostname: string; vendor: string; os: OsFamily; osVersion: string }> = [
    { hostname: 'noc-ws-01', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.2' },
    { hostname: 'noc-ws-02', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.2' },
    { hostname: 'noc-ws-03', vendor: 'Lenovo', os: 'linux', osVersion: 'Fedora 41' },
    { hostname: 'noc-ws-04', vendor: 'Lenovo', os: 'linux', osVersion: 'Fedora 41' },
    { hostname: 'eng-mac-01', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.2' },
    { hostname: 'eng-mac-02', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.2' },
    { hostname: 'eng-mac-03', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.1' },
    { hostname: 'eng-mac-04', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.2' },
    { hostname: 'eng-mac-05', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.2' },
    { hostname: 'eng-mac-06', vendor: 'Apple', os: 'macos', osVersion: 'macOS 15.2' },
    { hostname: 'dev-linux-01', vendor: 'System76', os: 'linux', osVersion: 'Ubuntu 24.04' },
    { hostname: 'dev-linux-02', vendor: 'System76', os: 'linux', osVersion: 'Ubuntu 24.04' },
    { hostname: 'dev-linux-03', vendor: 'Dell Precision', os: 'linux', osVersion: 'Debian 12' },
    { hostname: 'dev-linux-04', vendor: 'Dell Precision', os: 'linux', osVersion: 'Debian 12' },
    { hostname: 'sec-ops-01', vendor: 'Lenovo ThinkPad', os: 'linux', osVersion: 'Kali / Debian 12' },
    { hostname: 'sec-ops-02', vendor: 'Lenovo ThinkPad', os: 'linux', osVersion: 'Fedora 41' },
    { hostname: 'fin-win-01', vendor: 'Dell Latitude', os: 'windows', osVersion: 'Windows 11 Pro' },
    { hostname: 'fin-win-02', vendor: 'Dell Latitude', os: 'windows', osVersion: 'Windows 11 Pro' },
  ];
  wsSpecs.forEach((ws, idx) => {
    const down = ws.hostname === 'eng-mac-05';
    addNode({
      id: `e100-ws-${String(idx + 1).padStart(2, '0')}`,
      hostname: ws.hostname,
      ip: `10.30.0.${101 + idx}`,
      vendor: ws.vendor,
      subnet: '10.30.0.0/24',
      vlan: 'VLAN 300 (Corp)',
      role: 'workstation',
      os: ws.os,
      osVersion: ws.osVersion,
      status: down ? 'down' : 'up',
      latencyMs: down ? null : 3.2 + (idx % 5) * 0.6,
      services: [{ port: 22, protocol: 'tcp', service: 'ssh', state: 'filtered' }],
    });
  });

  // 12 IoT & Facility Devices
  const iotSpecs = [
    { hostname: 'cam-lobby-01', vendor: 'Axis Communications', svc: 'rtsp', port: 554 },
    { hostname: 'cam-garage-02', vendor: 'Axis Communications', svc: 'rtsp', port: 554 },
    { hostname: 'cam-dc-03', vendor: 'Axis Communications', svc: 'rtsp', port: 554 },
    { hostname: 'cam-roof-04', vendor: 'Axis Communications', svc: 'rtsp', port: 554 },
    { hostname: 'badge-ctrl-01', vendor: 'HID Global', svc: 'https', port: 443 },
    { hostname: 'badge-ctrl-02', vendor: 'HID Global', svc: 'https', port: 443 },
    { hostname: 'badge-ctrl-03', vendor: 'HID Global', svc: 'https', port: 443 },
    { hostname: 'hvac-sensor-01', vendor: 'Schneider Electric', svc: 'modbus', port: 502 },
    { hostname: 'hvac-sensor-02', vendor: 'Schneider Electric', svc: 'modbus', port: 502 },
    { hostname: 'pdu-rack-a1', vendor: 'APC Smart-UPS', svc: 'snmp', port: 161 },
    { hostname: 'pdu-rack-b2', vendor: 'APC Smart-UPS', svc: 'snmp', port: 161 },
    { hostname: 'voip-pbx-01', vendor: 'Polycom / SIP', svc: 'sip', port: 5060 },
  ];
  iotSpecs.forEach((iot, idx) => {
    const down = iot.hostname === 'cam-roof-04';
    const degraded = iot.hostname === 'hvac-sensor-02';
    addNode({
      id: `e100-iot-${String(idx + 1).padStart(2, '0')}`,
      hostname: iot.hostname,
      ip: `10.40.0.${201 + idx}`,
      vendor: iot.vendor,
      subnet: '10.40.0.0/24',
      vlan: 'VLAN 400 (WLAN/IoT)',
      role: 'iot',
      os: 'embedded',
      osVersion: 'Embedded Linux 5.15',
      status: down ? 'down' : degraded ? 'degraded' : 'up',
      latencyMs: down ? null : degraded ? 22.4 : 2.9 + (idx % 4) * 0.5,
      notes: down ? 'PoE link down — check exterior conduit.' : degraded ? 'Intermittent MQTT telemetry drops.' : undefined,
      services: [{ port: iot.port, protocol: iot.port === 161 || iot.port === 5060 ? 'udp' : 'tcp', service: iot.svc, state: down ? 'closed' : 'open' }],
    });
  });

  // --- STRUCTURED HIERARCHICAL LINKS ---
  // Edge WAN -> Firewalls -> Core Routers
  addLink('e100-isp-01', 'e100-fw-01', 'fiber', '40G', 4.6);
  addLink('e100-isp-02', 'e100-fw-02', 'fiber', '40G', 5.1);
  addLink('e100-cloud-01', 'e100-fw-01', 'tunnel', '10G', 10.4, 'dx-east');
  addLink('e100-cloud-02', 'e100-fw-02', 'tunnel', '10G', 11.8, 'gcp-ic');
  addLink('e100-fw-01', 'e100-fw-02', 'fiber', '25G', 0.2, 'HA');
  addLink('e100-fw-01', 'e100-rtr-01', 'fiber', '40G', 0.4);
  addLink('e100-fw-02', 'e100-rtr-02', 'fiber', '40G', 0.4);
  addLink('e100-rtr-01', 'e100-rtr-02', 'fiber', '100G', 0.2);
  addLink('e100-rtr-01', 'e100-rtr-vpn', 'trunk', '10G', 0.5);
  addLink('e100-rtr-02', 'e100-rtr-dr', 'fiber', '10G', 17.6);

  // Core Routers -> Spine Switches -> Distribution Switches
  addLink('e100-rtr-01', 'e100-spine-01', 'fiber', '100G', 0.3);
  addLink('e100-rtr-02', 'e100-spine-02', 'fiber', '100G', 0.3);
  addLink('e100-spine-01', 'e100-spine-02', 'fiber', '100G', 0.1, 'MLAG');

  addLink('e100-spine-01', 'e100-dist-dmz', 'fiber', '40G', 0.3);
  addLink('e100-spine-01', 'e100-dist-prod', 'fiber', '100G', 0.2);
  addLink('e100-spine-02', 'e100-dist-prod', 'fiber', '100G', 0.2);
  addLink('e100-spine-02', 'e100-dist-data', 'fiber', '100G', 0.2);
  addLink('e100-spine-01', 'e100-dist-corp', 'fiber', '40G', 0.3);
  addLink('e100-spine-02', 'e100-dist-corp', 'fiber', '40G', 0.3);

  // Distribution -> Load Balancers & ToR Switches
  addLink('e100-dist-dmz', 'e100-lb-01', 'trunk', '25G', 0.4);
  addLink('e100-dist-dmz', 'e100-lb-02', 'trunk', '25G', 0.4);
  addLink('e100-dist-prod', 'e100-lb-03', 'trunk', '25G', 0.3);
  addLink('e100-dist-prod', 'e100-lb-04', 'trunk', '25G', 0.3);
  for (const tor of torSpecs) {
    addLink(tor.parent, tor.id, 'fiber', '40G', 0.3);
  }

  // Corp / IoT Switch -> 8 APs
  for (let i = 1; i <= 8; i++) {
    addLink(i <= 4 ? 'e100-tor-eng' : 'e100-tor-sec', `e100-ap-0${i}`, 'trunk', '2.5G', 1.1);
  }

  // DMZ Load Balancers & Switch -> 6 DMZ Servers
  addLink('e100-lb-01', 'e100-web-01', 'ethernet', '10G', 0.4);
  addLink('e100-lb-01', 'e100-web-02', 'ethernet', '10G', 0.4);
  addLink('e100-lb-02', 'e100-web-03', 'ethernet', '10G', 0.4);
  addLink('e100-lb-02', 'e100-web-04', 'ethernet', '10G', 0.4);
  addLink('e100-dist-dmz', 'e100-dns-01', 'ethernet', '10G', 0.5);
  addLink('e100-dist-dmz', 'e100-dns-02', 'ethernet', '10G', 0.5);

  // Prod ToR & API GW -> 12 Prod Compute Servers
  for (let i = 1; i <= 12; i++) {
    const id = `e100-srv-${String(i).padStart(2, '0')}`;
    const parent = i <= 4 ? (i <= 2 ? 'e100-lb-03' : 'e100-lb-04') : i <= 8 ? 'e100-tor-app1' : 'e100-tor-app2';
    addLink(parent, id, 'ethernet', '25G', 0.5);
  }

  // Data ToR -> 10 DB & 8 Storage Nodes
  for (let i = 1; i <= 10; i++) {
    addLink('e100-tor-db', `e100-db-${String(i).padStart(2, '0')}`, 'fiber', '25G', 0.4);
  }
  for (let i = 1; i <= 8; i++) {
    addLink('e100-tor-stor', `e100-stor-${String(i).padStart(2, '0')}`, 'fiber', '40G', 0.4);
  }

  // Corp Switch & APs -> 18 Workstations
  for (let i = 1; i <= 18; i++) {
    const id = `e100-ws-${String(i).padStart(2, '0')}`;
    if (i <= 6) {
      addLink('e100-tor-eng', id, 'ethernet', '1G', 0.9);
    } else {
      const apIdx = ((i - 7) % 6) + 1;
      addLink(`e100-ap-0${apIdx}`, id, 'wireless', '1.2G', 2.4);
    }
  }

  // IoT Switch & APs -> 12 IoT Devices
  for (let i = 1; i <= 12; i++) {
    const id = `e100-iot-${String(i).padStart(2, '0')}`;
    if (i <= 8) {
      addLink('e100-tor-sec', id, 'ethernet', '100M', 1.2);
    } else {
      const apIdx = i <= 10 ? 7 : 8;
      addLink(`e100-ap-0${apIdx}`, id, 'wireless', '300M', 3.1);
    }
  }

  const laidOutNodes = applyTopologyLayout(nodes, links, 'radial');

  return {
    id: 'enterprise-100-campus',
    name: 'Enterprise Campus (100 Nodes)',
    description:
      'Full-scale 100-host 4-tier campus topology spanning redundant WAN edge, spine-leaf switching, compute/data clusters, and campus endpoints & IoT.',
    updatedAt: '2026-12-21T07:05:00Z',
    layoutMode: 'radial',
    nodes: laidOutNodes,
    links,
  };
}

export const ENTERPRISE_100_PRESET: TopologyMap = buildEnterprise100Topology();

const RAW_PRESET_TOPOLOGIES: TopologyMap[] = [
  {
    id: 'campus-core-dmz',
    name: 'Campus Core & DMZ',
    description: 'Three-tier enterprise topology with edge firewall, redundant core routers, DMZ web tier, and internal VLANs.',
    updatedAt: '2026-12-12T09:00:00Z',
    layoutMode: 'radial',
    nodes: [
      {
        id: 'isp-gw',
        hostname: 'transit-isp-01',
        ip: '203.0.113.1',
        vendor: 'Juniper Networks',
        subnet: '203.0.113.0/30',
        role: 'cloud_gateway',
        os: 'junos',
        osVersion: 'Junos 23.4R1',
        status: 'up',
        latencyMs: 6.4,
        latencyHistory: [6.1, 6.5, 6.2, 6.8, 6.4],
        services: [
          { port: 179, protocol: 'tcp', service: 'bgp', version: 'BGP-4', state: 'open' },
        ],
        x: 900,
        y: 90,
      },
      {
        id: 'edge-fw',
        hostname: 'fw-perimeter-01',
        ip: '10.0.0.1',
        mac: '00:1b:17:4a:12:01',
        vendor: 'Palo Alto Networks',
        subnet: '10.0.0.0/24',
        vlan: 'VLAN 10',
        role: 'firewall',
        os: 'bsd',
        osVersion: 'PAN-OS 11.1',
        status: 'up',
        latencyMs: 1.2,
        latencyHistory: [1.1, 1.3, 1.2, 1.2, 1.2],
        services: [
          { port: 443, protocol: 'tcp', service: 'https-mgmt', state: 'open' },
          { port: 500, protocol: 'udp', service: 'ikev2', state: 'open' },
        ],
        x: 900,
        y: 240,
      },
      {
        id: 'core-rtr',
        hostname: 'core-rtr-01',
        ip: '10.0.1.1',
        mac: '00:1e:bd:9c:01:10',
        vendor: 'Cisco Systems',
        subnet: '10.0.1.0/24',
        vlan: 'VLAN 20',
        role: 'router',
        os: 'cisco_ios',
        osVersion: 'IOS XE 17.9',
        status: 'up',
        latencyMs: 0.8,
        latencyHistory: [0.8, 0.9, 0.8, 0.7, 0.8],
        services: [
          { port: 22, protocol: 'tcp', service: 'ssh', version: 'Cisco SSH 2.0', state: 'open' },
          { port: 161, protocol: 'udp', service: 'snmp', version: 'SNMPv3', state: 'open' },
          { port: 179, protocol: 'tcp', service: 'bgp', state: 'open' },
        ],
        x: 900,
        y: 390,
      },
      {
        id: 'dmz-sw',
        hostname: 'sw-dmz-01',
        ip: '10.10.0.2',
        mac: '3c:fd:fe:21:8a:02',
        vendor: 'Arista Networks',
        subnet: '10.10.0.0/24',
        vlan: 'VLAN 100 (DMZ)',
        role: 'switch',
        os: 'linux',
        osVersion: 'EOS 4.30',
        status: 'up',
        latencyMs: 0.9,
        latencyHistory: [0.9, 1.0, 0.9, 0.9, 0.9],
        services: [
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
          { port: 161, protocol: 'udp', service: 'snmp', state: 'open' },
        ],
        x: 275,
        y: 550,
      },
      {
        id: 'lb-01',
        hostname: 'haproxy-dmz-01',
        ip: '10.10.0.10',
        mac: '52:54:00:81:44:10',
        vendor: 'QEMU Virtual',
        subnet: '10.10.0.0/24',
        vlan: 'VLAN 100 (DMZ)',
        role: 'load_balancer',
        os: 'linux',
        osVersion: 'Debian 12 (6.1)',
        status: 'up',
        latencyMs: 1.5,
        latencyHistory: [1.4, 1.6, 1.5, 1.5, 1.5],
        services: [
          { port: 80, protocol: 'tcp', service: 'http', version: 'HAProxy 2.8', state: 'open' },
          { port: 443, protocol: 'tcp', service: 'https', version: 'TLS 1.3', state: 'open' },
          { port: 22, protocol: 'tcp', service: 'ssh', version: 'OpenSSH 9.2', state: 'open' },
        ],
        x: 150,
        y: 710,
      },
      {
        id: 'web-01',
        hostname: 'web-edge-01',
        ip: '10.10.0.21',
        mac: '52:54:00:81:44:21',
        vendor: 'QEMU Virtual',
        subnet: '10.10.0.0/24',
        vlan: 'VLAN 100 (DMZ)',
        role: 'server',
        os: 'linux',
        osVersion: 'Ubuntu 24.04 LTS',
        status: 'up',
        latencyMs: 1.8,
        latencyHistory: [1.7, 1.8, 1.9, 1.7, 1.8],
        services: [
          { port: 443, protocol: 'tcp', service: 'https', version: 'nginx 1.26', state: 'open' },
          { port: 9100, protocol: 'tcp', service: 'node_exporter', state: 'open' },
        ],
        x: 150,
        y: 865,
      },
      {
        id: 'dns-01',
        hostname: 'ns-auth-01',
        ip: '10.10.0.53',
        mac: '52:54:00:81:44:53',
        vendor: 'QEMU Virtual',
        subnet: '10.10.0.0/24',
        vlan: 'VLAN 100 (DMZ)',
        role: 'server',
        os: 'bsd',
        osVersion: 'FreeBSD 14.1',
        status: 'up',
        latencyMs: 1.4,
        latencyHistory: [1.3, 1.4, 1.4, 1.5, 1.4],
        services: [
          { port: 53, protocol: 'udp', service: 'domain', version: 'Unbound 1.20', state: 'open' },
          { port: 53, protocol: 'tcp', service: 'domain', version: 'Unbound 1.20', state: 'open' },
        ],
        x: 400,
        y: 710,
      },
      {
        id: 'dist-sw-corp',
        hostname: 'sw-dist-corp-01',
        ip: '10.20.0.2',
        mac: '00:1e:bd:9c:20:02',
        vendor: 'Cisco Systems',
        subnet: '10.20.0.0/24',
        vlan: 'VLAN 200 (Corp)',
        role: 'switch',
        os: 'cisco_ios',
        osVersion: 'IOS XE 17.6',
        status: 'up',
        latencyMs: 0.7,
        latencyHistory: [0.7, 0.7, 0.8, 0.7, 0.7],
        services: [
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
        ],
        x: 900,
        y: 550,
      },
      {
        id: 'app-01',
        hostname: 'api-core-01',
        ip: '10.20.0.30',
        mac: '52:54:00:aa:20:30',
        vendor: 'Dell PowerEdge',
        subnet: '10.20.0.0/24',
        vlan: 'VLAN 200 (Corp)',
        role: 'server',
        os: 'linux',
        osVersion: 'Debian 12',
        status: 'degraded',
        latencyMs: 14.2,
        latencyHistory: [2.1, 3.0, 9.4, 15.8, 14.2],
        services: [
          { port: 8080, protocol: 'tcp', service: 'http-alt', version: 'Go net/http', state: 'open' },
          { port: 22, protocol: 'tcp', service: 'ssh', version: 'OpenSSH 9.2', state: 'open' },
        ],
        notes: 'Elevated RPC latency observed from core switch.',
        x: 650,
        y: 710,
      },
      {
        id: 'db-01',
        hostname: 'pg-primary-01',
        ip: '10.20.0.40',
        mac: '52:54:00:aa:20:40',
        vendor: 'Dell PowerEdge',
        subnet: '10.20.0.0/24',
        vlan: 'VLAN 200 (Corp)',
        role: 'database',
        os: 'linux',
        osVersion: 'RHEL 9.4',
        status: 'up',
        latencyMs: 1.1,
        latencyHistory: [1.1, 1.2, 1.0, 1.1, 1.1],
        services: [
          { port: 5432, protocol: 'tcp', service: 'postgresql', version: 'PostgreSQL 16.4', state: 'open' },
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
        ],
        x: 900,
        y: 710,
      },
      {
        id: 'nas-01',
        hostname: 'san-archive-01',
        ip: '10.20.0.55',
        mac: '00:11:32:9e:55:01',
        vendor: 'Synology / ZFS',
        subnet: '10.20.0.0/24',
        vlan: 'VLAN 200 (Corp)',
        role: 'storage',
        os: 'bsd',
        osVersion: 'TrueNAS CORE 13',
        status: 'up',
        latencyMs: 1.3,
        latencyHistory: [1.2, 1.3, 1.3, 1.4, 1.3],
        services: [
          { port: 2049, protocol: 'tcp', service: 'nfs', version: 'NFSv4.2', state: 'open' },
          { port: 445, protocol: 'tcp', service: 'smb', state: 'open' },
        ],
        x: 1150,
        y: 710,
      },
      {
        id: 'ap-floor2',
        hostname: 'ap-north-02',
        ip: '10.30.0.12',
        mac: '74:83:c2:19:00:12',
        vendor: 'Ubiquiti',
        subnet: '10.30.0.0/24',
        vlan: 'VLAN 300 (WLAN)',
        role: 'access_point',
        os: 'embedded',
        osVersion: 'UniFi OS 7.0',
        status: 'up',
        latencyMs: 2.3,
        latencyHistory: [2.2, 2.5, 2.3, 2.1, 2.3],
        services: [
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
        ],
        x: 1525,
        y: 550,
      },
      {
        id: 'ws-eng-04',
        hostname: 'noc-workstation-04',
        ip: '10.30.0.104',
        mac: 'a4:83:e7:33:10:04',
        vendor: 'Apple',
        subnet: '10.30.0.0/24',
        vlan: 'VLAN 300 (WLAN)',
        role: 'workstation',
        os: 'macos',
        osVersion: 'macOS 15.2',
        status: 'up',
        latencyMs: 4.8,
        latencyHistory: [4.5, 5.1, 4.9, 4.7, 4.8],
        services: [
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'filtered' },
        ],
        x: 1400,
        y: 710,
      },
      {
        id: 'cam-lobby',
        hostname: 'badge-ctrl-01',
        ip: '10.30.0.210',
        mac: '00:40:8c:77:02:10',
        vendor: 'Axis Communications',
        subnet: '10.30.0.0/24',
        vlan: 'VLAN 300 (WLAN)',
        role: 'iot',
        os: 'embedded',
        osVersion: 'Embedded Linux 4.19',
        status: 'down',
        latencyMs: null,
        latencyHistory: [3.2, 3.4, 8.9],
        services: [
          { port: 554, protocol: 'tcp', service: 'rtsp', state: 'closed' },
        ],
        notes: 'No heartbeat since 08:42 UTC.',
        x: 1650,
        y: 710,
      },
    ],
    links: [
      { id: 'l1', source: 'isp-gw', target: 'edge-fw', type: 'fiber', bandwidth: '10G', latencyMs: 5.2 },
      { id: 'l2', source: 'edge-fw', target: 'core-rtr', type: 'fiber', bandwidth: '25G', latencyMs: 0.4 },
      { id: 'l3', source: 'core-rtr', target: 'dmz-sw', type: 'trunk', bandwidth: '10G', latencyMs: 0.5 },
      { id: 'l4', source: 'dmz-sw', target: 'lb-01', type: 'ethernet', bandwidth: '10G', latencyMs: 0.6 },
      { id: 'l5', source: 'lb-01', target: 'web-01', type: 'ethernet', bandwidth: '10G', latencyMs: 0.4 },
      { id: 'l6', source: 'dmz-sw', target: 'dns-01', type: 'ethernet', bandwidth: '1G', latencyMs: 0.5 },
      { id: 'l7', source: 'core-rtr', target: 'dist-sw-corp', type: 'fiber', bandwidth: '40G', latencyMs: 0.3 },
      { id: 'l8', source: 'dist-sw-corp', target: 'app-01', type: 'ethernet', bandwidth: '10G', latencyMs: 13.5 },
      { id: 'l9', source: 'dist-sw-corp', target: 'db-01', type: 'fiber', bandwidth: '25G', latencyMs: 0.4 },
      { id: 'l10', source: 'dist-sw-corp', target: 'nas-01', type: 'fiber', bandwidth: '25G', latencyMs: 0.6 },
      { id: 'l11', source: 'core-rtr', target: 'ap-floor2', type: 'trunk', bandwidth: '2.5G', latencyMs: 1.5 },
      { id: 'l12', source: 'ap-floor2', target: 'ws-eng-04', type: 'wireless', bandwidth: '1.2G', latencyMs: 2.5 },
      { id: 'l13', source: 'ap-floor2', target: 'cam-lobby', type: 'ethernet', bandwidth: '100M', latencyMs: 0 },
    ],
  },
  ENTERPRISE_100_PRESET,
  {
    id: 'home-lab-vlans',
    name: 'Home Lab & WireGuard Mesh',
    description: 'Compact lab topology with OPNsense gateway, Proxmox hypervisor cluster, NAS, and remote WireGuard peer.',
    updatedAt: '2026-12-12T08:30:00Z',
    layoutMode: 'radial',
    nodes: [
      {
        id: 'hl-fw',
        hostname: 'opnsense-gw',
        ip: '192.168.10.1',
        mac: '00:e0:67:12:40:01',
        vendor: 'Protectli',
        subnet: '192.168.10.0/24',
        vlan: 'LAN / Trunk',
        role: 'firewall',
        os: 'bsd',
        osVersion: 'FreeBSD 14 / OPNsense 24.7',
        status: 'up',
        latencyMs: 0.5,
        services: [
          { port: 53, protocol: 'udp', service: 'unbound', state: 'open' },
          { port: 443, protocol: 'tcp', service: 'https', state: 'open' },
          { port: 51820, protocol: 'udp', service: 'wireguard', state: 'open' },
        ],
        x: 700,
        y: 340,
      },
      {
        id: 'hl-sw',
        hostname: 'mikrotik-crs326',
        ip: '192.168.10.2',
        vendor: 'MikroTik',
        subnet: '192.168.10.0/24',
        role: 'switch',
        os: 'embedded',
        osVersion: 'RouterOS 7.16',
        status: 'up',
        latencyMs: 0.4,
        services: [
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
          { port: 8291, protocol: 'tcp', service: 'winbox', state: 'open' },
        ],
        x: 420,
        y: 340,
      },
      {
        id: 'hl-pve1',
        hostname: 'pve-node-01',
        ip: '192.168.10.11',
        vendor: 'Supermicro',
        subnet: '192.168.10.0/24',
        role: 'server',
        os: 'linux',
        osVersion: 'Proxmox VE 8.2',
        status: 'up',
        latencyMs: 0.9,
        services: [
          { port: 8006, protocol: 'tcp', service: 'pveproxy', state: 'open' },
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
        ],
        x: 150,
        y: 180,
      },
      {
        id: 'hl-pve2',
        hostname: 'pve-node-02',
        ip: '192.168.10.12',
        vendor: 'Lenovo ThinkCentre',
        subnet: '192.168.10.0/24',
        role: 'server',
        os: 'linux',
        osVersion: 'Proxmox VE 8.2',
        status: 'up',
        latencyMs: 1.0,
        services: [
          { port: 8006, protocol: 'tcp', service: 'pveproxy', state: 'open' },
          { port: 22, protocol: 'tcp', service: 'ssh', state: 'open' },
        ],
        x: 150,
        y: 490,
      },
      {
        id: 'hl-nas',
        hostname: 'zfs-vault',
        ip: '192.168.10.20',
        vendor: 'Custom TrueNAS',
        subnet: '192.168.10.0/24',
        role: 'storage',
        os: 'linux',
        osVersion: 'TrueNAS SCALE 24.04',
        status: 'up',
        latencyMs: 0.8,
        services: [
          { port: 445, protocol: 'tcp', service: 'smb', state: 'open' },
          { port: 2049, protocol: 'tcp', service: 'nfs', state: 'open' },
        ],
        x: 420,
        y: 520,
      },
      {
        id: 'hl-vps',
        hostname: 'vps-relay-eu',
        ip: '198.51.100.42',
        vendor: 'Hetzner Cloud',
        subnet: '198.51.100.0/24',
        role: 'cloud_gateway',
        os: 'linux',
        osVersion: 'Debian 12',
        status: 'up',
        latencyMs: 28.4,
        services: [
          { port: 443, protocol: 'tcp', service: 'caddy', state: 'open' },
          { port: 51820, protocol: 'udp', service: 'wireguard', state: 'open' },
        ],
        x: 990,
        y: 200,
      },
      {
        id: 'hl-ap',
        hostname: 'u6-mesh-living',
        ip: '192.168.20.5',
        vendor: 'Ubiquiti',
        subnet: '192.168.20.0/24',
        vlan: 'VLAN 20 (IoT/Guest)',
        role: 'access_point',
        os: 'embedded',
        osVersion: 'UniFi 6.6',
        status: 'up',
        latencyMs: 1.9,
        services: [],
        x: 990,
        y: 480,
      },
    ],
    links: [
      { id: 'hl-l1', source: 'hl-fw', target: 'hl-sw', type: 'fiber', bandwidth: '10G', latencyMs: 0.2 },
      { id: 'hl-l2', source: 'hl-sw', target: 'hl-pve1', type: 'fiber', bandwidth: '10G', latencyMs: 0.4 },
      { id: 'hl-l3', source: 'hl-sw', target: 'hl-pve2', type: 'ethernet', bandwidth: '2.5G', latencyMs: 0.5 },
      { id: 'hl-l4', source: 'hl-sw', target: 'hl-nas', type: 'fiber', bandwidth: '10G', latencyMs: 0.3 },
      { id: 'hl-l5', source: 'hl-fw', target: 'hl-vps', type: 'tunnel', bandwidth: '1G', latencyMs: 28.0, label: 'wg0' },
      { id: 'hl-l6', source: 'hl-fw', target: 'hl-ap', type: 'trunk', bandwidth: '1G', latencyMs: 1.4 },
    ],
  },
  {
    id: 'blank-canvas',
    name: 'Blank Topology',
    description: 'Clean workspace ready for manual node placement, live DNS discovery, or Nmap/Traceroute import.',
    updatedAt: '2026-12-12T09:00:00Z',
    layoutMode: 'radial',
    nodes: [],
    links: [],
  },
];

export const PRESET_TOPOLOGIES: TopologyMap[] = RAW_PRESET_TOPOLOGIES.map((preset) =>
  preset.id === 'campus-core-dmz'
    ? {
        ...preset,
        nodes: applyTopologyLayout(preset.nodes, preset.links, 'radial'),
      }
    : preset
);
