import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getSetting } from "../db";
import { withRetry, toOpenAIError } from "../queue";
import { isRetryableError } from "../upstream/types";
import { synthesizeSpeech } from "../upstream/veofree";
import * as provider from "../upstream/openai";
import { pickVeofreeAccount, accountById, veofreeEndpoints } from "./accounts";
import { requireApiKey, openaiError } from "./common";
import { recordLog, resolveModelOrError, type RouteDeps } from "./helpers";

const OPENAI_VOICE_MAP: Record<string, string> = {
  alloy: "en-US-AriaNeural",
  echo: "en-US-GuyNeural",
  fable: "en-GB-RyanNeural",
  onyx: "en-US-ChristopherNeural",
  nova: "en-US-JennyNeural",
  shimmer: "en-US-MichelleNeural"
};

export interface VoiceEntry {
  ShortName: string;
  DisplayName: string;
  Gender: string;
  Locale: string;
  LocaleName: string;
}

function cachedVoices(): VoiceEntry[] | null {
  const raw = getSetting("tts_voices_json");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed : null;
  } catch {
    return null;
  }
}

export function resolveVoiceLocally(voices: VoiceEntry[], requested: string): { shortName: string; matchedBy: string } | null {
  const req = (requested ?? "").trim();
  if (!req) return null;
  const exact = voices.find((v) => v.ShortName.toLowerCase() === req.toLowerCase());
  if (exact) return { shortName: exact.ShortName, matchedBy: "shortname" };
  const display = voices.find((v) => v.DisplayName.toLowerCase() === req.toLowerCase());
  if (display) return { shortName: display.ShortName, matchedBy: "display-name" };
  const openai = OPENAI_VOICE_MAP[req.toLowerCase()];
  if (openai) return { shortName: openai, matchedBy: "openai-name-mapping" };
  const short = voices.find((v) => v.ShortName.toLowerCase().includes(req.toLowerCase()));
  if (short) return { shortName: short.ShortName, matchedBy: "shortname-substring" };
  return null;
}

const speechSchema = z.object({
  model: z.string().optional().default("tts"),
  input: z.string().min(1).max(10_000),
  voice: z.string().optional().default("en-US-AriaNeural"),
  response_format: z.string().optional().default("mp3"),
  speed: z.number().optional(),
  pitch: z.number().optional(),
  lang: z.string().optional(),
  emotion: z.string().optional()
});

export function registerAudioRoutes(app: FastifyInstance, deps: RouteDeps): void {
  app.post("/v1/audio/speech", async (request, reply) => {
    request.startedAt = Date.now();
    if (!requireApiKey(request, reply)) return;
    const parsed = speechSchema.safeParse(request.body);
    if (!parsed.success) {
      return openaiError(reply, 400, "invalid_request_error", `Invalid request body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    }
    const body = parsed.data;

    if (body.response_format !== "mp3") {
      return openaiError(
        reply,
        400,
        "invalid_request_error",
        `response_format '${body.response_format}' is not supported: the verified upstream TTS interface returns MP3 audio only. Use response_format: "mp3".`
      );
    }

    const resolved = resolveModelOrError(reply, body.model);
    if (!resolved) return;
    const row = resolved.row;
    if (row.family !== "tts") {
      return openaiError(reply, 400, "invalid_request_error", `Model '${body.model}' is not a text-to-speech model.`);
    }

    // Authorized provider passthrough
    if (row.source === "openai_compatible") {
      const parts = String(row.id).split(":");
      const account = accountById(parts[1]);
      if (!account || account.disabled) {
        return openaiError(reply, 400, "model_disabled", "The provider account backing this model is missing or disabled.");
      }
      try {
        const res = await withRetry(
          () => provider.speech(account, { model: parts.slice(2).join(":"), input: body.input, voice: body.voice, response_format: body.response_format, speed: body.speed ?? 1.0 }, deps.settings().requestTimeoutMs),
          { retries: deps.settings().maxRetries, retryOn: isRetryableError }
        );
        const buf = Buffer.from(await res.arrayBuffer());
        recordLog(request, { endpoint: "/v1/audio/speech", model: body.model, status: 200 });
        return reply.type(res.headers.get("content-type") ?? "audio/mpeg").send(buf);
      } catch (err) {
        const mapped = toOpenAIError(err);
        recordLog(request, { endpoint: "/v1/audio/speech", model: body.model, status: mapped.status, error: String((err as Error).message ?? err) });
        return reply.code(mapped.status).send(mapped.body);
      }
    }

    const endpoints = await veofreeEndpoints(deps.discovery);
    if (!endpoints) {
      recordLog(request, { endpoint: "/v1/audio/speech", model: row.id, status: 503, error: "tts surface unavailable" });
      return openaiError(reply, 503, "upstream_unavailable", "The upstream TTS surface is not discoverable right now.");
    }

    const voices = cachedVoices() ?? (await deps.discovery.getVoices());
    let voice = body.voice;
    if (voices) {
      const match = resolveVoiceLocally(voices, body.voice);
      if (!match) {
        const sample = voices.slice(0, 8).map((v) => v.ShortName).join(", ");
        return openaiError(reply, 400, "invalid_request_error", `Unknown voice '${body.voice}'. Use a neural voice ShortName (e.g. ${sample}...) or a display name. GET /v1/audio/voices lists all voices.`);
      }
      voice = match.shortName;
    } else if (OPENAI_VOICE_MAP[body.voice.toLowerCase()]) {
      voice = OPENAI_VOICE_MAP[body.voice.toLowerCase()];
    }

    const account = pickVeofreeAccount();
    const queue = deps.queues.get("tts", deps.settings().ttsConcurrency);
    try {
      const release = await queue.acquire();
      let releaseCalled = false;
      const releaseOnce = () => {
        if (!releaseCalled) {
          releaseCalled = true;
          release();
        }
      };
      try {
        const result = await withRetry(
          () =>
            synthesizeSpeech(
              endpoints,
              { text: body.input, voice, lang: body.lang ?? voice.split("-").slice(0, 2).join("-") ?? "en-US", pitch: body.pitch ?? 0, speed: body.speed ?? 0, prompt: body.emotion ?? "" },
              { cookies: account?.credentials.cookies, timeoutMs: deps.settings().requestTimeoutMs }
            ),
          { retries: deps.settings().maxRetries, retryOn: isRetryableError }
        );
        recordLog(request, { endpoint: "/v1/audio/speech", model: row.id, status: 200 });
        return reply.type(result.contentType || "audio/mpeg").header("Content-Length", result.audio.length).send(result.audio);
      } finally {
        releaseOnce();
      }
    } catch (err) {
      const mapped = toOpenAIError(err);
      recordLog(request, { endpoint: "/v1/audio/speech", model: row.id, status: mapped.status, error: String((err as Error).message ?? err) });
      return reply.code(mapped.status).send(mapped.body);
    }
  });

  app.get("/v1/audio/voices", async (request, reply) => {
    if (!requireApiKey(request, reply)) return;
    const voices = cachedVoices() ?? (await deps.discovery.getVoices());
    if (!voices.length) {
      return openaiError(reply, 503, "voices_unavailable", "Voice catalog not scraped yet. It is fetched automatically from the upstream TTS page; refresh discovery and retry.");
    }
    recordLog(request, { endpoint: "/v1/audio/voices", model: "tts", status: 200 });
    return {
      object: "list",
      data: voices.map((v) => ({
        id: v.ShortName,
        name: v.DisplayName,
        gender: v.Gender,
        locale: v.Locale,
        locale_name: v.LocaleName
      }))
    };
  });
}
