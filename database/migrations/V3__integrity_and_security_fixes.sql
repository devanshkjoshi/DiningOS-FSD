-- DiningOS V3 non-destructive integrity, backfill, and audit-safety migration
-- Compatible with V1 -> V2 -> V3 upgrades and existing MigrationRunner rules (no DROP/MODIFY/CHANGE/DELETE).

SET FOREIGN_KEY_CHECKS=0;

-- 1. Backfill legacy V1 inventory_stock into branch_inventory_stock for each restaurant's default branch
INSERT IGNORE INTO `branch_inventory_stock` (`restaurant_id`, `branch_id`, `ingredient_id`, `quantity_on_hand`, `updated_at`)
SELECT st.restaurant_id,
       (SELECT b.id FROM `branches` b
        WHERE b.restaurant_id = st.restaurant_id
        ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC
        LIMIT 1) AS default_branch_id,
       st.ingredient_id,
       st.quantity_on_hand,
       st.updated_at
FROM `inventory_stock` st
WHERE EXISTS (
    SELECT 1 FROM `branches` b WHERE b.restaurant_id = st.restaurant_id
);

-- 2. Backfill branchless (branch_id IS NULL) operational records to each restaurant's default branch
-- so strict branch isolation (branch_id = ?) does not require legacy NULL bypasses.
UPDATE `dining_tables` t
SET t.branch_id = (
    SELECT b.id FROM `branches` b
    WHERE b.restaurant_id = t.restaurant_id
    ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC
    LIMIT 1
)
WHERE t.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = t.restaurant_id);

UPDATE `orders` o
SET o.branch_id = COALESCE(
    (SELECT dt.branch_id FROM `dining_tables` dt WHERE dt.id = o.table_id),
    (SELECT b.id FROM `branches` b WHERE b.restaurant_id = o.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1)
)
WHERE o.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = o.restaurant_id);

UPDATE `invoices` i
SET i.branch_id = COALESCE(
    (SELECT o.branch_id FROM `orders` o WHERE o.id = i.order_id),
    (SELECT b.id FROM `branches` b WHERE b.restaurant_id = i.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1)
)
WHERE i.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = i.restaurant_id);

UPDATE `payments` p
SET p.branch_id = COALESCE(
    (SELECT i.branch_id FROM `invoices` i WHERE i.id = p.invoice_id),
    (SELECT b.id FROM `branches` b WHERE b.restaurant_id = p.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1)
)
WHERE p.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = p.restaurant_id);

UPDATE `stock_movements` sm
SET sm.branch_id = (
    SELECT b.id FROM `branches` b WHERE b.restaurant_id = sm.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1
)
WHERE sm.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = sm.restaurant_id);

UPDATE `wastage_records` w
SET w.branch_id = (
    SELECT b.id FROM `branches` b WHERE b.restaurant_id = w.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1
)
WHERE w.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = w.restaurant_id);

UPDATE `purchase_orders` po
SET po.branch_id = (
    SELECT b.id FROM `branches` b WHERE b.restaurant_id = po.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1
)
WHERE po.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = po.restaurant_id);

UPDATE `expenses` e
SET e.branch_id = (
    SELECT b.id FROM `branches` b WHERE b.restaurant_id = e.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1
)
WHERE e.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = e.restaurant_id);

UPDATE `reservations` r
SET r.branch_id = COALESCE(
    (SELECT dt.branch_id FROM `dining_tables` dt WHERE dt.id = r.table_id),
    (SELECT b.id FROM `branches` b WHERE b.restaurant_id = r.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1)
)
WHERE r.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = r.restaurant_id);

UPDATE `qr_codes` q
SET q.branch_id = COALESCE(
    (SELECT dt.branch_id FROM `dining_tables` dt WHERE dt.id = q.table_id),
    (SELECT b.id FROM `branches` b WHERE b.restaurant_id = q.restaurant_id ORDER BY b.is_default DESC, b.is_active DESC, b.id ASC LIMIT 1)
)
WHERE q.branch_id IS NULL
  AND EXISTS (SELECT 1 FROM `branches` b WHERE b.restaurant_id = q.restaurant_id);

-- 3. Order-item level inventory deduction tracking (prevents duplicate deductions when appending items)
ALTER TABLE `order_items`
  ADD COLUMN `inventory_deducted` tinyint(1) NOT NULL DEFAULT 0,
  ADD KEY `idx_oi_deducted` (`order_id`, `inventory_deducted`);

UPDATE `order_items` oi
JOIN `orders` o ON o.id = oi.order_id
SET oi.inventory_deducted = 1
WHERE o.inventory_deducted = 1 AND oi.inventory_deducted = 0;

-- 4. Invoice-level customer CRM ledger tracking (prevents double-decrementing on repeated/partial refunds)
ALTER TABLE `invoices`
  ADD COLUMN `customer_visit_recorded` tinyint(1) NOT NULL DEFAULT 0,
  ADD COLUMN `customer_credited_amount` decimal(12,2) NOT NULL DEFAULT 0.00;

UPDATE `invoices` i
JOIN `orders` o ON o.id = i.order_id
SET i.customer_visit_recorded = 1,
    i.customer_credited_amount = i.total_amount
WHERE i.status = 'paid'
  AND o.customer_id IS NOT NULL
  AND i.customer_visit_recorded = 0;

-- 5. Public restaurant application tracking code & dedicated refund/void permission
ALTER TABLE `restaurant_applications`
  ADD COLUMN `reference_code` varchar(32) DEFAULT NULL,
  ADD UNIQUE KEY `uq_app_reference` (`reference_code`);

UPDATE `restaurant_applications`
SET `reference_code` = CONCAT('APP-', LPAD(`id`, 6, '0'))
WHERE `reference_code` IS NULL;

INSERT IGNORE INTO `permissions` (`permission_key`, `description`) VALUES
('billing.refund_void', 'Void invoices and refund recorded payments');

INSERT IGNORE INTO `role_permissions` (`role_id`, `permission_id`)
SELECT r.id, p.id FROM `roles` r CROSS JOIN `permissions` p
WHERE r.name IN ('super_admin', 'restaurant_admin')
  AND p.permission_key = 'billing.refund_void';

SET FOREIGN_KEY_CHECKS=1;
