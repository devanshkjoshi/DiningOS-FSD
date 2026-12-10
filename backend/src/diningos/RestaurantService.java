package diningos;

import java.security.SecureRandom;
import java.sql.*;
import java.text.Normalizer;
import java.time.LocalDate;
import java.util.*;

final class RestaurantService {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final String ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    private RestaurantService() {}

    static CreatedRestaurant create(String restaurantName, String restaurantEmail, String phone,
            String address, String taxNumber, String currencyCode, String adminName,
            String adminEmail, String adminPhone) throws Exception {
        return create(restaurantName, restaurantEmail, phone, address, taxNumber, currencyCode,
            adminName, adminEmail, adminPhone, null, null, null);
    }

    static CreatedRestaurant create(String restaurantName, String restaurantEmail, String phone,
            String address, String taxNumber, String currencyCode, String adminName,
            String adminEmail, String adminPhone, String planName, Long actorId, String ip) throws Exception {
        validate(restaurantName, restaurantEmail, phone, address, currencyCode, adminName, adminEmail);
        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                CreatedRestaurant created = createInTx(
                    c, restaurantName, restaurantEmail, phone, address, taxNumber,
                    currencyCode, adminName, adminEmail, adminPhone, planName, actorId, ip);
                c.commit();
                return created;
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }
        }
    }

    static CreatedRestaurant createInTx(Connection c, String restaurantName, String restaurantEmail, String phone,
            String address, String taxNumber, String currencyCode, String adminName,
            String adminEmail, String adminPhone, String planName, Long actorId, String ip) throws Exception {
        validate(restaurantName, restaurantEmail, phone, address, currencyCode, adminName, adminEmail);
        char[] temporaryPassword = generateTemporaryPassword();
        String passwordHash;
        try {
            passwordHash = PasswordUtil.hash(temporaryPassword);
        } catch (Exception e) {
            Arrays.fill(temporaryPassword, '\0');
            throw e;
        }

        String oneTimePassword;
        long restaurantId;
        long adminId;
        String slug = slugify(restaurantName) + "-" + randomDigits(6);
        try {
            try (PreparedStatement role = c.prepareStatement(
                    "SELECT id FROM roles WHERE id=2 AND name='restaurant_admin'");
                 ResultSet rs = role.executeQuery()) {
                if (!rs.next()) throw new SQLException("Expected restaurant_admin role with id=2 was not found.");
            }

            Map<String, Object> generalCfg = SuperAdminService.readSettingsGroup(c, "general");
            Map<String, Object> systemCfg = SuperAdminService.readSettingsGroup(c, "system");
            String defaultTz = generalCfg.get("defaultTimezone") instanceof String s && !s.isBlank()
                ? s.trim() : "Asia/Kolkata";
            boolean defaultQrOtp = !(systemCfg.get("requireQrOtpDefault") instanceof Boolean b) || b;

            String restaurantSql = "INSERT INTO restaurants"
                + "(name,slug,email,phone,address,tax_number,currency_code,status)"
                + " VALUES(?,?,?,?,?,?,?,'active')";
            try (PreparedStatement ps = c.prepareStatement(restaurantSql, Statement.RETURN_GENERATED_KEYS)) {
                ps.setString(1, restaurantName.trim());
                ps.setString(2, slug);
                setNullable(ps, 3, restaurantEmail);
                setNullable(ps, 4, phone);
                setNullable(ps, 5, address);
                setNullable(ps, 6, taxNumber);
                ps.setString(7, currencyCode.trim().toUpperCase(Locale.ROOT));
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    if (!keys.next()) throw new SQLException("Could not retrieve restaurant ID.");
                    restaurantId = keys.getLong(1);
                }
            }

            // Create default Main Branch atomically
            long mainBranchId;
            try (PreparedStatement bps = c.prepareStatement("""
                    INSERT INTO branches (restaurant_id, name, code, email, phone, address, timezone, is_default, is_active)
                    VALUES (?, 'Main Branch', 'MAIN', ?, ?, ?, ?, 1, 1)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                bps.setLong(1, restaurantId);
                setNullable(bps, 2, restaurantEmail);
                setNullable(bps, 3, phone);
                setNullable(bps, 4, address);
                bps.setString(5, defaultTz);
                bps.executeUpdate();
                try (ResultSet keys = bps.getGeneratedKeys()) {
                    keys.next();
                    mainBranchId = keys.getLong(1);
                }
            }

            String userSql = "INSERT INTO users"
                + "(restaurant_id,branch_id,role_id,full_name,email,phone,password_hash,must_change_password,status)"
                + " VALUES(?,?,2,?,?,?,?,1,'active')";
            try (PreparedStatement ps = c.prepareStatement(userSql, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setLong(2, mainBranchId);
                ps.setString(3, adminName.trim());
                ps.setString(4, adminEmail.trim().toLowerCase(Locale.ROOT));
                setNullable(ps, 5, adminPhone);
                ps.setString(6, passwordHash);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    if (!keys.next()) throw new SQLException("Could not retrieve administrator ID.");
                    adminId = keys.getLong(1);
                }
            }

            try (PreparedStatement ps = c.prepareStatement(
                    "INSERT INTO restaurant_settings"
                    + "(restaurant_id,timezone,tax_rate,service_charge_rate,address,invoice_prefix,require_qr_otp)"
                    + " VALUES(?,?,0.0000,0.0000,?,'INV',?)")) {
                ps.setLong(1, restaurantId);
                ps.setString(2, defaultTz);
                setNullable(ps, 3, address);
                ps.setBoolean(4, defaultQrOtp);
                ps.executeUpdate();
            }

            assignInitialSubscription(c, restaurantId, planName, generalCfg);

            AuditService.log(c, restaurantId, mainBranchId, actorId,
                "restaurant.provisioned", "restaurant", restaurantId,
                "Provisioned restaurant " + restaurantName.trim() + " (" + slug + ")", ip);
            oneTimePassword = new String(temporaryPassword);
        } finally {
            Arrays.fill(temporaryPassword, '\0');
        }

        return new CreatedRestaurant(restaurantId, adminId, slug, oneTimePassword);
    }

    private static void assignInitialSubscription(
        Connection c, long restaurantId, String requestedPlan, Map<String, Object> generalCfg
    ) {
        String target = (requestedPlan == null || requestedPlan.isBlank()) ? "Trial" : requestedPlan.trim();
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT id, price, duration_days, billing_cycle FROM subscription_plans WHERE LOWER(name)=LOWER(?) OR LOWER(code)=LOWER(?) LIMIT 1")) {
            ps.setString(1, target);
            ps.setString(2, target);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    long planId = rs.getLong("id");
                    int days = Math.max(1, rs.getInt("duration_days"));
                    String cycle = rs.getString("billing_cycle");
                    if ("trial".equals(cycle) && generalCfg != null && generalCfg.get("defaultTrialDays") instanceof java.math.BigDecimal bd) {
                        int cfgDays = bd.intValue();
                        if (cfgDays >= 1 && cfgDays <= 365) days = cfgDays;
                    }
                    String subStatus = "trial".equals(cycle) ? "trial" : "active";
                    LocalDate start = LocalDate.now();
                    try (PreparedStatement ins = c.prepareStatement("""
                            INSERT INTO restaurant_subscriptions
                                (restaurant_id, plan_id, status, starts_at, renews_at, amount, auto_renew)
                            VALUES (?, ?, ?, ?, ?, ?, 1)
                            """)) {
                        ins.setLong(1, restaurantId);
                        ins.setLong(2, planId);
                        ins.setString(3, subStatus);
                        ins.setDate(4, java.sql.Date.valueOf(start));
                        ins.setDate(5, java.sql.Date.valueOf(start.plusDays(days)));
                        ins.setBigDecimal(6, rs.getBigDecimal("price"));
                        ins.executeUpdate();
                    }
                }
            }
        } catch (SQLException ignored) {
            // Keeps provisioning compatible if V2 subscription tables aren't present yet
        }
    }

    static String listJson() throws Exception {
        StringBuilder out = new StringBuilder("{\"success\":true,\"restaurants\":[");
        String sql = "SELECT r.id,r.name,r.slug,r.email,r.phone,r.address,r.tax_number,r.currency_code,r.status,r.created_at,"
                + "(SELECT COUNT(*) FROM users u WHERE u.restaurant_id=r.id) AS user_count,"
                + "(SELECT COUNT(*) FROM branches b WHERE b.restaurant_id=r.id AND b.is_active=1) AS branch_count,"
                + "(SELECT sp.name FROM restaurant_subscriptions rs JOIN subscription_plans sp ON sp.id=rs.plan_id WHERE rs.restaurant_id=r.id ORDER BY rs.id DESC LIMIT 1) AS plan_name,"
                + "(SELECT COALESCE(rs.amount,0) FROM restaurant_subscriptions rs WHERE rs.restaurant_id=r.id ORDER BY rs.id DESC LIMIT 1) AS sub_amount "
                + "FROM restaurants r ORDER BY r.id DESC";
        try (Connection c = Database.getConnection();
             PreparedStatement ps = c.prepareStatement(sql);
             ResultSet rs = ps.executeQuery()) {
            boolean first = true;
            while (rs.next()) {
                if (!first) out.append(',');
                first = false;
                out.append("{\"id\":").append(rs.getLong("id"))
                    .append(",\"name\":\"").append(ApiResponse.escape(rs.getString("name"))).append("\"")
                    .append(",\"slug\":\"").append(ApiResponse.escape(rs.getString("slug"))).append("\"")
                    .append(",\"email\":\"").append(ApiResponse.escape(rs.getString("email"))).append("\"")
                    .append(",\"phone\":\"").append(ApiResponse.escape(rs.getString("phone"))).append("\"")
                    .append(",\"address\":\"").append(ApiResponse.escape(rs.getString("address"))).append("\"")
                    .append(",\"taxNumber\":\"").append(ApiResponse.escape(rs.getString("tax_number"))).append("\"")
                    .append(",\"currencyCode\":\"").append(ApiResponse.escape(rs.getString("currency_code"))).append("\"")
                    .append(",\"status\":\"").append(ApiResponse.escape(rs.getString("status"))).append("\"")
                    .append(",\"userCount\":").append(rs.getInt("user_count"))
                    .append(",\"branchCount\":").append(rs.getInt("branch_count"))
                    .append(",\"plan\":\"").append(ApiResponse.escape(rs.getString("plan_name") == null ? "Unassigned" : rs.getString("plan_name"))).append("\"")
                    .append(",\"mrr\":").append(rs.getBigDecimal("sub_amount") == null ? "0" : rs.getBigDecimal("sub_amount").toPlainString())
                    .append(",\"createdAt\":\"").append(ApiResponse.escape(String.valueOf(rs.getTimestamp("created_at")))).append("\"}");
            }
        }
        return out.append("]}").toString();
    }

    static Map<String, Object> detail(long restaurantId) throws Exception {
        try (Connection c = Database.getConnection()) {
            return detailInTx(c, restaurantId);
        }
    }

    static Map<String, Object> detailInTx(Connection c, long restaurantId) throws Exception {
            Map<String, Object> rest;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT id, name, slug, email, phone, address, tax_number, currency_code, status, created_at, updated_at FROM restaurants WHERE id=?")) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Restaurant not found.");
                    rest = new LinkedHashMap<>();
                    rest.put("id", rs.getLong("id"));
                    rest.put("name", rs.getString("name"));
                    rest.put("slug", rs.getString("slug"));
                    rest.put("email", rs.getString("email"));
                    rest.put("phone", rs.getString("phone"));
                    rest.put("address", rs.getString("address"));
                    rest.put("taxNumber", rs.getString("tax_number"));
                    rest.put("currencyCode", rs.getString("currency_code"));
                    rest.put("status", rs.getString("status"));
                    rest.put("createdAt", String.valueOf(rs.getTimestamp("created_at")));
                    rest.put("updatedAt", String.valueOf(rs.getTimestamp("updated_at")));
                }
            }
            List<Map<String, Object>> users = new ArrayList<>();
            try (PreparedStatement ups = c.prepareStatement("""
                    SELECT u.id, u.full_name, u.email, u.phone, u.status, r.name AS role_name, u.last_login_at
                    FROM users u JOIN roles r ON r.id=u.role_id WHERE u.restaurant_id=? ORDER BY u.id ASC
                    """)) {
                ups.setLong(1, restaurantId);
                try (ResultSet rs = ups.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> u = new LinkedHashMap<>();
                        u.put("id", rs.getLong("id"));
                        u.put("name", rs.getString("full_name"));
                        u.put("email", rs.getString("email"));
                        u.put("phone", rs.getString("phone"));
                        u.put("role", rs.getString("role_name"));
                        u.put("status", rs.getString("status"));
                        u.put("lastLoginAt", rs.getTimestamp("last_login_at") != null ? rs.getTimestamp("last_login_at").toString() : null);
                        users.add(u);
                    }
                }
            }
            rest.put("users", users);
            return rest;
    }

    static Map<String, Object> updateRestaurant(AuthService.UserSession actor, long restaurantId, Map<String, Object> body, String ip)
            throws Exception {
        return Database.inTransaction(c -> {
            String curName, curEmail, curPhone, curAddress, curTax, curCurr, curStatus;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT name, email, phone, address, tax_number, currency_code, status FROM restaurants WHERE id=? FOR UPDATE")) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Restaurant not found.");
                    curName = rs.getString("name");
                    curEmail = rs.getString("email");
                    curPhone = rs.getString("phone");
                    curAddress = rs.getString("address");
                    curTax = rs.getString("tax_number");
                    curCurr = rs.getString("currency_code");
                    curStatus = rs.getString("status");
                }
            }
            String name = body.containsKey("name") ? POSValidation.requiredString(body, "name", 150) : curName;
            String email = body.containsKey("email") ? POSValidation.optionalString(body, "email", 190) : curEmail;
            String phone = body.containsKey("phone") ? POSValidation.optionalString(body, "phone", 30) : curPhone;
            String address = body.containsKey("address") ? POSValidation.optionalString(body, "address", 6000) : curAddress;
            String tax = body.containsKey("taxNumber") ? POSValidation.optionalString(body, "taxNumber", 60) : curTax;
            String currency = body.containsKey("currencyCode") ? POSValidation.requiredString(body, "currencyCode", 3).toUpperCase(Locale.ROOT) : curCurr;
            String status = body.containsKey("status") ? POSValidation.requiredString(body, "status", 20) : curStatus;
            if (!Set.of("active", "inactive", "suspended").contains(status)) {
                throw new POSException.BadRequest("Status must be active, inactive, or suspended.");
            }
            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE restaurants SET name=?, email=?, phone=?, address=?, tax_number=?, currency_code=?, status=?
                    WHERE id=?
                    """)) {
                upd.setString(1, name);
                setNullable(upd, 2, email);
                setNullable(upd, 3, phone);
                setNullable(upd, 4, address);
                setNullable(upd, 5, tax);
                upd.setString(6, currency);
                upd.setString(7, status);
                upd.setLong(8, restaurantId);
                upd.executeUpdate();
            }
            if (!"active".equals(status)) {
                try (PreparedStatement revoke = c.prepareStatement(
                        "DELETE s FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE u.restaurant_id=?")) {
                    revoke.setLong(1, restaurantId);
                    revoke.executeUpdate();
                }
            }
            AuditService.log(c, restaurantId, null, actor.id(), "restaurant.updated", "restaurant", restaurantId,
                "Updated restaurant (status=" + status + ")", ip);
            return detailInTx(c, restaurantId);
        });
    }

    private static void validate(String name, String businessEmail, String phone, String address,
            String currency, String adminName, String adminEmail) {
        if (name == null || name.isBlank() || name.trim().length() > 150)
            throw new IllegalArgumentException("Restaurant name is required (maximum 150 characters).");
        if (adminName == null || adminName.isBlank() || adminName.trim().length() > 120)
            throw new IllegalArgumentException("Administrator name is required (maximum 120 characters).");
        if (!validEmail(adminEmail) || adminEmail.length() > 190)
            throw new IllegalArgumentException("A valid administrator email is required.");
        if (businessEmail != null && !businessEmail.isBlank()
                && (!validEmail(businessEmail) || businessEmail.length() > 190))
            throw new IllegalArgumentException("Restaurant email is invalid.");
        if (phone != null && phone.length() > 30)
            throw new IllegalArgumentException("Restaurant phone is too long.");
        if (address != null && address.length() > 6000)
            throw new IllegalArgumentException("Restaurant address is too long.");
        if (currency == null || !currency.trim().matches("[A-Za-z]{3}"))
            throw new IllegalArgumentException("Currency must be a three-letter code such as INR.");
    }

    private static boolean validEmail(String s) {
        return s != null && s.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$");
    }
    private static String slugify(String s) {
        String v = Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                .toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("(^-|-$)", "");
        if (v.isBlank()) v = "restaurant";
        return v.length() > 150 ? v.substring(0, 150).replaceAll("-$", "") : v;
    }
    private static String randomDigits(int n) {
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < n; i++) s.append(RANDOM.nextInt(10));
        return s.toString();
    }
    private static char[] generateTemporaryPassword() {
        char[] p = new char[20];
        for (int i = 0; i < p.length; i++) p[i] = ALPHABET.charAt(RANDOM.nextInt(ALPHABET.length()));
        return p;
    }
    private static void setNullable(PreparedStatement ps, int index, String value) throws SQLException {
        if (value == null || value.isBlank()) ps.setNull(index, Types.VARCHAR);
        else ps.setString(index, value.trim());
    }
    record CreatedRestaurant(long restaurantId, long adminId, String slug, String temporaryPassword) {}
}
