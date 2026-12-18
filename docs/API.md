# VeoBridge API Reference

Base URL: `http://localhost:8080/v1` · Auth: `Authorization: Bearer sk-veobridge-…` (or `x-api-key` header)

All error responses use the OpenAI shape:

```json
{ "error": { "message": "...", "type": "invalid_request_error|rate_limit_exceeded|api_error|authentication_error", "code": "..." } }
```

---

## GET /v1/models

Lists every discovered, enabled model. Model metadata includes the capability matrix discovered from the upstream.

```bash
curl http://localhost:8080/v1/models -H "Authorization: Bearer $KEY"
```

```json
{
  "object": "list",
  "data": [
    {
      "id": "gpt-sol",
      "object": "model",
      "created": 1797629786,
      "owned_by": "veoaifree-bridge",
      "metadata": {
        "family": "chat",
        "display_name": "GPT-6.1 Sol",
        "capabilities": { "streaming": true, "conversationHistory": true, "thinking": true, "webSearch": true, "multimodalInput": false, "toolCalling": false }
      }
    }
  ]
}
```

---

## POST /v1/chat/completions

OpenAI-compatible chat. **Streaming** (SSE), **conversation history**, `web_search`, and `stream_options.include_usage` are supported on veoaifree chat models.

| Field | Type | Notes |
| --- | --- | --- |
| `model` | string | e.g. `gpt-sol`, `kimi-thinking` (thinking suffix where upstream publishes a thinking preference), or a `provider:<accountId>:<model>` row |
| `messages` | array | `role` ∈ system/user/assistant; `content` string. System prompts are folded into the prompt (upstream has no system slot). Image parts are rejected with an explicit 400 on veoaifree models |
| `stream` | boolean | default false |
| `stream_options` | object | `{ "include_usage": true }` adds an estimated usage chunk |
| `web_search` | boolean | passthrough to the upstream toggle |
| `tools` | array | rejected with an explicit 400 on veoaifree models (no upstream protocol); supported via authorized provider accounts |

**Streaming** emits standard OpenAI chunks (`chat.completion.chunk`, `delta.role`, `delta.content`, `finish_reason`, `data: [DONE]`). Token counts for veoaifree models are estimates (upstream does not report usage); provider-account models return real usage when they provide it.

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model":"glm","stream":true,"web_search":false,
       "messages":[{"role":"system","content":"Be terse."},
                   {"role":"user","content":"What is an SSE gateway?"}]}'
```

---

## POST /v1/images/generations

Nano Banana image generation.

| Field | Type | Notes |
| --- | --- | --- |
| `model` | string | default `nano-banana` |
| `prompt` | string | required |
| `n` | int 1–4 | number of variations (upstream protocol supports up to 4) |
| `size` | string | `1024x1024` (square), `1024x1792`/`9:16` (portrait), `1792x1024`/`16:9` (landscape) |
| `response_format` | string | `b64_json` (default) or `url` (data URI — VeoBridge does not host files; upstream doesn't either) |

```bash
curl http://localhost:8080/v1/images/generations \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"prompt":"a tiny robot planting a tree","n":2,"size":"1024x1792"}'
```

> ⚠️ The upstream image backend has been observed returning origin error pages (2026-12-18). When that happens VeoBridge returns an explicit `502 upstream_error` describing the situation — never fabricated data.

---

## POST /v1/videos — create a Veo video job

| Field | Type | Notes |
| --- | --- | --- |
| `model` | string | default `veo-video` |
| `prompt` | string | required |
| `aspect_ratio` | string | `9:16` (default) or `16:9` (also accepts `size` like `720x1280`) |
| `quality` | string | `720p` (default) or `1080p` |
| `n` | int 1–4 | variations |

Returns a job object. **The upstream requires a logged-in session for video creation** — connect your own session cookies under Accounts, otherwise the job fails with the upstream's *Login to Create Videos* message.

```bash
JOB=$(curl -s http://localhost:8080/v1/videos -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{"prompt":"timelapse of a city at night","aspect_ratio":"16:9","quality":"720p"}')
echo "$JOB"    # -> { "id":"vid_...", "object":"video", "status":"queued", ... }
```

## GET /v1/videos/:id

Polls the job. The bridge's background worker polls automatically; a GET on a stale job also triggers a fresh upstream check. When `status` is `succeeded`, `url` holds the upstream-hosted video file — download it promptly, the upstream does not archive renders.

Statuses: `queued → submitting → processing → succeeded | failed | cancelled`.

## GET /v1/videos

Lists the 100 most recent jobs.

## DELETE /v1/videos/:id

Cancels a queued/processing job (the upstream has no cancel verb; VeoBridge stops polling and marks it cancelled).

---

## POST /v1/audio/speech

Text-to-speech over the upstream neural voice service.

| Field | Type | Notes |
| --- | --- | --- |
| `model` | string | default `tts` |
| `input` | string | required, ≤ 10,000 characters |
| `voice` | string | upstream ShortName (`en-US-AriaNeural`), display name (`Aria`), or OpenAI alias (`alloy`, `echo`, `fable`, `onyx`, `nova`, `shimmer`) |
| `response_format` | string | `mp3` only (the verified upstream format; anything else → explicit 400) |
| `speed` / `pitch` | number | optional passthrough |
| `lang` | string | optional BCP-47 hint (derived from the voice when omitted) |

Returns `audio/mpeg` binary.

```bash
curl http://localhost:8080/v1/audio/speech \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"input":"Welcome to VeoBridge.","voice":"en-GB-RyanNeural"}' --output speech.mp3
```

## GET /v1/audio/voices *(VeoBridge extension)*

Lists the neural voice catalog scraped from the upstream TTS page: `{ id, name, gender, locale, locale_name }`.

---

## Admin API (`/admin/api/*`)

Used by the dashboard; authenticated with the HttpOnly `vb_session` cookie from `POST /admin/api/login {password}`.

| Endpoint | Purpose |
| --- | --- |
| `GET /admin/api/health` | public liveness probe |
| `POST /admin/api/login` / `logout` / `POST /admin/api/password` | dashboard auth (login rate-limited; password change revokes sessions) |
| `GET /admin/api/overview` | traffic, usage, models, queues, upstream status |
| `POST /admin/api/discovery/refresh` | re-scrape upstream config + models + request token |
| `GET/PATCH /admin/api/models(/:id)` | catalog with enable/disable |
| `GET/POST/PATCH/DELETE /admin/api/accounts(/:id)` | connection management (credentials AES-encrypted, masked in responses) |
| `POST /admin/api/accounts/:id/test` | connection test / session-expiry detection |
| `GET/POST/DELETE /admin/api/keys(/:id)` | API key lifecycle (plaintext shown once) |
| `GET /admin/api/requests` `/admin/api/errors` | history + error logs |
| `GET /admin/api/ratelimits` | upstream limit events, queue depths |
| `GET /admin/api/stats?days=N` | daily usage, per-model/endpoint/key breakdowns |
| `GET/PUT /admin/api/settings` | runtime limits (bounded) |

## Behavioural guarantees

- **Never fabricates**: unverified capabilities return explicit 4xx errors explaining what is missing (tool calling on veofree models, image input, non-mp3 TTS formats, disabled models like `gpt-terra`/`seedance-video`).
- **Rate limits respected**: upstream "In Progress"/"Rate Limit" signals become `429` responses, are recorded in Rate Limits, and trigger backoff — not hammering. The gateway itself imposes no rate limit; concurrency caps (Settings) are configurable with **0 = unlimited**.
- **Cancellation**: closing a streaming client aborts the upstream request; `DELETE /v1/videos/:id` stops polling.
- **Timeouts + bounded retries**: every upstream call has a timeout; busy/rate-limited/network/stale-endpoint errors retry with `Retry-After` hints honored.
- **Agent-proof body parsing**: empty JSON bodies, `text/plain` bodies and missing content-types are accepted and answered with a helpful OpenAI-shaped validation error — clients never see Fastify's raw "Body cannot be empty" parser failure.
- **Self-healing surface**: if the upstream rotates its request token or moves an endpoint, the next attempt re-runs discovery automatically and retries with fresh values. A transient discovery failure never disables models — only a genuine upstream change does.
- **CORS enabled + `GET /health`**: browser tools and agent UIs can call the gateway directly; liveness is probeable without auth.

## Error reference

Every failure the gateway can produce, what it means, and what to do. The gateway never hides a failure as a fake success — if the stream or response ends with an error, you will see it here.

| HTTP | `code` | Meaning | What to do |
| --- | --- | --- | --- |
| 400 | `invalid_request_error` | Malformed body, empty `messages`, unknown/disabled model, or an unverified feature (tool calling, image input) | Fix the request; check `GET /v1/models` for valid model IDs |
| 401 | `authentication_error` | Missing/invalid/revoked API key | Create a key in the dashboard (API Keys) and send `Authorization: Bearer …` |
| 404 | `not_found` | Unknown API route, or an unknown video/TTS resource id | Check the route spelling and the resource id |
| 429 | `rate_limit_exceeded` | The **upstream site** is busy or limiting (never this gateway) | Honor `Retry-After`; the gateway already backed off and queued — just retry later |
| 502 | `upstream_error` | Upstream returned an unusable response mid-request (HTML error page, protocol break) | Retry; if it persists, check the Errors page — a WAF/IP block message will say so explicitly |
| 503 | `upstream_unavailable` | The upstream surface is not discoverable right now (site down or changed) | Models → Refresh discovery, then retry |

Two special messages worth knowing:

- **WAF/IP block** (`502`, mentions "WAF" and "residential"): the upstream site filters your network's POSTs (common on datacenter/VPS IPs). Fix: attach your logged-in veoaifree session cookies to an account (Accounts → Connect account), or run the bridge from a residential network. Chat models are usually unaffected.
- **"Login to Create"** (`502`): that upstream action needs a logged-in session. Same fix as above — add session cookies to an account.

Reliability invariants for long-running deployments: the process survives stray background errors (`unhandledRejection`/`uncaughtException` are logged, never fatal), shuts down cleanly on SIGINT/SIGTERM, prunes old logs automatically, and re-discovers upstream endpoints/token rotations on the fly.
