import { querySnmpHostMetrics, type SnmpAuthOptions, type SnmpHostTelemetryResult } from '../snmpDiscovery';
import type { DaemonProbeOutcome, DaemonProbeTarget } from '../storageAndDaemon';
import {
  COMMUNITY_EDITION_LIMITS,
  type IDiscoveryPoller,
  type PollerSweepOptions,
  type SnmpMetricPollTarget,
} from './types';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs an async worker across `items` with bounded concurrency and optional
 * startup jitter so 100-node sweeps never cause CPU or UDP socket bursts on
 * low-power Linux hosts (Raspberry Pi, mini-PCs, small VMs).
 */
export async function runBoundedPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  jitterMs = 0
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const lanes = Array.from({ length: limit }, async (_unused, laneIndex) => {
    if (jitterMs > 0 && laneIndex > 0) {
      await sleep(Math.min(jitterMs * laneIndex, 240));
    }
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });

  await Promise.all(lanes);
  return results;
}

export type SingleTargetProbeFn = (
  target: DaemonProbeTarget,
  allowLocal: boolean,
  timeoutMs: number
) => Promise<DaemonProbeOutcome>;

/**
 * Community Edition local discovery & telemetry poller.
 * Executes TCP/HTTP/HTTPS reachability probes and SNMPv2c/v3 telemetry queries
 * directly from this host using a bounded concurrent worker pool.
 */
export class LocalDiscoveryPoller implements IDiscoveryPoller {
  readonly mode = 'local' as const;

  constructor(private readonly probeSingleTarget: SingleTargetProbeFn) {}

  async probeTargets(
    targets: DaemonProbeTarget[],
    options: PollerSweepOptions
  ): Promise<DaemonProbeOutcome[]> {
    const capped = targets.slice(0, COMMUNITY_EDITION_LIMITS.maxMonitoredNodes);
    const timeoutMs = options.allowLocal ? 650 : 1200;
    const concurrency = options.concurrency ?? 12;
    const jitterMs = options.jitterMs ?? 20;

    return runBoundedPool(
      capped,
      concurrency,
      (target) => this.probeSingleTarget(target, options.allowLocal, timeoutMs),
      jitterMs
    );
  }

  async querySnmpMetricsBatch(
    targets: SnmpMetricPollTarget[],
    auth: SnmpAuthOptions,
    port: number,
    timeoutMs = 1200,
    concurrency = 8
  ): Promise<Map<string, SnmpHostTelemetryResult>> {
    const out = new Map<string, SnmpHostTelemetryResult>();
    const capped = targets.slice(0, COMMUNITY_EDITION_LIMITS.maxMonitoredNodes);
    if (capped.length === 0) return out;

    const settled = await runBoundedPool(
      capped,
      concurrency,
      async (item) => ({
        id: item.id,
        metrics: await querySnmpHostMetrics(item.ip, auth, port, timeoutMs).catch(() => null),
      }),
      15
    );

    for (const entry of settled) {
      if (entry?.metrics) {
        out.set(entry.id, entry.metrics);
      }
    }
    return out;
  }
}
