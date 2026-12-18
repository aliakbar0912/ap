import React, { useCallback, useEffect, useState } from "react";
import { api, post, put } from "../lib/api";
import { Card, Field, Icon, PageHeader, Spinner, useToast } from "../components/ui";

interface RuntimeSettingsShape {
  chatConcurrency: number;
  imageConcurrency: number;
  videoConcurrency: number;
  ttsConcurrency: number;
  requestTimeoutMs: number;
  videoPollIntervalMs: number;
  maxRetries: number;
  logRetentionDays: number;
  nonceRefreshMinutes: number;
}

const NUM_FIELDS: Array<{ key: keyof RuntimeSettingsShape; label: string; hint: string; step: number }> = [
  { key: "chatConcurrency", label: "Chat concurrency", hint: "Max simultaneous upstream chat requests (0 = unlimited)", step: 1 },
  { key: "imageConcurrency", label: "Image concurrency", hint: "Max simultaneous Nano Banana generations (0 = unlimited)", step: 1 },
  { key: "videoConcurrency", label: "Video concurrency", hint: "Max simultaneous Veo generations (0 = unlimited)", step: 1 },
  { key: "ttsConcurrency", label: "TTS concurrency", hint: "Max simultaneous speech syntheses (0 = unlimited)", step: 1 },
  { key: "requestTimeoutMs", label: "Request timeout (ms)", hint: "Upstream timeout per request", step: 1000 },
  { key: "videoPollIntervalMs", label: "Video poll interval (ms)", hint: "How often finished renders are checked", step: 1000 },
  { key: "maxRetries", label: "Max retries", hint: "Bounded retries for rate limits / network errors", step: 1 },
  { key: "logRetentionDays", label: "Log retention (days)", hint: "Request/error history pruning", step: 1 },
  { key: "nonceRefreshMinutes", label: "Discovery refresh (min)", hint: "Re-scrape upstream config interval", step: 1 }
];

export default function Settings() {
  const [settings, setSettings] = useState<RuntimeSettingsShape | null>(null);
  const [upstreamBase, setUpstreamBase] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const toast = useToast();

  const load = useCallback(async () => {
    const res = await api<any>("/settings");
    setSettings(res.data);
    setUpstreamBase(res.upstream_base ?? "https://veoaifree.com (default)");
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      await put("/settings", settings);
      toast("success", "Settings saved");
      await load();
    } catch (err: any) {
      toast("error", err?.message ?? "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const changePassword = async () => {
    try {
      await post("/password", { current, next });
      toast("success", "Password changed — sign in again");
      setCurrent("");
      setNext("");
      setTimeout(() => window.location.reload(), 800);
    } catch (err: any) {
      toast("error", err?.message ?? "Password change failed");
    }
  };

  if (!settings) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="w-7 h-7 text-accent" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Server Settings" subtitle="Concurrency, timeouts, retention and dashboard credentials." />

      <div className="grid lg:grid-cols-2 gap-4">
        <Card className="p-5">
          <h2 className="text-sm font-semibold text-zinc-200 mb-4">Runtime limits</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            {NUM_FIELDS.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                <input
                  type="number"
                  className="input-base"
                  step={f.step}
                  value={settings[f.key]}
                  onChange={(e) => setSettings({ ...settings, [f.key]: Number(e.target.value) })}
                />
              </Field>
            ))}
          </div>
          <div className="flex justify-end mt-4">
            <button className="btn-primary" onClick={save} disabled={saving}>
              <Icon name="check" className="w-4 h-4" /> Save settings
            </button>
          </div>
        </Card>

        <div className="space-y-4">
          <Card className="p-5">
            <h2 className="text-sm font-semibold text-zinc-200 mb-4">Security</h2>
            <div className="space-y-4">
              <Field label="Current password">
                <input type="password" className="input-base" value={current} onChange={(e) => setCurrent(e.target.value)} />
              </Field>
              <Field label="New password" hint="Minimum 8 characters. Changing it revokes all dashboard sessions.">
                <input type="password" className="input-base" value={next} onChange={(e) => setNext(e.target.value)} />
              </Field>
              <button className="btn-ghost" onClick={changePassword} disabled={!current || next.length < 8}>
                Change password
              </button>
            </div>
          </Card>

          <Card className="p-5">
            <h2 className="text-sm font-semibold text-zinc-200 mb-3">Upstream</h2>
            <div className="text-xs text-zinc-400 space-y-2">
              <div>
                Base URL: <span className="font-mono text-zinc-500">{upstreamBase}</span>
              </div>
              <div className="leading-relaxed text-zinc-500">
                The upstream URL is configured via <span className="font-mono">VEOBRIDGE_UPSTREAM_BASE</span> at startup (change only if you self-host a mirror).
                Encryption keys and credentials live in the data directory and are never exposed here.
              </div>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
