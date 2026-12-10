# DiningOS Restaurant ERP & SaaS Platform

DiningOS is a multi-tenant Restaurant ERP and Super Admin SaaS platform built with Java 17 (`HttpServer` + raw JDBC + MariaDB Connector/J), MariaDB, and static HTML5 / Bootstrap 5.3.3 / Vanilla JavaScript.

## Architecture

- **Backend (`backend/src/diningos/`)**: Modular `Controller -> Service -> Database/Ledger` Java 17 services served over JDK `HttpServer` with a bounded thread pool (`DININGOS_HTTP_THREADS`) and pure-Java bounded JDBC `ConnectionPool` (`DININGOS_DB_POOL_SIZE`).
- **Database (`database/migrations/`)**: Versioned MariaDB SQL migrations managed by `MigrationRunner` (`V1__baseline.sql`, `V2__complete_platform_schema.sql`, `V3__integrity_and_security_fixes.sql`).
- **Frontend (`frontend/`)**: Static HTML/CSS/JS unified through `DiningOSApiClient`, `DiningOSRealRepositories`, `DiningOSRepositories`, `DiningOSLayout`, and `DiningOSUI`. All mock repositories have been removed.

## Requirements

- JDK 17+
- MariaDB / MySQL-compatible server (e.g., XAMPP MariaDB on port `3307`)
- MariaDB Connector/J (`backend/lib/mariadb-java-client-4.0.0.jar`)
- Isolated database (`diningos_dev` for development, `diningos` for production)

## Setup & Database Migration

1. Ensure your MariaDB server is running and create the development database if empty:
   ```sql
   CREATE DATABASE IF NOT EXISTS diningos_dev CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```
2. Apply migrations (`V1__baseline.sql`, `V2__complete_platform_schema.sql`, and `V3__integrity_and_security_fixes.sql`) from `backend/`:
   ```sh
   ./migrate.sh apply
   ```
   (If upgrading an existing V1-verified schema where tables already exist, first confirm V1 is marked cleanly via `./migrate.sh mark-baseline`, then run `./migrate.sh apply` to apply `V2` and `V3`.)
3. Seed the initial Super Admin account from `backend/`:
   ```sh
   ./seed-super-admin.sh
   ```
   Set `DININGOS_SUPER_ADMIN_EMAIL` and `DININGOS_SUPER_ADMIN_PASSWORD` (or generate/configure via environment variables; never commit credentials).
4. Start the Java API from `backend/`:
   ```sh
   ./run.sh
   ```
   Health check: `GET http://127.0.0.1:8080/api/health`.

## Restaurant Onboarding

1. Sign in as `super_admin` at `frontend/login.html` -> redirects to `frontend/super-admin.html`.
2. Navigate to **Add Restaurant** (`super-onboarding.html`), fill restaurant & admin details, select a subscription plan (`Trial`, `Monthly Pro`, `Annual Enterprise`, etc.), and submit.
3. The backend atomically provisions the restaurant tenant, default `Main Branch`, initial subscription, default `restaurant_settings`, and initial `restaurant_admin` user with `must_change_password=1` and displays the one-time temporary password.
4. Restaurant Admins sign in, set a permanent password (`password-change.html`), configure branches/staff/menu/tables/settings, and print table QR posters (`qr-management.html`).

## Modules Implemented

- **Authentication & RBAC**: Login, logout, logout all devices, forgot/reset password, forced password reset, role + permission enforcement (`super_admin`, `restaurant_admin`, `cashier`, `kitchen_staff`).
- **Super Admin Console (`super-*.html`)**: Platform dashboard, analytics + CSV, restaurant directory/edit/status/users, provisioning, applications review, subscription plans CRUD, subscriptions & renewals, platform invoices & manual payment recording, platform users & super admins, support tickets, broadcast notifications, audit logs, platform settings & runtime system info.
- **Restaurant Operations**: Branches & branch switching, employees & temp password reset, categories, menu items & modifiers + image upload, tables & reservations, POS (dine-in/takeaway/delivery, modifiers, server-side tax/totals, immediate or deferred payment), orders (search/filter/pagination, add items, print/void invoices, refund payments), Kitchen Display System (`kitchen.html`), QR management (PNG/SVG/PDF/print) & Public QR Menu (`qr-menu.html` with OTP option & live polling).
- **Back Office & Analytics**: Ingredients, branch stock, stock movements, wastage, recipes & cost-per-serving + automatic idempotent recipe deduction on accepted/completed orders, suppliers, purchase orders & stock receiving, expense categories & expenses, customer CRM & paid visit rollups, reports & CSV export, centralized audit logs & in-app notifications.

## Environment Variables & LAN QR Setup

- **Customer-Facing QR Base URL (`DININGOS_PUBLIC_BASE_URL`):**
  Customer-facing QR codes never encode `localhost` or `127.0.0.1`. On macOS + XAMPP (`Listen 80`), find your Mac's Wi-Fi LAN IP and configure `backend/.env`:
  ```sh
  ipconfig getifaddr en0
  ```
  Then set in `backend/.env` (development):
  ```env
  DININGOS_API_HOST=0.0.0.0
  DININGOS_PUBLIC_BASE_URL=http://<YOUR_MAC_LAN_IP>/diningos/frontend
  ```
  In production, set `DININGOS_PUBLIC_BASE_URL=https://your-domain.com` (and explicit `DININGOS_ALLOWED_ORIGINS=https://your-domain.com`, keeping `DININGOS_API_HOST=127.0.0.1` behind your reverse proxy). Existing `qr_codes.token` values remain valid whenever the base URL changes — open **QR Ordering** (`qr-management.html`) and click **Refresh URLs** to update QR graphics.

- Configure external delivery webhooks (`DININGOS_EMAIL_WEBHOOK_URL` / `DININGOS_SMS_WEBHOOK_URL`) for production password-recovery email and QR SMS OTP delivery; see [DATABASE_ENVIRONMENTS.md](./DATABASE_ENVIRONMENTS.md).
- Database & environment variables: [DATABASE_ENVIRONMENTS.md](./DATABASE_ENVIRONMENTS.md)
- Schema migrations: [MIGRATIONS.md](./MIGRATIONS.md)
- Security architecture: [SECURITY_ARCHITECTURE.md](./SECURITY_ARCHITECTURE.md)
- Backend API endpoints: [frontend/docs/API_CONTRACT.md](./frontend/docs/API_CONTRACT.md)
- Frontend module architecture: [frontend/docs/FRONTEND_ARCHITECTURE.md](./frontend/docs/FRONTEND_ARCHITECTURE.md)
