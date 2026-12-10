package diningos;

import java.math.BigDecimal;
import java.sql.*;
import java.util.*;

final class MenuService {
    private MenuService() {}

    static Map<String, Object> listCategories(long restaurantId, Map<String, String> query) throws Exception {
        String search = POSValidation.optionalQuery(query, "search");
        boolean activeOnly = "true".equalsIgnoreCase(query.get("activeOnly"));
        StringBuilder sql = new StringBuilder("""
            SELECT c.id, c.name, c.description, c.display_order, c.is_active, c.created_at, c.updated_at,
                   (SELECT COUNT(*) FROM menu_items m WHERE m.category_id=c.id AND m.is_active=1) AS item_count
            FROM categories c
            WHERE c.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (activeOnly) sql.append(" AND c.is_active=1");
        if (search != null) {
            sql.append(" AND (c.name LIKE ? OR c.description LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like);
        }
        sql.append(" ORDER BY c.display_order ASC, c.name ASC");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> categories = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) categories.add(mapCategory(rs));
            }
            return Map.of("categories", categories);
        }
    }

    static Map<String, Object> createCategory(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 100);
        String description = POSValidation.optionalString(body, "description", 255);
        Integer displayOrder = HttpUtil.optionalInt(body, "displayOrder");
        int order = displayOrder == null ? 0 : Math.max(0, displayOrder);
        boolean isActive = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            long id;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO categories (restaurant_id, name, description, display_order, is_active)
                    VALUES (?, ?, ?, ?, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setString(2, name);
                if (description == null) ps.setNull(3, Types.VARCHAR); else ps.setString(3, description);
                ps.setInt(4, order);
                ps.setBoolean(5, isActive);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    if (!keys.next()) throw new SQLException("Category ID not generated.");
                    id = keys.getLong(1);
                }
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "category.created", "category", id, "Category created: " + name, ip);
            return getCategoryById(c, restaurantId, id);
        });
    }

    static Map<String, Object> updateCategory(AuthService.UserSession user, long categoryId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 100);
        String description = POSValidation.optionalString(body, "description", 255);
        Integer displayOrder = HttpUtil.optionalInt(body, "displayOrder");
        int order = displayOrder == null ? 0 : Math.max(0, displayOrder);
        boolean isActive = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE categories SET name=?, description=?, display_order=?, is_active=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                ps.setString(1, name);
                if (description == null) ps.setNull(2, Types.VARCHAR); else ps.setString(2, description);
                ps.setInt(3, order);
                ps.setBoolean(4, isActive);
                ps.setLong(5, categoryId);
                ps.setLong(6, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Category not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "category.updated", "category", categoryId, "Category updated: " + name, ip);
            return getCategoryById(c, restaurantId, categoryId);
        });
    }

    static Map<String, Object> deleteCategory(AuthService.UserSession user, long categoryId, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        return Database.inTransaction(c -> {
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT id FROM categories WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, categoryId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Category not found.");
                }
            }
            long activeItems;
            try (PreparedStatement activeCheck = c.prepareStatement(
                    "SELECT COUNT(*) FROM menu_items WHERE category_id=? AND restaurant_id=? AND is_active=1")) {
                activeCheck.setLong(1, categoryId);
                activeCheck.setLong(2, restaurantId);
                try (ResultSet rs = activeCheck.executeQuery()) {
                    rs.next();
                    activeItems = rs.getLong(1);
                }
            }
            if (activeItems > 0) {
                throw new POSException.Conflict("Deactivate or reassign active menu items before removing this category.");
            }
            long totalItems;
            try (PreparedStatement anyCheck = c.prepareStatement(
                    "SELECT COUNT(*) FROM menu_items WHERE category_id=? AND restaurant_id=?")) {
                anyCheck.setLong(1, categoryId);
                anyCheck.setLong(2, restaurantId);
                try (ResultSet rs = anyCheck.executeQuery()) {
                    rs.next();
                    totalItems = rs.getLong(1);
                }
            }
            boolean softDeleted = totalItems > 0;
            if (softDeleted) {
                try (PreparedStatement upd = c.prepareStatement(
                        "UPDATE categories SET is_active=0 WHERE id=? AND restaurant_id=?")) {
                    upd.setLong(1, categoryId);
                    upd.setLong(2, restaurantId);
                    upd.executeUpdate();
                }
            } else {
                try (PreparedStatement del = c.prepareStatement(
                        "DELETE FROM categories WHERE id=? AND restaurant_id=?")) {
                    del.setLong(1, categoryId);
                    del.setLong(2, restaurantId);
                    del.executeUpdate();
                }
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "category.deleted", "category", categoryId,
                softDeleted ? "Category deactivated (archived items exist)" : "Category deleted", ip);
            return Map.of("archived", softDeleted);
        });
    }

    static Map<String, Object> listMenuItems(long restaurantId, Map<String, String> query) throws Exception {
        String search = POSValidation.optionalQuery(query, "search");
        String categoryParam = POSValidation.optionalQuery(query, "categoryId");
        String availableParam = POSValidation.optionalQuery(query, "available");
        boolean includeInactive = "true".equalsIgnoreCase(query.get("includeInactive"));

        StringBuilder sql = new StringBuilder("""
            SELECT m.id, m.category_id, c.name AS category_name, m.name, m.description,
                   m.image_path, m.price, m.is_available, m.is_active, m.preparation_minutes,
                   m.created_at, m.updated_at
            FROM menu_items m
            JOIN categories c ON c.id = m.category_id
            WHERE m.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (!includeInactive) {
            sql.append(" AND m.is_active=1");
        }
        if (categoryParam != null) {
            sql.append(" AND m.category_id=?");
            params.add(HttpUtil.parseId(categoryParam));
        }
        if ("true".equalsIgnoreCase(availableParam) || "1".equals(availableParam)) {
            sql.append(" AND m.is_available=1");
        } else if ("false".equalsIgnoreCase(availableParam) || "0".equals(availableParam)) {
            sql.append(" AND m.is_available=0");
        }
        if (search != null) {
            sql.append(" AND (m.name LIKE ? OR m.description LIKE ? OR c.name LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }
        sql.append(" ORDER BY c.display_order ASC, m.name ASC");

        try (Connection c = Database.getConnection()) {
            List<Map<String, Object>> items = new ArrayList<>();
            Map<Long, List<Map<String, Object>>> modifiersByItem = loadModifiers(c, restaurantId);
            try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> item = mapMenuItem(rs);
                        item.put("modifiers", modifiersByItem.getOrDefault(rs.getLong("id"), List.of()));
                        items.add(item);
                    }
                }
            }
            return Map.of("menuItems", items);
        }
    }

    static Map<String, Object> getMenuItem(long restaurantId, long itemId) throws Exception {
        try (Connection c = Database.getConnection()) {
            return getMenuItemById(c, restaurantId, itemId);
        }
    }

    static Map<String, Object> createMenuItem(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long categoryId = POSValidation.requiredPositiveId(body, "categoryId");
        String name = POSValidation.requiredString(body, "name", 140);
        String description = POSValidation.optionalString(body, "description", 2000);
        BigDecimal price = POSValidation.requiredDecimal(body, "price");
        POSBilling.validateMoney(price, "Price");
        price = POSBilling.money(price);
        Integer prepMinutes = HttpUtil.optionalInt(body, "preparationMinutes");
        if (prepMinutes != null && (prepMinutes < 0 || prepMinutes > 1440)) {
            throw new POSException.BadRequest("Preparation minutes must be between 0 and 1440.");
        }
        boolean available = body.containsKey("available")
            ? HttpUtil.booleanOrDefault(body, "available", true)
            : HttpUtil.booleanOrDefault(body, "isAvailable", true);
        String imageData = POSValidation.optionalString(body, "imageData", 300_000);
        String imagePath = imageData != null
            ? UploadService.saveBase64Image("menu", imageData)
            : POSValidation.optionalString(body, "imagePath", 255);
        List<Map<String, Object>> modifiers = HttpUtil.optionalObjectList(body, "modifiers");

        final BigDecimal finalPrice = price;
        final String finalImagePath = imagePath;
        return Database.inTransaction(c -> {
            verifyCategory(c, restaurantId, categoryId);
            long itemId;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO menu_items
                        (restaurant_id, category_id, name, description, image_path, price, is_available, is_active, preparation_minutes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setLong(2, categoryId);
                ps.setString(3, name);
                if (description == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, description);
                if (finalImagePath == null) ps.setNull(5, Types.VARCHAR); else ps.setString(5, finalImagePath);
                ps.setBigDecimal(6, finalPrice);
                ps.setBoolean(7, available);
                if (prepMinutes == null) ps.setNull(8, Types.SMALLINT); else ps.setInt(8, prepMinutes);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    if (!keys.next()) throw new SQLException("Menu item ID not generated.");
                    itemId = keys.getLong(1);
                }
            }
            if (modifiers != null) {
                syncModifiers(c, restaurantId, itemId, modifiers);
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "menu_item.created", "menu_item", itemId, "Menu item created: " + name, ip);
            return getMenuItemById(c, restaurantId, itemId);
        });
    }

    static Map<String, Object> updateMenuItem(AuthService.UserSession user, long itemId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long categoryId = POSValidation.requiredPositiveId(body, "categoryId");
        String name = POSValidation.requiredString(body, "name", 140);
        String description = POSValidation.optionalString(body, "description", 2000);
        BigDecimal price = POSValidation.requiredDecimal(body, "price");
        POSBilling.validateMoney(price, "Price");
        price = POSBilling.money(price);
        Integer prepMinutes = HttpUtil.optionalInt(body, "preparationMinutes");
        if (prepMinutes != null && (prepMinutes < 0 || prepMinutes > 1440)) {
            throw new POSException.BadRequest("Preparation minutes must be between 0 and 1440.");
        }
        boolean available = body.containsKey("available")
            ? HttpUtil.booleanOrDefault(body, "available", true)
            : HttpUtil.booleanOrDefault(body, "isAvailable", true);
        boolean active = HttpUtil.booleanOrDefault(body, "isActive", true);
        String imageData = POSValidation.optionalString(body, "imageData", 300_000);
        String explicitImagePath = POSValidation.optionalString(body, "imagePath", 255);
        List<Map<String, Object>> modifiers = HttpUtil.optionalObjectList(body, "modifiers");

        final BigDecimal finalPrice = price;
        return Database.inTransaction(c -> {
            String existingImage;
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT image_path FROM menu_items WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, itemId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Menu item not found.");
                    existingImage = rs.getString("image_path");
                }
            }
            verifyCategory(c, restaurantId, categoryId);
            String finalImagePath = imageData != null
                ? UploadService.saveBase64Image("menu", imageData)
                : (body.containsKey("imagePath") ? explicitImagePath : existingImage);

            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE menu_items
                    SET category_id=?, name=?, description=?, image_path=?, price=?,
                        is_available=?, is_active=?, preparation_minutes=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                ps.setLong(1, categoryId);
                ps.setString(2, name);
                if (description == null) ps.setNull(3, Types.VARCHAR); else ps.setString(3, description);
                if (finalImagePath == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, finalImagePath);
                ps.setBigDecimal(5, finalPrice);
                ps.setBoolean(6, available && active);
                ps.setBoolean(7, active);
                if (prepMinutes == null) ps.setNull(8, Types.SMALLINT); else ps.setInt(8, prepMinutes);
                ps.setLong(9, itemId);
                ps.setLong(10, restaurantId);
                ps.executeUpdate();
            }
            if (modifiers != null) {
                syncModifiers(c, restaurantId, itemId, modifiers);
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "menu_item.updated", "menu_item", itemId, "Menu item updated: " + name, ip);
            return getMenuItemById(c, restaurantId, itemId);
        });
    }

    static Map<String, Object> deleteMenuItem(AuthService.UserSession user, long itemId, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        return Database.inTransaction(c -> {
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT id FROM menu_items WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, itemId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Menu item not found.");
                }
            }
            boolean hasReferences;
            try (PreparedStatement ref = c.prepareStatement("""
                    SELECT (
                        (SELECT COUNT(*) FROM order_items WHERE menu_item_id=?) +
                        (SELECT COUNT(*) FROM recipes WHERE menu_item_id=?)
                    )
                    """)) {
                ref.setLong(1, itemId);
                ref.setLong(2, itemId);
                try (ResultSet rs = ref.executeQuery()) {
                    rs.next();
                    hasReferences = rs.getLong(1) > 0;
                }
            }
            if (hasReferences) {
                try (PreparedStatement upd = c.prepareStatement(
                        "UPDATE menu_items SET is_active=0, is_available=0 WHERE id=? AND restaurant_id=?")) {
                    upd.setLong(1, itemId);
                    upd.setLong(2, restaurantId);
                    upd.executeUpdate();
                }
            } else {
                try (PreparedStatement del = c.prepareStatement(
                        "DELETE FROM menu_items WHERE id=? AND restaurant_id=?")) {
                    del.setLong(1, itemId);
                    del.setLong(2, restaurantId);
                    del.executeUpdate();
                }
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "menu_item.deleted", "menu_item", itemId,
                hasReferences ? "Menu item archived (historical orders exist)" : "Menu item deleted", ip);
            return Map.of("archived", hasReferences);
        });
    }

    private static void syncModifiers(Connection c, long restaurantId, long itemId, List<Map<String, Object>> modifiers)
            throws SQLException {
        try (PreparedStatement deactivate = c.prepareStatement(
                "UPDATE menu_item_modifiers SET is_active=0 WHERE menu_item_id=? AND restaurant_id=?")) {
            deactivate.setLong(1, itemId);
            deactivate.setLong(2, restaurantId);
            deactivate.executeUpdate();
        }
        for (Map<String, Object> mod : modifiers) {
            String modName = POSValidation.requiredString(mod, "name", 100);
            BigDecimal delta = HttpUtil.optionalDecimal(mod, "priceDelta", 2);
            if (delta == null) delta = BigDecimal.ZERO.setScale(2);
            POSBilling.validateMoney(delta, "Modifier price");
            delta = POSBilling.money(delta);
            boolean active = HttpUtil.booleanOrDefault(mod, "isActive", true);
            Long modId = HttpUtil.optionalPositiveId(mod, "id");
            if (modId != null) {
                try (PreparedStatement upd = c.prepareStatement("""
                        UPDATE menu_item_modifiers SET name=?, price_delta=?, is_active=?
                        WHERE id=? AND menu_item_id=? AND restaurant_id=?
                        """)) {
                    upd.setString(1, modName);
                    upd.setBigDecimal(2, delta);
                    upd.setBoolean(3, active);
                    upd.setLong(4, modId);
                    upd.setLong(5, itemId);
                    upd.setLong(6, restaurantId);
                    if (upd.executeUpdate() > 0) continue;
                }
            }
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO menu_item_modifiers (restaurant_id, menu_item_id, name, price_delta, is_active)
                    VALUES (?, ?, ?, ?, ?)
                    """)) {
                ins.setLong(1, restaurantId);
                ins.setLong(2, itemId);
                ins.setString(3, modName);
                ins.setBigDecimal(4, delta);
                ins.setBoolean(5, active);
                ins.executeUpdate();
            }
        }
    }

    static Map<Long, List<Map<String, Object>>> loadModifiers(Connection c, long restaurantId) throws SQLException {
        Map<Long, List<Map<String, Object>>> map = new LinkedHashMap<>();
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, menu_item_id, name, price_delta, is_active
                FROM menu_item_modifiers
                WHERE restaurant_id=? AND is_active=1
                ORDER BY id ASC
                """)) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long itemId = rs.getLong("menu_item_id");
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", rs.getLong("id"));
                    m.put("name", rs.getString("name"));
                    m.put("priceDelta", rs.getBigDecimal("price_delta"));
                    m.put("isActive", rs.getBoolean("is_active"));
                    map.computeIfAbsent(itemId, k -> new ArrayList<>()).add(m);
                }
            }
        }
        return map;
    }

    private static void verifyCategory(Connection c, long restaurantId, long categoryId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT id FROM categories WHERE id=? AND restaurant_id=?")) {
            ps.setLong(1, categoryId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Category not found.");
            }
        }
    }

    private static Map<String, Object> getCategoryById(Connection c, long restaurantId, long id) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT c.id, c.name, c.description, c.display_order, c.is_active, c.created_at, c.updated_at,
                       (SELECT COUNT(*) FROM menu_items m WHERE m.category_id=c.id AND m.is_active=1) AS item_count
                FROM categories c WHERE c.id=? AND c.restaurant_id=?
                """)) {
            ps.setLong(1, id);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Category not found.");
                return mapCategory(rs);
            }
        }
    }

    private static Map<String, Object> getMenuItemById(Connection c, long restaurantId, long itemId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT m.id, m.category_id, c.name AS category_name, m.name, m.description,
                       m.image_path, m.price, m.is_available, m.is_active, m.preparation_minutes,
                       m.created_at, m.updated_at
                FROM menu_items m
                JOIN categories c ON c.id = m.category_id
                WHERE m.id=? AND m.restaurant_id=?
                """)) {
            ps.setLong(1, itemId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Menu item not found.");
                Map<String, Object> item = mapMenuItem(rs);
                item.put("modifiers", loadModifiers(c, restaurantId).getOrDefault(itemId, List.of()));
                return item;
            }
        }
    }

    private static Map<String, Object> mapCategory(ResultSet rs) throws SQLException {
        Map<String, Object> c = new LinkedHashMap<>();
        c.put("id", rs.getLong("id"));
        c.put("name", rs.getString("name"));
        c.put("description", rs.getString("description"));
        c.put("displayOrder", rs.getInt("display_order"));
        c.put("isActive", rs.getBoolean("is_active"));
        c.put("itemCount", rs.getInt("item_count"));
        c.put("createdAt", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
        c.put("updatedAt", rs.getTimestamp("updated_at") != null ? rs.getTimestamp("updated_at").toString() : null);
        return c;
    }

    private static Map<String, Object> mapMenuItem(ResultSet rs) throws SQLException {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", rs.getLong("id"));
        m.put("categoryId", rs.getLong("category_id"));
        m.put("categoryName", rs.getString("category_name"));
        m.put("name", rs.getString("name"));
        m.put("description", rs.getString("description"));
        m.put("imagePath", rs.getString("image_path"));
        m.put("price", rs.getBigDecimal("price"));
        boolean available = rs.getBoolean("is_available");
        m.put("available", available);
        m.put("isAvailable", available);
        m.put("isActive", rs.getBoolean("is_active"));
        int mins = rs.getInt("preparation_minutes");
        m.put("preparationMinutes", rs.wasNull() ? null : mins);
        m.put("createdAt", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
        m.put("updatedAt", rs.getTimestamp("updated_at") != null ? rs.getTimestamp("updated_at").toString() : null);
        return m;
    }
}
