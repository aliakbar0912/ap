import pino from "pino";
import { recordError } from "./db";

const SECRET_KEY_NAMES = /(cookie|authorization|api[_-]?key|token|secret|password)/i;

function redact(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value === "string") {
    return value
      .replace(/sk-veobridge-[a-f0-9]{8}[a-f0-9]+/g, "sk-veobridge-***redacted***")
      .replace(/(Cookie|Authorization):\s*[^\s;]+/gi, "$1: ***redacted***");
  }
  if (Array.isArray(value)) return value.map(redact);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_NAMES.test(k) ? "***redacted***" : redact(v);
    }
    return out;
  }
  return value;
}

export const logger = pino({
  level: process.env.VEOBRIDGE_LOG_LEVEL ?? "info",
  redact: {
    paths: ["req.headers.cookie", "req.headers.authorization", "*.cookie", "*.authorization", "credentials", "*.credentials"],
    censor: "***redacted***"
  }
});

/** Structured logging wrapper that also persists errors to the database. */
export function logError(scope: string, code: string, message: string, detail?: unknown, requestId?: string | null): void {
  logger.error({ scope, code, msg: message, detail: redact(detail) });
  try {
    recordError(requestId ?? null, scope, code, message, typeof detail === "string" ? detail : JSON.stringify(redact(detail)));
  } catch {
    /* db may not be open in unit tests */
  }
}

export { redact };
