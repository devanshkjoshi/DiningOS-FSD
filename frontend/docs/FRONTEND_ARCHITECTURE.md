# DiningOS Frontend Architecture

## Scope

This frontend remains a static HTML, Bootstrap 5, Bootstrap Icons and vanilla JavaScript application served through XAMPP. The Java HttpServer and MariaDB backend remain unchanged.

## Active frontend

The only active frontend is:

- `/Applications/XAMPP/htdocs/diningos`

Existing routes must be preserved:

- `login.html`
- `password-change.html`
- `dashboard.html`
- `pos.html`
- `orders.html`
- `super-admin.html`

## Shared assets

- `assets/css/diningos-tokens.css` contains design tokens.
- `assets/css/diningos-layout.css` contains sidebar, topbar and page layout.
- `assets/css/diningos-components.css` contains reusable buttons, fields, tables, badges and modals.
- `assets/css/app.css` is the login/shared stylesheet entry point.
- `assets/js/components/diningos-ui.js` provides status badges, toast notifications, confirmations and loading/empty markup.
- `assets/js/components/diningos-layout.js` provides shared navigation and mobile sidebar behavior.

## Repository separation

UI pages should depend on `DiningOSRepositories`, not directly on fetch calls or mock arrays.

- `assets/js/services/api/api-client.js`
  - Cookie-credentialed API client.
  - HTTP and error normalization.
- `assets/js/services/repositories/real-repositories.js`
  - Authentication.
  - Dashboard.
  - POS.
  - Orders.
  - Invoices.
  - Payments.
  - Restaurant provisioning.
- `assets/js/services/repositories/mock-repositories.js`
  - Kitchen demo.
  - Menu and category demo.
  - Table demo.
  - Reservation demo.
  - Customer demo.
  - Staff demo.
  - Settings demo.
  - Report demo.
- `assets/js/services/repositories/repository-provider.js`
  - Single UI-facing repository registry.
  - Selects real repositories for backend-supported modules.
  - Selects mock repositories only for unsupported modules.
- `assets/js/services/mock/qr-repository.js`
  - Separate browser-only QR token and demo-order namespace.
  - Public menu context is resolved from an opaque QR token, not URL-supplied table IDs.
  - QR menu routes do not load or require Restaurant Admin authentication.

## Demo data

The unsupported-module datasets use `localStorage` under `diningos_demo_state`. Demo values are persistent in a browser but are not authentication state. Password and session tokens must never be stored here.

QR management data and demo QR orders use the separate `diningos_qr_demo_state`
key. The public `qr-menu.html` route is intentionally unauthenticated; QR
submission is browser-only and is not connected to the Java order API.

`DiningOSMockData.reset()` restores the stable demo dataset.

## Adding a future page

1. Include the shared CSS entry point.
2. Include the UI and layout scripts.
3. Render the shared sidebar.
4. Depend on `DiningOSRepositories`.
5. Use the real repository once a Java endpoint exists.
6. Remove the mock implementation only after its backend contract is verified.
