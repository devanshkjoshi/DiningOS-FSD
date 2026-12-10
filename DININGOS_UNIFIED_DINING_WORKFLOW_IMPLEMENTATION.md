# DiningOS — Unified QR Ordering, Dining Session, Table Management, POS, Invoice & Payment Implementation Report

> **Scope & Verification Status:** All backend, schema, and frontend changes listed below are **implemented in source code** and validated statically (`javac -Xlint:unchecked`, `node --check`, `bash -n`, and SQL/symbol consistency inspection). In accordance with project constraints, **no tests, runtime HTTP requests, SQL migrations, or MariaDB queries were executed**, so end-to-end runtime and database execution remain **unverified at runtime** until you apply `V4` and restart DiningOS.

---

## 1. Existing Architecture Retained

No technology stack changes were introduced. The implementation preserves DiningOS's existing stack and conventions:
- **Backend:** Java 17+, JDK built-in `HttpServer`, JDBC with `ConnectionPool`, existing `Controller -> Service -> Database.inTransaction` architecture, `POSJson` / `ApiResponse` / `HttpUtil` / `Authorization` utilities.
- **Database:** MariaDB (XAMPP / InnoDB / `utf8mb4_unicode_ci`) + `MigrationRunner` versioned migrations (`V1`–`V3` preserved untouched).
- **Frontend:** HTML5, Vanilla JS, Bootstrap 5.3.3, Bootstrap Icons, `DiningOSApiClient`, `DiningOSRepositories`, `DiningOSUI`, `DiningOSModuleShell`, `DiningOSLayout`.

---

## 2. Files Created & Modified

### Created Files
- [`database/migrations/V4__unified_dining_sessions.sql`](database/migrations/V4__unified_dining_sessions.sql) — Schema migration adding `dining_sessions`, `invoice_orders`, `orders` session/QR/discount columns, `order_items` KDS round tracking, `qr_customer_sessions.dining_session_id`, and `invoices` consolidated session uniqueness (`uq_inv_active_session` replacing `uq_invoice_order`), plus safe idempotent backfills.
- [`backend/src/diningos/DiningSessionService.java`](backend/src/diningos/DiningSessionService.java) — Core active dining session lifecycle service (locking, opening/joining, QR guest authorization check, active table session inspection, session item appends, atomic settlement closure, empty-session cancellation).
- [`DININGOS_UNIFIED_DINING_WORKFLOW_IMPLEMENTATION.md`](DININGOS_UNIFIED_DINING_WORKFLOW_IMPLEMENTATION.md) — This implementation & deployment report.

### Modified Backend Files
- [`backend/src/diningos/QRService.java`](backend/src/diningos/QRService.java) — Fixed `logoutCustomerSession` (`session_token_hash`), guarded `ensureCodesSynced` null `branchId`, integrated reservation & active dining session checks into `resolvePublicMenu` / `startCustomerSession` / `submitPublicOrder`, prevented stale closed cookies from ordering onto a new table visit, and scoped `listPublicOrders` cleanly to `dining_session_id` / session billing summary.
- [`backend/src/diningos/POSService.java`](backend/src/diningos/POSService.java) — Updated `/api/pos/bootstrap` to return all non-inactive tables (`available`, `occupied`, `reserved`) enriched with `activeSessionId`, `activeSessionNumber`, guest details, order counts, bill totals, consolidated invoice/payment status, and timezone-aware today's reservation summary.
- [`backend/src/diningos/POSOrderService.java`](backend/src/diningos/POSOrderService.java) — Integrated `ReservationService.validateTableReservationForOrder`, `DiningSessionService.openOrJoinInTx`, `qr_customer_session_id` tracking, persisted `discount_type` & `discount_value` with exact recalculation on `appendLinesInTx` (fixing hardcoded `"fixed"`), `kot_batch` / `kitchen_status = 'pending'` tracking for newly appended items, and safe status re-entry (`ready -> preparing`) for new kitchen rounds.
- [`backend/src/diningos/POSReadService.java`](backend/src/diningos/POSReadService.java) — **Removed** unconditional table release on order `completed` status (KDS completion no longer frees occupied tables); restricted cancellation release via `DiningSessionService.cancelEmptySessionIfNeededInTx` (only when zero non-cancelled orders & zero active invoices remain); synchronized `order_items.kitchen_status`; updated `invoiceSummary` lookup via `invoice_orders` + `dining_session_id`.
- [`backend/src/diningos/POSInvoiceService.java`](backend/src/diningos/POSInvoiceService.java) — Implemented consolidated session invoice generation/sync (`createForSession`, `createOrSyncForSessionInTx`, `invoice_orders`), delegated dine-in single-order `/invoice` calls to consolidated session billing, wired atomic session closure & table release into `recordPaymentInTx` upon full payment, cleared `active_session_id` on `voidInvoice` (enabling void-and-reissue without corrupting table state), and kept refunds/voids isolated from table occupancy.
- [`backend/src/diningos/CustomerLedger.java`](backend/src/diningos/CustomerLedger.java) — Updated `syncInvoiceCustomerMetrics` to resolve `COALESCE(ds.customer_id, o.customer_id)` so consolidated session invoices credit and reverse customer visits & lifetime spend accurately.
- [`backend/src/diningos/KitchenService.java`](backend/src/diningos/KitchenService.java) — Included `diningSessionId`, `diningSessionNumber`, `kitchenStatus`, `kotBatch`, and active item-level kitchen filtering so appended item rounds appear cleanly without duplicating prior items.
- [`backend/src/diningos/TableService.java`](backend/src/diningos/TableService.java) — Enriched `list` and `get` with active dining session, guest details, active order count, and bill/invoice metrics; guarded `update` and `delete` against modifying/removing tables with active dining sessions.
- [`backend/src/diningos/ReservationService.java`](backend/src/diningos/ReservationService.java) — Added restaurant-timezone reservation conflict enforcement (`validateTableReservationForOrder`), safe phone-matched promotion (`promoteMatchingConfirmedReservationToSeated`), session completion hook (`completeSeatedReservationsForTable`), reservation-aware release helper (`determineTableReleaseStatus`), and active-session guard in `releaseReservedTableIfIdle`.
- [`backend/src/diningos/POSController.java`](backend/src/diningos/POSController.java) — Registered `/api/pos/tables/{id}/active-session`, `/api/pos/dining-sessions/{id}`, `/api/pos/dining-sessions/{id}/items`, `/api/pos/dining-sessions/{id}/invoice`, and `/api/pos/dining-sessions/{id}/close`.

### Modified Database Documentation & Fresh Setup Files
- [`database/DiningOS_Fresh_Setup.sql`](database/DiningOS_Fresh_Setup.sql) — Consolidated through V4 (`dining_sessions`, `invoice_orders`, updated `orders`, `order_items`, `invoices`, `qr_customer_sessions`, and V4 entry in `schema_migrations`).
- [`database/DiningOS_SCHEMA_RECONCILIATION.md`](database/DiningOS_SCHEMA_RECONCILIATION.md) — Updated checksums (`V1`–`V4`), 51-table inventory, V4 changes, and clean-install vs upgrade commands.

### Modified Frontend Files
- [`frontend/assets/js/services/repositories/real-repositories.js`](frontend/assets/js/services/repositories/real-repositories.js) — Added `pos.tableActiveSession`, `pos.getDiningSession`, `pos.addSessionItems`, `pos.generateSessionInvoice`, and `pos.closeSession`.
- [`frontend/pos.html`](frontend/pos.html) & [`frontend/assets/js/pos.js`](frontend/assets/js/pos.js) — Added visual available/occupied/reserved table chip selector, `?tableId=` deep-link support, unified **Active Dining Session** panel showing all QR & POS orders, items/modifiers/KDS rounds, inline **Add Items to Session**, **Generate/Sync Consolidated Bill**, inline **Record Payment** (partial & full settlement with automatic table release), refund/void actions (permission-gated), print receipt, and manual session close.
- [`frontend/orders.html`](frontend/orders.html) & [`frontend/assets/js/orders.js`](frontend/assets/js/orders.js) — Added dynamic modifier checkboxes (`#addMenuItemModifiers`) to `#addItemsModal`, displayed `diningSessionNumber`, `kotBatch`/`kitchenStatus` badges, POS deep-link, consolidated `includedOrders` & frozen `invoice_items` in invoice modal, and settlement toast feedback.
- [`frontend/assets/js/module-pages.js`](frontend/assets/js/module-pages.js) — Updated `initTables` to show active dining session, guest details, active order count, current bill total, invoice status, and `Open in POS` button; updated `initKitchen` to show `source` (`QR`/`POS`), `diningSessionNumber`, `Round #N` item badges, and `Finish Prep` action label.
- [`frontend/assets/js/qr-menu.js`](frontend/assets/js/qr-menu.js) — Added reserved-table, active-session, and closed-session notices on onboarding, live dining-session bill banner in `My Orders`, and aligned preview tax math with backend `POSBilling`.

---

## 3. Session Data Model (`dining_sessions`)

- **Core Table:** `dining_sessions` tracks `(id, restaurant_id, branch_id, table_id, active_table_id, session_number, status ['active','closed','cancelled'], customer_id, guest_name, guest_phone, opened_at, closed_at, created_by, closed_by, created_at, updated_at)`.
- **Strict Concurrency & DB Uniqueness:** `active_table_id` stores `table_id` while `status = 'active'` and is set to `NULL` when `'closed'` or `'cancelled'`, enforced by `UNIQUE KEY uq_ds_active_table (active_table_id)`. Together with `SELECT ... FROM dining_tables ... FOR UPDATE` and `SELECT ... FROM dining_sessions ... FOR UPDATE`, MariaDB guarantees at most one active dining session per table at any time while preserving all historical sessions.
- **Links:**
  - `orders.dining_session_id` links multiple QR and POS orders into one dining visit.
  - `orders.qr_customer_session_id` & `qr_customer_sessions.dining_session_id` bind customer browser sessions to the specific dining visit.
  - `orders.discount_type` & `orders.discount_value` preserve exact discount semantics across item additions.

---

## 4. Table Lifecycle Transitions

| Trigger | Table Status Transition | Session State | Notes |
| :--- | :--- | :--- | :--- |
| QR scanned / customer OTP session started | Unchanged | Unchanged | Scanning never locks or occupies a table. |
| First valid dine-in order (QR or POS) | `available` / `reserved` -> `occupied` | `active` created | Checks reservations first; promotes matching reservation to `seated`. |
| Additional QR order or POS session items | Remains `occupied` | Remains `active` | Joins same `dining_sessions.id`. |
| KDS advances `pending -> accepted -> preparing -> ready -> completed` | **Remains `occupied`** | **Remains `active`** | Unconditional release removed from `POSReadService.updateStatus`. |
| Admin generates consolidated invoice | Remains `occupied` | Remains `active` | Invoice links all non-cancelled session orders via `invoice_orders`. |
| Partial payment / failed validation | Remains `occupied` | Remains `active` | Invoice becomes `partially_paid`; balance remains due. |
| Full settlement (`POST /api/pos/invoices/{id}/payments`) | `occupied` -> `available` (or `reserved` if imminent booking) | `closed` (`active_table_id=NULL`) | Atomic completion of remaining orders, session close, CRM update & table release. |
| Order cancelled (`POSReadService.updateStatus`) | Only if session empty & 0 active invoices | Cancelled only if empty | Blocked if order is already included on an active invoice. |
| Void invoice / refund payment | Unchanged | Unchanged | Preserves table & session integrity; clears `active_session_id=NULL` on void so corrected invoice can be issued. |

---

## 5. QR / POS Integration & Security Measures

- **Same-Table Visit Isolation:** When a table already has an `'active'` `dining_sessions` row, `QRService.startCustomerSession` and `DiningSessionService.openOrJoinInTx` allow continuing via the same `qr_customer_sessions.dining_session_id`, matching `customer_id`, or matching normalized `guest_phone`, while rejecting different guest phones with `409 Conflict` so unauthorized scanners cannot hijack an active dining table or view another customer's orders.
- **Post-Settlement Cookie Safety:** Once a dining session is closed (`status='closed'`), `QRService.resolvePublicMenu` detects that `qr_customer_sessions.dining_session_id` no longer matches an active session (`sessionClosed = true`), clears onboarding continuity for ordering onto a new guest's visit, and `submitPublicOrder` rejects submissions on closed sessions.
- **Server-Side Authorization & Tenant Isolation:** Every table, dining session, order, invoice, payment, and KDS endpoint verifies `restaurant_id`, branch ownership (`Authorization.ensureBranchAccess`), RBAC roles/permissions (`orders.manage`, `billing.manage`, `billing.refund_void`, `kitchen.manage`, `tables.manage`), and recalculates all item, modifier, discount, service charge, and tax math authoritatively on the server via `POSBilling`.
- **QR Bug Fixes:** `QRService.logoutCustomerSession` now executes `DELETE FROM qr_customer_sessions WHERE session_token_hash=?` (logging failures via `AppLog`), and `QRService.ensureCodesSynced` safely binds `Types.BIGINT` NULL when `branchId == null`.

---

## 6. Consolidated Invoice & Payment Settlement Behavior

- **`invoices` & `invoice_orders`:** `V4` adds `idx_invoices_order`, drops the legacy `UNIQUE KEY uq_invoice_order` constraint, adds `dining_session_id` + `active_session_id` (`UNIQUE KEY uq_inv_active_session`), and introduces `invoice_orders (invoice_id, order_id)`.
- **Idempotency & Sync:** Repeated calls to `POST /api/pos/dining-sessions/{id}/invoice` return the existing active consolidated invoice if unchanged, or safely update it if new unbilled orders were added prior to settlement (`unpaid` or upward total >= already recorded payments). Voiding sets `status='void'` and `active_session_id=NULL`, allowing re-issuance.
- **Atomic Settlement (`POSInvoiceService.recordPaymentInTx`):** Within one DB transaction with `FOR UPDATE` locks on `invoices`, `dining_sessions`, and `dining_tables`, full payment marks the invoice `paid`, credits `customers.total_visits` & `lifetime_spend` once (`CustomerLedger.syncInvoiceCustomerMetrics`), marks remaining non-cancelled session orders `completed` + deducts any remaining undeducted recipes, completes matched `seated` reservations, closes `dining_sessions`, releases `dining_tables.status` (`available` or `reserved`), and writes full audit logs. *(Note: upfront `collectPaymentNow` at initial `dine_in` order creation pays the invoice while leaving the new `'pending'` order on KDS and the table `'occupied'` until staff closes the session after dining.)*

---

## 7. KDS & Reservation Integration

- **KDS (`KitchenService`, `POSOrderService`, `module-pages.js`):** New order items appended to an open order receive `kot_batch = MAX(kot_batch) + 1` and `kitchen_status = 'pending'` without resetting `order_items.inventory_deducted` on prior items (`StockLedger.deductRecipesForOrder` still runs per `inventory_deducted=0` line). If an order was already `ready`, adding a new round moves `orders.status` back to `preparing` so KDS visibly displays `Round #N` without duplicating earlier items.
- **Reservations (`ReservationService`):** Both QR and POS dine-in order creation call `validateTableReservationForOrder` (evaluating restaurant timezone `ZoneId` against today's `pending`/`confirmed`/`seated` bookings within `[start - 60m, end]`), blocking conflicting tables while allowing phone-matched guests and promoting matched `confirmed` reservations to `seated`. Closing a session only marks `seated` reservations `completed` and checks whether another imminent confirmed booking should hold the table as `reserved`.

---

## 8. Migration & Startup Instructions (Manual)

### Database Schema Verification (`V4`)
`V4__unified_dining_sessions.sql` SHA-256 checksum:
```text
7c3bf00ef0d76488052f6e380fe80100b58526725b6f3717bf05cedce4401145
```

Because `V4__unified_dining_sessions.sql` contains `DROP INDEX uq_invoice_order` (required to enable consolidated session billing and void-and-reissue invoices), `MigrationRunner` classifies V4 as requiring explicit checksum approval on an existing V1–V3 database (`diningos_fresh`):

1. **Upgrade existing `diningos_fresh` database from V3 to V4:**
   ```sh
   cd /Applications/XAMPP/xamppfiles/htdocs/diningos/backend
   ./migrate.sh apply --approve-destructive V4 7c3bf00ef0d76488052f6e380fe80100b58526725b6f3717bf05cedce4401145
   ```
   *(Alternatively, for a brand-new empty database, import the updated [`database/DiningOS_Fresh_Setup.sql`](database/DiningOS_Fresh_Setup.sql) in phpMyAdmin, which already includes V1–V4 DDL and `schema_migrations` V1–V4 checksums.)*

2. **Restart DiningOS backend server:**
   ```sh
   cd /Applications/XAMPP/xamppfiles/htdocs/diningos/backend
   ./run.sh
   ```

---

## 9. Static Validation Results

Executed in workspace without touching MariaDB or running test suites:
- **Java compilation:** `javac -Xlint:unchecked -cp "$JAR" -d out src/diningos/*.java` -> **Exited `0`** (zero errors, zero unchecked warnings).
- **Shell scripts:** `bash -n migrate.sh run.sh seed-super-admin.sh` -> **Exited `0`**.
- **JavaScript syntax:** `node --check` passed cleanly on `pos.js`, `orders.js`, `module-pages.js`, `qr-menu.js`, and `real-repositories.js`.
- **Stale reference scan:** `grep` confirmed zero remaining code references to `uq_invoice_order` and confirmed `QRService.java` uses `session_token_hash` consistently.

---

## 10. Remaining Limitations (To Verify After Restart / Next Scope)

1. **Runtime & MariaDB Verification Pending:** Live SQL execution of `V4__unified_dining_sessions.sql`, end-to-end HTTP flows, and phpMyAdmin schema inspection have **not** been executed in this session per strict read-only DB constraints.
2. **Restaurant-Wide QR Scope (`scope='restaurant'`):** Orders placed via a restaurant-wide QR token have `table_id = NULL` (`takeaway`), so they are tracked via `qr_customer_sessions` as takeaway orders rather than table-bound `dining_sessions`.
3. **Standalone Non-Session Invoicing (`takeaway` / `delivery`):** Takeaway and delivery orders continue using standalone 1-order invoices via `orders.html` or `collectPaymentNow` (`dining_session_id = NULL`), without table occupancy involvement.
4. **External SMS Gateway:** QR OTP verification relies on `DININGOS_DEV_OTP_ECHO=true` in local `.env` unless external SMS provider credentials are configured.
