# Database Migrations

Migrations are stored in `database/migrations/` and managed by `backend/src/diningos/MigrationRunner.java`.

## Migration Versions

- `V1__baseline.sql` — Verified 29-table baseline schema plus default `roles`, `permissions`, and `role_permissions` seeds. Preserved untouched.
- `V2__complete_platform_schema.sql` — Non-destructive expansion adding:
  - Additional RBAC permissions (`branches.manage`, `reservations.manage`, `customers.manage`, `qr.manage`)
  - Multi-branch support: `branches`, `branch_id` foreign keys across operational tables (`users`, `restaurant_tables`, `orders`, `reservations`, `inventory_movements`, `purchase_orders`, `expenses`), `user_sessions.active_branch_id`, and `branch_inventory_stock`
  - Security & recovery: `password_reset_tokens`, `notifications`
  - Menu & orders: `categories.updated_at`, `menu_items.is_active`, `menu_item_modifiers`, `order_items.unit_modifier_total`, `order_item_modifiers`, `customers`, `orders.customer_id`, `orders.cancelled_reason`, `orders.fulfillment_type`, `orders.delivery_address`, `orders.inventory_deducted`, `reservations`
  - Billing & expenses void/refund columns on `invoices`, `payments`, `expenses`
  - Unified QR ordering (`qr_codes` supporting `scope` = `'restaurant'` or `'table'`, `qr_otp_challenges`, `qr_customer_sessions`)
  - Extended `restaurant_settings` (`service_charge_rate`, `require_qr_otp`, `invoice_prefix`, `receipt_footer`, `auto_deduct_inventory`, `logo_path`) and `recipes.updated_at`
  - Super Admin SaaS platform tables: `subscription_plans` (with default plans), `restaurant_subscriptions`, `platform_invoices`, `platform_payments`, `restaurant_applications`, `support_tickets`, `support_ticket_messages`, `platform_settings` (with defaults)
- `V3__integrity_and_security_fixes.sql` — Non-destructive upgrade adding:
  - Idempotent backfill from V1 `inventory_stock` into V2 `branch_inventory_stock` for each restaurant's default branch without overwriting existing branch balances
  - Default-branch backfill for any legacy `branch_id IS NULL` rows across `dining_tables`, `orders`, `invoices`, `payments`, `stock_movements`, `wastage_records`, `purchase_orders`, `expenses`, `reservations`, and `qr_codes`
  - Per-line inventory deduction tracking: `order_items.inventory_deducted` (`tinyint(1) NOT NULL DEFAULT 0`), backfilled from `orders.inventory_deducted`
  - Idempotent customer CRM accounting columns on `invoices`: `customer_visit_recorded` and `customer_credited_amount`, backfilled for existing paid invoices
  - Public application tracking column `restaurant_applications.reference_code` (`APP-...`)
  - RBAC permission `billing.refund_void` granted to `super_admin` and `restaurant_admin` (not `cashier`)

## Configuration & Commands

By default, `MigrationRunner` resolves migrations from `../database/migrations` (relative to `backend/`). Override this directory via `DININGOS_MIGRATIONS_DIR=/path/to/migrations`.

Run from `backend/`:

```sh
./migrate.sh apply
./migrate.sh mark-baseline
./migrate.sh apply --approve-destructive <VERSION> <SHA256>
```

- Always inspect migrations and run them against `diningos_dev` first.
- Never edit an already-applied migration (`schema_migrations` verifies SHA-256 checksums on startup and migration runs).
- Migrations are blocked when `DININGOS_ENV=production` or targeting the `diningos` production schema via the safety runner unless explicitly promoted according to database administration procedures. For production MariaDB deployment after backup, run `V1__baseline.sql` (if fresh), `V2__complete_platform_schema.sql`, and `V3__integrity_and_security_fixes.sql` in order via `mariadb`/`mysql` CLI during a maintenance window, then record checksums in `schema_migrations`.
