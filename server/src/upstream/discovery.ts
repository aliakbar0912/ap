import { getSetting, setSetting, all, run, get } from "../db";
import { logger } from "../logger";
import { uuidv4 } from "../util/ids";

/**
 * Dynamic discovery of veoaifree.com integration surface.
 *
 * The upstream publishes its live chat proxy URL, chat-history URL, login state,
 * default model and model order inside the page HTML (window.VEO_CHAT_CONFIG),
 * the model registry (ids/labels/preferences) in its theme config JS, and the
 * admin-ajax nonce inside each generator page (var ajax_object = {...}).
 * Everything is scraped at runtime so nothing relies on hardcoded, stale lists.
 */

export interface ChatConfig {
  proxyUrl: string;
  historyUrl: string;
  isLoggedIn: boolean;
  defaultModelId: string;
  modelOrder: string[];
}

export interface ModelRegistryEntry {
  id: string;
  label: string;
  preference: string;
  thinkingPreference: string | null;
  description: string | null;
}

export interface AjaxObject {
  ajaxUrl: string;
  nonce: string;
}

export interface DiscoveredSurface {
  chatConfig: ChatConfig | null;
  models: ModelRegistryEntry[];
  ajax: AjaxObject | null;
  reachable: boolean;
  /** true when the generator page itself answered (vs. a network failure) */
  ajaxAttempted: boolean;
  checkedAt: number;
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 VeoBridge/1.0";

export async function fetchText(url: string, timeoutMs = 20000, extraHeaders: Record<string, string> = {}): Promise<{ status: number; text: string; contentType: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,application/json,*/*", ...extraHeaders },
      signal: controller.signal,
      redirect: "follow"
    });
    const text = await res.text();
    return { status: res.status, text, contentType: res.headers.get("content-type") ?? "" };
  } finally {
    clearTimeout(timer);
  }
}

// ── parsers (pure functions, unit-tested) ────────────────────────────

export function parseChatConfig(html: string): ChatConfig | null {
  if (!html.includes("VEO_CHAT_CONFIG")) return null;
  const str = (name: string): string | null => {
    const m = new RegExp(`${name}:\\s*"((?:\\\\.|[^"\\\\])*)"`).exec(html);
    if (!m) return null;
    try {
      return JSON.parse(`"${m[1]}"`);
    } catch {
      return m[1].replace(/\\\//g, "/");
    }
  };
  const proxyUrl = str("proxyUrl");
  if (!proxyUrl) return null;
  const historyUrl = str("historyUrl") ?? "";
  const isLoggedIn = /isLoggedIn:\s*true/.test(html);
  const defaultModelId = str("defaultModelId") ?? "gpt-sol";
  let modelOrder: string[] = [];
  const orderMatch = /modelOrder:\s*\[([^\]]*)\]/.exec(html);
  if (orderMatch) {
    modelOrder = [...orderMatch[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
  }
  return { proxyUrl, historyUrl, isLoggedIn, defaultModelId, modelOrder };
}

export function parseModelRegistry(configJs: string): ModelRegistryEntry[] {
  const entries: ModelRegistryEntry[] = [];
  const re = /id:\s*'([^']+)'\s*,\s*label:\s*'((?:\\.|[^'\\])*)'\s*,\s*preference:\s*'([^']+)'(?:\s*,\s*thinkingPreference:\s*(null|'(?:\\.|[^'\\])+'))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(configJs)) !== null) {
    entries.push({
      id: m[1],
      label: m[2],
      preference: m[3],
      thinkingPreference: m[4] && m[4] !== "null" ? m[4].slice(1, -1) : null,
      description: null
    });
  }
  return entries;
}

export function parseAjaxObject(html: string): AjaxObject | null {
  const m = /ajax_object\s*=\s*(\{[^}]*\})/.exec(html);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[1].replace(/\\(["\\/])/g, "$1"));
    if (obj && typeof obj.ajax_url === "string" && typeof obj.nonce === "string") {
      return { ajaxUrl: obj.ajax_url, nonce: obj.nonce };
    }
  } catch {
    /* fallthrough */
  }
  return null;
}

export function extractThemeConfigUrl(html: string, base: string): string | null {
  const m = /(?:src|href)="([^"]*ai-chat\/veo-chat-config\.js[^"]*)"/.exec(html);
  if (!m) return null;
  return new URL(m[1], base).toString();
}

export interface VoiceEntry {
  ShortName: string;
  DisplayName: string;
  Gender: string;
  Locale: string;
  LocaleName: string;
}

/** Parses the upstream TTS page's embedded voice catalog (freeVoicesRaw = [...]). */
export function parseVoices(html: string): VoiceEntry[] {
  const start = html.indexOf("freeVoicesRaw");
  if (start === -1) return [];
  const open = html.indexOf("[", start);
  if (open === -1) return [];
  // Find the matching closing bracket.
  let depth = 0;
  let end = -1;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return [];
  const raw = html.slice(open, end + 1);
  // The array literal uses unquoted keys; normalise to strict JSON.
  const normalized = raw
    .replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":')
    .replace(/,\s*([\]])/g, "$1")
    .replace(/'/g, '"');
  try {
    const parsed = JSON.parse(normalized);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v: any) => v && typeof v.ShortName === "string" && typeof v.DisplayName === "string")
      .map((v: any) => ({
        ShortName: v.ShortName,
        DisplayName: v.DisplayName,
        Gender: String(v.Gender ?? ""),
        Locale: String(v.Locale ?? ""),
        LocaleName: String(v.LocaleName ?? "")
      }));
  } catch {
    return [];
  }
}

// ── discovery service (cached in DB + memory) ────────────────────────

export class DiscoveryService {
  private surface: DiscoveredSurface | null = null;
  private refreshPromise: Promise<DiscoveredSurface> | null = null;

  constructor(
    public readonly base: string,
    private readonly getNonceMaxAgeMs: () => number,
    private readonly cookiesProvider?: () => string | undefined
  ) {}

  async current(): Promise<DiscoveredSurface> {
    if (this.surface) return this.surface;
    return this.refresh();
  }

  /** Re-scrape the upstream. Concurrent callers share one refresh. */
  async refresh(): Promise<DiscoveredSurface> {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.doRefresh().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  private async doRefresh(): Promise<DiscoveredSurface> {
    const headers: Record<string, string> = {};
    const cookies = this.cookiesProvider?.();
    if (cookies) headers.Cookie = cookies;
    const result: DiscoveredSurface = {
      chatConfig: null,
      models: [],
      ajax: null,
      reachable: false,
      ajaxAttempted: false,
      checkedAt: Date.now()
    };
    try {
      const chatPage = await fetchText(`${this.base}/chatgpt/`, 20000, headers);
      if (chatPage.status === 200) {
        result.reachable = true;
        result.chatConfig = parseChatConfig(chatPage.text);
        const cfgUrl = extractThemeConfigUrl(chatPage.text, this.base);
        if (cfgUrl) {
          const cfg = await fetchText(cfgUrl, 20000, headers);
          if (cfg.status === 200) result.models = parseModelRegistry(cfg.text);
        }
      }
    } catch (err) {
      logger.warn({ msg: "chat page discovery failed", err: String(err) });
    }
    try {
      const genPage = await fetchText(`${this.base}/veo-video-generator/`, 20000, headers);
      if (genPage.status === 200) {
        result.reachable = true;
        result.ajaxAttempted = true;
        result.ajax = parseAjaxObject(genPage.text);
      }
    } catch (err) {
      logger.warn({ msg: "generator page discovery failed", err: String(err) });
    }
    this.surface = result;
    if (result.ajax) {
      setSetting("upstream_nonce", result.ajax.nonce);
      setSetting("upstream_ajax_url", result.ajax.ajaxUrl);
      setSetting("upstream_nonce_fetched_at", String(result.checkedAt));
    }
    if (result.chatConfig) {
      setSetting("upstream_chat_proxy_url", result.chatConfig.proxyUrl);
      setSetting("upstream_chat_history_url", result.chatConfig.historyUrl);
    }
    if (result.models.length) this.syncModels(result.models);
    return result;
  }

  private syncModels(entries: ModelRegistryEntry[]): void {
    for (const entry of entries) {
      run(
        `INSERT INTO models (id, source, family, display_name, upstream_preference, capabilities, enabled, verified, note, account_id, updated_at)
         VALUES (?, 'veoaifree', 'chat', ?, ?, ?, 1, 1, ?, NULL, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name = excluded.display_name,
           upstream_preference = excluded.upstream_preference,
           capabilities = excluded.capabilities,
           verified = 1,
           updated_at = excluded.updated_at`,
        entry.id,
        entry.label,
        entry.preference,
        JSON.stringify({
          streaming: true,
          conversationHistory: true,
          thinking: Boolean(entry.thinkingPreference),
          thinkingPreference: entry.thinkingPreference,
          webSearch: true,
          multimodalInput: false,
          toolCalling: false
        }),
        entry.description ?? null,
        Date.now()
      );
    }
    // Chat model ids announced in modelOrder but without a published preference
    // cannot be selected against the upstream protocol; record them as disabled.
    const cfg = this.surface?.chatConfig;
    if (cfg) {
      for (const id of cfg.modelOrder) {
        if (!entries.some((e) => e.id === id)) {
          const existing = get("SELECT id FROM models WHERE id = ?", id);
          if (!existing) {
            run(
              `INSERT INTO models (id, source, family, display_name, upstream_preference, capabilities, enabled, verified, note, account_id, updated_at)
               VALUES (?, 'veoaifree', 'chat', ?, NULL, '{}', 0, 0, 'Advertised upstream, but the site does not publish a model preference key for it. Disabled until a key is discoverable.', NULL, ?)`,
              id,
              id,
              Date.now()
            );
          }
        }
      }
    }
  }

  /** Cached nonce, refreshed when older than the configured max age. */
  async getAjax(): Promise<AjaxObject | null> {
    const fetchedAt = Number(getSetting("upstream_nonce_fetched_at") ?? 0);
    const nonce = getSetting("upstream_nonce");
    const maxAge = this.getNonceMaxAgeMs();
    if (nonce && Date.now() - fetchedAt < maxAge) {
      return { ajaxUrl: getSetting("upstream_ajax_url") ?? `${this.base}/wp-admin/admin-ajax.php`, nonce };
    }
    const surface = await this.refresh();
    return surface.ajax;
  }

  async getChatProxyUrl(): Promise<string | null> {
    const cached = getSetting("upstream_chat_proxy_url");
    if (cached) return cached;
    const surface = await this.refresh();
    return surface.chatConfig?.proxyUrl ?? null;
  }

  /** Advertised model ids that could not be mapped to a preference key. */
  unmappedModelIds(): string[] {
    return all("SELECT id FROM models WHERE enabled = 0 AND verified = 0 AND source = 'veoaifree'").map((r) => r.id);
  }

  /** TTS voice catalog scraped from the upstream TTS page (cached 24h). */
  async getVoices(): Promise<VoiceEntry[]> {
    const fetchedAt = Number(getSetting("tts_voices_fetched_at") ?? 0);
    const cached = getSetting("tts_voices_json");
    if (cached && Date.now() - fetchedAt < 24 * 3600 * 1000) {
      try {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length) return parsed;
      } catch {
        /* re-scrape */
      }
    }
    try {
      const page = await fetchText(`${this.base}/free-ai-text-to-speech/`, 20000, {});
      const voices = page.status === 200 ? parseVoices(page.text) : [];
      if (voices.length) {
        setSetting("tts_voices_json", JSON.stringify(voices));
        setSetting("tts_voices_fetched_at", String(Date.now()));
      }
      return voices;
    } catch (err) {
      logger.warn({ msg: "voice catalog scrape failed", err: String(err) });
      return [];
    }
  }
}

export function newRequestId(): string {
  return uuidv4();
}
