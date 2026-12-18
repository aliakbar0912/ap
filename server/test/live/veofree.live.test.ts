import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../../src/index";
import type { AppConfig } from "../../src/config";
import type { FastifyInstance } from "fastify";

/**
 * Authorized live tests against the real upstream.
 * Run with:  VEOBRIDGE_LIVE_TEST=1 npm test -- server/test/live
 *
 * These tests send a small number of real requests to veoaifree.com using the
 * same public interfaces its own website uses (no gates are bypassed). They
 * verify the discovered protocol still matches reality. Disabled by default so
 * routine test runs stay offline.
 */
const LIVE = Boolean(process.env.VEOBRIDGE_LIVE_TEST);

let app: FastifyInstance;
let dataDir: string;
let apiKey = "";

beforeAll(async () => {
  if (!LIVE) return;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "veobridge-live-"));
  const config: AppConfig = {
    port: 0,
    host: "127.0.0.1",
    dataDir,
    encryptionKeyHex: "d".repeat(64),
    adminPassword: "live-test-password",
    corsOrigin: undefined,
    logLevel: "warn",
    upstreamBase: process.env.VEOBRIDGE_UPSTREAM_BASE ?? "https://veoaifree.com"
  };
  app = await buildApp(config);
  await app.ready();
  const login = await app.inject({ method: "POST", url: "/admin/api/login", payload: { password: "live-test-password" } });
  expect(login.statusCode).toBe(200);
  const rawCookie = String((login.headers as any)["set-cookie"] ?? "");
  const token = /vb_session=([a-f0-9]+)/.exec(rawCookie)?.[1];
  if (!token) throw new Error(`Live login failed: ${login.statusCode} ${login.body.slice(0, 200)}`);
  const cookie = `vb_session=${token}`;
  const discovery = await app.inject({ method: "POST", url: "/admin/api/discovery/refresh", headers: { cookie } });
  expect(discovery.statusCode).toBe(200);
  const keyRes = await app.inject({ method: "POST", url: "/admin/api/keys", payload: { name: "live-test" }, headers: { cookie } });
  apiKey = keyRes.json().key;
});

afterAll(async () => {
  await app?.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

describe.skipIf(!LIVE)("live upstream integration", () => {
  it("discovers the real chat model registry and nonce", async () => {
    const res = await app.inject({ method: "POST", url: "/admin/api/discovery/refresh", headers: { cookie: "" } }).catch(() => null);
    void res;
    // models were synced during beforeAll
    const models = await app.inject({ method: "GET", url: "/v1/models", headers: { authorization: `Bearer ${apiKey}` } });
    expect(models.statusCode).toBe(200);
    const ids = models.json().data.map((m: any) => m.id);
    expect(ids).toContain("gpt-sol");
    expect(ids).toContain("tts");
    expect(ids).toContain("veo-video");
  });

  it("completes a tiny chat completion", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "gpt-sol", messages: [{ role: "user", content: "Reply with exactly: OK" }] }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().choices[0].message.content.toUpperCase()).toContain("OK");
  });

  it("streams a tiny chat completion", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "kimi", stream: true, messages: [{ role: "user", content: "Reply with exactly: HI" }] }
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("data: [DONE]");
    expect(res.body.toUpperCase()).toContain("HI");
  });

  it("synthesizes a short speech", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { input: "Bridge check.", voice: "en-US-AriaNeural" }
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("audio");
    expect(res.rawPayload.length).toBeGreaterThan(1000);
  });

  it("lists the real voice catalog", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/audio/voices", headers: { authorization: `Bearer ${apiKey}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.length).toBeGreaterThan(50);
  });

  it("generates one small image (or reports an explicit upstream failure)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/images/generations",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { prompt: "a simple red circle on white background", n: 1, size: "1024x1024" }
    });
    // The bridge never fabricates image data: either it returns valid base64,
    // or it fails with an explicit, honest error (the upstream image backend
    // has been observed returning 404 error pages intermittently).
    expect([200, 429, 502]).toContain(res.statusCode);
    if (res.statusCode === 200) {
      const data = res.json().data;
      expect(Array.isArray(data)).toBe(true);
      expect(data[0].b64_json.length).toBeGreaterThan(500);
    } else {
      expect(res.json().error.message).toBeTruthy();
    }
  });
});
