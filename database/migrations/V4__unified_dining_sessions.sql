-- DiningOS V4 Unified Dining Sessions, Consolidated Invoicing, and KDS Round Tracking
-- Note: Contains ALTER TABLE invoices DROP INDEX uq_invoice_order to enable consolidated session
--       billing and invoice reissuance after voiding. Approve with MigrationRunner checksum if upgrading.

SET FOREIGN_KEY_CHECKS=0;

-- 1. Active & Historical Dining Sessions per Table
CREATE TABLE IF NOT EXISTS `dining_sessions` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `restaurant_id` bigint(20) unsigned NOT NULL,
  `branch_id` bigint(20) unsigned DEFAULT NULL,
  `table_id` bigint(20) unsigned NOT NULL,
  `active_table_id` bigint(20) unsigned DEFAULT NULL,
  `session_number` varchar(40) NOT NULL,
  `status` enum('active','closed','cancelled') NOT NULL DEFAULT 'active',
  `customer_id` bigint(20) unsigned DEFAULT NULL,
  `guest_name` varchar(120) DEFAULT NULL,
  `guest_phone` varchar(30) DEFAULT NULL,
  `opened_at` datetime NOT NULL DEFAULT current_timestamp(),
  `closed_at` datetime DEFAULT NULL,
  `created_by` bigint(20) unsigned DEFAULT NULL,
  `closed_by` bigint(20) unsigned DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_ds_session_number` (`restaurant_id`, `session_number`),
  UNIQUE KEY `uq_ds_active_table` (`active_table_id`),
  KEY `idx_ds_table_status` (`restaurant_id`, `table_id`, `status`),
  KEY `idx_ds_branch_status` (`restaurant_id`, `branch_id`, `status`, `opened_at`),
  KEY `fk_ds_customer` (`customer_id`),
  CONSTRAINT `fk_ds_restaurant` FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_ds_branch` FOREIGN KEY (`branch_id`) REFERENCES `branches` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ds_table` FOREIGN KEY (`table_id`) REFERENCES `dining_tables` (`id`),
  CONSTRAINT `fk_ds_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ds_created_by` FOREIGN KEY (`created_by`) REFERENCES `users` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ds_closed_by` FOREIGN KEY (`closed_by`) REFERENCES `users` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Bind QR customer browser sessions to their active dining session
ALTER TABLE `qr_customer_sessions`
  ADD COLUMN `dining_session_id` bigint(20) unsigned DEFAULT NULL AFTER `customer_id`,
  ADD KEY `idx_qcs_dining_session` (`dining_session_id`),
  ADD CONSTRAINT `fk_qcs_dining_session` FOREIGN KEY (`dining_session_id`) REFERENCES `dining_sessions` (`id`) ON DELETE SET NULL;

-- 3. Bind orders to dining sessions, QR customer sessions, and persist discount metadata
ALTER TABLE `orders`
  ADD COLUMN `dining_session_id` bigint(20) unsigned DEFAULT NULL AFTER `table_id`,
  ADD COLUMN `qr_customer_session_id` bigint(20) unsigned DEFAULT NULL AFTER `customer_id`,
  ADD COLUMN `discount_type` enum('fixed','percentage') NOT NULL DEFAULT 'fixed' AFTER `subtotal`,
  ADD COLUMN `discount_value` decimal(12,2) NOT NULL DEFAULT 0.00 AFTER `discount_type`,
  ADD KEY `idx_orders_dining_session` (`dining_session_id`),
  ADD KEY `idx_orders_qcs` (`qr_customer_session_id`),
  ADD CONSTRAINT `fk_orders_dining_session` FOREIGN KEY (`dining_session_id`) REFERENCES `dining_sessions` (`id`) ON DELETE SET NULL,
  ADD CONSTRAINT `fk_orders_qcs` FOREIGN KEY (`qr_customer_session_id`) REFERENCES `qr_customer_sessions` (`id`) ON DELETE SET NULL;

-- 4. Order-item KDS status & round/KOT batch tracking
ALTER TABLE `order_items`
  ADD COLUMN `kitchen_status` enum('pending','accepted','preparing','ready','completed','cancelled') NOT NULL DEFAULT 'pending' AFTER `item_notes`,
  ADD COLUMN `kot_batch` int(10) unsigned NOT NULL DEFAULT 1 AFTER `kitchen_status`,
  ADD COLUMN `created_at` timestamp NOT NULL DEFAULT current_timestamp() AFTER `inventory_deducted`,
  ADD COLUMN `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp() AFTER `created_at`,
  ADD KEY `idx_oi_kitchen` (`order_id`, `kitchen_status`, `kot_batch`);

-- 5. Consolidated session invoices + invoice_orders join table
-- Add non-unique index on order_id first so fk_invoice_order retains an index before dropping uq_invoice_order.
ALTER TABLE `invoices`
  ADD COLUMN `dining_session_id` bigint(20) unsigned DEFAULT NULL AFTER `order_id`,
  ADD COLUMN `active_session_id` bigint(20) unsigned DEFAULT NULL AFTER `dining_session_id`,
  ADD KEY `idx_invoices_order` (`order_id`),
  ADD KEY `idx_invoices_session` (`dining_session_id`),
  ADD UNIQUE KEY `uq_inv_active_session` (`active_session_id`),
  DROP INDEX `uq_invoice_order`,
  ADD CONSTRAINT `fk_invoices_dining_session` FOREIGN KEY (`dining_session_id`) REFERENCES `dining_sessions` (`id`) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS `invoice_orders` (
  `id` bigint(20) unsigned NOT NULL AUTO_INCREMENT,
  `invoice_id` bigint(20) unsigned NOT NULL,
  `order_id` bigint(20) unsigned NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_io_invoice_order` (`invoice_id`, `order_id`),
  KEY `idx_io_order` (`order_id`),
  CONSTRAINT `fk_io_invoice` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_io_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Safe, idempotent V3 -> V4 backfills
UPDATE `orders`
SET `discount_value` = `discount_amount`
WHERE `discount_value` = 0.00 AND `discount_amount` > 0.00;

UPDATE `order_items` oi
JOIN `orders` o ON o.id = oi.order_id
SET oi.kitchen_status = o.status
WHERE oi.kitchen_status = 'pending' AND o.status <> 'pending';

INSERT IGNORE INTO `invoice_orders` (`invoice_id`, `order_id`)
SELECT `id`, `order_id` FROM `invoices`;

INSERT IGNORE INTO `dining_sessions`
    (`restaurant_id`, `branch_id`, `table_id`, `active_table_id`, `session_number`, `status`,
     `customer_id`, `guest_name`, `guest_phone`, `opened_at`, `created_by`)
SELECT t.restaurant_id,
       t.branch_id,
       t.id,
       t.id,
       CONCAT('DS-', DATE_FORMAT(COALESCE(MIN(o.created_at), NOW()), '%Y%m%d'), '-', LPAD(t.id, 6, '0')),
       'active',
       MAX(o.customer_id),
       MAX(o.customer_name),
       MAX(o.customer_phone),
       COALESCE(MIN(o.created_at), NOW()),
       MAX(o.created_by)
FROM `dining_tables` t
LEFT JOIN `orders` o
  ON o.table_id = t.id
 AND o.restaurant_id = t.restaurant_id
 AND o.status NOT IN ('completed', 'cancelled')
WHERE t.status = 'occupied' OR o.id IS NOT NULL
GROUP BY t.id, t.restaurant_id, t.branch_id;

UPDATE `orders` o
JOIN `dining_sessions` ds
  ON ds.active_table_id = o.table_id
 AND ds.restaurant_id = o.restaurant_id
 AND ds.status = 'active'
SET o.dining_session_id = ds.id
WHERE o.dining_session_id IS NULL
  AND o.table_id IS NOT NULL
  AND o.status NOT IN ('completed', 'cancelled');

UPDATE `invoices` i
JOIN `orders` o ON o.id = i.order_id
LEFT JOIN (
    SELECT o2.dining_session_id AS ds_id, MIN(i2.id) AS first_invoice_id
    FROM `invoices` i2
    JOIN `orders` o2 ON o2.id = i2.order_id
    WHERE o2.dining_session_id IS NOT NULL AND i2.status <> 'void'
    GROUP BY o2.dining_session_id
) AS first_inv ON first_inv.ds_id = o.dining_session_id AND first_inv.first_invoice_id = i.id
SET i.dining_session_id = o.dining_session_id,
    i.active_session_id = CASE WHEN first_inv.first_invoice_id IS NOT NULL THEN o.dining_session_id ELSE NULL END
WHERE o.dining_session_id IS NOT NULL
  AND i.dining_session_id IS NULL;

SET FOREIGN_KEY_CHECKS=1;
