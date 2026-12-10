# DiningOS Architecture Overview

DiningOS is a multi-tenant restaurant management, POS, QR ordering, kitchen display, billing, inventory, and SaaS Super Admin platform.

## 1. Technology Stack

- **Backend:** Java 17+, JDK `com.sun.net.httpserver.HttpServer`, JDBC (`ConnectionPool`), custom JSON parser/serializer (`POSJson`)
- **Database:** MariaDB (InnoDB, `utf8mb4_unicode_ci`)
- **Frontend:** HTML5, Vanilla JavaScript (IIFE module pattern), CSS3 with design tokens, Bootstrap 5.3.3, Bootstrap Icons
- **Static Serving:** XAMPP Apache (`frontend/`) + Backend API on port `8080`

## 2. Layered Backend Structure (`backend/src/diningos/`)

```text
HttpServer (Main.java)
  └─ Request Context Wrapper (X-Request-ID, unhandled error handling)
       └─ Controllers (*Controller.java)  --> JSON parsing, HTTP methods, CORS headers
            └─ Authorization.java       --> Session cookies, RBAC permissions, branch & restaurant isolation
                 └─ Services (*Service.java, StockLedger.java, CustomerLedger.java)
                      └─ Database.inTransaction() / ConnectionPool -> MariaDB
```

### Registered HTTP Contexts (`Main.java`)

- **Auth & Health:** `/api/health`, `/api/auth/login`, `/api/auth/me`, `/api/auth/change-password`, `/api/auth/logout`, `/api/auth/logout-all`, `/api/auth/forgot-password`, `/api/auth/reset-password`
- **Public Onboarding & QR Menu:** `/api/public/applications`, `/api/public/plans`, `/api/public/*` (`QRController::handlePublic`)
- **POS, Tables & Kitchen:** `/api/pos/*` (bootstrap, dining sessions, orders, invoices, payments, refunds/voids), `/api/tables/*`, `/api/reservations/*`, `/api/kitchen/*`, `/api/qr-codes/*`
- **Catalog & Operations:** `/api/categories/*`, `/api/menu-items/*`, `/api/customers/*`, `/api/inventory/*`, `/api/wastage/*`, `/api/recipes/*`, `/api/suppliers/*`, `/api/purchase-orders/*`, `/api/expense-categories/*`, `/api/expenses/*`
- **Management & Insights:** `/api/restaurants/*`, `/api/branches/*`, `/api/staff/*`, `/api/settings/*`, `/api/dashboard/*`, `/api/reports/*`, `/api/notifications/*`, `/api/activity-logs/*`, `/api/uploads/*`
- **SaaS Platform Admin:** `/api/super/*`

## 3. Security, Sessions & Multi-Tenant RBAC

- **Authentication:** Passwords hashed with `PBKDF2WithHmacSHA256` (`PasswordUtil`). Sessions stored as SHA-256 token hashes in `user_sessions` and issued via `HttpOnly` cookies (`POS_SESSION` / `DiningOS` session cookie) with configurable `SameSite` and `Secure`.
- **Rate Limiting & Lockout:** `LoginRateLimiter` enforces IP/email failure windows and exponential lockout. Public QR order submission and password recovery endpoints are also rate-limited.
- **Role-Based Access Control:** 4 roles (`super_admin`, `restaurant_admin`, `cashier`, `kitchen_staff`) mapped across 18 granular permissions in `role_permissions` (including sensitive permissions like `billing.refund_void`, `qr.manage`, `branches.manage`).
- **Tenant & Branch Isolation:** Operational queries filter by authenticated `restaurant_id`, and `Authorization.ensureBranchAccess` restricts branch-assigned staff to their assigned branch (`branch_id`), while Restaurant Admins can switch active branches (`user_sessions.active_branch_id`). Active/suspended restaurant checks reject requests belonging to suspended tenants.

## 4. Unified Dining Session, QR, POS, KDS & Billing Lifecycle

```text
Customer scans Table QR (token lookup in qr_codes)
   │  (Scanning NEVER marks table occupied)
   ▼
Customer starts session (QR name/phone + optional OTP challenge)
   │  (Enforces reservation conflict & same-table active session guest check)
   ▼
First valid Dine-In Order (QR or POS) inside DB transaction (FOR UPDATE lock)
   │  ├─ Creates dining_sessions row (status='active', active_table_id=table_id)
   │  ├─ Promotes phone-matched 'confirmed' reservation -> 'seated'
   │  └─ Sets dining_tables.status = 'occupied'
   ▼
Additional QR Orders & POS Session Items
   │  ├─ Join existing dining_sessions row
   │  ├─ New lines assigned kot_batch = N + 1, kitchen_status = 'pending'
   │  └─ StockLedger deducts recipes idempotently per order_items.inventory_deducted
   ▼
Kitchen Display System (KDS)
   │  └─ Advancing item/order status to ready/completed NEVER releases table_id
   ▼
Consolidated Billing & Full Settlement (POSInvoiceService)
   │  ├─ One active invoice per dining session via invoice_orders + active_session_id
   │  ├─ Partial payments keep table 'occupied' and session 'active'
   │  └─ Full payment atomically: marks invoice 'paid', syncs CustomerLedger,
   │     completes orders & seated reservation, sets dining_sessions.status='closed'
   │     (active_table_id=NULL), and releases table ('available' or 'reserved')
```

## 5. Frontend Architecture (`frontend/`)

- **Core Client (`api-client.js`):** Centralized `fetch` client (`credentials: "include"`) auto-resolving `:8080/api` or `/api` when backend serves port `8080`, handling `401` redirects to `login.html` and forced password changes (`PASSWORD_CHANGE_REQUIRED` -> `password-change.html`).
- **Repositories (`real-repositories.js` / `repository-provider.js`):** Clean repository namespaces (`auth`, `dashboard`, `pos`, `tables`, `reservations`, `menu`, `categories`, `kitchen`, `qr`, `customers`, `inventory`, `recipes`, `purchasing`, `expenses`, `reports`, `branches`, `staff`, `settings`, `superAdmin`, etc.).
- **UI & Shells:** Modular navigation shells (`module-shell.js`, `super-admin-shell.js`), shared UI components (`diningos-ui.js`), design tokens (`diningos-tokens.css`), and domain scripts (`pos.js`, `orders.js`, `qr-menu.js`, `qr-management.js`, `module-pages.js`, `backoffice-pages.js`, `super-admin-pages.js`).
