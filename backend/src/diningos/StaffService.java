package diningos;

import java.security.SecureRandom;
import java.sql.*;
import java.util.*;

final class StaffService {
    private static final Set<String> ALLOWED_STAFF_ROLES = Set.of("restaurant_admin", "cashier", "kitchen_staff");
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final String TEMP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";

    private StaffService() {}

    static Map<String, Object> list(long restaurantId, Map<String, String> query) throws Exception {
        String search = POSValidation.optionalQuery(query, "search");
        String role = POSValidation.allowedQuery(query, "role", ALLOWED_STAFF_ROLES);
        String status = POSValidation.allowedQuery(query, "status", Set.of("active", "inactive", "locked"));

        StringBuilder sql = new StringBuilder("""
            SELECT u.id, u.full_name, u.email, u.phone, u.status, u.must_change_password,
                   u.last_login_at, u.created_at, u.branch_id, r.name AS role_name,
                   b.name AS branch_name
            FROM users u
            JOIN roles r ON r.id = u.role_id
            LEFT JOIN branches b ON b.id = u.branch_id
            WHERE u.restaurant_id = ?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (role != null) {
            sql.append(" AND r.name = ?");
            params.add(role);
        }
        if (status != null) {
            sql.append(" AND u.status = ?");
            params.add(status);
        }
        if (search != null) {
            sql.append(" AND (u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }
        sql.append(" ORDER BY u.id DESC");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> staff = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    staff.add(mapUser(rs));
                }
            }
            return Map.of("staff", staff);
        }
    }

    static Map<String, Object> create(AuthService.UserSession actor, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(actor);
        String fullName = POSValidation.requiredString(body, "fullName", 120);
        String email = POSValidation.requiredString(body, "email", 190).toLowerCase(Locale.ROOT);
        if (!email.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$")) {
            throw new POSException.BadRequest("A valid email address is required.");
        }
        String phone = POSValidation.optionalString(body, "phone", 30);
        String role = POSValidation.requiredString(body, "role", 40);
        if (!ALLOWED_STAFF_ROLES.contains(role)) {
            throw new SecurityException("Role must be restaurant_admin, cashier, or kitchen_staff.");
        }
        Long branchId = HttpUtil.optionalPositiveId(body, "branchId");
        boolean active = HttpUtil.booleanOrDefault(body, "active", true);
        String status = active ? "active" : "inactive";

        char[] tempPass = generateTempPassword();
        String hash;
        try {
            hash = PasswordUtil.hash(tempPass);
        } catch (Exception e) {
            Arrays.fill(tempPass, '\0');
            throw e;
        }
        String tempPassStr = new String(tempPass);
        Arrays.fill(tempPass, '\0');

        return Database.inTransaction(c -> {
            enforceUserPlanLimit(c, restaurantId);
            if (branchId != null) {
                verifyBranch(c, restaurantId, branchId);
            }
            long roleId = findRoleId(c, role);
            long staffId;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO users
                        (restaurant_id, branch_id, role_id, full_name, email, phone, password_hash, must_change_password, status)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                if (branchId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, branchId);
                ps.setLong(3, roleId);
                ps.setString(4, fullName);
                ps.setString(5, email);
                if (phone == null) ps.setNull(6, Types.VARCHAR); else ps.setString(6, phone);
                ps.setString(7, hash);
                ps.setString(8, status);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    if (!keys.next()) throw new SQLException("Staff ID not generated.");
                    staffId = keys.getLong(1);
                }
            }
            AuditService.log(c, restaurantId, branchId, actor.id(), "staff.created", "user", staffId,
                "Staff created (" + role + "): " + email, ip);
            Map<String, Object> record = getById(c, restaurantId, staffId);
            record.put("temporaryPassword", tempPassStr);
            record.put("showTemporaryPasswordOnce", true);
            return record;
        });
    }

    static Map<String, Object> update(AuthService.UserSession actor, long staffId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(actor);
        String fullName = POSValidation.requiredString(body, "fullName", 120);
        String phone = POSValidation.optionalString(body, "phone", 30);
        String role = POSValidation.requiredString(body, "role", 40);
        if (!ALLOWED_STAFF_ROLES.contains(role)) {
            throw new SecurityException("Role must be restaurant_admin, cashier, or kitchen_staff.");
        }
        Long branchId = HttpUtil.optionalPositiveId(body, "branchId");
        String status = body.containsKey("status")
            ? POSValidation.requiredString(body, "status", 20)
            : (HttpUtil.booleanOrDefault(body, "active", true) ? "active" : "inactive");
        if (!Set.of("active", "inactive", "locked").contains(status)) {
            throw new POSException.BadRequest("Status must be active, inactive, or locked.");
        }
        if (staffId == actor.id() && (!"active".equals(status) || !"restaurant_admin".equals(role))) {
            throw new POSException.Conflict("You cannot deactivate or demote your own account.");
        }

        return Database.inTransaction(c -> {
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT id FROM users WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, staffId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Staff member not found.");
                }
            }
            if (branchId != null) {
                verifyBranch(c, restaurantId, branchId);
            }
            long roleId = findRoleId(c, role);
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE users
                    SET full_name=?, phone=?, role_id=?, branch_id=?, status=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                ps.setString(1, fullName);
                if (phone == null) ps.setNull(2, Types.VARCHAR); else ps.setString(2, phone);
                ps.setLong(3, roleId);
                if (branchId == null) ps.setNull(4, Types.BIGINT); else ps.setLong(4, branchId);
                ps.setString(5, status);
                ps.setLong(6, staffId);
                ps.setLong(7, restaurantId);
                ps.executeUpdate();
            }
            if (!"active".equals(status)) {
                try (PreparedStatement revoke = c.prepareStatement(
                        "DELETE FROM user_sessions WHERE user_id=?")) {
                    revoke.setLong(1, staffId);
                    revoke.executeUpdate();
                }
            }
            AuditService.log(c, restaurantId, branchId, actor.id(), "staff.updated", "user", staffId,
                "Staff updated (" + role + ", " + status + ")", ip);
            return getById(c, restaurantId, staffId);
        });
    }

    static void deactivate(AuthService.UserSession actor, long staffId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(actor);
        if (staffId == actor.id()) {
            throw new POSException.Conflict("You cannot deactivate your own account.");
        }
        Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE users SET status='inactive' WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, staffId);
                ps.setLong(2, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Staff member not found.");
            }
            try (PreparedStatement revoke = c.prepareStatement(
                    "DELETE FROM user_sessions WHERE user_id=?")) {
                revoke.setLong(1, staffId);
                revoke.executeUpdate();
            }
            AuditService.log(c, restaurantId, actor.activeBranchId(), actor.id(),
                "staff.deactivated", "user", staffId, "Staff deactivated", ip);
            return null;
        });
    }

    static Map<String, Object> resetCredentials(AuthService.UserSession actor, long staffId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(actor);
        char[] tempPass = generateTempPassword();
        String hash;
        try {
            hash = PasswordUtil.hash(tempPass);
        } catch (Exception e) {
            Arrays.fill(tempPass, '\0');
            throw e;
        }
        String tempPassStr = new String(tempPass);
        Arrays.fill(tempPass, '\0');

        return Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE users SET password_hash=?, must_change_password=1 WHERE id=? AND restaurant_id=?")) {
                ps.setString(1, hash);
                ps.setLong(2, staffId);
                ps.setLong(3, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Staff member not found.");
            }
            try (PreparedStatement revoke = c.prepareStatement("DELETE FROM user_sessions WHERE user_id=?")) {
                revoke.setLong(1, staffId);
                revoke.executeUpdate();
            }
            AuditService.log(c, restaurantId, actor.activeBranchId(), actor.id(),
                "staff.password_reset", "user", staffId, "Temporary password reset by admin", ip);
            return Map.of(
                "staffId", staffId,
                "temporaryPassword", tempPassStr,
                "showTemporaryPasswordOnce", true
            );
        });
    }

    private static void enforceUserPlanLimit(Connection c, long restaurantId) throws SQLException {
        String sql = """
            SELECT p.max_users,
                   (SELECT COUNT(*) FROM users u WHERE u.restaurant_id=? AND u.status='active') AS current_count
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
                    int max = rs.getInt("max_users");
                    int current = rs.getInt("current_count");
                    if (max > 0 && current >= max) {
                        throw new POSException.Conflict("Current subscription plan allows at most " + max + " active users.");
                    }
                }
            }
        }
    }

    private static void verifyBranch(Connection c, long restaurantId, long branchId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1")) {
            ps.setLong(1, branchId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Branch not found.");
            }
        }
    }

    private static long findRoleId(Connection c, String roleName) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT id FROM roles WHERE name=?")) {
            ps.setString(1, roleName);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new SQLException("Role missing: " + roleName);
                return rs.getLong(1);
            }
        }
    }

    private static Map<String, Object> getById(Connection c, long restaurantId, long staffId) throws SQLException {
        String sql = """
            SELECT u.id, u.full_name, u.email, u.phone, u.status, u.must_change_password,
                   u.last_login_at, u.created_at, u.branch_id, r.name AS role_name,
                   b.name AS branch_name
            FROM users u
            JOIN roles r ON r.id = u.role_id
            LEFT JOIN branches b ON b.id = u.branch_id
            WHERE u.id=? AND u.restaurant_id=?
            """;
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, staffId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Staff member not found.");
                return mapUser(rs);
            }
        }
    }

    private static Map<String, Object> mapUser(ResultSet rs) throws SQLException {
        Map<String, Object> u = new LinkedHashMap<>();
        u.put("id", rs.getLong("id"));
        u.put("fullName", rs.getString("full_name"));
        u.put("name", rs.getString("full_name"));
        u.put("email", rs.getString("email"));
        u.put("phone", rs.getString("phone"));
        u.put("role", rs.getString("role_name"));
        u.put("branchId", rs.getObject("branch_id", Long.class));
        u.put("branchName", rs.getString("branch_name"));
        String status = rs.getString("status");
        u.put("status", status);
        u.put("active", "active".equals(status));
        u.put("mustChangePassword", rs.getBoolean("must_change_password"));
        u.put("lastLoginAt", rs.getTimestamp("last_login_at") != null ? rs.getTimestamp("last_login_at").toString() : null);
        u.put("createdAt", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
        return u;
    }

    private static char[] generateTempPassword() {
        char[] pw = new char[16];
        for (int i = 0; i < pw.length; i++) pw[i] = TEMP_ALPHABET.charAt(RANDOM.nextInt(TEMP_ALPHABET.length()));
        return pw;
    }
}
