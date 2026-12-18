import React, { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { Badge, Card, PageHeader, Spinner } from "../components/ui";

interface RequestRow {
  id: string;
  endpoint: string;
  method: string;
  model: string | null;
  status: number;
  duration_ms: number;
  stream: number;
  tokens_in: number | null;
  tokens_out: number | null;
  error: string | null;
  cancelled: number;
  created_at: number;
  key_name: string | null;
}

export function statusTone(status: number): "success" | "warn" | "danger" {
  if (status < 300) return "success";
  if (status < 500) return "warn";
  return "danger";
}

export default function Requests() {
  const [rows, setRows] = useState<RequestRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const limit = 50;

  const load = useCallback(async () => {
    try {
      const res = await api<any>(`/requests?limit=${limit}&offset=${offset}${errorsOnly ? "&status=errors" : ""}`);
      setRows(res.data);
      setTotal(res.total);
    } finally {
      setLoading(false);
    }
  }, [offset, errorsOnly]);

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div>
      <PageHeader
        title="Request History"
        subtitle="Every call through your gateway: endpoint, model, latency, token estimates and errors."
        actions={
          <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
            <input type="checkbox" className="accent-[#6366f1]" checked={errorsOnly} onChange={(e) => { setErrorsOnly(e.target.checked); setOffset(0); }} /> Errors only
          </label>
        }
      />
      <Card className="overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-16">
            <Spinner className="w-6 h-6 text-accent" />
          </div>
        ) : rows.length === 0 ? (
          <div className="text-center text-sm text-zinc-500 py-14">No requests recorded yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[1000px]">
              <thead>
                <tr className="border-b border-white/[0.08]">
                  <th className="th">Time</th>
                  <th className="th">Endpoint</th>
                  <th className="th">Model</th>
                  <th className="th">Status</th>
                  <th className="th">Duration</th>
                  <th className="th">Tokens (in/out)</th>
                  <th className="th">Key</th>
                  <th className="th">Error</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-white/[0.04] row-hover">
                    <td className="td text-xs whitespace-nowrap">{new Date(r.created_at).toLocaleTimeString()}</td>
                    <td className="td font-mono text-xs">
                      {r.method} {r.endpoint}
                      {r.stream ? <Badge tone="accent">SSE</Badge> : null}
                    </td>
                    <td className="td font-mono text-xs">{r.model ?? "—"}</td>
                    <td className="td">
                      <Badge tone={statusTone(r.status)}>{r.cancelled ? "cancelled" : r.status}</Badge>
                    </td>
                    <td className="td tabular-nums text-xs">{r.duration_ms} ms</td>
                    <td className="td tabular-nums text-xs">{r.tokens_in ?? "—"}/{r.tokens_out ?? "—"}</td>
                    <td className="td text-xs">{r.key_name ?? "—"}</td>
                    <td className="td text-xs text-rose2/80 max-w-[260px] truncate" title={r.error ?? ""}>{r.error ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex items-center justify-between px-4 py-3 border-t border-white/[0.06] text-xs text-zinc-500">
          <span>
            {total} total · showing {offset + 1}–{Math.min(offset + limit, total || offset + 1)}
          </span>
          <div className="flex gap-2">
            <button className="btn-ghost !py-1.5 text-xs" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>
              Prev
            </button>
            <button className="btn-ghost !py-1.5 text-xs" disabled={offset + limit >= total} onClick={() => setOffset(offset + limit)}>
              Next
            </button>
          </div>
        </div>
      </Card>
    </div>
  );
}
