import Fastify, { type FastifyInstance } from "fastify";
import path from "node:path";
import fs from "node:fs";
import fastifyCookie from "@fastify/cookie";
import fastifyCors from "@fastify/cors";
import fastifyStatic from "@fastify/static";
import { loadConfig, type AppConfig } from "./config";
import { initEncryption, hashPassword, randomToken } from "./crypto";
import { openDb, getSetting, setSetting, pruneOldData } from "./db";
import { logger } from "./logger";
import { QueueRegistry } from "./queue";
import { DiscoveryService } from "./upstream/discovery";
import { ensureStaticModels } from "./upstream/catalog";
import { getRuntimeSettings } from "./settings";
import { registerAllRoutes, type RouteDeps } from "./routes/openai";
import { uuidv4 } from "./util/ids";

export interface VeoBridgeContext {
  discovery: DiscoveryService;
  queues: QueueRegistry;
  config: AppConfig;
}

function ensureAdminPassword(config: AppConfig): void {
  const existing = getSetting("admin_password_hash");
  if (existing) return;
  let password = config.adminPassword;
  if (!password) {
    password = randomToken(9); // 18 hex characters
    const file = path.join(config.dataDir, "admin_password.txt");
    fs.writeFileSync(file, `VeoBridge admin dashboard password: ${password}\n`, { mode: 0o600 });
    try {
      fs.chmodSync(file, 0o600);
    } catch {
      /* windows best effort */
    }
    logger.warn({ file }, "Generated admin dashboard password - see admin_password.txt in the data directory");
  }
  setSetting("admin_password_hash", hashPassword(password));
}

function findDashboardDir(): string | null {
  const bases = [path.resolve(__dirname, ".."), path.resolve(__dirname, "../.."), path.resolve(__dirname, "../../..")];
  // Prefer the BUILT dashboard (hashed assets) over the dev template, so the
  // compiled server, vitest and production all serve the same files.
  for (const base of bases) {
    const built = path.join(base, "dist", "dashboard");
    if (fs.existsSync(path.join(built, "index.html"))) return built;
  }
  for (const base of bases) {
    const source = path.join(base, "dashboard");
    if (fs.existsSync(path.join(source, "index.html"))) return source;
  }
  return null;
}

export async function buildApp(config: AppConfig): Promise<FastifyInstance> {
  initEncryption(config.encryptionKeyHex);
  openDb(config.dataDir);
  ensureAdminPassword(config);

  const discovery = new DiscoveryService(config.upstreamBase, () => getRuntimeSettings().nonceRefreshMinutes * 60_000);
  const queues = new QueueRegistry();
  const deps: RouteDeps = { discovery, queues, settings: getRuntimeSettings };

  const app = Fastify({
    loggerInstance: logger,
    genReqId: () => uuidv4(),
    bodyLimit: 25 * 1024 * 1024
  }) as unknown as FastifyInstance;

  await app.register(fastifyCookie);
  // CORS is always on (reflecting the request origin by default) so browser
  // tools and coding-agent UIs can call the gateway; API-key auth protects it.
  await app.register(fastifyCors, {
    origin: config.corsOrigin && config.corsOrigin !== "*" ? config.corsOrigin : true,
    credentials: true
  });

  // Tolerant body parsing for coding agents and HTTP tools: an empty body sent
  // with "Content-Type: application/json" must NOT explode with Fastify's
  // FST_ERR_CTP_EMPTY_JSON_BODY ("Body cannot be empty when content-type is
  // set to 'application/json'"). Empty bodies become {} so route validation
  // can answer with a helpful OpenAI-shaped error instead. Sloppy clients
  // (text/plain, missing content-type) are handled too.
  const parseJsonish = (body: unknown): unknown => {
    if (body === undefined || body === null || body === "") return {};
    if (typeof body !== "string") return body;
    try {
      return JSON.parse(body);
    } catch {
      return { _raw: body };
    }
  };
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const parsed = parseJsonish(body);
    if (parsed && typeof parsed === "object" && "_raw" in (parsed as Record<string, unknown>)) {
      const err = new Error("Invalid JSON body") as Error & { statusCode?: number };
      err.statusCode = 400;
      return done(err, undefined);
    }
    done(null, parsed);
  });
  app.addContentTypeParser("text/plain", { parseAs: "string" }, (_req, body, done) => {
    done(null, parseJsonish(body));
  });
  app.addContentTypeParser("*", { parseAs: "string" }, (_req, body, done) => {
    done(null, parseJsonish(body));
  });

  app.get("/health", async () => ({ ok: true, service: "veobridge", version: "1.1.0", time: new Date().toISOString() }));

  const dashboardDir = findDashboardDir();
  if (dashboardDir) {
    // wildcard: true = resolve files from disk per request, so a dashboard
    // rebuild with new hashed bundle names works without restarting the server
    // (with wildcard: false routes are frozen at startup and new assets 404 into the SPA fallback).
    await app.register(fastifyStatic, { root: dashboardDir, wildcard: true });
  }

  app.addHook("onRequest", async (request) => {
    request.startedAt = Date.now();
  });

  registerAllRoutes(app, deps);

  app.setErrorHandler((err, request, reply) => {
    const e = err as any;
    const status = e.validation ? 400 : e.statusCode && e.statusCode >= 400 ? e.statusCode : 500;
    if (status >= 500) {
      logger.error({ err: e.message, url: request.url }, "unhandled server error");
    }
    const message = e.validation ? e.message : status >= 500 ? "Internal server error" : e.message;
    if (request.url.startsWith("/admin/api")) {
      return reply.code(status).send({ ok: false, error: message });
    }
    return reply.code(status).send({
      error: {
        message,
        type: status === 400 ? "invalid_request_error" : status === 404 ? "invalid_request_error" : "api_error",
        code: status === 400 ? "invalid_request_error" : status === 404 ? "not_found" : "internal_error"
      }
    });
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.method === "GET" && !request.url.startsWith("/v1") && !request.url.startsWith("/admin")) {
      if (dashboardDir) {
        return void reply.type("text/html; charset=utf-8").send(fs.readFileSync(path.join(dashboardDir, "index.html")));
      }
    }
    if (request.url.startsWith("/v1")) {
      return reply.code(404).send({ error: { message: `Unknown API route: ${request.url}`, type: "invalid_request_error", code: "not_found" } });
    }
    return reply.code(404).send({ ok: false, error: "Not found" });
  });

  const context: VeoBridgeContext = { discovery, queues, config };
  (app as any).veobridge = context;
  return app;
}

export async function start(): Promise<void> {
  const config = loadConfig();
  const app = await buildApp(config);
  const { discovery } = (app as any).veobridge as VeoBridgeContext;

  // Initial discovery + periodic refresh loop (nonce rotation-safe).
  void ensureStaticModels(discovery)
    .then(() => logger.info("Initial upstream discovery completed"))
    .catch((err) => logger.warn({ err: String(err) }, "Initial upstream discovery failed - will retry in background"));
  void (async () => {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, getRuntimeSettings().nonceRefreshMinutes * 60_000));
      try {
        await ensureStaticModels(discovery);
        logger.debug("Periodic upstream discovery refreshed");
      } catch (err) {
        logger.warn({ err: String(err) }, "Periodic upstream discovery failed");
      }
    }
  })();

  // Daily data retention pruning.
  const pruneTimer = setInterval(() => {
    try {
      pruneOldData(getRuntimeSettings().logRetentionDays);
    } catch {
      /* keep running */
    }
  }, 6 * 3600 * 1000);
  pruneTimer.unref();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "Shutting down");
    try {
      await app.close();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  // Long-running safety net: a stray background error (discovery loop, pruning,
  // an edge in a plugin) must never take the whole gateway down. Fastify already
  // contains per-request errors, so these only fire for non-request paths.
  process.on("unhandledRejection", (reason) => {
    logger.error({ err: String(reason) }, "Unhandled promise rejection - gateway kept running");
  });
  process.on("uncaughtException", (err) => {
    logger.error({ err: String(err?.stack ?? err) }, "Uncaught exception - gateway kept running");
  });

  await app.listen({ port: config.port, host: config.host });
  logger.info({ url: `http://${config.host}:${config.port}`, dataDir: config.dataDir }, "VeoBridge ready");
}

if (require.main === module) {
  start().catch((err) => {
    logger.fatal({ err: String(err) }, "Fatal startup error");
    process.exit(1);
  });
}
