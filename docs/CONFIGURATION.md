# DiningOS Configuration Reference

Configuration is loaded by [`backend/src/diningos/AppConfig.java`](../backend/src/diningos/AppConfig.java) from process environment variables. In `development` mode (default), `backend/load-dev-env.sh` loads `backend/.env` without overriding variables already exported in your shell.

Start from [`backend/.env.example`](../backend/.env.example). **Never commit `backend/.env` or secrets.**

## 1. Environments & Database Rules

`DININGOS_ENV` controls environment safety rules (`development` | `test` | `production`):

| Environment | Accepted Database Names | Host Default | `COOKIE_SECURE` Default | CORS Behavior |
| :--- | :--- | :--- | :--- | :--- |
| `development` | `diningos_dev`, `diningos_fresh` | `0.0.0.0` | `false` | Localhost + local LAN origins + configured public base |
| `test` | `diningos_test`, `diningos_dev_test`, `diningos_ci` | `127.0.0.1` | `false` | Restricted |
| `production` | `diningos` | `127.0.0.1` | `true` | Strict; requires `DININGOS_ALLOWED_ORIGINS` (HTTPS) |

In `production`, `AppConfig` enforces non-empty MariaDB password, TLS-enabled DB URL (no `sslMode=disable`), non-`root` DB user (unless explicitly intended/hardened), `Https` for public URLs, and disabled dev token/OTP echo flags.

## 2. Environment Variables

### Mandatory Variables

| Variable | Description | Example |
| :--- | :--- | :--- |
| `DININGOS_ENV` | Runtime mode (`development`, `test`, `production`) | `development` |
| `DININGOS_DB_URL` | MariaDB JDBC connection string | `jdbc:mariadb://127.0.0.1:3307/diningos_dev?sslMode=disable` |
| `DININGOS_DB_USER` | MariaDB username | `root` |
| `DININGOS_DB_PASSWORD` | MariaDB password (empty allowed only in local `development`) | `(your db password)` |

### Server, CORS & LAN QR Ordering

| Variable | Default | Description |
| :--- | :--- | :--- |
| `DININGOS_API_HOST` | `0.0.0.0` (dev) / `127.0.0.1` (test/prod) | HTTP server bind interface |
| `DININGOS_API_PORT` | `8080` | Backend API listen port (`1`–`65535`) |
| `DININGOS_PUBLIC_BASE_URL` | `(empty)` | Authoritative frontend URL embedded into generated customer QR links (`http://<LAN_IP>/diningos/frontend` or `https://app.example.com`). Must **not** be `localhost` or `127.0.0.1`. |
| `DININGOS_PUBLIC_APP_URL` | `(empty)` | Fallback / override base URL for password-reset links if different from `DININGOS_PUBLIC_BASE_URL` |
| `DININGOS_ALLOWED_ORIGINS` | `(empty)` | Comma-separated extra CORS origins |
| `DININGOS_UPLOAD_DIR` | `../uploads` | Directory for uploaded menu/branding images |

### Pool, Threads, Auth & Rate Limiting

| Variable | Default | Bounds / Notes |
| :--- | :--- | :--- |
| `DININGOS_DB_POOL_SIZE` | `16` | `2`–`128` pooled JDBC connections |
| `DININGOS_HTTP_THREADS` | `32` | `4`–`256` HTTP executor threads |
| `DININGOS_COOKIE_SAME_SITE` | `Lax` | Session cookie `SameSite` attribute |
| `DININGOS_COOKIE_SECURE` | `false` (dev/test) / `true` (prod) | Cookie `Secure` attribute |
| `DININGOS_LOGIN_MAX_FAILURES` | `5` | Max failed attempts in window before lockout |
| `DININGOS_LOGIN_WINDOW_MINUTES` | `15` | Failure tracking window |
| `DININGOS_LOGIN_LOCK_MINUTES` | `1` | Initial lockout duration |
| `DININGOS_LOGIN_MAX_LOCK_MINUTES` | `15` | Exponential backoff cap |
| `DININGOS_RESET_TOKEN_MINUTES` | `30` | `5`–`1440` minutes password-reset token TTL |
| `DININGOS_QR_ORDER_RATE_LIMIT` | `12` | Max QR orders per window |
| `DININGOS_QR_ORDER_WINDOW_MINUTES` | `15` | QR rate-limit window |

### Delivery Webhooks & Local Dev Testing

| Variable | Default | Notes |
| :--- | :--- | :--- |
| `DININGOS_EMAIL_WEBHOOK_URL` | `(empty)` | External HTTP webhook for password-reset email delivery |
| `DININGOS_EMAIL_WEBHOOK_TOKEN` | `(empty)` | Bearer token sent to email webhook |
| `DININGOS_EMAIL_FROM` | `(empty)` | Sender email passed to webhook |
| `DININGOS_SMS_WEBHOOK_URL` | `(empty)` | External HTTP webhook for QR OTP SMS delivery |
| `DININGOS_SMS_WEBHOOK_TOKEN` | `(empty)` | Bearer token sent to SMS webhook |
| `DININGOS_DEV_OTP_ECHO` | `false` | **Dev only:** returns OTP code locally when `require_qr_otp` is enabled without an SMS webhook. Ignored/disallowed in `production`. |
| `DININGOS_DEV_RESET_TOKEN_ECHO` | `false` | **Dev only:** returns password-reset token locally when no email webhook is configured. |

## 3. LAN / Mobile Wi-Fi QR Testing Setup

Because customer smartphones on the same Wi-Fi cannot reach `localhost` or `127.0.0.1`:

1. Find your computer's local Wi-Fi IPv4 address:
   - macOS Terminal: `ipconfig getifaddr en0` (or check System Settings -> Network).
2. Set in `backend/.env`:
   ```env
   DININGOS_API_HOST=0.0.0.0
   DININGOS_PUBLIC_BASE_URL=http://<YOUR_LAN_IP>/diningos/frontend
   ```
   *(If you use a non-80 XAMPP Apache port, include it: `http://<YOUR_LAN_IP>:<PORT>/diningos/frontend`.)*
3. If testing with OTP enabled (`require_qr_otp = 1`) and no SMS gateway, also set `DININGOS_DEV_OTP_ECHO=true` in local development.
4. Restart the backend (`./backend/run.sh`) and click **Regenerate Links** / create QR codes in `qr-management.html` (`POST /api/qr-codes` updates stored `qr_url` prefixes while preserving existing `qr_token` values).

Frontend API resolution (`frontend/assets/js/services/api/api-client.js`) automatically uses `${window.location.protocol}//${window.location.hostname}:8080/api` unless `window.DININGOS_API_BASE` or `<meta name="diningos-api-base">` is set.
