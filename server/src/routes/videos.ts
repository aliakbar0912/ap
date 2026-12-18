import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { all, get, run, recordUpstreamEvent } from "../db";
import { sleep, uuidv4, shortError } from "../util/ids";
import { withRetry, toOpenAIError } from "../queue";
import { UpstreamProtocolError, isRetryableError } from "../upstream/types";
import { submitVideo, pollVideo } from "../upstream/veofree";
import { pickVeofreeAccount, veofreeEndpoints } from "./accounts";
import { requireApiKey, openaiError } from "./common";
import { recordLog, resolveModelOrError, videoAspectFromSize, videoQualityFromRequest, type RouteDeps } from "./helpers";

const videosSchema = z.object({
  model: z.string().optional().default("veo-video"),
  prompt: z.string().min(1).max(4000),
  n: z.number().int().min(1).max(4).optional().default(1),
  size: z.string().optional(),
  aspect_ratio: z.string().optional(),
  quality: z.string().optional(),
  seconds: z.number().optional()
});

const controllers = new Map<string, AbortController>();

function jobRow(id: string): any {
  return get("SELECT * FROM video_jobs WHERE id = ?", id);
}

function updateJob(id: string, fields: Record<string, unknown>): void {
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sets = keys.map((k) => `${k} = ?`).join(", ");
  run(`UPDATE video_jobs SET ${sets}, updated_at = ? WHERE id = ?`, ...keys.map((k) => (fields as any)[k]), Date.now(), id);
}

export function jobJson(row: any): Record<string, unknown> {
  return {
    id: row.id,
    object: "video",
    model: row.model,
    status: row.status,
    created_at: Math.floor(row.created_at / 1000),
    updated_at: Math.floor(row.updated_at / 1000),
    completed_at: row.completed_at ? Math.floor(row.completed_at / 1000) : null,
    prompt: row.prompt,
    aspect_ratio: row.aspect_ratio === "VIDEO_ASPECT_RATIO_LANDSCAPE" ? "16:9" : "9:16",
    quality: row.quality,
    variations: row.variations,
    progress: row.progress_note ?? null,
    error: row.error ?? null,
    url: row.result_url ?? null
  };
}

async function getEndpointsAndNonce(deps: RouteDeps) {
  const endpoints = await veofreeEndpoints(deps.discovery);
  if (!endpoints) throw new UpstreamProtocolError("Upstream generator surface unavailable", "protocol");
  const ajax = await deps.discovery.getAjax();
  if (!ajax) throw new UpstreamProtocolError("No upstream request token available", "protocol");
  return { endpoints, ajax };
}

/** Submit + poll lifecycle for one video job (runs in background). */
async function runJob(deps: RouteDeps, jobId: string): Promise<void> {
  const settings = deps.settings();
  try {
    const job = jobRow(jobId);
    if (!job || job.status === "cancelled") return;
    updateJob(jobId, { status: "submitting" });
    const account = pickVeofreeAccount();
    const cookies = account?.credentials.cookies;
    const controller = new AbortController();
    controllers.set(jobId, controller);

    const release = await deps.queues.get("video", settings.videoConcurrency).acquire(controller.signal);
    try {
      let { endpoints, ajax } = await getEndpointsAndNonce(deps);
      const submitInput = { prompt: job.prompt, aspectRatio: job.aspect_ratio, quality: job.quality, variations: job.variations };
      let attempt = 0;
      let handle: string | null = null;
      for (;;) {
        try {
          handle = await withRetry(
            () => submitVideo(endpoints, submitInput, { nonce: ajax.nonce, cookies, timeoutMs: settings.requestTimeoutMs, signal: controller.signal, accountId: account?.id ?? null }),
            { retries: settings.maxRetries, signal: controller.signal, retryOn: isRetryableError }
          );
          break;
        } catch (err) {
          if (err instanceof UpstreamProtocolError && err.code === "protocol" && attempt === 0) {
            attempt++;
            ({ endpoints, ajax } = await getEndpointsAndNonce(deps));
            continue;
          }
          throw err;
        }
      }
      updateJob(jobId, { status: "processing", upstream_handle: handle, last_polled_at: Date.now(), progress_note: "Submitted - waiting for upstream render" });

      for (;;) {
        await sleep(settings.videoPollIntervalMs, controller.signal);
        const current = jobRow(jobId);
        if (!current || current.status === "cancelled") return;
        try {
          ({ endpoints, ajax } = await getEndpointsAndNonce(deps));
          const state = await pollVideo(endpoints, { handle, prompt: job.prompt, aspectRatio: job.aspect_ratio }, { nonce: ajax.nonce, cookies, timeoutMs: 20_000, signal: controller.signal, accountId: account?.id ?? null });
          if (state.state === "succeeded") {
            updateJob(jobId, { status: "succeeded", result_url: state.url, completed_at: Date.now(), progress_note: "Render complete" });
            return;
          }
          if (state.state === "failed") {
            recordUpstreamEvent(account?.id ?? null, "error", state.error);
            updateJob(jobId, { status: "failed", error: state.error, completed_at: Date.now() });
            return;
          }
          updateJob(jobId, { last_polled_at: Date.now(), progress_note: state.note ?? null });
        } catch (err) {
          if (controller.signal.aborted) return;
          if (err instanceof UpstreamProtocolError && err.code === "protocol") {
            await deps.discovery.refresh();
            continue;
          }
          // transient poll errors are tolerated; the job stays processing
          updateJob(jobId, { last_polled_at: Date.now(), progress_note: `Poll error: ${shortError(err)}` });
        }
      }
    } finally {
      release();
      controllers.delete(jobId);
    }
  } catch (err) {
    const aborted = err instanceof Error && /abort/i.test(err.message);
    const job = jobRow(jobId);
    if (!job || job.status === "cancelled") return;
    if (aborted) {
      updateJob(jobId, { status: "cancelled", completed_at: Date.now() });
      return;
    }
    const message = shortError(err);
    recordUpstreamEvent(null, "error", `video job failed: ${message}`);
    updateJob(jobId, { status: "failed", error: message, completed_at: Date.now() });
  }
}

export function registerVideoRoutes(app: FastifyInstance, deps: RouteDeps): void {
  app.post("/v1/videos", async (request, reply) => {
    request.startedAt = Date.now();
    if (!requireApiKey(request, reply)) return;
    const parsed = videosSchema.safeParse(request.body);
    if (!parsed.success) {
      return openaiError(reply, 400, "invalid_request_error", `Invalid request body: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
    }
    const body = parsed.data;

    const resolved = resolveModelOrError(reply, body.model);
    if (!resolved) return;
    const row = resolved.row;
    if (row.family !== "video") {
      return openaiError(reply, 400, "invalid_request_error", `Model '${body.model}' is not a video generation model.`);
    }
    if (row.source !== "veoaifree") {
      return openaiError(reply, 400, "invalid_request_error", "Video generation via provider accounts is not supported by this bridge version.");
    }
    if (row.id === "seedance-video") {
      return openaiError(reply, 400, "model_disabled", `Seedance video generation is disabled. ${row.note ?? ""}`);
    }
    if (row.id !== "veo-video") {
      return openaiError(reply, 400, "model_disabled", `Video model '${row.id}' is disabled or unsupported.`);
    }

    const aspectRatio = videoAspectFromSize(body.size, body.aspect_ratio);
    const quality = videoQualityFromRequest(body.quality);
    const jobId = `vid_${uuidv4().replace(/-/g, "").slice(0, 20)}`;
    const now = Date.now();
    run(
      `INSERT INTO video_jobs (id, api_key_id, account_id, model, prompt, aspect_ratio, quality, variations, status, created_at, updated_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      jobId,
      request.apiKeyContext?.id ?? null,
      row.id,
      body.prompt,
      aspectRatio,
      quality,
      body.n,
      now,
      now
    );
    recordLog(request, { endpoint: "/v1/videos", model: row.id, status: 200 });
    void runJob(deps, jobId); // background lifecycle
    return reply.code(200).send(jobJson(jobRow(jobId)!));
  });

  app.get("/v1/videos", async (request, reply) => {
    if (!requireApiKey(request, reply)) return;
    const rows = all("SELECT * FROM video_jobs ORDER BY created_at DESC LIMIT 100");
    recordLog(request, { endpoint: "/v1/videos", model: null, status: 200 });
    return { object: "list", data: rows.map(jobJson) };
  });

  app.get("/v1/videos/:id", async (request, reply) => {
    if (!requireApiKey(request, reply)) return;
    const { id } = request.params as { id: string };
    let job = jobRow(id);
    if (!job) {
      return openaiError(reply, 404, "not_found", `Video job '${id}' not found.`);
    }
    // Inline poll for stale jobs whose background loop is not running.
    if ((job.status === "processing" || job.status === "submitting") && job.upstream_handle && !controllers.has(id)) {
      const settings = deps.settings();
      const stale = Date.now() - (job.last_polled_at ?? 0) > settings.videoPollIntervalMs;
      if (stale) {
        try {
          const { endpoints, ajax } = await getEndpointsAndNonce(deps);
          const account = pickVeofreeAccount();
          const state = await pollVideo(
            endpoints,
            { handle: job.upstream_handle, prompt: job.prompt, aspectRatio: job.aspect_ratio },
            { nonce: ajax.nonce, cookies: account?.credentials.cookies, timeoutMs: 20_000, accountId: account?.id ?? null }
          );
          if (state.state === "succeeded") updateJob(id, { status: "succeeded", result_url: state.url, completed_at: Date.now(), progress_note: "Render complete" });
          else if (state.state === "failed") updateJob(id, { status: "failed", error: state.error, completed_at: Date.now() });
          else updateJob(id, { last_polled_at: Date.now(), progress_note: state.note ?? null });
          job = jobRow(id);
        } catch {
          /* keep returning the stored state */
        }
      }
    }
    recordLog(request, { endpoint: "/v1/videos/:id", model: job.model, status: 200 });
    return jobJson(job);
  });

  app.delete("/v1/videos/:id", async (request, reply) => {
    if (!requireApiKey(request, reply)) return;
    const { id } = request.params as { id: string };
    const job = jobRow(id);
    if (!job) {
      return openaiError(reply, 404, "not_found", `Video job '${id}' not found.`);
    }
    if (["queued", "submitting", "processing"].includes(job.status)) {
      updateJob(id, { status: "cancelled", completed_at: Date.now() });
      controllers.get(id)?.abort();
      recordLog(request, { endpoint: "/v1/videos/:id", model: job.model, status: 200 });
      return jobJson(jobRow(id)!);
    }
    recordLog(request, { endpoint: "/v1/videos/:id", model: job.model, status: 200 });
    return jobJson(job);
  });
}

export function jobCounts(): Record<string, number> {
  const rows = all("SELECT status, COUNT(*) AS n FROM video_jobs GROUP BY status");
  const out: Record<string, number> = {};
  for (const r of rows) out[r.status] = r.n;
  return out;
}
