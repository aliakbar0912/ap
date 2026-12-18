import { all, get, run } from "../db";
import { logger } from "../logger";
import { uuidv4 } from "../util/ids";
import type { DiscoveryService } from "./discovery";
import { listModels } from "./openai";
import type { UpstreamAccount } from "./types";

/**
 * Model catalog. Rows live in the `models` table and are (re)built dynamically:
 * - chat models come from the upstream's own published config (discovery);
 * - image/video/tts rows track the discovered admin-ajax surface;
 * - openai_compatible accounts sync their authorized provider's model list.
 */

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export interface StaticModelDef {
  id: string;
  displayName: string;
  family: "image" | "video" | "tts";
  preference: string;
  requiresAjax: boolean;
}

/**
 * Protocol-verified non-chat capabilities of the upstream. `seedance-video`
 * is intentionally registered disabled: the site advertises Seedance but its
 * published request protocol exposes no model selector - the video action is
 * shared, so claiming Seedance generation would be fabrication.
 */
export const STATIC_MODELS: StaticModelDef[] = [
  { id: "nano-banana", displayName: "Nano Banana (Image Generation)", family: "image", preference: "banan-image-generator", requiresAjax: true },
  { id: "veo-video", displayName: "Veo Video Generator", family: "video", preference: "full-video-generate", requiresAjax: true },
  { id: "seedance-video", displayName: "Seedance Video Generator", family: "video", preference: "full-video-generate", requiresAjax: true },
  { id: "tts", displayName: "Text-to-Speech (Neural Voices)", family: "tts", preference: "googletts", requiresAjax: false }
];

export async function ensureStaticModels(discovery: DiscoveryService): Promise<void> {
  let surface;
  try {
    surface = await discovery.current();
  } catch (err) {
    logger.warn({ msg: "discovery failed while ensuring static models", err: String(err) });
    surface = null;
  }
  const reachable = Boolean(surface?.reachable);
  const ajaxAvailable = Boolean(surface?.ajax);
  const ajaxAttempted = Boolean((surface as any)?.ajaxAttempted);
  // Did the upstream actually answer? A transient network failure must never
  // take models offline ("model band na ho") - existing state is preserved.
  const hasSignals = reachable || ajaxAttempted || Boolean(surface && surface.models.length > 0);

  for (const def of STATIC_MODELS) {
    const capabilities: Record<string, unknown> =
      def.family === "image"
        ? { variations: "1-4", aspectRatios: ["portrait", "landscape", "square"], responseFormats: ["b64_json", "url"], multimodalInput: false }
        : def.family === "video"
          ? { aspectRatios: ["9:16", "16:9"], qualities: ["720p", "1080p"], async: true }
          : { formats: ["mp3"], maxChars: 10000, voices: "neural-voice-catalog" };
    const capabilitiesJson = JSON.stringify(capabilities);
    const now = Date.now();
    const existing = get("SELECT id, enabled FROM models WHERE id = ?", def.id);

    // enabled: 1 = on, 0 = off, null = keep the current state
    let enabled: number | null;
    let note: string | null;
    if (def.id === "seedance-video") {
      enabled = 0;
      note = "Advertised upstream, but the published video protocol exposes no model selector; the video action is shared with Veo. Disabled to avoid unverified capability claims.";
    } else if (!hasSignals) {
      enabled = existing ? null : 0;
      note = "Upstream unreachable at the last discovery check - previous state preserved. Re-run discovery.";
    } else if (def.requiresAjax) {
      enabled = ajaxAttempted ? (ajaxAvailable ? 1 : 0) : existing ? null : 0;
      note =
        enabled === 0
          ? "Upstream generator surface not discoverable right now. Re-run discovery."
          : enabled === null
            ? "Generator page not reachable at the last check - previous state preserved."
            : null;
    } else {
      enabled = reachable ? 1 : existing ? null : 0;
      note = enabled === null ? "Upstream unreachable at the last check - previous state preserved." : null;
    }

    if (existing) {
      if (enabled === null) {
        run("UPDATE models SET note = ?, capabilities = ?, updated_at = ? WHERE id = ?", note, capabilitiesJson, now, def.id);
      } else {
        run("UPDATE models SET enabled = ?, note = ?, capabilities = ?, updated_at = ? WHERE id = ?", enabled, note, capabilitiesJson, now, def.id);
      }
    } else {
      run(
        `INSERT INTO models (id, source, family, display_name, upstream_preference, capabilities, enabled, verified, note, account_id, updated_at)
         VALUES (?, 'veoaifree', ?, ?, ?, ?, ?, 1, ?, NULL, ?)`,
        def.id,
        def.family,
        def.displayName,
        def.preference,
        capabilitiesJson,
        enabled ?? 0,
        note,
        now
      );
    }
  }
}

export function listAllModels(): any[] {
  return all("SELECT * FROM models ORDER BY source, family, id");
}

export function listEnabledModels(): any[] {
  return all("SELECT * FROM models WHERE enabled = 1 ORDER BY source, family, id");
}

export interface ResolvedModel {
  row: any;
  thinking: boolean;
  /** canonical id to echo back in responses */
  id: string;
}

export function resolveModel(requestedId: string): ResolvedModel | null {
  const requested = String(requestedId ?? "").trim();
  if (!requested) return null;

  const candidates: Array<{ row: any; thinking: boolean; id: string }> = [];

  const direct = get("SELECT * FROM models WHERE id = ?", requested);
  if (direct) candidates.push({ row: direct, thinking: false, id: direct.id });

  if (requested.endsWith("-thinking")) {
    const baseId = requested.slice(0, -"-thinking".length);
    const base = get("SELECT * FROM models WHERE id = ?", baseId);
    if (base) {
      const caps = JSON.parse(base.capabilities || "{}");
      if (base.upstream_preference && caps.thinking) candidates.push({ row: base, thinking: true, id: requested });
    }
  }

  const slug = slugify(requested);
  const bySlug = all("SELECT * FROM models WHERE enabled = 1");
  for (const row of bySlug) {
    if (slugify(row.id) === slug && !direct) candidates.push({ row, thinking: false, id: row.id });
    if (slugify(row.display_name) === slug) candidates.push({ row, thinking: false, id: row.id });
    if (row.upstream_preference && row.upstream_preference === requested) candidates.push({ row, thinking: false, id: row.id });
  }

  const enabled = candidates.filter((c) => c.row.enabled === 1);
  if (enabled.length) return enabled[0];
  if (candidates.length) return candidates[0];
  return null;
}

/** Sync the model list of an authorized OpenAI-compatible provider account. */
export async function syncProviderModels(account: UpstreamAccount): Promise<{ synced: string[]; removed: number }> {
  const ids = await listModels(account);
  const existing = all("SELECT id FROM models WHERE source = 'openai_compatible' AND account_id = ?", account.id);
  const now = Date.now();
  for (const id of ids) {
    run(
      `INSERT INTO models (id, source, family, display_name, upstream_preference, capabilities, enabled, verified, note, account_id, updated_at)
       VALUES (?, 'openai_compatible', 'chat', ?, NULL, '{}', ?, 1, 'Authorized OpenAI-compatible provider; capabilities follow the provider''s own protocol.', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         account_id = excluded.account_id,
         updated_at = excluded.updated_at`,
      `provider:${account.id}:${id}`,
      id,
      account.disabled ? 0 : 1,
      account.id,
      now
    );
  }
  let removed = 0;
  for (const row of existing) {
    const baseId = String(row.id).split(":").slice(2).join(":");
    if (!ids.includes(baseId)) {
      run("DELETE FROM models WHERE id = ?", row.id);
      removed++;
    }
  }
  return { synced: ids, removed };
}

export function modelCounts(): { total: number; enabled: number; verified: number } {
  const row = get("SELECT COUNT(*) AS total, SUM(enabled) AS enabled, SUM(verified) AS verified FROM models")!;
  return { total: row.total ?? 0, enabled: row.enabled ?? 0, verified: row.verified ?? 0 };
}

export function newModelRowId(): string {
  return uuidv4();
}
