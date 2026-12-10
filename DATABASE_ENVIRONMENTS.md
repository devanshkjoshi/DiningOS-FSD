# Database Environments & Configuration

DiningOS uses MariaDB via `mariadb-java-client-4.0.0.jar` and a pure-Java bounded JDBC `ConnectionPool`. The selected database schema is validated both from configuration and on connection startup.

## Development

- `DININGOS_ENV=development` (default).
- `AppConfig` fallback JDBC URL targets `diningos_dev` on `127.0.0.1:3307`, and `development` permits targeting either `diningos_fresh` (clean-install development schema) or `diningos_dev` (preserved legacy backup schema).
- Active local development defaults are configured in `backend/.env` pointing to `jdbc:mariadb://127.0.0.1:3307/diningos_fresh?sslMode=disable` (sourced automatically by `backend/run.sh`, `backend/seed-super-admin.sh`, and `backend/migrate.sh` when `DININGOS_ENV=development` and not overridden in the shell).
- A preserved backup environment profile for `diningos_dev` is kept in `backend/.env.diningos_dev.backup`.
- Set `DININGOS_DB_USER` and `DININGOS_DB_PASSWORD` in `backend/.env` (or shell environment) when local MariaDB requires non-empty credentials.

## Production

Set all required variables explicitly:

- `DININGOS_ENV=production`
- `DININGOS_DB_URL` — MariaDB JDBC URL targeting `diningos` with `sslMode=verify-ca` or `sslMode=verify-full`
- `DININGOS_DB_USER`
- `DININGOS_DB_PASSWORD`
- `DININGOS_ALLOWED_ORIGINS` — comma-separated exact HTTPS origins (no localhost, wildcards, or paths)

Production connections enforce negotiated TLS cipher verification and `Secure` cookies. Deploy behind a TLS-terminating reverse proxy.

## Test

- `DININGOS_ENV=test` requires an explicit isolated `DININGOS_DB_URL` naming a schema other than `diningos`, `diningos_dev`, or `diningos_fresh`.

## All Supported Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `DININGOS_ENV` | `development` | Environment mode (`development`, `test`, `production`) |
| `DININGOS_DB_URL` | `jdbc:mariadb://127.0.0.1:3307/diningos_dev` | JDBC connection string |
| `DININGOS_DB_USER` | `root` | MariaDB username |
| `DININGOS_DB_PASSWORD` | `""` | MariaDB password |
| `DININGOS_DB_POOL_SIZE` | `16` | Maximum pooled JDBC connections (bounded `2..128`) |
| `DININGOS_MIGRATIONS_DIR` | `../database/migrations` | Override directory path containing `V*__*.sql` migration scripts (used by `MigrationRunner`) |
| `DININGOS_API_PORT` | `8080` | `HttpServer` listen port (`127.0.0.1`) |
| `DININGOS_HTTP_THREADS` | `32` | Bounded `HttpServer` executor pool size (`4..256`) |
| `DININGOS_UPLOAD_DIR` | `../uploads` | Safe upload storage root (menu images, logos, receipts) |
| `DININGOS_ALLOWED_ORIGINS` | local dev origins | Comma-separated exact CORS origins with credentials |
| `DININGOS_COOKIE_SAME_SITE` | `Lax` | `Lax` or `Strict` cookie attribute |
| `DININGOS_COOKIE_SECURE` | `false` (`true` in prod) | Force `Secure` attribute on session cookies |
| `DININGOS_LOGIN_MAX_FAILURES` | `5` | Max failed login attempts per cooldown window |
| `DININGOS_LOGIN_WINDOW_MINUTES` | `15` | Failure counting window |
| `DININGOS_LOGIN_LOCK_MINUTES` | `1` | Initial account/IP cooldown duration |
| `DININGOS_LOGIN_MAX_LOCK_MINUTES` | `15` | Maximum exponential lockout duration |
| `DININGOS_RESET_TOKEN_MINUTES` | `30` | Password reset token TTL in minutes (`5..1440`) |
| `DININGOS_PUBLIC_APP_URL` | `""` | Public frontend base URL used when composing password reset links |
| `DININGOS_QR_ORDER_RATE_LIMIT` | `12` | Max public QR orders allowed per session/IP window (`2..120`) |
| `DININGOS_QR_ORDER_WINDOW_MINUTES` | `15` | Rate-limit window in minutes for public QR ordering (`1..60`) |
| `DININGOS_EMAIL_WEBHOOK_URL` | `""` | HTTPS webhook endpoint for outbound password-reset email delivery (`EmailProvider`) |
| `DININGOS_EMAIL_WEBHOOK_TOKEN` | `""` | Bearer token sent in `Authorization` header to the email webhook |
| `DININGOS_EMAIL_FROM` | `""` | Sender email address included in outbound email webhook payloads |
| `DININGOS_SMS_WEBHOOK_URL` | `""` | HTTPS webhook endpoint for QR OTP SMS/WhatsApp delivery (`SmsProvider`) |
| `DININGOS_SMS_WEBHOOK_TOKEN` | `""` | Bearer token sent in `Authorization` header to the SMS/WhatsApp webhook |
| `DININGOS_DEV_RESET_TOKEN_ECHO` | `false` | Development-only (`environment != production`) flag to include `devResetToken` in forgot-password responses |
| `DININGOS_DEV_OTP_ECHO` | `false` | Development-only (`environment != production`) flag to include `devOtp` in QR OTP challenge responses |

## External Delivery Providers (Email & SMS/WhatsApp)

- **Password Recovery Email (`DeliveryProviders.EmailProvider`)**: Requires `DININGOS_EMAIL_WEBHOOK_URL` (and optionally `DININGOS_EMAIL_WEBHOOK_TOKEN` and `DININGOS_EMAIL_FROM`) pointing to your external mail relay or transactional email gateway. When neither `DININGOS_EMAIL_WEBHOOK_URL` nor `DININGOS_DEV_RESET_TOKEN_ECHO=true` is configured, `POST /api/auth/forgot-password` returns `503 EMAIL_PROVIDER_UNCONFIGURED` rather than claiming an email was sent.
- **QR OTP Verification (`DeliveryProviders.SmsProvider`)**: Requires `DININGOS_SMS_WEBHOOK_URL` (and optionally `DININGOS_SMS_WEBHOOK_TOKEN`) for restaurants with `require_qr_otp=1`. When neither `DININGOS_SMS_WEBHOOK_URL` nor `DININGOS_DEV_OTP_ECHO=true` is configured, `POST /api/public/customer-sessions` returns `503 OTP_PROVIDER_UNCONFIGURED`.
- Never enable `DININGOS_DEV_RESET_TOKEN_ECHO` or `DININGOS_DEV_OTP_ECHO` in production (both are ignored whenever `DININGOS_ENV=production`).
