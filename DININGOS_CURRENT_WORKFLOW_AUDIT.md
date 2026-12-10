# DiningOS — Current QR Ordering, Table Management & POS Workflow Audit

> **Audit Scope & Methodology:** Read-only static code inspection of the DiningOS repository (`/Applications/XAMPP/xamppfiles/htdocs/diningos`). No files were modified, no SQL or tests were executed, and no runtime/database state was altered. All findings cite observed source paths, JS functions, Java methods, API routes, and SQL schema definitions. Items whose runtime behavior cannot be established solely from static analysis are explicitly classified as `RUNTIME UNVERIFIED`.

---

## Classification Legend

| Label | Meaning |
| :--- | :--- |
| **`IMPLEMENTED`** | Present in frontend/backend/schema and correctly connected end-to-end. |
| **`PARTIALLY IMPLEMENTED`** | Some logic exists, but parts of the workflow or UI/DB integration are missing or disconnected. |
| **`NOT IMPLEMENTED`** | No relevant implementation found in source code. |
| **`POTENTIAL BUG`** | Code indicates an identifiable defect, race, SQL mismatch, or workflow inconsistency. |
| **`RUNTIME UNVERIFIED`** | Static inspection cannot prove actual runtime execution without running server/DB. |

---

## 1. Existing End-to-End QR Ordering Workflow

Trace of the 11-step customer journey from QR scan to Admin POS & KDS visibility:

| Step | Stage | Frontend File & Function | API Endpoint | Backend Controller & Service | Database Tables Touched | Observed Behavior & Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | Customer scans table QR code | `frontend/qr-menu.html` loads `qr-menu.js`; `init()` parses `?token=` (or `?qr=`) query param | `GET /api/public/menu/{token}` | `QRController.handlePublic` -> `QRService.resolvePublicMenu` | `qr_codes`, `restaurants`, `restaurant_settings`, `dining_tables`, `branches`, `menu_categories`, `menu_items`, `menu_item_modifiers` | Looks up `qr_codes WHERE token=? AND is_active=1`. Increments `qr_codes.scan_count = scan_count + 1`. |
| **2** | Resolve restaurant, branch & table | `qr-menu.js`: `init()` stores response in `context` (`context.restaurant`, `context.table`, `context.categories`, `context.items`) | `GET /api/public/menu/{token}` | `QRService.resolvePublicMenu` | `qr_codes`, `restaurants`, `branches`, `dining_tables`, `restaurant_settings` | Blocks if `restaurants.status != 'active'`, or if `qr_codes.scope='table'` and `dining_tables.status='inactive'`. **Does NOT block if table is `occupied` or `reserved`.** |
| **3** | Create or resume customer session | `qr-menu.js`: `init()` checks `data.customerSession`; if present skips onboarding and calls `startOrdersPolling()`. Otherwise calls `renderWelcome()` | `GET /api/public/menu/{token}` (reads `DININGOS_QR_SESSION` cookie) | `QRService.resolvePublicMenu` -> `QRService.authenticateCustomerSession` | `qr_customer_sessions`, `restaurants` | Cookie `DININGOS_QR_SESSION` (HttpOnly, `SameSite=Lax`, 6h TTL). Validated by `session_token_hash` and `expires_at > NOW()`. |
| **4** | Customer enters name & mobile | `qr-menu.js`: `renderWelcome()` -> `beginCustomerSession()` | `POST /api/public/customer-sessions` | `QRController.handlePublic` -> `QRService.startCustomerSession` | `qr_codes`, `restaurants`, `restaurant_settings`, `dining_tables`, (`customers`, `qr_customer_sessions`, or `qr_otp_challenges`) | Normalizes phone (`+` / digits). If `require_qr_otp = 0`, immediately calls `issueCustomerSessionInTx`, creates/links `customers` via `CustomerLedger.resolveOrCreateCustomer`, inserts `qr_customer_sessions`, sets `DININGOS_QR_SESSION` cookie. |
| **5** | OTP verification (if enabled) | `qr-menu.js`: `renderWelcome()` OTP form -> `submitOtpVerification()` | `POST /api/public/customer-sessions/verify` | `QRController.handlePublic` -> `QRService.verifyOtp` | `qr_otp_challenges`, `customers`, `qr_customer_sessions` | Triggered when `require_qr_otp = 1`. Inserts 6-digit SHA-256 OTP into `qr_otp_challenges` (5-min expiry, max 5 attempts). In non-prod with `DININGOS_DEV_OTP_ECHO=true`, returns `devOtp` in API payload and renders notice in `qr-menu.js`. Verified OTP sets `verified_at=NOW()` and issues `qr_customer_sessions` + cookie. |
| **6** | Customer views live menu | `qr-menu.js`: `renderCustomerApp()` -> `renderMenuView()`, `renderCategories()`, `renderItems()` | Data already returned by `GET /api/public/menu/{token}` | `QRService.resolvePublicMenu` | `menu_categories`, `menu_items`, `menu_item_modifiers` | Filters `menu_items` (`is_available=1 AND is_archived=0` in `branch_id` or restaurant-wide). Displays item images, prices, descriptions, category tabs, and live search. |
| **7** | Customer selects items & modifiers | `qr-menu.js`: `openItem()`, `renderCart()`, `getTotals()` | Client-side state (`cart` Map in `qr-menu.js`) | None until submit | None | Supports quantity adjustment, item notes, and modifier checkboxes (single/multi-select). Client calculates preview totals using `context.restaurant.taxRate` & `serviceChargeRate`. |
| **8** | Customer submits order | `qr-menu.js`: `openCheckout()` -> `submitOrder()` | `POST /api/public/orders` (`real-repositories.js` -> `publicQr.createOrder`) | `QRController.handlePublic` -> `QRService.submitPublicOrder` | `qr_customer_sessions`, `orders`, `order_items`, `order_item_modifiers`, `order_status_history`, `dining_tables`, `notifications` | Rate-limited by `QR_ORDER_LIMITER` (`12` requests / `15` min default). Forces `source = "qr"`, `orderType = tableId != null ? "dine_in" : "takeaway"`, `tableId = session.tableId()`, `userId = null`. |
| **9** | Backend creates & saves order | `qr-menu.js`: resets `cart`, calls `refreshOrders()`, switches to `"orders"` tab | `POST /api/public/orders` | `QRService.submitPublicOrder` -> `POSOrderService.createInternal` -> `POSReadService.detailInTx` | `orders`, `order_items`, `order_item_modifiers`, `order_status_history`, `menu_items`, `menu_item_modifiers`, `restaurant_settings` | Re-prices items & modifiers authoritatively on backend inside `Database.inTransaction`. Computes `subtotal`, `serviceChargeAmount`, `taxAmount`, `totalAmount`. Inserts initial `order_status_history` (`status = 'pending'`). Sends `order_created` notifications to `restaurant_admin`, `cashier`, `kitchen_staff`. |
| **10** | Table status updated | `tables.html` (`module-pages.js`: `initTables`) reflects state on reload | Updated inside `POSOrderService.createInternal` | `POSOrderService.createInternal` | `dining_tables` | When `tableId != null`, executes `UPDATE dining_tables SET status='occupied' WHERE id=? AND restaurant_id=?`. **No invoice is created for QR orders.** |
| **11** | Order appears in Admin POS & KDS | `orders.html` (`orders.js`: `loadOrders`), `kitchen.html` (`module-pages.js`: `initKitchen` 8s polling), `tables.html` (`initTables`) | `GET /api/pos/orders`, `GET /api/kitchen/orders`, `GET /api/tables` | `POSController` -> `POSReadService.list`, `KitchenController` -> `KitchenService.listActive`, `TableController` -> `TableService.list` | `orders`, `order_items`, `dining_tables` | **Gap:** Order appears in `orders.html`, `kitchen.html`, and `tables.html` (via active order link), **NOT in `pos.html`**, because `POSService.getBootstrapJson` only returns `available` tables and `pos.html` has no open-table/existing-order view. |

---

## 2. Existing Table Occupancy Lifecycle

### Exact State Transitions Observed in Code

Allowed `dining_tables.status` values in schema (`DiningOS_Fresh_Setup.sql`): `'available'`, `'occupied'`, `'reserved'`, `'inactive'`.

| Event | Triggering Method / Endpoint | Status Before | Status After | Notes & Anomalies |
| :--- | :--- | :--- | :--- | :--- |
| **Table Created** | `TableService.create` (`POST /api/tables`) | N/A | `'available'` (default) or `'available'/'reserved'` | Rejects arbitrary invalid statuses on create/update; auto-creates `qr_codes` entry (`scope='table'`). |
| **Customer Scans QR** | `QRService.resolvePublicMenu` (`GET /api/public/menu/{token}`) | Any active status | **Unchanged** | Increments `scan_count` only. Does not lock or reserve the table. |
| **QR Session Started / OTP Verified** | `QRService.startCustomerSession` / `QRService.verifyOtp` | Any active status | **Unchanged** | Creates `customers` and `qr_customer_sessions` only. |
| **QR Order Submitted** | `QRService.submitPublicOrder` -> `POSOrderService.createInternal` (`POST /api/public/orders`) | `'available'`, `'reserved'`, or `'occupied'` | `'occupied'` | **Blocks only `'inactive'`.** Unlike POS (`source='pos'`), QR ordering (`source='qr'`) does **not** verify `status IN ('available','reserved')`. Multiple customers scanning the same table QR can create separate `orders` on the same table. |
| **POS Dine-in Order Submitted** | `POSOrderService.create` -> `POSOrderService.createInternal` (`POST /api/pos/orders`) | `'available'` or `'reserved'` | `'occupied'` | Rejects `'inactive'` and `'occupied'`. **Does NOT check upcoming `reservations` conflicts** before occupying a table. |
| **Reservation Created (`confirmed` / `seated`)** | `ReservationService.create` -> `syncTableStatusForReservation` (`POST /api/reservations`) | `'available'` (or `'reserved'` if seated) | `'reserved'` (for `confirmed`) or `'occupied'` (for `seated`) | Only syncs `'confirmed'` -> `'reserved'` if `dining_tables.status == 'available'`, and `'seated'` -> `'occupied'` if `'available'` or `'reserved'`. |
| **Reservation Cancelled / `no_show` / `completed`** | `ReservationService.update` / `cancel` -> `releaseReservedTableIfIdle` | `'reserved'` or `'occupied'` | `'available'` (if 0 active orders) | Checks `orders WHERE table_id=? AND status NOT IN ('completed','cancelled')`. Note: because `'completed'` is included as inactive, unpaid completed orders still allow release. |
| **Order Status -> `completed` or `cancelled`** | `POSReadService.updateStatus` (`PATCH /api/pos/orders/{id}/status`) | `'occupied'` | `'available'` (if 0 active orders) | **Runs automatically for BOTH `completed` and `cancelled`, including when triggered by Kitchen Staff on `kitchen.html`!** Does NOT check whether an invoice exists or is paid. |
| **Invoice Fully Paid** | `POSInvoiceService.recordPaymentInTx` (`POST /api/pos/invoices/{id}/payments`) | `'occupied'` | **Unchanged** | Updates `invoices.status = 'paid'` and customer metrics only. **Does NOT complete the order and does NOT release the table.** |
| **Manual Table Edit** | `TableService.update` (`PUT /api/tables/{id}`) | Any | Caller-supplied (`available`, `occupied`, `reserved`, `inactive`) | Cannot set `'inactive'` if active (`pending/accepted/preparing/ready`) orders exist (`hasActiveOrders`). |

### Direct Answers to Table Occupancy Questions

- **When does a table become occupied?** Only upon `orders` insertion in `POSOrderService.createInternal` (`tableId != null`) or when a reservation is updated to `status='seated'` in `ReservationService.syncTableStatusForReservation`.
- **Does QR scan or customer session occupy the table?** No.
- **Can multiple orders be associated with the same table?** Yes. `orders.table_id` has no uniqueness constraint on active orders. Both sequential `qr-menu.js` submissions ("Add another order") and concurrent multi-phone QR scans create distinct `orders` rows sharing the same `table_id`. Meanwhile, `POSService.getBootstrapJson` hides occupied tables from `pos.html`, preventing POS from accidentally creating a *second* POS order on an occupied table (though `orders.html` can edit an existing order and QR can create additional ones).
- **How is the active order / dining session identified?** `TableService.list` fetches the active table summary via subquery `SELECT o.id FROM orders o WHERE o.table_id=t.id AND o.status NOT IN ('completed','cancelled') ORDER BY o.created_at DESC LIMIT 1`. If multiple active QR orders exist on a table, `TableService` only surfaces the latest one (`LIMIT 1`), and there is no `dining_sessions` grouping entity.
- **What happens when another customer scans an already occupied table QR?** `resolvePublicMenu` allows menu loading, session creation (`qr_customer_sessions`), and full order submission (`POST /api/public/orders`). Their `listPublicOrders` (`WHERE customer_session_id=? OR (customer_id=? ...)`) isolates their own orders from the first customer's orders, while both orders occupy the same table in kitchen/orders views.
- **When does the table become available again?** Only when all orders on `table_id` reach `completed` or `cancelled` via `POSReadService.updateStatus` (or manual table update / reservation release).

---

## 3. Admin POS Workflow

Inspected files: `frontend/pos.html`, `frontend/assets/js/pos.js`, `frontend/orders.html`, `frontend/assets/js/orders.js`, `frontend/tables.html`, `frontend/assets/js/module-pages.js`, `backend/src/diningos/POSService.java`, `POSOrderService.java`, `POSReadService.java`, `POSController.java`.

- **How occupied tables are displayed:**
  - In **`pos.html` (`POSService.getBootstrapJson` -> `pos.js:renderTables`)**: Occupied tables are **NOT displayed at all**. SQL strictly filters `WHERE restaurant_id=? AND status='available' AND branch_id=?`.
  - In **`tables.html` (`TableService.list` -> `module-pages.js:initTables`)**: Occupied tables show an `"occupied"` badge and a clickable badge/link to `orders.html?id=${table.activeOrderId}` showing `activeOrderNumber` (for the single latest active order only).
- **What happens when an admin selects a table in POS:**
  - `pos.html` only lets the admin pick an `available` table and calls `POST /api/pos/orders` (`POSOrderService.create`) to create a brand-new order.
  - Selecting an occupied table in `pos.html` to load/resume an existing QR or dine-in order is **`NOT IMPLEMENTED`**.
- **Adding items to an existing order (`orders.html` vs `pos.html`):**
  - Instead of POS, adding items is implemented in **`orders.html`** (`orders.js:openAddItemsModal` -> `POST /api/pos/orders/{id}/items` -> `POSOrderService.addItemsToOrder`).
  - Restrictions in `POSOrderService.addItemsToOrder`:
    1. Order must exist in the restaurant/branch and status must not be `completed` or `cancelled`.
    2. Blocks modification if any non-void `invoices` row exists for the order (`"Cannot modify items after an active invoice has been issued."`).
    3. Reuses `verifyAndPriceLines`, appends new rows to `order_items` (`inventory_deducted=0`), updates `orders` subtotal/service_charge/tax/total, and deducts inventory immediately *only if* `orders.status` is already `'accepted'`, `'preparing'`, or `'ready'`.
  - **Gap in `orders.html` UI (`orders.html:138-160`, `orders.js:218-241, 444`):** `openAddItemsModal` only submits `{ menuItemId, quantity, notes }`; the modal has **no UI for `modifierIds`**, even though `POSOrderService.addItemsToOrder` supports `modifierIds` in its payload.
  - **Discount recalculation issue (`POSOrderService.java:301`):** `addItemsToOrder` passes `"fixed"` and `currentDiscount` (`orders.discount_amount`) into `POSBilling.calculate(...)`, regardless of whether the original order was created with a percentage discount (the original percentage rate is not persisted on `orders`).
- **Are QR and POS items combined?**
  - Only if staff opens the **specific QR order** in `orders.html` and uses `Add Items`. If a table has multiple QR orders or staff starts a separate order, items remain on separate `orders` records.

---

## 4. Invoice Generation Workflow

Inspected files: `POSInvoiceService.java`, `POSOrderService.java`, `POSBilling.java`, `orders.js`, `pos.js`, `DiningOS_Fresh_Setup.sql`.

- **When is an invoice generated?**
  1. **Manual generation (standard flow for QR and pay-later POS orders):** Staff opens `orders.html` -> `openOrderDetail` -> clicks `Create Invoice` -> `POST /api/pos/orders/{id}/invoice` -> `POSInvoiceService.create`.
  2. **Immediate POS checkout (optional):** In `pos.html`, checking `#collectPaymentNow` sends `collectPaymentNow: true` in `POST /api/pos/orders`, causing `POSOrderService.createInternal` (`lines 196-201`) to call `POSInvoiceService.createAndPayInTx(...)` in the same database transaction (creating the `unpaid` invoice and immediately recording a full payment, turning it `paid`).
  3. **QR orders:** `POSOrderService.createInternal` gates auto-invoice behind `if (collectPaymentNow && "pos".equals(source) && userId != null)`. **QR orders never generate an invoice automatically.**
  4. **Table selection:** Selecting an occupied table in `tables.html` or `pos.html` does **not** generate an invoice.
- **Relationship between orders, invoices, and invoice items:**
  - **Strict 1:1 order-to-invoice constraint:** Schema defines `UNIQUE KEY uq_invoice_order (order_id)` on `invoices` (`DiningOS_Fresh_Setup.sql`), and `POSInvoiceService.createInTx` checks `SELECT id FROM invoices WHERE order_id=? AND status<>'void'`. Because `uq_invoice_order` is on `(order_id)` globally (even if `'void'`), voiding an invoice **cannot** even be followed by issuing a replacement invoice on the same `order_id` (`Duplicate entry` on `uq_invoice_order`)! (Verified: `invoices.uq_invoice_order` has only `order_id`, NOT `(order_id, status)`.)
  - **Multi-order table billing:** Consolidating multiple QR/POS orders for a single table onto one combined invoice is **`NOT IMPLEMENTED`**.
  - **Frozen line snapshot (`POSInvoiceService.java:141-180`):** Copies `order_items` (appending modifier names in parentheses up to 140 chars, `effectiveUnit = unit_price + unit_modifier_total`, `line_total`) into `invoice_items`.
- **Calculation formula (`POSBilling.java:36-74`):**
  1. `subtotal = sum((unit_price + unit_modifier_total) * quantity)` (HALF_UP, 2 decimals; modifiers summed from verified `menu_item_modifiers.price_delta`).
  2. `discountAmount`: if `"percentage"`, `subtotal * discountValue / 100` (max `subtotal`); if `"fixed"`, `discountValue` (max `subtotal`).
  3. `discountedSubtotal = subtotal - discountAmount`.
  4. `serviceChargeAmount = discountedSubtotal * serviceChargeRate / 100`.
  5. `taxAmount = discountedSubtotal * taxRate / 100` *(tax and service charge are both computed independently on `discountedSubtotal`, not compounded)*.
  6. `grandTotal = discountedSubtotal + serviceChargeAmount + taxAmount`.
  - Note: Client (`pos.js`, `qr-menu.js`) calculates previews only; backend always persists `POSBilling.calculate(...)` output.

---

## 5. Payment and Table Release Workflow

Inspected files: `POSInvoiceService.java`, `POSReadService.java`, `CustomerLedger.java`, `orders.js`, `DiningOS_Fresh_Setup.sql`.

- **How payment is recorded (`POST /api/pos/invoices/{id}/payments`):**
  - `POSInvoiceService.recordPaymentInTx` locks `invoices` (`FOR UPDATE`), checks `status NOT IN ('void', 'paid')`, calculates `alreadyPaid` from `payments WHERE status='completed'`, rejects overpayment (`amount > remaining`), inserts into `payments` (`status='completed'`, `payment_method`, `reference_number`, `received_by`), recalculates total paid, and updates `invoices.status` to `'partially_paid'` or `'paid'` (setting `paid_at = NOW()`).
  - Syncs `customers.total_visits` & `customers.total_spend` via `CustomerLedger.syncInvoiceCustomerMetrics` (once `invoice.status == 'paid'` and `customer_metrics_applied = 0`).
- **Supported payment methods:** `cash`, `upi`, `card`, `other` (enum enforced in `payments.payment_method` and `POSInvoiceService.recordPayment`).
- **Partial & split payments:** **`IMPLEMENTED`** at invoice level (`partially_paid` status, multiple `payments` rows per `invoice_id` up to `total_amount`).
- **Failed payment handling:** Because payment integration is manual POS tender recording (no external payment gateway adapter), invalid/excess amounts throw `400`/`409` validation errors before inserting a `payments` row (`failed` enum exists in schema `payments.status`, unused in backend Java code).
- **Refund & Void:**
  - `POST /api/pos/payments/{id}/refund` (`POSInvoiceService.refundPayment`): requires `billing.refund_void`, locks invoice & payment, marks `payments.status = 'refunded'`, recalculates invoice net paid (`unpaid` or `partially_paid`), clears `paid_at` if no longer paid, and calls `CustomerLedger.syncInvoiceCustomerMetrics` to reverse customer visit/spend if `customer_metrics_applied = 1`.
  - `POST /api/pos/invoices/{id}/void` (`POSInvoiceService.voidInvoice`): requires `billing.refund_void`, rejects void if completed non-refunded payments remain (`completedPaid > 0`), reverses customer metrics if needed, sets `invoices.status = 'void'`.
- **Are updates transactional?** Yes — invoice creation, payment recording, refunds, voiding, customer ledger updates, and status/table release each run inside `Database.inTransaction(...)` with `FOR UPDATE` row locks.
- **CRITICAL WORKFLOW DISCONNECT (Payment vs Completion vs Table Release):**
  - **Full payment does NOT complete the order or release the table:** `POSInvoiceService.recordPaymentInTx` ends after updating `invoices` and `customers`. The `orders.status` remains whatever it was (`pending`/`accepted`/`preparing`/`ready`), and `dining_tables.status` stays `'occupied'`.
  - **Order completion releases the table WITHOUT checking payment:** `POSReadService.updateStatus` (`lines 318-338`) automatically flips `dining_tables.status = 'available'` as soon as the order becomes `'completed'` or `'cancelled'` (when active order count on `table_id` reaches `0`), even if `invoices` is missing, `'unpaid'`, or `'partially_paid'`.

---

## 6. Kitchen Display System (KDS) Integration

Inspected files: `KitchenController.java`, `KitchenService.java`, `module-pages.js` (`initKitchen`), `POSOrderService.java`, `POSReadService.java`, `StockLedger.java`.

- **How QR and POS orders reach KDS:**
  - Both `QRService.submitPublicOrder` and `POSOrderService.create` insert into the same `orders` and `order_items` tables with initial status `'pending'` and emit `notifications` targeting `kitchen_staff`.
  - `kitchen.html` (`module-pages.js:initKitchen`) polls `GET /api/kitchen/orders` (`KitchenService.listActive`) every **8 seconds** (`setInterval(..., 8000)`). Query selects `orders WHERE restaurant_id=? AND status IN ('pending','accepted','preparing','ready')` (plus branch filter) ordered by `created_at ASC`.
- **KDS actions (`module-pages.js:103-112`):**
  - Renders per-order action button via `PATCH /api/pos/orders/{id}/status` (`kitchen_staff` holds `pos.orders.update_status`):
    - `pending` -> `Accept` (`accepted`)
    - `accepted` -> `Start Preparing` (`preparing`)
    - `preparing` -> `Mark Ready` (`ready`)
    - `ready` -> `Complete` (`completed`)
  - **Risk:** `kitchen_staff` clicking `Complete` on a `'ready'` order triggers `POSReadService.updateStatus(..., "completed")`, which releases a dine-in table to `'available'` even before the cashier collects payment.
- **Additional items added to an active order:**
  - `POSOrderService.addItemsToOrder` appends rows to `order_items` and notifies `kitchen_staff` (`"order_updated"`).
  - **KDS / Kitchen Visibility Gap:** `order_items` has **no kitchen item status**, batch/KOT timestamp, or acknowledgement flag. All items on an order are returned together in one flat list (`KitchenService.loadItems`). If an order is already `preparing` or `ready`, newly added items appear inline without highlighting as new/unprepared, and if staff taps `Complete`, the new items vanish from KDS immediately.
- **Inventory Deduction Behavior (`StockLedger.java`, `POSOrderService.java`, `POSReadService.java`):**
  - Recipe deduction (`StockLedger.deductForOrder`) runs inside `POSReadService.updateStatus` when status enters `'accepted'`, `'preparing'`, or `'ready'`, **AND** inside `POSOrderService.addItemsToOrder` if the order is already in `'accepted'`, `'preparing'`, or `'ready'`.
  - Deduction queries `order_items WHERE order_id=? AND inventory_deducted=0`, deducts from `branch_inventory_stock` (using `FOR UPDATE`), logs `stock_movements` (`reference_type='order_item'`, `reference_id=order_item.id`, `movement_type='sale_deduction'`), and sets `order_items.inventory_deducted=1`.
  - Duplicate deduction is prevented per `order_item.id` by `inventory_deducted=1` (`V3` migration + `POSOrderService`). Cancellation/refunds do **not** reverse already-deducted inventory (`POSReadService` intentionally avoids re-deducting or reversing stock on cancel).

---

## 7. Database Relationship Diagram

Schema observed from `database/DiningOS_Fresh_Setup.sql` (V1 + V2 + V3 consolidated DDL):

```mermaid
erDiagram
    restaurants ||--o{ branches : "has branches"
    restaurants ||--o{ dining_tables : "owns tables"
    restaurants ||--o{ qr_codes : "owns QR codes"
    restaurants ||--o{ customers : "has customers"
    restaurants ||--o{ orders : "owns orders"
    restaurants ||--o{ invoices : "issues invoices"
    restaurants ||--o{ menu_items : "defines menu"

    branches ||--o{ dining_tables : "houses tables"
    branches ||--o{ qr_codes : "branch QR scope"
    branches ||--o{ orders : "handles orders"
    branches ||--o{ invoices : "issues invoices"
    branches ||--o{ branch_inventory_stock : "tracks stock"

    ingredients ||--o{ branch_inventory_stock : "stored in branch"

    dining_tables ||--o| qr_codes : "table scope QR"
    dining_tables ||--o{ table_qr_codes : "legacy V1 QR unused at runtime"
    dining_tables ||--o{ qr_customer_sessions : "table sessions"
    dining_tables ||--o{ orders : "dine-in orders"

    qr_codes ||--o{ qr_customer_sessions : "authenticates"
    qr_codes ||--o{ qr_otp_challenges : "challenges"
    customers ||--o{ qr_customer_sessions : "linked customer"
    customers ||--o{ orders : "places orders"

    qr_customer_sessions ||--o{ orders : "submits QR orders"

    menu_items ||--o{ menu_item_modifiers : "offers modifiers"
    menu_items ||--o{ order_items : "ordered snapshot"

    orders ||--o{ order_items : "contains lines"
    orders ||--o{ order_status_history : "logs transitions"
    orders ||--o| invoices : "1-to-1 uq_invoice_order"

    order_items ||--o{ order_item_modifiers : "selected modifiers"

    invoices ||--o{ invoice_items : "frozen bill lines"
    invoices ||--o{ payments : "receives payments"
```

### Schema & Relationship Notes on Audited Tables

- **`dining_tables`:** `(id, restaurant_id, branch_id, table_number, capacity, location_label, status)`. Unique `(restaurant_id, table_number)` — table numbers are unique per restaurant rather than per branch.
- **`table_qr_codes` vs `qr_codes`:** `table_qr_codes` is a legacy V1 table preserved for migration compatibility (rows copied into `qr_codes` by V2); zero Java runtime services read or write `table_qr_codes` (`QRService` uses `qr_codes` exclusively, supporting both `'restaurant'` and `'table'` scopes).
- **`qr_customer_sessions`:** Links `restaurant_id`, optional `branch_id`, `qr_code_id`, optional `table_id`, optional `customer_id`, `session_token_hash` (64-char SHA-256 hex), `expires_at`.
- **`qr_otp_challenges`:** Links `restaurant_id`, `qr_code_id` (`ON DELETE CASCADE`), stores `otp_hash`, `attempts` (max 5), `expires_at`, `verified_at`.
- **`orders`:** Links `restaurant_id`, optional `branch_id`, optional `table_id`, optional `customer_id`, optional `qr_customer_session_id`, optional `created_by`, `source` (`'pos' | 'qr'`), `order_type` (`'dine_in' | 'takeaway' | 'delivery'`), `status`.
- **`order_items` & `order_item_modifiers`:** Links to `orders` (`CASCADE`) and `menu_items` (`ON DELETE RESTRICT` or snapshot fields); tracks `inventory_deducted` (`TINYINT(1)` with index `idx_order_items_inv_deduct`).
- **`order_status_history`:** Appends `(order_id, status, changed_by, notes, created_at)` on initial creation and every status transition.
- **`invoices`:** Links `restaurant_id`, optional `branch_id`, and `order_id` with **`UNIQUE KEY uq_invoice_order (order_id)`** — strictly enforces at most one invoice row per order (preventing multi-order table consolidation AND preventing re-issuing a new invoice row after voiding).
- **`invoice_items`:** Links `invoice_id` (`CASCADE`), stores frozen `item_name`, `quantity`, `unit_price`, `line_total`.
- **`payments`:** Links `restaurant_id`, `invoice_id` (`CASCADE`), `received_by` (nullable FK), `payment_method` (`cash | upi | card | other`), `status` (`completed | refunded | failed`).
- **`customers`:** Links `restaurant_id`, `phone`, `total_visits`, `total_spend`, `last_visit_at`; unique `(restaurant_id, phone)`.
- **`branch_inventory_stock`:** Links `restaurant_id`, `branch_id`, `ingredient_id` (unique `(branch_id, ingredient_id)`), updated transactionally by `StockLedger.deductForOrder` using `order_items.id` (`reference_type='order_item'`).

---

## 8. API Endpoint and Service Mapping

| Route & HTTP Method | Auth / Permission | Controller | Service Method | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `GET /api/qr-codes` | Staff (`qr.manage`) | `QRController.handleAdmin` | `QRService.listCodes` | Sync & list restaurant/table QR tokens |
| `POST /api/qr-codes` | Staff (`qr.manage`) | `QRController.handleAdmin` | `QRService.createCode` | Create restaurant or table QR code |
| `PATCH /api/qr-codes/{id}/toggle` | Staff (`qr.manage`) | `QRController.handleAdmin` | `QRService.toggleCode` | Enable/disable QR code |
| `POST /api/qr-codes/{id}/regenerate` | Staff (`qr.manage`) | `QRController.handleAdmin` | `QRService.regenerateCode` | Rotate QR token |
| `GET /api/public/menu/{token}` | Public + optional `DININGOS_QR_SESSION` cookie | `QRController.handlePublic` | `QRService.resolvePublicMenu` | Resolve QR, increment scans, return menu & session |
| `POST /api/public/customer-sessions` | Public (rate-limited) | `QRController.handlePublic` | `QRService.startCustomerSession` | Start session or issue OTP challenge |
| `POST /api/public/customer-sessions/verify` | Public | `QRController.handlePublic` | `QRService.verifyOtp` | Verify OTP & set `DININGOS_QR_SESSION` cookie |
| `POST /api/public/customer-sessions/logout` | Public (`DININGOS_QR_SESSION` cookie) | `QRController.handlePublic` | `QRService.logoutCustomerSession` | Clear cookie & attempt session deletion (**contains SQL column bug**) |
| `GET /api/public/orders` | Public (`DININGOS_QR_SESSION` cookie) | `QRController.handlePublic` | `QRService.listPublicOrders` | Poll customer's QR orders |
| `POST /api/public/orders` | Public (`DININGOS_QR_SESSION` cookie, rate-limited) | `QRController.handlePublic` | `QRService.submitPublicOrder` -> `POSOrderService.createInternal` | Create QR order (`source='qr'`) & occupy table |
| `GET /api/pos/bootstrap` | Staff (`pos.orders.create`) | `POSController.handle` | `POSService.getBootstrapJson` | Load categories, items, modifiers, **`available` tables only**, settings |
| `GET /api/pos/orders` | Staff (`pos.orders.read`) | `POSController.handle` | `POSReadService.list` | Paginated & filtered orders list |
| `POST /api/pos/orders` | Staff (`pos.orders.create`) | `POSController.handle` | `POSOrderService.create` -> `createInternal` | Create POS order (+ optional `collectPaymentNow` invoice/payment) |
| `GET /api/pos/orders/{id}` | Staff (`pos.orders.read`) | `POSController.handle` | `POSReadService.detail` | Order detail, items, modifiers, status history, invoice, payments |
| `PATCH /api/pos/orders/{id}/status` | Staff (`pos.orders.update_status`) | `POSController.handle` | `POSReadService.updateStatus` | Forward order state transition, trigger stock deduction / table release |
| `POST /api/pos/orders/{id}/items` | Staff (`pos.orders.create`) | `POSController.handle` | `POSOrderService.addItemsToOrder` | Append items to existing non-invoiced order |
| `POST /api/pos/orders/{id}/invoice` | Staff (`billing.manage`) | `POSController.handle` | `POSInvoiceService.create` | Generate `unpaid` invoice + frozen `invoice_items` |
| `GET /api/pos/invoices/{id}` | Staff (`pos.orders.read`) | `POSController.handle` | `POSInvoiceService.detail` | Retrieve invoice, items & payment ledger |
| `POST /api/pos/invoices/{id}/payments` | Staff (`billing.manage`) | `POSController.handle` | `POSInvoiceService.recordPayment` | Record full or partial/split payment & sync customer metrics |
| `POST /api/pos/invoices/{id}/void` | Staff (`billing.refund_void`) | `POSController.handle` | `POSInvoiceService.voidInvoice` | Void unpaid/fully-refunded invoice |
| `POST /api/pos/payments/{id}/refund` | Staff (`billing.refund_void`) | `POSController.handle` | `POSInvoiceService.refundPayment` | Refund payment, adjust invoice status & reverse customer metrics |
| `GET /api/kitchen/orders` | Staff (`kds.view`) | `KitchenController.handle` | `KitchenService.listActive` | Active kitchen orders (`pending`, `accepted`, `preparing`, `ready`) |
| `GET /api/tables` / `GET /api/tables/{id}` | Staff (`pos.orders.read` / `tables.manage`) | `TableController.handle` | `TableService.list` / `get` | List tables + latest active order link, branch-scoped |
| `POST /api/tables`, `PUT /api/tables/{id}`, `DELETE /api/tables/{id}` | Staff (`tables.manage`) | `TableController.handle` | `TableService.create` / `update` / `delete` | Manage tables (delete/deactivate blocked if active orders exist) |
| `GET/POST/PUT/POST cancel /api/reservations...` | Staff (`pos.orders.read` / `tables.manage`) | `ReservationController.handle` | `ReservationService.*` | Conflict-checked reservations & table `reserved`/`occupied` sync |

---

## 9. Implemented vs Partially Implemented vs Missing Functionality

| Workflow Area | Feature / Behavior | Classification | Evidence (File & Symbol) |
| :--- | :--- | :--- | :--- |
| **QR Ordering** | Live QR resolution, scan counting, menu & modifiers display | **`IMPLEMENTED`** | `QRService.resolvePublicMenu`, `qr-menu.js:init/renderMenuView` |
| **QR Ordering** | Customer OTP / non-OTP onboarding & 6h cookie session | **`IMPLEMENTED`** | `QRService.startCustomerSession`, `verifyOtp`, `qr-menu.js:beginCustomerSession` |
| **QR Ordering** | Dev-only OTP echo (`DININGOS_DEV_OTP_ECHO`) | **`RUNTIME UNVERIFIED`** | `QRService.startCustomerSession`, `qr-menu.js:renderWelcome` (code present; unverified in running server) |
| **QR Ordering** | Server-side repriced QR order submission & customer tracking poll | **`IMPLEMENTED`** | `QRService.submitPublicOrder`, `listPublicOrders`, `POSOrderService.createInternal` |
| **QR Ordering** | QR customer logout deleting DB session record | **`POTENTIAL BUG`** | `QRService.logoutCustomerSession` (`WHERE token_hash=?` mismatches `session_token_hash`) |
| **QR Ordering** | Branchless (`branchId == null`) restaurant QR sync | **`POTENTIAL BUG`** | `QRService.ensureCodesSynced` (`ins.setLong(2, branchId)` NPE risk if `branchId` is null) |
| **Table Lifecycle** | QR/POS order automatically marks `dining_tables.status = 'occupied'` | **`IMPLEMENTED`** | `POSOrderService.createInternal` (`UPDATE dining_tables SET status='occupied'`) |
| **Table Lifecycle** | Guard against QR ordering on already occupied/reserved tables or multi-scan conflict | **`NOT IMPLEMENTED`** | `POSOrderService.createInternal` only enforces `available/reserved` for `source="pos"`, not `source="qr"` |
| **Table Lifecycle** | Check upcoming reservations before seating/creating POS or QR dine-in orders | **`NOT IMPLEMENTED`** | `POSOrderService.createInternal` does not query `reservations`; only `ReservationService.validateTableAndConflict` checks overlap |
| **Table Lifecycle** | Release table only after order completion **AND** payment settlement | **`POTENTIAL BUG`** | `POSReadService.updateStatus` releases table on `completed/cancelled` with zero invoice/payment check |
| **Table Lifecycle** | Release table automatically when invoice is fully paid | **`NOT IMPLEMENTED`** | `POSInvoiceService.recordPaymentInTx` does not update `orders.status` or `dining_tables.status` |
| **Admin POS** | New dine-in / takeaway / delivery orders (`available` tables) + immediate pay | **`IMPLEMENTED`** | `POSService.getBootstrapJson`, `POSOrderService.create`, `pos.js` |
| **Admin POS** | View occupied tables & load/resume existing QR orders inside `pos.html` | **`NOT IMPLEMENTED`** | `POSService.getBootstrapJson` filters `status='available'` only; `pos.js:renderTables` |
| **Admin POS** | Add items to open order from `orders.html` | **`PARTIALLY IMPLEMENTED`** | `orders.js:openAddItemsModal` works for items/qty/notes, but lacks **modifier UI**; `POSOrderService.addItemsToOrder` recalculates discount as `"fixed"` |
| **Invoices & Billing** | 1-to-1 order invoice, frozen `invoice_items`, split/partial payments, refund & void | **`PARTIALLY IMPLEMENTED`** | `POSInvoiceService.*`; however, global `UNIQUE KEY uq_invoice_order (order_id)` prevents re-invoicing after voiding |
| **Invoices & Billing** | Consolidated table billing across multiple QR/POS orders per table visit | **`NOT IMPLEMENTED`** | `invoices.order_id` (`uq_invoice_order`); no `dining_session` or multi-order invoice link |
| **KDS** | Real-time polling (`8s`) of QR & POS orders & forward kitchen transitions | **`IMPLEMENTED`** | `KitchenService.listActive`, `module-pages.js:initKitchen` |
| **KDS** | Item-level KDS status / KOT batch indicator for newly added items on open orders | **`NOT IMPLEMENTED`** | `order_items` lacks kitchen status/batch column; `KitchenService.loadItems` returns flat list |
| **Inventory** | Recipe stock deduction on `accepted` & on `addItemsToOrder` without double-deduction | **`IMPLEMENTED`** | `POSReadService.updateStatus`, `POSOrderService.addItemsToOrder`, `StockLedger.deductForOrder` (`inventory_deducted`) |
| **Customer CRM** | Deduplicated phone lookup + lifetime `total_visits` & `total_spend` + refund reversal | **`IMPLEMENTED`** | `CustomerLedger.resolveOrCreateCustomer`, `CustomerLedger.syncInvoiceCustomerMetrics`, `POSInvoiceService.refundPayment` |

---

## 10. Critical Bugs and Risks

### P0 — Critical Defects & Data/Security Risks

1. **QR Customer Logout Fails Silently (`QRService.logoutCustomerSession`, `backend/src/diningos/QRService.java:656-663`)**
   - `authenticateCustomerSession` queries `WHERE s.session_token_hash=?`, and `issueCustomerSessionInTx` inserts into `session_token_hash`.
   - However, `logoutCustomerSession` executes `DELETE FROM qr_customer_sessions WHERE token_hash=?` (nonexistent column) inside `catch (Exception ignored) {}`.
   - **Impact:** Calling `POST /api/public/customer-sessions/logout` clears the browser cookie but **silently fails to delete the database session row**, leaving stolen/cached session tokens valid until their 6-hour expiration.

2. **Premature Release of Unpaid Dine-In Tables & Financial Leakage (`POSReadService.updateStatus`, `backend/src/diningos/POSReadService.java:318-338` + `module-pages.js:103-112`)**
   - Transitioning any dine-in order to `completed` (including when `kitchen_staff` clicks `Complete` on `kitchen.html` once food is `ready`) immediately resets `dining_tables.status = 'available'` when no other active orders exist — **without checking whether an invoice exists or is `paid`**.
   - Conversely, paying an invoice in full (`POSInvoiceService.recordPaymentInTx`) leaves the order open and the table `'occupied'`.
   - **Impact:** Walk-outs/unpaid QR tabs can occur while the table appears `'available'` to staff in `pos.html`, or staff must manually close orders separately after collecting payment.

3. **Voided Invoice Permanently Locks Order from Re-Invoicing (`DiningOS_Fresh_Setup.sql` `invoices.uq_invoice_order` + `POSInvoiceService.createInTx`)**
   - `POSInvoiceService.createInTx` checks `SELECT id FROM invoices WHERE order_id=? AND status<>'void'`, anticipating that a voided invoice allows creating a corrected invoice.
   - However, DDL defines `UNIQUE KEY uq_invoice_order (order_id)` across **all** statuses. Voiding an invoice (`status = 'void'`) keeps the row in `invoices`, so any subsequent attempt to issue a new invoice for that `order_id` hits a MariaDB unique constraint failure (`SQLIntegrityConstraintViolationException`).

### P1 — Major Workflow & Business-Logic Gaps

4. **Admin POS (`pos.html`) Is Blind to Occupied Tables & Existing QR Orders (`POSService.getBootstrapJson`, `pos.js:renderTables`)**
   - POS bootstrap filters `dining_tables` with `status='available'`. Cashiers cannot click an occupied table in POS to view the running QR/dine-in order, append items, or settle the bill.
   - Staff must instead navigate out to `tables.html` -> follow `activeOrderId` -> `orders.html`, and if a table has multiple active QR orders, `TableService.list` only links to the most recent order (`LIMIT 1`).

5. **Multi-Order QR / Table Fragmentation (`qr-menu.js`, `POSOrderService.createInternal`, `invoices`)**
   - Submitting a second order from `qr-menu.js` ("Add another order") or scanning the same table QR from a second guest device creates independent `orders` rows with no shared table-visit/bill grouping, and `qr_codes` / `POSOrderService.createInternal` performs no occupied-table warning or session check for `source="qr"`.
   - Each separate order requires its own separate invoice and payment transaction.

6. **KDS Lacks Item-Level Prep State / New-Round Visibility (`KitchenService.listActive`, `POSOrderService.addItemsToOrder`)**
   - Adding items via `POST /api/pos/orders/{id}/items` to an order already in `'preparing'` or `'ready'` inserts new `order_items` without resetting status or tagging new items as pending/new-round. KDS displays all items uniformly and allows immediate completion (`'ready'` -> `'completed'`) even if newly added items were not cooked.

7. **POS Order Creation Ignores Upcoming Reservations (`POSOrderService.createInternal`)**
   - `POSOrderService` checks only `dining_tables.status` (`'available'` or `'reserved'` for POS; non-`'inactive'` for QR) and never checks `reservations` for imminent confirmed bookings on that table.

### P2 — Minor Bugs & Contract Mismatches

8. **NullPointerException Risk in `QRService.ensureCodesSynced` (`QRService.java:677-686`)**
   - When `branchId == null` (legacy/restaurant-level view without branch selection), line 683 calls `ins.setLong(2, branchId)` instead of handling null with `Types.BIGINT`, risking an NPE on unboxing.

9. **`orders.html` "Add Items" Modal Omits Modifiers (`orders.html:138-160`, `orders.js:218-241, 444`)**
   - `POSOrderService.addItemsToOrder` supports `modifierIds`, but the frontend modal only exposes menu item dropdown, quantity, and note.

10. **Percentage Discount Drift on `addItemsToOrder` (`POSOrderService.java:301`)**
    - Because `orders` persists only the resolved `discount_amount` without `discount_type` / original percentage value, adding items to an order that had a percentage discount recalculates totals treating the old dollar discount as `"fixed"`.

---

## 11. Recommended Corrections in Priority Order

1. **[P0] Fix `QRService.logoutCustomerSession` SQL & Error Handling:** Change `WHERE token_hash=?` to `WHERE session_token_hash=?` and remove the silent `catch (Exception ignored) {}` so session invalidation failures are logged.
2. **[P0] Guard `QRService.ensureCodesSynced` Against Null `branchId`:** Use `if (branchId == null) ins.setNull(2, Types.BIGINT); else ins.setLong(2, branchId);`.
3. **[P0] Synchronize Order Completion, Payment Settlement & Table Release:**
   - Separate **"kitchen ready/served"** (`ready` -> `served` or keep KDS at `ready`) from **`completed` (cashier/POS closed & paid)**, OR enforce in `POSReadService.updateStatus` that a `dine_in` order cannot transition to `completed` (and release its table) while an unpaid balance exists (unless cancelled/explicitly overridden by manager).
   - Optionally trigger automatic order completion and table release in `POSInvoiceService.recordPaymentInTx` once invoice is `paid` and order items are served/ready.
4. **[P0] Fix Void-and-Reissue Invoice Constraint (`uq_invoice_order`):** Enforce single-active-invoice uniqueness in service logic (`SELECT ... WHERE order_id=? AND status<>'void' FOR UPDATE`, which already exists) and drop/replace the unconditional `UNIQUE (order_id)` index in a `V4` migration (or use a generated column / `active_order_id` pattern in MariaDB) so voided orders can be cleanly re-invoiced.
5. **[P1] Add Active-Table & Existing-Order Support to Admin POS (`pos.html` / `POSService`):**
   - Return both `available` and `occupied` tables (with active order summary/ID/source) in `/api/pos/bootstrap`.
   - When an admin clicks an occupied table in `pos.html`, load its open order(s) so staff can view QR items, add new POS items (with modifiers), generate/update the bill, and settle payment in one unified POS workspace.
6. **[P1] Decide Multi-Order Table Policy (Append vs Consolidate):**
   - Either attach subsequent QR/POS submissions on an already-occupied table to the active open order via `POSOrderService.addItemsToOrder` (when no active invoice exists), OR introduce `dining_sessions` / multi-order `invoice_orders` linking so multiple orders on one table settle on a single consolidated invoice.
   - Enforce a clear policy when a second device scans an `occupied` table QR (e.g., join existing table session vs block/PIN-confirm).
7. **[P1] Add Item-Level Kitchen Prep Tracking / KOT Batches:** Add `kitchen_status` (or `kot_batch` / `sent_to_kitchen_at`) on `order_items` so items appended to an active `preparing`/`ready` order appear clearly as new kitchen tickets without being hidden or prematurely closed.
8. **[P1] Check Upcoming Reservations Before Occupying Tables:** In `POSOrderService.createInternal`, query imminent `confirmed` `reservations` for `table_id` (within a configurable buffer window) before permitting walk-in/QR occupancy.
9. **[P2] Add Modifier Selection to `orders.html` Add Items Modal & Persist Discount Metadata:** Render item modifiers in `#addItemsModal` (`orders.js`) and optionally store `discount_type` / `discount_value` on `orders` if percentage discounts should scale when items are appended.
