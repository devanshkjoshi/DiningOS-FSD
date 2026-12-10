# DiningOS API Contract

All endpoints live under `/api` (configurable via `DININGOS_API_BASE` or `<meta name="diningos-api-base">` on the frontend). Authenticated staff routes require the HttpOnly `DININGOS_SESSION` cookie and return JSON (`{ "success": true, ... }` or `{ "success": false, "code": "...", "message": "..." }`).

## Authentication & Notifications & Audit
- `GET /api/health` — Readiness check
- `POST /api/auth/login` — Staff login
- `GET /api/auth/me` — Session user, permissions, active branch, restaurant metadata
- `POST /api/auth/logout` — Revoke current session
- `POST /api/auth/logout-all` — Revoke all sessions for current user
- `POST /api/auth/change-password` — Change password (revokes other sessions)
- `POST /api/auth/forgot-password` — Issue hashed single-use reset token and deliver via `DININGOS_EMAIL_WEBHOOK_URL` (rate-limited; returns `503 EMAIL_PROVIDER_UNCONFIGURED` when unconfigured and `DININGOS_DEV_RESET_TOKEN_ECHO` is disabled)
- `POST /api/auth/reset-password` — Reset password using token and revoke all active sessions (rate-limited)
- `GET /api/notifications` — List notifications for user/restaurant
- `POST /api/notifications/{id}/read`, `POST /api/notifications/read-all` — Mark read
- `GET /api/activity-logs` — Restaurant-scoped audit log feed

## Dashboard, Settings & Uploads
- `GET /api/dashboard` — Branch/timezone-aware operational summary
- `GET /api/settings`, `PUT /api/settings` — Restaurant profile, tax, service charge, currency, timezone, receipt, OTP, and auto-deduct inventory configuration
- `POST /api/uploads`, `GET /api/uploads/{folder}/{filename}` — Safe PNG/JPEG/WebP upload & static serving

## Branches & Staff
- `GET /api/branches`, `POST /api/branches`, `PUT /api/branches/{id}`, `DELETE /api/branches/{id}`
- `POST /api/branches/switch` — Switch active branch on current session
- `GET /api/staff`, `POST /api/staff`, `PUT /api/staff/{id}`, `DELETE /api/staff/{id}`, `POST /api/staff/{id}/reset-password`

## Menu, Tables & Reservations & Customers
- `GET /api/categories`, `POST /api/categories`, `PUT /api/categories/{id}`, `DELETE /api/categories/{id}`
- `GET /api/menu-items`, `GET /api/menu-items/{id}`, `POST /api/menu-items`, `PUT /api/menu-items/{id}`, `DELETE /api/menu-items/{id}`
- `GET /api/tables`, `GET /api/tables/{id}`, `POST /api/tables`, `PUT /api/tables/{id}`, `DELETE /api/tables/{id}`
- `GET /api/reservations`, `POST /api/reservations`, `PUT /api/reservations/{id}`, `DELETE /api/reservations/{id}`
- `GET /api/customers`, `GET /api/customers/{id}`, `POST /api/customers`, `PUT /api/customers/{id}`, `DELETE /api/customers/{id}`

## POS, Orders, Invoices, Payments & KDS
- `GET /api/pos/bootstrap` — Live categories, items with modifiers, available tables, recent customers, settings
- `POST /api/pos/orders` — Server-priced order creation (dine-in/takeaway/delivery + optional immediate payment)
- `GET /api/pos/orders`, `GET /api/pos/orders/{id}` — Paginated/filtered order list & detail with modifiers, notes, status history, invoice
- `POST /api/pos/orders/{id}/items` — Append items to open order
- `POST /api/pos/orders/{id}/status` — Status transition & per-line recipe stock deduction
- `POST /api/pos/orders/{id}/invoice`, `GET /api/pos/invoices/{id}`, `POST /api/pos/invoices/{id}/void` (`restaurant_admin` + `billing.refund_void`)
- `POST /api/pos/invoices/{id}/payments`, `POST /api/pos/payments/{id}/refund` (`restaurant_admin` + `billing.refund_void`)
- `GET /api/kitchen/orders`, `POST /api/kitchen/orders/{id}/status` — KDS queue & kitchen transitions

## QR Management, Public QR Ordering & Public Registration
- `GET /api/qr-codes`, `POST /api/qr-codes`, `PATCH /api/qr-codes/{id}`, `POST /api/qr-codes/{id}/regenerate` (`qr.manage`)
- `GET /api/public/menu/{token}` — Public live restaurant/table menu
- `POST /api/public/customer-sessions` — Start guest visit session (`503 OTP_PROVIDER_UNCONFIGURED` if OTP is enabled without SMS webhook or `DININGOS_DEV_OTP_ECHO`)
- `POST /api/public/customer-sessions/verify` — Verify 6-digit OTP & set `DININGOS_QR_SESSION`
- `POST /api/public/customer-sessions/logout` — Delete DB guest session row & clear cookie
- `POST /api/public/orders`, `GET /api/public/orders` — Rate-limited server-priced public order creation & status tracking
- `GET /api/public/plans` — Public active subscription plans and registration availability
- `POST /api/public/applications` — Rate-limited public restaurant registration application (returns `referenceCode`)
- `GET /api/public/applications/status?code=...&email=...` — Application status lookup

## Back Office & Reports
- `GET /api/inventory/ingredients`, `POST /api/inventory/ingredients`, `PUT /api/inventory/ingredients/{id}`, `DELETE /api/inventory/ingredients/{id}`
- `POST /api/inventory/adjustments`, `GET /api/inventory/movements`
- `GET /api/wastage`, `POST /api/wastage`
- `GET /api/recipes`, `POST /api/recipes`, `PUT /api/recipes/{id}`, `DELETE /api/recipes/{id}`
- `GET /api/suppliers`, `POST /api/suppliers`, `PUT /api/suppliers/{id}`, `DELETE /api/suppliers/{id}`
- `GET /api/purchase-orders`, `GET /api/purchase-orders/{id}`, `POST /api/purchase-orders`, `POST /api/purchase-orders/{id}/receive`, `POST /api/purchase-orders/{id}/cancel`
- `GET /api/expense-categories`, `POST /api/expense-categories`, `PUT /api/expense-categories/{id}`, `DELETE /api/expense-categories/{id}`
- `GET /api/expenses`, `POST /api/expenses`, `PUT /api/expenses/{id}`, `POST /api/expenses/{id}/void`
- `GET /api/reports/sales` — Returns `{ success: true, data: { summary, dailyTrend, paymentBreakdown, categorySales, topItems } }` (grouped in restaurant timezone)
- `GET /api/reports/export` (CSV export)

## Super Admin SaaS Console
- `GET /api/super/dashboard`, `GET /api/super/system-info`
- `GET /api/restaurants`, `POST /api/restaurants` (accepts `restaurantEmail`/`restaurantPhone`), `GET /api/restaurants/{id}`, `PATCH /api/restaurants/{id}`, `GET /api/restaurants/{id}/users`
- `GET /api/super/plans`, `POST /api/super/plans`, `PUT /api/super/plans/{id}`
- `GET /api/super/subscriptions`, `POST /api/super/subscriptions`, `PATCH/PUT /api/super/subscriptions/{id}` (`{ planId, amount, status, autoRenew, renewsAt, endsAt }`)
- `GET /api/super/billing`, `POST /api/super/payments`
- `GET /api/super/applications`, `POST /api/super/applications/{id}/review` (`decision`: `"approved"` | `"rejected"`)
- `GET /api/super/users`, `POST /api/super/users`, `PATCH/PUT /api/super/users/{id}` (`{ status }`)
- `GET /api/super/tickets` (includes `messages` conversation history), `POST /api/super/tickets`, `PATCH/PUT /api/super/tickets/{id}`
- `POST /api/super/notifications`
- `GET /api/super/audit`
- `GET /api/super/settings/{group}`, `PUT/POST /api/super/settings/{group}` (merges partial updates cleanly across `general`, `branding`, `system`)
