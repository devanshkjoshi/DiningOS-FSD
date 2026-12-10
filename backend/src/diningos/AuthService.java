package diningos;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.sql.*;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;

final class AuthService {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int DEFAULT_SESSION_MINUTES = 1440;
    private static final AppConfig CONFIG = AppConfig.current();
    private static final LoginRateLimiter LOGIN_RATE_LIMITER = new LoginRateLimiter(
        CONFIG.loginMaxFailures(),
        Duration.ofMinutes(CONFIG.loginWindowMinutes()),
        Duration.ofMinutes(CONFIG.loginLockMinutes()),
        Duration.ofMinutes(CONFIG.loginMaxLockMinutes()),
        java.time.Clock.systemUTC()
    );
    private static final LoginRateLimiter RECOVERY_RATE_LIMITER = new LoginRateLimiter(
        5,
        Duration.ofMinutes(15),
        Duration.ofMinutes(15),
        Duration.ofMinutes(60),
        java.time.Clock.systemUTC()
    );

    static Map<String, String> parseForm(String body) {
        Map<String, String> values = new HashMap<>();
        if (body == null || body.isBlank()) return values;
        for (String pair : body.split("&")) {
            String[] p = pair.split("=", 2);
            values.put(URLDecoder.decode(p[0], StandardCharsets.UTF_8),
                p.length > 1 ? URLDecoder.decode(p[1], StandardCharsets.UTF_8) : "");
        }
        return values;
    }

    static String login(String email, char[] password, String address) throws Exception {
        String normalizedEmail = email.trim().toLowerCase(Locale.ROOT);
        if (LOGIN_RATE_LIMITER.isBlocked(normalizedEmail, address)) return null;

        String sql = """
            SELECT u.id, u.restaurant_id, u.branch_id, u.password_hash, u.status,
                   r.status AS restaurant_status
            FROM users u
            LEFT JOIN restaurants r ON r.id = u.restaurant_id
            WHERE u.email = ?
            LIMIT 1
            """;
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(sql)) {
            statement.setString(1, normalizedEmail);
            long userId;
            Long restaurantId;
            Long assignedBranchId;
            String passwordHash;
            String status;
            String restaurantStatus;
            try (ResultSet result = statement.executeQuery()) {
                if (!result.next()) {
                    LOGIN_RATE_LIMITER.recordFailure(normalizedEmail, address);
                    AuditService.log(connection, null, null, null, "auth.login_failed", "user", null,
                        "Unknown email login attempt", address);
                    return null;
                }
                userId = result.getLong("id");
                restaurantId = result.getObject("restaurant_id", Long.class);
                assignedBranchId = result.getObject("branch_id", Long.class);
                passwordHash = result.getString("password_hash");
                status = result.getString("status");
                restaurantStatus = result.getString("restaurant_status");
            }

            if (!"active".equals(status) || (restaurantId != null && !"active".equals(restaurantStatus))) {
                LOGIN_RATE_LIMITER.recordFailure(normalizedEmail, address);
                AuditService.log(connection, restaurantId, assignedBranchId, userId,
                    "auth.login_blocked", "user", userId,
                    "Inactive user or suspended restaurant", address);
                return null;
            }

            boolean passwordMatches;
            try {
                passwordMatches = PasswordUtil.verify(password, passwordHash);
            } catch (IllegalArgumentException e) {
                passwordMatches = false;
            }
            if (!passwordMatches) {
                LOGIN_RATE_LIMITER.recordFailure(normalizedEmail, address);
                AuditService.log(connection, restaurantId, assignedBranchId, userId,
                    "auth.login_failed", "user", userId, "Invalid credentials", address);
                return null;
            }

            Long activeBranchId = resolveInitialBranch(connection, restaurantId, assignedBranchId);
            if (assignedBranchId != null && activeBranchId == null) {
                LOGIN_RATE_LIMITER.recordFailure(normalizedEmail, address);
                AuditService.log(connection, restaurantId, assignedBranchId, userId,
                    "auth.login_blocked", "user", userId,
                    "Assigned branch is inactive", address);
                return null;
            }
            int sessionMinutes = resolveSessionDurationMinutes(connection);
            String token = generateToken();

            connection.setAutoCommit(false);
            try {
                try (PreparedStatement update = connection.prepareStatement(
                        "UPDATE users SET last_login_at=NOW() WHERE id=?")) {
                    update.setLong(1, userId);
                    update.executeUpdate();
                }
                try (PreparedStatement insert = connection.prepareStatement(
                        "INSERT INTO user_sessions(user_id,active_branch_id,token_hash,expires_at) VALUES(?,?,?,?)")) {
                    insert.setLong(1, userId);
                    if (activeBranchId == null) insert.setNull(2, Types.BIGINT);
                    else insert.setLong(2, activeBranchId);
                    insert.setString(3, sha256(token));
                    insert.setTimestamp(4, Timestamp.from(Instant.now().plus(sessionMinutes, ChronoUnit.MINUTES)));
                    insert.executeUpdate();
                }
                AuditService.log(connection, restaurantId, activeBranchId, userId,
                    "auth.login_success", "user", userId, "User signed in", address);
                connection.commit();
            } catch (Exception e) {
                connection.rollback();
                throw e;
            } finally {
                connection.setAutoCommit(true);
            }
            LOGIN_RATE_LIMITER.recordSuccess(normalizedEmail, address);
            return token;
        }
    }

    private static Long resolveInitialBranch(Connection c, Long restaurantId, Long assignedBranchId) throws SQLException {
        if (restaurantId == null) return null;
        if (assignedBranchId != null) {
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1")) {
                ps.setLong(1, assignedBranchId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    return rs.next() ? rs.getLong(1) : null;
                }
            }
        }
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT id FROM branches WHERE restaurant_id=? AND is_active=1 ORDER BY is_default DESC, id ASC LIMIT 1")) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getLong(1) : null;
            }
        }
    }

    private static int resolveSessionDurationMinutes(Connection c) {
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT settings_json FROM platform_settings WHERE setting_group='system'")) {
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    Object parsed = POSJson.parse(rs.getString(1));
                    if (parsed instanceof Map<?, ?> map) {
                        Object raw = map.get("sessionDurationMinutes");
                        if (raw == null) raw = map.get("superAdminSessionMinutes");
                        if (raw instanceof java.math.BigDecimal bd) {
                            int val = bd.intValue();
                            if (val >= 15 && val <= 43200) return val;
                        }
                    }
                }
            }
        } catch (Exception ignored) {}
        return DEFAULT_SESSION_MINUTES;
    }

    static UserSession authenticate(String token) throws Exception {
        if (token == null || token.isBlank()) return null;
        String sql = """
            SELECT u.id, u.restaurant_id, u.branch_id, s.active_branch_id,
                   u.full_name, u.email, r.name AS role_name, u.must_change_password,
                   rest.status AS restaurant_status
            FROM user_sessions s
            JOIN users u ON u.id = s.user_id
            JOIN roles r ON r.id = u.role_id
            LEFT JOIN restaurants rest ON rest.id = u.restaurant_id
            WHERE s.token_hash = ?
              AND s.expires_at > NOW()
              AND u.status = 'active'
            LIMIT 1
            """;
        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            String tokenHash = sha256(token);
            ps.setString(1, tokenHash);
            UserSession user;
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                Long restaurantId = rs.getObject("restaurant_id", Long.class);
                String restStatus = rs.getString("restaurant_status");
                if (restaurantId != null && !"active".equals(restStatus)) {
                    return null;
                }
                Long assignedBranchId = rs.getObject("branch_id", Long.class);
                Long activeBranchId = rs.getObject("active_branch_id", Long.class);
                if (assignedBranchId != null) {
                    activeBranchId = resolveInitialBranch(c, restaurantId, assignedBranchId);
                    if (activeBranchId == null) return null;
                } else if (activeBranchId == null && restaurantId != null) {
                    activeBranchId = resolveInitialBranch(c, restaurantId, null);
                }
                user = new UserSession(
                    rs.getLong("id"),
                    restaurantId,
                    assignedBranchId,
                    activeBranchId,
                    rs.getString("full_name"),
                    rs.getString("email"),
                    rs.getString("role_name"),
                    rs.getBoolean("must_change_password")
                );
            }
            try (PreparedStatement update = c.prepareStatement(
                "UPDATE user_sessions SET last_seen_at=NOW() "
                    + "WHERE token_hash=? AND (last_seen_at IS NULL "
                    + "OR last_seen_at < NOW() - INTERVAL 1 MINUTE)"
            )) {
                update.setString(1, tokenHash);
                update.executeUpdate();
            }
            return user;
        }
    }

    static void switchBranch(UserSession user, String token, long branchId) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        if (user.assignedBranchId() != null && !user.assignedBranchId().equals(branchId)) {
            throw new Authorization.AuthorizationException(
                403, "BRANCH_FORBIDDEN", "Staff account is restricted to its assigned branch.");
        }
        try (Connection c = Database.getConnection()) {
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1")) {
                check.setLong(1, branchId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Active branch not found.");
                }
            }
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE user_sessions SET active_branch_id=? WHERE token_hash=? AND user_id=?")) {
                ps.setLong(1, branchId);
                ps.setString(2, sha256(token));
                ps.setLong(3, user.id());
                ps.executeUpdate();
            }
        }
    }

    static void changePassword(long userId, String currentToken, char[] current, char[] next, String ip)
            throws Exception {
        if (next == null || next.length < 12) {
            throw new IllegalArgumentException("New password must contain at least 12 characters.");
        }
        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                String oldHash;
                Long restaurantId;
                try (PreparedStatement ps = c.prepareStatement(
                        "SELECT restaurant_id, password_hash FROM users WHERE id=? AND status='active' FOR UPDATE")) {
                    ps.setLong(1, userId);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (!rs.next()) throw new SecurityException("User account not found.");
                        restaurantId = rs.getObject("restaurant_id", Long.class);
                        oldHash = rs.getString("password_hash");
                    }
                }
                if (!PasswordUtil.verify(current, oldHash)) {
                    throw new SecurityException("Current password is incorrect.");
                }
                try (PreparedStatement ps = c.prepareStatement(
                        "UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?")) {
                    ps.setString(1, PasswordUtil.hash(next));
                    ps.setLong(2, userId);
                    ps.executeUpdate();
                }
                // Invalidate all other active sessions for this user while keeping the current session alive
                if (currentToken != null && !currentToken.isBlank()) {
                    try (PreparedStatement revoke = c.prepareStatement(
                            "DELETE FROM user_sessions WHERE user_id=? AND token_hash<>?")) {
                        revoke.setLong(1, userId);
                        revoke.setString(2, sha256(currentToken));
                        revoke.executeUpdate();
                    }
                }
                AuditService.log(c, restaurantId, null, userId,
                    "auth.password_changed", "user", userId, "Password changed and other sessions revoked", ip);
                c.commit();
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }
        }
    }

    static Map<String, Object> requestPasswordReset(String email, String ip) throws Exception {
        String normalized = email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
        if (normalized.isBlank() || normalized.length() > 190 || !normalized.contains("@")) {
            throw new IllegalArgumentException("A valid email address is required.");
        }
        String rateKey = "forgot:" + normalized;
        if (RECOVERY_RATE_LIMITER.isBlocked(rateKey, ip)) {
            throw new Authorization.AuthorizationException(
                429, "RATE_LIMITED", "Too many password reset requests. Please try again later.");
        }
        RECOVERY_RATE_LIMITER.recordFailure(rateKey, ip);

        DeliveryProviders.EmailProvider emailProvider = DeliveryProviders.email();
        boolean emailConfigured = emailProvider.isConfigured();
        boolean devEcho = CONFIG.devResetTokenEcho();
        if (!emailConfigured && !devEcho) {
            throw new POSException.ServiceUnavailable(
                "EMAIL_PROVIDER_UNCONFIGURED",
                "Password recovery email delivery is not configured on this server. Contact your administrator."
            );
        }

        String token = null;
        try (Connection c = Database.getConnection()) {
            Long userId = null;
            Long restaurantId = null;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT u.id, u.restaurant_id
                    FROM users u
                    LEFT JOIN restaurants r ON r.id = u.restaurant_id
                    WHERE u.email=? AND u.status='active' AND (u.restaurant_id IS NULL OR r.status='active')
                    LIMIT 1
                    """)) {
                ps.setString(1, normalized);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        userId = rs.getLong("id");
                        restaurantId = rs.getObject("restaurant_id", Long.class);
                    }
                }
            }
            if (userId == null) {
                // Do not reveal whether the email exists
                return Map.of("emailConfigured", emailConfigured);
            }
            token = generateToken();
            c.setAutoCommit(false);
            try {
                try (PreparedStatement invalidate = c.prepareStatement(
                        "UPDATE password_reset_tokens SET used_at=NOW() WHERE user_id=? AND used_at IS NULL")) {
                    invalidate.setLong(1, userId);
                    invalidate.executeUpdate();
                }
                try (PreparedStatement insert = c.prepareStatement(
                        "INSERT INTO password_reset_tokens(user_id, token_hash, expires_at) VALUES(?,?,?)")) {
                    insert.setLong(1, userId);
                    insert.setString(2, sha256(token));
                    insert.setTimestamp(3, Timestamp.from(Instant.now().plus(CONFIG.resetTokenMinutes(), ChronoUnit.MINUTES)));
                    insert.executeUpdate();
                }
                AuditService.log(c, restaurantId, null, userId,
                    "auth.password_reset_requested", "user", userId, "Password reset token issued", ip);
                c.commit();
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }
        }

        if (emailConfigured) {
            String base = CONFIG.publicAppUrl();
            String resetLink = (base.isBlank() ? "" : base)
                + "/forgot-password.html?token="
                + java.net.URLEncoder.encode(token, StandardCharsets.UTF_8);
            emailProvider.sendPasswordReset(normalized, resetLink, CONFIG.resetTokenMinutes());
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("emailConfigured", emailConfigured);
        if (devEcho) {
            out.put("devResetToken", token);
        }
        return out;
    }

    static void confirmPasswordReset(String token, char[] newPassword, String ip) throws Exception {
        if (RECOVERY_RATE_LIMITER.isBlocked("reset", ip)) {
            throw new Authorization.AuthorizationException(
                429, "RATE_LIMITED", "Too many password reset attempts. Please try again later.");
        }
        if (token == null || token.isBlank()) {
            RECOVERY_RATE_LIMITER.recordFailure("reset", ip);
            throw new IllegalArgumentException("Reset token is required.");
        }
        if (newPassword == null || newPassword.length < 12) {
            throw new IllegalArgumentException("New password must contain at least 12 characters.");
        }
        String tokenHash = sha256(token.trim());
        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                long tokenId;
                long userId;
                Long restaurantId;
                try (PreparedStatement ps = c.prepareStatement("""
                        SELECT t.id, t.user_id, u.restaurant_id
                        FROM password_reset_tokens t
                        JOIN users u ON u.id = t.user_id
                        LEFT JOIN restaurants r ON r.id = u.restaurant_id
                        WHERE t.token_hash=? AND t.used_at IS NULL AND t.expires_at > NOW()
                          AND u.status='active' AND (u.restaurant_id IS NULL OR r.status='active')
                        FOR UPDATE
                        """)) {
                    ps.setString(1, tokenHash);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (!rs.next()) {
                            RECOVERY_RATE_LIMITER.recordFailure("reset", ip);
                            throw new SecurityException("Reset token is invalid or expired.");
                        }
                        tokenId = rs.getLong("id");
                        userId = rs.getLong("user_id");
                        restaurantId = rs.getObject("restaurant_id", Long.class);
                    }
                }
                try (PreparedStatement upd = c.prepareStatement(
                        "UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?")) {
                    upd.setString(1, PasswordUtil.hash(newPassword));
                    upd.setLong(2, userId);
                    upd.executeUpdate();
                }
                try (PreparedStatement mark = c.prepareStatement(
                        "UPDATE password_reset_tokens SET used_at=NOW() WHERE user_id=? AND used_at IS NULL")) {
                    mark.setLong(1, userId);
                    mark.executeUpdate();
                }
                try (PreparedStatement revoke = c.prepareStatement(
                        "DELETE FROM user_sessions WHERE user_id=?")) {
                    revoke.setLong(1, userId);
                    revoke.executeUpdate();
                }
                AuditService.log(c, restaurantId, null, userId,
                    "auth.password_reset_completed", "user", userId, "Password reset completed", ip);
                c.commit();
                RECOVERY_RATE_LIMITER.recordSuccess("reset", ip);
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }
        }
    }

    static void logout(String token, String ip) throws Exception {
        if (token == null || token.isBlank()) return;
        String hash = sha256(token);
        try (Connection c = Database.getConnection()) {
            Long userId = null;
            Long restaurantId = null;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT s.user_id, u.restaurant_id FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?")) {
                ps.setString(1, hash);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        userId = rs.getLong("user_id");
                        restaurantId = rs.getObject("restaurant_id", Long.class);
                    }
                }
            }
            try (PreparedStatement ps = c.prepareStatement("DELETE FROM user_sessions WHERE token_hash=?")) {
                ps.setString(1, hash);
                ps.executeUpdate();
            }
            if (userId != null) {
                AuditService.log(c, restaurantId, null, userId, "auth.logout", "user", userId, "User signed out", ip);
            }
        }
    }

    static void logoutAll(long userId, Long restaurantId, String ip) throws Exception {
        try (Connection c = Database.getConnection()) {
            try (PreparedStatement ps = c.prepareStatement("DELETE FROM user_sessions WHERE user_id=?")) {
                ps.setLong(1, userId);
                ps.executeUpdate();
            }
            AuditService.log(c, restaurantId, null, userId, "auth.logout_all", "user", userId,
                "All sessions revoked", ip);
        }
    }

    static List<String> permissions(long userId) throws Exception {
        List<String> result = new ArrayList<>();
        String sql = "SELECT p.permission_key FROM users u JOIN role_permissions rp ON rp.role_id=u.role_id "
            + "JOIN permissions p ON p.id=rp.permission_id WHERE u.id=? ORDER BY p.permission_key";
        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, userId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) result.add(rs.getString(1));
            }
        }
        return result;
    }

    static boolean hasPermission(long userId, String permission) throws Exception {
        try (Connection c = Database.getConnection();
             PreparedStatement ps = c.prepareStatement("""
                 SELECT 1
                 FROM users u
                 JOIN role_permissions rp ON rp.role_id=u.role_id
                 JOIN permissions p ON p.id=rp.permission_id
                 WHERE u.id=? AND u.status='active' AND p.permission_key=?
                 LIMIT 1
                 """)) {
            ps.setLong(1, userId);
            ps.setString(2, permission);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    static String cookieToken(com.sun.net.httpserver.HttpExchange x) {
        List<String> cookies = x.getRequestHeaders().get("Cookie");
        if (cookies == null) return null;
        for (String h : cookies) {
            for (String item : h.split(";")) {
                String[] p = item.trim().split("=", 2);
                if (p.length == 2 && "DININGOS_SESSION".equals(p[0])) return p[1];
            }
        }
        return null;
    }

    static String generateToken() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        Arrays.fill(bytes, (byte) 0);
        return token;
    }

    static String sha256(String value) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
    }

    record UserSession(
        long id,
        Long restaurantId,
        Long assignedBranchId,
        Long activeBranchId,
        String name,
        String email,
        String role,
        boolean mustChangePassword
    ) {}
}
