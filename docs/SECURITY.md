# VeoBridge Security Model

## Secrets

| Secret | Storage | Exposure |
| --- | --- | --- |
| Upstream credentials (session cookies, provider API keys) | AES-256-GCM ciphertext in SQLite (`accounts.credentials_enc`); key = `VEOBRIDGE_ENCRYPTION_KEY` or auto-generated `data/encryption.key` (chmod 600) | Never returned by any API; masked in admin responses (`hasCookies`, `cookiesHint` prefix only); never logged |
| VeoBridge API keys | SHA-256 hash only (`api_keys.key_hash`) + display prefix | Plaintext returned exactly once at creation; 401 on unknown/revoked; constant-shape validation |
| Dashboard password | scrypt hash (`settings.admin_password_hash`, N=16384) | Settable via `VEOBRIDGE_ADMIN_PASSWORD` or auto-generated into `data/admin_password.txt` (0600); changeable in Settings (revokes all sessions) |
| Dashboard sessions | random 32-byte token, stored hashed; HttpOnly + SameSite=Lax cookie, 12 h expiry | Expired/unknown tokens rejected on every admin call |
| Encryption key | file/env as above | Rotating it invalidates stored credentials (decrypt returns null → account marked unknown until re-entered) |

## Attack-surface controls

- **Auth separation**: `/v1/*` requires API keys; `/admin/api/*` requires the session cookie (except `health` and rate-limited `login`). 401s use the OpenAI error shape on `/v1` and `{ok:false}` on admin.
- **Login brute force**: 10 failures / 10 min / IP, plus every failure persisted to the error log.
- **Input validation**: every request body is zod-validated; settings writes are clamped to configured bounds; account kinds are enum-checked; provider base URLs must be http(s).
- **No SSRF-style surprises**: the generic provider adapter only calls the base URL the account owner configured (their own authorized provider), not arbitrary user-supplied per-request URLs.
- **Log hygiene**: pino redacts `cookie`/`authorization`/credential fields and any `sk-veobridge-…` value; error rows store messages and truncated details only.
- **Data retention**: requests/errors/upstream events/usage pruned after `logRetentionDays` (default 14); sessions pruned when expired.

## Upstream fairness & compliance

- VeoBridge sends only the requests the upstream's own UI sends — same endpoints, same public parameters, the user's own session cookies when configured. It does **not** bypass CAPTCHA, share-gates, login walls, ads or premium restrictions.
- Concurrency limits (default: 3 chat / 2 image / 1 video / 3 TTS), bounded retries (default 2), timeouts, and honor of "In Progress"/"Rate Limit"/"Login to Create" signals keep traffic within what the upstream tolerates.
- When the upstream requires login (e.g., video creation), anonymous jobs fail fast with the upstream's own message and guidance to connect an authorized session.

## Deployment notes

- Bind `VEOBRIDGE_HOST` to `127.0.0.1` if you front it with a reverse proxy; otherwise protect port 8080.
- If you expose the dashboard publicly, set a strong `VEOBRIDGE_ADMIN_PASSWORD` and serve only over TLS.
- Docker runs as a non-root user with only the data volume writable.
- Back up `data/encryption.key` together with `veobridge.db` — the database is unreadable without it.
