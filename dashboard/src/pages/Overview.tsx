import React, { useCallback, useEffect, useState } from "react";
import { api, post } from "../lib/api";
import { Badge, Card, Icon, PageHeader, Sparkline, Spinner, Stat, useToast } from "../components/ui";

interface OverviewData {
  requests_today: number;
  errors_today: number;
  usage_today: { tokens_in: number; tokens_out: number };
  accounts: { total: number; by_status: Record<string, number> };
  api_keys_active: number;
  models: { total: number; enabled: number; verified: number };
  video_jobs: Record<string, number>;
  queues: Array<{ name: string; limit: number; inFlight: number; pending: number }>;
  upstream: { nonce_fetched_at: string | null; nonce_age_s: number | null; chat_proxy_configured: boolean; unmapped_chat_models: string[] };
}

export default function Overview() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [stats, setStats] = useState<any>(null);
  const [refreshing, setRefreshing] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const [o, s] = await Promise.all([api<OverviewData>("/overview"), api<any>("/stats?days=7")]);
      setData(o);
      setStats(s);
    } catch {
      /* transient */
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  const refreshDiscovery = async () => {
    setRefreshing(true);
    try {
      const res = await post<any>("/discovery/refresh");
      toast("success", `Discovery complete: ${res.chat_models?.length ?? 0} chat models, ajax token ${res.ajax_nonce ? "OK" : "missing"}`);
      await load();
    } catch (err: any) {
      toast("error", err?.message ?? "Discovery failed");
    } finally {
      setRefreshing(false);
    }
  };

  if (!data) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="w-7 h-7 text-accent" />
      </div>
    );
  }

  const daily = (stats?.daily ?? []) as Array<{ day: string; requests: number; errors: number }>;
  const series = daily.map((d) => d.requests);

  return (
    <div>
      <PageHeader
        title="Overview"
        subtitle="Live status of your VeoBridge gateway: traffic, upstream discovery, queues and usage."
        actions={
          <button className="btn-primary" onClick={refreshDiscovery} disabled={refreshing}>
            {refreshing ? <Spinner className="w-4 h-4" /> : <Icon name="refresh" className="w-4 h-4" />}
            Refresh discovery
          </button>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <Stat label="Requests today" value={data.requests_today} icon="requests" hint={`${daily.reduce((s, d) => s + (d.requests ?? 0), 0)} in last 7 days`} />
        <Stat label="Errors today" value={data.errors_today} icon="errors" hint={data.errors_today > 0 ? "Check the Errors page" : "All clean"} />
        <Stat label="Active API keys" value={data.api_keys_active} icon="keys" hint={`${data.accounts.total} upstream account(s)`} />
        <Stat label="Models available" value={`${data.models.enabled}/${data.models.total}`} icon="models" hint={`${data.models.verified} protocol-verified`} />
      </div>

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <Card className="p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-zinc-200">Requests · last 7 days</h2>
            <Badge tone="accent">{daily.reduce((s, d) => s + (d.requests ?? 0), 0)} total</Badge>
          </div>
          <Sparkline data={series} className="w-full h-16" />
          <div className="flex justify-between text-[10px] text-zinc-600 mt-1">
            {daily.map((d) => (
              <span key={d.day}>{d.day.slice(5)}</span>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-4 mt-4 text-sm">
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
              <div className="text-[11px] uppercase tracking-wider text-zinc-500 mb-1">Tokens today (est.)</div>
              <div className="text-zinc-200 tabular-nums">
                in {data.usage_today.tokens_in.toLocaleString()} · out {data.usage_today.tokens_out.toLocaleString()}
              </div>
            </div>
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
              <div className="text-[11px] uppercase tracking-wider text-zinc-500 mb-1">Video jobs</div>
              <div className="text-zinc-200">
                {Object.keys(data.video_jobs).length ? Object.entries(data.video_jobs).map(([k, v]) => `${k}: ${v}`).join(" · ") : "none yet"}
              </div>
            </div>
          </div>
        </Card>

        <Card className="p-5">
          <h2 className="text-sm font-semibold text-zinc-200 mb-3">Upstream</h2>
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">Chat proxy</span>
              <Badge tone={data.upstream.chat_proxy_configured ? "success" : "danger"}>{data.upstream.chat_proxy_configured ? "discovered" : "missing"}</Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">Generator token</span>
              <Badge tone={data.upstream.nonce_age_s !== null && data.upstream.nonce_age_s < 3600 ? "success" : "warn"}>
                {data.upstream.nonce_age_s === null ? "never" : `${Math.floor(data.upstream.nonce_age_s / 60)}m old`}
              </Badge>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-zinc-400">Unmapped models</span>
              <Badge tone={data.upstream.unmapped_chat_models.length ? "warn" : "success"}>{data.upstream.unmapped_chat_models.length}</Badge>
            </div>
            {data.upstream.unmapped_chat_models.length > 0 && (
              <div className="rounded-xl border border-amberx/20 bg-amberx/[0.07] p-3 text-[11px] leading-relaxed text-amberx/90">
                Advertised but not usable: <span className="font-mono">{data.upstream.unmapped_chat_models.join(", ")}</span> — the upstream does not publish a
                preference key for them, so they stay disabled.
              </div>
            )}
          </div>
          <h3 className="text-sm font-semibold text-zinc-200 mt-5 mb-2">Queues</h3>
          <div className="space-y-2">
            {data.queues.length === 0 && <div className="text-xs text-zinc-500">No queue activity yet.</div>}
            {data.queues.map((q) => (
              <div key={q.name} className="flex items-center justify-between rounded-lg bg-white/[0.03] px-3 py-2 text-xs">
                <span className="font-mono text-zinc-300">{q.name}</span>
                <span className="text-zinc-500">
                  {q.inFlight}/{q.limit === null ? "∞" : q.limit} running · {q.pending} waiting
                </span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="text-sm font-semibold text-zinc-200 mb-3">Usage by endpoint · last 7 days</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[420px]">
            <thead>
              <tr className="border-b border-white/[0.06]">
                <th className="th">Endpoint</th>
                <th className="th">Requests</th>
                <th className="th">Errors</th>
              </tr>
            </thead>
            <tbody>
              {(stats?.by_endpoint ?? []).map((row: any) => (
                <tr key={row.endpoint} className="border-b border-white/[0.04] row-hover">
                  <td className="td font-mono text-xs">{row.endpoint}</td>
                  <td className="td tabular-nums">{row.requests}</td>
                  <td className="td tabular-nums">{row.errors}</td>
                </tr>
              ))}
              {!stats?.by_endpoint?.length && (
                <tr>
                  <td className="td text-zinc-500" colSpan={3}>
                    No traffic recorded yet — connect the playground or an SDK to get started.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
