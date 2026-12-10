package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.util.*;

final class InventoryService {
    private InventoryService() {}

    static Map<String, Object> listIngredients(AuthService.UserSession user, Map<String, String> query)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        String search = POSValidation.optionalQuery(query, "search");
        boolean lowStockOnly = "true".equalsIgnoreCase(query.get("lowStockOnly"));
        boolean includeInactive = "true".equalsIgnoreCase(query.get("includeInactive"));

        String stockExpr = branchId != null ? "COALESCE(bis.quantity_on_hand, 0)" : "COALESCE(st.quantity_on_hand, 0)";
        StringBuilder sql = new StringBuilder("""
            SELECT i.id, i.name, i.unit, i.minimum_stock, i.unit_cost, i.is_active,
            """ + stockExpr + " AS qty_on_hand, "
            + (branchId != null ? "bis.updated_at" : "st.updated_at") + " AS stock_updated_at "
            + "FROM ingredients i "
            + (branchId != null
                ? "LEFT JOIN branch_inventory_stock bis ON bis.ingredient_id=i.id AND bis.branch_id=? "
                : "LEFT JOIN inventory_stock st ON st.ingredient_id=i.id ")
            + "WHERE i.restaurant_id=?");

        List<Object> params = new ArrayList<>();
        if (branchId != null) params.add(branchId);
        params.add(restaurantId);
        if (!includeInactive) sql.append(" AND i.is_active=1");
        if (search != null) {
            sql.append(" AND (i.name LIKE ? OR i.unit LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like);
        }
        if (lowStockOnly) {
            sql.append(" AND ").append(stockExpr).append(" <= i.minimum_stock");
        }
        sql.append(" ORDER BY i.name ASC");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> ingredients = new ArrayList<>();
            BigDecimal totalValuation = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
            int lowCount = 0;
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    BigDecimal qty = rs.getBigDecimal("qty_on_hand");
                    BigDecimal min = rs.getBigDecimal("minimum_stock");
                    BigDecimal cost = rs.getBigDecimal("unit_cost");
                    BigDecimal value = qty.multiply(cost).setScale(2, RoundingMode.HALF_UP);
                    boolean isLow = qty.compareTo(min) <= 0;
                    if (isLow) lowCount++;
                    totalValuation = totalValuation.add(value);
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", rs.getLong("id"));
                    item.put("name", rs.getString("name"));
                    item.put("unit", rs.getString("unit"));
                    item.put("minimumStock", min);
                    item.put("unitCost", cost);
                    item.put("quantityOnHand", qty);
                    item.put("stockValue", value);
                    item.put("isLowStock", isLow);
                    item.put("isActive", rs.getBoolean("is_active"));
                    item.put("updatedAt", rs.getTimestamp("stock_updated_at") != null ? rs.getTimestamp("stock_updated_at").toString() : null);
                    ingredients.add(item);
                }
            }
            return Map.of(
                "ingredients", ingredients,
                "totalValuation", totalValuation,
                "lowStockCount", lowCount
            );
        }
    }

    static Map<String, Object> createIngredient(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        String name = POSValidation.requiredString(body, "name", 120);
        String unit = POSValidation.requiredString(body, "unit", 20);
        BigDecimal minStock = HttpUtil.optionalDecimal(body, "minimumStock", 3);
        if (minStock == null) minStock = BigDecimal.ZERO;
        if (minStock.signum() < 0) throw new POSException.BadRequest("Minimum stock cannot be negative.");
        BigDecimal unitCost = HttpUtil.optionalDecimal(body, "unitCost", 4);
        if (unitCost == null) unitCost = BigDecimal.ZERO;
        if (unitCost.signum() < 0) throw new POSException.BadRequest("Unit cost cannot be negative.");
        BigDecimal initialStock = HttpUtil.optionalDecimal(body, "initialStock", 3);
        if (initialStock != null && initialStock.signum() < 0) {
            throw new POSException.BadRequest("Initial stock cannot be negative.");
        }

        final BigDecimal finalMin = minStock;
        final BigDecimal finalCost = unitCost;
        return Database.inTransaction(c -> {
            long id;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO ingredients (restaurant_id, name, unit, minimum_stock, unit_cost, is_active)
                    VALUES (?, ?, ?, ?, ?, 1)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setString(2, name);
                ps.setString(3, unit);
                ps.setBigDecimal(4, finalMin);
                ps.setBigDecimal(5, finalCost);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    keys.next();
                    id = keys.getLong(1);
                }
            }
            if (initialStock != null && initialStock.signum() > 0) {
                StockLedger.applyMovement(c, restaurantId, branchId, id, "adjustment",
                    initialStock, finalCost, "opening_stock", id, "Opening stock", user.id());
            }
            AuditService.log(c, restaurantId, branchId, user.id(),
                "ingredient.created", "ingredient", id, "Ingredient created: " + name, ip);
            return getIngredient(c, restaurantId, branchId, id);
        });
    }

    static Map<String, Object> updateIngredient(AuthService.UserSession user, long id, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 120);
        String unit = POSValidation.requiredString(body, "unit", 20);
        BigDecimal minStock = HttpUtil.requiredDecimal(body, "minimumStock", 3);
        BigDecimal unitCost = HttpUtil.requiredDecimal(body, "unitCost", 4);
        if (minStock.signum() < 0 || unitCost.signum() < 0) {
            throw new POSException.BadRequest("Minimum stock and unit cost must be non-negative.");
        }
        boolean active = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE ingredients SET name=?, unit=?, minimum_stock=?, unit_cost=?, is_active=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                ps.setString(1, name);
                ps.setString(2, unit);
                ps.setBigDecimal(3, minStock);
                ps.setBigDecimal(4, unitCost);
                ps.setBoolean(5, active);
                ps.setLong(6, id);
                ps.setLong(7, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Ingredient not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "ingredient.updated", "ingredient", id, "Ingredient updated: " + name, ip);
            return getIngredient(c, restaurantId, user.activeBranchId(), id);
        });
    }

    static void deactivateIngredient(AuthService.UserSession user, long id, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE ingredients SET is_active=0 WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, id);
                ps.setLong(2, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Ingredient not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "ingredient.deactivated", "ingredient", id, "Ingredient deactivated", ip);
            return null;
        });
    }

    static Map<String, Object> adjustStock(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        long ingredientId = POSValidation.requiredPositiveId(body, "ingredientId");
        String movementType = body.containsKey("movementType")
            ? POSValidation.requiredString(body, "movementType", 20)
            : "adjustment";
        if (!Set.of("adjustment", "return", "purchase").contains(movementType)) {
            throw new POSException.BadRequest("Movement type must be adjustment, return, or purchase.");
        }
        BigDecimal delta = HttpUtil.requiredDecimal(body, "quantityChange", 3);
        if (delta.compareTo(BigDecimal.ZERO) == 0) {
            throw new POSException.BadRequest("Quantity change cannot be zero.");
        }
        String note = POSValidation.requiredString(body, "note", 255);

        return Database.inTransaction(c -> {
            BigDecimal cost = null;
            try (PreparedStatement cps = c.prepareStatement(
                    "SELECT unit_cost FROM ingredients WHERE id=? AND restaurant_id=?")) {
                cps.setLong(1, ingredientId);
                cps.setLong(2, restaurantId);
                try (ResultSet rs = cps.executeQuery()) {
                    if (rs.next()) cost = rs.getBigDecimal(1);
                }
            }
            StockLedger.applyMovement(c, restaurantId, branchId, ingredientId, movementType,
                delta, cost, "manual_adjustment", null, note, user.id());
            AuditService.log(c, restaurantId, branchId, user.id(), "inventory.adjusted", "ingredient", ingredientId,
                movementType + " " + delta.toPlainString() + ": " + note, ip);
            return getIngredient(c, restaurantId, branchId, ingredientId);
        });
    }

    static Map<String, Object> listMovements(AuthService.UserSession user, Map<String, String> query)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        String ingParam = POSValidation.optionalQuery(query, "ingredientId");
        String type = POSValidation.allowedQuery(query, "movementType",
            Set.of("purchase", "consumption", "wastage", "adjustment", "return"));

        StringBuilder sql = new StringBuilder("""
            SELECT sm.id, sm.ingredient_id, i.name AS ingredient_name, i.unit,
                   sm.movement_type, sm.quantity_change, sm.unit_cost,
                   sm.reference_type, sm.reference_id, sm.note, sm.created_at,
                   u.full_name AS actor_name
            FROM stock_movements sm
            JOIN ingredients i ON i.id = sm.ingredient_id
            LEFT JOIN users u ON u.id = sm.created_by
            WHERE sm.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (branchId != null) {
            sql.append(" AND sm.branch_id=?");
            params.add(branchId);
        }
        if (ingParam != null) {
            sql.append(" AND sm.ingredient_id=?");
            params.add(HttpUtil.parseId(ingParam));
        }
        if (type != null) {
            sql.append(" AND sm.movement_type=?");
            params.add(type);
        }
        sql.append(" ORDER BY sm.created_at DESC, sm.id DESC LIMIT 100");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> movements = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", rs.getLong("id"));
                    m.put("ingredientId", rs.getLong("ingredient_id"));
                    m.put("ingredientName", rs.getString("ingredient_name"));
                    m.put("unit", rs.getString("unit"));
                    m.put("movementType", rs.getString("movement_type"));
                    m.put("quantityChange", rs.getBigDecimal("quantity_change"));
                    m.put("unitCost", rs.getBigDecimal("unit_cost"));
                    m.put("referenceType", rs.getString("reference_type"));
                    m.put("referenceId", rs.getObject("reference_id", Long.class));
                    m.put("note", rs.getString("note"));
                    m.put("actorName", rs.getString("actor_name"));
                    m.put("createdAt", rs.getTimestamp("created_at").toString());
                    movements.add(m);
                }
            }
            return Map.of("movements", movements);
        }
    }

    static Map<String, Object> listWastage(AuthService.UserSession user, Map<String, String> query) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        String reason = POSValidation.allowedQuery(query, "reason",
            Set.of("expired", "damaged", "preparation_error", "other"));

        StringBuilder sql = new StringBuilder("""
            SELECT w.id, w.ingredient_id, i.name AS ingredient_name, i.unit, i.unit_cost,
                   w.quantity, w.reason, w.notes, w.recorded_at, u.full_name AS actor_name
            FROM wastage_records w
            JOIN ingredients i ON i.id = w.ingredient_id
            LEFT JOIN users u ON u.id = w.recorded_by
            WHERE w.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (branchId != null) {
            sql.append(" AND w.branch_id=?");
            params.add(branchId);
        }
        if (reason != null) {
            sql.append(" AND w.reason=?");
            params.add(reason);
        }
        sql.append(" ORDER BY w.recorded_at DESC, w.id DESC LIMIT 100");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> records = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    BigDecimal qty = rs.getBigDecimal("quantity");
                    BigDecimal cost = rs.getBigDecimal("unit_cost");
                    Map<String, Object> r = new LinkedHashMap<>();
                    r.put("id", rs.getLong("id"));
                    r.put("ingredientId", rs.getLong("ingredient_id"));
                    r.put("ingredientName", rs.getString("ingredient_name"));
                    r.put("unit", rs.getString("unit"));
                    r.put("quantity", qty);
                    r.put("estimatedCost", qty.multiply(cost).setScale(2, RoundingMode.HALF_UP));
                    r.put("reason", rs.getString("reason"));
                    r.put("notes", rs.getString("notes"));
                    r.put("actorName", rs.getString("actor_name"));
                    r.put("recordedAt", rs.getTimestamp("recorded_at").toString());
                    records.add(r);
                }
            }
            return Map.of("wastage", records);
        }
    }

    static Map<String, Object> recordWastage(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = user.activeBranchId();
        long ingredientId = POSValidation.requiredPositiveId(body, "ingredientId");
        BigDecimal quantity = HttpUtil.requiredDecimal(body, "quantity", 3);
        if (quantity.signum() <= 0) throw new POSException.BadRequest("Wastage quantity must be greater than zero.");
        String reason = POSValidation.requiredString(body, "reason", 30);
        if (!Set.of("expired", "damaged", "preparation_error", "other").contains(reason)) {
            throw new POSException.BadRequest("Reason must be expired, damaged, preparation_error, or other.");
        }
        String notes = POSValidation.optionalString(body, "notes", 255);

        return Database.inTransaction(c -> {
            BigDecimal unitCost;
            try (PreparedStatement ips = c.prepareStatement(
                    "SELECT unit_cost FROM ingredients WHERE id=? AND restaurant_id=?")) {
                ips.setLong(1, ingredientId);
                ips.setLong(2, restaurantId);
                try (ResultSet rs = ips.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Ingredient not found.");
                    unitCost = rs.getBigDecimal(1);
                }
            }
            long wastageId;
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO wastage_records (restaurant_id, branch_id, ingredient_id, quantity, reason, notes, recorded_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ins.setLong(1, restaurantId);
                if (branchId == null) ins.setNull(2, Types.BIGINT); else ins.setLong(2, branchId);
                ins.setLong(3, ingredientId);
                ins.setBigDecimal(4, quantity);
                ins.setString(5, reason);
                if (notes == null) ins.setNull(6, Types.VARCHAR); else ins.setString(6, notes);
                ins.setLong(7, user.id());
                ins.executeUpdate();
                try (ResultSet keys = ins.getGeneratedKeys()) {
                    keys.next();
                    wastageId = keys.getLong(1);
                }
            }

            StockLedger.applyMovement(c, restaurantId, branchId, ingredientId, "wastage",
                quantity.negate(), unitCost, "wastage", wastageId,
                "Wastage (" + reason + ")" + (notes != null ? ": " + notes : ""), user.id());
            AuditService.log(c, restaurantId, branchId, user.id(), "wastage.recorded", "wastage", wastageId,
                "Recorded wastage of " + quantity.toPlainString() + " (" + reason + ")", ip);
            return Map.of("id", wastageId, "ingredientId", ingredientId, "quantity", quantity, "reason", reason);
        });
    }

    private static Map<String, Object> getIngredient(Connection c, long restaurantId, Long branchId, long id)
            throws SQLException {
        String stockExpr = branchId != null ? "COALESCE(bis.quantity_on_hand, 0)" : "COALESCE(st.quantity_on_hand, 0)";
        String sql = "SELECT i.id, i.name, i.unit, i.minimum_stock, i.unit_cost, i.is_active, "
            + stockExpr + " AS qty_on_hand FROM ingredients i "
            + (branchId != null
                ? "LEFT JOIN branch_inventory_stock bis ON bis.ingredient_id=i.id AND bis.branch_id=? "
                : "LEFT JOIN inventory_stock st ON st.ingredient_id=i.id ")
            + "WHERE i.id=? AND i.restaurant_id=?";
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            int idx = 1;
            if (branchId != null) ps.setLong(idx++, branchId);
            ps.setLong(idx++, id);
            ps.setLong(idx, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Ingredient not found.");
                BigDecimal qty = rs.getBigDecimal("qty_on_hand");
                BigDecimal min = rs.getBigDecimal("minimum_stock");
                BigDecimal cost = rs.getBigDecimal("unit_cost");
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("id", rs.getLong("id"));
                item.put("name", rs.getString("name"));
                item.put("unit", rs.getString("unit"));
                item.put("minimumStock", min);
                item.put("unitCost", cost);
                item.put("quantityOnHand", qty);
                item.put("stockValue", qty.multiply(cost).setScale(2, RoundingMode.HALF_UP));
                item.put("isLowStock", qty.compareTo(min) <= 0);
                item.put("isActive", rs.getBoolean("is_active"));
                return item;
            }
        }
    }
}
