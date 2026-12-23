import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Download, Globe, Network, Play, Radar, RefreshCw, Terminal } from 'lucide-react';
import { apiFetch, triggerProtectedDownload } from '../utils/authClient';
import type {
  CapabilitiesResponse,
  DnsProbeResponse,
  HostProbeResponse,
  LanScanResponse,
  LocalInterfaceInfo,
  NetworkLink,
  NetworkNode,
  ServicePort,
  SnmpAuthProtocol,
  SnmpDiscoveryResponse,
  SnmpSecurityLevel,
  SnmpVersion,
} from '../types/network';
import {
  buildLanAgentScript,
  countPortsInSpec,
  inferServiceName,
  lanScanToTopology,
  LOCAL_AGENT_URL,
  PORT_SCAN_PRESETS,
} from '../utils/lanAgentScript';
import { DeviceIcon, OS_LABELS, ROLE_LABELS } from './DeviceIcon';
import { SelfHostQuickstartPanel } from './SelfHostQuickstartPanel';

declare const __APP_VERSION__: string;
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '2.7.2';

interface DiscoveryViewProps {
  existingNodes?: NetworkNode[];
  onCommitDiscovered: (
    nodes: NetworkNode[],
    links: NetworkLink[],
    mode: 'merge' | 'new',
    mapTitle?: string,
    options?: { enableDaemon?: boolean }
  ) => void;
  onJumpToMonitor?: () => void;
}

type DiscoveryTab = 'local_lan' | 'snmp_l2' | 'public_dns';
type ScannerBackend = 'checking' | 'local_server' | 'local_agent' | 'cloud_only';

function isPrivateOrLocalTarget(target: string): boolean {
  const clean = target.trim().toLowerCase();
  if (/^(10\.|127\.|192\.168\.|169\.254\.)/.test(clean)) return true;
  const m = clean.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return clean === 'localhost' || clean.endsWith('.local') || clean.endsWith('.lan');
}

export function DiscoveryView({
  existingNodes = [],
  onCommitDiscovered,
  onJumpToMonitor,
}: DiscoveryViewProps) {
  const [tab, setTab] = useState<DiscoveryTab>('local_lan');

  // Local LAN scanner state
  const [backendMode, setBackendMode] = useState<ScannerBackend>('checking');
  const [interfaces, setInterfaces] = useState<LocalInterfaceInfo[]>([]);
  const [hostMachineName, setHostMachineName] = useState<string | null>(null);
  const [cidrInput, setCidrInput] = useState('192.168.1.0/24');
  const [lanPortPreset, setLanPortPreset] = useState<string>('extended');
  const [customLanPortSpec, setCustomLanPortSpec] = useState('1-2048,3306,5432,8000-9500');
  const [lanScanning, setLanScanning] = useState(false);
  const [quickMapping, setQuickMapping] = useState(false);
  const [quickMapError, setQuickMapError] = useState<string | null>(null);
  const [scanningElapsedSec, setScanningElapsedSec] = useState(0);
  const [lanError, setLanError] = useState<string | null>(null);
  const [capabilitiesHint, setCapabilitiesHint] = useState<string | null>(null);
  const [lanScanInfo, setLanScanInfo] = useState<{
    scannedCount: number;
    durationMs: number;
    cidr: string;
    totalPortsScanned: number;
  } | null>(null);
  const [lanResult, setLanResult] = useState<{ nodes: NetworkNode[]; links: NetworkLink[] } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<'agent' | 'nmap' | null>(null);

  // SNMP / LLDP / CDP Layer-2 switch discovery state (SNMPv2c + SNMPv3 USM)
  const [snmpVersion, setSnmpVersion] = useState<SnmpVersion>('3');
  const [snmpTarget, setSnmpTarget] = useState('192.168.1.1');
  const [snmpCommunity, setSnmpCommunity] = useState('public');
  const [snmpUsername, setSnmpUsername] = useState('');
  const [snmpSecurityLevel, setSnmpSecurityLevel] = useState<SnmpSecurityLevel>('authPriv');
  const [snmpAuthProtocol, setSnmpAuthProtocol] = useState<SnmpAuthProtocol>('SHA256');
  const [snmpAuthPassword, setSnmpAuthPassword] = useState('');
  const [snmpPrivPassword, setSnmpPrivPassword] = useState('');
  const [snmpPort, setSnmpPort] = useState('161');
  const [snmpLoading, setSnmpLoading] = useState(false);
  const [snmpError, setSnmpError] = useState<string | null>(null);
  const [snmpResponse, setSnmpResponse] = useState<SnmpDiscoveryResponse | null>(null);
  const [snmpGraph, setSnmpGraph] = useState<{ nodes: NetworkNode[]; links: NetworkLink[] } | null>(null);

  // Public DNS & TCP discovery state
  const [publicTarget, setPublicTarget] = useState('example.com');
  const [publicPortPreset, setPublicPortPreset] = useState<string>('well_known');
  const [customPublicPortSpec, setCustomPublicPortSpec] = useState('1-2048,3306,8080,8443');
  const [publicLoading, setPublicLoading] = useState(false);
  const [publicError, setPublicError] = useState<string | null>(null);
  const [dnsResult, setDnsResult] = useState<DnsProbeResponse | null>(null);
  const [hostResult, setHostResult] = useState<HostProbeResponse | null>(null);
  const [discoveredPublic, setDiscoveredPublic] = useState<{ nodes: NetworkNode[]; links: NetworkLink[] } | null>(null);

  const detectScannerBackend = useCallback(async () => {
    setBackendMode('checking');
    let capFailure: string | null = null;
    try {
      const capController = new AbortController();
      const capTimer = setTimeout(() => capController.abort(), 3000);
      const capRes = await apiFetch('/api/capabilities', {
        cache: 'no-store',
        signal: capController.signal,
      });
      clearTimeout(capTimer);
      if (capRes.ok) {
        const cap = (await capRes.json()) as CapabilitiesResponse;
        if (cap.localLanScan) {
          setBackendMode('local_server');
          setCapabilitiesHint(null);
          setInterfaces(cap.interfaces ?? []);
          setHostMachineName(cap.hostname ?? null);
          if (cap.interfaces?.length > 0) {
            setCidrInput(cap.interfaces[0].cidr);
          }
          return;
        }
      } else {
        capFailure = `Backend check returned HTTP ${capRes.status}.`;
      }
    } catch {
      capFailure =
        'Browser blocked or failed to reach /api/capabilities. If using self-signed HTTPS or Brave, unregister any stale Service Worker, lower Shields, or allow Local Network access for this site.';
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 1100);
      const agentRes = await fetch(`${LOCAL_AGENT_URL}/health`, {
        cache: 'no-store',
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (agentRes.ok) {
        const agent = (await agentRes.json()) as CapabilitiesResponse & { ok?: boolean };
        if (agent.ok) {
          setBackendMode('local_agent');
          setCapabilitiesHint(null);
          setInterfaces(agent.interfaces ?? []);
          setHostMachineName(agent.hostname ?? null);
          if (agent.interfaces?.length > 0) {
            setCidrInput(agent.interfaces[0].cidr);
          }
          return;
        }
      }
    } catch {
      // Local companion agent not running yet
    }

    setCapabilitiesHint(capFailure);
    setBackendMode('cloud_only');
    setInterfaces([]);
    setHostMachineName(null);
  }, []);

  useEffect(() => {
    detectScannerBackend();
  }, [detectScannerBackend]);

  useEffect(() => {
    if (backendMode !== 'cloud_only') return;
    const onFocus = () => {
      detectScannerBackend();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [backendMode, detectScannerBackend]);

  useEffect(() => {
    if (!lanScanning) {
      setScanningElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setScanningElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [lanScanning]);

  const effectiveLanPortSpec =
    lanPortPreset === 'custom'
      ? customLanPortSpec.trim() || '1-4096'
      : (PORT_SCAN_PRESETS.find((p) => p.id === lanPortPreset)?.spec ?? '1-4096');
  const lanPortCount = countPortsInSpec(effectiveLanPortSpec);

  const effectivePublicPortSpec =
    publicPortPreset === 'custom'
      ? customPublicPortSpec.trim() || '1-1024'
      : (PORT_SCAN_PRESETS.find((p) => p.id === publicPortPreset)?.spec ?? '1-1024');
  const publicPortCount = countPortsInSpec(effectivePublicPortSpec);

  const runLocalLanScan = async () => {
    const cleanCidr = cidrInput.trim();
    if (!cleanCidr) return;
    if (lanPortCount === 0) {
      setLanError('Enter at least one valid port or range (1-65535).');
      return;
    }
    setLanScanning(true);
    setLanError(null);
    setLanResult(null);
    setLanScanInfo(null);

    try {
      const endpoint = backendMode === 'local_server' ? '/api/probe/lan' : `${LOCAL_AGENT_URL}/scan`;
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cidr: cleanCidr,
          portRange: effectiveLanPortSpec,
        }),
      });
      const data = (await res.json()) as LanScanResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Local LAN scan failed.');
      }

      const graph = lanScanToTopology(data);
      setLanResult(graph);
      setLanScanInfo({
        scannedCount: data.scannedCount,
        durationMs: data.durationMs,
        cidr: data.cidr,
        totalPortsScanned: data.totalPortsScanned ?? lanPortCount,
      });
    } catch (err) {
      setLanError(
        err instanceof Error
          ? err.message
          : 'Could not reach the local LAN scanner. Make sure fyxor-lan-agent.mjs is running.'
      );
    } finally {
      setLanScanning(false);
    }
  };

  const runQuickMapLan = async (enableDaemon: boolean) => {
    const cleanCidr = cidrInput.trim();
    if (!cleanCidr) return;
    const fastSpec = PORT_SCAN_PRESETS.find((p) => p.id === 'well_known')?.spec ?? '1-1024';
    setLanScanning(true);
    setQuickMapping(true);
    setQuickMapError(null);
    setLanError(null);
    setLanResult(null);
    setLanScanInfo(null);

    try {
      const endpoint = backendMode === 'local_server' ? '/api/probe/lan' : `${LOCAL_AGENT_URL}/scan`;
      const res = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cidr: cleanCidr,
          portRange: fastSpec,
        }),
      });
      const data = (await res.json()) as LanScanResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? 'Local LAN scan failed.');
      }

      const graph = lanScanToTopology(data);
      setLanResult(graph);
      setLanScanInfo({
        scannedCount: data.scannedCount,
        durationMs: data.durationMs,
        cidr: data.cidr,
        totalPortsScanned: data.totalPortsScanned ?? countPortsInSpec(fastSpec),
      });

      if (graph.nodes.length === 0) {
        const msg = `Scan completed on ${data.cidr} with 0 responding hosts. Verify the subnet or try another interface below.`;
        setQuickMapError(msg);
        setLanError(msg);
        return;
      }

      onCommitDiscovered(
        graph.nodes,
        graph.links,
        'new',
        `LAN ${data.cidr}`,
        enableDaemon ? { enableDaemon: true } : undefined
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Could not complete quick LAN mapping. Check local scanner connection.';
      setQuickMapError(msg);
      setLanError(msg);
    } finally {
      setQuickMapping(false);
      setLanScanning(false);
    }
  };

  const downloadAgentScript = () => {
    const script = buildLanAgentScript();
    const blob = new Blob([script], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'fyxor-lan-agent.mjs';
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyCommand = async (kind: 'agent' | 'nmap', text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedCmd(kind);
    setTimeout(() => setCopiedCmd(null), 1800);
  };

  const runPublicDiscovery = async () => {
    const clean = publicTarget.trim();
    if (!clean) return;
    setPublicLoading(true);
    setPublicError(null);
    setDnsResult(null);
    setHostResult(null);
    setDiscoveredPublic(null);

    try {
      if (isPrivateOrLocalTarget(clean) && backendMode === 'local_agent') {
        const res = await fetch(`${LOCAL_AGENT_URL}/probe-host`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: clean, portRange: effectivePublicPortSpec }),
        });
        const hostJson = (await res.json()) as HostProbeResponse & { error?: string };
        if (!res.ok) {
          throw new Error(hostJson.error ?? 'Local host probe failed.');
        }

        const now = Date.now();
        const services: ServicePort[] = hostJson.ports
          .filter((p) => p.open)
          .map((p) => ({
            port: p.port,
            protocol: 'tcp',
            service: inferServiceName(p.port),
            version: p.banner,
            state: 'open',
            latencyMs: p.latencyMs,
          }));
        const subnet = hostJson.ip.includes('.') ? `${hostJson.ip.split('.').slice(0, 3).join('.')}.0/24` : 'Local LAN';

        const openPortSet = new Set(services.map((s) => s.port));
        const lowerTarget = hostJson.target.toLowerCase();
        const isIos = openPortSet.has(62078) || /(iphone|ipad)/i.test(lowerTarget);
        const isAndroid =
          openPortSet.has(5555) ||
          /(pixel|galaxy|android|oneplus|xiaomi|redmi|poco|moto|motorola|huawei|honor|oppo|vivo|realme|\bsm-[gsafn]\d)/i.test(lowerTarget);
        const isLaptop =
          !isIos &&
          !isAndroid &&
          (/(macbook|mbp|mba|laptop|notebook|thinkpad|ideapad|yoga|xps|latitude|inspiron|elitebook|probook|pavilion|envy|spectre|zenbook|vivobook|zephyrus|chromebook|surface|framework|matebook|\bgram\b)/i.test(
            lowerTarget
          ) ||
            (openPortSet.has(548) && !openPortSet.has(80) && !openPortSet.has(443)));
        const inferredRole = isIos || isAndroid ? 'phone' : isLaptop ? 'laptop' : 'workstation';
        const inferredOs = isIos
          ? 'ios'
          : isAndroid
            ? 'android'
            : /macbook|mbp|mba/.test(lowerTarget) || openPortSet.has(548)
              ? 'macos'
              : openPortSet.has(445) || openPortSet.has(3389)
                ? 'windows'
                : 'linux';

        setHostResult(hostJson);
        setDnsResult({
          target: hostJson.target,
          primaryIp: hostJson.ip,
          family: 4,
          records: { a: [hostJson.ip], aaaa: [], mx: [], ns: [], ptr: [], txt: [] },
        });
        setDiscoveredPublic({
          nodes: [
            {
              id: `local-host-${now}`,
              hostname: hostJson.target,
              ip: hostJson.ip,
              subnet,
              role: inferredRole,
              os: inferredOs,
              osVersion: isIos ? 'iOS' : isAndroid ? 'Android' : inferredOs === 'macos' ? 'Apple macOS' : undefined,
              status: hostJson.reachable ? 'up' : 'down',
              latencyMs: hostJson.avgLatencyMs,
              services,
              x: 560,
              y: 280,
            },
          ],
          links: [],
        });
        return;
      }

      const [dnsRes, hostRes] = await Promise.all([
        apiFetch('/api/probe/dns', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: clean }),
        }),
        apiFetch('/api/probe/host', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ target: clean, portRange: effectivePublicPortSpec }),
        }),
      ]);

      const dnsJson = (await dnsRes.json()) as DnsProbeResponse & { error?: string };
      const hostJson = (await hostRes.json()) as HostProbeResponse & { error?: string };

      if (!dnsRes.ok) {
        throw new Error(dnsJson.error ?? 'DNS lookup failed.');
      }

      setDnsResult(dnsJson);
      if (hostRes.ok) {
        setHostResult(hostJson);
      }

      const nodes: NetworkNode[] = [];
      const links: NetworkLink[] = [];
      const now = Date.now();

      const primaryServices: ServicePort[] = (hostRes.ok ? hostJson.ports : [])
        .filter((p) => p.open)
        .map((p) => ({
          port: p.port,
          protocol: 'tcp',
          service: inferServiceName(p.port),
          version: p.banner || (p.port === 443 && hostJson.http?.server ? hostJson.http.server : undefined),
          state: 'open',
          latencyMs: p.latencyMs,
        }));

      const primaryId = `pub-root-${now}`;
      const primaryIp = dnsJson.primaryIp;
      const subnetPrefix = primaryIp.includes('.') ? `${primaryIp.split('.').slice(0, 3).join('.')}.0/24` : 'IPv6 / Public';

      nodes.push({
        id: primaryId,
        hostname: dnsJson.target,
        ip: primaryIp,
        subnet: subnetPrefix,
        role: 'server',
        os: 'linux',
        osVersion: hostRes.ok && hostJson.http?.server ? hostJson.http.server : undefined,
        status: hostRes.ok ? (hostJson.reachable ? 'up' : 'degraded') : 'up',
        latencyMs: hostRes.ok ? hostJson.avgLatencyMs : null,
        services: primaryServices,
        isPublicHost: !isPrivateOrLocalTarget(primaryIp),
        notes: hostRes.ok && hostJson.tls?.issuer ? `TLS Issuer: ${hostJson.tls.issuer}` : undefined,
        x: 600,
        y: 300,
      });

      dnsJson.records.a
        .filter((ip) => ip !== primaryIp)
        .slice(0, 3)
        .forEach((ip, idx) => {
          const id = `pub-a-${idx}-${now}`;
          nodes.push({
            id,
            hostname: `${dnsJson.target} (#${idx + 2})`,
            ip,
            subnet: subnetPrefix,
            role: 'load_balancer',
            os: 'linux',
            status: 'up',
            services: primaryServices,
            isPublicHost: true,
            x: 420 + idx * 280,
            y: 480,
          });
          links.push({
            id: `pub-la-${idx}-${now}`,
            source: primaryId,
            target: id,
            type: 'fiber',
            label: 'A-record',
          });
        });

      dnsJson.records.ns.slice(0, 3).forEach((nsHost, idx) => {
        const id = `pub-ns-${idx}-${now}`;
        nodes.push({
          id,
          hostname: nsHost,
          ip: 'NS Record',
          subnet: 'Authoritative DNS',
          role: 'server',
          os: 'bsd',
          status: 'up',
          services: [{ port: 53, protocol: 'udp', service: 'domain', state: 'open' }],
          isPublicHost: true,
          x: 240 + idx * 280,
          y: 120,
        });
        links.push({
          id: `pub-lns-${idx}-${now}`,
          source: id,
          target: primaryId,
          type: 'tunnel',
          label: 'NS',
        });
      });

      dnsJson.records.mx.slice(0, 2).forEach((mx, idx) => {
        const id = `pub-mx-${idx}-${now}`;
        nodes.push({
          id,
          hostname: mx.exchange,
          ip: `MX prio ${mx.priority}`,
          subnet: 'Mail Routing',
          role: 'cloud_gateway',
          os: 'linux',
          status: 'up',
          services: [{ port: 25, protocol: 'tcp', service: 'smtp', state: 'open' }],
          isPublicHost: true,
          x: 920,
          y: 220 + idx * 170,
        });
        links.push({
          id: `pub-lmx-${idx}-${now}`,
          source: primaryId,
          target: id,
          type: 'ethernet',
          label: `MX ${mx.priority}`,
        });
      });

      setDiscoveredPublic({ nodes, links });
    } catch (err) {
      setPublicError(err instanceof Error ? err.message : 'Discovery probe failed.');
    } finally {
      setPublicLoading(false);
    }
  };

  const runSnmpDiscovery = async () => {
    const cleanTarget = snmpTarget.trim();
    if (!cleanTarget) return;
    setSnmpLoading(true);
    setSnmpError(null);
    setSnmpResponse(null);
    setSnmpGraph(null);

    try {
      const portNum = Number(snmpPort) || 161;
      const bodyPayload =
        snmpVersion === '3'
          ? {
              version: '3',
              target: cleanTarget,
              port: portNum,
              username: snmpUsername.trim(),
              securityLevel: snmpSecurityLevel,
              authProtocol: snmpAuthProtocol,
              authPassword: snmpSecurityLevel === 'noAuthNoPriv' ? '' : snmpAuthPassword,
              privProtocol: snmpSecurityLevel === 'authPriv' ? 'AES128' : 'NONE',
              privPassword: snmpSecurityLevel === 'authPriv' ? snmpPrivPassword : '',
            }
          : {
              version: '2c',
              target: cleanTarget,
              community: snmpCommunity.trim() || 'public',
              port: portNum,
            };

      const res = await apiFetch('/api/probe/snmp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload),
      });
      const json = (await res.json()) as SnmpDiscoveryResponse & { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? 'SNMP discovery failed.');
      }
      setSnmpResponse(json);

      // Build L2 topology graph from SNMP devices, LLDP/CDP neighbors, and BRIDGE-MIB MAC correlations
      const now = Date.now();
      const nodes: NetworkNode[] = [];
      const links: NetworkLink[] = [];
      const nodeByKey = new Map<string, NetworkNode>();
      const linkSeen = new Set<string>();

      const existingByMac = new Map<string, NetworkNode>();
      for (const ex of existingNodes) {
        if (ex.mac) existingByMac.set(ex.mac.toUpperCase(), ex);
      }

      json.devices.forEach((dev, idx) => {
        const subnet = dev.ip.includes('.') ? `${dev.ip.split('.').slice(0, 3).join('.')}.0/24` : 'LAN';
        const primaryMac = dev.interfaces.find((i) => i.mac)?.mac;
        const upCount = dev.interfaces.filter((i) => i.operStatus === 'up').length;
        const node: NetworkNode = {
          id: `snmp-${idx}-${now}`,
          hostname: dev.sysName || dev.ip,
          ip: dev.ip,
          mac: primaryMac,
          vendor: dev.vendor,
          subnet,
          role: dev.role,
          os: dev.os,
          osVersion: dev.sysDescr.slice(0, 80) || undefined,
          status: 'up',
          latencyMs: dev.latencyMs,
          services: [{ port: portNum, protocol: 'udp', service: 'snmp', state: 'open', latencyMs: dev.latencyMs }],
          notes: `${dev.interfaces.length} interfaces (${upCount} up)${dev.sysLocation ? ` · ${dev.sysLocation}` : ''}`,
          x: 240 + (idx % 4) * 280,
          y: 160 + Math.floor(idx / 4) * 220,
        };
        nodes.push(node);
        nodeByKey.set(dev.ip.toLowerCase(), node);
        nodeByKey.set(node.hostname.toLowerCase(), node);
      });

      const addEdge = (srcId: string, dstId: string, label: string, speedMbps?: number | null) => {
        if (srcId === dstId) return;
        const edgeKey = [srcId, dstId].sort().join('::');
        if (linkSeen.has(edgeKey)) return;
        linkSeen.add(edgeKey);
        const bw =
          speedMbps && speedMbps >= 10000
            ? `${Math.round(speedMbps / 1000)}G`
            : speedMbps && speedMbps >= 1000
              ? `${Math.round(speedMbps / 1000)}G`
              : speedMbps
                ? `${speedMbps}M`
                : '1G';
        links.push({
          id: `l2-link-${links.length}-${now}`,
          source: srcId,
          target: dstId,
          type: speedMbps && speedMbps >= 10000 ? 'fiber' : 'ethernet',
          bandwidth: bw,
          label,
        });
      };

      // Map LLDP & CDP neighbors
      json.devices.forEach((dev) => {
        const srcNode = nodeByKey.get(dev.ip.toLowerCase());
        if (!srcNode) return;

        dev.neighbors.forEach((nbr, nIdx) => {
          const lookupIp = nbr.remoteIp?.toLowerCase();
          const lookupName = nbr.remoteName.toLowerCase();
          let dstNode =
            (lookupIp ? nodeByKey.get(lookupIp) : undefined) ??
            nodeByKey.get(lookupName);

          if (!dstNode) {
            dstNode = {
              id: `l2-nbr-${nodes.length}-${nIdx}-${now}`,
              hostname: nbr.remoteName,
              ip: nbr.remoteIp || nbr.remoteChassisId || 'L2 Neighbor',
              mac: nbr.remoteChassisId && /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/i.test(nbr.remoteChassisId) ? nbr.remoteChassisId : undefined,
              subnet: srcNode.subnet,
              role: /switch|catalyst|usw|procurve|nexus/i.test(`${nbr.remoteName} ${nbr.remotePlatform ?? ''}`)
                ? 'switch'
                : /ap|uap|u6|wireless/i.test(`${nbr.remoteName} ${nbr.remotePlatform ?? ''}`)
                  ? 'access_point'
                  : /router|gw|firewall|pfsense|opnsense/i.test(`${nbr.remoteName} ${nbr.remotePlatform ?? ''}`)
                    ? 'router'
                    : 'server',
              os: 'unknown',
              osVersion: nbr.remotePlatform?.slice(0, 80),
              status: 'up',
              services: [],
              notes: `Discovered via ${nbr.protocol} on ${srcNode.hostname} (${nbr.localPort})`,
              x: srcNode.x + 220,
              y: srcNode.y + 180 + (nIdx % 3) * 110,
            };
            nodes.push(dstNode);
            if (lookupIp) nodeByKey.set(lookupIp, dstNode);
            nodeByKey.set(lookupName, dstNode);
          }

          const matchedIf = dev.interfaces.find(
            (i) => i.ifIndex === nbr.localIfIndex || i.name === nbr.localPort
          );
          addEdge(
            srcNode.id,
            dstNode.id,
            `${nbr.localPort} ↔ ${nbr.remotePort} (${nbr.protocol})`,
            matchedIf?.speedMbps
          );
        });

        // Correlate BRIDGE-MIB MAC table entries with existing map hosts
        dev.fdbEntries.forEach((entry) => {
          const matchedExisting = existingByMac.get(entry.mac.toUpperCase());
          if (!matchedExisting) return;
          let targetNode = nodeByKey.get(matchedExisting.ip.toLowerCase());
          if (!targetNode) {
            targetNode = {
              ...matchedExisting,
              x: srcNode.x + 180,
              y: srcNode.y + 200,
            };
            nodes.push(targetNode);
            nodeByKey.set(matchedExisting.ip.toLowerCase(), targetNode);
          }
          const matchedIf = dev.interfaces.find((i) => i.ifIndex === entry.ifIndex);
          addEdge(srcNode.id, targetNode.id, `${entry.portName} (FDB MAC)`, matchedIf?.speedMbps);
        });
      });

      setSnmpGraph({ nodes, links });
    } catch (err) {
      setSnmpError(err instanceof Error ? err.message : 'SNMP discovery failed.');
    } finally {
      setSnmpLoading(false);
    }
  };

  const agentRunCmd = 'node ~/Downloads/fyxor-lan-agent.mjs';
  const nmapScanCmd = `nmap -T4 -p ${effectiveLanPortSpec} -oX lan-scan.xml ${cidrInput || '192.168.1.0/24'}`;
  const scannerReady = backendMode === 'local_server' || backendMode === 'local_agent';

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-black p-6 md:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
              Network Discovery
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Scan real local LAN devices via ARP & TCP probes, or inspect public hosts and DNS records.
            </p>
          </div>

          <div className="flex items-center p-1 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950">
            <button
              type="button"
              onClick={() => setTab('local_lan')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                tab === 'local_lan'
                  ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Radar className="w-3.5 h-3.5" />
              Local LAN Scan
            </button>
            <button
              type="button"
              onClick={() => setTab('snmp_l2')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                tab === 'snmp_l2'
                  ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Network className="w-3.5 h-3.5" />
              SNMP / L2 Switch
            </button>
            <button
              type="button"
              onClick={() => setTab('public_dns')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                tab === 'public_dns'
                  ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              Public Host / DNS
            </button>
          </div>
        </div>

        {tab === 'snmp_l2' ? (
          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-neutral-800">
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  SNMPv2c / SNMPv3 (USM) · LLDP · CDP · Switch Port Discovery
                </div>
                <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                  Query managed switches, routers, and firewalls over encrypted SNMPv3 (SHA-256/SHA-1/MD5 + AES-128) or SNMPv2c to map real IF-MIB interfaces, LLDP/CDP neighbor links, and BRIDGE-MIB MAC-to-port tables.
                </p>
              </div>

              <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900">
                {(['3', '2c'] as const).map((ver) => (
                  <button
                    key={ver}
                    type="button"
                    onClick={() => setSnmpVersion(ver)}
                    className={`px-3 py-1 text-xs font-mono font-medium rounded-md cursor-pointer ${
                      snmpVersion === ver
                        ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                        : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                    }`}
                  >
                    SNMPv{ver}
                  </button>
                ))}
              </div>
            </div>

            {backendMode !== 'local_server' && (
              <div className="px-3.5 py-2.5 rounded-lg border border-amber-500/30 bg-amber-500/5 text-xs text-amber-800 dark:text-amber-300">
                SNMP switch discovery requires a local self-hosted FyxOr NetMap server on your LAN (UDP 161 cannot traverse from cloud preview).
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-[1fr_180px_90px_auto] gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                  Switch IP, List, or Subnet (/24–/32)
                </label>
                <input
                  type="text"
                  value={snmpTarget}
                  onChange={(e) => setSnmpTarget(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !snmpLoading) void runSnmpDiscovery();
                  }}
                  placeholder="192.168.1.1, 192.168.1.2 or 192.168.1.0/24"
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-cyan-500/40"
                />
              </div>

              {snmpVersion === '2c' ? (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                    SNMPv2c Community
                  </label>
                  <input
                    type="password"
                    value={snmpCommunity}
                    onChange={(e) => setSnmpCommunity(e.target.value)}
                    placeholder="public"
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-cyan-500/40"
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                    USM Username
                  </label>
                  <input
                    type="text"
                    value={snmpUsername}
                    onChange={(e) => setSnmpUsername(e.target.value)}
                    placeholder="netmap-ro"
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-cyan-500/40"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                  UDP Port
                </label>
                <input
                  type="text"
                  value={snmpPort}
                  onChange={(e) => setSnmpPort(e.target.value.replace(/[^0-9]/g, '').slice(0, 5))}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-cyan-500/40"
                />
              </div>

              <button
                type="button"
                onClick={runSnmpDiscovery}
                disabled={snmpLoading || backendMode !== 'local_server'}
                className="h-10 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                {snmpLoading ? 'Querying SNMP...' : 'Discover L2 Topology'}
              </button>
            </div>

            {snmpVersion === '3' && (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-1">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                    Security Level
                  </label>
                  <select
                    value={snmpSecurityLevel}
                    onChange={(e) => setSnmpSecurityLevel(e.target.value as SnmpSecurityLevel)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                  >
                    <option value="authPriv">authPriv (Auth + AES-128)</option>
                    <option value="authNoPriv">authNoPriv (Auth only)</option>
                    <option value="noAuthNoPriv">noAuthNoPriv (User only)</option>
                  </select>
                </div>

                {snmpSecurityLevel !== 'noAuthNoPriv' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                        Auth Protocol
                      </label>
                      <select
                        value={snmpAuthProtocol}
                        onChange={(e) => setSnmpAuthProtocol(e.target.value as SnmpAuthProtocol)}
                        className="w-full h-9 px-2.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                      >
                        <option value="SHA256">HMAC-SHA-256 (RFC 7860)</option>
                        <option value="SHA1">HMAC-SHA-1</option>
                        <option value="MD5">HMAC-MD5</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                        Auth Passphrase (8+ chars)
                      </label>
                      <input
                        type="password"
                        value={snmpAuthPassword}
                        onChange={(e) => setSnmpAuthPassword(e.target.value)}
                        placeholder="Authentication passphrase"
                        className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                      />
                    </div>
                  </>
                )}

                {snmpSecurityLevel === 'authPriv' && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-zinc-300 mb-1.5">
                      AES-128 Privacy Passphrase
                    </label>
                    <input
                      type="password"
                      value={snmpPrivPassword}
                      onChange={(e) => setSnmpPrivPassword(e.target.value)}
                      placeholder="Privacy passphrase"
                      className="w-full h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-xs font-mono text-slate-900 dark:text-zinc-100"
                    />
                  </div>
                )}
              </div>
            )}

            {snmpError && (
              <div className="px-3.5 py-2.5 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
                {snmpError}
              </div>
            )}

            {snmpResponse && (
              <div className="space-y-4 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600 dark:text-zinc-400 font-mono tabular-nums">
                    Queried {snmpResponse.queriedCount} target{snmpResponse.queriedCount === 1 ? '' : 's'} ·{' '}
                    <span className="text-slate-900 dark:text-zinc-100 font-semibold">
                      {snmpResponse.respondedCount} SNMP device{snmpResponse.respondedCount === 1 ? '' : 's'} responded
                    </span>{' '}
                    · {snmpResponse.durationMs} ms
                  </div>

                  {snmpGraph && snmpGraph.nodes.length > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onCommitDiscovered(snmpGraph.nodes, snmpGraph.links, 'merge')}
                        className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium text-slate-800 dark:text-zinc-100 cursor-pointer"
                      >
                        Merge L2 Links into Active Map
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onCommitDiscovered(snmpGraph.nodes, snmpGraph.links, 'new', `SNMP L2: ${snmpTarget.trim()}`)
                        }
                        className="px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium cursor-pointer"
                      >
                        Create New L2 Map
                      </button>
                    </div>
                  )}
                </div>

                {snmpResponse.devices.length === 0 ? (
                  <div className="p-6 text-center rounded-lg border border-slate-200 dark:border-neutral-800 text-xs text-slate-500 dark:text-zinc-400">
                    No SNMPv{snmpVersion} agents responded on UDP {snmpPort}. Confirm SNMPv{snmpVersion} is enabled on your switch/router and verify credentials.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {snmpResponse.devices.map((dev) => {
                      const upPorts = dev.interfaces.filter((i) => i.operStatus === 'up');
                      return (
                        <div
                          key={dev.ip}
                          className="border border-slate-200 dark:border-neutral-800 rounded-lg p-4 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div>
                              <div className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                                {dev.sysName}{' '}
                                <span className="font-mono text-xs font-normal text-slate-500 dark:text-zinc-400">
                                  ({dev.ip})
                                </span>
                              </div>
                              <div className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                                {[dev.vendor, ROLE_LABELS[dev.role], `${upPorts.length}/${dev.interfaces.length} ports up`, `${dev.neighbors.length} LLDP/CDP neighbors`, `${dev.fdbEntries.length} MAC FDB entries`]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </div>
                            </div>
                            <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                              {dev.latencyMs} ms
                            </div>
                          </div>

                          {dev.sysDescr && (
                            <div className="text-[11px] font-mono text-slate-600 dark:text-zinc-400 truncate">
                              {dev.sysDescr}
                            </div>
                          )}

                          {dev.neighbors.length > 0 && (
                            <div className="border border-slate-200 dark:border-neutral-800 rounded-md overflow-hidden">
                              <table className="w-full text-xs">
                                <thead className="bg-slate-50 dark:bg-neutral-900 text-slate-500 dark:text-zinc-400">
                                  <tr>
                                    <th className="text-left font-medium px-3 py-1.5">Proto</th>
                                    <th className="text-left font-medium px-3 py-1.5">Local Port</th>
                                    <th className="text-left font-medium px-3 py-1.5">Neighbor Device</th>
                                    <th className="text-left font-medium px-3 py-1.5">Remote Port</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-200 dark:divide-neutral-800">
                                  {dev.neighbors.map((nbr, nIdx) => (
                                    <tr key={`${nbr.localPort}-${nbr.remoteName}-${nIdx}`} className="h-8">
                                      <td className="px-3 font-mono text-cyan-700 dark:text-cyan-400">{nbr.protocol}</td>
                                      <td className="px-3 font-mono text-slate-800 dark:text-zinc-200">{nbr.localPort}</td>
                                      <td className="px-3 font-medium text-slate-900 dark:text-zinc-100">
                                        {nbr.remoteName}
                                        {nbr.remoteIp ? ` (${nbr.remoteIp})` : ''}
                                      </td>
                                      <td className="px-3 font-mono text-slate-600 dark:text-zinc-300">{nbr.remotePort}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : tab === 'local_lan' ? (
          <div className="space-y-4">
            <SelfHostQuickstartPanel
              backendMode={backendMode}
              cidrInput={cidrInput}
              lanScanning={lanScanning}
              quickMapping={quickMapping}
              quickMapError={quickMapError}
              scanningElapsedSec={scanningElapsedSec}
              onQuickMapLan={(enableDaemon) => void runQuickMapLan(enableDaemon)}
              onJumpToMonitor={onJumpToMonitor}
            />

            <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200 dark:border-neutral-800">
                <div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    {backendMode === 'local_server'
                      ? `Local Backend Active${hostMachineName ? ` · ${hostMachineName}` : ''}`
                      : backendMode === 'local_agent'
                        ? `Local LAN Agent Connected${hostMachineName ? ` · ${hostMachineName}` : ''}`
                        : backendMode === 'checking'
                          ? 'Checking local scanner connection...'
                          : 'Cloud Preview Mode — Local Scanner Needed for LAN Hosts'}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                    {scannerReady
                      ? 'Ready to discover real machines on your local network via ARP cache, TCP ports, and reverse DNS.'
                      : capabilitiesHint ??
                        'Hosted cloud servers cannot reach private 192.168.x.x / 10.x.x.x LANs directly. Start the lightweight Local Scanner Agent on your Linux machine below.'}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={detectScannerBackend}
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium text-slate-700 dark:text-zinc-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${backendMode === 'checking' ? 'animate-spin' : ''}`} />
                  {scannerReady ? 'Refresh Interfaces' : 'Check Connection'}
                </button>
              </div>

              {!scannerReady && backendMode !== 'checking' && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 space-y-3">
                  <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                    Connect Your Linux Machine in 2 Steps
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={downloadAgentScript}
                      className="h-10 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium flex items-center justify-between cursor-pointer"
                    >
                      <span>1. Download Local Scanner (fyxor-lan-agent.mjs)</span>
                      <Download className="w-4 h-4 shrink-0" />
                    </button>

                    <button
                      type="button"
                      onClick={() => copyCommand('agent', agentRunCmd)}
                      className="h-10 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 font-mono text-xs text-slate-800 dark:text-zinc-200 flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <span className="truncate flex items-center gap-2">
                        <Terminal className="w-3.5 h-3.5 shrink-0 text-cyan-500" />
                        2. {copiedCmd === 'agent' ? 'Copied command!' : agentRunCmd}
                      </span>
                      {copiedCmd === 'agent' ? <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" /> : <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                    </button>
                  </div>

                  <div className="pt-2 border-t border-amber-500/20 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-zinc-400">
                    <span>
                      Or install the full app locally on Linux, or capture with <code className="font-mono">nmap</code>:
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void triggerProtectedDownload(`/api/download/linux-bundle.tar.gz?v=${APP_VERSION}`, `fyxor-netmap-linux-v${APP_VERSION}.tar.gz`)}
                        className="px-2.5 py-1 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 text-[11px] font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        Download Full Linux App (.tar.gz)
                      </button>
                      <button
                        type="button"
                        onClick={() => copyCommand('nmap', nmapScanCmd)}
                        className="px-2.5 py-1 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 font-mono text-[11px] text-slate-700 dark:text-zinc-300 flex items-center gap-1.5 cursor-pointer"
                      >
                        {copiedCmd === 'nmap' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                        {copiedCmd === 'nmap' ? 'Copied nmap command' : nmapScanCmd}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {interfaces.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-500 dark:text-zinc-400">Detected Interfaces:</span>
                  {interfaces.map((iface) => (
                    <button
                      key={`${iface.name}-${iface.address}`}
                      type="button"
                      onClick={() => setCidrInput(iface.cidr)}
                      className={`px-2.5 py-1 rounded-md border font-mono text-xs cursor-pointer ${
                        cidrInput === iface.cidr
                          ? 'border-cyan-500 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300'
                          : 'border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-slate-700 dark:text-zinc-300'
                      }`}
                    >
                      {iface.name}: {iface.cidr}
                    </button>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-5">
                  <label htmlFor="cidr-input" className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1.5">
                    Target Local Subnet (CIDR)
                  </label>
                  <input
                    id="cidr-input"
                    type="text"
                    value={cidrInput}
                    onChange={(e) => setCidrInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && scannerReady) runLocalLanScan();
                    }}
                    placeholder="192.168.1.0/24"
                    className="w-full h-10 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-sm text-slate-900 dark:text-zinc-100"
                  />
                </div>

                <div className="md:col-span-4">
                  <label htmlFor="lan-port-preset" className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1.5">
                    TCP Port Range ({lanPortCount.toLocaleString()} ports/host)
                  </label>
                  <select
                    id="lan-port-preset"
                    value={lanPortPreset}
                    onChange={(e) => setLanPortPreset(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-sm text-slate-900 dark:text-zinc-100"
                  >
                    {PORT_SCAN_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-3 md:self-end">
                  <button
                    type="button"
                    onClick={runLocalLanScan}
                    disabled={!scannerReady || lanScanning}
                    className="w-full h-10 px-5 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 disabled:opacity-50 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <Radar className="w-4 h-4" />
                    {lanScanning
                      ? `Scanning (${scanningElapsedSec}s)...`
                      : 'Scan Local Network'}
                  </button>
                </div>
              </div>

              {lanPortPreset === 'custom' && (
                <div>
                  <label htmlFor="lan-custom-ports" className="block text-xs font-medium text-slate-600 dark:text-zinc-400 mb-1.5">
                    Custom TCP Ports / Ranges (supports up to 1–65535)
                  </label>
                  <input
                    id="lan-custom-ports"
                    type="text"
                    value={customLanPortSpec}
                    onChange={(e) => setCustomLanPortSpec(e.target.value)}
                    placeholder="1-2048,3306,5432,8000-9500"
                    className="w-full h-10 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-sm text-slate-900 dark:text-zinc-100"
                  />
                </div>
              )}

              {lanError && (
                <div className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
                  {lanError}
                </div>
              )}

              {lanResult && (
                <div className="space-y-3 pt-4 border-t border-slate-200 dark:border-neutral-800">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                        Discovered Local Machines ({lanResult.nodes.length})
                      </h2>
                      {lanScanInfo && (
                        <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
                          Scanned {lanScanInfo.scannedCount} addresses in {lanScanInfo.cidr} ·{' '}
                          {lanScanInfo.totalPortsScanned.toLocaleString()} TCP ports/host (
                          {(lanScanInfo.durationMs / 1000).toFixed(1)}s)
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onCommitDiscovered(lanResult.nodes, lanResult.links, 'merge')}
                        className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-50 dark:hover:bg-neutral-800 text-xs font-medium cursor-pointer"
                      >
                        Merge into Active Map
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onCommitDiscovered(lanResult.nodes, lanResult.links, 'new', `LAN ${lanScanInfo?.cidr ?? cidrInput}`)
                        }
                        className="px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium cursor-pointer"
                      >
                        Create New Map
                      </button>
                    </div>
                  </div>

                  {lanResult.nodes.length === 0 ? (
                    <div className="p-4 rounded-lg border border-slate-200 dark:border-neutral-800 text-xs text-slate-600 dark:text-zinc-400">
                      No responsive hosts were found in {lanScanInfo?.cidr ?? cidrInput}. Double-check that you selected the right subnet interface above.
                    </div>
                  ) : (
                    <div className="border border-slate-200 dark:border-neutral-800 rounded-lg overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 dark:bg-neutral-900 text-slate-500 dark:text-zinc-400">
                          <tr>
                            <th className="text-left font-medium px-3 py-2">Host</th>
                            <th className="text-left font-medium px-3 py-2">IP Address</th>
                            <th className="text-left font-medium px-3 py-2">MAC / Vendor</th>
                            <th className="text-left font-medium px-3 py-2">Role / OS</th>
                            <th className="text-left font-medium px-3 py-2">Open Ports</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-neutral-800">
                          {lanResult.nodes.map((n) => (
                            <tr key={n.id} className="h-10">
                              <td className="px-3 font-medium text-slate-900 dark:text-white flex items-center gap-2 h-10">
                                <DeviceIcon role={n.role} className="w-3.5 h-3.5 text-slate-500" />
                                {n.hostname}
                              </td>
                              <td className="px-3 font-mono tabular-nums text-slate-600 dark:text-zinc-300">{n.ip}</td>
                              <td className="px-3 text-slate-500 dark:text-zinc-400">
                                <span className="font-mono">{n.mac || '—'}</span>
                                {n.vendor && (
                                  <span className="ml-1.5 text-[11px] text-slate-400 dark:text-zinc-500">
                                    ({n.vendor})
                                  </span>
                                )}
                              </td>
                              <td className="px-3 text-slate-600 dark:text-zinc-400">
                                {ROLE_LABELS[n.role]} · {n.osVersion || OS_LABELS[n.os]}
                              </td>
                              <td className="px-3 font-mono text-slate-600 dark:text-zinc-300">
                                {n.services.map((s) => `${s.port}/${s.service}`).join(', ') || 'ARP/RST alive'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-5">
                <label htmlFor="public-target" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Domain Name or IPv4 Address
                </label>
                <input
                  id="public-target"
                  type="text"
                  value={publicTarget}
                  onChange={(e) => setPublicTarget(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') runPublicDiscovery();
                  }}
                  placeholder="example.com, cloudflare.com, 1.1.1.1"
                  className="w-full h-10 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-sm text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="md:col-span-4">
                <label htmlFor="public-port-preset" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  TCP Port Range ({publicPortCount.toLocaleString()} ports)
                </label>
                <select
                  id="public-port-preset"
                  value={publicPortPreset}
                  onChange={(e) => setPublicPortPreset(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 text-sm text-slate-900 dark:text-slate-100"
                >
                  {PORT_SCAN_PRESETS.filter((p) => scannerReady || p.id === 'common' || p.id === 'well_known' || p.id === 'custom').map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-3 md:self-end">
                <button
                  type="button"
                  onClick={runPublicDiscovery}
                  disabled={publicLoading}
                  className="w-full h-10 px-5 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 disabled:opacity-60 text-white text-sm font-medium flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  <Play className="w-4 h-4" />
                  {publicLoading ? 'Probing DNS & Ports...' : 'Run Live Probe'}
                </button>
              </div>
            </div>

            {publicPortPreset === 'custom' && (
              <div>
                <label htmlFor="public-custom-ports" className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Custom TCP Ports / Ranges ({scannerReady ? 'up to 65,535 locally' : 'up to 2,048 in cloud preview'})
                </label>
                <input
                  id="public-custom-ports"
                  type="text"
                  value={customPublicPortSpec}
                  onChange={(e) => setCustomPublicPortSpec(e.target.value)}
                  placeholder="1-2048,3306,8080,8443"
                  className="w-full h-10 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 font-mono text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            )}

            {publicError && (
              <div className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300">
                {publicError}
              </div>
            )}

            {dnsResult && (
              <div className="space-y-5 pt-2 border-t border-slate-200 dark:border-neutral-800">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Primary Resolved IP</div>
                    <div className="mt-1 font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {dnsResult.primaryIp}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">Authoritative NS</div>
                    <div className="mt-1 font-mono text-xs text-slate-700 dark:text-slate-300">
                      {dnsResult.records.ns.slice(0, 2).join(', ') || 'None returned'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">TLS / HTTP Fingerprinting</div>
                    <div className="mt-1 text-xs text-slate-700 dark:text-slate-300">
                      {hostResult?.http?.server || hostResult?.tls?.issuer || 'TCP probe complete'}
                    </div>
                  </div>
                </div>

                {discoveredPublic && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Discovered Graph ({discoveredPublic.nodes.length} nodes · {discoveredPublic.links.length} links)
                      </h2>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onCommitDiscovered(discoveredPublic.nodes, discoveredPublic.links, 'merge')}
                          className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-medium text-slate-800 dark:text-slate-100 cursor-pointer"
                        >
                          Merge into Active Map
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onCommitDiscovered(discoveredPublic.nodes, discoveredPublic.links, 'new', `Probe: ${dnsResult.target}`)
                          }
                          className="px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium cursor-pointer"
                        >
                          Create New Map
                        </button>
                      </div>
                    </div>

                    <div className="border border-slate-200 dark:border-neutral-800 rounded-lg overflow-hidden">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800/60 text-slate-500 dark:text-slate-400">
                          <tr>
                            <th className="text-left font-medium px-3 py-2">Host</th>
                            <th className="text-left font-medium px-3 py-2">Address / Record</th>
                            <th className="text-left font-medium px-3 py-2">Role</th>
                            <th className="text-left font-medium px-3 py-2">Open Ports</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                          {discoveredPublic.nodes.map((n) => (
                            <tr key={n.id} className="h-10">
                              <td className="px-3 font-medium text-slate-900 dark:text-slate-100">{n.hostname}</td>
                              <td className="px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">{n.ip}</td>
                              <td className="px-3 text-slate-600 dark:text-slate-400">{ROLE_LABELS[n.role]}</td>
                              <td className="px-3 font-mono text-slate-600 dark:text-slate-300">
                                {n.services.map((s) => `${s.port}/${s.service}`).join(', ') || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
