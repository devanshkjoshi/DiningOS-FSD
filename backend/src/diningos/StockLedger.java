package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.util.*;

final class StockLedger {
    private StockLedger() {}

    static void applyMovement(
        Connection c,
        long restaurantId,
        Long branchId,
        long ingredientId,
        String movementType,
        BigDecimal quantityDelta,
        BigDecimal unitCost,
        String referenceType,
        Long referenceId,
        String note,
        Long userId
    ) throws SQLException {
        if (quantityDelta.compareTo(BigDecimal.ZERO) == 0) return;

        BigDecimal minStock = BigDecimal.ZERO;
        String ingredientName = "";
        String unit = "";
        try (PreparedStatement ing = c.prepareStatement(
                "SELECT name, unit, minimum_stock FROM ingredients WHERE id=? AND restaurant_id=? FOR UPDATE")) {
            ing.setLong(1, ingredientId);
            ing.setLong(2, restaurantId);
            try (ResultSet rs = ing.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Ingredient not found.");
                ingredientName = rs.getString("name");
                unit = rs.getString("unit");
                minStock = rs.getBigDecimal("minimum_stock");
            }
        }

        BigDecimal newQty;
        if (branchId != null) {
            BigDecimal current = BigDecimal.ZERO;
            Long rowId = null;
            try (PreparedStatement sel = c.prepareStatement(
                    "SELECT id, quantity_on_hand FROM branch_inventory_stock WHERE branch_id=? AND ingredient_id=? FOR UPDATE")) {
                sel.setLong(1, branchId);
                sel.setLong(2, ingredientId);
                try (ResultSet rs = sel.executeQuery()) {
                    if (rs.next()) {
                        rowId = rs.getLong("id");
                        current = rs.getBigDecimal("quantity_on_hand");
                    }
                }
            }
            newQty = current.add(quantityDelta).setScale(3, RoundingMode.HALF_UP);
            if (newQty.signum() < 0 && !"consumption".equals(movementType)) {
                throw new POSException.Conflict("Insufficient stock for ingredient: " + ingredientName);
            }
            if (newQty.signum() < 0) newQty = BigDecimal.ZERO.setScale(3, RoundingMode.HALF_UP);

            if (rowId == null) {
                try (PreparedStatement ins = c.prepareStatement(
                        "INSERT INTO branch_inventory_stock (restaurant_id, branch_id, ingredient_id, quantity_on_hand) VALUES (?, ?, ?, ?)")) {
                    ins.setLong(1, restaurantId);
                    ins.setLong(2, branchId);
                    ins.setLong(3, ingredientId);
                    ins.setBigDecimal(4, newQty);
                    ins.executeUpdate();
                }
            } else {
                try (PreparedStatement upd = c.prepareStatement(
                        "UPDATE branch_inventory_stock SET quantity_on_hand=? WHERE id=?")) {
                    upd.setBigDecimal(1, newQty);
                    upd.setLong(2, rowId);
                    upd.executeUpdate();
                }
            }
            syncAggregateInventoryStock(c, restaurantId, ingredientId);
        } else {
            BigDecimal current = BigDecimal.ZERO;
            Long rowId = null;
            try (PreparedStatement sel = c.prepareStatement(
                    "SELECT id, quantity_on_hand FROM inventory_stock WHERE ingredient_id=? AND restaurant_id=? FOR UPDATE")) {
                sel.setLong(1, ingredientId);
                sel.setLong(2, restaurantId);
                try (ResultSet rs = sel.executeQuery()) {
                    if (rs.next()) {
                        rowId = rs.getLong("id");
                        current = rs.getBigDecimal("quantity_on_hand");
                    }
                }
            }
            newQty = current.add(quantityDelta).setScale(3, RoundingMode.HALF_UP);
            if (newQty.signum() < 0 && !"consumption".equals(movementType)) {
                throw new POSException.Conflict("Insufficient stock for ingredient: " + ingredientName);
            }
            if (newQty.signum() < 0) newQty = BigDecimal.ZERO.setScale(3, RoundingMode.HALF_UP);
            if (rowId == null) {
                try (PreparedStatement ins = c.prepareStatement(
                        "INSERT INTO inventory_stock (restaurant_id, ingredient_id, quantity_on_hand) VALUES (?, ?, ?)")) {
                    ins.setLong(1, restaurantId);
                    ins.setLong(2, ingredientId);
                    ins.setBigDecimal(3, newQty);
                    ins.executeUpdate();
                }
            } else {
                try (PreparedStatement upd = c.prepareStatement(
                        "UPDATE inventory_stock SET quantity_on_hand=? WHERE id=?")) {
                    upd.setBigDecimal(1, newQty);
                    upd.setLong(2, rowId);
                    upd.executeUpdate();
                }
            }
        }

        try (PreparedStatement mov = c.prepareStatement("""
                INSERT INTO stock_movements
                    (restaurant_id, branch_id, ingredient_id, movement_type, quantity_change, unit_cost,
                     reference_type, reference_id, note, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """)) {
            mov.setLong(1, restaurantId);
            if (branchId == null) mov.setNull(2, Types.BIGINT); else mov.setLong(2, branchId);
            mov.setLong(3, ingredientId);
            mov.setString(4, movementType);
            mov.setBigDecimal(5, quantityDelta.setScale(3, RoundingMode.HALF_UP));
            if (unitCost == null) mov.setNull(6, Types.DECIMAL); else mov.setBigDecimal(6, unitCost);
            if (referenceType == null) mov.setNull(7, Types.VARCHAR); else mov.setString(7, referenceType);
            if (referenceId == null) mov.setNull(8, Types.BIGINT); else mov.setLong(8, referenceId);
            if (note == null) mov.setNull(9, Types.VARCHAR); else mov.setString(9, note);
            if (userId == null) mov.setNull(10, Types.BIGINT); else mov.setLong(10, userId);
            mov.executeUpdate();
        }

        if (minStock != null && minStock.signum() > 0 && newQty.compareTo(minStock) <= 0) {
            NotificationService.notify(
                c,
                restaurantId,
                branchId,
                null,
                "restaurant_admin",
                "low_stock",
                "Low stock alert: " + ingredientName,
                ingredientName + " is at " + newQty.toPlainString() + " " + unit
                    + " (minimum " + minStock.toPlainString() + " " + unit + ").",
                "ingredient",
                ingredientId
            );
        }
    }

    private static void syncAggregateInventoryStock(Connection c, long restaurantId, long ingredientId)
            throws SQLException {
        BigDecimal total = BigDecimal.ZERO.setScale(3, RoundingMode.HALF_UP);
        try (PreparedStatement sum = c.prepareStatement(
                "SELECT COALESCE(SUM(quantity_on_hand), 0) FROM branch_inventory_stock WHERE restaurant_id=? AND ingredient_id=?")) {
            sum.setLong(1, restaurantId);
            sum.setLong(2, ingredientId);
            try (ResultSet rs = sum.executeQuery()) {
                if (rs.next() && rs.getBigDecimal(1) != null) {
                    total = rs.getBigDecimal(1).setScale(3, RoundingMode.HALF_UP);
                }
            }
        }
        try (PreparedStatement ups = c.prepareStatement("""
                INSERT INTO inventory_stock (restaurant_id, ingredient_id, quantity_on_hand)
                VALUES (?, ?, ?)
                ON DUPLICATE KEY UPDATE quantity_on_hand = VALUES(quantity_on_hand)
                """)) {
            ups.setLong(1, restaurantId);
            ups.setLong(2, ingredientId);
            ups.setBigDecimal(3, total);
            ups.executeUpdate();
        }
    }

    static void deductRecipesForOrder(Connection c, long restaurantId, long orderId, Long userId) throws SQLException {
        boolean autoDeduct = true;
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT auto_deduct_inventory FROM restaurant_settings WHERE restaurant_id=?")) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) autoDeduct = rs.getBoolean(1);
            }
        }
        if (!autoDeduct) return;

        Long branchId;
        String orderNumber;
        try (PreparedStatement ord = c.prepareStatement(
                "SELECT branch_id, order_number FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE")) {
            ord.setLong(1, orderId);
            ord.setLong(2, restaurantId);
            try (ResultSet rs = ord.executeQuery()) {
                if (!rs.next()) return;
                branchId = rs.getObject("branch_id", Long.class);
                orderNumber = rs.getString("order_number");
            }
        }

        // Lock only undeducted order lines so newly added items deduct once without repeating prior lines.
        List<Long> undeductedItemIds = new ArrayList<>();
        try (PreparedStatement lockItems = c.prepareStatement(
                "SELECT id FROM order_items WHERE order_id=? AND inventory_deducted=0 FOR UPDATE")) {
            lockItems.setLong(1, orderId);
            try (ResultSet rs = lockItems.executeQuery()) {
                while (rs.next()) undeductedItemIds.add(rs.getLong(1));
            }
        }
        if (undeductedItemIds.isEmpty()) return;

        String sql = """
            SELECT ri.ingredient_id,
                   SUM(oi.quantity * (ri.quantity_required / r.yield_quantity)) AS total_needed,
                   i.unit_cost
            FROM order_items oi
            JOIN recipes r ON r.menu_item_id = oi.menu_item_id AND r.restaurant_id = ?
            JOIN recipe_ingredients ri ON ri.recipe_id = r.id
            JOIN ingredients i ON i.id = ri.ingredient_id AND i.restaurant_id = ?
            WHERE oi.order_id = ? AND oi.inventory_deducted = 0
            GROUP BY ri.ingredient_id, i.unit_cost
            """;
        List<Object[]> deductions = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            ps.setLong(2, restaurantId);
            ps.setLong(3, orderId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    deductions.add(new Object[]{
                        rs.getLong("ingredient_id"),
                        rs.getBigDecimal("total_needed"),
                        rs.getBigDecimal("unit_cost")
                    });
                }
            }
        }

        for (Object[] row : deductions) {
            long ingredientId = (Long) row[0];
            BigDecimal qty = ((BigDecimal) row[1]).setScale(3, RoundingMode.HALF_UP);
            BigDecimal unitCost = (BigDecimal) row[2];
            if (qty.signum() > 0) {
                applyMovement(
                    c,
                    restaurantId,
                    branchId,
                    ingredientId,
                    "consumption",
                    qty.negate(),
                    unitCost,
                    "order",
                    orderId,
                    "Auto consumption for order " + orderNumber,
                    userId
                );
            }
        }

        try (PreparedStatement markItems = c.prepareStatement(
                "UPDATE order_items SET inventory_deducted=1 WHERE order_id=? AND inventory_deducted=0")) {
            markItems.setLong(1, orderId);
            markItems.executeUpdate();
        }
        try (PreparedStatement mark = c.prepareStatement(
                "UPDATE orders SET inventory_deducted=1 WHERE id=? AND restaurant_id=?")) {
            mark.setLong(1, orderId);
            mark.setLong(2, restaurantId);
            mark.executeUpdate();
        }
    }
}
