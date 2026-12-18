# Upstream Research Notes — veoaifree.com (2026-12-18)

Raw protocol findings that VeoBridge is built on. Everything below was observed on the live site and in its own published frontend assets (`veo-chat-config.js`, `veo-chat-send.js`, `veo-chat-ui.js`, theme `logic.js`, the `/free-ai-text-to-speech/` page script).

## Site profile

- WordPress (theme "really-simple-child", TechWave AI dashboard template), Cloudflare in front of an Apache/Win64/PHP 8.0.30 origin (revealed by an error page).
- Markets "free & unlimited" generators: Veo 3.1 video, Seedance 2.0, Nano Banana images, an anonymous chat UI (GPT/Claude/Gemini/Grok/Kimi/GLM/Nemotron), Edge-style neural TTS. Login (WordPress + Google) is optional for chat/TTS but **required for video creation**; premium plans ($14/mo etc.) advertise priority.

## 1. Chat — `veo-proxy.php`

- Injected config (per page): `window.VEO_CHAT_CONFIG = { proxyUrl, historyUrl, isLoggedIn, loginUrl, chatBaseUrl, defaultModelId, modelOrder[] }`.
- Registry: `wp-content/themes/really-simple-child/ai-chat/veo-chat-config.js` → `MODELS[]` entries `{id, label, preference, thinkingPreference, badge, icon, description}`.
- Request (`Content-Type: application/json`, `Accept: text/event-stream`, no explicit auth header; anonymous allowed):
  ```json
  {
    "query_str": "...", "prompt": "...", "user_name": "",
    "model": "GPT-6.1 Sol", "model_preference": "gpt6_1_sol",
    "frontend_uuid": "<uuid>", "is_related": false,
    "web_search": false,
    "messages": [{"role": "user", "content": "..."}]
  }
  ```
- Response: `event: message` + `data: {…}` envelopes; `blocks[]` may contain `markdown_block: {progress, chunks[], chunk_starting_offset, answer}` and `diff_block: {field, patches[{path: "/chunks/N" | "", value | op:"append"}]}`. Final envelope has `status: "COMPLETED"`, `final_sse_message: true`; stream ends with `event: end_of_stream`.
- Live probe: "Reply with exactly: OK" → `answer: "OK"`, `display_model: "gpt6_1_sol"`, `mode: CONCISE` (a Perplexity-style backend; the site JS even ships `cleanPerplexity()`).
- History: `chat-history.php?action=share|list` exists for logged-in users only; VeoBridge keeps history client-side instead.

## 2. TTS — `/video/googletts.php`

- `POST` JSON `{text, voice: "<ShortName>", lang, pitch, speed, prompt}` → `audio/mpeg` binary (MP3/LAME 192 kbps 48 kHz). 10,000-char cap, 6,000-char warning in UI.
- Voice catalog `freeVoicesRaw[]` embedded in the page (unquoted-key JS object literals; standard Edge neural voice names like `en-US-AriaNeural`).

## 3. Generators — `wp-admin/admin-ajax.php` (action `veo_video_generator`)

- Public nonce injected per page: `var ajax_object = {"ajax_url": "...", "nonce": "bf7852d774"}` (shared across generator pages; rotates — VeoBridge re-scrapes).
- **Video**: `actionType: 'full-video-generate'` with `{prompt, totalVariations, aspectRatio: VIDEO_ASPECT_RATIO_PORTRAIT|LANDSCAPE, video_quality: 720p|1080p}` → text response: `"In Progress"` (busy) / error text ("Rate Limit", "Error", "failed", "retry", "Limit") / a handle (`start` marker → poll immediately with prompt+aspect; otherwise wait ~60 s then poll). Poll: `actionType: 'final-video-results'` with `{sceneData: handle}` (+prompt/aspect in the `start` branch) every 5 s → empty while rendering → final response is the video URL (frontend rewrites `videos/` → `video/` in the path). "We don't host or save the video" per the UI.
- **Images (Nano Banana)**: `actionType: 'banan-image-generator'` with `{promptIMG, totalVariationsIMG, aspectRatioIMG: IMAGE_ASPECT_RATIO_PORTRAIT|LANDSCAPE|SQUARE}` → comma-separated base64 PNG strings.
- **Response classifier** (mirrors the site's own JS logic, hardened): empty → still processing; HTML error page → upstream failure; `Login to Create` → login required; `Rate Limit` → rate-limited; `In Progress` → busy; `Error|failed|retry|Limit` → failure; else → data (validated further: base64 shape for images, http(s) URL for video).
- **Live results (2026-12-18)**: polling works anonymously; image submission returns origin Apache-404 pages (backend broken/blocked); video submission returns `Login to Create Videos`.

## 4. Model naming caveats

- Labels like "GPT-6.1 Sol", "Claude Sonnet 5.5", "Gemini 3.8 Flash", "Kimi K3", "GLM 5.3", "Grok 4.7", "Nemotron 3 Ultra" are the site's own names for unknown upstream providers (the chat backend behaves like a Perplexity-style proxy). VeoBridge surfaces these labels unchanged and makes no vendor claims.
- `modelOrder` announces `gpt-terra`, `gemini`, `gemini_pro` but the registry publishes no preference keys for them → unusable, registered disabled.
- Seedance: same video action, no model parameter anywhere in the generator logic → not selectable; registered disabled.

## 5. What VeoBridge deliberately does NOT do

- No CAPTCHA/share-gate/login bypass, no ad blocking, no premium-feature impersonation, no nonce forgery (nonces are taken from public pages), no request-signing tricks.
- No scraping of logged-in-only endpoints without the user's own cookies; no storage or replay of other users' data.

## Reproduction commands (for the record)

```bash
# chat (streaming), anonymous
curl -N https://veoaifree.com/wp-content/themes/really-simple-child/veo-proxy.php \
  -H 'Content-Type: application/json' -H 'Accept: text/event-stream' \
  -d '{"query_str":"Reply with exactly: OK","prompt":"Reply with exactly: OK","user_name":"","model":"GPT-6.1 Sol","model_preference":"gpt6_1_sol","frontend_uuid":"<uuid>","is_related":false,"web_search":false,"messages":[]}'

# tts
curl https://veoaifree.com/video/googletts.php \
  -H 'Content-Type: application/json' \
  -d '{"text":"hello","voice":"en-US-AriaNeural","lang":"en-US","pitch":0,"speed":0,"prompt":""}' --output tts.mp3

# generator nonce + config discovery
curl https://veoaifree.com/veo-video-generator/ | grep -o 'ajax_object = {[^}]*}'
curl https://veoaifree.com/chatgpt/ | grep -o 'VEO_CHAT_CONFIG.*' | head -c 800
```
