import { recordUpstreamEvent } from "../db";
import { logger } from "../logger";
import { uuidv4 } from "../util/ids";
import { fetchText, parseChatConfig } from "./discovery";
import { UpstreamProtocolError, type ChatChunk, type VideoPollState, type VideoJobInput } from "./types";

/**
 * Adapter for veoaifree.com public frontend interfaces.
 *
 * All four protocols below were verified against the live upstream (2026-12-18)
 * by inspecting the site's own published frontend code (veo-chat-send.js,
 * logic.js, the TTS page script) and by sending the same requests the site's
 * UI sends. Nothing here is invented; unverified capabilities are rejected
 * with explicit errors instead of being guessed.
 *
 * 1. Chat:      POST {proxyUrl}  (SSE, anonymous OK)      – veo-proxy.php
 * 2. TTS:       POST {ttsUrl}    (JSON -> MP3 binary)      – /video/googletts.php
 * 3. Images:    POST {ajaxUrl}   action=veo_video_generator,
 *               actionType=banan-image-generator -> comma-separated base64 PNGs
 * 4. Video:     POST {ajaxUrl}   action=veo_video_generator,
 *               actionType=full-video-generate -> handle, then
 *               actionType=final-video-results polling -> video URL
 */

export const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 VeoBridge/1.0";

export interface VeoFreeEndpoints {
  base: string;
  proxyUrl: string;
  ajaxUrl: string;
  ttsUrl: string;
}

function authHeaders(cookies?: string): Record<string, string> {
  const headers: Record<string, string> = { "User-Agent": UA };
  if (cookies) headers.Cookie = cookies;
  return headers;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  return fetch(url, { ...init, signal: combined });
}

// ── chat payload construction ────────────────────────────────────────

export interface OpenAIMessage {
  role: string;
  content: string | Array<{ type: string; text?: string; image_url?: { url: string } } | any>;
}

function messageText(content: OpenAIMessage["content"]): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part?.type === "text" && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

export function assertNoImageParts(messages: OpenAIMessage[]): void {
  for (const message of messages) {
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part?.type === "image_url" || part?.type === "input_image" || part?.type === "image") {
          throw new UpstreamProtocolError(
            "Model does not support image input: the veoaifree chat interface does not publish an attachments schema. " +
              "Remove image parts or route this request to an openai_compatible account model.",
            "invalid_request"
          );
        }
      }
    }
  }
}

export interface ChatPayloadOptions {
  displayName: string;
  preference: string;
  webSearch: boolean;
  userName?: string;
}

/**
 * Mirrors the upstream frontend's payload exactly (veo-chat-send.js runQuery).
 * System messages have no dedicated upstream slot, so they are folded into the
 * prompt text (documented behaviour).
 */
export function buildChatPayload(messages: OpenAIMessage[], opts: ChatPayloadOptions): Record<string, unknown> {
  assertNoImageParts(messages);
  const normalized = messages.map((m) => ({ role: m.role === "assistant" ? "assistant" : m.role === "system" ? "system" : "user", content: messageText(m.content) }));

  const systemTexts = normalized.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean);
  const nonSystem = normalized.filter((m) => m.role !== "system");
  const lastUserIndex = nonSystem.map((m) => m.role).lastIndexOf("user");
  if (lastUserIndex === -1) {
    throw new UpstreamProtocolError("At least one user message is required", "invalid_request");
  }
  const query = nonSystem[lastUserIndex].content;
  const history = nonSystem.slice(0, lastUserIndex + 1).map((m) => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: m.content
  }));
  const finalQuery = systemTexts.length ? `${systemTexts.join("\n\n")}\n\n${query}` : query;

  return {
    query_str: finalQuery,
    prompt: finalQuery,
    user_name: opts.userName ?? "",
    model: opts.displayName,
    model_preference: opts.preference,
    frontend_uuid: uuidv4(),
    is_related: history.length > 1,
    web_search: opts.webSearch,
    messages: history
  };
}

// ── SSE envelope -> text assembly (mirrors the site's veo-chat-send.js) ──

interface FieldState {
  chunks: Map<number, string>;
  usesChunks: boolean;
  fullText: string;
}

function valueToText(value: any): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value.length > 0 ? value : null;
  if (typeof value.markdown === "string") return value.markdown;
  if (typeof value.answer === "string") return value.answer;
  if (typeof value.text === "string") return value.text;
  return null;
}

export class AnswerAssembler {
  private fields = new Map<string, FieldState>();
  private order: string[] = [];

  private field(key: string): FieldState {
    let fs = this.fields.get(key);
    if (!fs) {
      fs = { chunks: new Map(), usesChunks: false, fullText: "" };
      this.fields.set(key, fs);
      this.order.push(key);
    }
    return fs;
  }

  private fieldText(fs: FieldState): string {
    if (fs.usesChunks) {
      const indices = [...fs.chunks.keys()].sort((a, b) => a - b);
      return indices.map((i) => fs.chunks.get(i) ?? "").join("");
    }
    return fs.fullText;
  }

  /** Apply one upstream SSE envelope; returns true when text changed. */
  update(json: any): boolean {
    if (!json || !Array.isArray(json.blocks)) return false;
    let changed = false;
    for (let i = 0; i < json.blocks.length; i++) {
      const b = json.blocks[i];
      if (b.markdown_block || b.ask_text_block) {
        const key = b.markdown_block ? "markdown_block" : "ask_text_block";
        const txt = valueToText(b.markdown_block ?? b.ask_text_block);
        if (txt !== null) {
          const fs = this.field(key);
          if (!fs.usesChunks && fs.fullText !== txt) {
            fs.fullText = txt;
            changed = true;
          }
        }
        continue;
      }
      if (!b.diff_block || !Array.isArray(b.diff_block.patches)) continue;
      const field = String(b.diff_block.field ?? "");
      if (!/^markdown_block|^ask_text_block/i.test(field)) continue;
      const fs = this.field(field || `field_${i}`);
      for (const p of b.diff_block.patches) {
        if (!p) continue;
        const path = p.path ?? "";
        const chunkMatch = /^\/chunks\/(\d+)$/.exec(path);
        if (chunkMatch && typeof p.value === "string") {
          fs.chunks.set(Number(chunkMatch[1]), p.value);
          fs.usesChunks = true;
          changed = true;
        } else if ((path === "" || path == null) && p.value && Array.isArray(p.value.chunks)) {
          for (let c = 0; c < p.value.chunks.length; c++) fs.chunks.set(c, String(p.value.chunks[c]));
          fs.usesChunks = true;
          changed = true;
        } else {
          const txt = valueToText(p.value);
          if (txt === null) continue;
          if (p.op === "append") fs.fullText = (fs.fullText || "") + txt;
          else fs.fullText = txt;
          changed = true;
        }
      }
    }
    return changed;
  }

  text(): string {
    let out = "";
    for (const key of this.order) out += this.fieldText(this.fields.get(key)!);
    return out;
  }
}

export function parseSseData(buffer: string): Array<{ event: string; data: any | null; raw: string }> {
  const events: Array<{ event: string; data: any | null; raw: string }> = [];
  for (const part of buffer.split(/\n\n|\r\n\r\n/)) {
    if (!part.trim()) continue;
    let event = "message";
    let dataLine = "";
    for (const line of part.split(/\n|\r\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
    }
    let data: any = null;
    if (dataLine && dataLine !== "[DONE]") {
      try {
        data = JSON.parse(dataLine);
      } catch {
        data = null;
      }
    }
    events.push({ event, data, raw: dataLine });
  }
  return events;
}

// ── chat streaming ───────────────────────────────────────────────────

export interface ChatStreamOptions {
  payload: Record<string, unknown>;
  cookies?: string;
  signal?: AbortSignal;
  timeoutMs: number;
}

export async function* streamChat(endpoints: VeoFreeEndpoints, opts: ChatStreamOptions): AsyncGenerator<ChatChunk> {
  const res = await fetchWithTimeout(
    endpoints.proxyUrl,
    {
      method: "POST",
      headers: { ...authHeaders(opts.cookies), "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(opts.payload)
    },
    opts.timeoutMs,
    opts.signal
  );
  if (!res.ok || !res.body) {
    const text = res.body ? await res.text().catch(() => "") : "";
    throw new UpstreamProtocolError(
      `Chat upstream responded HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ""}`,
      res.status === 429 ? "rate_limited" : res.status === 404 || res.status === 410 ? "protocol" : "upstream_error",
      res.headers.get("retry-after") ? Number(res.headers.get("retry-after")) * 1000 : undefined
    );
  }

  const decoder = new TextDecoder("utf-8");
  const assembler = new AnswerAssembler();
  let buffer = "";
  let emittedText = "";
  let displayModel: string | undefined;
  let sawError: string | null = null;

  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split(/\n\n|\r\n\r\n/);
    buffer = parts.pop() ?? "";
    for (const evt of parseSseData(parts.join("\n\n"))) {
      if (evt.event === "end_of_stream") {
        const rest = assembler.text();
        if (rest.length > emittedText.length && rest.startsWith(emittedText)) {
          yield { delta: rest.slice(emittedText.length), finished: false, displayModel };
        } else if (rest !== emittedText) {
          yield { delta: rest, finished: false, displayModel };
        }
        yield { delta: "", finished: true, displayModel };
        return;
      }
      const json = evt.data;
      if (!json) continue;
      if (json.display_model) displayModel = json.display_model;
      if (json.error || json.error_code) {
        sawError = String(json.error_message ?? json.error ?? json.error_code);
        continue;
      }
      const changed = assembler.update(json);
      if (changed) {
        const full = assembler.text();
        if (full.length > emittedText.length && full.startsWith(emittedText)) {
          yield { delta: full.slice(emittedText.length), finished: false, displayModel };
          emittedText = full;
        } else if (full !== emittedText && !emittedText.startsWith(full)) {
          // upstream rewrote earlier content; re-emit the full text so clients can resync
          yield { delta: full, finished: false, displayModel };
          emittedText = full;
        }
      }
    }
  }
  if (sawError) {
    throw new UpstreamProtocolError(`Upstream chat error: ${sawError}`, "upstream_error");
  }
  const rest = assembler.text();
  if (rest.length > emittedText.length && rest.startsWith(emittedText)) {
    yield { delta: rest.slice(emittedText.length), finished: false, displayModel };
  } else if (rest !== emittedText) {
    yield { delta: rest, finished: false, displayModel };
  }
  yield { delta: "", finished: true, displayModel };
}

export async function completeChat(endpoints: VeoFreeEndpoints, opts: ChatStreamOptions): Promise<{ text: string; displayModel?: string }> {
  let text = "";
  let displayModel: string | undefined;
  for await (const chunk of streamChat(endpoints, opts)) {
    if (chunk.delta) text += chunk.delta;
    if (chunk.displayModel) displayModel = chunk.displayModel;
  }
  return { text, displayModel };
}

// ── admin-ajax response classification ───────────────────────────────

export type AdminAjaxOutcome =
  | { kind: "empty" }
  | { kind: "busy"; message: string }
  | { kind: "rate_limited"; message: string }
  | { kind: "error"; message: string }
  | { kind: "data"; data: string };

export function looksLikeHtmlErrorPage(text: string): boolean {
  return /<!DOCTYPE|<html[\s>]|<title>|\bNot Found\b|\bForbidden\b|Apache\//i.test(text.slice(0, 500));
}

export function isPlausibleBase64(s: string): boolean {
  return s.length > 100 && /^[A-Za-z0-9+/=\r\n]+$/.test(s);
}

export function classifyAdminAjax(text: string): AdminAjaxOutcome {
  const t = (text ?? "").trim();
  if (!t) return { kind: "empty" };
  if (looksLikeHtmlErrorPage(t)) {
    if (/404 Not Found/i.test(t) && /Apache/i.test(t)) {
      return {
        kind: "error",
        message:
          'Upstream WAF blocked this request (Apache "404 Not Found" page on POST to admin-ajax): this network/IP is being filtered by the site. Image and video generations need a network the upstream trusts — add your logged-in veoaifree session cookies to an account (Accounts → Connect account), or run the bridge from a normal residential network. Chat models are unaffected (they use a different upstream endpoint).'
      };
    }
    return { kind: "error", message: `Upstream returned an HTML error page (${t.length} bytes) - the requested upstream interface appears temporarily unavailable or blocked from this network` };
  }
  if (/Login to Create/i.test(t)) {
    return { kind: "error", message: `Upstream requires a logged-in session for this action ("${t.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 160)}"). Attach your own veoaifree session cookies to an account in the dashboard (Accounts → Connect account), then retry.` };
  }
  if (/Rate Limit/i.test(t)) return { kind: "rate_limited", message: t };
  if (/In Progress/i.test(t)) return { kind: "busy", message: t };
  if (/Error|failed|retry|Limit/i.test(t)) return { kind: "error", message: t };
  return { kind: "data", data: t };
}

function throwFromClassification(outcome: AdminAjaxOutcome, accountId: string | null): void {
  if (outcome.kind === "rate_limited") {
    recordUpstreamEvent(accountId, "limit", outcome.message);
    throw new UpstreamProtocolError(`Upstream rate limit: ${outcome.message}`, "rate_limited", 30_000);
  }
  if (outcome.kind === "busy") {
    recordUpstreamEvent(accountId, "limit", outcome.message);
    throw new UpstreamProtocolError(`Upstream busy: ${outcome.message}`, "busy", 30_000);
  }
  if (outcome.kind === "error") {
    throw new UpstreamProtocolError(`Upstream error: ${outcome.message}`, "upstream_error");
  }
}

async function postAdminAjax(
  endpoints: VeoFreeEndpoints,
  fields: Record<string, string | number>,
  cookies: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string> {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) body.set(k, String(v));
  const res = await fetchWithTimeout(
    endpoints.ajaxUrl,
    {
      method: "POST",
      headers: { ...authHeaders(cookies), "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString()
    },
    timeoutMs,
    signal
  );
  const text = await res.text();
  if (!res.ok) {
    throw new UpstreamProtocolError(`Admin-ajax responded HTTP ${res.status}: ${text.slice(0, 200)}`, "upstream_error");
  }
  if (res.status === 200 && (text === "-1" || text === "0")) {
    throw new UpstreamProtocolError("Upstream rejected the request (nonce expired or invalid). The bridge will re-discover the nonce on the next attempt.", "protocol");
  }
  return text;
}

// ── images (Nano Banana) ─────────────────────────────────────────────

export async function generateImages(
  endpoints: VeoFreeEndpoints,
  input: { prompt: string; variations: number; aspect: "IMAGE_ASPECT_RATIO_PORTRAIT" | "IMAGE_ASPECT_RATIO_LANDSCAPE" | "IMAGE_ASPECT_RATIO_SQUARE" },
  opts: { nonce: string; cookies?: string; timeoutMs: number; signal?: AbortSignal; accountId?: string | null }
): Promise<string[]> {
  const text = await postAdminAjax(
    endpoints,
    {
      action: "veo_video_generator",
      nonce: opts.nonce,
      promptIMG: input.prompt,
      totalVariationsIMG: input.variations,
      aspectRatioIMG: input.aspect,
      actionType: "banan-image-generator"
    },
    opts.cookies,
    opts.timeoutMs,
    opts.signal
  );
  const outcome = classifyAdminAjax(text);
  throwFromClassification(outcome, opts.accountId ?? null);
  if (outcome.kind !== "data") {
    throw new UpstreamProtocolError("Upstream returned an empty image response", "upstream_error");
  }
  const parts = outcome.data.split(",").map((s: string) => s.trim()).filter(isPlausibleBase64);
  if (!parts.length) {
    throw new UpstreamProtocolError(
      `Upstream response did not contain usable image data: "${outcome.data.slice(0, 120)}"`,
      "upstream_error"
    );
  }
  return parts;
}

// ── video (Veo) ──────────────────────────────────────────────────────

export async function submitVideo(
  endpoints: VeoFreeEndpoints,
  input: VideoJobInput,
  opts: { nonce: string; cookies?: string; timeoutMs: number; signal?: AbortSignal; accountId?: string | null }
): Promise<string> {
  const text = await postAdminAjax(
    endpoints,
    {
      action: "veo_video_generator",
      nonce: opts.nonce,
      prompt: input.prompt,
      totalVariations: input.variations,
      aspectRatio: input.aspectRatio,
      video_quality: input.quality,
      actionType: "full-video-generate"
    },
    opts.cookies,
    opts.timeoutMs,
    opts.signal
  );
  const outcome = classifyAdminAjax(text);
  throwFromClassification(outcome, opts.accountId ?? null);
  if (outcome.kind !== "data") {
    throw new UpstreamProtocolError("Upstream did not accept the video job (empty response)", "upstream_error");
  }
  return outcome.data;
}

export async function pollVideo(
  endpoints: VeoFreeEndpoints,
  job: { handle: string; prompt: string; aspectRatio: string },
  opts: { nonce: string; cookies?: string; timeoutMs: number; signal?: AbortSignal; accountId?: string | null }
): Promise<VideoPollState> {
  const text = await postAdminAjax(
    endpoints,
    {
      action: "veo_video_generator",
      nonce: opts.nonce,
      sceneData: job.handle,
      prompt: job.prompt,
      aspectRatio: job.aspectRatio,
      actionType: "final-video-results"
    },
    opts.cookies,
    opts.timeoutMs,
    opts.signal
  );
  const outcome = classifyAdminAjax(text);
  if (outcome.kind === "rate_limited" || outcome.kind === "error") {
    recordUpstreamEvent(opts.accountId ?? null, "limit", outcome.message);
    return { state: "failed", error: outcome.message };
  }
  if (outcome.kind === "empty") return { state: "processing" };
  if (outcome.kind === "busy") return { state: "processing", note: outcome.message };
  let url = outcome.data;
  if (!/^https?:\/\//i.test(url)) {
    // The upstream only ever returns a URL here when the render is finished.
    return { state: "failed", error: `Upstream returned an unexpected final response: ${url.slice(0, 120)}` };
  }
  // The site's own frontend normalises this path segment before rendering.
  if (url.includes("videos/")) url = url.replace("videos/", "video/");
  return { state: "succeeded", url };
}

// ── TTS ──────────────────────────────────────────────────────────────

export async function synthesizeSpeech(
  endpoints: VeoFreeEndpoints,
  input: { text: string; voice: string; lang: string; pitch: number; speed: number; prompt: string },
  opts: { cookies?: string; timeoutMs: number; signal?: AbortSignal }
): Promise<{ audio: Buffer; contentType: string }> {
  const res = await fetchWithTimeout(
    endpoints.ttsUrl,
    {
      method: "POST",
      headers: { ...authHeaders(opts.cookies), "Content-Type": "application/json" },
      body: JSON.stringify(input)
    },
    opts.timeoutMs,
    opts.signal
  );
  const contentType = res.headers.get("content-type") ?? "";
  if (!res.ok || !contentType.includes("audio")) {
    const text = await res.text().catch(() => "");
    if (/Rate Limit|Limit/i.test(text)) {
      recordUpstreamEvent(null, "limit", text);
      throw new UpstreamProtocolError(`Upstream rate limit: ${text.slice(0, 200)}`, "rate_limited", 30_000);
    }
    throw new UpstreamProtocolError(
      `TTS upstream returned HTTP ${res.status} (${contentType || "unknown type"})${text ? `: ${text.slice(0, 200)}` : ""}`,
      "upstream_error"
    );
  }
  const audio = Buffer.from(await res.arrayBuffer());
  return { audio, contentType: contentType.split(";")[0] };
}

// ── session validation ───────────────────────────────────────────────

export interface SessionCheckResult {
  status: "valid" | "expired" | "error";
  detail: string;
  isLoggedIn: boolean;
}

export async function testSession(endpoints: VeoFreeEndpoints, cookies?: string): Promise<SessionCheckResult> {
  try {
    const res = await fetchText(`${endpoints.base}/chatgpt/`, 20000, cookies ? { Cookie: cookies } : {});
    if (res.status !== 200) {
      return { status: "error", detail: `Upstream returned HTTP ${res.status}`, isLoggedIn: false };
    }
    const cfg = parseChatConfig(res.text);
    if (!cfg) return { status: "error", detail: "Upstream page did not contain the chat configuration block", isLoggedIn: false };
    if (cookies) {
      if (cfg.isLoggedIn) return { status: "valid", detail: "Logged-in session recognised by upstream", isLoggedIn: true };
      return { status: "expired", detail: "Upstream reports the session as logged out - cookies expired or invalid", isLoggedIn: false };
    }
    return { status: "valid", detail: "Anonymous access verified (upstream chat interface reachable)", isLoggedIn: false };
  } catch (err) {
    logger.warn({ msg: "session test failed", err: String(err) });
    return { status: "error", detail: String(err instanceof Error ? err.message : err), isLoggedIn: false };
  }
}
