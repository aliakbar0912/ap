import type { FastifyReply, FastifyRequest } from "fastify";
import { recordRequest } from "../db";
import { estimateTokens, uuidv4 } from "../util/ids";
import { resolveModel } from "../upstream/catalog";
import { openaiError } from "./common";
import type { DiscoveryService } from "../upstream/discovery";
import type { QueueRegistry } from "../queue";
import type { RuntimeSettings } from "../config";

export interface RouteDeps {
  discovery: DiscoveryService;
  queues: QueueRegistry;
  settings: () => RuntimeSettings;
}

export function recordLog(
  request: FastifyRequest,
  data: { endpoint: string; model?: string | null; status: number; stream?: boolean; error?: string | null; cancelled?: boolean; tokensIn?: number | null; tokensOut?: number | null; durationMs?: number }
): void {
  if (request.requestLogged) return;
  request.requestLogged = true;
  const started = request.startedAt ?? Date.now();
  try {
    recordRequest({
      id: (request as any).id ?? uuidv4(),
      apiKeyId: request.apiKeyContext?.id ?? null,
      endpoint: data.endpoint,
      method: request.method,
      model: data.model ?? null,
      status: data.status,
      durationMs: data.durationMs ?? Date.now() - started,
      stream: data.stream,
      tokensIn: data.tokensIn ?? null,
      tokensOut: data.tokensOut ?? null,
      error: data.error ?? null,
      cancelled: data.cancelled
    });
  } catch {
    /* logging must never break the response */
  }
}

export function estimatePromptTokens(messages: Array<{ content: any }>): number {
  let chars = 0;
  for (const m of messages) {
    if (typeof m.content === "string") chars += m.content.length;
    else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part?.type === "text" && typeof part.text === "string") chars += part.text.length;
      }
    }
  }
  return estimateTokens(chars ? chars.toString() : "");
}

/** Resolve the model or send an OpenAI-shaped error. Returns null when replied. */
export function resolveModelOrError(reply: FastifyReply, requested: string) {
  const resolved = resolveModel(requested);
  if (!resolved) {
    openaiError(reply, 404, "model_not_found", `Model '${requested}' is not available. GET /v1/models lists the currently discovered models.`);
    return null;
  }
  if (resolved.row.enabled !== 1) {
    const note = resolved.row.note ? ` (${resolved.row.note})` : "";
    openaiError(reply, 400, "model_disabled", `Model '${requested}' exists in the catalog but is disabled${note}`);
    return null;
  }
  if (resolved.row.source === "veoaifree" && resolved.row.verified !== 1) {
    const note = resolved.row.note ? ` (${resolved.row.note})` : "";
    openaiError(reply, 400, "model_unverified", `Model '${requested}' is not verified against the upstream protocol${note}`);
    return null;
  }
  return resolved;
}

export function sseStart(reply: FastifyReply): void {
  void reply.header("Content-Type", "text/event-stream; charset=utf-8");
  void reply.header("Cache-Control", "no-cache");
  void reply.header("Connection", "keep-alive");
  void reply.header("X-Accel-Buffering", "no");
  void reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
}

export function sseWrite(reply: FastifyReply, payload: unknown): void {
  reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export function sseDone(reply: FastifyReply): void {
  reply.raw.write("data: [DONE]\n\n");
  reply.raw.end();
}

// ── upstream size/aspect mapping ─────────────────────────────────────

export type ImageAspect = "IMAGE_ASPECT_RATIO_PORTRAIT" | "IMAGE_ASPECT_RATIO_LANDSCAPE" | "IMAGE_ASPECT_RATIO_SQUARE";
export type VideoAspect = "VIDEO_ASPECT_RATIO_PORTRAIT" | "VIDEO_ASPECT_RATIO_LANDSCAPE";

export function imageAspectFromSize(size?: string): ImageAspect {
  const s = (size ?? "1024x1024").toLowerCase().trim();
  if (s === "square" || s.includes("1:1")) return "IMAGE_ASPECT_RATIO_SQUARE";
  if (s === "portrait" || s.includes("9:16")) return "IMAGE_ASPECT_RATIO_PORTRAIT";
  if (s === "landscape" || s.includes("16:9")) return "IMAGE_ASPECT_RATIO_LANDSCAPE";
  const m = /^(\d+)x(\d+)$/.exec(s);
  if (m) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w === h) return "IMAGE_ASPECT_RATIO_SQUARE";
    return h > w ? "IMAGE_ASPECT_RATIO_PORTRAIT" : "IMAGE_ASPECT_RATIO_LANDSCAPE";
  }
  return "IMAGE_ASPECT_RATIO_SQUARE";
}

export function videoAspectFromSize(size?: string, aspectRatio?: string): VideoAspect {
  const a = (aspectRatio ?? "").toLowerCase().trim();
  const s = (size ?? "").toLowerCase().trim();
  if (a.includes("9:16") || a.includes("portrait") || s.includes("9:16")) return "VIDEO_ASPECT_RATIO_PORTRAIT";
  if (a.includes("16:9") || a.includes("landscape") || s.includes("16:9")) return "VIDEO_ASPECT_RATIO_LANDSCAPE";
  const m = /^(\d+)x(\d+)$/.exec(s);
  if (m) return Number(m[2]) >= Number(m[1]) ? "VIDEO_ASPECT_RATIO_PORTRAIT" : "VIDEO_ASPECT_RATIO_LANDSCAPE";
  return "VIDEO_ASPECT_RATIO_PORTRAIT";
}

export function videoQualityFromRequest(quality?: string): "720p" | "1080p" {
  const q = (quality ?? "").toLowerCase();
  if (q === "1080p" || q === "hd" || q === "high") return "1080p";
  return "720p";
}
