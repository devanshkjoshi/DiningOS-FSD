package diningos;

import java.sql.*;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class BranchService {
    private BranchService() {}

    static Map<String, Object> list(AuthService.UserSession user) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        try (Connection c = Database.getConnection()) {
            StringBuilder sql = new StringBuilder("""
                SELECT id, name, code, email, phone, address, timezone,
                       opening_time, closing_time, is_default, is_active, created_at
                FROM branches
                WHERE restaurant_id=?
                """);
            List<Object> params = new ArrayList<>();
            params.add(restaurantId);
            if (user.assignedBranchId() != null) {
                sql.append(" AND id=?");
                params.add(user.assignedBranchId());
            }
            sql.append(" ORDER BY is_default DESC, name ASC");
            List<Map<String, Object>> branches = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        branches.add(mapBranch(rs));
                    }
                }
            }
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("branches", branches);
            out.put("activeBranchId", user.activeBranchId());
            return out;
        }
    }

    static Map<String, Object> create(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 150);
        String code = POSValidation.requiredString(body, "code", 40).toUpperCase(java.util.Locale.ROOT);
        if (!code.matches("^[A-Z0-9_-]{2,40}$")) {
            throw new POSException.BadRequest("Branch code must contain 2-40 uppercase letters, digits, hyphens, or underscores.");
        }
        String email = POSValidation.optionalString(body, "email", 190);
        String phone = POSValidation.optionalString(body, "phone", 30);
        String address = POSValidation.optionalString(body, "address", 2000);
        String timezone = POSValidation.optionalString(body, "timezone", 60);
        String openingTime = POSValidation.optionalString(body, "openingTime", 8);
        String closingTime = POSValidation.optionalString(body, "closingTime", 8);
        boolean isDefault = HttpUtil.booleanOrDefault(body, "isDefault", false);
        boolean isActive = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            enforceBranchPlanLimit(c, restaurantId);
            if (isDefault) {
                try (PreparedStatement clear = c.prepareStatement(
                        "UPDATE branches SET is_default=0 WHERE restaurant_id=?")) {
                    clear.setLong(1, restaurantId);
                    clear.executeUpdate();
                }
            }
            long id;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO branches
                        (restaurant_id, name, code, email, phone, address, timezone, opening_time, closing_time, is_default, is_active)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setString(2, name);
                ps.setString(3, code);
                setNullable(ps, 4, email);
                setNullable(ps, 5, phone);
                setNullable(ps, 6, address);
                setNullable(ps, 7, timezone);
                setNullableTime(ps, 8, openingTime);
                setNullableTime(ps, 9, closingTime);
                ps.setBoolean(10, isDefault);
                ps.setBoolean(11, isActive);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    if (!keys.next()) throw new SQLException("Branch ID was not generated.");
                    id = keys.getLong(1);
                }
            }
            AuditService.log(c, restaurantId, id, user.id(), "branch.created", "branch", id,
                "Branch created: " + name, ip);
            return getById(c, restaurantId, id);
        });
    }

    static Map<String, Object> update(AuthService.UserSession user, long branchId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 150);
        String code = POSValidation.requiredString(body, "code", 40).toUpperCase(java.util.Locale.ROOT);
        String email = POSValidation.optionalString(body, "email", 190);
        String phone = POSValidation.optionalString(body, "phone", 30);
        String address = POSValidation.optionalString(body, "address", 2000);
        String timezone = POSValidation.optionalString(body, "timezone", 60);
        String openingTime = POSValidation.optionalString(body, "openingTime", 8);
        String closingTime = POSValidation.optionalString(body, "closingTime", 8);
        boolean isDefault = HttpUtil.booleanOrDefault(body, "isDefault", false);
        boolean isActive = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT id FROM branches WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, branchId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Branch not found.");
                }
            }
            if (!isActive) {
                try (PreparedStatement activeCount = c.prepareStatement(
                        "SELECT COUNT(*) FROM branches WHERE restaurant_id=? AND is_active=1 AND id<>?")) {
                    activeCount.setLong(1, restaurantId);
                    activeCount.setLong(2, branchId);
                    try (ResultSet rs = activeCount.executeQuery()) {
                        rs.next();
                        if (rs.getLong(1) == 0) {
                            throw new POSException.Conflict("At least one active branch must remain.");
                        }
                    }
                }
            }
            if (isDefault) {
                if (!isActive) throw new POSException.SemanticValidation("Default branch must be active.");
                try (PreparedStatement clear = c.prepareStatement(
                        "UPDATE branches SET is_default=0 WHERE restaurant_id=?")) {
                    clear.setLong(1, restaurantId);
                    clear.executeUpdate();
                }
            }
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE branches
                    SET name=?, code=?, email=?, phone=?, address=?, timezone=?,
                        opening_time=?, closing_time=?, is_default=?, is_active=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                ps.setString(1, name);
                ps.setString(2, code);
                setNullable(ps, 3, email);
                setNullable(ps, 4, phone);
                setNullable(ps, 5, address);
                setNullable(ps, 6, timezone);
                setNullableTime(ps, 7, openingTime);
                setNullableTime(ps, 8, closingTime);
                ps.setBoolean(9, isDefault);
                ps.setBoolean(10, isActive);
                ps.setLong(11, branchId);
                ps.setLong(12, restaurantId);
                ps.executeUpdate();
            }
            AuditService.log(c, restaurantId, branchId, user.id(), "branch.updated", "branch", branchId,
                "Branch updated: " + name, ip);
            return getById(c, restaurantId, branchId);
        });
    }

    static Map<String, Object> deleteOrArchive(AuthService.UserSession user, long branchId, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        return Database.inTransaction(c -> {
            String name;
            boolean isDefault;
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT name, is_default FROM branches WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, branchId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Branch not found.");
                    name = rs.getString("name");
                    isDefault = rs.getBoolean("is_default");
                }
            }
            if (isDefault) {
                throw new POSException.Conflict("Cannot delete or deactivate the default branch. Reassign default branch first.");
            }
            try (PreparedStatement activeCount = c.prepareStatement(
                    "SELECT COUNT(*) FROM branches WHERE restaurant_id=? AND is_active=1 AND id<>?")) {
                activeCount.setLong(1, restaurantId);
                activeCount.setLong(2, branchId);
                try (ResultSet rs = activeCount.executeQuery()) {
                    rs.next();
                    if (rs.getLong(1) == 0) {
                        throw new POSException.Conflict("At least one active branch must remain.");
                    }
                }
            }

            boolean hasRefs = branchHasDependents(c, branchId);
            if (hasRefs) {
                try (PreparedStatement upd = c.prepareStatement(
                        "UPDATE branches SET is_active=0 WHERE id=? AND restaurant_id=?")) {
                    upd.setLong(1, branchId);
                    upd.setLong(2, restaurantId);
                    upd.executeUpdate();
                }
            } else {
                try (PreparedStatement del = c.prepareStatement(
                        "DELETE FROM branches WHERE id=? AND restaurant_id=?")) {
                    del.setLong(1, branchId);
                    del.setLong(2, restaurantId);
                    del.executeUpdate();
                }
            }

            try (PreparedStatement resetSessions = c.prepareStatement("""
                    UPDATE user_sessions s
                    JOIN users u ON u.id = s.user_id
                    SET s.active_branch_id = (
                        SELECT id FROM branches WHERE restaurant_id=? AND is_active=1 ORDER BY is_default DESC, id ASC LIMIT 1
                    )
                    WHERE u.restaurant_id=? AND s.active_branch_id=?
                    """)) {
                resetSessions.setLong(1, restaurantId);
                resetSessions.setLong(2, restaurantId);
                resetSessions.setLong(3, branchId);
                resetSessions.executeUpdate();
            }

            AuditService.log(c, restaurantId, hasRefs ? branchId : null, user.id(),
                hasRefs ? "branch.deactivated" : "branch.deleted", "branch", branchId,
                hasRefs ? ("Branch deactivated safely (historical records preserved): " + name) : ("Branch deleted: " + name),
                ip);
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("id", branchId);
            out.put("archived", hasRefs);
            out.put("deleted", !hasRefs);
            return out;
        });
    }

    private static boolean branchHasDependents(Connection c, long branchId) throws SQLException {
        String[] checks = {
            "SELECT 1 FROM users WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM dining_tables WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM orders WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM invoices WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM payments WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM reservations WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM purchase_orders WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM expenses WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM branch_inventory_stock WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM stock_movements WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM wastage_records WHERE branch_id=? LIMIT 1",
            "SELECT 1 FROM qr_codes WHERE branch_id=? LIMIT 1"
        };
        for (String sql : checks) {
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                ps.setLong(1, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) return true;
                }
            }
        }
        return false;
    }

    private static void enforceBranchPlanLimit(Connection c, long restaurantId) throws SQLException {
        String sql = """
            SELECT p.max_branches,
                   (SELECT COUNT(*) FROM branches b WHERE b.restaurant_id=? AND b.is_active=1) AS current_count
            FROM restaurant_subscriptions rs
            JOIN subscription_plans p ON p.id = rs.plan_id
            WHERE rs.restaurant_id=? AND rs.status IN ('trial','active')
            ORDER BY rs.id DESC LIMIT 1
            """;
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    int max = rs.getInt("max_branches");
                    int current = rs.getInt("current_count");
                    if (max > 0 && current >= max) {
                        throw new POSException.Conflict("Current subscription plan allows at most " + max + " active branches.");
                    }
                }
            }
        }
    }

    private static Map<String, Object> getById(Connection c, long restaurantId, long branchId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, name, code, email, phone, address, timezone,
                       opening_time, closing_time, is_default, is_active, created_at
                FROM branches WHERE id=? AND restaurant_id=?
                """)) {
            ps.setLong(1, branchId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Branch not found.");
                return mapBranch(rs);
            }
        }
    }

    private static Map<String, Object> mapBranch(ResultSet rs) throws SQLException {
        Map<String, Object> b = new LinkedHashMap<>();
        b.put("id", rs.getLong("id"));
        b.put("name", rs.getString("name"));
        b.put("code", rs.getString("code"));
        b.put("email", rs.getString("email"));
        b.put("phone", rs.getString("phone"));
        b.put("address", rs.getString("address"));
        b.put("timezone", rs.getString("timezone"));
        b.put("openingTime", rs.getTime("opening_time") != null ? rs.getTime("opening_time").toString() : null);
        b.put("closingTime", rs.getTime("closing_time") != null ? rs.getTime("closing_time").toString() : null);
        b.put("isDefault", rs.getBoolean("is_default"));
        b.put("isActive", rs.getBoolean("is_active"));
        b.put("status", rs.getBoolean("is_active") ? "active" : "inactive");
        b.put("createdAt", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
        return b;
    }

    private static void setNullable(PreparedStatement ps, int idx, String val) throws SQLException {
        if (val == null || val.isBlank()) ps.setNull(idx, Types.VARCHAR);
        else ps.setString(idx, val.trim());
    }

    private static void setNullableTime(PreparedStatement ps, int idx, String val) throws SQLException {
        if (val == null || val.isBlank()) {
            ps.setNull(idx, Types.TIME);
            return;
        }
        String normalized = val.trim();
        if (normalized.length() == 5) normalized += ":00";
        try {
            ps.setTime(idx, Time.valueOf(normalized));
        } catch (IllegalArgumentException e) {
            throw new POSException.BadRequest("Time must use HH:MM or HH:MM:SS format.");
        }
    }
}
