import { UpstreamProtocolError } from "./types";
import type { UpstreamAccount } from "./types";

/**
 * Generic adapter for any OpenAI-compatible provider the user authorizes
 * (base URL + API key). This is the path that provides verified support for
 * multimodal input and tool calling, because it speaks the documented
 * OpenAI protocol end to end.
 */

export function baseUrlOf(account: UpstreamAccount): string {
  const base = account.credentials.baseUrl?.replace(/\/+$/, "");
  if (!base) throw new UpstreamProtocolError("Account is missing a provider base URL", "invalid_request");
  return base;
}

function headers(account: UpstreamAccount): Record<string, string> {
  return {
    Authorization: `Bearer ${account.credentials.apiKey ?? ""}`,
    "Content-Type": "application/json"
  };
}

async function ensureOk(res: Response, what: string): Promise<void> {
  if (res.ok) return;
  const text = await res.text().catch(() => "");
  let message = `${what} responded HTTP ${res.status}`;
  try {
    const parsed = JSON.parse(text);
    if (parsed?.error?.message) message = parsed.error.message;
  } catch {
    if (text) message += `: ${text.slice(0, 300)}`;
  }
  throw new UpstreamProtocolError(
    message,
    res.status === 429 ? "rate_limited" : res.status === 401 || res.status === 403 ? "upstream_error" : "upstream_error",
    res.headers.get("retry-after") ? Number(res.headers.get("retry-after")) * 1000 : undefined
  );
}

export async function listModels(account: UpstreamAccount, timeoutMs = 20000, signal?: AbortSignal): Promise<string[]> {
  const res = await fetch(`${baseUrlOf(account)}/v1/models`, {
    headers: headers(account),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  });
  await ensureOk(res, "Provider model listing");
  const json: any = await res.json();
  if (!Array.isArray(json?.data)) throw new UpstreamProtocolError("Provider returned an unexpected model list", "protocol");
  return json.data.map((m: any) => String(m.id)).filter(Boolean);
}

export async function chatCompletion(account: UpstreamAccount, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(`${baseUrlOf(account)}/v1/chat/completions`, {
    method: "POST",
    headers: headers(account),
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  });
  await ensureOk(res, "Provider chat endpoint");
  return res;
}

export async function imageGeneration(account: UpstreamAccount, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(`${baseUrlOf(account)}/v1/images/generations`, {
    method: "POST",
    headers: headers(account),
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  });
  await ensureOk(res, "Provider images endpoint");
  return res;
}

export async function speech(account: UpstreamAccount, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(`${baseUrlOf(account)}/v1/audio/speech`, {
    method: "POST",
    headers: headers(account),
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs)
  });
  await ensureOk(res, "Provider speech endpoint");
  return res;
}
