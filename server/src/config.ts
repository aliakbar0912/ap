import fs from "node:fs";
import path from "node:path";

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  /** 32-byte hex key for AES-256-GCM credential encryption */
  encryptionKeyHex: string;
  /** Admin dashboard password (only set on first boot) */
  adminPassword?: string;
  corsOrigin?: string;
  logLevel: string;
  upstreamBase: string;
}

function env(name: string): string | undefined {
  const v = process.env[name];
  return v !== undefined && v !== "" ? v : undefined;
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(env("VEOBRIDGE_DATA_DIR") ?? "./data");
  fs.mkdirSync(dataDir, { recursive: true });

  let encryptionKeyHex = env("VEOBRIDGE_ENCRYPTION_KEY") ?? "";
  const keyFile = path.join(dataDir, "encryption.key");
  if (!encryptionKeyHex) {
    if (fs.existsSync(keyFile)) {
      encryptionKeyHex = fs.readFileSync(keyFile, "utf8").trim();
    } else {
      encryptionKeyHex = require("node:crypto").randomBytes(32).toString("hex");
      fs.writeFileSync(keyFile, encryptionKeyHex, { mode: 0o600 });
      try {
        fs.chmodSync(keyFile, 0o600);
      } catch {
        /* windows: best effort */
      }
    }
  }

  return {
    port: Number(env("VEOBRIDGE_PORT") ?? 8080),
    host: env("VEOBRIDGE_HOST") ?? "0.0.0.0",
    dataDir,
    encryptionKeyHex,
    adminPassword: env("VEOBRIDGE_ADMIN_PASSWORD"),
    corsOrigin: env("VEOBRIDGE_CORS_ORIGIN"),
    logLevel: env("VEOBRIDGE_LOG_LEVEL") ?? "info",
    upstreamBase: (env("VEOBRIDGE_UPSTREAM_BASE") ?? "https://veoaifree.com").replace(/\/+$/, "")
  };
}

export interface RuntimeSettings {
  chatConcurrency: number;
  imageConcurrency: number;
  videoConcurrency: number;
  ttsConcurrency: number;
  requestTimeoutMs: number;
  videoPollIntervalMs: number;
  maxRetries: number;
  logRetentionDays: number;
  /** minutes after which the scraped admin-ajax nonce is refreshed */
  nonceRefreshMinutes: number;
}

export const DEFAULT_SETTINGS: RuntimeSettings = {
  chatConcurrency: 10,
  imageConcurrency: 5,
  videoConcurrency: 2,
  ttsConcurrency: 10,
  requestTimeoutMs: 120_000,
  videoPollIntervalMs: 5_000,
  maxRetries: 4,
  logRetentionDays: 14,
  nonceRefreshMinutes: 10
};

export const SETTING_BOUNDS: Record<keyof RuntimeSettings, [number, number]> = {
  // concurrency: 0 = unlimited (no gateway-side cap at all)
  chatConcurrency: [0, 50],
  imageConcurrency: [0, 50],
  videoConcurrency: [0, 50],
  ttsConcurrency: [0, 50],
  requestTimeoutMs: [10_000, 600_000],
  videoPollIntervalMs: [2_000, 60_000],
  maxRetries: [0, 10],
  logRetentionDays: [1, 365],
  nonceRefreshMinutes: [1, 120]
};
