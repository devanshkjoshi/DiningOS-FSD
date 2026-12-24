# DiningOS API Contract

This document describes the existing Java/MariaDB contracts and the proposed contract shape for modules not yet implemented by the backend.

## Existing contracts

### Authentication

- `POST /api/auth/login`
- `GET /api/auth/me`
- `POST /api/auth/change-password`
- `POST /api/auth/logout`

All authenticated endpoints require `DININGOS_SESSION` through cookie credentials.

### Dashboard

- `GET /api/dashboard`

### POS

- `GET /api/pos/bootstrap`
- `POST /api/pos/orders`
- `GET /api/pos/orders`
- `GET /api/pos/orders/{id}`
- `POST /api/pos/orders/{id}/status`
- `POST /api/pos/orders/{id}/invoice`
- `GET /api/pos/invoices/{id}`
- `POST /api/pos/invoices/{id}/payments`

### Super Admin

- `GET /api/restaurants`
- `POST /api/restaurants`

## Existing response conventions

Success:

```json
{
  "success": true,
  "message": "Optional success message",
  "data": {}
}
```

Error:

```json
{
  "success": false,
  "code": "ERROR_CODE",
  "message": "Human-readable error"
}
```

## Proposed frontend repository methods

### Kitchen

- `kitchen.listActive()`
- `kitchen.updateStatus(orderId, status)`

Demo status values:

- `pending`
- `accepted`
- `preparing`
- `ready`
- `completed`
- `cancelled`

### Menu and categories

- `menuItems.list(filters)`
- `menuItems.get(id)`
- `menuItems.create(payload)`
- `menuItems.update(id, payload)`
- `menuItems.remove(id)`
- `categories.list(filters)`
- `categories.create(payload)`
- `categories.update(id, payload)`
- `categories.remove(id)`

### Tables

- `tables.list(filters)`
- `tables.get(id)`
- `tables.create(payload)`
- `tables.update(id, payload)`
- `tables.remove(id)`

### Reservations and customers

- `reservations.list(filters)`
- `reservations.get(id)`
- `reservations.create(payload)`
- `reservations.update(id, payload)`
- `reservations.remove(id)`
- `customers.list(filters)`
- `customers.get(id)`
- `customers.create(payload)`
- `customers.update(id, payload)`
- `customers.remove(id)`

### Staff and settings

- `staff.list(filters)`
- `staff.create(payload)`
- `staff.update(id, payload)`
- `staff.remove(id)`
- `settings.get()`
- `settings.update(payload)`

### Reports

- `reports.getSales(filters)`

### QR ordering demo repository

The QR Ordering page uses `assets/js/services/mock/qr-repository.js`, separate from
the shared restaurant demo dataset. Its demo state is stored in
`localStorage` under `diningos_qr_demo_state`.

- `list()` synchronizes one restaurant-wide code and one code per current table.
- `getUrl(code)` creates the public `qr-menu.html?token=...` URL.
- `regenerate(id)` replaces the opaque token; previously printed URLs stop resolving.
- `setActive(id, active)` enables or disables public resolution.
- `resolveToken(token)` resolves the restaurant and optional table from the saved code.
- `getCustomerSession(context)` and `saveCustomerSession(context, customer)` persist the
  registration-first customer session for that QR token, restaurant, and table.
- `submitDemoOrder(payload)` stores browser-only orders associated with the customer
  session; `listCustomerOrders(session, context)` returns that session's orders.
- `advanceDemoOrderStatus(reference, sessionId)` and
  `updateDemoOrderStatus(reference, sessionId, status)` simulate status progression.

The token is randomly generated and persisted by the browser demo. It is not a
session credential. The public menu receives no trusted restaurant or table ID in
its URL and requires no Restaurant Admin login. A first visit shows customer
registration before the menu; the demo validates a name and a 10-digit Indian
mobile number. The customer and session-scoped order history persist in browser
`localStorage` so a refresh restores the visit. This browser-only demo persistence
is not authentication and must not be used as proof of identity. QR scans, order
placement, and status changes are simulated; demo orders are not sent to the Java
API, kitchen, or restaurant staff. No payment is processed.

## Proposed future HTTP contract

The Java backend should use the existing success/error envelope where practical:

- `GET` collections support `page`, `limit`, `search`, status/date filters and return pagination metadata.
- IDs are positive integers.
- Timestamps use ISO-style strings or Java timestamp strings, not browser-generated numbers.
- Monetary values are JSON decimal numbers or strings and must be validated independently on the backend.
- Dates use `YYYY-MM-DD`.
- Every write requires authentication and restaurant scoping.
- Demo repository responses marked `demo: true` are not production API responses.

### Proposed QR ordering endpoints (not implemented)

- `GET /api/qr-codes` — Restaurant Admin only; derive restaurant scope from the
  authenticated session and return that restaurant's QR records and public URLs.
- `POST /api/qr-codes` — Restaurant Admin only; accept `scope` and, for table
  codes, a table reference. The server must verify that the table belongs to the
  authenticated restaurant; never accept a frontend-supplied restaurant ID as
  authority.
- `PATCH /api/qr-codes/{id}` — Restaurant Admin only; activate or deactivate a
  restaurant-scoped code.
- `POST /api/qr-codes/{id}/regenerate` — Restaurant Admin only; revoke the old
  opaque token and return the new public URL.
- `GET /api/public/menu/{opaqueToken}` — unauthenticated public read; resolve
  restaurant, table context, categories, and available items from the token.
- `POST /api/public/customer-sessions` — accept the QR token, customer name, and
  mobile number to begin a customer visit. In production, require mobile OTP
  verification before treating the number as an identity; return an OTP challenge,
  not order access.
- `POST /api/public/customer-sessions/verify` — accept the challenge reference and
  OTP. On success, issue a short-lived, opaque session in a `Secure`, `HttpOnly`,
  appropriately `SameSite` cookie. Never put this session credential in a QR URL,
  query string, or browser-readable storage.
- `POST /api/public/orders` — require the verified customer session and accept the
  opaque QR token, item references, quantities, modifiers, and optional order/item
  notes. Resolve restaurant/table from the QR token and customer from the session;
  recalculate prices and totals on the server. Ignore any browser-supplied
  restaurant/table IDs and never accept mobile number alone as authorization.
- `GET /api/public/orders` — require the verified customer session and return that
  session's orders for the current restaurant visit, including item summaries,
  table, placement time, status, and totals. Support multiple orders per visit.
- `GET /api/public/orders/{opaqueReference}` — optional detail/status lookup, still
  scoped to the verified session that owns the order. An unguessable reference by
  itself must not grant access to another customer's order.

The production ordering session should retain the QR-resolved restaurant and
optional table context through registration, menu browsing, checkout, and order
tracking. Statuses are `placed`, `accepted`, `preparing`, `ready`, `completed`,
and `cancelled`; the server must enforce valid transitions. Reopening past orders
must use the verified session or another verified customer identity flow, never a
mobile-number-only lookup. These endpoints and server-side order submission
behaviors are design notes only and are not provided by the Java backend.
