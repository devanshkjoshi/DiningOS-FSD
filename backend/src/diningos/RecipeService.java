package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.util.*;

final class RecipeService {
    private RecipeService() {}

    static Map<String, Object> list(long restaurantId) throws Exception {
        try (Connection c = Database.getConnection()) {
            Map<Long, List<Map<String, Object>>> linesByRecipe = loadRecipeIngredients(c, restaurantId);
            List<Map<String, Object>> recipes = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT r.id, r.menu_item_id, m.name AS menu_item_name, m.price AS menu_price,
                           r.yield_quantity, r.instructions, r.updated_at
                    FROM recipes r
                    JOIN menu_items m ON m.id = r.menu_item_id
                    WHERE r.restaurant_id=?
                    ORDER BY m.name ASC
                    """)) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        long rid = rs.getLong("id");
                        List<Map<String, Object>> lines = linesByRecipe.getOrDefault(rid, List.of());
                        recipes.add(buildRecipeMap(rs, lines));
                    }
                }
            }
            return Map.of("recipes", recipes);
        }
    }

    static Map<String, Object> save(AuthService.UserSession user, Long recipeId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long menuItemId = POSValidation.requiredPositiveId(body, "menuItemId");
        BigDecimal yieldQty = HttpUtil.optionalDecimal(body, "yieldQuantity", 3);
        if (yieldQty == null) yieldQty = BigDecimal.ONE;
        if (yieldQty.signum() <= 0) throw new POSException.BadRequest("Yield quantity must be greater than zero.");
        String instructions = POSValidation.optionalString(body, "instructions", 4000);
        List<Map<String, Object>> ingredients = HttpUtil.optionalObjectList(body, "ingredients");
        if (ingredients == null || ingredients.isEmpty()) {
            throw new POSException.BadRequest("At least one recipe ingredient is required.");
        }

        List<RecipeLine> parsedLines = new ArrayList<>();
        Set<Long> seen = new HashSet<>();
        for (Map<String, Object> row : ingredients) {
            long ingId = POSValidation.requiredPositiveId(row, "ingredientId");
            if (!seen.add(ingId)) throw new POSException.BadRequest("Duplicate ingredient in recipe.");
            BigDecimal qtyReq = HttpUtil.requiredDecimal(row, "quantityRequired", 3);
            if (qtyReq.signum() <= 0) throw new POSException.BadRequest("Ingredient quantity must be positive.");
            parsedLines.add(new RecipeLine(ingId, qtyReq));
        }

        final BigDecimal finalYield = yieldQty;
        return Database.inTransaction(c -> {
            try (PreparedStatement mps = c.prepareStatement(
                    "SELECT id FROM menu_items WHERE id=? AND restaurant_id=?")) {
                mps.setLong(1, menuItemId);
                mps.setLong(2, restaurantId);
                try (ResultSet rs = mps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Menu item not found.");
                }
            }
            for (RecipeLine line : parsedLines) {
                try (PreparedStatement ips = c.prepareStatement(
                        "SELECT id FROM ingredients WHERE id=? AND restaurant_id=?")) {
                    ips.setLong(1, line.ingredientId());
                    ips.setLong(2, restaurantId);
                    try (ResultSet rs = ips.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Ingredient not found.");
                    }
                }
            }

            long targetRecipeId;
            if (recipeId == null) {
                try (PreparedStatement ins = c.prepareStatement("""
                        INSERT INTO recipes (restaurant_id, menu_item_id, yield_quantity, instructions)
                        VALUES (?, ?, ?, ?)
                        """, Statement.RETURN_GENERATED_KEYS)) {
                    ins.setLong(1, restaurantId);
                    ins.setLong(2, menuItemId);
                    ins.setBigDecimal(3, finalYield);
                    if (instructions == null) ins.setNull(4, Types.VARCHAR); else ins.setString(4, instructions);
                    ins.executeUpdate();
                    try (ResultSet keys = ins.getGeneratedKeys()) {
                        keys.next();
                        targetRecipeId = keys.getLong(1);
                    }
                }
            } else {
                targetRecipeId = recipeId;
                try (PreparedStatement upd = c.prepareStatement("""
                        UPDATE recipes SET menu_item_id=?, yield_quantity=?, instructions=?
                        WHERE id=? AND restaurant_id=?
                        """)) {
                    upd.setLong(1, menuItemId);
                    upd.setBigDecimal(2, finalYield);
                    if (instructions == null) upd.setNull(3, Types.VARCHAR); else upd.setString(3, instructions);
                    upd.setLong(4, targetRecipeId);
                    upd.setLong(5, restaurantId);
                    if (upd.executeUpdate() == 0) throw new POSException.NotFound("Recipe not found.");
                }
                try (PreparedStatement del = c.prepareStatement(
                        "DELETE FROM recipe_ingredients WHERE recipe_id=?")) {
                    del.setLong(1, targetRecipeId);
                    del.executeUpdate();
                }
            }

            try (PreparedStatement lps = c.prepareStatement(
                    "INSERT INTO recipe_ingredients (recipe_id, ingredient_id, quantity_required) VALUES (?, ?, ?)")) {
                for (RecipeLine line : parsedLines) {
                    lps.setLong(1, targetRecipeId);
                    lps.setLong(2, line.ingredientId());
                    lps.setBigDecimal(3, line.qty());
                    lps.addBatch();
                }
                lps.executeBatch();
            }

            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                recipeId == null ? "recipe.created" : "recipe.updated", "recipe", targetRecipeId,
                "Recipe saved for menu item #" + menuItemId, ip);
            return getById(c, restaurantId, targetRecipeId);
        });
    }

    static void delete(AuthService.UserSession user, long recipeId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Database.inTransaction(c -> {
            try (PreparedStatement del = c.prepareStatement(
                    "DELETE FROM recipes WHERE id=? AND restaurant_id=?")) {
                del.setLong(1, recipeId);
                del.setLong(2, restaurantId);
                if (del.executeUpdate() == 0) throw new POSException.NotFound("Recipe not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "recipe.deleted", "recipe", recipeId, "Recipe deleted", ip);
            return null;
        });
    }

    private static Map<String, Object> getById(Connection c, long restaurantId, long recipeId) throws SQLException {
        Map<Long, List<Map<String, Object>>> lines = loadRecipeIngredients(c, restaurantId);
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT r.id, r.menu_item_id, m.name AS menu_item_name, m.price AS menu_price,
                       r.yield_quantity, r.instructions, r.updated_at
                FROM recipes r
                JOIN menu_items m ON m.id = r.menu_item_id
                WHERE r.id=? AND r.restaurant_id=?
                """)) {
            ps.setLong(1, recipeId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Recipe not found.");
                return buildRecipeMap(rs, lines.getOrDefault(recipeId, List.of()));
            }
        }
    }

    private static Map<String, Object> buildRecipeMap(ResultSet rs, List<Map<String, Object>> lines)
            throws SQLException {
        BigDecimal totalCost = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        for (Map<String, Object> line : lines) {
            totalCost = totalCost.add((BigDecimal) line.get("lineCost"));
        }
        BigDecimal yieldQty = rs.getBigDecimal("yield_quantity");
        BigDecimal costPerServing = yieldQty.signum() > 0
            ? totalCost.divide(yieldQty, 2, RoundingMode.HALF_UP)
            : totalCost;

        Map<String, Object> r = new LinkedHashMap<>();
        r.put("id", rs.getLong("id"));
        r.put("menuItemId", rs.getLong("menu_item_id"));
        r.put("menuItemName", rs.getString("menu_item_name"));
        r.put("menuPrice", rs.getBigDecimal("menu_price"));
        r.put("yieldQuantity", yieldQty);
        r.put("instructions", rs.getString("instructions"));
        r.put("ingredients", lines);
        r.put("totalCost", totalCost);
        r.put("costPerServing", costPerServing);
        r.put("updatedAt", rs.getTimestamp("updated_at") != null ? rs.getTimestamp("updated_at").toString() : null);
        return r;
    }

    private static Map<Long, List<Map<String, Object>>> loadRecipeIngredients(Connection c, long restaurantId)
            throws SQLException {
        Map<Long, List<Map<String, Object>>> map = new LinkedHashMap<>();
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT ri.recipe_id, ri.ingredient_id, i.name AS ingredient_name, i.unit,
                       i.unit_cost, ri.quantity_required
                FROM recipe_ingredients ri
                JOIN recipes r ON r.id = ri.recipe_id
                JOIN ingredients i ON i.id = ri.ingredient_id
                WHERE r.restaurant_id=?
                ORDER BY i.name ASC
                """)) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long rid = rs.getLong("recipe_id");
                    BigDecimal qty = rs.getBigDecimal("quantity_required");
                    BigDecimal unitCost = rs.getBigDecimal("unit_cost");
                    Map<String, Object> line = new LinkedHashMap<>();
                    line.put("ingredientId", rs.getLong("ingredient_id"));
                    line.put("ingredientName", rs.getString("ingredient_name"));
                    line.put("unit", rs.getString("unit"));
                    line.put("unitCost", unitCost);
                    line.put("quantityRequired", qty);
                    line.put("lineCost", qty.multiply(unitCost).setScale(2, RoundingMode.HALF_UP));
                    map.computeIfAbsent(rid, k -> new ArrayList<>()).add(line);
                }
            }
        }
        return map;
    }

    private record RecipeLine(long ingredientId, BigDecimal qty) {}
}
