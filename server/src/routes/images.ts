import type { FastifyReply } from "fastify";
import { z } from "zod";
import { withRetry, toOpenAIError } from "../queue";
import { UpstreamProtocolError, isRetryableError } from "../upstream/types";
import { generateImages } from "../upstream/veofree";
import type { AjaxObject } from "../upstream/discovery";
import * as provider from "../upstream/openai";
import { pickVeofreeAccount, accountById, veofreeEndpoints } from "./accounts";
import { requireApiKey, openaiError } from "./common";
import { recordLog, resolveModelOrError, imageAspectFromSize, type RouteDeps } from "./helpers";
import type { FastifyInstance } from "fastify";

const imagesSchema = z.object({
  model: z.string().optional().default("nano-banana"),
  prompt: z.string().min(1).max(4000),
  n: z.number().int().min(1).max(4).optional().default(1),
  size: z.string().optional().default("1024x1024"),
  response_format: z.enum(["url", "b64_json"]).optional().default("b64_json"),
  user: z.string().optional()
});

export function registerImagesRoute(app: FastifyInstance, deps: RouteDeps): void {
  app.post("/v1/images/generations", async (request, reply) => {
    request.startedAt = Date.now();
    if (!requireApiKey(request, reply)) return;
    const parsed = imagesSchema.safeParse(request.body);
    if (!parsed.success) {
      return openaiError(reply, 400, "invalid_request_error", `Invalid request body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    }
    const body = parsed.data;

    const resolved = resolveModelOrError(reply, body.model);
    if (!resolved) return;
    const row = resolved.row;
    if (row.family !== "image") {
      return openaiError(reply, 400, "invalid_request_error", `Model '${body.model}' is not an image generation model.`);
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
          () => provider.imageGeneration(account, { model: parts.slice(2).join(":"), prompt: body.prompt, n: body.n, size: body.size, response_format: body.response_format }, deps.settings().requestTimeoutMs),
          { retries: deps.settings().maxRetries, retryOn: isRetryableError }
        );
        const json: any = await res.json();
        recordLog(request, { endpoint: "/v1/images/generations", model: body.model, status: 200 });
        return reply.send(json);
      } catch (err) {
        const mapped = toOpenAIError(err);
        recordLog(request, { endpoint: "/v1/images/generations", model: body.model, status: mapped.status, error: String((err as Error).message ?? err) });
        return reply.code(mapped.status).send(mapped.body);
      }
    }

    if (row.id !== "nano-banana") {
      return openaiError(reply, 400, "model_disabled", `Image model '${row.id}' is disabled or unsupported.`);
    }

    const endpoints = await veofreeEndpoints(deps.discovery);
    if (!endpoints) {
      recordLog(request, { endpoint: "/v1/images/generations", model: row.id, status: 503, error: "image surface unavailable" });
      return openaiError(reply, 503, "upstream_unavailable", "The upstream generator surface is not discoverable right now. Refresh discovery in the dashboard and try again.");
    }
    const firstAjax = await deps.discovery.getAjax();
    if (!firstAjax) {
      recordLog(request, { endpoint: "/v1/images/generations", model: row.id, status: 503, error: "nonce unavailable" });
      return openaiError(reply, 503, "upstream_unavailable", "Could not obtain a fresh upstream request token. Refresh discovery in the dashboard and try again.");
    }
    let ajax: AjaxObject = firstAjax;
    const account = pickVeofreeAccount();
    const cookies = account?.credentials.cookies;
    const queue = deps.queues.get("image", deps.settings().imageConcurrency);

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
        let base64List: string[] = [];
        let nonceRetry = 0;
        for (;;) {
          try {
            base64List = await withRetry(
              () =>
                generateImages(endpoints, { prompt: body.prompt, variations: body.n, aspect: imageAspectFromSize(body.size) }, {
                  nonce: ajax.nonce,
                  cookies,
                  timeoutMs: deps.settings().requestTimeoutMs,
                  accountId: account?.id ?? null
                }),
              { retries: deps.settings().maxRetries, retryOn: isRetryableError }
            );
            break;
          } catch (err) {
            // Stale request token → re-discover the nonce once and retry.
            if (err instanceof UpstreamProtocolError && err.code === "protocol" && nonceRetry === 0) {
              nonceRetry++;
              await deps.discovery.refresh().catch(() => {});
              const fresh = await deps.discovery.getAjax();
              if (!fresh) throw err;
              ajax = fresh;
              continue;
            }
            throw err;
          }
        }
        recordLog(request, { endpoint: "/v1/images/generations", model: row.id, status: 200 });
        return {
          created: Math.floor(Date.now() / 1000),
          data: base64List.map((b64) =>
            body.response_format === "url" ? { url: `data:image/png;base64,${b64}` } : { b64_json: b64 }
          )
        };
      } finally {
        releaseOnce();
      }
    } catch (err) {
      const mapped = toOpenAIError(err);
      recordLog(request, { endpoint: "/v1/images/generations", model: row.id, status: mapped.status, error: String((err as Error).message ?? err) });
      if (err instanceof UpstreamProtocolError && err.code === "protocol") {
        void deps.discovery.refresh();
      }
      return reply.code(mapped.status).send(mapped.body);
    }
  });
}
