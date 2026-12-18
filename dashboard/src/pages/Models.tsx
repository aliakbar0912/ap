import React, { useCallback, useEffect, useState } from "react";
import { api, patch, post } from "../lib/api";
import { Badge, Card, Icon, PageHeader, Spinner, useToast } from "../components/ui";

interface ModelRow {
  id: string;
  source: string;
  family: string;
  display_name: string;
  upstream_preference: string | null;
  capabilities: string;
  enabled: number;
  verified: number;
  note: string | null;
  updated_at: number;
}

const FAMILY_TONE: Record<string, "accent" | "success" | "warn" | "neutral"> = {
  chat: "accent",
  image: "success",
  video: "warn",
  tts: "neutral"
};

export default function Models() {
  const [models, setModels] = useState<ModelRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [lastDiscovery, setLastDiscovery] = useState<any>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const res = await api<{ data: ModelRow[] }>("/models");
      setModels(res.data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const res = await post<any>("/discovery/refresh");
      setLastDiscovery(res);
      toast("success", `Discovery refreshed (${res.chat_models?.length ?? 0} chat models mapped)`);
      await load();
    } catch (err: any) {
      toast("error", err?.message ?? "Discovery failed");
    } finally {
      setRefreshing(false);
    }
  };

  const toggle = async (row: ModelRow) => {
    await patch(`/models/${row.id}`, { enabled: row.enabled !== 1 });
    await load();
  };

  return (
    <div>
      <PageHeader
        title="Available Models"
        subtitle="Built dynamically from the upstream's own published configuration - nothing here is hardcoded. Advertised models without a discoverable protocol mapping stay disabled."
        actions={
          <button className="btn-primary" onClick={refresh} disabled={refreshing}>
            {refreshing ? <Spinner className="w-4 h-4" /> : <Icon name="refresh" className="w-4 h-4" />} Refresh discovery
          </button>
        }
      />

      {lastDiscovery && (
        <Card className="p-4 mb-4 animate-fade-in">
          <div className="text-xs text-zinc-400 space-y-1">
            <div>
              Chat proxy: <span className="font-mono text-[11px] text-zinc-500">{lastDiscovery.chat_proxy ?? "not found"}</span>
            </div>
            <div>
              Mapped chat models: {lastDiscovery.chat_models?.map((m: any) => `${m.id} → ${m.preference}`).join(", ") || "none"}
            </div>
            <div>
              Unmapped (advertised only): {lastDiscovery.unmapped?.join(", ") || "none"}
            </div>
          </div>
        </Card>
      )}

      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner className="w-6 h-6 text-accent" />
        </div>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px]">
              <thead>
                <tr className="border-b border-white/[0.08]">
                  <th className="th">Model</th>
                  <th className="th">Family</th>
                  <th className="th">Source</th>
                  <th className="th">Upstream mapping</th>
                  <th className="th">Status</th>
                  <th className="th">Enabled</th>
                </tr>
              </thead>
              <tbody>
                {models.map((row) => {
                  let caps: any = {};
                  try {
                    caps = JSON.parse(row.capabilities || "{}");
                  } catch {
                    caps = {};
                  }
                  return (
                    <tr key={row.id} className="border-b border-white/[0.04] row-hover align-top">
                      <td className="td">
                        <div className="font-medium text-white">{row.display_name}</div>
                        <div className="font-mono text-[11px] text-zinc-500">{row.id}</div>
                        {row.note && <div className="text-[11px] text-amberx/80 mt-1 max-w-md">{row.note}</div>}
                      </td>
                      <td className="td">
                        <Badge tone={FAMILY_TONE[row.family] ?? "neutral"}>{row.family}</Badge>
                      </td>
                      <td className="td text-xs">{row.source === "veoaifree" ? "veoaifree.com" : row.source}</td>
                      <td className="td font-mono text-[11px] text-zinc-500">{row.upstream_preference ?? "—"}</td>
                      <td className="td">
                        <div className="flex flex-wrap gap-1.5">
                          {row.verified ? <Badge tone="success">verified</Badge> : <Badge tone="warn">unverified</Badge>}
                          {caps.streaming && <Badge>streaming</Badge>}
                          {caps.thinking && <Badge>thinking</Badge>}
                          {caps.webSearch && <Badge>web search</Badge>}
                          {caps.multimodalInput ? <Badge>multimodal</Badge> : row.family === "chat" ? null : <Badge>text-only input</Badge>}
                        </div>
                      </td>
                      <td className="td">
                        <button
                          onClick={() => toggle(row)}
                          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${row.enabled ? "bg-mint/80" : "bg-white/10"}`}
                          aria-label="Toggle model"
                        >
                          <span className={`inline-block h-[18px] w-[18px] rounded-full bg-white transition-transform ${row.enabled ? "translate-x-[24px]" : "translate-x-[3px]"}`} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
