# DiningOS Database Architecture & Operations

DiningOS uses **MariaDB** with **InnoDB** (`utf8mb4_unicode_ci`), defined declaratively in one authoritative setup file:

- [`database/DiningOS.sql`](../database/DiningOS.sql) — Complete clean-install schema (50 tables + required RBAC, subscription plan, and platform settings seeds).

`Database.java` verifies connectivity (`Database.verifyConnection()`) and required table/seed readiness (`Database.verifySchemaReadiness()`) on backend startup without modifying your database automatically.

## 1. Schema Modules (50 Tables)

| Domain | Tables |
| :--- | :--- |
| **RBAC & Auth** | `roles`, `permissions`, `role_permissions`, `users`, `user_sessions`, `password_reset_tokens` |
| **Multi-Tenant & Org** | `restaurants`, `branches`, `restaurant_settings`, `notifications`, `activity_logs` |
| **Tables & Guests** | `dining_tables`, `customers`, `reservations` |
| **Menu & Modifiers** | `categories`, `menu_items`, `menu_item_modifiers` |
| **QR Ordering** | `table_qr_codes`, `qr_codes`, `qr_otp_challenges`, `qr_customer_sessions` |
| **Unified Sessions & Orders** | `dining_sessions`, `orders`, `order_items`, `order_item_modifiers`, `order_status_history` |
| **Consolidated Billing** | `invoices`, `invoice_orders`, `invoice_items`, `payments` |
| **Inventory & Recipes** | `ingredients`, `inventory_stock`, `branch_inventory_stock`, `stock_movements`, `wastage_records`, `recipes`, `recipe_ingredients` |
| **Purchasing & Expenses** | `suppliers`, `purchase_orders`, `purchase_order_items`, `expense_categories`, `expenses` |
| **SaaS Platform** | `subscription_plans`, `restaurant_subscriptions`, `platform_invoices`, `platform_payments`, `restaurant_applications`, `support_tickets`, `support_ticket_messages`, `platform_settings` |

## 2. Key Integrity Guarantees

- **Single Active Session per Table (`dining_sessions`):** Uses `active_table_id` (populated with `table_id` only while `status = 'active'`, and set to `NULL` when `'closed'` or `'cancelled'`) with `UNIQUE KEY uq_ds_active_table (active_table_id)`.
- **Single Active Consolidated Invoice per Session (`invoices` + `invoice_orders`):** `invoices.active_session_id` has `UNIQUE KEY uq_inv_active_session (active_session_id)`, cleared when voided (`status = 'void'`), while `invoice_orders (invoice_id, order_id)` links all QR and POS orders settled by that invoice.
- **Idempotent Inventory Deduction (`order_items`):** `order_items.inventory_deducted` tracks recipe deduction per order line so appending items (`kot_batch` increments) never double-deducts previously accepted items.
- **Branch-Isolated Inventory (`branch_inventory_stock`):** Tracks ingredient quantities per `(restaurant_id, branch_id, ingredient_id)` alongside aggregate `inventory_stock` visibility and full `stock_movements` history.
- **Idempotent Customer CRM Metrics (`invoices`):** `customer_visit_recorded` and `customer_credited_amount` ensure repeated payment/refund checks cannot skew `customers.total_visits` or `lifetime_spend`.

## 3. Backup & Restore

Back up a local or production database before applying any manual schema changes:

```bash
mysqldump -h 127.0.0.1 -P 3307 -u root --single-transaction --routines diningos_dev > diningos_backup.sql
```

Restore from backup into an empty database:

```bash
mariadb -h 127.0.0.1 -P 3307 -u root diningos_dev < diningos_backup.sql
```

## 4. Managing Future Schema Changes

Because DiningOS uses a single authoritative schema definition (`database/DiningOS.sql`):

1. Update [`database/DiningOS.sql`](../database/DiningOS.sql) with the updated table/index/seed definitions for fresh installs.
2. Document and test an explicit idempotent `ALTER TABLE` / data-update SQL script for existing databases against a backup/staging copy before applying manually via `mariadb` or phpMyAdmin.
3. Update `REQUIRED_TABLES` in [`backend/src/diningos/Database.java`](../backend/src/diningos/Database.java) if adding new core tables.
