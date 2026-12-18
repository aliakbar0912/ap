import React, { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { Badge, Card, PageHeader, Spinner } from "../components/ui";

interface ErrorRow {
  id: string;
  request_id: string | null;
  scope: string;
  code: string;
  message: string;
  detail: string | null;
  created_at: number;
}

export default function Errors() {
  const [rows, setRows] = useState<ErrorRow[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const res = await api<{ data: ErrorRow[] }>("/errors?limit=100");
      setRows(res.data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div>
      <PageHeader title="Error Logs" subtitle="Server-side errors and login failures, persisted with full context (secrets redacted)." />
      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner className="w-6 h-6 text-accent" />
        </div>
      ) : rows.length === 0 ? (
        <Card>
          <div className="text-center text-sm text-zinc-500 py-14">No errors recorded — smooth sailing.</div>
        </Card>
      ) : (
        <div className="grid gap-3">
          {rows.map((row) => (
            <Card key={row.id} hover className="p-4 animate-slide-up">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <Badge tone="danger">{row.code}</Badge>
                <Badge tone="neutral">{row.scope}</Badge>
                <span className="text-[11px] text-zinc-500 ml-auto">{new Date(row.created_at).toLocaleString()}</span>
              </div>
              <div className="text-sm text-zinc-200 break-words">{row.message}</div>
              {row.detail && <div className="mt-2 rounded-lg bg-black/40 border border-white/[0.06] p-3 font-mono text-[11px] text-zinc-500 break-all max-h-32 overflow-y-auto">{row.detail}</div>}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
