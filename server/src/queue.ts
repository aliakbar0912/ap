import { shortError, sleep } from "./util/ids";
import { UpstreamProtocolError } from "./upstream/types";

/**
 * Counting semaphore with FIFO ordering and abort support.
 * Used to bound concurrency against upstream endpoints.
 */
export class Semaphore {
  private waiting: Array<{ resolve: (release: () => void) => void; reject: (err: unknown) => void; signal?: AbortSignal; onAbort?: () => void }> = [];
  inFlight = 0;
  limit: number;

  /** limit <= 0 means unlimited concurrency (no gateway-side cap). */
  constructor(limit: number) {
    this.limit = limit <= 0 ? Number.POSITIVE_INFINITY : Math.max(1, limit);
  }

  setLimit(limit: number): void {
    this.limit = limit <= 0 ? Number.POSITIVE_INFINITY : Math.max(1, limit);
    this.pump();
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (this.inFlight < this.limit) {
      this.inFlight++;
      return () => {
        this.inFlight--;
        this.pump();
      };
    }
    return new Promise<() => void>((resolve, reject) => {
      const entry: (typeof this.waiting)[number] = { resolve, reject, signal };
      entry.onAbort = () => {
        const idx = this.waiting.indexOf(entry);
        if (idx >= 0) {
          this.waiting.splice(idx, 1);
          reject(new DOMException("Aborted", "AbortError"));
        }
      };
      this.waiting.push(entry);
      signal?.addEventListener("abort", entry.onAbort, { once: true });
    });
  }

  private pump(): void {
    while (this.waiting.length > 0 && this.inFlight < this.limit) {
      const next = this.waiting.shift()!;
      next.signal?.removeEventListener("abort", next.onAbort!);
      this.inFlight++;
      next.resolve(() => {
        this.inFlight--;
        this.pump();
      });
    }
  }

  pendingCount(): number {
    return this.waiting.length;
  }
}

/** Named semaphore registry for queue/monitoring dashboards. */
export class QueueRegistry {
  private queues = new Map<string, Semaphore>();

  get(name: string, limit: number): Semaphore {
    let q = this.queues.get(name);
    if (!q) {
      q = new Semaphore(limit);
      this.queues.set(name, q);
    } else if (q.limit !== limit) {
      q.setLimit(limit);
    }
    return q;
  }

  stats(): Array<{ name: string; limit: number; inFlight: number; pending: number }> {
    return [...this.queues.entries()].map(([name, q]) => ({
      name,
      limit: q.limit,
      inFlight: q.inFlight,
      pending: q.pendingCount()
    }));
  }
}

export interface RetryOptions {
  retries: number;
  signal?: AbortSignal;
  /** return true when the error is worth retrying (rate limits, transient network failures) */
  retryOn: (err: unknown) => boolean;
  /** extract retry delay hint in ms from the error, if any */
  retryDelayMs?: (err: unknown, attempt: number) => number | null;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
}

export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: RetryOptions): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn(attempt);
    } catch (err) {
      attempt++;
      const retryable = !opts.signal?.aborted && opts.retryOn(err);
      if (attempt > opts.retries || !retryable) throw err;
      const hinted = opts.retryDelayMs?.(err, attempt) ?? null;
      const delay = hinted ?? Math.min(15_000, 1000 * Math.pow(2, attempt - 1));
      opts.onRetry?.(err, attempt, delay);
      await sleep(delay, opts.signal);
    }
  }
}

export class UpstreamError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly httpStatus?: number,
    public readonly retryable = false,
    public readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

export function toOpenAIError(err: unknown): { status: number; body: { error: { message: string; type: string; code: string } } } {
  if (err instanceof UpstreamProtocolError) {
    const status = err.code === "rate_limited" || err.code === "busy" ? 429 : err.code === "invalid_request" ? 400 : err.code === "auth_expired" ? 401 : 502;
    const type = status === 429 ? "rate_limit_exceeded" : status === 400 ? "invalid_request_error" : status === 401 ? "authentication_error" : "api_error";
    return { status, body: { error: { message: err.message, type, code: err.code } } };
  }
  if (err instanceof UpstreamError) {
    const type =
      err.code === "rate_limited"
        ? "rate_limit_exceeded"
        : err.code === "upstream_auth"
          ? "authentication_error"
          : err.code === "invalid_request"
            ? "invalid_request_error"
            : "api_error";
    const status =
      err.code === "rate_limited" || err.code === "busy" ? 429 : err.code === "invalid_request" ? 400 : err.httpStatus && err.httpStatus >= 400 ? err.httpStatus : 502;
    return {
      status,
      body: { error: { message: err.message, type, code: err.code } }
    };
  }
  const message = shortError(err);
  if (/abort/i.test(message)) {
    return { status: 499, body: { error: { message: "Request cancelled", type: "cancelled", code: "request_cancelled" } } };
  }
  return { status: 502, body: { error: { message: `Upstream request failed: ${message}`, type: "api_error", code: "upstream_failure" } } };
}
