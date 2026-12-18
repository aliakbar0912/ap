import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  all,
  get,
  run,
  getSetting,
  setSetting,
  recordUpstreamEvent,
  recordError
} from "../db";
import {
  encryptSecret,
  generateApiKey,
  hashPassword,
  randomToken,
  sha256Hex,
  uuidv4,
  verifyPassword
} from "../crypto";
import { DEFAULT_SETTINGS, SETTING_BOUNDS, type RuntimeSettings } from "../config";
import { getRuntimeSettings as settingsFromDb } from "../settings";
import { ensureStaticModels, modelCounts, syncProviderModels } from "../upstream/catalog";
import { listModels as providerListModels } from "../upstream/openai";
import { testSession } from "../upstream/veofree";
import { jobCounts } from "./videos";
import { accountById } from "./accounts";
import { adminError, getSessionToken } from "./common";
import type { RouteDeps } from "./helpers";

// ── login rate limiting (in-memory) ──────────────────────────────────
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

function loginAllowed(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt < now) return true;
  return entry.count < LOGIN_MAX_ATTEMPTS;
}

function recordLoginFailure(ip: string): void {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count++;
  }
}

// ── admin auth ───────────────────────────────────────────────────────
export function requireAdmin(request: FastifyRequest, reply: FastifyReply): boolean {
  const token = getSessionToken(request);
  if (!token) {
    adminError(reply, 401, "Not authenticated");
    return false;
  }
  const row = get("SELECT id, expires_at FROM sessions WHERE token_hash = ?", sha256Hex(token));
  if (!row || row.expires_at < Date.now()) {
    adminError(reply, 401, "Session expired - please sign in again");
    return false;
  }
  return true;
}

function maskCredentials(kind: string, creds: any): Record<string, unknown> {
  // Never expose secrets to the frontend.
  if (kind === "openai_compatible") {
    return {
      hasApiKey: Boolean(creds?.apiKey),
      apiKeyHint: creds?.apiKey ? `${String(creds.apiKey).slice(0, 6)}…` : null,
      baseUrl: creds?.baseUrl ?? null
    };
  }
  return {
    hasCookies: Boolean(creds?.cookies),
    cookiesHint: creds?.cookies ? `${String(creds.cookies).slice(0, 24)}…` : null
  };
}

export function registerAdminRoutes(app: FastifyInstance, deps: RouteDeps): void {
  // ── public ─────────────────────────────────────────────────────────
  app.get("/admin/api/health", async () => ({ ok: true, service: "veobridge", time: new Date().toISOString() }));

  app.post("/admin/api/login", async (request, reply) => {
    const ip = request.ip ?? "unknown";
    if (!loginAllowed(ip)) {
      return adminError(reply, 429, "Too many login attempts. Try again later.");
    }
    const parsed = z.object({ password: z.string().min(1) }).safeParse(request.body);
    if (!parsed.success) return adminError(reply, 400, "Password required");
    const stored = getSetting("admin_password_hash");
    if (!stored || !verifyPassword(parsed.data.password, stored)) {
      recordLoginFailure(ip);
      recordError(null, "admin", "login_failed", "Failed dashboard login attempt");
      return adminError(reply, 401, "Invalid password");
    }
    const token = randomToken(32);
    const expiresAt = Date.now() + 12 * 3600 * 1000;
    run("INSERT INTO sessions (id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)", uuidv4(), sha256Hex(token), expiresAt, Date.now());
    void reply.header("Set-Cookie", `vb_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200`);
    return { ok: true, expires_at: expiresAt };
  });

  // ── authenticated ──────────────────────────────────────────────────
  app.addHook("preHandler", async (request, reply) => {
    const url = request.url.split("?")[0];
    if (!url.startsWith("/admin/api") || url === "/admin/api/health" || url === "/admin/api/login") return;
    if (!requireAdmin(request, reply)) return reply;
  });

  app.post("/admin/api/logout", async (request, reply) => {
    const token = getSessionToken(request);
    if (token) run("DELETE FROM sessions WHERE token_hash = ?", sha256Hex(token));
    void reply.header("Set-Cookie", "vb_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return { ok: true };
  });

  app.get("/admin/api/me", async () => ({ ok: true, authenticated: true, version: "1.1.0" }));

  app.get("/admin/api/overview", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const requestsToday = get("SELECT COUNT(*) AS n FROM requests WHERE created_at >= ?", startOfToday())?.n ?? 0;
    const errorsToday = get("SELECT COUNT(*) AS n FROM requests WHERE created_at >= ? AND status >= 400", startOfToday())?.n ?? 0;
    const usageToday = get("SELECT COALESCE(SUM(tokens_in),0) AS ti, COALESCE(SUM(tokens_out),0) AS to_ FROM usage_daily WHERE day = ?", day)!;
    const accounts = all("SELECT status, COUNT(*) AS n FROM accounts GROUP BY status");
    const keys = get("SELECT COUNT(*) AS n FROM api_keys WHERE revoked = 0")!.n;
    const nonceAge = Number(getSetting("upstream_nonce_fetched_at") ?? 0);
    return {
      ok: true,
      version: "1.1.0",
      started_at: (app as any).startedAt ? new Date((app as any).startedAt).toISOString() : null,
      uptime_s: (app as any).startedAt ? Math.floor((Date.now() - (app as any).startedAt) / 1000) : 0,
      requests_today: requestsToday,
      errors_today: errorsToday,
      usage_today: { tokens_in: usageToday.ti, tokens_out: usageToday.to_ },
      accounts: {
        total: accounts.reduce((s, r) => s + r.n, 0),
        by_status: Object.fromEntries(accounts.map((r) => [r.status, r.n]))
      },
      api_keys_active: keys,
      models: modelCounts(),
      video_jobs: jobCounts(),
      queues: deps.queues.stats(),
      upstream: {
        nonce_fetched_at: nonceAge ? new Date(nonceAge).toISOString() : null,
        nonce_age_s: nonceAge ? Math.floor((Date.now() - nonceAge) / 1000) : null,
        chat_proxy_configured: Boolean(getSetting("upstream_chat_proxy_url")),
        unmapped_chat_models: all("SELECT id FROM models WHERE enabled = 0 AND verified = 0 AND source = 'veoaifree'").map((r) => r.id)
      }
    };
  });

  app.post("/admin/api/discovery/refresh", async () => {
    const surface = await deps.discovery.refresh();
    await ensureStaticModels(deps.discovery);
    recordUpstreamEvent(null, "info", `Discovery refreshed: ${surface.models.length} chat models, ajax=${surface.ajax ? "yes" : "no"}, reachable=${surface.reachable}`);
    return {
      ok: true,
      reachable: surface.reachable,
      chat_proxy: surface.chatConfig?.proxyUrl ?? null,
      chat_models: surface.models.map((m) => ({ id: m.id, label: m.label, preference: m.preference, thinking: m.thinkingPreference })),
      model_order: surface.chatConfig?.modelOrder ?? [],
      ajax_nonce: surface.ajax ? { url: surface.ajax.ajaxUrl, fetched: true } : null,
      unmapped: deps.discovery.unmappedModelIds()
    };
  });

  // ── models ─────────────────────────────────────────────────────────
  app.get("/admin/api/models", async () => ({ ok: true, data: all("SELECT * FROM models ORDER BY source, family, id") }));

  app.patch("/admin/api/models/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body);
    if (!parsed.success) return adminError(reply, 400, "enabled (boolean) required");
    const row = get("SELECT id, source FROM models WHERE id = ?", id);
    if (!row) return adminError(reply, 404, "Model not found");
    run("UPDATE models SET enabled = ?, updated_at = ? WHERE id = ?", parsed.data.enabled ? 1 : 0, Date.now(), id);
    return { ok: true };
  });

  // ── accounts ───────────────────────────────────────────────────────
  app.get("/admin/api/accounts", async () => {
    const rows = all("SELECT * FROM accounts ORDER BY created_at DESC");
    return {
      ok: true,
      data: rows.map((row) => {
        const acc = accountById(row.id);
        return {
          id: row.id,
          label: row.label,
          kind: row.kind,
          status: row.status,
          last_checked_at: row.last_checked_at,
          last_error: row.last_error,
          disabled: Boolean(row.disabled),
          created_at: row.created_at,
          credentials: maskCredentials(row.kind, acc?.credentials ?? {})
        };
      })
    };
  });

  const accountSchema = z.object({
    label: z.string().min(1).max(100),
    kind: z.enum(["veoaifree", "openai_compatible"]),
    cookies: z.string().max(8000).optional(),
    baseUrl: z.string().max(300).optional(),
    apiKey: z.string().max(400).optional()
  });

  app.post("/admin/api/accounts", async (request, reply) => {
    const parsed = accountSchema.safeParse(request.body);
    if (!parsed.success) return adminError(reply, 400, `Invalid account: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    const { label, kind, cookies, baseUrl, apiKey } = parsed.data;
    if (kind === "openai_compatible" && (!baseUrl || !/^https?:\/\//.test(baseUrl))) {
      return adminError(reply, 400, "openai_compatible accounts require a valid baseUrl");
    }
    const id = uuidv4();
    const credentials: Record<string, string> = {};
    if (cookies) credentials.cookies = cookies.trim();
    if (baseUrl) credentials.baseUrl = baseUrl.trim().replace(/\/+$/, "");
    if (apiKey) credentials.apiKey = apiKey.trim();
    run(
      "INSERT INTO accounts (id, label, kind, credentials_enc, status, created_at) VALUES (?, ?, ?, ?, 'unknown', ?)",
      id,
      label,
      kind,
      encryptSecret(JSON.stringify(credentials)),
      Date.now()
    );
    if (kind === "openai_compatible" && credentials.baseUrl && credentials.apiKey) {
      try {
        const acc = accountById(id)!;
        await syncProviderModels(acc);
      } catch (err) {
        run("UPDATE accounts SET status = 'error', last_error = ? WHERE id = ?", String(err instanceof Error ? err.message : err), id);
        return { ok: true, id, warning: `Account saved, but provider model sync failed: ${err instanceof Error ? err.message : err}` };
      }
    }
    return { ok: true, id };
  });

  app.patch("/admin/api/accounts/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = get("SELECT * FROM accounts WHERE id = ?", id);
    if (!row) return adminError(reply, 404, "Account not found");
    const parsed = z
      .object({
        label: z.string().min(1).max(100).optional(),
        cookies: z.string().max(8000).nullable().optional(),
        baseUrl: z.string().max(300).nullable().optional(),
        apiKey: z.string().max(400).nullable().optional(),
        disabled: z.boolean().optional()
      })
      .safeParse(request.body);
    if (!parsed.success) return adminError(reply, 400, "Invalid update");
    const acc = accountById(id)!;
    if (parsed.data.label !== undefined) run("UPDATE accounts SET label = ? WHERE id = ?", parsed.data.label, id);
    if (parsed.data.cookies !== undefined) acc.credentials.cookies = parsed.data.cookies || undefined;
    if (parsed.data.baseUrl !== undefined) acc.credentials.baseUrl = parsed.data.baseUrl || undefined;
    if (parsed.data.apiKey !== undefined) acc.credentials.apiKey = parsed.data.apiKey || undefined;
    if (parsed.data.cookies !== undefined || parsed.data.baseUrl !== undefined || parsed.data.apiKey !== undefined) {
      run("UPDATE accounts SET credentials_enc = ?, status = 'unknown', last_error = NULL WHERE id = ?", encryptSecret(JSON.stringify(acc.credentials)), id);
    }
    if (parsed.data.disabled !== undefined) {
      run("UPDATE accounts SET disabled = ? WHERE id = ?", parsed.data.disabled ? 1 : 0, id);
      if (row.kind === "openai_compatible") {
        run("UPDATE models SET enabled = ? WHERE account_id = ? AND source = 'openai_compatible'", parsed.data.disabled ? 0 : 1, id);
      }
    }
    return { ok: true };
  });

  app.delete("/admin/api/accounts/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = get("SELECT id FROM accounts WHERE id = ?", id);
    if (!row) return adminError(reply, 404, "Account not found");
    run("DELETE FROM accounts WHERE id = ?", id);
    run("DELETE FROM models WHERE account_id = ?", id);
    return { ok: true };
  });

  app.post("/admin/api/accounts/:id/test", async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = get("SELECT * FROM accounts WHERE id = ?", id);
    if (!row) return adminError(reply, 404, "Account not found");
    const acc = accountById(id)!;
    if (row.kind === "veoaifree") {
      const { veofreeEndpoints } = await import("./accounts");
      const endpoints = await veofreeEndpoints(deps.discovery);
      if (!endpoints) {
        run("UPDATE accounts SET status = 'error', last_error = 'Upstream unreachable', last_checked_at = ? WHERE id = ?", Date.now(), id);
        return { ok: true, status: "error", detail: "Upstream unreachable" };
      }
      const result = await testSession(endpoints, acc.credentials.cookies);
      run("UPDATE accounts SET status = ?, last_checked_at = ?, last_error = ? WHERE id = ?", result.status === "valid" ? "valid" : result.status, Date.now(), result.status === "valid" ? null : result.detail, id);
      recordUpstreamEvent(id, "status", `Session test: ${result.status} - ${result.detail}`);
      return { ok: true, status: result.status, detail: result.detail, logged_in: result.isLoggedIn };
    }
    try {
      const acc2 = accountById(id)!;
      const models = await providerListModels(acc2);
      run("UPDATE accounts SET status = 'valid', last_checked_at = ?, last_error = NULL WHERE id = ?", Date.now(), id);
      await syncProviderModels(acc2);
      return { ok: true, status: "valid", detail: `Provider reachable - ${models.length} models discovered and synced` };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      run("UPDATE accounts SET status = 'error', last_checked_at = ?, last_error = ? WHERE id = ?", Date.now(), message, id);
      return { ok: true, status: "error", detail: message };
    }
  });

  // ── API keys ───────────────────────────────────────────────────────
  app.get("/admin/api/keys", async () => ({
    ok: true,
    data: all("SELECT id, name, prefix, created_at, last_used_at, revoked, requests_count FROM api_keys ORDER BY created_at DESC")
  }));

  app.post("/admin/api/keys", async (request, reply) => {
    const parsed = z.object({ name: z.string().min(1).max(100) }).safeParse(request.body);
    if (!parsed.success) return adminError(reply, 400, "Key name required");
    const { key, prefix, hash } = generateApiKey();
    const id = uuidv4();
    run("INSERT INTO api_keys (id, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?)", id, parsed.data.name, prefix, hash, Date.now());
    // The plaintext key is returned exactly once and never stored.
    void reply;
    return { ok: true, id, name: parsed.data.name, key, prefix, note: "Store this key now - it is shown only once." };
  });

  app.delete("/admin/api/keys/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const row = get("SELECT id FROM api_keys WHERE id = ?", id);
    if (!row) return adminError(reply, 404, "Key not found");
    run("UPDATE api_keys SET revoked = 1 WHERE id = ?", id);
    return { ok: true };
  });

  // ── requests / errors / rate limits / stats ────────────────────────
  app.get("/admin/api/requests", async (request) => {
    const q = request.query as any;
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50)));
    const offset = Math.max(0, Number(q.offset ?? 0));
    const statusFilter = q.status === "errors" ? " AND status >= 400" : "";
    const rows = all(`SELECT r.*, k.name AS key_name FROM requests r LEFT JOIN api_keys k ON k.id = r.api_key_id WHERE 1=1${statusFilter} ORDER BY r.created_at DESC LIMIT ? OFFSET ?`, limit, offset);
    const total = get(`SELECT COUNT(*) AS n FROM requests WHERE 1=1${statusFilter}`)!.n;
    return { ok: true, total, data: rows };
  });

  app.get("/admin/api/errors", async (request) => {
    const q = request.query as any;
    const limit = Math.min(200, Math.max(1, Number(q.limit ?? 50)));
    return { ok: true, data: all("SELECT * FROM errors ORDER BY created_at DESC LIMIT ?", limit) };
  });

  app.get("/admin/api/ratelimits", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const recent = all("SELECT * FROM upstream_events ORDER BY created_at DESC LIMIT 50");
    const daily = all("SELECT kind, COUNT(*) AS n FROM upstream_events WHERE created_at >= ? GROUP BY kind", startOfToday());
    const limitEventsToday = get("SELECT COUNT(*) AS n FROM upstream_events WHERE kind = 'limit' AND created_at >= ?", startOfToday())!.n;
    return {
      ok: true,
      recent,
      today: daily,
      limit_events_today: limitEventsToday,
      queues: deps.queues.stats(),
      video_jobs: jobCounts(),
      usage_today: get("SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(errors),0) AS errors FROM usage_daily WHERE day = ?", day)!
    };
  });

  app.get("/admin/api/stats", async (request) => {
    const q = request.query as any;
    const days = Math.min(90, Math.max(1, Number(q.days ?? 7)));
    const cutoffDay = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const daily = all(
      "SELECT day, SUM(requests) AS requests, SUM(errors) AS errors, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out FROM usage_daily WHERE day >= ? GROUP BY day ORDER BY day",
      cutoffDay
    );
    const byModel = all(
      "SELECT model, SUM(requests) AS requests, SUM(errors) AS errors, SUM(tokens_in) AS tokens_in, SUM(tokens_out) AS tokens_out FROM usage_daily WHERE day >= ? GROUP BY model ORDER BY requests DESC LIMIT 20",
      cutoffDay
    );
    const byEndpoint = all(
      "SELECT endpoint, SUM(requests) AS requests, SUM(errors) AS errors FROM usage_daily WHERE day >= ? GROUP BY endpoint ORDER BY requests DESC",
      cutoffDay
    );
    const byKey = all(
      "SELECT k.name AS key_name, SUM(u.requests) AS requests, SUM(u.errors) AS errors FROM usage_daily u LEFT JOIN api_keys k ON k.id = u.api_key_id WHERE u.day >= ? AND u.api_key_id != '' GROUP BY u.api_key_id ORDER BY u.requests DESC LIMIT 20",
      cutoffDay
    );
    return { ok: true, days, daily, by_model: byModel, by_endpoint: byEndpoint, by_key: byKey };
  });

  // ── settings ───────────────────────────────────────────────────────
  app.get("/admin/api/settings", async () => ({ ok: true, data: settingsFromDb(), upstream_base: getSetting("upstream_base") ?? null }));

  app.put("/admin/api/settings", async (request, reply) => {
    const parsed = z.record(z.string(), z.unknown()).safeParse(request.body);
    if (!parsed.success) return adminError(reply, 400, "Invalid settings payload");
    const merged: any = settingsFromDb();
    for (const [key, value] of Object.entries(parsed.data)) {
      if (!(key in DEFAULT_SETTINGS) || typeof value !== "number" || !Number.isFinite(value)) {
        return adminError(reply, 400, `Invalid setting '${key}'`);
      }
      const [min, max] = SETTING_BOUNDS[key as keyof RuntimeSettings];
      merged[key] = Math.min(max, Math.max(min, value));
    }
    setSetting("runtime_settings", JSON.stringify(merged));
    return { ok: true, data: merged };
  });

  app.post("/admin/api/password", async (request, reply) => {
    const parsed = z.object({ current: z.string().min(1), next: z.string().min(8) }).safeParse(request.body);
    if (!parsed.success) return adminError(reply, 400, "current and next (min 8 chars) required");
    const stored = getSetting("admin_password_hash");
    if (!stored || !verifyPassword(parsed.data.current, stored)) {
      return adminError(reply, 401, "Current password is incorrect");
    }
    setSetting("admin_password_hash", hashPassword(parsed.data.next));
    run("DELETE FROM sessions WHERE 1=1");
    void reply.header("Set-Cookie", "vb_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return { ok: true, note: "Password changed - all sessions revoked" };
  });
}

function startOfToday(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
