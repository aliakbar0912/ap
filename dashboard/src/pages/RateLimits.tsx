import React, { useCallback, useEffect, useState } from "react";
import { api } from "../lib/api";
import { Badge, Card, PageHeader, Spinner, Stat } from "../components/ui";

interface RatelimitData {
  recent: Array<{ id: string; account_id: string | null; kind: string; message: string; created_at: number }>;
  today: Array<{ kind: string; n: number }>;
  limit_events_today: number;
  queues: Array<{ name: string; limit: number; inFlight: number; pending: number }>;
  video_jobs: Record<string, number>;
  usage_today: { requests: number; errors: number };
}

const KIND_TONE: Record<string, "warn" | "danger" | "success" | "neutral"> = {
  limit: "warn",
  error: "danger",
  status: "success",
  info: "neutral"
};

export default function RateLimits() {
  const [data, setData] = useState<RatelimitData | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<RatelimitData>("/ratelimits"));
    } catch {
      /* transient */
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 8_000);
    return () => clearInterval(t);
  }, [load]);

  if (!data) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="w-7 h-7 text-accent" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Rate-Limit Monitoring"
        subtitle="VeoBridge tracks upstream busy/rate-limit signals and bounds concurrency so your traffic stays inside what the upstream permits."
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <Stat label="Limit events today" value={data.limit_events_today} icon="ratelimits" hint="'In progress' / 'Rate Limit' responses" />
        <Stat label="Requests today" value={data.usage_today.requests} icon="requests" />
        <Stat label="Errors today" value={data.usage_today.errors} icon="errors" />
        <Stat label="Video queue" value={Object.entries(data.video_jobs).filter(([k]) => ["queued", "submitting", "processing"].includes(k)).map(([, v]) => v).reduce((a, b) => a + b, 0)} icon="models" hint="active jobs" />
      </div>

      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="p-5 lg:col-span-2">
          <h2 className="text-sm font-semibold text-zinc-200 mb-3">Recent upstream events</h2>
          {data.recent.length === 0 ? (
            <div className="text-xs text-zinc-500 py-6 text-center">No upstream limit or error events recorded yet.</div>
          ) : (
            <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {data.recent.map((e) => (
                <div key={e.id} className="rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5 text-xs animate-fade-in">
                  <div className="flex items-center gap-2 mb-1">
                    <Badge tone={KIND_TONE[e.kind] ?? "neutral"}>{e.kind}</Badge>
                    <span className="text-zinc-600">{new Date(e.created_at).toLocaleString()}</span>
                  </div>
                  <div className="text-zinc-300 break-words">{e.message}</div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-zinc-200 mb-3">Concurrency guards</h2>
          <div className="space-y-2">
            {data.queues.length === 0 && <div className="text-xs text-zinc-500">Queues appear once requests run.</div>}
            {data.queues.map((q) => (
              <div key={q.name} className="rounded-lg bg-white/[0.03] px-3 py-2.5">
                <div className="flex justify-between text-xs mb-1.5">
                  <span className="font-mono text-zinc-300">{q.name}</span>
                  <span className="text-zinc-500">
                    {q.inFlight}/{q.limit === null ? "∞" : q.limit} · {q.pending} waiting
                  </span>
                </div>
                <div className="h-1.5 rounded-full bg-white/[0.07] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-300"
                    style={{ width: `${q.limit === null ? Math.min(100, q.inFlight * 10) : Math.min(100, (q.inFlight / Math.max(1, q.limit)) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <p className="mt-4 text-[11px] leading-relaxed text-zinc-600">
            Concurrency limits, bounded retries and timeouts are configured in Settings. VeoBridge waits when the upstream reports "In Progress" instead of
            hammering it.
          </p>
        </Card>
      </div>
    </div>
  );
}
