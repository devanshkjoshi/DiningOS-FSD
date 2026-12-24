# DiningOS Backend Readiness Audit

**Audit date:** 2026-12-02  
**Scope:** Read-only audit of the Java backend, the live `diningos` MariaDB
schema, and the active XAMPP frontend at
`/Applications/XAMPP/htdocs/diningos`.  
**Change boundary:** This audit created this report only. No Java, SQL, database,
or frontend files/data were modified.

## Executive summary

The Java 17 `HttpServer` and MariaDB are running. The implemented backend includes
cookie-based authentication, a Restaurant Admin dashboard, POS bootstrap and
order creation/list/detail/status APIs, restaurant invoices and manual payment
recording, and Super Admin restaurant listing/creation. The live database contains
the expected operational schema, but all operational rows are currently empty:
there are no categories, menu items, tables, orders, invoices, or payments. Only
one active restaurant, its settings row, two active users, and the role/permission
seed data are present.

The frontend is only partially integrated with those real APIs. Authentication,
dashboard, POS/order/invoice/payment, and restaurant onboarding have real API
paths; most Restaurant Admin and Super Admin screens remain mock-only. The QR
customer journey is entirely browser-local and cannot create or track real
restaurant orders. The best first implementation step is to preserve the existing
APIs while establishing migration/test baselines and enforcing server-side role,
password-change, and tenant-scope checks consistently; then add CRUD APIs for
existing restaurant tables before expanding QR ordering or platform subscriptions.

## Evidence and verification boundaries

- `GET http://127.0.0.1:8080/api/health` returned HTTP 200 and reported MariaDB
  10.11.19, database `diningos`, port 3307.
- Read-only JDBC queries using the backend's bundled MariaDB driver inspected
  `information_schema`, exact row counts, role grants, and session expiry counts.
  No SQL writes or schema changes were run.
- Unauthenticated probes returned 401 from `/api/auth/me`, `/api/dashboard`,
  `/api/pos/bootstrap`, and `/api/restaurants`; an unknown route returned 404.
  An allowed-origin OPTIONS request returned 204.
- Authenticated login, order creation, invoice creation, payment recording, and
  restaurant onboarding were not exercised in this audit. No credentials were
  supplied, and no existing data was created or changed. Their implementation
  status below is based on source inspection, not a new authenticated end-to-end
  run.
- The installed `mysql` CLI could not load its local `mysql_native_password`
  client plugin. This did not prevent the schema audit: the live Java API and a
  direct, read-only JDBC session both connected successfully.
- No Java test source files were found. The repository has no full schema
  bootstrap/migration set: `database/auth_migration.sql` assumes core tables
  already exist and adds authentication-related objects/grants.

## 1. Existing backend architecture

### Source layout and runtime

The active Java source is in `backend/src/diningos/`. It is a small, single-package
application with no Spring, servlet container, ORM, or build framework. `backend/run.sh`
selects the MariaDB JDBC JAR in `backend/lib/`, compiles `src/diningos/*.java`
with `javac`, and launches `diningos.Main`. `backend/out/` contains compiled
classes. The `backend/backup_before_*` directories are historical copies, not
compiled by the run script.

The runtime entry point is [`Main.java`](./backend/src/diningos/Main.java):

- Creates `com.sun.net.httpserver.HttpServer` bound to `127.0.0.1`, default port
  8080 (configurable with `DININGOS_API_PORT`).
- Registers contexts for `/api/health`, the four authentication paths,
  `/api/restaurants`, `/api/dashboard`, `/api/pos`, and a `/` fallback.
- Uses the JDK default executor (`setExecutor(null)`); no explicit bounded
  executor, connection pool, or request concurrency limit is configured.
- The JDK `HttpServer` matches contexts by path prefix. POS and restaurant
  handlers validate the exact request path. Health, dashboard, and individual
  auth handlers do not; longer paths under those context prefixes can be routed
  to the corresponding handler rather than rejected as unknown paths.

The active request handlers are `AuthController`, `DashboardController`,
`RestaurantController`, and `POSController`. Business/database operations are
split into `AuthService`, `DashboardService`, `RestaurantService`, `POSService`,
`POSOrderService`, `POSReadService`, and `POSInvoiceService`. `POSJson` provides
the POS JSON parser/serializer; `ApiResponse` writes shared HTTP headers and
provides a smaller string escape helper.

### Database connections

[`Database.java`](./backend/src/diningos/Database.java) loads the MariaDB JDBC
driver and opens a new `DriverManager` connection per service operation. URL,
user, and password are configurable through `DININGOS_DB_URL`,
`DININGOS_DB_USER`, and `DININGOS_DB_PASSWORD`; source defaults are the local
3307 `diningos` URL and `root` with an empty password if environment variables
are absent. There is no pool, retry policy, explicit connection timeout, or
least-privilege enforcement in code.

The live API health check verified that its current configured JDBC connection
works. The application binds the HTTP listener to loopback, so remote access
would require an explicitly configured proxy/deployment arrangement.

### Authentication and sessions

`PasswordUtil` uses PBKDF2-HMAC-SHA256 with a random 16-byte salt, 210,000
iterations, and a 256-bit derived key. The encoded string stores algorithm,
iteration count, salt, and derived value. Password input is passed as `char[]`
and cleared by the controllers/seed utility; the PBKDF2 spec is also cleared.

`AuthService.login`:

1. Queries `users` by normalized email using a prepared statement.
2. Requires `status='active'` and verifies the password hash.
3. Creates a random 32-byte URL-safe token.
4. Stores only the SHA-256 token hash in `user_sessions`, with a one-day expiry.
5. Returns the raw token only to the controller, which sets the HttpOnly cookie;
   the token is not returned in the JSON body.

`AuthService.authenticate` hashes the presented cookie token and joins session,
user, and role rows; it requires an unexpired session and active user. The
`DININGOS_SESSION` cookie is HttpOnly, SameSite=Lax, Path `/`, and Max-Age
86400. It is not marked Secure in the local-development configuration. Logout
deletes the matching hash row and sends an empty cookie.

At audit time the database had 19 session rows: 10 unexpired and 9 expired.
There is an expiry index but no scheduled cleanup code. `last_seen_at` exists
but authentication does not update it. Login does not update the existing
`users.last_login_at` field.

### Roles and authorization

The database contains four roles: `super_admin`, `restaurant_admin`, `cashier`,
and `kitchen_staff`; it has 13 permission keys and 31 role-permission rows.
`GET /api/auth/me` returns the user's role and permission-key list.

Current controller authorization is primarily hardcoded role-name checking:

- Dashboard and all POS endpoints require `restaurant_admin`, a non-null
  `restaurant_id`, and no mandatory password change.
- Restaurant listing/creation require `super_admin`.
- Authentication endpoints require a valid session only where applicable.
- The `role_permissions` grants are returned to the frontend, but controllers
  do not authorize actions by those permission keys.
- No current API serves `cashier` or `kitchen_staff` operational actions.
- `RestaurantController` does not enforce `must_change_password`; a Super Admin
  marked for a required password change could still call its protected routes.

The active database currently has one active Super Admin and one active
Restaurant Admin; there are no cashier or kitchen-staff user rows.

### CORS, cookies, errors, and responses

[`ApiResponse.java`](./backend/src/diningos/ApiResponse.java) sends JSON with
`Cache-Control: no-store`. Credentialed CORS is allowed for the exact development
origins `http://localhost`, `http://127.0.0.1`, and `http://localhost:8081`.
Allowed preflight requests receive 204; other origins receive a 403 for OPTIONS.
The advertised methods are GET, POST, OPTIONS and the allowed request header is
Content-Type.

Error conventions are not fully uniform:

- POS uses `{success:false,code,message}` and maps validation, not-found,
  conflict, unsupported-media, request-size, authorization, and server failures
  to distinct status codes.
- Auth and dashboard responses use several smaller shapes, sometimes without a
  `code`.
- Restaurant responses use root-level `restaurants`/`restaurantId` properties
  rather than the documented generic `data` envelope.
- Unknown methods on `/api/restaurants` are returned as 404 rather than 405.
- Some 405 handlers do not set an `Allow` header.
- The docs' generic response envelope does not describe every existing response.

POS JSON is serialized through `POSJson`, which escapes JSON control characters.
Other controllers manually construct JSON using `ApiResponse.escape`; that helper
escapes quote, backslash, newline, carriage return, and tab, but not every JSON
control character. Reusing the JSON serializer for all responses would reduce
response-format and escaping inconsistencies.

### Transaction handling

Multi-row writes use JDBC transactions with rollback on failure:

- Password changes lock the user row, verify the current password, update the
  hash and clear `must_change_password`.
- Restaurant provisioning inserts the restaurant, initial administrator, and
  restaurant settings in one transaction.
- POS order creation inserts the order/items/status-history row and marks an
  available table occupied in one transaction.
- Status changes lock the order, record history, and release a table when the
  last active order completes/cancels.
- Invoice creation locks the order and inserts one invoice.
- Payment recording locks the invoice, checks outstanding balance, inserts the
  payment, and updates invoice status.

Read operations use try-with-resources and prepared statements. There is no
explicit transaction for multi-query dashboard/bootstrap reads, so a response
could observe a changing dataset across its constituent queries.

## 2. Existing database audit

### Live tables and row counts

All 29 live base tables use InnoDB. Counts below are exact `COUNT(*)` results
from the live database at audit time, not `information_schema.TABLE_ROWS`
estimates.

| Table | Rows |
|---|---:|
| `activity_logs` | 0 |
| `categories` | 0 |
| `dining_tables` | 0 |
| `expenses` | 0 |
| `expense_categories` | 0 |
| `ingredients` | 0 |
| `inventory_stock` | 0 |
| `invoices` | 0 |
| `invoice_items` | 0 |
| `menu_items` | 0 |
| `orders` | 0 |
| `order_items` | 0 |
| `order_status_history` | 0 |
| `payments` | 0 |
| `permissions` | 13 |
| `purchase_orders` | 0 |
| `purchase_order_items` | 0 |
| `recipes` | 0 |
| `recipe_ingredients` | 0 |
| `restaurants` | 1 |
| `restaurant_settings` | 1 |
| `roles` | 4 |
| `role_permissions` | 31 |
| `stock_movements` | 0 |
| `suppliers` | 0 |
| `table_qr_codes` | 0 |
| `users` | 2 |
| `user_sessions` | 19 |
| `wastage_records` | 0 |

Seeded identity data is limited to the four roles, 13 permission keys and their
31 role grants, one active restaurant, one settings row, one active Super Admin,
and one active Restaurant Admin. No account names, email addresses, password
hashes, session tokens, or other credentials are reproduced here. Every
operational table is empty, including categories, tables, menu, orders, invoices,
payments, QR records, inventory, and activity logs.

Actual role grants:

- `super_admin`: all 13 keys.
- `restaurant_admin`: all except `platform.manage` (12).
- `cashier`: `orders.manage`, `billing.manage`, `tables.manage`,
  `inventory.view` (4).
- `kitchen_staff`: `kitchen.manage`, `orders.manage` (2).

Permission keys are `billing.manage`, `expenses.manage`, `inventory.manage`,
`inventory.view`, `kitchen.manage`, `menu.manage`, `orders.manage`,
`platform.manage`, `purchasing.manage`, `reports.view`,
`restaurant.settings`, `staff.manage`, and `tables.manage`.

### Columns and data types

`?` means nullable; `AI` means auto-increment. Primary keys and composite keys
are noted. The types below are the live MariaDB metadata types, normalized only
for spacing.

| Table | Columns |
|---|---|
| `activity_logs` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED?`; `user_id BIGINT UNSIGNED?`; `action VARCHAR(100)`; `entity_type VARCHAR(80)?`; `entity_id BIGINT UNSIGNED?`; `details TEXT?`; `ip_address VARCHAR(45)?`; `created_at TIMESTAMP` |
| `categories` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `name VARCHAR(100)`; `description VARCHAR(255)?`; `display_order INT`; `is_active TINYINT(1)`; `created_at TIMESTAMP` |
| `dining_tables` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `table_number VARCHAR(30)`; `capacity SMALLINT UNSIGNED`; `location_label VARCHAR(80)?`; `status ENUM('available','occupied','reserved','inactive')`; `created_at TIMESTAMP` |
| `expenses` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `category_id BIGINT UNSIGNED`; `title VARCHAR(150)`; `amount DECIMAL(12,2)`; `expense_date DATE`; `payment_method ENUM('cash','upi','card','bank_transfer','other')`; `notes TEXT?`; `created_by BIGINT UNSIGNED?`; `created_at TIMESTAMP` |
| `expense_categories` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `name VARCHAR(100)` |
| `ingredients` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `name VARCHAR(120)`; `unit VARCHAR(20)`; `minimum_stock DECIMAL(12,3)`; `unit_cost DECIMAL(12,4)`; `is_active TINYINT(1)` |
| `inventory_stock` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `ingredient_id BIGINT UNSIGNED`; `quantity_on_hand DECIMAL(14,3)`; `updated_at TIMESTAMP` |
| `invoices` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `order_id BIGINT UNSIGNED`; `invoice_number VARCHAR(40)`; `subtotal DECIMAL(12,2)`; `discount_amount DECIMAL(12,2)`; `service_charge_amount DECIMAL(12,2)`; `tax_amount DECIMAL(12,2)`; `total_amount DECIMAL(12,2)`; `status ENUM('unpaid','partially_paid','paid','void')`; `issued_at DATETIME` |
| `invoice_items` | `id BIGINT UNSIGNED PK AI`; `invoice_id BIGINT UNSIGNED`; `item_name VARCHAR(140)`; `quantity INT UNSIGNED`; `unit_price DECIMAL(12,2)`; `line_total DECIMAL(12,2)` |
| `menu_items` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `category_id BIGINT UNSIGNED`; `name VARCHAR(140)`; `description TEXT?`; `image_path VARCHAR(255)?`; `price DECIMAL(12,2)`; `is_available TINYINT(1)`; `preparation_minutes SMALLINT UNSIGNED?`; `created_at TIMESTAMP`; `updated_at TIMESTAMP` |
| `orders` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `table_id BIGINT UNSIGNED?`; `order_number VARCHAR(40)`; `order_type ENUM('dine_in','takeaway')`; `source ENUM('pos','qr')`; `status ENUM('pending','accepted','preparing','ready','completed','cancelled')`; `customer_name VARCHAR(120)?`; `customer_phone VARCHAR(30)?`; `notes TEXT?`; `subtotal DECIMAL(12,2)`; `discount_amount DECIMAL(12,2)`; `service_charge_amount DECIMAL(12,2)`; `tax_amount DECIMAL(12,2)`; `total_amount DECIMAL(12,2)`; `created_by BIGINT UNSIGNED?`; `created_at TIMESTAMP`; `updated_at TIMESTAMP` |
| `order_items` | `id BIGINT UNSIGNED PK AI`; `order_id BIGINT UNSIGNED`; `menu_item_id BIGINT UNSIGNED`; `item_name_snapshot VARCHAR(140)`; `unit_price DECIMAL(12,2)`; `quantity INT UNSIGNED`; `line_total DECIMAL(12,2)`; `item_notes VARCHAR(255)?` |
| `order_status_history` | `id BIGINT UNSIGNED PK AI`; `order_id BIGINT UNSIGNED`; `old_status VARCHAR(30)?`; `new_status VARCHAR(30)`; `changed_by BIGINT UNSIGNED?`; `note VARCHAR(255)?`; `created_at TIMESTAMP` |
| `payments` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `invoice_id BIGINT UNSIGNED`; `payment_method ENUM('cash','upi','card','other')`; `amount DECIMAL(12,2)`; `reference_number VARCHAR(100)?`; `status ENUM('recorded','refunded','void')`; `received_by BIGINT UNSIGNED?`; `paid_at DATETIME` |
| `permissions` | `id SMALLINT UNSIGNED PK AI`; `permission_key VARCHAR(100)`; `description VARCHAR(255)?` |
| `purchase_orders` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `supplier_id BIGINT UNSIGNED`; `purchase_number VARCHAR(40)`; `status ENUM('draft','ordered','partially_received','received','cancelled')`; `total_amount DECIMAL(12,2)`; `ordered_at DATETIME?`; `received_at DATETIME?`; `created_by BIGINT UNSIGNED?`; `created_at TIMESTAMP` |
| `purchase_order_items` | `id BIGINT UNSIGNED PK AI`; `purchase_order_id BIGINT UNSIGNED`; `ingredient_id BIGINT UNSIGNED`; `quantity_ordered DECIMAL(14,3)`; `quantity_received DECIMAL(14,3)`; `unit_cost DECIMAL(12,4)`; `line_total DECIMAL(12,2)` |
| `recipes` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `menu_item_id BIGINT UNSIGNED`; `yield_quantity DECIMAL(12,3)`; `instructions TEXT?` |
| `recipe_ingredients` | `id BIGINT UNSIGNED PK AI`; `recipe_id BIGINT UNSIGNED`; `ingredient_id BIGINT UNSIGNED`; `quantity_required DECIMAL(12,3)` |
| `restaurants` | `id BIGINT UNSIGNED PK AI`; `name VARCHAR(150)`; `slug VARCHAR(160)`; `email VARCHAR(190)?`; `phone VARCHAR(30)?`; `address TEXT?`; `tax_number VARCHAR(60)?`; `currency_code CHAR(3)`; `status ENUM('active','inactive','suspended')`; `created_at TIMESTAMP`; `updated_at TIMESTAMP` |
| `restaurant_settings` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `timezone VARCHAR(60)`; `tax_name VARCHAR(80)?`; `tax_rate DECIMAL(7,4)`; `service_charge_rate DECIMAL(7,4)`; `address TEXT?`; `opening_time TIME?`; `closing_time TIME?`; `logo_path VARCHAR(255)?`; `invoice_prefix VARCHAR(20)`; `updated_at TIMESTAMP` |
| `roles` | `id SMALLINT UNSIGNED PK AI`; `name VARCHAR(50)`; `description VARCHAR(255)?` |
| `role_permissions` | `role_id SMALLINT UNSIGNED PK part`; `permission_id SMALLINT UNSIGNED PK part` |
| `stock_movements` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `ingredient_id BIGINT UNSIGNED`; `movement_type ENUM('purchase','consumption','wastage','adjustment','return')`; `quantity_change DECIMAL(14,3)`; `unit_cost DECIMAL(12,4)?`; `reference_type VARCHAR(40)?`; `reference_id BIGINT UNSIGNED?`; `note VARCHAR(255)?`; `created_by BIGINT UNSIGNED?`; `created_at TIMESTAMP` |
| `suppliers` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `name VARCHAR(140)`; `contact_person VARCHAR(120)?`; `phone VARCHAR(30)?`; `email VARCHAR(190)?`; `address TEXT?`; `is_active TINYINT(1)` |
| `table_qr_codes` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `table_id BIGINT UNSIGNED`; `token CHAR(64)`; `is_active TINYINT(1)`; `created_at TIMESTAMP` |
| `users` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED?`; `role_id SMALLINT UNSIGNED`; `full_name VARCHAR(120)`; `email VARCHAR(190)`; `phone VARCHAR(30)?`; `password_hash VARCHAR(255)`; `must_change_password TINYINT(1)`; `status ENUM('active','inactive','locked')`; `last_login_at DATETIME?`; `created_at TIMESTAMP`; `updated_at TIMESTAMP` |
| `user_sessions` | `id BIGINT UNSIGNED PK AI`; `user_id BIGINT UNSIGNED`; `token_hash CHAR(64)`; `expires_at DATETIME`; `created_at TIMESTAMP`; `last_seen_at DATETIME?` |
| `wastage_records` | `id BIGINT UNSIGNED PK AI`; `restaurant_id BIGINT UNSIGNED`; `ingredient_id BIGINT UNSIGNED`; `quantity DECIMAL(14,3)`; `reason ENUM('expired','damaged','preparation_error','other')`; `notes VARCHAR(255)?`; `recorded_by BIGINT UNSIGNED?`; `recorded_at TIMESTAMP` |

### Primary keys, foreign keys, unique constraints, and indexes

Every table uses its `id` column as the primary key except
`role_permissions`, whose primary key is `(role_id, permission_id)`.

Foreign-key relationships observed in the live database:

- `activity_logs.restaurant_id → restaurants.id`; `activity_logs.user_id → users.id`.
- `categories.restaurant_id → restaurants.id`.
- `dining_tables.restaurant_id → restaurants.id`.
- `expenses.restaurant_id → restaurants.id`; `expenses.category_id → expense_categories.id`;
  `expenses.created_by → users.id`.
- `expense_categories.restaurant_id → restaurants.id`.
- `ingredients.restaurant_id → restaurants.id`.
- `inventory_stock.restaurant_id → restaurants.id`;
  `inventory_stock.ingredient_id → ingredients.id`.
- `invoices.restaurant_id → restaurants.id`; `invoices.order_id → orders.id`.
- `invoice_items.invoice_id → invoices.id`.
- `menu_items.restaurant_id → restaurants.id`; `menu_items.category_id → categories.id`.
- `orders.restaurant_id → restaurants.id`; `orders.table_id → dining_tables.id`;
  `orders.created_by → users.id`.
- `order_items.order_id → orders.id`; `order_items.menu_item_id → menu_items.id`.
- `order_status_history.order_id → orders.id`;
  `order_status_history.changed_by → users.id`.
- `payments.restaurant_id → restaurants.id`; `payments.invoice_id → invoices.id`;
  `payments.received_by → users.id`.
- `purchase_orders.restaurant_id → restaurants.id`;
  `purchase_orders.supplier_id → suppliers.id`;
  `purchase_orders.created_by → users.id`.
- `purchase_order_items.purchase_order_id → purchase_orders.id`;
  `purchase_order_items.ingredient_id → ingredients.id`.
- `recipes.restaurant_id → restaurants.id`; `recipes.menu_item_id → menu_items.id`.
- `recipe_ingredients.recipe_id → recipes.id`;
  `recipe_ingredients.ingredient_id → ingredients.id`.
- `role_permissions.role_id → roles.id`;
  `role_permissions.permission_id → permissions.id`.
- `stock_movements.restaurant_id → restaurants.id`;
  `stock_movements.ingredient_id → ingredients.id`;
  `stock_movements.created_by → users.id`.
- `suppliers.restaurant_id → restaurants.id`.
- `table_qr_codes.restaurant_id → restaurants.id`;
  `table_qr_codes.table_id → dining_tables.id`.
- `users.restaurant_id → restaurants.id`; `users.role_id → roles.id`.
- `user_sessions.user_id → users.id`.
- `wastage_records.restaurant_id → restaurants.id`;
  `wastage_records.ingredient_id → ingredients.id`;
  `wastage_records.recorded_by → users.id`.

Observed unique constraints:

- `restaurants.slug`; `users.email`; `roles.name`; `permissions.permission_key`;
  `user_sessions.token_hash`; `table_qr_codes.token`.
- Composite unique `(restaurant_id,name)` on `categories`, `expense_categories`,
  and `ingredients`.
- Composite unique `(restaurant_id,table_number)` on `dining_tables`.
- Composite unique `(restaurant_id,invoice_number)` and unique `order_id` on
  `invoices`.
- Composite unique `(restaurant_id,order_number)` on `orders`.
- Composite unique `(restaurant_id,purchase_number)` on `purchase_orders`.
- Unique `restaurant_id` on `restaurant_settings`; unique `ingredient_id` on
  `inventory_stock`; unique `menu_item_id` on `recipes`; unique pair
  `(recipe_id,ingredient_id)` on `recipe_ingredients`; unique `table_id` on
  `table_qr_codes`; composite primary key `(role_id,permission_id)` on
  `role_permissions`.

Additional named non-primary indexes observed:

- `activity_logs`: `idx_logs_restaurant_date(restaurant_id,created_at)` and
  `fk_log_user(user_id)`.
- `categories`: `idx_categories_active(restaurant_id,is_active)`.
- `expenses`: `idx_expenses_restaurant_date(restaurant_id,expense_date)`,
  `fk_expense_category(category_id)`, `fk_expense_user(created_by)`.
- `inventory_stock`: `fk_stock_restaurant(restaurant_id)`.
- `invoice_items`: `fk_invoice_items_invoice(invoice_id)`.
- `menu_items`: `idx_menu_restaurant_available(restaurant_id,is_available)`,
  `fk_menu_category(category_id)`.
- `orders`: `idx_orders_created(restaurant_id,created_at)`,
  `idx_orders_kitchen(restaurant_id,status,created_at)`,
  `fk_orders_table(table_id)`, `fk_orders_user(created_by)`.
- `order_items`: `idx_order_items_order(order_id)`, `fk_order_items_menu(menu_item_id)`.
- `order_status_history`: `fk_status_order(order_id)`,
  `fk_status_user(changed_by)`.
- `payments`: `idx_payments_restaurant_date(restaurant_id,paid_at)`,
  `fk_payment_invoice(invoice_id)`, `fk_payment_user(received_by)`.
- `purchase_orders`: `fk_po_supplier(supplier_id)`, `fk_po_user(created_by)`.
- `purchase_order_items`: `fk_po_item_ingredient(ingredient_id)`,
  `fk_po_item_order(purchase_order_id)`.
- `recipes`: `fk_recipe_restaurant(restaurant_id)`.
- `recipe_ingredients`: `fk_recipe_ingredient_ingredient(ingredient_id)`.
- `role_permissions`: `fk_rp_permission(permission_id)`; the role side is covered
  by its composite primary key.
- `stock_movements`: `idx_movements_ingredient_date(ingredient_id,created_at)`,
  `fk_movement_restaurant(restaurant_id)`, `fk_movement_user(created_by)`.
- `suppliers`: `idx_suppliers_restaurant(restaurant_id)`.
- `table_qr_codes`: `fk_qr_restaurant(restaurant_id)`.
- `users`: `idx_users_restaurant_role(restaurant_id,role_id)`,
  `fk_users_role(role_id)`.
- `user_sessions`: `idx_sessions_expiry(expires_at)`, `idx_sessions_user(user_id)`.
- `wastage_records`: `fk_wastage_ingredient(ingredient_id)`,
  `fk_wastage_restaurant(restaurant_id)`, `fk_wastage_user(recorded_by)`.

The database has useful restaurant-scoped columns and indexes, but several
relationships are enforced by separate single-column foreign keys rather than
composite tenant-aware keys. For example, an order's `restaurant_id` and `table_id`
are individually valid without a database constraint proving that the table
belongs to that same restaurant. Current order creation checks this in service
code; future APIs and migrations should maintain that invariant.

### Schema-file reconciliation

The only SQL file found in the repository is
[`database/auth_migration.sql`](./database/auth_migration.sql). It creates
`role_permissions` and `user_sessions` if absent, then inserts permission grants.
It assumes `roles`, `permissions`, and other core tables already exist. The live
schema inspection above, rather than README references or assumptions, was used
as the authoritative source for the table inventory.

## 3. Existing API inventory

“Implemented” below means an active source route and database-backed service
exist. It does not mean an authenticated end-to-end test was performed during
this audit.

| Method and URL | Authentication / role | Request | Response and database behavior | Status |
|---|---|---|---|---|
| `GET /api/health` | None | None | `{success,api,database,details}`; runs `SELECT VERSION(), DATABASE(), @@port`. Failure returns 503 without database details. | Implemented and live-tested: 200. The success body reveals DB version/name/port. |
| `POST /api/auth/login` | Public | URL-encoded `email`, `password`; body limit 8 KiB | Generic success message and HttpOnly cookie; queries active user/hash and inserts a hashed 24-hour session. Invalid credentials 401; missing fields 400; oversized 413. | Implemented; not credential-tested in this audit. |
| `GET /api/auth/me` | Session required | Cookie | Returns `authenticated` and user id, restaurant id, name, email, role, `mustChangePassword`, permissions. Queries session/user/role and role permissions. | Implemented; unauthenticated live result 401. |
| `POST /api/auth/change-password` | Session required; any active role | URL-encoded `currentPassword`, `newPassword`; new password minimum 12 characters; body limit 8 KiB | Success message; locks user row, verifies old hash, writes new PBKDF2 hash, clears password-change flag. Incorrect current password currently maps to 400. | Implemented; not authenticated-tested. |
| `POST /api/auth/logout` | No valid session required to call | Cookie; body unused | Deletes matching session hash when present; always clears cookie on success and returns success message. | Implemented. |
| `GET /api/dashboard` | Restaurant Admin; password change must be complete | None | Returns restaurant name/currency, sales/order/menu/table summary and five recent orders. Queries `restaurants`, `payments`, `orders`, `menu_items`, and `dining_tables`, scoped by session restaurant id. | Implemented; unauthenticated live result 401. |
| `GET /api/restaurants` | Super Admin | None | `{success,restaurants:[...]}` with restaurant identity/contact/status, user count and created time; reads all restaurants and counts users. No filtering or pagination. | Implemented; unauthenticated live result 401. |
| `POST /api/restaurants` | Super Admin | URL-encoded restaurant name/contact/address/tax/currency and initial admin name/email/phone; body limit 16 KiB | HTTP 201; creates restaurant, initial Restaurant Admin with forced password-change flag, and default settings in one transaction. Returns ids, slug, email, and a generated temporary password once. No plan is accepted by the service. | Implemented; not authenticated-tested. |
| `GET /api/pos/bootstrap` | Restaurant Admin; password change must be complete | None | `{success,restaurant,categories,menuItems,tables}`; reads active restaurant/settings, active categories/items, and available tables scoped by restaurant id. | Implemented; unauthenticated live result 401. Operational tables currently empty. |
| `POST /api/pos/orders` | Restaurant Admin; password change must be complete | JSON: order type, table id for dine-in, optional customer/name/notes, required discount object, item ids/quantities/notes; max 100 item entries and 16 KiB | HTTP 201 with `{success,message,data}`. Validates tenant ownership/availability, recalculates menu prices/taxes/charges, inserts order/items/status history, occupies table atomically. It hardcodes `source='pos'`. | Implemented; not order-tested during audit. |
| `GET /api/pos/orders` | Restaurant Admin; password change must be complete | Query: `page`, `limit` (maximum 100), `search`, `status`, `orderType`, `from`, `to` | `{success,orders,pagination}`; count and page queries filter on authenticated restaurant id. Search is order-number-only. | Implemented. |
| `GET /api/pos/orders/{id}` | Restaurant Admin; password change must be complete | Positive integer order id | `{success,order}` with order/table, item snapshots, status history, and invoice summary; queries include restaurant scope. | Implemented. |
| `POST /api/pos/orders/{id}/status` | Restaurant Admin; password change must be complete | JSON `status`, optional note | `{success,message,data}`; locks tenant-scoped order, validates allowed transition, records history, and may release table. | Implemented. |
| `POST /api/pos/orders/{id}/invoice` | Restaurant Admin; password change must be complete | JSON object (frontend sends `{}`) | HTTP 201 `{success,message,data}`; creates one invoice from order totals, using restaurant prefix and unique invoice constraints. | Implemented. |
| `GET /api/pos/invoices/{id}` | Restaurant Admin; password change must be complete | Positive integer invoice id | `{success,invoice}` including order/customer, totals, item list, payment list, paid/outstanding totals; tenant-filtered. | Implemented. |
| `POST /api/pos/invoices/{id}/payments` | Restaurant Admin; password change must be complete | JSON `paymentMethod`, positive `amount`, optional `referenceNumber` | HTTP 201 `{success,message,data}`; locks invoice, rejects void/overpayment, inserts a `recorded` payment and updates invoice payment status transactionally. | Implemented as manual payment recording, not gateway processing. |

POS status codes include 401 authentication, 403 role/password-change, 400 malformed
or invalid input, 404 missing resource/route, 405 unsupported method, 409 conflict,
413 request too large, 415 unsupported content type, 422 semantic validation, and
500 generic failure. Auth/dashboard/restaurant route status handling is less
uniform, as described above.

No current backend endpoints exist for restaurant menu/category/table CRUD,
kitchen queues, reservations, customer profiles, staff management, reports,
restaurant settings, public QR menu/session/orders, or the Super Admin modules
beyond restaurant list/create.

### Functional caveats in existing APIs

- POS invoice creation inserts `invoices` but does not insert `invoice_items`.
  Invoice detail currently builds item lines from `order_items`; the
  `invoice_items` table remains empty and unused by the service.
- POS payment recording is a local ledger entry (`recorded`), not a card/UPI
  processor integration or settlement verification.
- POS order requests do not support modifiers/add-on snapshots. Order creation
  always sets `source='pos'`, although the database enum already allows `qr`.
- `POSReadService` scopes order/invoice reads and updates with the authenticated
  restaurant id. `POSOrderService` also verifies the requested table and menu
  item restaurant. These are sound application-level tenant checks.
- `RestaurantService` creates every restaurant as `active` and ignores the
  frontend's plan selection. It does not create subscription data because no
  subscription schema exists.

## 4. Frontend-to-backend integration audit

The active frontend is the separately specified XAMPP directory. Its
[`API_CONTRACT.md`](../../../../../Applications/XAMPP/htdocs/diningos/docs/API_CONTRACT.md),
[`FRONTEND_ARCHITECTURE.md`](../../../../../Applications/XAMPP/htdocs/diningos/docs/FRONTEND_ARCHITECTURE.md),
and [`FRONTEND_TESTING_CHECKLIST.md`](../../../../../Applications/XAMPP/htdocs/diningos/docs/FRONTEND_TESTING_CHECKLIST.md)
document the API/repository split. `api-client.js` includes cookie credentials
and normalizes HTTP errors. `real-repositories.js` wraps auth, dashboard,
POS/order/invoice/payment, and restaurant APIs. `mock-repositories.js` covers
operational demo modules; `repository-provider.js` exposes both. Dashboard, POS,
and Orders pages also contain their own direct `fetch` helpers rather than all
using the shared API client/repository layer.

| Frontend module | Current backend mapping |
|---|---|
| Login, session check, logout, forced password change | Real `/api/auth/*` endpoints. Cookie credentials are included; password reset is not. |
| Forgot password | Local demo confirmation only; no reset-request endpoint and no email is sent. |
| Session-expired / unauthorized screens | Static frontend routes. No backend session-renewal or account-recovery flow beyond re-login. |
| Dashboard | Real `GET /api/dashboard`, after `/api/auth/me`; data is database-backed and restaurant-scoped. |
| POS | Real `/api/pos/bootstrap` and `POST /api/pos/orders`; server recalculates prices and bills. |
| Orders | Real list/detail/status APIs. |
| Restaurant invoices and payments | Real POS invoice/detail/payment endpoints; payment is manual recording, not gateway processing. |
| Kitchen/KDS | Mock-only `DiningOSMockRepositories.kitchen` over local demo orders. Schema has order statuses/history, but there is no KDS API. |
| Menu and categories | Mock CRUD in local storage. Real `categories`/`menu_items` tables exist and POS bootstrap reads them; there are no write/list APIs outside bootstrap. |
| Tables and floor layout | Mock CRUD/floor. Real `dining_tables` exists and POS bootstrap returns available tables; no table CRUD or layout persistence API. |
| Reservations | Mock CRUD; no reservation table or API. |
| Customers / profiles | Mock CRUD; no `customers` table/API. Orders retain optional name/phone snapshots only. |
| Staff and permissions | Mock CRUD. `users`, `roles`, and `role_permissions` exist, but no staff/user/role-management endpoints. The API returns permission keys but does not use them to authorize actions. |
| Restaurant reports | Mock/hard-coded dashboard figures and chart; no report endpoint. A mock report repository exists but the rendered sample figures are not a live query. |
| Restaurant settings | Mock/local storage. `restaurant_settings` exists, but no read/update endpoint. |
| QR management | Mock QR tokens, generated in-browser and stored in `diningos_qr_demo_state`. The live `table_qr_codes` table is unused; no QR management API. |
| Customer QR menu and ordering | Public page is unauthenticated and uses local mock menu/session/order state. It validates name/mobile locally, persists session/order data in localStorage, and simulates My Orders/status. No server session, token validation, real order creation, or real status feed. |
| Super Admin authentication/shell | Real `/api/auth/me` and logout, with a client-side `super_admin` role check; backend role checking remains authoritative for existing restaurant APIs. |
| Super Admin restaurant directory | The current routed `super-restaurants.html` renderer uses `SuperAdminDemoData`, not the real `GET /api/restaurants` API. A real repository/helper exists, but that route does not use it. |
| Super Admin restaurant onboarding | Real `POST /api/restaurants` creates the restaurant/admin/default settings and displays the generated temporary password. The selected plan is not persisted or enforced; created restaurants are always active. |
| Super Admin dashboard/analytics/applications/activity | Mock arrays and derived sample metrics. The “applications” renderer reuses subscription sample data; activity uses mock audit data. |
| Super Admin plans/subscriptions/renewals/payments/invoices | Mock arrays. Super Admin invoices reuse the mock payments collection. Existing `payments`/`invoices` are restaurant order billing, not platform subscription billing. |
| Super Admin users/admin accounts/notifications/support/audit | Mock-only. User rows include platform roles not present in the live `roles` table; buttons show demo notices rather than make backend changes. |
| Super Admin General/Branding/System settings | Independent browser localStorage namespaces, explicitly demo-only. They do not update server configuration. |

The Super Admin demo dataset contains four sample restaurants, which does not
match the one restaurant in the actual database. It must not be presented as live
platform analytics.

There is also a small `./frontend/` folder inside the Java repository containing
only an older login, CSS/JS, and a basic Super Admin profile page. It is not the
full frontend specified for this audit. It is a second, incomplete frontend
copy and should be clearly labeled or removed only through a separately approved
scope decision; this audit did not change it.

Additional routing issue: `login.js` sends `cashier` users to `cashier.html`, but
no such active route exists in the XAMPP frontend. It sends `kitchen_staff` to
`kitchen.html`, whose shared module shell currently admits only
`restaurant_admin`, so the intended kitchen role cannot use that page.

## 5. Missing backend functionality

### Restaurant Admin

- **Kitchen/KDS:** no role-scoped queue/read/status API. Existing orders/status
  history are a useful persistence base.
- **Menu and categories:** schema exists; no CRUD, validation, image storage
  strategy, availability/category management, or option/modifier API.
- **Tables/floor layout:** table schema and POS availability query exist; no
  CRUD, floor plan coordinates/layout persistence, or reservation-aware
  availability API.
- **QR ordering:** a per-table QR table exists but is empty and unused; no
  token-generation/rotation/active-state/resolve APIs. No restaurant-wide QR
  representation is present in the current table-specific structure.
- **Reservations:** no table/API.
- **Customers:** no customer entity/profile/consent/verified phone API.
- **Staff and permissions:** no user CRUD, role assignment, permission-aware
  authorization, account invite/reset, or role management API.
- **Reports:** no report endpoints; existing order/payment/expense tables can
  support scoped aggregates.
- **Restaurant settings:** table exists, no read/update API.

### Customer QR Ordering

The required
**Scan QR → enter name/mobile → browse menu → select items → review cart → place
order → My Orders/status** flow currently exists only as a browser demo.

Missing server-side capabilities:

1. Validate/resolve an active opaque QR token to a restaurant and optional table.
2. Return public restaurant/menu context without exposing internal tenant IDs as
   authority.
3. Establish a customer identity/session. A mobile number and name supplied by a
   browser are not verification.
4. Persist customer/session ownership and associate multiple orders with it.
5. Validate item availability, quantities, modifier choices, and table ownership
   server-side; compute price/tax/charges on the server.
6. Create `source='qr'` orders transactionally and provide a safe status feed.
7. Retrieve only orders owned by the verified session/customer.

The current QR demo stores tokens, customer names/mobile numbers, and demo orders
in browser localStorage. The token repository is also local to the browser that
generated the QR code. On a different customer device, the browser does not
possess that QR record and cannot resolve the generated token through the current
implementation. This makes the feature a same-browser demo, not a deployable
cross-device QR ordering system.

### Super Admin

Missing real backend support for platform dashboard/analytics, restaurant search
and profile/status changes, application review, subscription plans and lifecycle,
renewals/grace/expiry, platform payments/invoices, platform users/admin accounts,
notifications, support tickets, audit queries, and general/branding/system
configuration. `/api/restaurants` list/create is the only existing platform
business API. The existing restaurant `payments` and `invoices` tables must not
be repurposed as platform subscription billing.

## 6. Security and multi-tenancy assessment

### Existing strengths

- PBKDF2-HMAC-SHA256 with per-password random salt and 210,000 iterations.
- Cryptographically random 32-byte session tokens; only SHA-256 token hashes are
  persisted; cookie is HttpOnly and SameSite=Lax; database expiry is checked.
- No password hash or session token is returned by `/api/auth/me`.
- Prepared statements are used in inspected database queries; dynamic POS query
  filters are parameter-bound and SQL sort/order expressions are fixed in code.
- POS services derive restaurant scope from the authenticated session and
  include restaurant predicates in order, invoice, table, and menu-item access.
- Order creation validates tenant ownership of selected table/menu items and
  recomputes prices/totals from database values.
- POS multi-row writes are transactional and use row locks where needed for
  order/table/payment consistency.
- POS has request-size limits, typed input validation, status transition rules,
  and distinct conflict/validation/not-found responses.
- Restaurant creation returns the generated temporary password in the authorized
  response only; it is not shown as a known/deterministic credential in source.

### Gaps and risks

| Priority | Finding | Readiness impact / recommendation |
|---|---|---|
| High | Database source defaults to `root` and an empty password when environment values are absent. | Configure a dedicated least-privilege MariaDB account and fail startup when production credentials are missing. Keep secrets outside source control. |
| High | Role permissions are not enforced by controllers; authorization is hardcoded to `restaurant_admin` or `super_admin`. `RestaurantController` omits `must_change_password`. | Add a shared server-side authorization guard and enforce role, permission, tenant, active status, and mandatory-password-change policy on every protected endpoint. |
| High | Public QR ordering has no backend identity, token validation, order ownership, or endpoint. | Never authorize My Orders using mobile number alone. Use a short-lived verified customer session/OTP and bind every order read to that session. |
| High | No login rate limit, failed-attempt tracking, account lockout workflow, or reset-token flow is implemented. `locked` is a data status but no attempt counter/lock process exists. | Add throttling, lockout/recovery controls and generic user-facing errors before production. |
| High | HTTP-only local server is not TLS; session cookie lacks `Secure`. There is no explicit CSRF token or request-origin enforcement on state-changing routes. | Terminate TLS at a controlled proxy, set Secure cookies in production, and implement deployment-appropriate CSRF/origin protection. CORS is not a CSRF defense. |
| Medium | Nine of 19 session rows were expired and remain in the database; `last_seen_at` and `last_login_at` are not updated. | Add safe session cleanup and lifecycle observability without logging tokens. |
| Medium | Restaurant and child foreign keys are often separate single-column FKs, so the database does not guarantee tenant-consistent references. | Add composite tenant-aware keys/constraints where feasible and retain service-level checks. |
| Medium | `table_qr_codes.token` is stored as a `CHAR(64)` token, with no expiry/revocation history or token-resolution API. | Use high-entropy opaque tokens, store a digest or encrypted secret according to reissue requirements, rate-limit resolution, support revocation/rotation, and audit changes. |
| Medium | `/api/health` publicly returns database version, database name, and port. | Return only liveness/readiness booleans publicly; keep detailed diagnostics restricted to logs/ops access. |
| Medium | Context prefix matching is not followed by exact path checks in health/auth/dashboard handlers. | Reject unexpected subpaths explicitly and add route tests for prefix/suffix cases. |
| Medium | Error logs include exception messages for several controllers; database errors may reveal schema/SQL detail to local logs. | Use structured, redacted server logs with correlation IDs; keep client errors generic and do not log passwords/cookies. No credential logging was observed in the inspected code. |
| Medium | Manual payment records are treated as recorded payments without a payment-provider event, idempotency key, or external settlement confirmation. | Keep “record payment” clearly administrative; add gateway/webhook verification and idempotent event processing before claiming online payment integration. |
| Low/Medium | Auth/dashboard/restaurant JSON is hand-built with a limited escape helper, while POS has a proper serializer. | Use a shared JSON serializer for all responses and test control-character inputs. |
| Low/Medium | No automated backend test suite was found; no full schema migration baseline is present. | Add schema migrations, integration tests against MariaDB, tenant-isolation tests, and CI checks before extending modules. |

### Tenant and customer ownership conclusions

Implemented Restaurant Admin APIs consistently derive tenant id from the
server-side session and filter POS resources by that id. The current schema and
source do not expose a customer-facing order retrieval API. Existing
`orders.customer_phone` is only a denormalized snapshot; it is not a safe
authorization factor. Any future QR session must use an opaque, revocable
server-side credential (preferably an HttpOnly cookie) tied to a verified
customer/visit, restaurant, and QR-resolved table. A public order reference or
mobile number must not grant access to another person's order.

## 7. Proposed database architecture

Preserve and extend the existing schema; do not duplicate `orders`, `invoices`,
`payments`, `roles`, `users`, `dining_tables`, `categories`, or `menu_items`.
Create versioned, reversible MariaDB migrations before deploying any changes.

### Reuse existing tables and add only required capability

1. **Restaurant CRUD:** use `restaurants` and `restaurant_settings`; add API
   behavior first. Preserve existing status values unless a reviewed migration
   is needed.
2. **Menu/categories/tables/settings:** use current tables. Add modifier groups
   and options (`menu_modifier_groups`, `menu_modifier_options`, and item/group
   associations) plus `order_item_modifiers` snapshots if add-ons are required.
3. **Orders/KDS:** reuse `orders` and `order_status_history`. Add optional
   customer/session references and QR provenance to `orders` through a
   backward-compatible migration. Keep the existing `source` enum and have the
   server set the source; do not trust a browser-supplied source.
4. **Invoices:** populate `invoice_items` with immutable snapshots when creating
   an invoice; preserve existing order/invoice endpoints.
5. **Audit:** use existing `activity_logs` for platform and restaurant actor,
   action, target, restaurant, timestamp, and details. Add missing service writes
   and read endpoints rather than introducing a duplicate generic log table.
6. **QR codes:** evolve/generalize existing `table_qr_codes` to support
   restaurant-wide and table-scoped QR records, explicit scope, active/revoked
   state, and tenant-consistent table linkage. Avoid keeping both this table and
   a parallel QR registry. Return a new opaque token only at creation/rotation;
   store a digest or otherwise protect retrievable token material.
7. **Customers and visits:** add `customers` (restaurant-scoped identity and
   verification metadata) and `public_order_sessions` (hashed session credential,
   customer, restaurant, QR code, table, creation/expiry/revocation). Add a
   short-lived `customer_verification_challenges` table only if OTP challenge
   lifecycle/rate limits require persistence; store challenge/OTP hashes, attempt
   limits, expiry and delivery status, never plaintext codes.
8. **Reservations:** add `reservations` with restaurant, optional customer/table,
   time range, party size, status, notes, actor and timestamps; make table/time
   collision rules explicit.
9. **Floor layout:** add floor/zone and table-position data (or nullable position
   fields on `dining_tables`) only after the floor-plan interaction contract is
   agreed.
10. **Platform subscriptions:** add `subscription_plans` and
    `restaurant_subscriptions` with price/currency/interval, trial and grace
    windows, period boundaries, lifecycle status, and external provider ids.
    Add a separate `platform_invoices` and `platform_payment_transactions`
    ledger. Do not mix platform charges with restaurant guest invoice/payment
    tables.
11. **Onboarding applications:** add `restaurant_applications` only if a real
    review/approval queue is required; keep application status distinct from
    created restaurant status and subscription status.
12. **Support and notifications:** add `support_tickets` plus
    `support_ticket_messages`/resolution notes, and
    `platform_notifications`/delivery records only when delivery/retry history is
    required.
13. **Platform settings:** store typed, versioned settings with namespace and
    update actor (or dedicated platform settings tables) for business, branding,
    and system configuration. Do not use the restaurant settings row or browser
    localStorage for server-wide controls.
14. **Staff:** reuse `users`, `roles`, and `role_permissions`; consider
    tenant-aware composite constraints for restaurant users and permission
    assignments rather than creating duplicate staff tables.
15. **Reports:** initial reports can aggregate existing operational tables; no
    report-fact table is needed until scale/latency requirements justify one.

All new tenant-owned references should enforce restaurant consistency at both
service and database levels where MariaDB permits it. Use indexes around common
`(restaurant_id,status,date)` filters and enforce unique identifiers within the
correct tenant.

## 8. Proposed API architecture

Keep all existing routes and response shapes compatible. Add new routes behind
the same Java `HttpServer`, JDBC, MariaDB, cookie-session, and
`ApiResponse`/`POSJson` conventions. Do not add a framework or database.

### Restaurant operations

- `GET/POST /api/menu/categories`, `GET/PUT/DELETE /api/menu/categories/{id}`.
- `GET/POST /api/menu/items`, `GET/PUT/DELETE /api/menu/items/{id}`; option
  groups/options endpoints if modifiers are enabled.
- `GET/POST /api/tables`, `GET/PUT/DELETE /api/tables/{id}` and floor-layout
  persistence routes if the UI requires it.
- `GET/PUT /api/restaurant/settings`.
- `GET/POST /api/staff`, `GET/PUT/DELETE /api/staff/{id}` with explicit
  permission assignment and account invitation/reset semantics.
- `GET /api/reports/sales` (date range, grouping, pagination/limits, tenant
  scope from session).
- `GET /api/kitchen/orders` and `POST /api/kitchen/orders/{id}/status`, or a
  documented reuse of order routes with kitchen role/permission enforcement.
- Reservation CRUD/search routes under `/api/reservations`.
- Customer list/profile routes under `/api/customers`; restrict PII to
  authorized staff and audit access where appropriate.

### QR public ordering

- Admin-managed QR list/create/activate/deactivate/regenerate routes should scope
  the restaurant from the authenticated session and validate table ownership.
- `GET /api/public/menu/{opaqueToken}` resolves restaurant, table, menu,
  availability, and public-safe modifier options. It must not require the admin
  cookie.
- `POST /api/public/customer-sessions` begins registration/OTP verification for
  the QR-resolved visit; `POST /api/public/customer-sessions/verify` verifies the
  challenge and issues a short-lived, opaque, HttpOnly cookie.
- `POST /api/public/orders` requires that session, accepts only item/option
  references, quantities and notes, resolves restaurant/table from the token,
  recomputes all amounts, and uses an idempotency key.
- `GET /api/public/orders` returns multiple orders belonging to the current
  verified session/visit. `GET /api/public/orders/{reference}` is optional and
  remains session-scoped. Neither route may authorize by phone or reference
  alone.
- Persist status transitions in `order_status_history`; return only the
  customer's permitted order fields.

### Super Admin/platform

- Preserve existing `GET/POST /api/restaurants`; add paginated/searchable
  directory/detail/update/status/activity operations without breaking the
  existing list/create response.
- Add platform dashboard/analytics endpoints backed by real restaurant,
  subscription, invoice, and payment tables.
- Add application-review routes only with a real applications lifecycle.
- Add plan and subscription read/write routes, renewal/expiry operations with
  explicit audit and idempotency.
- Add separate platform invoice/payment endpoints; never reuse guest POS payment
  endpoints for subscription collection.
- Add platform user/admin management, notifications, support ticket lifecycle,
  audit-log filters, and settings endpoints with server-side Super Admin
  authorization.

### Shared API contract

For new routes, document request fields, pagination, status transitions, errors,
and tenant/role rules. Use one JSON serializer and a consistent error envelope
with stable `code` and human-readable `message`. Do not change existing response
shapes without compatibility tests or versioning. Validate exact route paths,
content type, body size, ids, dates, numeric ranges, and allowed enum values.

## 9. Phased implementation plan

1. **Foundation and preservation tests**
   - Add a complete migration baseline for the existing live schema and forward
     migration process; verify it against a disposable MariaDB database.
   - Add integration tests for current auth, dashboard, POS bootstrap, order
     transactions, status transitions, invoices, payments, and restaurant
     provisioning. Capture existing responses before changing internals.
   - Add common exact-path dispatch, role/permission/tenant guard, password-change
     guard, redacted logging, CSRF/origin policy, production cookie/TLS config,
     login throttling, session expiry cleanup, and stable error serialization.
   - Preserve all working routes and cookie/session architecture.
2. **Restaurant CRUD on existing schema**
   - Implement categories/menu/table/settings/staff APIs using current tables.
   - Add tenant constraint tests, unique-conflict tests, and permission checks.
   - Connect current mock-backed pages only after endpoint contract and browser
     regression tests pass.
3. **Orders, KDS, reservations, customers, and reports**
   - Add kitchen-role order reads/status transitions using existing
     `orders`/`order_status_history`.
   - Add reservations and customer tables/APIs; add modifier snapshot tables if
     modifiers are in scope.
   - Add scoped reports using actual order/payment/expense sources.
4. **QR customer ordering**
   - Extend/reuse `table_qr_codes`, add verified public customer/session
     ownership, then implement public menu, OTP session, order submission, and
     My Orders.
   - Test inactive/rotated token rejection, restaurant/table isolation, price
     tampering, duplicate submissions, expiry, session revocation, and
     cross-customer order access.
5. **Platform SaaS administration**
   - Add application lifecycle, plans, subscriptions, renewals, distinct platform
     billing records, restaurant status/activity, platform accounts, and dashboard
     analytics.
   - Tie onboarding plan selection to a real transaction and an explicit
     trial/subscription state; do not create an active paid restaurant if the
     selected plan was not persisted.
6. **Platform operations and audit**
   - Add support tickets, notifications/delivery history, audit queries, and
     server-backed general/branding/system settings.
   - Add retention, backup/restore, operator runbooks, and final UI integration
     tests.

## 10. Risks and recommendations

- **Protect existing behavior:** preserve current endpoint paths, cookie name,
  role model, and successful POS workflows. Add contract tests before changing
  shared authentication or billing code.
- **Migrations:** current repository lacks a complete schema baseline. Generate
  and verify a baseline from the actual MariaDB schema, then use incremental,
  reviewed migrations with backups and rollback plans. Do not rely on manual
  phpMyAdmin state as the sole source of truth.
- **Data isolation:** add tenant ownership checks to every new handler; never
  accept frontend `restaurantId` as authority. Add negative tests that submit
  another restaurant's table, menu item, order, invoice, user, or QR code id.
- **Customer privacy:** current QR name/mobile persistence in localStorage is
  suitable only for the explicitly labeled demo. Production must not store
  customer auth/session credentials in browser-readable storage. Use OTP or
  equivalent identity verification and session-scoped retrieval; apply data
  retention and deletion policies.
- **QR tokens:** the existing server schema is a useful starting point but has
  no server lifecycle. Ensure enough entropy, safe storage, rotation/revocation,
  rate limits, and table/restaurant association; avoid internal IDs as public
  authorization.
- **Subscription separation:** restaurant guest invoices/payments are not
  platform subscriptions. Keep ledgers, reconciliation, lifecycle, currencies,
  refunds, provider references, and idempotency separate.
- **Financial accuracy:** keep monetary calculations server-side with decimal
  arithmetic and database snapshots; record invoice items and payment events
  immutably. Manual payment recording must remain clearly distinct from online
  processing.
- **Authorization:** seeded permission rows are not effective protection until
  used in controllers. Restrict platform-only actions and password-change
  enforcement at the server, not just sidebar routing.
- **Operational hygiene:** replace the empty-root-password default for deployed
  environments, protect secrets, use HTTPS/Secure cookies, minimize health
  diagnostics, rotate logs, and remove expired sessions.
- **Frontend consistency:** mock data and actual database state currently
  diverge. Clearly label demo values; connect each page only to real APIs with
  regression coverage. Fix the missing cashier route and kitchen-role gate as
  part of the role/API integration work.
- **Auditability:** `activity_logs` exists but is empty and has no current
  writers. Add audit events in the same transaction as sensitive platform
  status, subscription, payment, permission, and account changes.

## Readiness conclusion

**Already working:** the Java/MariaDB service is live; password hashing,
server-side hashed-token sessions, `/api/auth/*`, a Restaurant Admin dashboard,
POS bootstrap, transaction-backed POS orders and status history, restaurant
invoices, manual payment records, and Super Admin restaurant list/create are
implemented in source. The actual database has the tables those current APIs
use.

**Missing:** most restaurant CRUD and role-specific APIs, all real customer QR
ordering/session ownership, reservations/customers/KDS/reports/settings APIs,
and nearly all platform subscription/billing/notification/support/audit/config
APIs. The live operational tables are currently empty, and much of the frontend
shows local demo data.

**Implement first:** establish versioned schema migrations and preservation
tests; then harden shared server-side authorization/tenant guards and connect the
existing menu/category/table/settings/staff tables through real APIs. Build QR
customer sessions and platform subscription architecture only after those
foundations and their security tests are approved.

**Audit stopped here. No implementation was performed.**
