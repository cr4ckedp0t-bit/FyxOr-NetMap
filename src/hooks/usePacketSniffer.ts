import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  LiveCaptureCapability,
  LiveCaptureFilterPreset,
  NetworkNode,
  TopologyMap,
} from '../types/network';
import type { CapturedPacket, TrafficProfile, TrafficTimelineBucket } from '../types/packet';
import {
  createPacketContext,
  generateSimulatedPacket,
  getMapCaptureInterfaces,
  type PacketGenerationContext,
} from '../utils/packetSimulator';
import { apiFetch, getAuthToken, requestOneTimeTicket } from '../utils/authClient';

const MAX_PACKET_BUFFER = 500;
const MAX_TIMELINE_BUCKETS = 45;

export type PacketCaptureSource = 'simulated' | 'live';

interface SerializedLivePacketPayload extends Omit<CapturedPacket, 'rawBytes'> {
  rawBytesHex: string;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export interface UsePacketSnifferOptions {
  activeMap: TopologyMap;
  isPacketsViewActive: boolean;
}

export function usePacketSniffer({ activeMap, isPacketsViewActive }: UsePacketSnifferOptions) {
  const [packets, setPackets] = useState<CapturedPacket[]>([]);
  const [timeline, setTimeline] = useState<TrafficTimelineBucket[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [captureSource, setCaptureSourceState] = useState<PacketCaptureSource>('live');
  const [liveCapability, setLiveCapability] = useState<LiveCaptureCapability | null>(null);
  const [liveInterface, setLiveInterface] = useState<string>('any');
  const [livePreset, setLivePreset] = useState<LiveCaptureFilterPreset>('all');
  const [liveHostFilter, setLiveHostFilter] = useState<string>('');
  const [livePortFilter, setLivePortFilter] = useState<string>('');
  const [liveStatusMessage, setLiveStatusMessage] = useState<string | null>(null);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [displayFilter, setDisplayFilter] = useState<string>('');
  const [profile, setProfile] = useState<TrafficProfile>('normal');
  const [speedMultiplier, setSpeedMultiplier] = useState<1 | 3 | 8>(1);
  const [interfaceId, setInterfaceId] = useState<string>('eth0-all');

  const ctxRef = useRef<PacketGenerationContext>(createPacketContext());
  const mapIdRef = useRef<string>(activeMap.id);
  const activeMapRef = useRef<TopologyMap>(activeMap);
  activeMapRef.current = activeMap;
  const hostnameByIpRef = useRef<Map<string, string>>(new Map());
  hostnameByIpRef.current = (() => {
    const m = new Map<string, string>();
    for (const n of activeMap.nodes) {
      if (n.ip) m.set(n.ip, n.hostname);
    }
    return m;
  })();
  const initializedRef = useRef<boolean>(false);
  const userToggledRef = useRef<boolean>(false);
  const eventSourceRef = useRef<EventSource | null>(null);

  const interfaces = getMapCaptureInterfaces(activeMap);
  const activeInterface = interfaces.find((i) => i.id === interfaceId) ?? interfaces[0];

  const pushPackets = useCallback((nextPackets: CapturedPacket[]) => {
    if (nextPackets.length === 0) return;

    const nowSec = Math.floor(Date.now() / 1000);
    const batchBytes = nextPackets.reduce((sum, p) => sum + p.length, 0);
    const batchAnomalies = nextPackets.filter((p) => Boolean(p.anomaly)).length;

    setPackets((prev) => {
      const combined = [...prev, ...nextPackets];
      return combined.length > MAX_PACKET_BUFFER
        ? combined.slice(combined.length - MAX_PACKET_BUFFER)
        : combined;
    });

    setTimeline((prev) => {
      const next = [...prev];
      const last = next[next.length - 1];
      if (last && last.tsSec === nowSec) {
        next[next.length - 1] = {
          tsSec: nowSec,
          packets: last.packets + nextPackets.length,
          bytes: last.bytes + batchBytes,
          anomalies: last.anomalies + batchAnomalies,
        };
      } else {
        next.push({
          tsSec: nowSec,
          packets: nextPackets.length,
          bytes: batchBytes,
          anomalies: batchAnomalies,
        });
      }
      return next.length > MAX_TIMELINE_BUCKETS
        ? next.slice(next.length - MAX_TIMELINE_BUCKETS)
        : next;
    });
  }, []);

  const appendBatch = useCallback(
    (count: number, overrideFocusNodeId?: string | null) => {
      const targetFocusId = overrideFocusNodeId !== undefined ? overrideFocusNodeId : focusNodeId;
      const nextPackets: CapturedPacket[] = [];
      for (let i = 0; i < count; i++) {
        nextPackets.push(
          generateSimulatedPacket(activeMap, ctxRef.current, {
            profile,
            interfaceSubnet: activeInterface?.subnet ?? null,
            interfaceId: activeInterface?.id ?? 'eth0-all',
            focusNodeId: targetFocusId,
          })
        );
      }
      pushPackets(nextPackets);
    },
    [activeInterface?.id, activeInterface?.subnet, activeMap, focusNodeId, profile, pushPackets]
  );

  // Probe live NIC capture capability when the Packets tab becomes active
  const refreshLiveCapability = useCallback(async (): Promise<LiveCaptureCapability | null> => {
    try {
      const res = await apiFetch('/api/packets/capabilities?refresh=1', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const cap = (await res.json()) as LiveCaptureCapability;
        setLiveCapability(cap);
        if (cap.interfaces.length > 0) {
          setLiveInterface((prev) =>
            prev === 'any' || cap.interfaces.some((i) => i.name === prev)
              ? prev
              : cap.interfaces[0].name
          );
        }
        return cap;
      }

      let serverErr = '';
      if (contentType.includes('application/json')) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        serverErr = errBody.error ?? '';
      }
      const unavailableCap: LiveCaptureCapability = {
        available: false,
        binary: null,
        canCapture: false,
        reason:
          res.status === 401
            ? 'Unlock the server passcode first to check host packet capture capability.'
            : serverErr ||
              `Server returned HTTP ${res.status} while checking packet capture capability (rebuild & restart the FyxOr server if recently updated).`,
        interfaces: [],
      };
      setLiveCapability(unavailableCap);
      return unavailableCap;
    } catch {
      const offlineCap: LiveCaptureCapability = {
        available: false,
        binary: null,
        canCapture: false,
        reason: 'Unable to reach FyxOr NetMap backend to check packet capture capability. Verify the server is running.',
        interfaces: [],
      };
      setLiveCapability(offlineCap);
      return offlineCap;
    }
  }, []);

  useEffect(() => {
    if (isPacketsViewActive && liveCapability === null) {
      void refreshLiveCapability();
    }
  }, [isPacketsViewActive, liveCapability, refreshLiveCapability]);

  // Reset buffer cleanly when user switches active topology map in simulated mode
  useEffect(() => {
    if (mapIdRef.current !== activeMap.id) {
      mapIdRef.current = activeMap.id;
      ctxRef.current = createPacketContext();
      setInterfaceId('eth0-all');
      setFocusNodeId(null);
      setLiveHostFilter('');
      setDisplayFilter('');
      if (captureSource === 'simulated') {
        setPackets([]);
        setTimeline([]);
        initializedRef.current = false;
      }
    }
  }, [activeMap.id, captureSource]);

  // Seed initial traffic and start capture the first time the Packets view is opened (simulated mode)
  useEffect(() => {
    if (!isPacketsViewActive || initializedRef.current || captureSource !== 'simulated') return;
    initializedRef.current = true;
    appendBatch(16);
    if (!userToggledRef.current) {
      setCapturing(true);
    }
  }, [appendBatch, captureSource, isPacketsViewActive]);

  // Real-time simulator timer
  useEffect(() => {
    if (!capturing || captureSource !== 'simulated') return;

    const intervalMs = speedMultiplier === 8 ? 220 : speedMultiplier === 3 ? 420 : 720;
    const timer = window.setInterval(() => {
      const burstSize =
        speedMultiplier === 8
          ? 2 + Math.floor(Math.random() * 3)
          : speedMultiplier === 3
            ? 1 + Math.floor(Math.random() * 2)
            : Math.random() < 0.35
              ? 2
              : 1;
      appendBatch(burstSize);
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [appendBatch, captureSource, capturing, speedMultiplier]);

  // Real-time live NIC SSE stream (tcpdump on Linux host)
  useEffect(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    if (!capturing || captureSource !== 'live') {
      return;
    }

    let cancelled = false;
    setLiveStatusMessage(`Connecting live capture on ${liveInterface || 'any'}...`);

    void (async () => {
      const params = new URLSearchParams();
      params.set('iface', liveInterface || 'any');
      params.set('preset', livePreset);
      if (liveHostFilter.trim()) params.set('host', liveHostFilter.trim());
      if (livePortFilter.trim()) params.set('port', livePortFilter.trim());

      if (getAuthToken()) {
        const ticket = await requestOneTimeTicket('packets');
        if (cancelled) return;
        if (!ticket) {
          setLiveStatusMessage('Authentication required to start live packet capture.');
          setCapturing(false);
          return;
        }
        params.set('ticket', ticket);
      }

      if (cancelled) return;
      const es = new EventSource(`/api/packets/stream?${params.toString()}`);
      eventSourceRef.current = es;
      let terminalStatusReceived = false;

      es.addEventListener('status', (evt) => {
        try {
          const data = JSON.parse((evt as MessageEvent).data) as {
            state: 'listening' | 'error' | 'closed';
            message: string;
          };
          setLiveStatusMessage(data.message);
          if (data.state === 'error' || data.state === 'closed') {
            terminalStatusReceived = true;
            es.close();
            if (eventSourceRef.current === es) {
              eventSourceRef.current = null;
            }
            setCapturing(false);
          }
        } catch {
          // ignore malformed status
        }
      });

      const decodeLivePacket = (raw: SerializedLivePacketPayload): CapturedPacket => {
        const lookup = hostnameByIpRef.current;
        return {
          ...raw,
          sourceHost: lookup.get(raw.sourceIp) ?? raw.sourceHost,
          destinationHost: lookup.get(raw.destinationIp) ?? raw.destinationHost,
          rawBytes: hexToBytes(raw.rawBytesHex || ''),
        };
      };

      es.addEventListener('packets', (evt) => {
        try {
          const rawBatch = JSON.parse((evt as MessageEvent).data) as SerializedLivePacketPayload[];
          if (Array.isArray(rawBatch) && rawBatch.length > 0) {
            pushPackets(rawBatch.map(decodeLivePacket));
          }
        } catch {
          // ignore malformed batch
        }
      });

      // Keep single-packet listener for backward compatibility with older servers
      es.addEventListener('packet', (evt) => {
        try {
          const raw = JSON.parse((evt as MessageEvent).data) as SerializedLivePacketPayload;
          pushPackets([decodeLivePacket(raw)]);
        } catch {
          // ignore malformed frame
        }
      });

      es.onerror = () => {
        es.close();
        if (eventSourceRef.current === es) {
          eventSourceRef.current = null;
        }
        setCapturing(false);
        if (terminalStatusReceived || cancelled) return;

        void (async () => {
          try {
            const res = await apiFetch('/api/packets/capabilities?refresh=1', { cache: 'no-store' });
            if (cancelled) return;
            if (res.status === 401) {
              setLiveStatusMessage('Authentication required to start live packet capture.');
              return;
            }
            if (res.status === 429) {
              setLiveStatusMessage('Too many live capture attempts. Wait a few seconds and click Start.');
              return;
            }
            if (res.ok) {
              const cap = (await res.json()) as LiveCaptureCapability;
              setLiveCapability(cap);
              if (!cap.canCapture && cap.reason) {
                setLiveStatusMessage(cap.reason);
                return;
              }
            }
          } catch {
            // fall back to generic message below
          }
          if (!cancelled) {
            setLiveStatusMessage(
              'Live capture stream disconnected. Check host tcpdump permissions (or systemd AmbientCapabilities) and FYXOR_ALLOW_LOCAL_SCAN=1.'
            );
          }
        })();
      };
    })();

    return () => {
      cancelled = true;
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };
  }, [captureSource, capturing, liveHostFilter, liveInterface, livePortFilter, livePreset, pushPackets]);

  const setCaptureSource = useCallback((next: PacketCaptureSource) => {
    userToggledRef.current = true;
    setCaptureSourceState(next);
    setPackets([]);
    setTimeline([]);
    setLiveStatusMessage(null);
    if (next === 'live') {
      setCapturing(false);
    }
  }, []);

  const toggleCapturing = useCallback(() => {
    userToggledRef.current = true;
    setCapturing((prev) => !prev);
  }, []);

  const clearBuffer = useCallback(() => {
    ctxRef.current = createPacketContext();
    setPackets([]);
    setTimeline([]);
  }, []);

  const captureBurst = useCallback(
    (count = 15) => {
      if (captureSource === 'simulated') {
        appendBatch(count);
      }
    },
    [appendBatch, captureSource]
  );

  const focusNodeForCapture = useCallback(
    (node: NetworkNode | null) => {
      userToggledRef.current = true;
      if (!node) {
        setFocusNodeId(null);
        setLiveHostFilter('');
        setDisplayFilter('');
        return;
      }

      const filterExpr = node.ip ? `ip.addr == ${node.ip}` : `host == ${node.hostname}`;
      setFocusNodeId(node.id);
      setLiveHostFilter(node.ip || '');
      setDisplayFilter(filterExpr);
      ctxRef.current = createPacketContext();
      setPackets([]);
      setTimeline([]);
      setLiveStatusMessage(null);

      void (async () => {
        const cap = liveCapability ?? (await refreshLiveCapability());
        const useLive = Boolean(cap?.canCapture) && captureSource === 'live';
        if (useLive) {
          setCaptureSourceState('live');
          setCapturing(true);
          return;
        }

        // In cloud preview or when Live NIC capture is unavailable, stream simulated traffic for this node immediately
        setCaptureSourceState('simulated');
        initializedRef.current = true;
        appendBatch(14, node.id);
        setCapturing(true);
      })();
    },
    [appendBatch, captureSource, liveCapability, refreshLiveCapability]
  );

  return {
    packets,
    timeline,
    capturing,
    captureSource,
    liveCapability,
    liveInterface,
    livePreset,
    liveHostFilter,
    livePortFilter,
    liveStatusMessage,
    focusNodeId,
    displayFilter,
    profile,
    speedMultiplier,
    interfaceId: activeInterface?.id ?? 'eth0-all',
    interfaces,
    setCaptureSource,
    setLiveInterface,
    setLivePreset,
    setLiveHostFilter,
    setLivePortFilter,
    setDisplayFilter,
    focusNodeForCapture,
    refreshLiveCapability,
    setProfile,
    setSpeedMultiplier,
    setInterfaceId,
    toggleCapturing,
    clearBuffer,
    captureBurst,
  };
}
