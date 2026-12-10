# DiningOS Schema Consolidation & Reconciliation Report

This document reconciles the standalone clean-install SQL script [DiningOS_Fresh_Setup.sql](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/database/DiningOS_Fresh_Setup.sql) against the incremental migration chain:

1. [V1__baseline.sql](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/database/migrations/V1__baseline.sql)
2. [V2__complete_platform_schema.sql](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/database/migrations/V2__complete_platform_schema.sql)
3. [V3__integrity_and_security_fixes.sql](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/database/migrations/V3__integrity_and_security_fixes.sql)
4. [V4__unified_dining_sessions.sql](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/database/migrations/V4__unified_dining_sessions.sql)
5. Backend SQL references across `backend/src/diningos/*.java` and [MigrationRunner.java](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/backend/src/diningos/MigrationRunner.java).

> **Verification scope:** All comparisons below were verified via static SQL DDL parsing and source-code inspection (`0` structural diffs across all 50 application tables, `0` broken foreign keys, balanced SQL quotes/parentheses). **No SQL statements were executed against a live MariaDB server in this session.**

---

## 1. Original Migration SHA-256 Checksums

| Version | Migration File | `MigrationRunner` Description | SHA-256 Checksum |
|---|---|---|---|
| `1` | `V1__baseline.sql` | `baseline` | `72436d4595d55de98ddd1c957d488dcbd186917029b8888a40f64bbf42361beb` |
| `2` | `V2__complete_platform_schema.sql` | `complete platform schema` | `1ad01ce8479db87ac7dae23bd9d55f933dc054d9d0ce5c5aee9e1186abc95781` |
| `3` | `V3__integrity_and_security_fixes.sql` | `integrity and security fixes` | `19740d9bd3caa8f5ef3a84fc22ab712a5fe8362d03782750e89a671fb64d90a3` |
| `4` | `V4__unified_dining_sessions.sql` | `unified dining sessions` | `7c3bf00ef0d76488052f6e380fe80100b58526725b6f3717bf05cedce4401145` |

---

## 2. Tables Included (51 Total)

### V1 Baseline Tables Preserved & Upgraded in Place (29 Tables)
`roles`, `permissions`, `role_permissions`, `restaurants`, `restaurant_settings`, `users`, `user_sessions`, `activity_logs`, `dining_tables`, `categories`, `menu_items`, `table_qr_codes` *(legacy compatibility)*, `orders`, `order_items`, `order_status_history`, `invoices`, `invoice_items`, `payments`, `ingredients`, `inventory_stock` *(legacy & aggregate stock table)*, `stock_movements`, `wastage_records`, `recipes`, `recipe_ingredients`, `suppliers`, `purchase_orders`, `purchase_order_items`, `expense_categories`, `expenses`.

### V2 Expansion Tables (19 Tables)
`branches`, `branch_inventory_stock`, `password_reset_tokens`, `notifications`, `customers`, `reservations`, `menu_item_modifiers`, `order_item_modifiers`, `qr_codes`, `qr_otp_challenges`, `qr_customer_sessions`, `subscription_plans`, `restaurant_subscriptions`, `platform_invoices`, `platform_payments`, `restaurant_applications`, `support_tickets`, `support_ticket_messages`, `platform_settings`.

### V4 Unified Dining Session & Consolidated Billing Tables (2 Tables)
`dining_sessions`, `invoice_orders`.

### Migration Tracking Table (1 Table)
`schema_migrations` — matches the DDL in [MigrationRunner.java](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/backend/src/diningos/MigrationRunner.java#L603-L609).

---

## 3. Incremental V2, V3 & V4 Structural Changes Consolidated into `CREATE TABLE`

| Table | Origin | Columns, Indexes & Constraints Merged into Final `CREATE TABLE` |
|---|---|---|
| `users` | V2 | `branch_id` (`bigint(20) unsigned DEFAULT NULL`), `KEY idx_users_branch`, `CONSTRAINT fk_users_branch` (`ON DELETE SET NULL`) |
| `user_sessions` | V2 | `active_branch_id`, `KEY idx_sessions_branch`, `CONSTRAINT fk_sessions_branch` (`ON DELETE SET NULL`) |
| `dining_tables` | V2 | `branch_id`, `KEY idx_tables_branch`, `CONSTRAINT fk_tables_branch` (`ON DELETE SET NULL`) |
| `orders` | V2 + V4 | `branch_id`, `customer_id`, `fulfillment_type`, `delivery_address`, `cancelled_reason`, `inventory_deducted`, `KEY idx_orders_branch_status`, `KEY idx_orders_customer`, `CONSTRAINT fk_orders_branch`, `CONSTRAINT fk_orders_customer` (`ON DELETE SET NULL`) (V2); `dining_session_id`, `qr_customer_session_id`, `discount_type`, `discount_value`, `KEY idx_orders_dining_session`, `KEY idx_orders_qcs`, `fk_orders_dining_session`, `fk_orders_qcs` (V4) |
| `order_items` | V2 + V3 + V4 | `unit_modifier_total` (V2), `inventory_deducted tinyint(1) NOT NULL DEFAULT 0`, `KEY idx_oi_deducted` (`order_id, inventory_deducted`) (V3); `kitchen_status`, `kot_batch`, `created_at`, `updated_at`, `KEY idx_oi_kitchen` (V4) |
| `invoices` | V2 + V3 + V4 | `branch_id`, `void_reason`, `voided_by`, `voided_at`, `KEY idx_invoices_branch`, `fk_invoices_branch`, `fk_invoices_voided_by` (V2); `customer_visit_recorded`, `customer_credited_amount` (V3); `dining_session_id`, `active_session_id`, `KEY idx_invoices_order`, `KEY idx_invoices_session`, `UNIQUE KEY uq_inv_active_session` (replaces `uq_invoice_order`), `fk_invoices_dining_session` (V4) |
| `qr_customer_sessions` | V2 + V4 | `dining_session_id`, `KEY idx_qcs_dining_session`, `fk_qcs_dining_session` (V4) |
| `payments` | V2 | `branch_id`, `refund_reason`, `refunded_by`, `refunded_at`, `KEY idx_payments_branch`, `fk_payments_branch`, `fk_payments_refunded_by` |
| `stock_movements` | V2 | `branch_id`, `KEY idx_movements_branch`, `CONSTRAINT fk_movements_branch` |
| `wastage_records` | V2 | `branch_id`, `KEY idx_wastage_branch`, `CONSTRAINT fk_wastage_branch` |
| `purchase_orders` | V2 | `branch_id`, `subtotal`, `tax_amount`, `notes`, `KEY idx_po_branch`, `CONSTRAINT fk_po_branch` |
| `expenses` | V2 | `branch_id`, `receipt_path`, `status`, `void_reason`, `voided_by`, `voided_at`, `KEY idx_expenses_branch`, `fk_expenses_branch`, `fk_expenses_voided_by` |
| `activity_logs` | V2 | `branch_id`, `KEY idx_logs_action`, `CONSTRAINT fk_logs_branch` |
| `categories` | V2 | `updated_at timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp()` |
| `menu_items` | V2 | `is_active tinyint(1) NOT NULL DEFAULT 1`, `KEY idx_menu_active` |
| `restaurant_settings` | V2 | `receipt_footer`, `order_types_enabled`, `auto_deduct_inventory`, `require_qr_otp` |
| `recipes` | V2 | `updated_at timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp()` |
| `restaurant_applications` | V3 | `reference_code varchar(32) DEFAULT NULL`, `UNIQUE KEY uq_app_reference` (`reference_code`) |

---

## 4. Seed Data Included

- **`roles` (4 rows):** `super_admin` (`1`), `restaurant_admin` (`2`), `cashier` (`3`), `kitchen_staff` (`4`).
- **`permissions` (18 rows):**
  - V1 (`1..13`): `platform.manage`, `staff.manage`, `restaurant.settings`, `menu.manage`, `tables.manage`, `orders.manage`, `billing.manage`, `kitchen.manage`, `inventory.view`, `inventory.manage`, `purchasing.manage`, `expenses.manage`, `reports.view`.
  - V2 (`14..17`): `branches.manage`, `reservations.manage`, `customers.manage`, `qr.manage`.
  - V3 (`18`): `billing.refund_void`.
- **`role_permissions` (43 grants):**
  - `super_admin` (`role_id=1`): permissions `1..18` (`18` grants).
  - `restaurant_admin` (`role_id=2`): permissions `2..18` (`17` grants).
  - `cashier` (`role_id=3`): permissions `5, 6, 7, 9, 15, 16` (`6` grants — excludes `billing.refund_void`, `qr.manage`, and `inventory.manage`).
  - `kitchen_staff` (`role_id=4`): permissions `6, 8` (`2` grants).
- **`subscription_plans` (3 rows):** `Trial` (`TRIAL`), `Monthly` (`MONTHLY`), `Annual` (`ANNUAL`).
- **`platform_settings` (3 rows):** `general`, `branding`, `system` JSON configurations from V2.

---

## 5. Migration Tracking Decision (`schema_migrations`)

**Decision:** `DiningOS_Fresh_Setup.sql` creates `schema_migrations` and inserts the recorded rows for versions `1`, `2`, `3`, and `4` using the exact SHA-256 checksums and descriptions generated by `MigrationRunner.java`.

**Rationale from `MigrationRunner.java`:**
1. `MigrationRunner.applyMigrations()` reads `SELECT version,checksum FROM schema_migrations ORDER BY version` and checks `verifyAppliedMigrations` against the checksums of `V1`–`V4`.
2. Leaving `schema_migrations` empty or uncreated would cause `MigrationRunner` to set `expectedVersion = 1` and attempt to run `V1__baseline.sql` on already-existing tables (failing immediately with table-already-exists / duplicate seed key errors).
3. Calling `./migrate.sh mark-baseline` on a consolidated fresh DB would also fail because `verifyBaselineSchema()` requires only the 29 V1 tables to exist and seed counts to match V1 exactly (`permissions = 13`, `role_permissions = 31`).
4. Pre-populating `schema_migrations` for V1–V4 ensures `./migrate.sh apply` verifies checksum integrity cleanly on fresh installs while existing V3 databases upgrade to V4 via `./migrate.sh apply --approve-destructive V4 7c3bf00ef0d76488052f6e380fe80100b58526725b6f3717bf05cedce4401145`.

---

## 6. Clean-Install Differences vs Incremental Backfills

Static DDL reconciliation between `V1 + V2 + V3 + V4` and `DiningOS_Fresh_Setup.sql` reported **`0` missing tables, `0` structural column/index/constraint differences, and `0` broken foreign-key references**:

- **Backfill statements intentionally omitted from `DiningOS_Fresh_Setup.sql`:**
  - V2 default `'Main Branch'` seeding (`INSERT INTO branches ... FROM restaurants`)
  - V2 `table_qr_codes` → `qr_codes` row copy
  - V3 `inventory_stock` → `branch_inventory_stock` backfill
  - V3 `branch_id IS NULL` updates across 10 tables
  - V3 `order_items.inventory_deducted`, `invoices.customer_visit_recorded` / `customer_credited_amount`, and `restaurant_applications.reference_code` backfills
  - V4 `dining_sessions`, `invoice_orders`, `orders.discount_value`, and `order_items.kitchen_status` backfills
  - Reason: In an empty fresh database, there are zero tenant/order/invoice/stock rows; future tenants created via `RestaurantService.createInTx()` atomically create a default `'Main Branch'` (`is_default=1`, `is_active=1`), `restaurant_settings`, initial `users` assignment, and initial `restaurant_subscriptions`.
- **Legacy tables preserved:** `table_qr_codes` and `inventory_stock` remain defined cleanly so no existing code or V1 references break. (`StockLedger` continues synchronizing aggregate totals into `inventory_stock`.)
- **Explicit `AUTO_INCREMENT=N` dump offsets removed:** Fresh `CREATE TABLE` statements start auto-increment sequences cleanly at `1` instead of V1's snapshot dump offsets (`AUTO_INCREMENT=2/3/6/29`).

---

## 7. Next Steps for Local Installation (phpMyAdmin / MariaDB)

1. Create an empty target database (for example `diningos_dev`) with charset `utf8mb4` and collation `utf8mb4_unicode_ci`.
2. Import [DiningOS_Fresh_Setup.sql](file:///Applications/XAMPP/xamppfiles/htdocs/diningos/database/DiningOS_Fresh_Setup.sql) in phpMyAdmin (or via `mariadb -u root -p diningos_dev < database/DiningOS_Fresh_Setup.sql`).
3. Create the initial Super Admin account from `backend/` using `./seed-super-admin.sh`.
4. Optionally run `./migrate.sh apply` in development to confirm `MigrationRunner` accepts `V1`–`V3` checksums cleanly with zero pending migrations.
