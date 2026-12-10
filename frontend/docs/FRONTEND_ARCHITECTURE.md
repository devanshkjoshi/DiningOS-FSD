# DiningOS Frontend Architecture

## Scope

Static HTML5, CSS3, Bootstrap 5.3.3, Bootstrap Icons, and modular vanilla JavaScript served from `/Applications/XAMPP/htdocs/diningos/frontend`. All pages connect directly to the Java 17 backend over credentialed cookies (`DININGOS_SESSION` for staff, `DININGOS_QR_SESSION` for public QR guests). All mock datasets and browser-only `localStorage` repositories have been removed.

## Core Infrastructure

- **API Client (`assets/js/services/api/api-client.js`)**:
  - Dynamically resolves API base URL via `window.DININGOS_API_BASE`, `<meta name="diningos-api-base">`, `/api` (if served on port 8080), or `${protocol}//${host}:8080/api`.
  - Exposes `get`, `post`, `put`, `patch`, `del`, `qs`, and CSV response handling, with automatic redirect on 401 (`login.html`) and `PASSWORD_CHANGE_REQUIRED` (`password-change.html`) unless `skipAuthRedirect` is passed.
- **Repositories (`assets/js/services/repositories/real-repositories.js` + `repository-provider.js`)**:
  - Single unified `DiningOSRepositories` registry covering `auth`, `dashboard`, `branches`, `staff`, `categories`, `menuItems`, `tables`, `reservations`, `customers`, `pos`, `orders`, `invoices`, `kitchen`, `qrCodes`, `publicQr`, `inventory`, `recipes`, `suppliers`, `purchaseOrders`, `expenseCategories`, `expenses`, `reports`, `settings`, `notifications`, `activityLogs`, `restaurants`, and `superAdmin`.
- **UI & Shell (`assets/js/components/diningos-ui.js`, `diningos-layout.js`, `module-shell.js`, `super-admin-layout.js`, `super-admin-shell.js`)**:
  - Enforces permission- and role-aware navigation visibility and route guards.
  - Provides branch switching selector, notification bell drawer, global "Sign out all devices", non-blocking toast notifications, loading/empty states, and `DiningOSUI.confirmDialog` / `DiningOSUI.promptDialog` (replacing native `confirm()` / `prompt()`).
  - Responsive `.dos-app` / `.dos-main` layout including POS mobile/tablet (`768px–991px`) drawer support (`app.css`, `diningos-layout.css`).

## Page Groups

- **Auth & Public Registration**: `login.html`, `apply.html`, `forgot-password.html`, `password-change.html`, `session-expired.html`, `unauthorized.html`.
- **Core Restaurant Operations**: `dashboard.html`, `pos.html`, `orders.html`, `kitchen.html` (`module-pages.js`).
- **Catalog, Floor & Guests**: `menu.html`, `categories.html`, `tables.html`, `reservations.html`, `customers.html`, `staff.html`, `reports.html`, `settings.html`, `qr-management.html` (`qr-management.js` PNG/SVG/PDF/print).
- **Public Guest Experience**: `qr-menu.html` (`qr-menu.js`, live menu/modifiers/images, OTP challenge modal, server checkout, polling order tracker).
- **Back Office (`backoffice-pages.js`)**: `branches.html`, `inventory.html`, `recipes.html`, `suppliers.html`, `purchase-orders.html`, `expenses.html`, `activity-logs.html`.
- **Super Admin Console (`super-admin-pages.js`)**: `super-admin.html`, `super-analytics.html`, `super-restaurants.html`, `super-onboarding.html`, `super-applications.html`, `super-restaurant-activity.html`, `super-plans.html`, `super-subscriptions.html`, `super-renewals.html`, `super-payments.html`, `super-invoices.html`, `super-users.html`, `super-admin-accounts.html`, `super-notifications.html`, `super-support.html`, `super-audit.html`, `super-settings.html`, `super-branding.html`, `super-system.html`.
