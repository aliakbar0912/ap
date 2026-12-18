import type { Row } from "../db";

/** Credentials stored per account (encrypted at rest, never sent to the frontend). */
export interface AccountCredentials {
  /** veoaifree: optional cookie string from the user's own logged-in browser session */
  cookies?: string;
  /** openai_compatible: bearer API key for the authorized provider */
  apiKey?: string;
  /** openai_compatible: provider base URL */
  baseUrl?: string;
}

export interface UpstreamAccount {
  id: string;
  label: string;
  kind: "veoaifree" | "openai_compatible";
  credentials: AccountCredentials;
  disabled: boolean;
}

export interface ModelInfo extends Row {
  id: string;
  source: "veoaifree" | "openai_compatible";
  family: "chat" | "image" | "video" | "tts";
  display_name: string;
  upstream_preference: string | null;
  capabilities: string;
  enabled: number;
  verified: number;
  note: string | null;
  account_id: string | null;
}

export interface ChatRequestParams {
  messages: Array<{ role: string; content: any }>;
  modelId: string;
  displayName: string;
  preference: string;
  thinking: boolean;
  webSearch: boolean;
  stream: boolean;
  signal?: AbortSignal;
}

export interface ChatChunk {
  delta: string;
  finished: boolean;
  displayModel?: string;
}

export interface ImageResult {
  base64: string;
  contentType: string;
}

export interface VideoJobInput {
  prompt: string;
  aspectRatio: "VIDEO_ASPECT_RATIO_PORTRAIT" | "VIDEO_ASPECT_RATIO_LANDSCAPE";
  quality: "720p" | "1080p";
  variations: number;
}

export type VideoPollState =
  | { state: "processing"; note?: string }
  | { state: "succeeded"; url: string }
  | { state: "failed"; error: string };

/** Errors that carry upstream semantics for the route layer. */
export class UpstreamProtocolError extends Error {
  constructor(
    message: string,
    public readonly code: "rate_limited" | "busy" | "upstream_error" | "invalid_request" | "auth_expired" | "protocol",
    public readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = "UpstreamProtocolError";
  }
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof UpstreamProtocolError) {
    return err.code === "rate_limited" || err.code === "busy";
  }
  // Network-level failures (fetch TypeError, timeouts) are retryable.
  if (err instanceof Error) {
    return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ECONNREFUSED|network/i.test(err.message);
  }
  return false;
}
