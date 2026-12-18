import React, { useCallback, useEffect, useState } from "react";
import { api, del, post } from "../lib/api";
import { Badge, Card, CopyButton, EmptyState, Field, Icon, Modal, PageHeader, Spinner, useToast } from "../components/ui";

interface KeyRow {
  id: string;
  name: string;
  prefix: string;
  created_at: number;
  last_used_at: number | null;
  revoked: number;
  requests_count: number;
}

export default function Keys() {
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const load = useCallback(async () => {
    try {
      const res = await api<{ data: KeyRow[] }>("/keys");
      setKeys(res.data);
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
      const res = await post<any>("/keys", { name });
      setCreated(res.key);
      await load();
    } catch (err: any) {
      toast("error", err?.message ?? "Key creation failed");
    } finally {
      setSaving(false);
    }
  };

  const revoke = async (row: KeyRow) => {
    if (!window.confirm(`Revoke key '${row.name}'? Clients using it will immediately get 401.`)) return;
    await del(`/keys/${row.id}`);
    toast("success", "Key revoked");
    await load();
  };

  return (
    <div>
      <PageHeader
        title="API Keys"
        subtitle="Keys authenticate clients against your /v1 endpoints. Stored as SHA-256 hashes only; the plaintext is shown exactly once at creation."
        actions={
          <button className="btn-primary" onClick={() => { setModalOpen(true); setCreated(null); setName(""); }}>
            <Icon name="plus" className="w-4 h-4" /> Generate key
          </button>
        }
      />

      {loading ? (
        <div className="flex justify-center py-16">
          <Spinner className="w-6 h-6 text-accent" />
        </div>
      ) : keys.length === 0 ? (
        <Card className="p-0">
          <EmptyState icon="keys" title="No API keys yet" hint="Generate a key, then call the gateway with Authorization: Bearer sk-veobridge-…" />
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead>
                <tr className="border-b border-white/[0.08]">
                  <th className="th">Name</th>
                  <th className="th">Key prefix</th>
                  <th className="th">Requests</th>
                  <th className="th">Created</th>
                  <th className="th">Last used</th>
                  <th className="th">Status</th>
                  <th className="th"></th>
                </tr>
              </thead>
              <tbody>
                {keys.map((row) => (
                  <tr key={row.id} className="border-b border-white/[0.04] row-hover">
                    <td className="td font-medium text-white">{row.name}</td>
                    <td className="td font-mono text-xs text-zinc-400">{row.prefix}…</td>
                    <td className="td tabular-nums">{row.requests_count}</td>
                    <td className="td text-xs">{new Date(row.created_at).toLocaleString()}</td>
                    <td className="td text-xs">{row.last_used_at ? new Date(row.last_used_at).toLocaleString() : "—"}</td>
                    <td className="td">{row.revoked ? <Badge tone="danger">revoked</Badge> : <Badge tone="success">active</Badge>}</td>
                    <td className="td text-right">
                      {!row.revoked && (
                        <button className="btn-danger text-xs" onClick={() => revoke(row)}>
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Generate API key">
        {created ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-mint/30 bg-mint/10 p-4 text-xs text-mint leading-relaxed">
              This is the only time the full key is shown. Store it in your client configuration now — VeoBridge keeps only a SHA-256 hash.
            </div>
            <div className="rounded-xl border border-white/10 bg-ink-900 p-4 font-mono text-xs text-zinc-200 break-all">{created}</div>
            <div className="flex justify-end gap-2">
              <CopyButton value={created} label="Copy key" />
              <button className="btn-primary" onClick={() => setModalOpen(false)}>
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <Field label="Key name" hint="e.g. production-server, laptop-CLI">
              <input className="input-base" value={name} onChange={(e) => setName(e.target.value)} placeholder="my-app" autoFocus />
            </Field>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" onClick={() => setModalOpen(false)}>
                Cancel
              </button>
              <button className="btn-primary" onClick={create} disabled={saving || !name.trim()}>
                {saving && <Spinner className="w-4 h-4" />} Generate
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
