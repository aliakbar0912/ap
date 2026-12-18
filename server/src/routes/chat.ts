import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { estimateTokens, uuidv4 } from "../util/ids";
import { QueueRegistry, withRetry, toOpenAIError } from "../queue";
import { UpstreamProtocolError, isRetryableError } from "../upstream/types";
import { buildChatPayload, streamChat, completeChat, type OpenAIMessage, type VeoFreeEndpoints } from "../upstream/veofree";
import { resolveModel } from "../upstream/catalog";
import * as provider from "../upstream/openai";
import { pickVeofreeAccount, accountById, veofreeEndpoints } from "./accounts";
import { requireApiKey, openaiError } from "./common";
import { recordLog, estimatePromptTokens, sseStart, sseWrite, sseDone, type RouteDeps } from "./helpers";

const chatBodySchema = z
  .object({
    model: z.string().min(1),
    messages: z.array(z.object({ role: z.string(), content: z.any() })).min(1),
    stream: z.boolean().optional(),
    stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
    tools: z.array(z.any()).optional(),
    tool_choice: z.any().optional(),
    web_search: z.boolean().optional(),
    temperature: z.number().optional(),
    top_p: z.number().optional(),
    user: z.string().optional()
  })
  .passthrough();

function parseBody(request: FastifyRequest, reply: FastifyReply): z.infer<typeof chatBodySchema> | null {
  const parsed = chatBodySchema.safeParse(request.body);
  if (!parsed.success) {
    openaiError(reply, 400, "invalid_request_error", `Invalid request body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    return null;
  }
  return parsed.data;
}

function now(): number {
  return Math.floor(Date.now() / 1000);
}

export function registerChatRoute(app: FastifyInstance, deps: RouteDeps): void {
  app.post("/v1/chat/completions", async (request, reply) => {
    const started = Date.now();
    request.startedAt = started;
    if (!requireApiKey(request, reply)) return;
    const body = parseBody(request, reply);
    if (!body) return;

    const resolved = resolveModelOrErrorForChat(reply, body.model);
    if (!resolved) return;
    const { row, thinking, modelId } = resolved;

    // ── Authorized OpenAI-compatible provider passthrough ──────────────
    if (row.source === "openai_compatible") {
      return handleProviderChat(app, deps, request, reply, row, body);
    }

    // ── veoaifree chat ─────────────────────────────────────────────────
    if (body.tools || body.tool_choice) {
      recordLog(request, { endpoint: "/v1/chat/completions", model: modelId, status: 400, error: "tools unsupported by upstream" });
      return openaiError(
        reply,
        400,
        "invalid_request_error",
        "Tool calling is not available on veoaifree chat models: the upstream chat interface does not publish a tools/function-calling protocol. Route this request to a model served by an openai_compatible account, or remove `tools`."
      );
    }

    let endpoints = await veofreeEndpoints(deps.discovery);
    if (!endpoints) {
      recordLog(request, { endpoint: "/v1/chat/completions", model: modelId, status: 503, error: "chat surface unavailable" });
      return openaiError(reply, 503, "upstream_unavailable", "The upstream chat interface is not discoverable right now. Refresh discovery in the dashboard (Models → Refresh) and try again.");
    }
    const account = pickVeofreeAccount();
    const cookies = account?.credentials.cookies;
    // Non-null alias so the re-discovery closure keeps a clean type.
    let bound: VeoFreeEndpoints = endpoints;

    const caps = JSON.parse(row.capabilities || "{}");
    const preference = thinking && caps.thinkingPreference ? caps.thinkingPreference : row.upstream_preference;
    const displayName = `${row.display_name}${thinking ? " (Thinking)" : ""}`;
    const messages = body.messages as OpenAIMessage[];
    let payload: Record<string, unknown>;
    try {
      payload = buildChatPayload(messages, { displayName, preference, webSearch: Boolean(body.web_search) });
    } catch (err) {
      const isInvalid = err instanceof UpstreamProtocolError && err.code === "invalid_request";
      recordLog(request, { endpoint: "/v1/chat/completions", model: modelId, status: isInvalid ? 400 : 500, error: String((err as Error).message) });
      if (isInvalid) return openaiError(reply, 400, "invalid_request_error", (err as Error).message);
      throw err;
    }

    const queue = deps.queues.get("chat", deps.settings().chatConcurrency);
    const timeoutMs = deps.settings().requestTimeoutMs;
    const retries = deps.settings().maxRetries;
    const tokensIn = estimatePromptTokens(messages);
    const abortController = new AbortController();
    let clientGone = false;
    request.raw.on("close", () => {
      if (!reply.raw.writableEnded) {
        clientGone = true;
        abortController.abort();
      }
    });

    const runOpts = { payload, cookies, signal: abortController.signal, timeoutMs };
    // Busy/rate-limit/network failures retry; a stale proxy surface (protocol)
    // retries too, after re-running discovery to pick up fresh endpoints.
    const retryable = (err: unknown) =>
      isRetryableError(err) || (err instanceof UpstreamProtocolError && err.code === "protocol");
    const rediscover = async () => {
      await deps.discovery.refresh().catch(() => {});
      const eps = await veofreeEndpoints(deps.discovery);
      if (eps) bound = eps;
    };

    if (body.stream) {
      sseStart(reply);
      const completionId = `chatcmpl-${uuidv4().replace(/-/g, "").slice(0, 24)}`;
      const created = now();
      let textOut = "";
      let errored: unknown = null;
      try {
        const release = await queue.acquire(abortController.signal);
        let releaseCalled = false;
        const releaseOnce = () => {
          if (!releaseCalled) {
            releaseCalled = true;
            release();
          }
        };
        try {
          let iterator = streamChat(bound, runOpts);
          // Retry only until the stream is established (first chunk fetched).
          const firstChunk = await withRetry(async (attempt) => {
            if (attempt > 0) {
              await rediscover();
              iterator = streamChat(bound, runOpts);
            }
            return iterator.next();
          }, { retries: Math.max(1, retries), signal: abortController.signal, retryOn: retryable });

          const writeChunk = (delta: Record<string, unknown>, finish: string | null, extra?: Record<string, unknown>) => {
            sseWrite(reply, {
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: modelId,
              choices: [{ index: 0, delta, finish_reason: finish }],
              ...(extra ?? {})
            });
          };

          writeChunk({ role: "assistant" }, null);
          let next = firstChunk;
          while (!next.done) {
            const chunk = next.value;
            if (chunk.delta) {
              textOut += chunk.delta;
              writeChunk({ content: chunk.delta }, null);
            }
            if (chunk.finished) break;
            next = await iterator.next();
          }
          writeChunk({}, "stop");
          if (body.stream_options?.include_usage) {
            sseWrite(reply, {
              id: completionId,
              object: "chat.completion.chunk",
              created,
              model: modelId,
              choices: [],
              usage: {
                prompt_tokens: tokensIn,
                completion_tokens: estimateTokens(textOut),
                total_tokens: tokensIn + estimateTokens(textOut)
              }
            });
          }
          sseDone(reply);
        } finally {
          releaseOnce();
        }
      } catch (err) {
        errored = err;
        if (!reply.raw.writableEnded) {
          const mapped = toOpenAIError(err);
          try {
            reply.raw.write(`data: ${JSON.stringify(mapped.body)}\n\n`);
            reply.raw.write("data: [DONE]\n\n");
            reply.raw.end();
          } catch {
            /* client gone */
          }
        }
      }
      const cancelled = clientGone;
      recordLog(request, {
        endpoint: "/v1/chat/completions",
        model: modelId,
        status: errored ? (cancelled ? 499 : 502) : 200,
        stream: true,
        tokensIn,
        tokensOut: estimateTokens(textOut),
        error: errored ? String((errored as Error).message ?? errored) : null,
        cancelled
      });
      return reply;
    }

    // ── non-streaming ──────────────────────────────────────────────────
    try {
      const release = await queue.acquire(abortController.signal);
      let releaseCalled = false;
      const releaseOnce = () => {
        if (!releaseCalled) {
          releaseCalled = true;
          release();
        }
      };
      try {
        const { text } = await withRetry(async (attempt) => {
          if (attempt > 0) await rediscover();
          return completeChat(bound, runOpts);
        }, {
          retries: Math.max(1, retries),
          signal: abortController.signal,
          retryOn: retryable
        });
        const tokensOut = estimateTokens(text);
        recordLog(request, { endpoint: "/v1/chat/completions", model: modelId, status: 200, tokensIn, tokensOut });
        return {
          id: `chatcmpl-${uuidv4().replace(/-/g, "").slice(0, 24)}`,
          object: "chat.completion",
          created: now(),
          model: modelId,
          choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }],
          usage: { prompt_tokens: tokensIn, completion_tokens: tokensOut, total_tokens: tokensIn + tokensOut }
        };
      } finally {
        releaseOnce();
      }
    } catch (err) {
      const mapped = toOpenAIError(err);
      recordLog(request, { endpoint: "/v1/chat/completions", model: modelId, status: mapped.status, tokensIn, error: String((err as Error).message ?? err), cancelled: clientGone });
      return mapped.body ? reply.code(mapped.status).send(mapped.body) : reply;
    }
  });
}

function resolveModelOrErrorForChat(reply: FastifyReply, requested: string) {
  const resolved = resolveModel(requested);
  if (!resolved) {
    openaiError(reply, 404, "model_not_found", `Model '${requested}' is not available. GET /v1/models lists the currently discovered models.`);
    return null;
  }
  if (resolved.row.enabled !== 1) {
    const note = resolved.row.note ? ` ${resolved.row.note}` : "";
    openaiError(reply, 400, "model_disabled", `Model '${requested}' is in the catalog but disabled.${note}`);
    return null;
  }
  if (resolved.row.source === "veoaifree" && resolved.row.family !== "chat") {
    openaiError(reply, 400, "invalid_request_error", `Model '${requested}' is a ${resolved.row.family} model; use the dedicated endpoints.`);
    return null;
  }
  if (resolved.row.source === "veoaifree" && resolved.row.verified !== 1) {
    const note = resolved.row.note ? ` ${resolved.row.note}` : "";
    openaiError(reply, 400, "model_unverified", `Model '${requested}' is not verified against the upstream protocol.${note}`);
    return null;
  }
  return { row: resolved.row, thinking: resolved.thinking, modelId: resolved.id };
}

// ── OpenAI-compatible provider chat (full protocol passthrough) ────────

async function handleProviderChat(
  app: FastifyInstance,
  deps: RouteDeps,
  request: FastifyRequest,
  reply: FastifyReply,
  row: any,
  body: any
): Promise<void> {
  const parts = String(row.id).split(":");
  const accountId = parts[1];
  const providerModel = parts.slice(2).join(":");
  const account = accountById(accountId);
  if (!account || account.disabled) {
    openaiError(reply, 400, "model_disabled", "The provider account backing this model is missing or disabled.");
    return;
  }

  const abortController = new AbortController();
  let clientGone = false;
  request.raw.on("close", () => {
    if (!reply.raw.writableEnded) {
      clientGone = true;
      abortController.abort();
    }
  });

  const queue = deps.queues.get("chat", deps.settings().chatConcurrency);
  const timeoutMs = deps.settings().requestTimeoutMs;
  const started = Date.now();
  const upstreamBody: Record<string, unknown> = { ...body, model: providerModel };
  delete (upstreamBody as any).web_search;

  try {
    const release = await queue.acquire(abortController.signal);
    let releaseCalled = false;
    const releaseOnce = () => {
      if (!releaseCalled) {
        releaseCalled = true;
        release();
      }
    };
    try {
      const res = await withRetry(() => provider.chatCompletion(account, upstreamBody, timeoutMs, abortController.signal), {
        retries: deps.settings().maxRetries,
        signal: abortController.signal,
        retryOn: isRetryableError
      });

      if (upstreamBody.stream) {
        sseStart(reply);
        if (res.body) {
          const decoder = new TextDecoder("utf-8");
          let buffer = "";
          let usage: any = null;
          let outText = "";
          for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            buffer += decoder.decode(chunk, { stream: true });
            const parts2 = buffer.split(/\n\n/);
            buffer = parts2.pop() ?? "";
            reply.raw.write(parts2.join("\n\n") + (parts2.length ? "\n\n" : ""));
            for (const evt of parts2) {
              const line = evt.split(/\n/).find((l) => l.startsWith("data:"));
              if (!line) continue;
              const data = line.slice(5).trim();
              if (!data || data === "[DONE]") continue;
              try {
                const json = JSON.parse(data);
                if (json.usage) usage = json.usage;
                const delta = json.choices?.[0]?.delta?.content;
                if (typeof delta === "string") outText += delta;
              } catch {
                /* ignore malformed */
              }
            }
          }
          recordLog(request, {
            endpoint: "/v1/chat/completions",
            model: `provider:${row.id.split(":")[2]}`,
            status: 200,
            stream: true,
            tokensIn: usage?.prompt_tokens ?? null,
            tokensOut: usage?.completion_tokens ?? null,
            cancelled: clientGone
          });
        }
        reply.raw.end();
        return;
      }

      const json: any = await res.json();
      recordLog(request, {
        endpoint: "/v1/chat/completions",
        model: providerModel,
        status: 200,
        tokensIn: json?.usage?.prompt_tokens ?? null,
        tokensOut: json?.usage?.completion_tokens ?? null
      });
      return reply.send(json);
    } finally {
      releaseOnce();
    }
  } catch (err) {
    const mapped = toOpenAIError(err);
    recordLog(request, { endpoint: "/v1/chat/completions", model: providerModel, status: mapped.status, error: String((err as Error).message ?? err), cancelled: clientGone });
    void reply.code(mapped.status).send(mapped.body);
  }
  void app;
  void started;
}
