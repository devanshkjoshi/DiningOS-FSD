-- DiningOS V2 non-destructive incremental migration
-- Adds branches, customers, reservations, modifiers, QR ordering, password resets,
-- notifications, inventory/billing extensions, and Super Admin SaaS tables.

SET FOREIGN_KEY_CHECKS=0;

-- 1. Additional RBAC permissions
INSERT IGNORE INTO permissions (permission_key, description) VALUES
('branches.manage', 'Manage restaurant branches'),
('reservations.manage', 'Manage table reservations'),
('customers.manage', 'Manage customer CRM'),
('qr.manage', 'Manage QR ordering codes');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name = 'super_admin'
  AND p.permission_key IN ('branches.manage','reservations.manage','customers.manage','qr.manage');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name = 'restaurant_admin'
  AND p.permission_key IN ('branches.manage','reservations.manage','customers.manage','qr.manage');

INSERT IGNORE INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.name = 'cashier'
  AND p.permission_key IN ('reservations.manage','customers.manage');

-- 2. Branches
CREATE TABLE IF NOT EXISTS `branches` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `name` varchar(150) NOT NULL,
  `code` varchar(40) NOT NULL,
  `email` varchar(190) DEFAULT NULL,
  `phone` varchar(30) DEFAULT NULL,
  `address` text DEFAULT NULL,
  `timezone` varchar(60) DEFAULT NULL,
  `opening_time` time DEFAULT NULL,
  `closing_time` time DEFAULT NULL,
  `is_default` tinyint(1) NOT NULL DEFAULT 0,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_branch_code` (`restaurant_id`,`code`),
  KEY `idx_branches_restaurant_active` (`restaurant_id`,`is_active`),
  CONSTRAINT `fk_branches_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Seed a default Main Branch for any existing restaurants without one
INSERT INTO `branches` (`restaurant_id`, `name`, `code`, `email`, `phone`, `address`, `is_default`, `is_active`)
SELECT r.id, 'Main Branch', 'MAIN', r.email, r.phone, r.address, 1, 1
FROM `restaurants` r
WHERE NOT EXISTS (
  SELECT 1 FROM `branches` b WHERE b.restaurant_id = r.id
);

-- Add branch_id to operational tables
ALTER TABLE `users`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD KEY `idx_users_branch` (`branch_id`),
  ADD CONSTRAINT `fk_users_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

ALTER TABLE `user_sessions`
  ADD COLUMN `active_branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD KEY `idx_sessions_branch` (`active_branch_id`),
  ADD CONSTRAINT `fk_sessions_branch` FOREIGN KEY (`active_branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

ALTER TABLE `dining_tables`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD KEY `idx_tables_branch` (`restaurant_id`,`branch_id`,`status`),
  ADD CONSTRAINT `fk_tables_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

ALTER TABLE `orders`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `customer_id` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `fulfillment_type` varchar(20) NOT NULL DEFAULT 'dine_in',
  ADD COLUMN `delivery_address` varchar(255) DEFAULT NULL,
  ADD COLUMN `cancelled_reason` varchar(255) DEFAULT NULL,
  ADD COLUMN `inventory_deducted` tinyint(1) NOT NULL DEFAULT 0,
  ADD KEY `idx_orders_branch_status` (`restaurant_id`,`branch_id`,`status`,`created_at`),
  ADD KEY `idx_orders_customer` (`customer_id`),
  ADD CONSTRAINT `fk_orders_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

ALTER TABLE `invoices`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `void_reason` varchar(255) DEFAULT NULL,
  ADD COLUMN `voided_by` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `voided_at` datetime DEFAULT NULL,
  ADD KEY `idx_invoices_branch` (`restaurant_id`,`branch_id`),
  ADD CONSTRAINT `fk_invoices_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  ADD CONSTRAINT `fk_invoices_voided_by` FOREIGN KEY (`voided_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

ALTER TABLE `payments`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `refund_reason` varchar(255) DEFAULT NULL,
  ADD COLUMN `refunded_by` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `refunded_at` datetime DEFAULT NULL,
  ADD KEY `idx_payments_branch` (`restaurant_id`,`branch_id`),
  ADD CONSTRAINT `fk_payments_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  ADD CONSTRAINT `fk_payments_refunded_by` FOREIGN KEY (`refunded_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

ALTER TABLE `stock_movements`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD KEY `idx_movements_branch` (`restaurant_id`,`branch_id`,`created_at`),
  ADD CONSTRAINT `fk_movements_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

ALTER TABLE `wastage_records`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD KEY `idx_wastage_branch` (`restaurant_id`,`branch_id`,`recorded_at`),
  ADD CONSTRAINT `fk_wastage_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

ALTER TABLE `purchase_orders`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `subtotal` decimal(12,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN `tax_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN `notes` text DEFAULT NULL,
  ADD KEY `idx_po_branch` (`restaurant_id`,`branch_id`,`status`),
  ADD CONSTRAINT `fk_po_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

ALTER TABLE `expenses`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `receipt_path` varchar(255) DEFAULT NULL,
  ADD COLUMN `status` enum('active','void') NOT NULL DEFAULT 'active',
  ADD COLUMN `void_reason` varchar(255) DEFAULT NULL,
  ADD COLUMN `voided_by` bigint(20) unsigned DEFAULT NULL,
  ADD COLUMN `voided_at` datetime DEFAULT NULL,
  ADD KEY `idx_expenses_branch` (`restaurant_id`,`branch_id`,`expense_date`),
  ADD CONSTRAINT `fk_expenses_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  ADD CONSTRAINT `fk_expenses_voided_by` FOREIGN KEY (`voided_by`) REFERENCES `users` (`id`) ON DELETE SET NULL;

ALTER TABLE `activity_logs`
  ADD COLUMN `branch_id` bigint(20) unsigned DEFAULT NULL,
  ADD KEY `idx_logs_action` (`action`,`created_at`),
  ADD CONSTRAINT `fk_logs_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL;

-- Branch-level stock ledger (preserves V1 inventory_stock table without destructive constraint edits)
CREATE TABLE IF NOT EXISTS `branch_inventory_stock` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `branch_id` bigint(20) unsigned NOT NULL,
  `ingredient_id` bigint(20) unsigned NOT NULL,
  `quantity_on_hand` decimal(14,3) NOT NULL DEFAULT 0.000,
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_branch_ingredient_stock` (`branch_id`,`ingredient_id`),
  KEY `idx_bis_restaurant_ing` (`restaurant_id`,`ingredient_id`),
  CONSTRAINT `fk_bis_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bis_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_bis_ingredient` FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Password reset tokens & notifications
CREATE TABLE IF NOT EXISTS `password_reset_tokens` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `user_id` bigint(20) unsigned NOT NULL,
  `token_hash` char(64) NOT NULL,
  `expires_at` datetime NOT NULL,
  `used_at` datetime DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_prt_token_hash` (`token_hash`),
  KEY `idx_prt_user` (`user_id`,`expires_at`),
  CONSTRAINT `fk_prt_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `notifications` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned DEFAULT NULL,
  `branch_id` bigint(20) unsigned DEFAULT NULL,
  `user_id` bigint(20) unsigned DEFAULT NULL,
  `target_role` varchar(50) DEFAULT NULL,
  `type` varchar(50) NOT NULL,
  `title` varchar(160) NOT NULL,
  `message` text NOT NULL,
  `entity_type` varchar(80) DEFAULT NULL,
  `entity_id` bigint(20) unsigned DEFAULT NULL,
  `is_read` tinyint(1) NOT NULL DEFAULT 0,
  `read_at` datetime DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_notifications_scope` (`restaurant_id`,`is_read`,`created_at`),
  KEY `idx_notifications_user` (`user_id`,`is_read`),
  CONSTRAINT `fk_notif_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_notif_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_notif_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Customers & Reservations
CREATE TABLE IF NOT EXISTS `customers` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `name` varchar(120) NOT NULL,
  `phone` varchar(30) NOT NULL,
  `email` varchar(190) DEFAULT NULL,
  `notes` text DEFAULT NULL,
  `total_visits` int(10) unsigned NOT NULL DEFAULT 0,
  `lifetime_spend` decimal(12,2) NOT NULL DEFAULT 0.00,
  `last_visit_at` datetime DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_customer_phone` (`restaurant_id`,`phone`),
  KEY `idx_customers_name` (`restaurant_id`,`name`),
  CONSTRAINT `fk_customers_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `orders`
  ADD CONSTRAINT `fk_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS `reservations` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `branch_id` bigint(20) unsigned DEFAULT NULL,
  `table_id` bigint(20) unsigned DEFAULT NULL,
  `customer_id` bigint(20) unsigned DEFAULT NULL,
  `customer_name` varchar(120) NOT NULL,
  `customer_phone` varchar(30) NOT NULL,
  `customer_email` varchar(190) DEFAULT NULL,
  `party_size` smallint(5) unsigned NOT NULL DEFAULT 2,
  `reservation_date` date NOT NULL,
  `reservation_time` time NOT NULL,
  `duration_minutes` smallint(5) unsigned NOT NULL DEFAULT 90,
  `status` enum('pending','confirmed','seated','completed','cancelled','no_show') NOT NULL DEFAULT 'confirmed',
  `notes` text DEFAULT NULL,
  `created_by` bigint(20) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_reservations_date` (`restaurant_id`,`branch_id`,`reservation_date`,`status`),
  KEY `fk_res_table` (`table_id`),
  KEY `fk_res_customer` (`customer_id`),
  CONSTRAINT `fk_res_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_res_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_res_table` FOREIGN KEY (`table_id`) REFERENCES `dining_tables` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_res_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_res_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Menu soft deletion, category timestamps, and modifiers
ALTER TABLE `categories`
  ADD COLUMN `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp();

ALTER TABLE `menu_items`
  ADD COLUMN `is_active` tinyint(1) NOT NULL DEFAULT 1,
  ADD KEY `idx_menu_active` (`restaurant_id`,`is_active`,`is_available`);

CREATE TABLE IF NOT EXISTS `menu_item_modifiers` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `menu_item_id` bigint(20) unsigned NOT NULL,
  `name` varchar(100) NOT NULL,
  `price_delta` decimal(12,2) NOT NULL DEFAULT 0.00,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_mod_item` (`menu_item_id`,`is_active`),
  CONSTRAINT `fk_mod_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_mod_menu_item` FOREIGN KEY (`menu_item_id`) REFERENCES `menu_items` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE `order_items`
  ADD COLUMN `unit_modifier_total` decimal(12,2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS `order_item_modifiers` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `order_item_id` bigint(20) unsigned NOT NULL,
  `modifier_id` bigint(20) unsigned DEFAULT NULL,
  `modifier_name_snapshot` varchar(100) NOT NULL,
  `price_delta` decimal(12,2) NOT NULL DEFAULT 0.00,
  PRIMARY KEY (`id`),
  KEY `idx_oim_order_item` (`order_item_id`),
  CONSTRAINT `fk_oim_order_item` FOREIGN KEY (`order_item_id`) REFERENCES `order_items` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_oim_modifier` FOREIGN KEY (`modifier_id`) REFERENCES `menu_item_modifiers` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Unified QR codes (restaurant-wide and table-specific), OTP challenges, and public customer sessions
CREATE TABLE IF NOT EXISTS `qr_codes` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `branch_id` bigint(20) unsigned DEFAULT NULL,
  `scope` enum('restaurant','table') NOT NULL,
  `table_id` bigint(20) unsigned DEFAULT NULL,
  `token` char(64) NOT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `scan_count` bigint(20) unsigned NOT NULL DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_qr_token` (`token`),
  UNIQUE KEY `uq_qr_table_scope` (`table_id`),
  KEY `idx_qr_restaurant_scope` (`restaurant_id`,`branch_id`,`scope`),
  CONSTRAINT `fk_qr2_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_qr2_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_qr2_table` FOREIGN KEY (`table_id`) REFERENCES `dining_tables` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `qr_codes` (`restaurant_id`, `scope`, `table_id`, `token`, `is_active`, `created_at`)
SELECT `restaurant_id`, 'table', `table_id`, `token`, `is_active`, `created_at`
FROM `table_qr_codes`;

CREATE TABLE IF NOT EXISTS `qr_otp_challenges` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `qr_code_id` bigint(20) unsigned NOT NULL,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `phone` varchar(30) NOT NULL,
  `customer_name` varchar(120) NOT NULL,
  `otp_hash` char(64) NOT NULL,
  `expires_at` datetime NOT NULL,
  `verified_at` datetime DEFAULT NULL,
  `attempts` tinyint(3) unsigned NOT NULL DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_otp_qr_phone` (`qr_code_id`,`phone`),
  CONSTRAINT `fk_otp_qr` FOREIGN KEY (`qr_code_id`) REFERENCES `qr_codes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_otp_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `qr_customer_sessions` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `branch_id` bigint(20) unsigned DEFAULT NULL,
  `qr_code_id` bigint(20) unsigned NOT NULL,
  `table_id` bigint(20) unsigned DEFAULT NULL,
  `customer_id` bigint(20) unsigned DEFAULT NULL,
  `customer_name` varchar(120) NOT NULL,
  `customer_phone` varchar(30) NOT NULL,
  `session_token_hash` char(64) NOT NULL,
  `expires_at` datetime NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `last_seen_at` datetime DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_qcs_token` (`session_token_hash`),
  KEY `idx_qcs_expiry` (`expires_at`),
  CONSTRAINT `fk_qcs_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_qcs_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_qcs_qr` FOREIGN KEY (`qr_code_id`) REFERENCES `qr_codes` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_qcs_table` FOREIGN KEY (`table_id`) REFERENCES `dining_tables` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_qcs_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Restaurant settings & recipe timestamps
ALTER TABLE `restaurant_settings`
  ADD COLUMN `receipt_footer` varchar(255) NOT NULL DEFAULT 'Thank you for dining with us.',
  ADD COLUMN `order_types_enabled` varchar(80) NOT NULL DEFAULT 'dine_in,takeaway,delivery',
  ADD COLUMN `auto_deduct_inventory` tinyint(1) NOT NULL DEFAULT 1,
  ADD COLUMN `require_qr_otp` tinyint(1) NOT NULL DEFAULT 1;

ALTER TABLE `recipes`
  ADD COLUMN `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp();

-- 8. Super Admin SaaS tables
CREATE TABLE IF NOT EXISTS `subscription_plans` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `name` varchar(80) NOT NULL,
  `code` varchar(40) NOT NULL,
  `price` decimal(12,2) NOT NULL DEFAULT 0.00,
  `billing_cycle` enum('trial','monthly','annual') NOT NULL DEFAULT 'monthly',
  `duration_days` int(10) unsigned NOT NULL DEFAULT 30,
  `trial_days` int(10) unsigned NOT NULL DEFAULT 0,
  `max_branches` int(10) unsigned NOT NULL DEFAULT 1,
  `max_users` int(10) unsigned NOT NULL DEFAULT 10,
  `features_json` text DEFAULT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_plan_name` (`name`),
  UNIQUE KEY `uq_plan_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `subscription_plans` (`name`, `code`, `price`, `billing_cycle`, `duration_days`, `trial_days`, `max_branches`, `max_users`, `features_json`, `is_active`) VALUES
('Trial', 'TRIAL', 0.00, 'trial', 15, 15, 1, 5, '["POS","Orders","KDS","QR Menu"]', 1),
('Monthly', 'MONTHLY', 2499.00, 'monthly', 30, 7, 3, 25, '["POS","Orders","KDS","QR Menu","Inventory","Recipes","Reports"]', 1),
('Annual', 'ANNUAL', 19999.00, 'annual', 365, 14, 10, 100, '["All Features","Multi-Branch","Priority Support"]', 1);

CREATE TABLE IF NOT EXISTS `restaurant_subscriptions` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `plan_id` bigint(20) unsigned NOT NULL,
  `status` enum('trial','active','past_due','expired','cancelled') NOT NULL DEFAULT 'trial',
  `starts_at` date NOT NULL,
  `renews_at` date NOT NULL,
  `ends_at` date DEFAULT NULL,
  `amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `auto_renew` tinyint(1) NOT NULL DEFAULT 1,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_rsub_restaurant` (`restaurant_id`,`status`),
  KEY `fk_rsub_plan` (`plan_id`),
  CONSTRAINT `fk_rsub_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_rsub_plan` FOREIGN KEY (`plan_id`) REFERENCES `subscription_plans` (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `platform_invoices` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `subscription_id` bigint(20) unsigned DEFAULT NULL,
  `invoice_number` varchar(40) NOT NULL,
  `amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `tax_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `total_amount` decimal(12,2) NOT NULL DEFAULT 0.00,
  `status` enum('unpaid','paid','failed','void') NOT NULL DEFAULT 'unpaid',
  `due_date` date NOT NULL,
  `issued_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pinv_number` (`invoice_number`),
  KEY `idx_pinv_restaurant` (`restaurant_id`,`status`),
  CONSTRAINT `fk_pinv_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pinv_subscription` FOREIGN KEY (`subscription_id`) REFERENCES `restaurant_subscriptions` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `platform_payments` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `platform_invoice_id` bigint(20) unsigned NOT NULL,
  `payment_method` varchar(40) NOT NULL,
  `amount` decimal(12,2) NOT NULL,
  `reference_number` varchar(100) DEFAULT NULL,
  `status` enum('paid','failed','refunded') NOT NULL DEFAULT 'paid',
  `recorded_by` bigint(20) unsigned DEFAULT NULL,
  `paid_at` datetime NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_ppay_restaurant` (`restaurant_id`,`paid_at`),
  CONSTRAINT `fk_ppay_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ppay_invoice` FOREIGN KEY (`platform_invoice_id`) REFERENCES `platform_invoices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ppay_user` FOREIGN KEY (`recorded_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `restaurant_applications` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_name` varchar(150) NOT NULL,
  `business_email` varchar(190) DEFAULT NULL,
  `phone` varchar(30) DEFAULT NULL,
  `address` text DEFAULT NULL,
  `tax_number` varchar(60) DEFAULT NULL,
  `currency_code` char(3) NOT NULL DEFAULT 'INR',
  `applicant_name` varchar(120) NOT NULL,
  `applicant_email` varchar(190) NOT NULL,
  `applicant_phone` varchar(30) DEFAULT NULL,
  `requested_plan_id` bigint(20) unsigned DEFAULT NULL,
  `status` enum('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  `review_notes` text DEFAULT NULL,
  `reviewed_by` bigint(20) unsigned DEFAULT NULL,
  `reviewed_at` datetime DEFAULT NULL,
  `created_restaurant_id` bigint(20) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_app_status` (`status`,`created_at`),
  CONSTRAINT `fk_app_plan` FOREIGN KEY (`requested_plan_id`) REFERENCES `subscription_plans` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_app_reviewer` FOREIGN KEY (`reviewed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_app_restaurant` FOREIGN KEY (`created_restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `support_tickets` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `ticket_number` varchar(30) NOT NULL,
  `restaurant_id` bigint(20) unsigned DEFAULT NULL,
  `created_by` bigint(20) unsigned DEFAULT NULL,
  `assigned_to` bigint(20) unsigned DEFAULT NULL,
  `subject` varchar(180) NOT NULL,
  `description` text NOT NULL,
  `priority` enum('low','normal','high','urgent') NOT NULL DEFAULT 'normal',
  `status` enum('open','in_progress','resolved','closed') NOT NULL DEFAULT 'open',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ticket_number` (`ticket_number`),
  KEY `idx_ticket_status` (`status`,`priority`),
  CONSTRAINT `fk_ticket_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ticket_creator` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ticket_assignee` FOREIGN KEY (`assigned_to`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `support_ticket_messages` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `ticket_id` bigint(20) unsigned NOT NULL,
  `sender_id` bigint(20) unsigned DEFAULT NULL,
  `message` text NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_stm_ticket` (`ticket_id`,`created_at`),
  CONSTRAINT `fk_stm_ticket` FOREIGN KEY (`ticket_id`) REFERENCES `support_tickets` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_stm_sender` FOREIGN KEY (`sender_id`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `platform_settings` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `setting_group` enum('general','branding','system') NOT NULL,
  `settings_json` longtext NOT NULL,
  `updated_by` bigint(20) unsigned DEFAULT NULL,
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pset_group` (`setting_group`),
  CONSTRAINT `fk_pset_user` FOREIGN KEY (`updated_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `platform_settings` (`setting_group`, `settings_json`) VALUES
('general', '{"platformName":"DiningOS","supportEmail":"support@diningos.local","defaultCurrency":"INR","defaultTimezone":"Asia/Kolkata","taxRegistrationName":"DiningOS Platform","billingContact":"billing@diningos.local","defaultTrialDays":15,"gracePeriodDays":7,"businessAddress":"","legalEntityName":"DiningOS Technologies"}'),
('branding', '{"platformName":"DiningOS","primaryColour":"#252725","accentColour":"#9a7427","loginHeadline":"Platform operations","loginDescription":"Manage your DiningOS restaurant network.","logoPath":"","emailFromName":"DiningOS Platform","emailReplyTo":"no-reply@diningos.local","emailFooter":"DiningOS Platform"}'),
('system', '{"maintenanceMode":false,"allowNewRegistrations":true,"enforceTwoFactor":false,"superAdminSessionMinutes":240,"idleTimeoutMinutes":30,"failedLoginLimit":5,"auditRetentionDays":365,"backupFrequency":"daily","maintenanceMessage":"DiningOS platform maintenance is in progress."}');

SET FOREIGN_KEY_CHECKS=1;
