# Security Architecture

## Authentication & Sessions

- Passwords are hashed using `PasswordUtil` (PBKDF2-HMAC-SHA256 with cryptographic random salt).
- Sign-in creates a cryptographically random 256-bit token; only its SHA-256 digest is stored in `user_sessions`.
- Sessions are transmitted via the HttpOnly, SameSite (`Lax` or `Strict`) `DININGOS_SESSION` cookie (`Secure` mandatory in production).
- Public QR customer visits use a separate HttpOnly `DININGOS_QR_SESSION` cookie backed by `qr_customer_sessions`, strictly isolated from staff sessions and scoped to a single restaurant/branch; `POST /api/public/customer-sessions/logout` deletes the persisted DB session row before clearing the cookie.
- Password changes revoke **all other active sessions** for the user; `POST /api/auth/logout-all` revokes every session for the current account across all devices.
- Password reset tokens (`password_reset_tokens`) store only SHA-256 digests, invalidate prior unused tokens, are single-use, and expire after `DININGOS_RESET_TOKEN_MINUTES`.
- Inactive/suspended users or users belonging to `inactive`/`suspended` restaurants (or an inactive assigned branch) are rejected on login and on every protected request; suspending a restaurant via `PATCH /api/restaurants/{id}` immediately revokes all active staff sessions for that tenant.
- Login attempts, forgot-password / reset-password recovery, public restaurant applications, and public QR OTP/order submissions enforce bounded sliding-window rate limiting (`LoginRateLimiter`).
- Outbound email (`DeliveryProviders.EmailProvider`) and SMS/WhatsApp OTP (`DeliveryProviders.SmsProvider`) integrations use environment-configured webhooks; plaintext reset tokens and production OTPs are never logged or returned unless an explicit non-production dev-echo flag is set.

## Authorization, RBAC & Tenant Isolation

- `Authorization.requireAccess(exchange, allowedRoles, requiredPermission, requireRestaurant)` verifies session authentication, forced-password-change enforcement (`must_change_password`), restaurant status, assigned role, and DB-backed permissions (`roles`, `permissions`, `role_permissions`).
- Roles enforced:
  - `super_admin` — platform administration (`/api/restaurants`, `/api/super/*`); blocked from modifying restaurant-specific tenant operations directly without platform boundaries.
  - `restaurant_admin` — full tenant access across assigned or active restaurant branch, including sensitive `billing.refund_void` and `qr.manage` operations; explicitly blocked from creating or assigning `super_admin` accounts (`StaffService`).
  - `cashier` — authorized for POS checkout, orders, invoice creation/payment collection, tables, reservations, customers, and read-only inventory viewing (`inventory.view`); blocked from invoice voiding/payment refunds (`billing.refund_void`), QR code administration (`qr.manage`), and inventory modification (`inventory.manage`).
  - `kitchen_staff` — restricted strictly to Kitchen Display System (`kitchen.html`, `GET /api/kitchen/orders`, `POST /api/kitchen/orders/{id}/status`), blocked from order cancellation, billing, settings, and administration.
- All tenant queries filter by `restaurant_id` derived from the verified server session (never client parameters). Single-resource reads and writes across POS orders, invoices, payments, kitchen orders, tables, reservations, purchase orders, QR codes, and expenses verify branch ownership (`Authorization.ensureBranchAccess`), and staff assigned to a specific branch cannot switch out of or read another branch by resource ID.

## Transport, Input Validation & Integrity

- All database queries use JDBC `PreparedStatement` with pooled connections (`ConnectionPool`) and `Database.inTransaction` for multi-step financial, order, inventory, customer ledger, and provisioning writes.
- Recipe stock deduction is tracked at the order-item line level (`order_items.inventory_deducted`) so appending items to an already accepted order deducts only newly added undeducted lines once.
- Customer visit and lifetime spend rollups track invoice credit (`invoices.customer_visit_recorded`, `customer_credited_amount`) so partial/full refunds cleanly reverse applicable metrics once.
- Totals, discounts, taxes, service charges, and modifier adjustments on POS and public QR orders are computed exclusively server-side from persisted `menu_items`, `menu_item_modifiers`, and `restaurant_settings`.
- State-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`) enforce Origin and Fetch Metadata checks (`ApiResponse.rejectUnsafeMutationOrigin`) and exact CORS origin matching.
- Image/receipt uploads (`UploadService`) verify Base64 payloads via magic-byte inspection (`PNG`/`JPEG`/`WEBP`), enforce the configured `system.maxUploadKb` limit (default 200 KB), sanitize filenames, and prevent path traversal.
- Centralized audit logging (`AuditService` -> `activity_logs`) logs security and administrative events without storing plaintext passwords, session secrets, OTPs, or reset tokens.
- Payment recording handles manual tenders (`cash`, `card`, `upi`, `bank_transfer`, `other`) only; no mock payment gateway is integrated.
