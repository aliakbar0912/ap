import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { uuidv4 } from "./util/ids";

let db: DatabaseSync;

export type Row = Record<string, any>;

const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('veoaifree','openai_compatible')),
    credentials_enc TEXT,
    status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown','valid','expired','error','disabled')),
    last_checked_at INTEGER,
    last_error TEXT,
    created_at INTEGER NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    revoked INTEGER NOT NULL DEFAULT 0,
    requests_count INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS models (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    family TEXT NOT NULL,
    display_name TEXT NOT NULL,
    upstream_preference TEXT,
    capabilities TEXT NOT NULL DEFAULT '{}',
    enabled INTEGER NOT NULL DEFAULT 1,
    verified INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    account_id TEXT,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS requests (
    id TEXT PRIMARY KEY,
    api_key_id TEXT,
    endpoint TEXT NOT NULL,
    method TEXT NOT NULL,
    model TEXT,
    status INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    stream INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER,
    tokens_out INTEGER,
    error TEXT,
    cancelled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_requests_created ON requests (created_at DESC);
  CREATE TABLE IF NOT EXISTS errors (
    id TEXT PRIMARY KEY,
    request_id TEXT,
    scope TEXT NOT NULL,
    code TEXT NOT NULL,
    message TEXT NOT NULL,
    detail TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_errors_created ON errors (created_at DESC);
  CREATE TABLE IF NOT EXISTS upstream_events (
    id TEXT PRIMARY KEY,
    account_id TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('limit','error','status','info')),
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_upstream_events_created ON upstream_events (created_at DESC);
  CREATE TABLE IF NOT EXISTS video_jobs (
    id TEXT PRIMARY KEY,
    api_key_id TEXT,
    account_id TEXT,
    model TEXT NOT NULL,
    prompt TEXT NOT NULL,
    aspect_ratio TEXT NOT NULL,
    quality TEXT NOT NULL,
    variations INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','submitting','processing','succeeded','failed','cancelled')),
    upstream_handle TEXT,
    progress_note TEXT,
    result_url TEXT,
    error TEXT,
    last_polled_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    completed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_video_jobs_created ON video_jobs (created_at DESC);
  CREATE TABLE IF NOT EXISTS usage_daily (
    day TEXT NOT NULL,
    api_key_id TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    endpoint TEXT NOT NULL DEFAULT '',
    requests INTEGER NOT NULL DEFAULT 0,
    errors INTEGER NOT NULL DEFAULT 0,
    tokens_in INTEGER NOT NULL DEFAULT 0,
    tokens_out INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, api_key_id, model, endpoint)
  );
  `
];

export function openDb(dataDir: string): DatabaseSync {
  const file = path.join(dataDir, "veobridge.db");
  db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  for (const migration of MIGRATIONS) {
    db.exec(migration);
  }
  return db;
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error("Database not opened");
  return db;
}

export function run(sql: string, ...params: any[]): void {
  db.prepare(sql).run(...params);
}

export function get(sql: string, ...params: any[]): Row | undefined {
  return db.prepare(sql).get(...params) as Row | undefined;
}

export function all(sql: string, ...params: any[]): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

// ── settings ─────────────────────────────────────────────────────────
export function getSetting(key: string): string | undefined {
  const row = get("SELECT value FROM settings WHERE key = ?", key);
  return row ? row.value : undefined;
}

export function setSetting(key: string, value: string): void {
  run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value
  );
}

// ── logging helpers ──────────────────────────────────────────────────
export function recordError(requestId: string | null, scope: string, code: string, message: string, detail?: string): void {
  run(
    "INSERT INTO errors (id, request_id, scope, code, message, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    uuidv4(),
    requestId,
    scope,
    code,
    message.slice(0, 2000),
    detail ? detail.slice(0, 4000) : null,
    Date.now()
  );
}

export function recordUpstreamEvent(accountId: string | null, kind: "limit" | "error" | "status" | "info", message: string): void {
  run(
    "INSERT INTO upstream_events (id, account_id, kind, message, created_at) VALUES (?, ?, ?, ?, ?)",
    uuidv4(),
    accountId,
    kind,
    message.slice(0, 1000),
    Date.now()
  );
}

export function recordRequest(entry: {
  id: string;
  apiKeyId: string | null;
  endpoint: string;
  method: string;
  model?: string | null;
  status: number;
  durationMs: number;
  stream?: boolean;
  tokensIn?: number | null;
  tokensOut?: number | null;
  error?: string | null;
  cancelled?: boolean;
}): void {
  run(
    `INSERT INTO requests (id, api_key_id, endpoint, method, model, status, duration_ms, stream, tokens_in, tokens_out, error, cancelled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    entry.id,
    entry.apiKeyId,
    entry.endpoint,
    entry.method,
    entry.model ?? null,
    entry.status,
    entry.durationMs,
    entry.stream ? 1 : 0,
    entry.tokensIn ?? null,
    entry.tokensOut ?? null,
    entry.error ?? null,
    entry.cancelled ? 1 : 0,
    Date.now()
  );
  recordUsage({
    apiKeyId: entry.apiKeyId,
    model: entry.model ?? "",
    endpoint: entry.endpoint,
    requests: 1,
    errors: entry.status >= 400 ? 1 : 0,
    tokensIn: entry.tokensIn ?? 0,
    tokensOut: entry.tokensOut ?? 0
  });
  if (entry.apiKeyId) {
    run("UPDATE api_keys SET requests_count = requests_count + 1, last_used_at = ? WHERE id = ?", Date.now(), entry.apiKeyId);
  }
}

export function recordUsage(entry: {
  apiKeyId: string | null;
  model: string;
  endpoint: string;
  requests: number;
  errors: number;
  tokensIn: number;
  tokensOut: number;
}): void {
  const day = new Date().toISOString().slice(0, 10);
  run(
    `INSERT INTO usage_daily (day, api_key_id, model, endpoint, requests, errors, tokens_in, tokens_out)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(day, api_key_id, model, endpoint) DO UPDATE SET
       requests = requests + excluded.requests,
       errors = errors + excluded.errors,
       tokens_in = tokens_in + excluded.tokens_in,
       tokens_out = tokens_out + excluded.tokens_out`,
    day,
    entry.apiKeyId ?? "",
    entry.model ?? "",
    entry.endpoint ?? "",
    entry.requests,
    entry.errors,
    entry.tokensIn,
    entry.tokensOut
  );
}

export function pruneOldData(retentionDays: number): void {
  const cutoff = Date.now() - retentionDays * 24 * 3600 * 1000;
  run("DELETE FROM requests WHERE created_at < ?", cutoff);
  run("DELETE FROM errors WHERE created_at < ?", cutoff);
  run("DELETE FROM upstream_events WHERE created_at < ?", cutoff);
  run("DELETE FROM sessions WHERE expires_at < ?", Date.now());
  const dayCutoff = new Date(cutoff).toISOString().slice(0, 10);
  run("DELETE FROM usage_daily WHERE day < ?", dayCutoff);
}
