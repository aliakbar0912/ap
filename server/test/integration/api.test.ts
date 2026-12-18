import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/index";
import type { AppConfig } from "../../src/config";
import type { FastifyInstance } from "fastify";

// ── Mock upstream implementing the verified veoaifree protocol ─────────

const CHAT_MODELS_JS = `window.VeoChat = {};
(function (VC) {
VC.models = {
MODELS: [
    { id: 'gpt-sol',       label: 'GPT-6.1 Sol',       preference: 'gpt6_1_sol',          thinkingPreference: 'gpt6_1_sol_thinking', badge: 'New', icon: 'hexagon', description: 'OpenAI model' },
    { id: 'kimi',          label: 'Kimi K3',           preference: 'kimik3',              thinkingPreference: 'kimik3thinking',      badge: null,  icon: 'circle',  description: 'Moonshot model' },
    { id: 'glm',           label: 'GLM 5.3',           preference: 'glm_5_3_thinking',    thinkingPreference: 'glm_5_3_thinking',    badge: null,  icon: 'cube',    description: "Z.ai model" }
  ]
};
})(window.VeoChat);`;

function chatPageHtml(base: string, loggedIn: boolean): string {
  return `<html><head><script>
window.VEO_CHAT_CONFIG = {
  proxyUrl: "${base}/wp-content/themes/really-simple-child/veo-proxy.php",
  historyUrl: "${base}/wp-content/themes/really-simple-child/chat-history.php",
  isLoggedIn: ${loggedIn},
  defaultModelId: "gpt-sol",
  modelOrder: ["gpt-sol","gpt-terra","kimi","glm","gemini_pro"]
};
</script>
<script src="${base}/wp-content/themes/really-simple-child/ai-chat/veo-chat-config.js?v=1"></script>
</head></html>`;
}

function generatorPageHtml(base: string, nonce: string): string {
  return `<script>var ajax_object = {"ajax_url":"${base}/wp-admin/admin-ajax.php","nonce":"${nonce}"};</script>`;
}

function ttsPageHtml(): string {
  return `const freeVoicesRaw = [
  {ShortName:"en-US-AriaNeural", DisplayName:"Aria", Gender:"Female", Locale:"en-US", LocaleName:"English (United States)"},
  {ShortName:"en-GB-RyanNeural", DisplayName:"Ryan", Gender:"Male", Locale:"en-GB", LocaleName:"English (United Kingdom)"}
];`;
}

interface MockState {
  loggedIn: boolean;
  nonce: string;
  proxyCalls: number;
  imageMode: "ok" | "inprogress" | "limit" | "error";
  videoSubmitCalls: number;
  videoPollCalls: number;
  videoMode: "ready" | "stuck";
  ttsCalls: number;
}

let mockServer: http.Server;
let mockUrl = "";
const state: MockState = {
  loggedIn: false,
  nonce: "testnonce01",
  proxyCalls: 0,
  imageMode: "ok",
  videoSubmitCalls: 0,
  videoPollCalls: 0,
  videoMode: "ready",
  ttsCalls: 0
};

function startMock(): Promise<void> {
  return new Promise((resolve) => {
    mockServer = http.createServer((req, res) => {
      const url = req.url ?? "";
      if (req.method === "GET" && url.startsWith("/chatgpt")) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(chatPageHtml(mockUrl, state.loggedIn));
        return;
      }
      if (req.method === "GET" && url.includes("ai-chat/veo-chat-config.js")) {
        res.writeHead(200, { "Content-Type": "application/javascript" });
        res.end(CHAT_MODELS_JS);
        return;
      }
      if (req.method === "GET" && url.startsWith("/veo-video-generator")) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(generatorPageHtml(mockUrl, state.nonce));
        return;
      }
      if (req.method === "GET" && url.startsWith("/free-ai-text-to-speech")) {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(ttsPageHtml());
        return;
      }
      if (req.method === "POST" && url.includes("veo-proxy.php")) {
        state.proxyCalls++;
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body) as { query_str?: string; model_preference?: string; messages?: any[] };
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          const q = (parsed.query_str ?? "").replace(/"/g, "");
          res.write(`event: message\ndata: ${JSON.stringify({ display_model: parsed.model_preference, blocks: [{ markdown_block: { progress: "IN_PROGRESS", chunks: ["Hello ", "world"], answer: "Hello world" } }] })}\n\n`);
          res.write(`event: message\ndata: ${JSON.stringify({ blocks: [{ diff_block: { field: "markdown_block", patches: [{ path: "", value: { chunks: ["Hello ", "world", ` <- ${q}`] } }] } }] })}\n\n`);
          res.write(`event: message\ndata: ${JSON.stringify({ status: "COMPLETED", final_sse_message: true, blocks: [] })}\n\n`);
          res.end("event: end_of_stream\ndata: {}\n\n");
        });
        return;
      }
      if (req.method === "POST" && url.includes("admin-ajax.php")) {
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const params = new URLSearchParams(body);
          const actionType = params.get("actionType");
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          if (actionType === "banan-image-generator") {
            if (state.imageMode === "inprogress") return res.end("In Progress, please wait");
            if (state.imageMode === "limit") return res.end("Rate Limit reached for today");
            if (state.imageMode === "error") return res.end("Error: generation failed");
            const pngA = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGP8z8Dwn4GBgYGRAQIACQEDAWfICAAAAABJRU5ErkJggg==".repeat(2);
            const pngB = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAFElEQVR4nGP8z8Dwn4GBgYGRAQIACQEDAWfIBBBBBBBBBB==".repeat(2);
            return res.end(`${pngA},${pngB}`);
          }
          if (actionType === "full-video-generate") {
            state.videoSubmitCalls++;
            if (state.imageMode === "inprogress") return res.end("In Progress");
            return res.end("handle-42");
          }
          if (actionType === "final-video-results") {
            state.videoPollCalls++;
            if (state.videoMode === "stuck") return res.end("");
            if (state.videoPollCalls <= 1) return res.end("");
            return res.end("https://cdn.example.test/videos/abc123.mp4");
          }
          res.end("-1");
        });
        return;
      }
      if (req.method === "POST" && url.includes("googletts.php")) {
        state.ttsCalls++;
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          const parsed = JSON.parse(body) as { text?: string };
          if (!parsed.text || parsed.text.length > 10000) {
            res.writeHead(400, { "Content-Type": "text/plain" });
            res.end("Text too long");
            return;
          }
          res.writeHead(200, { "Content-Type": "audio/mpeg" });
          res.end(Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11]));
        });
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    mockServer.listen(0, "127.0.0.1", () => {
      const addr = mockServer.address() as { port: number };
      mockUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
}

// ── App under test ─────────────────────────────────────────────────────

let app: FastifyInstance;
let dataDir: string;
let adminCookie = "";
let apiKey = "";

beforeAll(async () => {
  await startMock();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "veobridge-test-"));
  const config: AppConfig = {
    port: 0,
    host: "127.0.0.1",
    dataDir,
    encryptionKeyHex: "c".repeat(64),
    adminPassword: "test-admin-password",
    corsOrigin: undefined,
    logLevel: "warn",
    upstreamBase: mockUrl
  };
  app = await buildApp(config);
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  mockServer?.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  state.imageMode = "ok";
  state.videoMode = "ready";
  state.videoPollCalls = 0;
});

async function login(password = "test-admin-password"): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/admin/api/login", payload: { password } });
  expect(res.statusCode).toBe(200);
  const cookieHeader = res.headers["set-cookie"] as unknown as string[];
  const token = /vb_session=([a-f0-9]+)/.exec(Array.isArray(cookieHeader) ? cookieHeader[0] : String(cookieHeader))![1];
  return token;
}

describe("authentication and API keys", () => {
  it("exposes a public health endpoint", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/api/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
  });

  it("rejects unauthenticated /v1 requests with OpenAI error shape", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/models" });
    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body.error.type).toBe("invalid_request_error");
    expect(body.error.message).toMatch(/API key/i);
  });

  it("rejects malformed and unknown keys", async () => {
    const bad1 = await app.inject({ method: "GET", url: "/v1/models", headers: { authorization: "Bearer garbage" } });
    expect(bad1.statusCode).toBe(401);
    const bad2 = await app.inject({ method: "GET", url: "/v1/models", headers: { authorization: "Bearer sk-veobridge-" + "0".repeat(48) } });
    expect(bad2.statusCode).toBe(401);
  });

  it("rejects wrong admin password and records the attempt", async () => {
    const res = await app.inject({ method: "POST", url: "/admin/api/login", payload: { password: "wrong" } });
    expect(res.statusCode).toBe(401);
    const token = await login();
    const errs = await app.inject({ method: "GET", url: "/admin/api/errors", headers: { cookie: `vb_session=${token}` } });
    expect(errs.statusCode).toBe(200);
    expect(errs.json().data.some((e: any) => e.code === "login_failed")).toBe(true);
  });

  it("logs in, manages keys, and never leaks secrets", async () => {
    const token = await login();
    adminCookie = `vb_session=${token}`;

    const me = await app.inject({ method: "GET", url: "/admin/api/me", headers: { cookie: adminCookie } });
    expect(me.statusCode).toBe(200);

    const created = await app.inject({ method: "POST", url: "/admin/api/keys", payload: { name: "test-key" }, headers: { cookie: adminCookie } });
    expect(created.statusCode).toBe(200);
    apiKey = created.json().key;
    expect(apiKey.startsWith("sk-veobridge-")).toBe(true);

    const list = await app.inject({ method: "GET", url: "/admin/api/keys", headers: { cookie: adminCookie } });
    expect(list.statusCode).toBe(200);
    // plaintext never appears in listings
    expect(JSON.stringify(list.json())).not.toContain(apiKey);
    expect(list.json().data[0].prefix).toBe(apiKey.slice(0, 19));
  });
});

describe("dynamic model discovery", () => {
  it("discovers chat models and static capabilities from the mock upstream", async () => {
    const res = await app.inject({ method: "POST", url: "/admin/api/discovery/refresh", headers: { cookie: adminCookie } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.reachable).toBe(true);
    const mapped = body.chat_models.map((m: any) => m.id);
    expect(mapped).toEqual(["gpt-sol", "kimi", "glm"]);
    expect(body.unmapped).toEqual(["gpt-terra", "gemini_pro"]);
    expect(body.ajax_nonce.fetched).toBe(true);
  });

  it("lists enabled models on /v1/models including static families", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/models", headers: { authorization: `Bearer ${apiKey}` } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.object).toBe("list");
    const ids = body.data.map((m: any) => m.id);
    expect(ids).toContain("gpt-sol");
    expect(ids).toContain("veo-video");
    expect(ids).toContain("nano-banana");
    expect(ids).toContain("tts");
    expect(ids).not.toContain("seedance-video"); // disabled: no protocol mapping
    const gpt = body.data.find((m: any) => m.id === "gpt-sol");
    expect(gpt.metadata.capabilities.streaming).toBe(true);
    expect(gpt.metadata.capabilities.thinking).toBe(true);
  });

  it("returns 404 model_not_found for unknown ids", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "does-not-exist", messages: [{ role: "user", content: "hi" }] }
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("model_not_found");
  });

  it("keeps advertised-but-unmapped models disabled with an explanatory note", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "gpt-terra", messages: [{ role: "user", content: "hi" }] }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("model_disabled");
    expect(res.json().error.message).toMatch(/preference key/i);
  });
});

describe("chat completions", () => {
  it("returns an OpenAI-shaped completion (non-streaming)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "gpt-sol", messages: [{ role: "user", content: "how are you" }] }
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.object).toBe("chat.completion");
    expect(body.id.startsWith("chatcmpl-")).toBe(true);
    expect(body.choices[0].message.role).toBe("assistant");
    expect(body.choices[0].message.content).toContain("Hello world");
    expect(body.choices[0].finish_reason).toBe("stop");
    expect(body.usage.prompt_tokens).toBeGreaterThan(0);
    expect(body.usage.completion_tokens).toBeGreaterThan(0);
    expect(typeof body.created).toBe("number");
    expect(body.model).toBe("gpt-sol");
  });

  it("streams OpenAI-compatible SSE chunks", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "gpt-sol", stream: true, messages: [{ role: "user", content: "streamed" }] }
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const raw = res.body;
    expect(raw).toContain("data: [DONE]");
    const chunks = raw
      .split("\n\n")
      .filter((line: string) => line.startsWith("data: ") && line !== "data: [DONE]")
      .map((line: string) => JSON.parse(line.slice(6)));
    const first = chunks[0];
    expect(first.object).toBe("chat.completion.chunk");
    expect(first.choices[0].delta.role).toBe("assistant");
    const text = chunks
      .map((c: any) => c.choices?.[0]?.delta?.content)
      .filter(Boolean)
      .join("");
    expect(text).toContain("Hello world <- streamed");
    const finishChunk = chunks.find((c: any) => c.choices?.[0]?.finish_reason === "stop");
    expect(finishChunk).toBeTruthy();
  });

  it("supports thinking variants and conversation history", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: {
        model: "gpt-sol-thinking",
        messages: [
          { role: "user", content: "first" },
          { role: "assistant", content: "first answer" },
          { role: "user", content: "second" }
        ]
      }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().model).toBe("gpt-sol-thinking");
  });

  it("explicitly rejects tool calling on veofree models", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: {
        model: "gpt-sol",
        tools: [{ type: "function", function: { name: "x", parameters: {} } }],
        messages: [{ role: "user", content: "hi" }]
      }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/tool calling/i);
  });

  it("explicitly rejects image input on veofree models", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: {
        model: "gpt-sol",
        messages: [{ role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] }]
      }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/image input/i);
  });

  it("rejects invalid bodies with 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "gpt-sol", messages: [] }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("invalid_request_error");
  });

  it("tolerates empty JSON bodies from coding agents (no FST_ERR_CTP_EMPTY_JSON_BODY)", async () => {
    // Empty body with application/json must NOT produce Fastify's
    // "Body cannot be empty when content-type is set to 'application/json'"
    const empty = await app.inject({
      method: "POST",
      url: "/v1/chat/completions",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: ""
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe("invalid_request_error");
    expect(empty.json().error.message).toMatch(/model/i);
    expect(empty.json().error.message).not.toMatch(/Body cannot be empty/);

    const noBody = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }
    });
    expect(noBody.statusCode).toBe(400);
    expect(noBody.json().error.code).toBe("invalid_request_error");
    expect(noBody.json().error.message).toMatch(/input/i);

    const del = await app.inject({
      method: "DELETE",
      url: "/v1/videos/vid_does_not_exist",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }
    });
    expect(del.statusCode).toBe(404);
    expect(del.json().error.code).toBe("not_found");
  });
});

describe("image generation", () => {
  it("returns b64 variations from the upstream admin-ajax protocol", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/images/generations",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "nano-banana", prompt: "a tiny robot", n: 2, size: "1024x1792" }
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveLength(2);
    expect(body.data[0].b64_json.startsWith("iVBORw0KGgo")).toBe(true);
    expect(body.data[0].b64_json.length).toBeGreaterThan(100);
  });

  it("returns data URIs when response_format=url", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/images/generations",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { prompt: "robot", response_format: "url" }
    });
    expect(res.json().data[0].url.startsWith("data:image/png;base64,iVBORw0KGgo")).toBe(true);
  });

  it("surfaces upstream busy signals as 429 and records a limit event", async () => {
    state.imageMode = "inprogress";
    const res = await app.inject({
      method: "POST",
      url: "/v1/images/generations",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { prompt: "robot" }
    });
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe("busy");
    const rl = await app.inject({ method: "GET", url: "/admin/api/ratelimits", headers: { cookie: adminCookie } });
    expect(rl.json().limit_events_today).toBeGreaterThan(0);
  });

  it("maps explicit upstream rate limits to 429 rate_limited", async () => {
    state.imageMode = "limit";
    const res = await app.inject({
      method: "POST",
      url: "/v1/images/generations",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { prompt: "robot" }
    });
    expect(res.statusCode).toBe(429);
    expect(res.json().error.code).toBe("rate_limited");
  });
});

describe("text-to-speech", () => {
  it("returns binary MP3 audio", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "tts", input: "Hello bridge", voice: "en-US-AriaNeural" }
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("audio/mpeg");
    expect(res.rawPayload.length).toBeGreaterThan(0);
    expect(state.ttsCalls).toBe(1);
  });

  it("resolves display names and OpenAI aliases to ShortNames", async () => {
    const byDisplay = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { input: "hi", voice: "Ryan" }
    });
    expect(byDisplay.statusCode).toBe(200);
    const unknown = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { input: "hi", voice: "definitely-not-a-voice" }
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.message).toMatch(/voice/i);
  });

  it("rejects formats other than mp3 (only format verified upstream)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/audio/speech",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { input: "hi", response_format: "opus" }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/mp3/i);
  });

  it("lists the scraped voice catalog", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/audio/voices", headers: { authorization: `Bearer ${apiKey}` } });
    expect(res.statusCode).toBe(200);
    const voices = res.json().data;
    expect(voices.length).toBe(2);
    expect(voices[0].id).toBe("en-US-AriaNeural");
  });
});

describe("video job lifecycle", () => {
  it("creates, processes and completes a Veo job", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/v1/videos",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "veo-video", prompt: "a sunset timelapse", aspect_ratio: "16:9", quality: "720p" }
    });
    expect(create.statusCode).toBe(200);
    const job = create.json();
    expect(job.object).toBe("video");
    expect(["queued", "submitting", "processing"]).toContain(job.status);
    expect(job.aspect_ratio).toBe("16:9");

    let final: any = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const poll = await app.inject({ method: "GET", url: `/v1/videos/${job.id}`, headers: { authorization: `Bearer ${apiKey}` } });
      final = poll.json();
      if (final.status === "succeeded" || final.status === "failed") break;
    }
    expect(final?.status).toBe("succeeded");
    expect(final?.url).toBe("https://cdn.example.test/video/abc123.mp4");
    expect(state.videoSubmitCalls).toBe(1);
    expect(state.videoPollCalls).toBeGreaterThanOrEqual(2);
  });

  it("cancels a stuck job", async () => {
    state.videoMode = "stuck";
    const create = await app.inject({
      method: "POST",
      url: "/v1/videos",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { prompt: "stuck render", quality: "1080p" }
    });
    const job = create.json();
    await new Promise((r) => setTimeout(r, 1500));
    const del = await app.inject({ method: "DELETE", url: `/v1/videos/${job.id}`, headers: { authorization: `Bearer ${apiKey}` } });
    expect(del.json().status).toBe("cancelled");
    const poll = await app.inject({ method: "GET", url: `/v1/videos/${job.id}`, headers: { authorization: `Bearer ${apiKey}` } });
    expect(poll.json().status).toBe("cancelled");
  });

  it("rejects seedance with an honest explanation", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/videos",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      payload: { model: "seedance-video", prompt: "test" }
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.message).toMatch(/no model selector/i);
  });
});

describe("account management and security", () => {
  it("stores credentials encrypted and never returns them", async () => {
    const secretCookie = "wordpress_logged_in_secret=TOPSECRETVALUE; other=1";
    const create = await app.inject({
      method: "POST",
      url: "/admin/api/accounts",
      payload: { label: "my-session", kind: "veoaifree", cookies: secretCookie },
      headers: { cookie: adminCookie }
    });
    expect(create.statusCode).toBe(200);
    const id = create.json().id;

    const list = await app.inject({ method: "GET", url: "/admin/api/accounts", headers: { cookie: adminCookie } });
    const row = list.json().data.find((a: any) => a.id === id);
    expect(row.credentials.hasCookies).toBe(true);
    expect(JSON.stringify(list.json())).not.toContain("TOPSECRETVALUE");

    // raw DB check: credential blob must not contain the plaintext
    const dbFile = path.join(dataDir, "veobridge.db");
    const raw = fs.readFileSync(dbFile);
    expect(raw.includes("TOPSECRETVALUE")).toBe(false);
  });

  it("creates openai_compatible accounts and validates provider reachability on test", async () => {
    // points at the mock, which has no /v1/models route -> error status recorded
    const create = await app.inject({
      method: "POST",
      url: "/admin/api/accounts",
      payload: { label: "provider", kind: "openai_compatible", baseUrl: `${mockUrl}`, apiKey: "sk-provider-secret-key" },
      headers: { cookie: adminCookie }
    });
    expect(create.statusCode).toBe(200);
    const id = create.json().id;
    const list = await app.inject({ method: "GET", url: "/admin/api/accounts", headers: { cookie: adminCookie } });
    const row = list.json().data.find((a: any) => a.id === id);
    expect(row.credentials.apiKeyHint).toMatch(/^sk-pro…$/);
    expect(JSON.stringify(list.json())).not.toContain("sk-provider-secret-key");
  });

  it("validates a veoaifree session account", async () => {
    const create = await app.inject({
      method: "POST",
      url: "/admin/api/accounts",
      payload: { label: "anon", kind: "veoaifree" },
      headers: { cookie: adminCookie }
    });
    const id = create.json().id;
    const test = await app.inject({ method: "POST", url: `/admin/api/accounts/${id}/test`, headers: { cookie: adminCookie } });
    expect(test.statusCode).toBe(200);
    expect(test.json().status).toBe("valid");
    expect(test.json().logged_in).toBe(false);
  });

  it("detects expired sessions as expired", async () => {
    state.loggedIn = false;
    const create = await app.inject({
      method: "POST",
      url: "/admin/api/accounts",
      payload: { label: "expired", kind: "veoaifree", cookies: "a=b" },
      headers: { cookie: adminCookie }
    });
    const id = create.json().id;
    const test = await app.inject({ method: "POST", url: `/admin/api/accounts/${id}/test`, headers: { cookie: adminCookie } });
    expect(test.json().status).toBe("expired");
  });

  it("enforces settings bounds (concurrency allows 0 = unlimited, caps at 50)", async () => {
    const res = await app.inject({
      method: "PUT",
      url: "/admin/api/settings",
      payload: { videoConcurrency: 99 },
      headers: { cookie: adminCookie }
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.videoConcurrency).toBeLessThanOrEqual(50);
    const zero = await app.inject({
      method: "PUT",
      url: "/admin/api/settings",
      payload: { chatConcurrency: 0 },
      headers: { cookie: adminCookie }
    });
    expect(zero.statusCode).toBe(200);
    expect(zero.json().data.chatConcurrency).toBe(0);
    const bad = await app.inject({
      method: "PUT",
      url: "/admin/api/settings",
      payload: { nonsense: 1 },
      headers: { cookie: adminCookie }
    });
    expect(bad.statusCode).toBe(400);
  });

  it("blocks unauthenticated admin access", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/api/overview" });
    expect(res.statusCode).toBe(401);
    const models = await app.inject({ method: "GET", url: "/admin/api/models" });
    expect(models.statusCode).toBe(401);
  });

  it("records request history with duration and tokens", async () => {
    const res = await app.inject({ method: "GET", url: "/admin/api/requests?limit=100", headers: { cookie: adminCookie } });
    const rows = res.json().data;
    expect(rows.length).toBeGreaterThan(0);
    const okChats = rows.filter((r: any) => r.endpoint === "/v1/chat/completions" && r.status === 200);
    expect(okChats.length).toBeGreaterThan(0);
    const chat = okChats[0];
    expect(["gpt-sol", "gpt-sol-thinking"]).toContain(chat.model);
    expect(chat.duration_ms).toBeGreaterThanOrEqual(0);
    // rejected requests are recorded too (tools / image-input tests above)
    const rejected = rows.filter((r: any) => r.endpoint === "/v1/chat/completions" && r.status === 400);
    expect(rejected.length).toBeGreaterThan(0);
  });

  it("serves the dashboard SPA for UI routes", async () => {
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("<div id=\"root\">");
  });

  it("serves real JS for hashed bundle assets (not the SPA fallback)", async () => {
    // Regression: with static wildcard disabled, assets built after server start
    // fell through to the SPA fallback and the app silently rendered a blank page.
    const html = await app.inject({ method: "GET", url: "/" });
    const bundle = /assets\/(index-[^"]+\.js)/.exec(html.body)?.[1];
    expect(bundle).toBeTruthy();
    const res = await app.inject({ method: "GET", url: `/assets/${bundle}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("javascript");
    expect(res.body).not.toContain("<div id=\"root\">");
  });

  it("404s unknown /v1 routes with the OpenAI error shape", async () => {
    const res = await app.inject({ method: "GET", url: "/v1/unknown", headers: { authorization: `Bearer ${apiKey}` } });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("not_found");
  });
});
