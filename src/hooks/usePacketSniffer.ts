import { useCallback, useEffect, useRef, useState } from 'react';
import type { TopologyMap } from '../types/network';
import type { CapturedPacket, TrafficProfile, TrafficTimelineBucket } from '../types/packet';
import {
  createPacketContext,
  generateSimulatedPacket,
  getMapCaptureInterfaces,
  type PacketGenerationContext,
} from '../utils/packetSimulator';

const MAX_PACKET_BUFFER = 500;
const MAX_TIMELINE_BUCKETS = 45;

export interface UsePacketSnifferOptions {
  activeMap: TopologyMap;
  isPacketsViewActive: boolean;
}

export function usePacketSniffer({ activeMap, isPacketsViewActive }: UsePacketSnifferOptions) {
  const [packets, setPackets] = useState<CapturedPacket[]>([]);
  const [timeline, setTimeline] = useState<TrafficTimelineBucket[]>([]);
  const [capturing, setCapturing] = useState(false);
  const [profile, setProfile] = useState<TrafficProfile>('normal');
  const [speedMultiplier, setSpeedMultiplier] = useState<1 | 3 | 8>(1);
  const [interfaceId, setInterfaceId] = useState<string>('eth0-all');

  const ctxRef = useRef<PacketGenerationContext>(createPacketContext());
  const mapIdRef = useRef<string>(activeMap.id);
  const initializedRef = useRef<boolean>(false);
  const userToggledRef = useRef<boolean>(false);

  const interfaces = getMapCaptureInterfaces(activeMap);
  const activeInterface = interfaces.find((i) => i.id === interfaceId) ?? interfaces[0];

  const appendBatch = useCallback(
    (count: number) => {
      const nextPackets: CapturedPacket[] = [];
      for (let i = 0; i < count; i++) {
        nextPackets.push(
          generateSimulatedPacket(activeMap, ctxRef.current, {
            profile,
            interfaceSubnet: activeInterface?.subnet ?? null,
            interfaceId: activeInterface?.id ?? 'eth0-all',
          })
        );
      }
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
    },
    [activeInterface?.id, activeInterface?.subnet, activeMap, profile]
  );

  // Reset buffer cleanly when user switches active topology map
  useEffect(() => {
    if (mapIdRef.current !== activeMap.id) {
      mapIdRef.current = activeMap.id;
      ctxRef.current = createPacketContext();
      setInterfaceId('eth0-all');
      setPackets([]);
      setTimeline([]);
      initializedRef.current = false;
    }
  }, [activeMap.id]);

  // Seed initial traffic and start live capture the first time the Packets view is opened
  useEffect(() => {
    if (!isPacketsViewActive || initializedRef.current) return;
    initializedRef.current = true;
    appendBatch(16);
    if (!userToggledRef.current) {
      setCapturing(true);
    }
  }, [appendBatch, isPacketsViewActive]);

  // Real-time capture timer
  useEffect(() => {
    if (!capturing) return;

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
  }, [appendBatch, capturing, speedMultiplier]);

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
      appendBatch(count);
    },
    [appendBatch]
  );

  return {
    packets,
    timeline,
    capturing,
    profile,
    speedMultiplier,
    interfaceId: activeInterface?.id ?? 'eth0-all',
    interfaces,
    setProfile,
    setSpeedMultiplier,
    setInterfaceId,
    toggleCapturing,
    clearBuffer,
    captureBurst,
  };
}
