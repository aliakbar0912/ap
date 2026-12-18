# VeoBridge

**A standalone, OpenAI-compatible gateway for the AI models published on [veoaifree.com](https://veoaifree.com/)** — chat (GPT Sol/Terra family, Claude Sonnet/Opus, Gemini, Grok, Kimi, GLM, Nemotron), Nano Banana image generation, Veo video generation and neural text-to-speech — wrapped in a Fastify API server with a full dark-themed management dashboard.

> VeoBridge integrates only through the site's own public, published interfaces — the same HTTP requests its web UI sends, with your own session if you provide one. It never bypasses login, CAPTCHA, share-gates, ads or usage limits, and it disables any integration it cannot verify.

---

## What works today (verified live on 2026-12-18)

| Capability | Status | Notes |
| --- | --- | --- |
| Chat · 8 models, streaming | ✅ verified live | `gpt-sol`, `claude-sonnet`, `claude-opus`, `gemini-flash`, `kimi`, `glm`, `grok`, `nemotron` (+ `-thinking` variants where published) |
| Text-to-speech · MP3 | ✅ verified live | 400+ neural voices, 10,000-char limit |
| Video · Veo | ⚠️ requires login | Protocol implemented; the upstream rejects anonymous submissions with *"Login to Create Videos"* — attach your own session cookies in Accounts |
| Images · Nano Banana | ⚠️ upstream broken right now | Protocol implemented; live probes currently return origin 404 pages. VeoBridge reports this honestly instead of fabricating output |
| Dynamic discovery | ✅ | Model list, proxy URL and request tokens are scraped from the site at runtime — no hardcoded model tables |
| `gpt-terra`, `gemini_pro`, `seedance-video` | 🚫 disabled | Advertised by the site, but no usable request mapping is published; kept disabled rather than guessed |

Full evidence: [docs/MODEL_SUPPORT.md](docs/MODEL_SUPPORT.md) · protocol research: [docs/UPSTREAM_RESEARCH.md](docs/UPSTREAM_RESEARCH.md)

---

## Quick start

Requirements: **Node.js ≥ 20** (22 recommended) on Windows, Linux or macOS.

```bash
# 1. install & build (or run ./install.sh)
npm install
npm run build            # compiles server + dashboard into dist/

# 2. start
npm start                # serves API + dashboard on http://localhost:8080

# 3. sign in
cat data/admin_password.txt   # generated on first start if VEOBRIDGE_ADMIN_PASSWORD is unset
```

Docker:

```bash
docker compose up -d --build    # http://localhost:8080, data persisted in a volume
```

### First steps in the dashboard

1. **API Keys** → generate a key (`sk-veobridge-…`, shown once).
2. **Models** → *Refresh discovery* (also runs automatically every few minutes).
3. Point any OpenAI SDK at `http://localhost:8080/v1` with your key — or try **Playground**.
4. Optional: **Accounts** → connect your own veoaifree session cookies (required for video) or an OpenAI-compatible provider you are authorized to use.

```bash
curl http://localhost:8080/v1/chat/completions \
  -H "Authorization: Bearer sk-veobridge-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-sol","stream":true,"messages":[{"role":"user","content":"Hello!"}]}'
```

SDK examples: [examples/sdk-python.py](examples/sdk-python.py) · [examples/sdk-javascript.mjs](examples/sdk-javascript.mjs) · full endpoint reference: [docs/API.md](docs/API.md)

---

## Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│ dashboard (React + Tailwind SPA, built to dist/dashboard)          │
│ accounts · models · playground · keys · requests · errors ·        │
│ rate limits · settings · docs                                      │
└──────────────────────────────┬─────────────────────────────────────┘
                               │ same-origin /admin/api/*
┌──────────────────────────────▼─────────────────────────────────────┐
│ Fastify server (TypeScript, dist/server)                           │
│  /v1/models  /v1/chat/completions  /v1/images/generations          │
│  /v1/videos  /v1/videos/:id  /v1/audio/speech  /v1/audio/voices    │
│  API-key auth · request queue · timeouts · bounded retries ·       │
│  cancellation · SQLite history/stats/logs                          │
└──────────┬─────────────────────────────────────┬───────────────────┘
           │ discovery + adapters                │ generic adapter
┌──────────▼──────────────────────┐   ┌──────────▼───────────────────┐
│ veoaifree.com (public frontend  │   │ any authorized OpenAI-        │
│ interfaces, scraped at runtime) │   │ compatible provider (your key)│
└─────────────────────────────────┘   └──────────────────────────────┘
```

- **SQLite** (`node:sqlite`, WAL) stores accounts, API-key hashes, models, request history, usage stats, error logs, upstream events and video jobs.
- **AES-256-GCM** encrypts every stored credential; keys live in `data/encryption.key` (or `VEOBRIDGE_ENCRYPTION_KEY`). Secrets never reach the frontend, API responses or logs.
- **Resilience engine** for agent traffic: tolerant body parsing (empty JSON bodies are accepted and answered with helpful validation errors instead of Fastify's "Body cannot be empty" crash), always-on CORS, a public `/health` probe, automatic re-discovery when the upstream rotates its request token or moves an endpoint (retry with fresh endpoints), bounded retries with `Retry-After`/backoff on busy/rate-limited responses, request timeouts, cancellation, and model availability that rides out transient upstream hiccups (a failed discovery check never disables a model — only a genuine upstream change does).
- **No forced limits**: concurrency per capability is configurable with **0 = unlimited** (bounds 0–50); defaults are generous (10 chat / 5 image / 2 video / 10 TTS, 4 retries). The gateway never invents its own rate limits — it only relays the upstream's own signals.

### Using with coding agents (Cline / Roo / Aider / custom scripts)

Point the agent's "OpenAI-compatible" provider at:

- **Base URL**: `http://localhost:8080/v1`
- **API key**: `sk-veobridge-…` (API Keys page)
- **Model**: fetch `GET /v1/models` for the live list (`gpt-sol`, `claude-sonnet`, `kimi`, `glm`, …)

Sloppy clients are tolerated on purpose: empty bodies, `text/plain` bodies and missing content-types still get valid OpenAI-shaped responses, so agent loops don't crash on a malformed ping.

## Configuration

Copy `.env.example` to `.env` (or set environment variables — see the file for all options): port/host, data dir, encryption key, admin password, CORS origin, log level, upstream base URL.

Runtime limits (concurrency, timeouts, retries, retention) are editable in **Settings** and stored in SQLite.

## Tests

```bash
npm test               # 70 offline tests: unit, integration, API compatibility,
                       # auth, security (secret-leak checks), dashboard SPA
npm run test:live      # authorized live tests against veoaifree.com
                       # (VEOBRIDGE_LIVE_TEST=1; sends a handful of real requests)
```

The integration suite spins up a mock upstream implementing the verified protocol and exercises every endpoint end-to-end, including secret-exposure checks.

## Platform notes

- **Windows / Linux / VPS**: plain Node.js — `npm install && npm run build && npm start`; `install.sh` (bash) and `install.bat` (Windows) automate it. A systemd unit example is in `install.sh --systemd`.
- **Docker**: multi-stage `Dockerfile` (Node 22 Alpine, non-root user, healthcheck) + `docker-compose.yml` with a data volume.

## Legal & responsible use

VeoBridge is an interoperability bridge for a website you are free to use. It sends only the requests the site's own UI sends, at human-ish concurrency, and surfaces upstream limits instead of evading them. Model names, availability and the upstream's terms belong to their respective owners and may change at any time — VeoBridge re-discovers them dynamically and marks unverifiable capabilities as disabled. Do not use it to circumvent access controls, rate limits or terms of service.
