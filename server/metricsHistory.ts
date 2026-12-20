import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SnmpInterfaceCounterSample } from './snmpDiscovery';
import { COMMUNITY_EDITION_LIMITS, type IMetricsStore } from './adapters/types';

export type MetricsRange = '24h' | '7d' | '30d';

export interface MetricSamplePoint {
  ts: number; // Unix epoch ms
  latencyMs: number | null;
  uptimePct: number; // 0..100
  rxMbps: number | null;
  txMbps: number | null;
  cpuPct: number | null;
  memPct: number | null;
}

interface RollupBucket {
  bucketStart: number; // 15-min aligned epoch ms
  count: number;
  upCount: number;
  latencySum: number;
  latencyCount: number;
  maxLatencyMs: number | null;
  rxSum: number;
  rxCount: number;
  peakRxMbps: number | null;
  txSum: number;
  txCount: number;
  peakTxMbps: number | null;
  cpuSum: number;
  cpuCount: number;
  memSum: number;
  memCount: number;
}

export interface InterfaceRateSnapshot {
  ifIndex: number;
  name: string;
  operStatus: 'up' | 'down' | 'testing' | 'unknown';
  speedMbps: number | null;
  rxMbps: number;
  txMbps: number;
}

interface NodeMetricsRecord {
  nodeId: string;
  hostname: string;
  ip: string;
  updatedAt: number;
  raw24h: MetricSamplePoint[];
  rollup30d: RollupBucket[];
  lastInterfaces: InterfaceRateSnapshot[];
}

type RawPointTuple = [
  number,
  number | null,
  number,
  number | null,
  number | null,
  number | null,
  number | null,
];

type RollupBucketTuple = [
  number,
  number,
  number,
  number,
  number,
  number | null,
  number,
  number,
  number | null,
  number,
  number,
  number | null,
  number,
  number,
  number,
  number,
];

interface PersistedMetricsNodeV2 {
  h: string;
  ip: string;
  u: number;
  r: RawPointTuple[];
  b: RollupBucketTuple[];
  i: InterfaceRateSnapshot[];
}

interface PersistedMetricsFile {
  version: number;
  updatedAt: string;
  nodes: Record<string, NodeMetricsRecord | PersistedMetricsNodeV2>;
}

export interface NodeMetricsSummary {
  nodeId: string;
  hostname: string;
  ip: string;
  updatedAt: string;
  latestLatencyMs: number | null;
  latestRxMbps: number | null;
  latestTxMbps: number | null;
  latestCpuPct: number | null;
  latestMemPct: number | null;
  uptime24hPct: number | null;
  uptime30dPct: number | null;
  points24h: number;
  buckets30d: number;
  interfaceCount: number;
}

export interface NodeMetricsHistoryResponse {
  nodeId: string;
  hostname: string;
  ip: string;
  range: MetricsRange;
  points: MetricSamplePoint[];
  interfaces: InterfaceRateSnapshot[];
  stats: {
    sampleCount: number;
    uptimePct: number | null;
    avgLatencyMs: number | null;
    p95LatencyMs: number | null;
    maxLatencyMs: number | null;
    avgRxMbps: number | null;
    peakRxMbps: number | null;
    avgTxMbps: number | null;
    peakTxMbps: number | null;
    avgCpuPct: number | null;
    maxCpuPct: number | null;
    avgMemPct: number | null;
    maxMemPct: number | null;
  };
}

export interface RecordNodeMetricInput {
  nodeId: string;
  hostname: string;
  ip: string;
  ts?: number;
  reachable: boolean;
  latencyMs: number | null;
  cpuPct?: number | null;
  memPct?: number | null;
  interfaceCounters?: SnmpInterfaceCounterSample[];
}

const RAW_24H_WINDOW_MS = 24 * 60 * 60 * 1000;
const ROLLUP_30D_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const ROLLUP_BUCKET_MS = 15 * 60 * 1000; // 15-minute buckets -> 2,880 buckets for 30 full days
const MAX_RAW_24H_POINTS = 1440;
const MAX_ROLLUP_30D_BUCKETS = 2880;
const MAX_TRACKED_NODES = COMMUNITY_EDITION_LIMITS.maxTrackedMetricNodes;
const COUNTER_32_WRAP = 4294967296n; // 2^32
const COUNTER_64_WRAP = 18446744073709551616n; // 2^64
const MAX_PLAUSIBLE_MBPS = 100_000; // 100 Gbps sanity cap per interface

function resolveDataDir(): string {
  const custom = process.env.FYXOR_DATA_DIR?.trim();
  if (custom) return path.resolve(custom);
  const xdg = process.env.XDG_DATA_HOME?.trim();
  if (xdg) return path.resolve(xdg, 'fyxor-netmap');
  return path.resolve(os.homedir(), '.local', 'share', 'fyxor-netmap');
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function isDangerousKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function computeCounterDelta(prev: bigint, curr: bigint, is64Bit: boolean): bigint | null {
  if (curr >= prev) return curr - prev;
  // Counter wrapped around 32-bit or 64-bit boundary (or host rebooted)
  if (!is64Bit) {
    // Only treat as wrap if previous was in upper half and current is in lower half
    if (prev > 2147483648n && curr < 2147483648n) {
      return COUNTER_32_WRAP - prev + curr;
    }
    return null;
  }
  if (prev > COUNTER_64_WRAP / 2n && curr < COUNTER_64_WRAP / 2n) {
    return COUNTER_64_WRAP - prev + curr;
  }
  return null;
}

export class MetricsHistoryStore implements IMetricsStore {
  private dataDir: string;
  private filePath: string;
  private nodes = new Map<string, NodeMetricsRecord>();
  private prevCounters = new Map<
    string,
    { ts: number; inOctets: bigint; outOctets: bigint; is64Bit: boolean }
  >();
  private writeQueue: Promise<void> = Promise.resolve();
  private persistTimer: NodeJS.Timeout | null = null;

  constructor(private isCloudRuntime: () => boolean) {
    this.dataDir = resolveDataDir();
    this.filePath = path.join(this.dataDir, 'metrics-history.json');
  }

  async init(): Promise<void> {
    if (this.isCloudRuntime()) return;
    try {
      await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedMetricsFile>;
      if (parsed && parsed.nodes && typeof parsed.nodes === 'object') {
        const now = Date.now();
        const isV2 = parsed.version === 2;
        for (const [nodeId, rec] of Object.entries(parsed.nodes)) {
          if (!nodeId || isDangerousKey(nodeId) || !rec || typeof rec !== 'object') continue;
          if (this.nodes.size >= MAX_TRACKED_NODES) break;

          if (isV2 && 'r' in rec) {
            const v2 = rec as PersistedMetricsNodeV2;
            const cleanRaw: MetricSamplePoint[] = Array.isArray(v2.r)
              ? v2.r
                  .filter((t) => Array.isArray(t) && typeof t[0] === 'number' && now - t[0] <= RAW_24H_WINDOW_MS)
                  .slice(-MAX_RAW_24H_POINTS)
                  .map((t) => ({
                    ts: t[0],
                    latencyMs: t[1] ?? null,
                    uptimePct: t[2] ?? 0,
                    rxMbps: t[3] ?? null,
                    txMbps: t[4] ?? null,
                    cpuPct: t[5] ?? null,
                    memPct: t[6] ?? null,
                  }))
              : [];
            const cleanRollup: RollupBucket[] = Array.isArray(v2.b)
              ? v2.b
                  .filter((t) => Array.isArray(t) && typeof t[0] === 'number' && now - t[0] <= ROLLUP_30D_WINDOW_MS)
                  .slice(-MAX_ROLLUP_30D_BUCKETS)
                  .map((t) => ({
                    bucketStart: t[0],
                    count: t[1] ?? 0,
                    upCount: t[2] ?? 0,
                    latencySum: t[3] ?? 0,
                    latencyCount: t[4] ?? 0,
                    maxLatencyMs: t[5] ?? null,
                    rxSum: t[6] ?? 0,
                    rxCount: t[7] ?? 0,
                    peakRxMbps: t[8] ?? null,
                    txSum: t[9] ?? 0,
                    txCount: t[10] ?? 0,
                    peakTxMbps: t[11] ?? null,
                    cpuSum: t[12] ?? 0,
                    cpuCount: t[13] ?? 0,
                    memSum: t[14] ?? 0,
                    memCount: t[15] ?? 0,
                  }))
              : [];
            this.nodes.set(nodeId, {
              nodeId,
              hostname: typeof v2.h === 'string' ? v2.h.slice(0, 128) : nodeId,
              ip: typeof v2.ip === 'string' ? v2.ip.slice(0, 64) : '',
              updatedAt: typeof v2.u === 'number' ? v2.u : now,
              raw24h: cleanRaw,
              rollup30d: cleanRollup,
              lastInterfaces: Array.isArray(v2.i) ? v2.i.slice(0, 48) : [],
            });
          } else {
            const v1 = rec as NodeMetricsRecord;
            const cleanRaw = Array.isArray(v1.raw24h)
              ? v1.raw24h
                  .filter((p) => p && typeof p.ts === 'number' && now - p.ts <= RAW_24H_WINDOW_MS)
                  .slice(-MAX_RAW_24H_POINTS)
              : [];
            const cleanRollup = Array.isArray(v1.rollup30d)
              ? v1.rollup30d
                  .filter((b) => b && typeof b.bucketStart === 'number' && now - b.bucketStart <= ROLLUP_30D_WINDOW_MS)
                  .slice(-MAX_ROLLUP_30D_BUCKETS)
              : [];
            this.nodes.set(nodeId, {
              nodeId,
              hostname: typeof v1.hostname === 'string' ? v1.hostname.slice(0, 128) : nodeId,
              ip: typeof v1.ip === 'string' ? v1.ip.slice(0, 64) : '',
              updatedAt: typeof v1.updatedAt === 'number' ? v1.updatedAt : now,
              raw24h: cleanRaw,
              rollup30d: cleanRollup,
              lastInterfaces: Array.isArray(v1.lastInterfaces) ? v1.lastInterfaces.slice(0, 48) : [],
            });
          }
        }
      }
    } catch {
      // First run or unreadable file; start empty
    }
  }

  private schedulePersist(): void {
    if (this.isCloudRuntime()) return;
    if (this.persistTimer) return;
    // Coalesce writes over 60s to avoid rewriting large history snapshots on every sweep
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flushToDisk();
    }, 60_000);
  }

  async flushToDisk(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.isCloudRuntime()) return;
    const nodesObj: Record<string, PersistedMetricsNodeV2> = Object.create(null);
    for (const [id, rec] of this.nodes.entries()) {
      nodesObj[id] = {
        h: rec.hostname,
        ip: rec.ip,
        u: rec.updatedAt,
        r: rec.raw24h.map((p) => [
          p.ts,
          p.latencyMs,
          p.uptimePct,
          p.rxMbps,
          p.txMbps,
          p.cpuPct,
          p.memPct,
        ]),
        b: rec.rollup30d.map((b) => [
          b.bucketStart,
          b.count,
          b.upCount,
          b.latencySum,
          b.latencyCount,
          b.maxLatencyMs,
          b.rxSum,
          b.rxCount,
          b.peakRxMbps,
          b.txSum,
          b.txCount,
          b.peakTxMbps,
          b.cpuSum,
          b.cpuCount,
          b.memSum,
          b.memCount,
        ]),
        i: rec.lastInterfaces,
      };
    }
    const payload: PersistedMetricsFile = {
      version: 2,
      updatedAt: new Date().toISOString(),
      nodes: nodesObj,
    };
    const serialized = JSON.stringify(payload);
    this.writeQueue = this.writeQueue
      .then(async () => {
        await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
        const tmpPath = `${this.filePath}.tmp`;
        await fs.writeFile(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
        await fs.rename(tmpPath, this.filePath);
      })
      .catch(() => {
        // Keep in-memory history intact if disk is temporarily read-only
      });
    return this.writeQueue;
  }

  recordSample(input: RecordNodeMetricInput): void {
    if (typeof input.nodeId !== 'string') return;
    const nodeId = input.nodeId.trim().slice(0, 96);
    if (!nodeId || isDangerousKey(nodeId)) return;

    const now = input.ts ?? Date.now();
    let rec = this.nodes.get(nodeId);
    if (!rec) {
      // Evict oldest inactive node if at cap
      if (this.nodes.size >= MAX_TRACKED_NODES) {
        let oldestId: string | null = null;
        let oldestTs = Infinity;
        for (const [id, existing] of this.nodes.entries()) {
          if (existing.updatedAt < oldestTs) {
            oldestTs = existing.updatedAt;
            oldestId = id;
          }
        }
        if (oldestId) {
          this.nodes.delete(oldestId);
          for (const key of this.prevCounters.keys()) {
            if (key.startsWith(`${oldestId}:`)) {
              this.prevCounters.delete(key);
            }
          }
        }
      }
      rec = {
        nodeId,
        hostname: input.hostname.slice(0, 128) || nodeId,
        ip: input.ip.slice(0, 64),
        updatedAt: now,
        raw24h: [],
        rollup30d: [],
        lastInterfaces: [],
      };
      this.nodes.set(nodeId, rec);
    } else {
      rec.hostname = input.hostname.slice(0, 128) || rec.hostname;
      rec.ip = input.ip.slice(0, 64) || rec.ip;
      rec.updatedAt = now;
    }

    // Compute per-interface and aggregate Rx/Tx Mbps from SNMP counter deltas
    let totalRxMbps: number | null = null;
    let totalTxMbps: number | null = null;

    if (input.interfaceCounters && input.interfaceCounters.length > 0) {
      let sumRx = 0;
      let sumTx = 0;
      let computedAny = false;
      const ifaceRates: InterfaceRateSnapshot[] = [];

      for (const iface of input.interfaceCounters) {
        const cKey = `${nodeId}:${iface.ifIndex}`;
        const prev = this.prevCounters.get(cKey);
        this.prevCounters.set(cKey, {
          ts: now,
          inOctets: iface.inOctets,
          outOctets: iface.outOctets,
          is64Bit: iface.is64Bit,
        });

        let rxMbps = 0;
        let txMbps = 0;
        if (prev) {
          const dtSec = (now - prev.ts) / 1000;
          if (dtSec >= 2 && dtSec <= 900) {
            const dIn = computeCounterDelta(prev.inOctets, iface.inOctets, iface.is64Bit);
            const dOut = computeCounterDelta(prev.outOctets, iface.outOctets, iface.is64Bit);
            if (dIn !== null && dOut !== null) {
              const rx = (Number(dIn) * 8) / (dtSec * 1_000_000);
              const tx = (Number(dOut) * 8) / (dtSec * 1_000_000);
              const maxCap = iface.speedMbps ? Math.max(iface.speedMbps * 1.25, 100) : MAX_PLAUSIBLE_MBPS;
              if (Number.isFinite(rx) && rx >= 0 && rx <= maxCap) {
                rxMbps = round2(rx);
                sumRx += rx;
                computedAny = true;
              }
              if (Number.isFinite(tx) && tx >= 0 && tx <= maxCap) {
                txMbps = round2(tx);
                sumTx += tx;
                computedAny = true;
              }
            }
          }
        }

        ifaceRates.push({
          ifIndex: iface.ifIndex,
          name: iface.name,
          operStatus: iface.operStatus,
          speedMbps: iface.speedMbps,
          rxMbps,
          txMbps,
        });
      }

      // Sort active interfaces by throughput descending
      ifaceRates.sort((a, b) => b.rxMbps + b.txMbps - (a.rxMbps + a.txMbps) || a.ifIndex - b.ifIndex);
      rec.lastInterfaces = ifaceRates.slice(0, 32);

      if (computedAny) {
        totalRxMbps = round2(sumRx);
        totalTxMbps = round2(sumTx);
      }
    }

    const latencyMs =
      input.reachable && typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs) && input.latencyMs >= 0
        ? round1(input.latencyMs)
        : null;
    const cpuPct =
      typeof input.cpuPct === 'number' && Number.isFinite(input.cpuPct) && input.cpuPct >= 0 && input.cpuPct <= 100
        ? round1(input.cpuPct)
        : null;
    const memPct =
      typeof input.memPct === 'number' && Number.isFinite(input.memPct) && input.memPct >= 0 && input.memPct <= 100
        ? round1(input.memPct)
        : null;

    // 1. Append to high-res 24h ring (merge if within 15s of previous point to avoid burst noise)
    const point: MetricSamplePoint = {
      ts: now,
      latencyMs,
      uptimePct: input.reachable ? 100 : 0,
      rxMbps: totalRxMbps,
      txMbps: totalTxMbps,
      cpuPct,
      memPct,
    };

    const lastRaw = rec.raw24h[rec.raw24h.length - 1];
    if (lastRaw && now - lastRaw.ts < 12_000) {
      rec.raw24h[rec.raw24h.length - 1] = {
        ts: now,
        latencyMs: latencyMs ?? lastRaw.latencyMs,
        uptimePct: point.uptimePct,
        rxMbps: totalRxMbps ?? lastRaw.rxMbps,
        txMbps: totalTxMbps ?? lastRaw.txMbps,
        cpuPct: cpuPct ?? lastRaw.cpuPct,
        memPct: memPct ?? lastRaw.memPct,
      };
    } else {
      rec.raw24h.push(point);
    }

    // Prune raw24h outside 24h window in a single splice
    const rawCutoff = now - RAW_24H_WINDOW_MS;
    let rawTrimCount = 0;
    while (
      rawTrimCount < rec.raw24h.length &&
      (rec.raw24h[rawTrimCount].ts < rawCutoff || rec.raw24h.length - rawTrimCount > MAX_RAW_24H_POINTS)
    ) {
      rawTrimCount += 1;
    }
    if (rawTrimCount > 0) {
      rec.raw24h.splice(0, rawTrimCount);
    }

    // 2. Fold into 15-minute bucket for 30-day rollup retention
    const bucketStart = Math.floor(now / ROLLUP_BUCKET_MS) * ROLLUP_BUCKET_MS;
    let bucket = rec.rollup30d[rec.rollup30d.length - 1];
    if (!bucket || bucket.bucketStart !== bucketStart) {
      bucket = {
        bucketStart,
        count: 0,
        upCount: 0,
        latencySum: 0,
        latencyCount: 0,
        maxLatencyMs: null,
        rxSum: 0,
        rxCount: 0,
        peakRxMbps: null,
        txSum: 0,
        txCount: 0,
        peakTxMbps: null,
        cpuSum: 0,
        cpuCount: 0,
        memSum: 0,
        memCount: 0,
      };
      rec.rollup30d.push(bucket);
    }

    bucket.count += 1;
    if (input.reachable) bucket.upCount += 1;
    if (latencyMs !== null) {
      bucket.latencySum += latencyMs;
      bucket.latencyCount += 1;
      bucket.maxLatencyMs = bucket.maxLatencyMs === null ? latencyMs : Math.max(bucket.maxLatencyMs, latencyMs);
    }
    if (totalRxMbps !== null) {
      bucket.rxSum += totalRxMbps;
      bucket.rxCount += 1;
      bucket.peakRxMbps = bucket.peakRxMbps === null ? totalRxMbps : Math.max(bucket.peakRxMbps, totalRxMbps);
    }
    if (totalTxMbps !== null) {
      bucket.txSum += totalTxMbps;
      bucket.txCount += 1;
      bucket.peakTxMbps = bucket.peakTxMbps === null ? totalTxMbps : Math.max(bucket.peakTxMbps, totalTxMbps);
    }
    if (cpuPct !== null) {
      bucket.cpuSum += cpuPct;
      bucket.cpuCount += 1;
    }
    if (memPct !== null) {
      bucket.memSum += memPct;
      bucket.memCount += 1;
    }

    // Prune rollup30d outside 30-day window in a single splice
    const rollupCutoff = now - ROLLUP_30D_WINDOW_MS;
    let rollupTrimCount = 0;
    while (
      rollupTrimCount < rec.rollup30d.length &&
      (rec.rollup30d[rollupTrimCount].bucketStart < rollupCutoff ||
        rec.rollup30d.length - rollupTrimCount > MAX_ROLLUP_30D_BUCKETS)
    ) {
      rollupTrimCount += 1;
    }
    if (rollupTrimCount > 0) {
      rec.rollup30d.splice(0, rollupTrimCount);
    }

    this.schedulePersist();
  }

  getSummary(): NodeMetricsSummary[] {
    const out: NodeMetricsSummary[] = [];
    for (const rec of this.nodes.values()) {
      const latestRaw = rec.raw24h[rec.raw24h.length - 1];
      const up24Count = rec.raw24h.filter((p) => p.uptimePct >= 50).length;
      const uptime24hPct =
        rec.raw24h.length > 0 ? round1((up24Count / rec.raw24h.length) * 100) : null;

      let total30 = 0;
      let up30 = 0;
      for (const b of rec.rollup30d) {
        total30 += b.count;
        up30 += b.upCount;
      }
      const uptime30dPct = total30 > 0 ? round1((up30 / total30) * 100) : uptime24hPct;

      // Find most recent non-null SNMP readings within last 24h
      let latestRx: number | null = null;
      let latestTx: number | null = null;
      let latestCpu: number | null = null;
      let latestMem: number | null = null;
      for (let i = rec.raw24h.length - 1; i >= Math.max(0, rec.raw24h.length - 10); i--) {
        const p = rec.raw24h[i];
        if (latestRx === null && p.rxMbps !== null) latestRx = p.rxMbps;
        if (latestTx === null && p.txMbps !== null) latestTx = p.txMbps;
        if (latestCpu === null && p.cpuPct !== null) latestCpu = p.cpuPct;
        if (latestMem === null && p.memPct !== null) latestMem = p.memPct;
      }

      out.push({
        nodeId: rec.nodeId,
        hostname: rec.hostname,
        ip: rec.ip,
        updatedAt: new Date(rec.updatedAt).toISOString(),
        latestLatencyMs: latestRaw?.latencyMs ?? null,
        latestRxMbps: latestRx,
        latestTxMbps: latestTx,
        latestCpuPct: latestCpu,
        latestMemPct: latestMem,
        uptime24hPct,
        uptime30dPct,
        points24h: rec.raw24h.length,
        buckets30d: rec.rollup30d.length,
        interfaceCount: rec.lastInterfaces.length,
      });
    }
    return out;
  }

  getNodeHistory(nodeId: string, range: MetricsRange): NodeMetricsHistoryResponse | null {
    const cleanId = nodeId.trim().slice(0, 96);
    if (!cleanId || isDangerousKey(cleanId)) return null;
    const rec = this.nodes.get(cleanId);
    if (!rec) return null;

    const now = Date.now();
    let points: MetricSamplePoint[] = [];

    if (range === '24h') {
      const cutoff = now - RAW_24H_WINDOW_MS;
      points = rec.raw24h.filter((p) => p.ts >= cutoff);
    } else {
      const windowMs = range === '7d' ? 7 * 24 * 60 * 60 * 1000 : ROLLUP_30D_WINDOW_MS;
      const cutoff = now - windowMs;
      const filteredBuckets = rec.rollup30d.filter((b) => b.bucketStart >= cutoff);

      // For 30d, optionally downsample to <= 360 points (~2h average) so SVG charts stay crisp & light
      const stride = range === '30d' && filteredBuckets.length > 360 ? Math.ceil(filteredBuckets.length / 360) : 1;
      for (let i = 0; i < filteredBuckets.length; i += stride) {
        const slice = filteredBuckets.slice(i, i + stride);
        let cnt = 0;
        let up = 0;
        let latS = 0;
        let latC = 0;
        let rxS = 0;
        let rxC = 0;
        let txS = 0;
        let txC = 0;
        let cpuS = 0;
        let cpuC = 0;
        let memS = 0;
        let memC = 0;
        for (const b of slice) {
          cnt += b.count;
          up += b.upCount;
          latS += b.latencySum;
          latC += b.latencyCount;
          rxS += b.rxSum;
          rxC += b.rxCount;
          txS += b.txSum;
          txC += b.txCount;
          cpuS += b.cpuSum;
          cpuC += b.cpuCount;
          memS += b.memSum;
          memC += b.memCount;
        }
        points.push({
          ts: slice[0].bucketStart,
          latencyMs: latC > 0 ? round1(latS / latC) : null,
          uptimePct: cnt > 0 ? round1((up / cnt) * 100) : 0,
          rxMbps: rxC > 0 ? round2(rxS / rxC) : null,
          txMbps: txC > 0 ? round2(txS / txC) : null,
          cpuPct: cpuC > 0 ? round1(cpuS / cpuC) : null,
          memPct: memC > 0 ? round1(memS / memC) : null,
        });
      }
    }

    // Compute summary statistics across the selected window
    const latencies = points.map((p) => p.latencyMs).filter((v): v is number => v !== null).sort((a, b) => a - b);
    const rxVals = points.map((p) => p.rxMbps).filter((v): v is number => v !== null);
    const txVals = points.map((p) => p.txMbps).filter((v): v is number => v !== null);
    const cpuVals = points.map((p) => p.cpuPct).filter((v): v is number => v !== null);
    const memVals = points.map((p) => p.memPct).filter((v): v is number => v !== null);

    const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
    const max = (arr: number[]) => (arr.length > 0 ? Math.max(...arr) : null);
    const p95 =
      latencies.length > 0
        ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))]
        : null;
    const uptimePct =
      points.length > 0
        ? round1(points.reduce((acc, p) => acc + p.uptimePct, 0) / points.length)
        : null;

    return {
      nodeId: rec.nodeId,
      hostname: rec.hostname,
      ip: rec.ip,
      range,
      points,
      interfaces: rec.lastInterfaces,
      stats: {
        sampleCount: points.length,
        uptimePct,
        avgLatencyMs: avg(latencies) !== null ? round1(avg(latencies)!) : null,
        p95LatencyMs: p95 !== null ? round1(p95) : null,
        maxLatencyMs: max(latencies) !== null ? round1(max(latencies)!) : null,
        avgRxMbps: avg(rxVals) !== null ? round2(avg(rxVals)!) : null,
        peakRxMbps: max(rxVals) !== null ? round2(max(rxVals)!) : null,
        avgTxMbps: avg(txVals) !== null ? round2(avg(txVals)!) : null,
        peakTxMbps: max(txVals) !== null ? round2(max(txVals)!) : null,
        avgCpuPct: avg(cpuVals) !== null ? round1(avg(cpuVals)!) : null,
        maxCpuPct: max(cpuVals) !== null ? round1(max(cpuVals)!) : null,
        avgMemPct: avg(memVals) !== null ? round1(avg(memVals)!) : null,
        maxMemPct: max(memVals) !== null ? round1(max(memVals)!) : null,
      },
    };
  }

  async clearHistory(nodeId?: string): Promise<void> {
    if (nodeId) {
      this.nodes.delete(nodeId);
      for (const key of this.prevCounters.keys()) {
        if (key.startsWith(`${nodeId}:`)) {
          this.prevCounters.delete(key);
        }
      }
    } else {
      this.nodes.clear();
      this.prevCounters.clear();
    }
    await this.flushToDisk();
  }
}
