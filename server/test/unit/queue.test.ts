import { describe, expect, it } from "vitest";
import { QueueRegistry, Semaphore, UpstreamError, withRetry } from "../../src/queue";

describe("Semaphore", () => {
  it("limits concurrency and releases FIFO", async () => {
    const sem = new Semaphore(2);
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const run = async (id: number, delayMs: number) => {
      const release = await sem.acquire();
      active++;
      peak = Math.max(peak, active);
      order.push(id);
      await new Promise((r) => setTimeout(r, delayMs));
      active--;
      release();
    };
    await Promise.all([run(1, 20), run(2, 10), run(3, 5), run(4, 5)]);
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4]);
  });

  it("supports abort while waiting", async () => {
    const sem = new Semaphore(1);
    const release = await sem.acquire();
    const controller = new AbortController();
    const pending = sem.acquire(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow(/abort/i);
    release();
  });

  it("supports unlimited mode (limit <= 0 → Infinity)", async () => {
    const sem = new Semaphore(0);
    expect(sem.limit).toBe(Number.POSITIVE_INFINITY);
    const releases = await Promise.all(Array.from({ length: 25 }, () => sem.acquire()));
    expect(sem.inFlight).toBe(25);
    expect(sem.pendingCount()).toBe(0);
    releases.forEach((release) => release());
    expect(sem.inFlight).toBe(0);
    sem.setLimit(0);
    expect(sem.limit).toBe(Number.POSITIVE_INFINITY);
  });

  it("registry updates limits", () => {
    const registry = new QueueRegistry();
    const q = registry.get("chat", 3);
    expect(q.limit).toBe(3);
    const q2 = registry.get("chat", 5);
    expect(q2.limit).toBe(5);
    expect(registry.stats()[0].name).toBe("chat");
  });
});

describe("withRetry", () => {
  it("retries retryable errors and succeeds", async () => {
    let attempts = 0;
    const result = await withRetry(
      async () => {
        attempts++;
        if (attempts < 3) throw new Error("ECONNRESET");
        return "ok";
      },
      { retries: 3, retryOn: (err) => /ECONNRESET/.test(String(err)) }
    );
    expect(result).toBe("ok");
    expect(attempts).toBe(3);
  });

  it("does not retry non-retryable errors", async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts++;
          throw new Error("invalid input");
        },
        { retries: 3, retryOn: () => false }
      )
    ).rejects.toThrow("invalid input");
    expect(attempts).toBe(1);
  });

  it("honors Retry-After hints", async () => {
    let attempts = 0;
    const delays: number[] = [];
    const err = new UpstreamError("rate limited", "rate_limited", 429, true, 1234);
    await withRetry(
      async () => {
        attempts++;
        if (attempts === 1) throw err;
        return "ok";
      },
      {
        retries: 2,
        retryOn: () => true,
        retryDelayMs: (e) => (e instanceof UpstreamError ? e.retryAfterMs ?? null : null),
        onRetry: (_e, _a, delay) => delays.push(delay)
      }
    );
    expect(delays).toEqual([1234]);
  });

  it("stops when signal aborts", async () => {
    const controller = new AbortController();
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts++;
          if (attempts === 1) {
            controller.abort();
            throw new Error("ECONNRESET");
          }
          return "ok";
        },
        { retries: 3, signal: controller.signal, retryOn: () => true }
      )
    ).rejects.toThrow("ECONNRESET");
    expect(attempts).toBe(1);
  });
});
