import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import type { NetworkNode, NodeStatus, TopologyMap } from '../types/network';
import { DeviceIcon, OS_LABELS, ROLE_CHIP_STYLES, ROLE_LABELS, STATUS_META } from './DeviceIcon';

const INVENTORY_PAGE_SIZE = 25;
const COMMUNITY_MAX_NODES = 100;

interface InventoryViewProps {
  map: TopologyMap;
  onInspectNode: (nodeId: string) => void;
  onOpenAddHost: () => void;
}

export function InventoryView({ map, onInspectNode, onOpenAddHost }: InventoryViewProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | NodeStatus>('all');
  const [page, setPage] = useState(1);

  const filteredNodes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return map.nodes.filter((n) => {
      if (statusFilter !== 'all' && n.status !== statusFilter) return false;
      if (!q) return true;
      const portMatch = n.services.some(
        (s) => String(s.port) === q || s.service.toLowerCase().includes(q)
      );
      return (
        n.hostname.toLowerCase().includes(q) ||
        n.ip.toLowerCase().includes(q) ||
        n.subnet.toLowerCase().includes(q) ||
        (n.mac ?? '').toLowerCase().includes(q) ||
        (n.vendor ?? '').toLowerCase().includes(q) ||
        (n.osVersion ?? '').toLowerCase().includes(q) ||
        OS_LABELS[n.os].toLowerCase().includes(q) ||
        ROLE_LABELS[n.role].toLowerCase().includes(q) ||
        portMatch
      );
    });
  }, [map.nodes, query, statusFilter]);

  useEffect(() => {
    setPage(1);
  }, [query, statusFilter, map.id]);

  const totalPages = Math.max(1, Math.ceil(filteredNodes.length / INVENTORY_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageStart = (safePage - 1) * INVENTORY_PAGE_SIZE;
  const pagedNodes = useMemo(
    () => filteredNodes.slice(pageStart, pageStart + INVENTORY_PAGE_SIZE),
    [filteredNodes, pageStart]
  );

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-black p-6 md:p-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Host & Service Inventory
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400 tabular-nums">
              {map.name} · {map.nodes.length} / {COMMUNITY_MAX_NODES} nodes across {new Set(map.nodes.map((n) => n.subnet)).size} subnets
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search IP, hostname, port..."
                aria-label="Search inventory"
                className="h-9 w-60 pl-9 pr-8 text-sm rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-cyan-500"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="w-6 h-6 rounded flex items-center justify-center text-slate-400 hover:text-slate-700 dark:text-zinc-500 dark:hover:text-zinc-200 absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center p-0.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950">
              {(['all', 'up', 'degraded', 'down'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize cursor-pointer whitespace-nowrap ${
                    statusFilter === status
                      ? 'bg-slate-900 text-white dark:bg-cyan-500 dark:text-black'
                      : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {status}
                </button>
              ))}
            </div>
          </div>
        </div>

        {map.nodes.length === 0 ? (
          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-10 text-center">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
              Inventory is empty
            </h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-zinc-400">
              Add hosts on the topology canvas or discover a network to populate this table.
            </p>
            <button
              type="button"
              onClick={onOpenAddHost}
              className="mt-4 px-4 py-2 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-black text-xs font-medium cursor-pointer"
            >
              Add First Host
            </button>
          </div>
        ) : (
          <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 dark:bg-neutral-900 border-b border-slate-200 dark:border-neutral-800 text-xs text-slate-500 dark:text-zinc-400">
                  <tr>
                    <th className="text-left font-medium px-4 py-3">Hostname</th>
                    <th className="text-left font-medium px-4 py-3">IP Address</th>
                    <th className="text-left font-medium px-4 py-3">Subnet</th>
                    <th className="text-left font-medium px-4 py-3">Role</th>
                    <th className="text-left font-medium px-4 py-3">OS / Platform</th>
                    <th className="text-left font-medium px-4 py-3">Status</th>
                    <th className="text-right font-medium px-4 py-3">RTT</th>
                    <th className="text-left font-medium px-4 py-3">Open Ports</th>
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-neutral-800 text-xs">
                  {pagedNodes.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-10 text-center text-slate-500 dark:text-zinc-400">
                        <div className="space-y-2">
                          <p>No hosts match your current search or status filter.</p>
                          <button
                            type="button"
                            onClick={() => {
                              setQuery('');
                              setStatusFilter('all');
                            }}
                            className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 text-slate-800 dark:text-zinc-200 font-medium cursor-pointer"
                          >
                            Reset Filters
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    pagedNodes.map((node: NetworkNode) => {
                    const statusMeta = STATUS_META[node.status];
                    const chipStyle = ROLE_CHIP_STYLES[node.role];
                    const openPorts = node.services.filter((s) => s.state === 'open');
                    return (
                      <tr
                        key={node.id}
                        onClick={() => onInspectNode(node.id)}
                        className="h-11 hover:bg-slate-50 dark:hover:bg-neutral-900/70 cursor-pointer transition-colors"
                      >
                        <td className="px-4 font-medium text-slate-900 dark:text-white">
                          <div className="flex items-center gap-2.5">
                            <span className={`w-6 h-6 rounded border flex items-center justify-center shrink-0 ${chipStyle.socketClass}`}>
                              <DeviceIcon role={node.role} className="w-3.5 h-3.5" />
                            </span>
                            <span>{node.hostname}</span>
                          </div>
                        </td>
                        <td className="px-4 font-mono tabular-nums text-slate-700 dark:text-zinc-300">
                          {node.ip}
                        </td>
                        <td className="px-4 font-mono tabular-nums text-slate-500 dark:text-zinc-400">
                          {node.subnet}
                        </td>
                        <td className="px-4 text-slate-700 dark:text-zinc-300">
                          {ROLE_LABELS[node.role]}
                        </td>
                        <td className="px-4 text-slate-600 dark:text-zinc-400">
                          {node.osVersion || OS_LABELS[node.os]}
                        </td>
                        <td className={`px-4 font-medium ${statusMeta.textClass}`}>
                          {statusMeta.label}
                        </td>
                        <td className="px-4 text-right font-mono tabular-nums text-slate-600 dark:text-zinc-300">
                          {node.latencyMs !== null && node.latencyMs !== undefined ? `${node.latencyMs} ms` : '—'}
                        </td>
                        <td className="px-4 font-mono text-slate-600 dark:text-zinc-300 max-w-xs truncate">
                          {openPorts.map((s) => `${s.port}/${s.service}`).join(', ') || '—'}
                        </td>
                        <td className="px-3 text-right text-slate-400">
                          <ArrowUpRight className="w-4 h-4 inline" />
                        </td>
                      </tr>
                    );
                  })
                  )}
                </tbody>
              </table>
            </div>
            {filteredNodes.length > INVENTORY_PAGE_SIZE && (
              <div className="px-4 py-2.5 border-t border-slate-200 dark:border-neutral-800 bg-slate-50/70 dark:bg-neutral-900/50 flex items-center justify-between text-xs text-slate-600 dark:text-zinc-400">
                <span className="font-mono tabular-nums">
                  Showing {pageStart + 1}–{Math.min(pageStart + INVENTORY_PAGE_SIZE, filteredNodes.length)} of {filteredNodes.length}
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Prev
                  </button>
                  <span className="px-2 font-mono tabular-nums">
                    {safePage} / {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="h-7 px-2.5 rounded border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 hover:bg-slate-100 dark:hover:bg-neutral-800 disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
