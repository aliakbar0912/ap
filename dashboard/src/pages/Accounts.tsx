import React, { useCallback, useEffect, useState } from "react";
import { api, del, patch, post } from "../lib/api";
import { Badge, Card, EmptyState, Field, Icon, Modal, PageHeader, Spinner, useToast } from "../components/ui";

interface AccountRow {
  id: string;
  label: string;
  kind: "veoaifree" | "openai_compatible";
  status: string;
  last_checked_at: number | null;
  last_error: string | null;
  disabled: boolean;
  credentials: { hasCookies?: boolean; cookiesHint?: string; hasApiKey?: boolean; apiKeyHint?: string; baseUrl?: string };
}

const STATUS_TONES: Record<string, "success" | "warn" | "danger" | "neutral"> = {
  valid: "success",
  unknown: "neutral",
  expired: "warn",
  error: "danger",
  disabled: "neutral"
};

export default function Accounts() {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [kind, setKind] = useState<"veoaifree" | "openai_compatible">("veoaifree");
  const [label, setLabel] = useState("");
  const [cookies, setCookies] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const res = await api<{ data: AccountRow[] }>("/accounts");
      setAccounts(res.data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);

  const create = async () => {
    setSaving(true);
    try {
      const body: any = { label, kind };
      if (kind === "veoaifree" && cookies.trim()) body.cookies = cookies.trim();
      if (kind === "openai_compatible") {
        body.baseUrl = baseUrl.trim();
        body.apiKey = apiKey.trim();
      }
      await post("/accounts", body);
      toast("success", "Account connected");
      setModalOpen(false);
      resetForm();
      await load();
    } catch (err: any) {
      toast("error", err?.message ?? "Failed to save account");
    } finally {
      setSaving(false);
    }
  };

  const resetForm = () => {
    setLabel("");
    setCookies("");
    setBaseUrl("");
    setApiKey("");
  };

  const test = async (id: string) => {
    setTesting(id);
    try {
      const res = await post<any>(`/accounts/${id}/test`);
      if (res.status === "valid") toast("success", `Connection valid: ${res.detail}`);
      else toast("error", `Connection ${res.status}: ${res.detail}`);
      await load();
    } catch (err: any) {
      toast("error", err?.message ?? "Test failed");
    } finally {
      setTesting(null);
    }
  };

  const toggleDisabled = async (row: AccountRow) => {
    await patch(`/accounts/${row.id}`, { disabled: !row.disabled });
    await load();
  };

  const remove = async (row: AccountRow) => {
    if (!window.confirm(`Delete account '${row.label}'?`)) return;
    await del(`/accounts/${row.id}`);
    toast("success", "Account deleted");
    await load();
  };

  return (
    <div>
      <PageHeader
        title="Account Connection"
        subtitle="Connect authorized upstream access. veoaifree.com works anonymously out of the box; adding your own logged-in session cookies may raise limits. openai_compatible accounts let you bridge any provider whose API key you legitimately own."
        actions={
          <button className="btn-primary" onClick={() => setModalOpen(true)}>
            <Icon name="plus" className="w-4 h-4" /> Connect account
          </button>
        }
      />

      <Card className="p-4 mb-6 border-accent/20 bg-accent/[0.06]">
        <div className="flex gap-3 text-xs leading-relaxed text-accent-bright">
          <Icon name="bolt" className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            VeoBridge never bypasses login, CAPTCHA, share-gates, ads or usage limits. It sends the same requests the site's own UI sends, with your own
            session if you provide one. Session expiry is detected by the <b>Test</b> button and shown below.
          </span>
        </div>
      </Card>

      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner className="w-6 h-6 text-accent" />
        </div>
      ) : accounts.length === 0 ? (
        <Card className="p-0">
          <EmptyState icon="accounts" title="No upstream accounts connected" hint="Requests run anonymously against veoaifree.com. Add an account to attach your own authorized session or an OpenAI-compatible provider." />
        </Card>
      ) : (
        <div className="grid gap-4">
          {accounts.map((row) => (
            <Card key={row.id} hover className="p-5 animate-slide-up">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <h3 className="text-sm font-semibold text-white">{row.label}</h3>
                    <Badge tone="accent">{row.kind === "veoaifree" ? "veoaifree session" : "OpenAI-compatible"}</Badge>
                    <Badge tone={STATUS_TONES[row.status] ?? "neutral"}>{row.status}</Badge>
                    {row.disabled && <Badge tone="warn">disabled</Badge>}
                  </div>
                  <div className="mt-2 text-xs text-zinc-500 space-y-0.5">
                    <div>
                      Credentials:{" "}
                      {row.kind === "veoaifree"
                        ? row.credentials.hasCookies
                          ? `session cookies ${row.credentials.cookiesHint}`
                          : "anonymous (no cookies)"
                        : row.credentials.hasApiKey
                          ? `API key ${row.credentials.apiKeyHint}`
                          : "no key stored"}
                    </div>
                    {row.kind === "openai_compatible" && row.credentials.baseUrl && <div className="font-mono text-[11px] text-zinc-600">{row.credentials.baseUrl}</div>}
                    <div>Last checked: {row.last_checked_at ? new Date(row.last_checked_at).toLocaleString() : "never"}</div>
                    {row.last_error && <div className="text-rose2/80">{row.last_error}</div>}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button className="btn-ghost text-xs" onClick={() => test(row.id)} disabled={testing === row.id}>
                    {testing === row.id ? <Spinner className="w-3.5 h-3.5" /> : <Icon name="check" className="w-3.5 h-3.5" />} Test
                  </button>
                  <button className="btn-ghost text-xs" onClick={() => toggleDisabled(row)}>
                    {row.disabled ? "Enable" : "Disable"}
                  </button>
                  <button className="btn-danger text-xs" onClick={() => remove(row)}>
                    <Icon name="trash" className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Connect account">
        <div className="space-y-4">
          <Field label="Account type">
            <select className="input-base" value={kind} onChange={(e) => setKind(e.target.value as any)}>
              <option value="veoaifree">veoaifree.com (session cookies, optional)</option>
              <option value="openai_compatible">OpenAI-compatible provider (base URL + API key)</option>
            </select>
          </Field>
          <Field label="Label">
            <input className="input-base" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. main-account" />
          </Field>
          {kind === "veoaifree" ? (
            <Field label="Session cookies (optional)" hint="Copy the Cookie header from your logged-in browser tab of the site (DevTools → Network → any request → Cookie). Leave empty for anonymous use.">
              <textarea className="input-base font-mono text-xs" rows={4} value={cookies} onChange={(e) => setCookies(e.target.value)} placeholder="wordpress_logged_in_...=...; ..." />
            </Field>
          ) : (
            <>
              <Field label="Base URL" hint="e.g. https://api.example-provider.com">
                <input className="input-base font-mono text-xs" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://..." />
              </Field>
              <Field label="API key" hint="Stored AES-256-GCM encrypted; never returned to this dashboard or logs after saving.">
                <input className="input-base font-mono text-xs" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-..." />
              </Field>
            </>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button className="btn-ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </button>
            <button className="btn-primary" onClick={create} disabled={saving || !label.trim()}>
              {saving && <Spinner className="w-4 h-4" />} Save account
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
