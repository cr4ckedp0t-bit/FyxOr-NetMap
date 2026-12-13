import React, { useState } from 'react';
import { FileUp } from 'lucide-react';
import { parseNetworkInput, type ParsedImportResult } from '../utils/parsers';
import type { NetworkLink, NetworkNode } from '../types/network';
import { ROLE_LABELS } from './DeviceIcon';

interface ImportViewProps {
  onCommitImported: (nodes: NetworkNode[], links: NetworkLink[], mode: 'merge' | 'new', mapTitle?: string) => void;
}

const SAMPLE_NMAP_TEXT = `Nmap scan report for edge-fw.corp (10.50.0.1)
Host is up (0.0012s latency).
PORT    STATE SERVICE  VERSION
443/tcp open  https    PAN-OS Management
500/udp open  isakmp
OS details: OpenBSD / PAN-OS 11

Nmap scan report for core-sw.corp (10.50.0.2)
Host is up (0.0008s latency).
PORT    STATE SERVICE  VERSION
22/tcp  open  ssh      Cisco SSH 2.0
161/udp open  snmp     SNMPv3
OS details: Cisco IOS XE 17

Nmap scan report for pg-prod-01.corp (10.50.0.40)
Host is up (0.0014s latency).
PORT     STATE SERVICE    VERSION
22/tcp   open  ssh        OpenSSH 9.2
5432/tcp open  postgresql PostgreSQL 16.4
OS details: Linux Debian 12`;

const SAMPLE_TRACEROUTE = ` 1  fw-perimeter (10.0.0.1)  0.842 ms  0.910 ms  0.811 ms
 2  isp-pe-01.net (198.51.100.1)  4.122 ms  4.305 ms  4.098 ms
 3  ix-core-nyc (203.0.113.14)  11.402 ms  11.810 ms  11.550 ms
 4  origin-edge.example.net (93.184.216.34)  18.210 ms  18.044 ms  18.190 ms`;

export function ImportView({ onCommitImported }: ImportViewProps) {
  const [rawText, setRawText] = useState('');
  const [parsed, setParsed] = useState<ParsedImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleParse = (input = rawText) => {
    try {
      setError(null);
      const res = parseNetworkInput(input);
      setParsed(res);
    } catch (err) {
      setParsed(null);
      setError(err instanceof Error ? err.message : 'Unable to parse input.');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setParsed(null);
      setError('Uploaded file exceeds the 5 MB safety limit.');
      e.target.value = '';
      return;
    }
    const text = await file.text();
    setRawText(text);
    handleParse(text);
  };

  return (
    <div className="flex-1 overflow-y-auto bg-slate-50 dark:bg-black p-6 md:p-8">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
              Import Scan or Route Output
            </h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Paste Nmap XML (<code className="font-mono">-oX</code>), Nmap text reports, <code className="font-mono">traceroute</code>, <code className="font-mono">arp -a</code>, CSV, or FyxOr NetMap JSON.
            </p>
          </div>

          <label className="h-9 px-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:bg-slate-50 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 flex items-center gap-2 cursor-pointer whitespace-nowrap">
            <FileUp className="w-3.5 h-3.5" />
            Upload File (.xml, .txt, .json, .csv)
            <input type="file" accept=".xml,.txt,.json,.csv,.log" onChange={handleFileUpload} className="sr-only" />
          </label>
        </div>

        <div className="bg-white dark:bg-neutral-950 border border-slate-200 dark:border-neutral-800 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setRawText(SAMPLE_NMAP_TEXT);
                  handleParse(SAMPLE_NMAP_TEXT);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-neutral-800 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Sample Nmap Scan
              </button>
              <button
                type="button"
                onClick={() => {
                  setRawText(SAMPLE_TRACEROUTE);
                  handleParse(SAMPLE_TRACEROUTE);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-neutral-800 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                Sample Traceroute
              </button>
            </div>
            <button
              type="button"
              onClick={() => handleParse()}
              className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-cyan-500 dark:text-black dark:hover:bg-cyan-400 text-white text-xs font-medium cursor-pointer"
            >
              Parse Input
            </button>
          </div>

          <textarea
            rows={10}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder="Paste Nmap XML, Nmap text output, traceroute hops, ARP table, or CSV here..."
            className="w-full p-3.5 rounded-lg border border-slate-200 dark:border-neutral-800 bg-slate-50 dark:bg-black font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-600"
          />

          {error && (
            <div className="p-3 rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {parsed && (
            <div className="pt-4 border-t border-slate-200 dark:border-neutral-800 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600 dark:text-slate-300">
                  Detected format: <span className="font-mono font-semibold">{parsed.format}</span> ·{' '}
                  {parsed.nodes.length} hosts · {parsed.links.length} inferred links
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onCommitImported(parsed.nodes, parsed.links, 'merge')}
                    className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-neutral-800 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-medium cursor-pointer"
                  >
                    Merge into Active Map
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onCommitImported(parsed.nodes, parsed.links, 'new', `Imported (${parsed.format})`)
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
                      <th className="text-left font-medium px-3 py-2">Hostname</th>
                      <th className="text-left font-medium px-3 py-2">IP</th>
                      <th className="text-left font-medium px-3 py-2">Role</th>
                      <th className="text-left font-medium px-3 py-2">Ports</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {parsed.nodes.map((n) => (
                      <tr key={n.id} className="h-9">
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
      </div>
    </div>
  );
}
