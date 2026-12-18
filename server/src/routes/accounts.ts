import { all, get, getSetting, run } from "../db";
import { decryptSecret } from "../crypto";
import type { DiscoveryService } from "../upstream/discovery";
import type { VeoFreeEndpoints } from "../upstream/veofree";
import type { UpstreamAccount } from "../upstream/types";

/** Account selection + decryption helpers (credentials stay server-side only). */

export function listAccounts(kind?: "veoaifree" | "openai_compatible"): any[] {
  return kind ? all("SELECT * FROM accounts WHERE kind = ?", kind) : all("SELECT * FROM accounts");
}

export function decryptAccount(row: any): UpstreamAccount {
  let credentials: any = {};
  if (row.credentials_enc) {
    const plain = decryptSecret(row.credentials_enc);
    if (plain) {
      try {
        credentials = JSON.parse(plain);
      } catch {
        credentials = {};
      }
    }
  }
  return {
    id: row.id,
    label: row.label,
    kind: row.kind,
    credentials,
    disabled: Boolean(row.disabled)
  };
}

const STATUS_PRIORITY: Record<string, number> = { valid: 0, unknown: 1, error: 2, expired: 3, disabled: 4 };

/** Pick the best available account of a kind (round-robin within the top tier). */
export function pickAccount(kind: "veoaifree" | "openai_compatible"): UpstreamAccount | null {
  const rows = all("SELECT * FROM accounts WHERE kind = ? AND disabled = 0", kind);
  if (!rows.length) return null;
  rows.sort((a, b) => (STATUS_PRIORITY[a.status] ?? 9) - (STATUS_PRIORITY[b.status] ?? 9));
  const best = STATUS_PRIORITY[rows[0].status] ?? 9;
  const tier = rows.filter((r) => (STATUS_PRIORITY[r.status] ?? 9) === best);
  const counterKey = `rr_${kind}`;
  const counter = Number(getSetting(counterKey) ?? 0);
  const chosen = tier[counter % tier.length];
  run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", counterKey, String(counter + 1));
  return decryptAccount(chosen);
}

export function pickVeofreeAccount(): UpstreamAccount | null {
  return pickAccount("veoaifree");
}

export async function veofreeEndpoints(discovery: DiscoveryService): Promise<VeoFreeEndpoints | null> {
  const proxyUrl = await discovery.getChatProxyUrl();
  if (!proxyUrl) return null;
  return {
    base: discovery.base,
    proxyUrl,
    ajaxUrl: getSetting("upstream_ajax_url") ?? `${discovery.base}/wp-admin/admin-ajax.php`,
    ttsUrl: `${discovery.base}/video/googletts.php`
  };
}

export function accountById(id: string): UpstreamAccount | null {
  const row = get("SELECT * FROM accounts WHERE id = ?", id);
  return row ? decryptAccount(row) : null;
}
