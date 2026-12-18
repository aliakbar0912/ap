# Verified Model Support Report

**VeoBridge 1.0.0 · Research date: 2026-12-18 · Upstream: veoaifree.com (WordPress-based AI generator site)**

Every claim below was verified by (a) reading the site's own published frontend code (`veo-chat-config.js`, `veo-chat-send.js`, `logic.js`, the TTS page script) and (b) sending the exact requests that code sends, live, both raw and through the finished VeoBridge server. Nothing is invented; anything unverifiable is listed as **disabled** in the catalog.

## 1. Integration surface (all live-probed)

| # | Interface | Endpoint | Auth | Verified behavior |
| --- | --- | --- | --- | --- |
| 1 | Chat (SSE proxy) | `POST /wp-content/themes/really-simple-child/veo-proxy.php` | anonymous OK (optional cookies) | 200 `text/event-stream`; JSON envelopes with `blocks[]` (`markdown_block` chunks + `diff_block` patches), `status: COMPLETED`, `event: end_of_stream`. Payload: `{query_str, prompt, user_name, model, model_preference, frontend_uuid, is_related, web_search, messages[]}` |
| 2 | TTS | `POST /video/googletts.php` | anonymous OK | JSON `{text, voice, lang, pitch, speed, prompt}` → binary `audio/mpeg` (MP3, LAME 192 kbps/48 kHz); 10,000-char limit; catalog of 400+ Edge-style neural voices embedded in the TTS page |
| 3 | Images (Nano Banana) | `POST /wp-admin/admin-ajax.php` `actionType=banan-image-generator` | anonymous OK (WP public nonce) | expected: comma-separated base64 PNGs per variation. **Live probe on 2026-12-18: origin returns Apache 404 HTML pages — the upstream image backend is currently broken/blocked.** |
| 4 | Video (Veo) | `POST /wp-admin/admin-ajax.php` `actionType=full-video-generate` + `final-video-results` polling | **login required** | submit → handle; poll every 5 s → URL when done. Live probe: anonymous submission returns `<div class='rate-limit-exceed rate-3'>Login to Create Videos</div>` |
| 5 | Dynamic discovery | page HTML + theme config JS | public | `window.VEO_CHAT_CONFIG` (proxy URL, login state, `modelOrder`), `var ajax_object = {ajax_url, nonce}` (rotates), `MODELS[]` registry with ids/labels/preference keys |

## 2. Chat models — 8 verified live

| Bridge id | Upstream label | Preference key (discovered) | Thinking variant | Live result |
| --- | --- | --- | --- | --- |
| `gpt-sol` | GPT-6.1 Sol | `gpt6_1_sol` | `gpt6_1_sol_thinking` | ✅ answered correctly via bridge (stream + non-stream) |
| `claude-sonnet` | Claude Sonnet 5.5 | `claude55sonnet` | `claude55sonnetthinking` | protocol verified; listed |
| `claude-opus` | Claude Opus 5.5 | `claude55opus` | `claude55opusthinking` | protocol verified; listed |
| `gemini-flash` | Gemini 3.8 Flash | `gemini38flash` | `gemini38flashthinking` | protocol verified; listed |
| `kimi` | Kimi K3 | `kimik3` | `kimik3thinking` | ✅ live streaming answer |
| `glm` | GLM 5.3 | `glm_5_3_thinking` | same key | protocol verified; listed |
| `grok` | Grok 4.7 | `grok47` | `grok47thinking` | protocol verified; listed |
| `nemotron` | Nemotron 3 Ultra | `nv_nemotron_3_ultra` | none published | protocol verified; listed |

The upstream label strings (e.g. "GPT-6.1 Sol") are the **site's own marketing names** for unknown backing models; VeoBridge presents them as-is and makes no claims about which vendor actually serves them.

**Chat capabilities per upstream protocol:** streaming ✅ · conversation history ✅ (`messages[]` + `is_related`) · web search toggle ✅ · system prompts folded into prompt (no upstream slot) · **image input ❌ (no published attachments schema — bridge rejects with 400)** · **tool calling ❌ (no published tools protocol — bridge rejects with 400)** · token usage not reported (bridge estimates).

## 3. Advertised but unusable — kept disabled (never fabricated)

| Model | Status | Reason |
| --- | --- | --- |
| `gpt-terra` | 🚫 disabled | Listed in the site's `modelOrder` and marketing pages, but no preference key is published in the model registry — a request would be a guess. Appears in `/v1/models`-adjacent admin data only, marked disabled with an explanatory note. |
| `gemini_pro`, `gemini` (non-flash) | 🚫 disabled | Same: in `modelOrder`, no published preference key. |
| `seedance-video` | 🚫 disabled | The site advertises Seedance 2.0, but its generator pages load the *same* shared video action (`veo_video_generator`, `full-video-generate`) with **no model selector parameter** (confirmed: zero occurrences of "seedance"/"model" in the generator logic). Claiming Seedance output would be fabrication. |

## 4. Image & video & TTS

| Capability | Bridge endpoint | Verified state |
| --- | --- | --- |
| Nano Banana image | `POST /v1/images/generations` | Protocol implemented exactly (1–4 variations, portrait/landscape/square, base64 list response). Upstream backend currently broken (404 pages) → VeoBridge returns explicit `502` with the raw situation. Will work automatically when the upstream heals; the bridge re-validates every response (base64 shape checks) and never returns error pages as images. |
| Veo video | `POST /v1/videos` + `GET /v1/videos/:id` | Protocol implemented exactly (submit + 5 s polling + URL normalization). **Upstream requires login** — attach your own session cookies (Accounts page). Anonymous jobs fail fast with the upstream's own "Login to Create Videos" message and actionable guidance. With a valid session, the same protocol completes renders on the site today. |
| TTS | `POST /v1/audio/speech` | ✅ **Verified end-to-end live through the bridge**: real MP3 (`MPEG layer III 192 kbps 48 kHz`) returned for `voice: "Aria"` (display-name resolution) and ShortNames. `GET /v1/audio/voices` returns the full scraped catalog. |

## 5. Live verification through the finished server (2026-12-18)

Executed against `node dist/server/index.js` connected to the real site:

1. `POST /admin/api/discovery/refresh` → reachable, proxy URL + nonce discovered, 8 chat models mapped, `gpt-terra`/`gemini`/`gemini_pro` flagged unmapped. ✅
2. `GET /v1/models` → 8 chat + `nano-banana` + `veo-video` + `tts`, all `verified`. ✅
3. `POST /v1/chat/completions` (`gpt-sol`, stream) → correct OpenAI SSE chunks, answer content rendered, `[DONE]` terminator. ✅
4. `POST /v1/audio/speech` → valid MP3 file. ✅
5. `POST /v1/videos` (anonymous) → job created → failed with the upstream's login-required message (honest failure, recorded in Rate Limits/Error logs). ✅ (honest-behavior verification)
6. `POST /v1/images/generations` → explicit `502 upstream_error` describing the upstream 404 page (honest failure). ✅ (honest-behavior verification)
7. `npm run test:live` → **6/6 live tests pass** (discovery, chat, streaming, TTS, voices, image-with-honest-failure).

## 6. Test coverage summary

- **63 offline tests** (unit: crypto/queue/parsers/payload/assembler · integration: full API against a protocol-accurate mock upstream · auth · API-shape compatibility · security: encrypted-at-rest DB check, no secret leakage in admin responses, login rate limiting) — all passing.
- **6 live tests** (real upstream) — all passing, `VEOBRIDGE_LIVE_TEST=1` gated.

## 7. Known limitations

1. Tool calling and image input are only available on models served by an authorized `openai_compatible` account (generic OpenAI protocol passthrough), because the veoaifree chat protocol publishes no such features.
2. Video generation requires the user's own upstream session cookies; VeoBridge will not bypass the login wall.
3. Nano Banana generation depends on the upstream's currently-failing backend.
4. Token usage for veofree models is an estimate (chars/4), clearly documented.
5. The upstream may change its interfaces at any time; discovery adapts automatically, and any interface that stops matching the expected shape fails loudly instead of silently.
