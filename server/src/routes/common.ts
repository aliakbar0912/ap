import type { FastifyReply, FastifyRequest } from "fastify";
import { get } from "../db";
import { sha256Hex, isValidApiKeyShape } from "../crypto";
import { UpstreamError } from "../queue";

export interface ApiKeyContext {
  id: string;
  name: string;
}

declare module "fastify" {
  interface FastifyRequest {
    apiKeyContext?: ApiKeyContext;
    startedAt?: number;
    requestLogged?: boolean;
  }
}

export function extractApiKey(request: FastifyRequest): string | null {
  const auth = request.headers.authorization;
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    return auth.slice(7).trim();
  }
  const header = request.headers["x-api-key"];
  if (typeof header === "string" && header.trim()) {
    return header.trim();
  }
  return null;
}

/** Authenticates a /v1 request with a VeoBridge API key (Bearer or x-api-key). */
export function requireApiKey(request: FastifyRequest, reply: FastifyReply): ApiKeyContext | null {
  const key = extractApiKey(request);
  if (!key) {
    openaiError(reply, 401, "invalid_api_key", "Missing API key. Pass it as 'Authorization: Bearer sk-veobridge-...' or 'x-api-key'. Create one in the dashboard under API Keys.");
    return null;
  }
  if (!isValidApiKeyShape(key)) {
    openaiError(reply, 401, "invalid_api_key", "Malformed API key.");
    return null;
  }
  const row = get("SELECT id, name, revoked FROM api_keys WHERE key_hash = ?", sha256Hex(key));
  if (!row || row.revoked) {
    openaiError(reply, 401, "invalid_api_key", "Invalid or revoked API key.");
    return null;
  }
  request.apiKeyContext = { id: row.id, name: row.name };
  return request.apiKeyContext;
}

export function getSessionToken(request: FastifyRequest): string | null {
  const cookie = (request.headers.cookie ?? "") as string;
  const match = /(?:^|;\s*)vb_session=([a-f0-9]+)/.exec(cookie);
  return match ? match[1] : null;
}

export function openaiError(reply: FastifyReply, status: number, code: string, message: string, type?: string): void {
  void reply.code(status).send({
    error: {
      message,
      type: type ?? (code === "rate_limited" ? "rate_limit_exceeded" : code.startsWith("invalid") ? "invalid_request_error" : "api_error"),
      code
    }
  });
}

export function adminError(reply: FastifyReply, status: number, message: string): void {
  void reply.code(status).send({ ok: false, error: message });
}

export { UpstreamError };
