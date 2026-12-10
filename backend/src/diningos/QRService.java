package diningos;

import java.security.SecureRandom;
import java.sql.*;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;

final class QRService {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final AppConfig CONFIG = AppConfig.current();
    private static final LoginRateLimiter PUBLIC_LIMITER = new LoginRateLimiter(
        20, Duration.ofMinutes(5), Duration.ofMinutes(2), Duration.ofMinutes(15), java.time.Clock.systemUTC()
    );
    private static final LoginRateLimiter QR_ORDER_LIMITER = new LoginRateLimiter(
        CONFIG.qrOrderRateLimit(),
        Duration.ofMinutes(CONFIG.qrOrderRateWindowMinutes()),
        Duration.ofMinutes(5),
        Duration.ofMinutes(15),
        java.time.Clock.systemUTC()
    );

    private QRService() {}

    static Map<String, Object> listCodes(AuthService.UserSession user) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        return Database.inTransaction(c -> {
            ensureCodesSynced(c, restaurantId, branchId);
            StringBuilder sql = new StringBuilder("""
                SELECT q.id, q.restaurant_id, q.branch_id, q.scope, q.table_id,
                       t.table_number, q.token, q.is_active, q.scan_count, q.created_at, q.updated_at
                FROM qr_codes q
                LEFT JOIN dining_tables t ON t.id = q.table_id
                WHERE q.restaurant_id=?
                """);
            List<Object> params = new ArrayList<>();
            params.add(restaurantId);
            if (branchId != null) {
                sql.append(" AND q.branch_id=?");
                params.add(branchId);
            }
            sql.append(" ORDER BY CASE WHEN q.scope='restaurant' THEN 0 ELSE 1 END, t.table_number ASC, q.id ASC");

            List<Map<String, Object>> codes = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        codes.add(mapCode(rs));
                    }
                }
            }
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("codes", codes);
            out.put("publicBaseUrl", resolveAuthoritativePublicBaseUrl());
            out.put("publicUrlConfigured", !resolveAuthoritativePublicBaseUrl().isEmpty());
            out.put("detectedLanIp", "development".equals(CONFIG.environment()) ? CONFIG.detectedLanIp() : "");
            return out;
        });
    }

    static Map<String, Object> createCode(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        String scope = POSValidation.requiredString(body, "scope", 20);
        if (!Set.of("restaurant", "table").contains(scope)) {
            throw new POSException.BadRequest("Scope must be restaurant or table.");
        }
        Long tableId = "table".equals(scope) ? POSValidation.requiredPositiveId(body, "tableId") : null;

        return Database.inTransaction(c -> {
            if (tableId != null) {
                try (PreparedStatement tps = c.prepareStatement(
                        "SELECT id, branch_id FROM dining_tables WHERE id=? AND restaurant_id=? AND status<>'inactive'")) {
                    tps.setLong(1, tableId);
                    tps.setLong(2, restaurantId);
                    try (ResultSet rs = tps.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Active dining table not found.");
                        Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                    }
                }
                try (PreparedStatement existing = c.prepareStatement(
                        "SELECT id FROM qr_codes WHERE restaurant_id=? AND table_id=?")) {
                    existing.setLong(1, restaurantId);
                    existing.setLong(2, tableId);
                    try (ResultSet rs = existing.executeQuery()) {
                        if (rs.next()) return getCodeById(c, restaurantId, rs.getLong(1));
                    }
                }
            } else {
                try (PreparedStatement existing = c.prepareStatement(
                        "SELECT id FROM qr_codes WHERE restaurant_id=? AND scope='restaurant' AND branch_id=?")) {
                    existing.setLong(1, restaurantId);
                    existing.setLong(2, branchId);
                    try (ResultSet rs = existing.executeQuery()) {
                        if (rs.next()) return getCodeById(c, restaurantId, rs.getLong(1));
                    }
                }
            }

            String token = newQrToken();
            long id;
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO qr_codes (restaurant_id, branch_id, scope, table_id, token, is_active)
                    VALUES (?, ?, ?, ?, ?, 1)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ins.setLong(1, restaurantId);
                ins.setLong(2, branchId);
                ins.setString(3, scope);
                if (tableId == null) ins.setNull(4, Types.BIGINT); else ins.setLong(4, tableId);
                ins.setString(5, token);
                ins.executeUpdate();
                try (ResultSet keys = ins.getGeneratedKeys()) {
                    keys.next();
                    id = keys.getLong(1);
                }
            }
            AuditService.log(c, restaurantId, branchId, user.id(), "qr.created", "qr_code", id,
                "QR code created (" + scope + ")", ip);
            return getCodeById(c, restaurantId, id);
        });
    }

    static Map<String, Object> toggleCode(AuthService.UserSession user, long qrId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        boolean active = body.containsKey("active")
            ? HttpUtil.booleanOrDefault(body, "active", true)
            : HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            Long qrBranchId;
            try (PreparedStatement chk = c.prepareStatement(
                    "SELECT branch_id FROM qr_codes WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                chk.setLong(1, qrId);
                chk.setLong(2, restaurantId);
                try (ResultSet rs = chk.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("QR code not found.");
                    qrBranchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, qrBranchId);
                }
            }
            try (PreparedStatement upd = c.prepareStatement(
                    "UPDATE qr_codes SET is_active=? WHERE id=? AND restaurant_id=?")) {
                upd.setBoolean(1, active);
                upd.setLong(2, qrId);
                upd.setLong(3, restaurantId);
                if (upd.executeUpdate() == 0) throw new POSException.NotFound("QR code not found.");
            }
            AuditService.log(c, restaurantId, qrBranchId, user.id(),
                active ? "qr.activated" : "qr.deactivated", "qr_code", qrId,
                "QR code set active=" + active, ip);
            return getCodeById(c, restaurantId, qrId);
        });
    }

    static Map<String, Object> regenerateCode(AuthService.UserSession user, long qrId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String newToken = newQrToken();
        return Database.inTransaction(c -> {
            Long qrBranchId;
            try (PreparedStatement chk = c.prepareStatement(
                    "SELECT branch_id FROM qr_codes WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                chk.setLong(1, qrId);
                chk.setLong(2, restaurantId);
                try (ResultSet rs = chk.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("QR code not found.");
                    qrBranchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, qrBranchId);
                }
            }
            try (PreparedStatement upd = c.prepareStatement(
                    "UPDATE qr_codes SET token=?, scan_count=0 WHERE id=? AND restaurant_id=?")) {
                upd.setString(1, newToken);
                upd.setLong(2, qrId);
                upd.setLong(3, restaurantId);
                if (upd.executeUpdate() == 0) throw new POSException.NotFound("QR code not found.");
            }
            AuditService.log(c, restaurantId, qrBranchId, user.id(),
                "qr.regenerated", "qr_code", qrId, "QR token regenerated", ip);
            return getCodeById(c, restaurantId, qrId);
        });
    }

    static Map<String, Object> resolvePublicMenu(String token, String sessionCookie) throws Exception {
        if (token == null || !token.matches("^[a-f0-9]{64}$")) {
            throw new POSException.NotFound("QR code is invalid or expired.");
        }
        try (Connection c = Database.getConnection()) {
            long qrId;
            long restaurantId;
            Long branchId;
            Long tableId;
            String tableNumber = null;
            String tableStatus = null;
            String scope;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT q.id, q.restaurant_id, q.branch_id, q.scope, q.table_id,
                           t.table_number, t.status AS table_status, r.status AS restaurant_status
                    FROM qr_codes q
                    JOIN restaurants r ON r.id = q.restaurant_id
                    LEFT JOIN dining_tables t ON t.id = q.table_id
                    WHERE q.token=? AND q.is_active=1
                    LIMIT 1
                    """)) {
                ps.setString(1, token);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next() || !"active".equals(rs.getString("restaurant_status"))) {
                        throw new POSException.NotFound("QR code is invalid or inactive.");
                    }
                    if ("table".equals(rs.getString("scope")) && "inactive".equals(rs.getString("table_status"))) {
                        throw new POSException.NotFound("This table is currently unavailable.");
                    }
                    qrId = rs.getLong("id");
                    restaurantId = rs.getLong("restaurant_id");
                    branchId = rs.getObject("branch_id", Long.class);
                    scope = rs.getString("scope");
                    tableId = rs.getObject("table_id", Long.class);
                    tableNumber = rs.getString("table_number");
                    tableStatus = rs.getString("table_status");
                }
            }

            try (PreparedStatement inc = c.prepareStatement(
                    "UPDATE qr_codes SET scan_count = scan_count + 1 WHERE id=?")) {
                inc.setLong(1, qrId);
                inc.executeUpdate();
            }

            Map<String, Object> restaurant = new LinkedHashMap<>();
            try (PreparedStatement rps = c.prepareStatement("""
                    SELECT r.id, r.name, r.currency_code, COALESCE(rs.tax_name,'Tax') AS tax_name,
                           COALESCE(rs.tax_rate,0) AS tax_rate,
                           COALESCE(rs.service_charge_rate,0) AS service_charge_rate,
                           rs.logo_path, COALESCE(rs.require_qr_otp, 1) AS require_qr_otp
                    FROM restaurants r
                    LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
                    WHERE r.id=?
                    """)) {
                rps.setLong(1, restaurantId);
                try (ResultSet rs = rps.executeQuery()) {
                    rs.next();
                    restaurant.put("id", rs.getLong("id"));
                    restaurant.put("name", rs.getString("name"));
                    restaurant.put("currency", rs.getString("currency_code"));
                    restaurant.put("taxName", rs.getString("tax_name"));
                    restaurant.put("taxRate", rs.getBigDecimal("tax_rate"));
                    restaurant.put("serviceChargeRate", rs.getBigDecimal("service_charge_rate"));
                    restaurant.put("logoPath", rs.getString("logo_path"));
                    restaurant.put("requireQrOtp", rs.getBoolean("require_qr_otp"));
                }
            }

            List<Map<String, Object>> categories = new ArrayList<>();
            try (PreparedStatement cps = c.prepareStatement("""
                    SELECT id, name, description, display_order
                    FROM categories WHERE restaurant_id=? AND is_active=1
                    ORDER BY display_order ASC, name ASC
                    """)) {
                cps.setLong(1, restaurantId);
                try (ResultSet rs = cps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> cat = new LinkedHashMap<>();
                        cat.put("id", rs.getLong("id"));
                        cat.put("name", rs.getString("name"));
                        cat.put("description", rs.getString("description"));
                        categories.add(cat);
                    }
                }
            }

            Map<Long, List<Map<String, Object>>> modifiers = MenuService.loadModifiers(c, restaurantId);
            List<Map<String, Object>> menuItems = new ArrayList<>();
            try (PreparedStatement mps = c.prepareStatement("""
                    SELECT m.id, m.category_id, m.name, m.description, m.image_path, m.price, m.preparation_minutes
                    FROM menu_items m
                    JOIN categories c ON c.id = m.category_id
                    WHERE m.restaurant_id=? AND m.is_available=1 AND m.is_active=1 AND c.is_active=1
                    ORDER BY c.display_order ASC, m.name ASC
                    """)) {
                mps.setLong(1, restaurantId);
                try (ResultSet rs = mps.executeQuery()) {
                    while (rs.next()) {
                        long id = rs.getLong("id");
                        Map<String, Object> item = new LinkedHashMap<>();
                        item.put("id", id);
                        item.put("categoryId", rs.getLong("category_id"));
                        item.put("name", rs.getString("name"));
                        item.put("description", rs.getString("description"));
                        item.put("imagePath", rs.getString("image_path"));
                        item.put("price", rs.getBigDecimal("price"));
                        int mins = rs.getInt("preparation_minutes");
                        item.put("preparationMinutes", rs.wasNull() ? null : mins);
                        item.put("modifiers", modifiers.getOrDefault(id, List.of()));
                        menuItems.add(item);
                    }
                }
            }

            Long activeDiningSessionId = null;
            Long activeDsCustomerId = null;
            String activeDsPhone = null;
            String activeDsNumber = null;
            if (tableId != null) {
                try (PreparedStatement dps = c.prepareStatement("""
                        SELECT id, session_number, customer_id, guest_phone
                        FROM dining_sessions
                        WHERE active_table_id=? AND restaurant_id=? AND status='active'
                        LIMIT 1
                        """)) {
                    dps.setLong(1, tableId);
                    dps.setLong(2, restaurantId);
                    try (ResultSet drs = dps.executeQuery()) {
                        if (drs.next()) {
                            activeDiningSessionId = drs.getLong("id");
                            activeDsNumber = drs.getString("session_number");
                            activeDsCustomerId = drs.getObject("customer_id", Long.class);
                            activeDsPhone = drs.getString("guest_phone");
                        }
                    }
                }
            }

            Map<String, Object> customerSession = null;
            boolean sessionClosed = false;
            boolean belongsToCurrentCustomer = false;
            if (sessionCookie != null && !sessionCookie.isBlank()) {
                CustomerSession cs = authenticateCustomerSession(c, sessionCookie);
                if (cs != null && cs.restaurantId() == restaurantId && cs.qrCodeId() == qrId) {
                    boolean staleSession = false;
                    if (cs.diningSessionId() != null) {
                        if (activeDiningSessionId != null && activeDiningSessionId.equals(cs.diningSessionId())) {
                            belongsToCurrentCustomer = true;
                        } else {
                            staleSession = true;
                            sessionClosed = true;
                        }
                    } else if (activeDiningSessionId != null) {
                        String normCsPhone = CustomerLedger.normalizePhone(cs.customerPhone());
                        String normDsPhone = CustomerLedger.normalizePhone(activeDsPhone);
                        if ((activeDsCustomerId != null && activeDsCustomerId.equals(cs.customerId()))
                                || (!normDsPhone.isEmpty() && normDsPhone.equals(normCsPhone))) {
                            belongsToCurrentCustomer = true;
                        }
                    }
                    if (!staleSession) {
                        customerSession = Map.of(
                            "name", cs.customerName(),
                            "phone", cs.customerPhone()
                        );
                    }
                }
            }

            Map<String, Object> table = null;
            if (tableId != null) {
                Map<String, Object> t = new LinkedHashMap<>();
                t.put("id", tableId);
                t.put("tableNumber", tableNumber);
                t.put("status", tableStatus);
                table = t;
            }

            Map<String, Object> activeSessionInfo = new LinkedHashMap<>();
            activeSessionInfo.put("hasActiveSession", activeDiningSessionId != null);
            activeSessionInfo.put("belongsToCurrentCustomer", belongsToCurrentCustomer);
            activeSessionInfo.put("sessionNumber", belongsToCurrentCustomer ? activeDsNumber : null);
            activeSessionInfo.put("sessionClosed", sessionClosed);
            activeSessionInfo.put("isReserved", "reserved".equals(tableStatus));

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("scope", scope);
            out.put("branchId", branchId);
            out.put("restaurant", restaurant);
            out.put("table", table);
            out.put("activeSession", activeSessionInfo);
            out.put("categories", categories);
            out.put("menuItems", menuItems);
            out.put("customerSession", customerSession);
            return out;
        }
    }

    static CustomerSessionResult startCustomerSession(Map<String, Object> body, String ip) throws Exception {
        String token = POSValidation.requiredString(body, "token", 64);
        String name = POSValidation.requiredString(body, "name", 120);
        String phone = CustomerLedger.normalizePhone(POSValidation.requiredString(body, "phone", 30));
        if (!phone.matches("^[0-9+]{8,15}$")) {
            throw new POSException.BadRequest("Enter a valid mobile number.");
        }
        if (PUBLIC_LIMITER.isBlocked("qr:" + phone, ip)) {
            throw new POSException.Conflict("Too many requests. Please wait a few minutes and try again.");
        }

        return Database.inTransaction(c -> {
            long qrId;
            long restaurantId;
            Long branchId;
            Long tableId;
            String tableStatus = null;
            String restaurantName;
            boolean requireOtp = true;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT q.id, q.restaurant_id, q.branch_id, q.table_id, t.status AS table_status,
                           r.name AS restaurant_name, r.status,
                           COALESCE(rs.require_qr_otp, 1) AS require_qr_otp
                    FROM qr_codes q
                    JOIN restaurants r ON r.id = q.restaurant_id
                    LEFT JOIN dining_tables t ON t.id = q.table_id
                    LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
                    WHERE q.token=? AND q.is_active=1
                    """)) {
                ps.setString(1, token);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next() || !"active".equals(rs.getString("status"))) {
                        throw new POSException.NotFound("QR code is invalid or inactive.");
                    }
                    qrId = rs.getLong("id");
                    restaurantId = rs.getLong("restaurant_id");
                    branchId = rs.getObject("branch_id", Long.class);
                    tableId = rs.getObject("table_id", Long.class);
                    tableStatus = rs.getString("table_status");
                    restaurantName = rs.getString("restaurant_name");
                    requireOtp = rs.getBoolean("require_qr_otp");
                }
            }
            if (tableId != null) {
                if ("inactive".equals(tableStatus)) {
                    throw new POSException.Conflict("This table is currently unavailable.");
                }
                ReservationService.validateTableReservationForOrder(c, restaurantId, tableId, tableStatus, "qr", phone);
                DiningSessionService.ActiveSession existingDs = DiningSessionService.lockActiveSessionForTable(c, restaurantId, tableId);
                if (existingDs != null) {
                    Long candidateCustId = null;
                    try (PreparedStatement cp = c.prepareStatement(
                            "SELECT id FROM customers WHERE restaurant_id=? AND phone=? LIMIT 1")) {
                        cp.setLong(1, restaurantId);
                        cp.setString(2, phone);
                        try (ResultSet crs = cp.executeQuery()) {
                            if (crs.next()) candidateCustId = crs.getLong("id");
                        }
                    }
                    if (!DiningSessionService.isQrGuestAuthorizedForSession(c, restaurantId, existingDs, candidateCustId, phone, null)) {
                        throw new POSException.Conflict(
                            "This table already has an active dining session. Please continue on the primary guest's phone or ask restaurant staff for assistance."
                        );
                    }
                }
            }

            if (requireOtp) {
                DeliveryProviders.SmsProvider smsProvider = DeliveryProviders.sms();
                boolean smsConfigured = smsProvider.isConfigured();
                boolean devEcho = CONFIG.devOtpEcho();
                if (!smsConfigured && !devEcho) {
                    throw new POSException.ServiceUnavailable(
                        "OTP_PROVIDER_UNCONFIGURED",
                        "SMS/WhatsApp OTP delivery provider is not configured for this server."
                    );
                }
                PUBLIC_LIMITER.recordFailure("qr:" + phone, ip);
                String otp = String.format("%06d", RANDOM.nextInt(1_000_000));
                long challengeId;
                try (PreparedStatement ins = c.prepareStatement("""
                        INSERT INTO qr_otp_challenges
                            (qr_code_id, restaurant_id, phone, customer_name, otp_hash, expires_at)
                        VALUES (?, ?, ?, ?, ?, ?)
                        """, Statement.RETURN_GENERATED_KEYS)) {
                    ins.setLong(1, qrId);
                    ins.setLong(2, restaurantId);
                    ins.setString(3, phone);
                    ins.setString(4, name);
                    ins.setString(5, AuthService.sha256(otp));
                    ins.setTimestamp(6, Timestamp.from(Instant.now().plus(5, ChronoUnit.MINUTES)));
                    ins.executeUpdate();
                    try (ResultSet keys = ins.getGeneratedKeys()) {
                        keys.next();
                        challengeId = keys.getLong(1);
                    }
                }
                if (smsConfigured) {
                    try {
                        smsProvider.sendQrOtp(phone, restaurantName, otp, 300);
                    } catch (Exception ex) {
                        if (!devEcho) throw ex;
                    }
                }
                Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("otpRequired", true);
                payload.put("challengeId", challengeId);
                payload.put("expiresInSeconds", 300);
                payload.put("providerConfigured", smsConfigured);
                if (devEcho) {
                    payload.put("devOtp", otp);
                }
                return new CustomerSessionResult(null, payload);
            }

            String sessionToken = issueCustomerSessionInTx(c, restaurantId, branchId, qrId, tableId, name, phone);
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("otpRequired", false);
            payload.put("customer", Map.of("name", name, "phone", phone));
            return new CustomerSessionResult(sessionToken, payload);
        });
    }

    static CustomerSessionResult verifyOtp(Map<String, Object> body, String ip) throws Exception {
        long challengeId = POSValidation.requiredPositiveId(body, "challengeId");
        String otp = POSValidation.requiredString(body, "otp", 12);

        return Database.inTransaction(c -> {
            long qrId;
            long restaurantId;
            Long branchId;
            Long tableId;
            String phone;
            String name;
            String otpHash;
            int attempts;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT ch.qr_code_id, ch.restaurant_id, q.branch_id, q.table_id,
                           ch.phone, ch.customer_name, ch.otp_hash, ch.attempts
                    FROM qr_otp_challenges ch
                    JOIN qr_codes q ON q.id = ch.qr_code_id
                    WHERE ch.id=? AND ch.verified_at IS NULL AND ch.expires_at > NOW() AND q.is_active=1
                    FOR UPDATE
                    """)) {
                ps.setLong(1, challengeId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) {
                        throw new POSException.NotFound("OTP challenge is invalid or expired.");
                    }
                    qrId = rs.getLong("qr_code_id");
                    restaurantId = rs.getLong("restaurant_id");
                    branchId = rs.getObject("branch_id", Long.class);
                    tableId = rs.getObject("table_id", Long.class);
                    phone = rs.getString("phone");
                    name = rs.getString("customer_name");
                    otpHash = rs.getString("otp_hash");
                    attempts = rs.getInt("attempts");
                }
            }
            if (attempts >= 5) {
                throw new POSException.Conflict("Maximum OTP verification attempts exceeded.");
            }
            if (!otpHash.equals(AuthService.sha256(otp.trim()))) {
                try (PreparedStatement inc = c.prepareStatement(
                        "UPDATE qr_otp_challenges SET attempts = attempts + 1 WHERE id=?")) {
                    inc.setLong(1, challengeId);
                    inc.executeUpdate();
                }
                throw new SecurityException("Incorrect verification code.");
            }

            try (PreparedStatement mark = c.prepareStatement(
                    "UPDATE qr_otp_challenges SET verified_at=NOW() WHERE id=?")) {
                mark.setLong(1, challengeId);
                mark.executeUpdate();
            }
            PUBLIC_LIMITER.recordSuccess("qr:" + phone, ip);
            String sessionToken = issueCustomerSessionInTx(c, restaurantId, branchId, qrId, tableId, name, phone);
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("verified", true);
            payload.put("customer", Map.of("name", name, "phone", phone));
            return new CustomerSessionResult(sessionToken, payload);
        });
    }

    static String submitPublicOrder(String sessionCookie, Map<String, Object> body, String ip) throws Exception {
        if (sessionCookie == null || sessionCookie.isBlank()) {
            throw new Authorization.AuthorizationException(401, "CUSTOMER_SESSION_REQUIRED", "Customer verification required.");
        }
        String token = POSValidation.requiredString(body, "token", 64);

        CustomerSession session;
        try (Connection c = Database.getConnection()) {
            session = authenticateCustomerSession(c, sessionCookie);
            if (session == null) {
                throw new Authorization.AuthorizationException(401, "CUSTOMER_SESSION_REQUIRED", "Customer session expired.");
            }
            if (session.diningSessionId() != null) {
                try (PreparedStatement dsChk = c.prepareStatement(
                        "SELECT status FROM dining_sessions WHERE id=? AND restaurant_id=?")) {
                    dsChk.setLong(1, session.diningSessionId());
                    dsChk.setLong(2, session.restaurantId());
                    try (ResultSet rs = dsChk.executeQuery()) {
                        if (!rs.next() || !"active".equals(rs.getString("status"))) {
                            throw new POSException.Conflict(
                                "This dining session has already closed. Start a new guest session for your next visit."
                            );
                        }
                    }
                }
            }
            String rateKey = "qr-order:" + (session.customerId() != null ? session.customerId() : session.customerPhone());
            if (QR_ORDER_LIMITER.isBlocked(rateKey, ip)) {
                throw new Authorization.AuthorizationException(
                    429, "RATE_LIMITED", "Too many orders submitted recently. Please wait before placing another order.");
            }
            try (PreparedStatement qr = c.prepareStatement(
                    "SELECT id FROM qr_codes WHERE token=? AND id=? AND is_active=1")) {
                qr.setString(1, token);
                qr.setLong(2, session.qrCodeId());
                try (ResultSet rs = qr.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("QR ordering link is no longer active.");
                }
            }
            QR_ORDER_LIMITER.recordFailure(rateKey, ip);
        }

        // Force restaurant, branch, table, and customer identity strictly from the verified QR session
        Map<String, Object> sanitizedBody = new LinkedHashMap<>();
        sanitizedBody.put("orderType", session.tableId() != null ? "dine_in" : "takeaway");
        if (session.tableId() != null) {
            sanitizedBody.put("tableId", java.math.BigDecimal.valueOf(session.tableId()));
        }
        sanitizedBody.put("customerName", session.customerName());
        sanitizedBody.put("customerPhone", session.customerPhone());
        sanitizedBody.put("notes", body.get("notes"));
        sanitizedBody.put("items", body.get("items"));

        return POSOrderService.createInternal(
            session.restaurantId(),
            session.branchId(),
            null,
            session.customerId(),
            session.id(),
            "qr",
            sanitizedBody,
            ip
        );
    }

    static Map<String, Object> listPublicOrders(String sessionCookie) throws Exception {
        if (sessionCookie == null || sessionCookie.isBlank()) {
            throw new Authorization.AuthorizationException(401, "CUSTOMER_SESSION_REQUIRED", "Customer verification required.");
        }
        try (Connection c = Database.getConnection()) {
            CustomerSession session = authenticateCustomerSession(c, sessionCookie);
            if (session == null) {
                throw new Authorization.AuthorizationException(401, "CUSTOMER_SESSION_REQUIRED", "Customer session expired.");
            }
            List<Map<String, Object>> orders = new ArrayList<>();
            StringBuilder sql = new StringBuilder("""
                SELECT o.id, o.order_number, o.status, o.subtotal, o.tax_amount,
                       o.service_charge_amount, o.total_amount, o.notes, o.created_at,
                       t.table_number
                FROM orders o
                LEFT JOIN dining_tables t ON t.id = o.table_id
                WHERE o.restaurant_id=?
                """);
            if (session.diningSessionId() != null) {
                sql.append(" AND o.dining_session_id=? ");
            } else {
                sql.append(" AND o.source='qr' AND (o.qr_customer_session_id=? OR (o.customer_id=? AND o.created_at >= ?)) ");
            }
            sql.append(" ORDER BY o.created_at DESC, o.id DESC LIMIT 25");

            try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
                ps.setLong(1, session.restaurantId());
                if (session.diningSessionId() != null) {
                    ps.setLong(2, session.diningSessionId());
                } else {
                    ps.setLong(2, session.id());
                    ps.setLong(3, session.customerId() != null ? session.customerId() : -1L);
                    ps.setTimestamp(4, session.createdAt());
                }
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        long oid = rs.getLong("id");
                        Map<String, Object> o = new LinkedHashMap<>();
                        o.put("id", oid);
                        o.put("orderNumber", rs.getString("order_number"));
                        o.put("status", rs.getString("status"));
                        o.put("subtotal", rs.getBigDecimal("subtotal"));
                        o.put("taxAmount", rs.getBigDecimal("tax_amount"));
                        o.put("serviceChargeAmount", rs.getBigDecimal("service_charge_amount"));
                        o.put("totalAmount", rs.getBigDecimal("total_amount"));
                        o.put("notes", rs.getString("notes"));
                        o.put("tableNumber", rs.getString("table_number"));
                        o.put("createdAt", rs.getTimestamp("created_at").toString());
                        o.put("items", loadPublicOrderItems(c, oid));
                        orders.add(o);
                    }
                }
            }

            Map<String, Object> diningSessionInfo = null;
            if (session.diningSessionId() != null) {
                try (PreparedStatement dsPs = c.prepareStatement("""
                        SELECT ds.id, ds.session_number, ds.status,
                               COALESCE(inv.total_amount, (
                                   SELECT COALESCE(SUM(o2.total_amount),0) FROM orders o2
                                   WHERE o2.dining_session_id=ds.id AND o2.status<>'cancelled'
                               )) AS bill_total,
                               inv.status AS invoice_status, inv.invoice_number
                        FROM dining_sessions ds
                        LEFT JOIN invoices inv ON inv.active_session_id = ds.id AND inv.status<>'void'
                        WHERE ds.id=? AND ds.restaurant_id=?
                        """)) {
                    dsPs.setLong(1, session.diningSessionId());
                    dsPs.setLong(2, session.restaurantId());
                    try (ResultSet rs = dsPs.executeQuery()) {
                        if (rs.next()) {
                            diningSessionInfo = new LinkedHashMap<>();
                            diningSessionInfo.put("id", rs.getLong("id"));
                            diningSessionInfo.put("sessionNumber", rs.getString("session_number"));
                            diningSessionInfo.put("status", rs.getString("status"));
                            diningSessionInfo.put("billTotal", rs.getBigDecimal("bill_total"));
                            diningSessionInfo.put("invoiceStatus", rs.getString("invoice_status"));
                            diningSessionInfo.put("invoiceNumber", rs.getString("invoice_number"));
                        }
                    }
                }
            }

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("orders", orders);
            out.put("diningSession", diningSessionInfo);
            out.put("customer", Map.of("name", session.customerName(), "phone", session.customerPhone()));
            return out;
        }
    }

    private static List<Map<String, Object>> loadPublicOrderItems(Connection c, long orderId) throws SQLException {
        List<Map<String, Object>> items = new ArrayList<>();
        Map<Long, List<Map<String, Object>>> mods = POSReadService.loadOrderItemModifiers(c, orderId);
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT id, item_name_snapshot, unit_price, quantity, line_total, item_notes FROM order_items WHERE order_id=? ORDER BY id")) {
            ps.setLong(1, orderId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long oiId = rs.getLong("id");
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("name", rs.getString("item_name_snapshot"));
                    item.put("unitPrice", rs.getBigDecimal("unit_price"));
                    item.put("quantity", rs.getInt("quantity"));
                    item.put("lineTotal", rs.getBigDecimal("line_total"));
                    item.put("notes", rs.getString("item_notes"));
                    item.put("modifiers", mods.getOrDefault(oiId, List.of()));
                    items.add(item);
                }
            }
        }
        return items;
    }

    private static String issueCustomerSessionInTx(
        Connection c, long restaurantId, Long branchId, long qrId, Long tableId, String name, String phone
    ) throws Exception {
        Long customerId = CustomerLedger.resolveOrCreateCustomer(c, restaurantId, name, phone);
        Long diningSessionId = null;
        if (tableId != null) {
            DiningSessionService.ActiveSession activeDs =
                DiningSessionService.lockActiveSessionForTable(c, restaurantId, tableId);
            if (activeDs != null && DiningSessionService.isQrGuestAuthorizedForSession(c, restaurantId, activeDs, customerId, phone, null)) {
                diningSessionId = activeDs.id();
            }
        }
        String token = AuthService.generateToken();
        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO qr_customer_sessions
                    (restaurant_id, branch_id, qr_code_id, table_id, customer_id, dining_session_id,
                     customer_name, customer_phone, session_token_hash, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """)) {
            ps.setLong(1, restaurantId);
            if (branchId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, branchId);
            ps.setLong(3, qrId);
            if (tableId == null) ps.setNull(4, Types.BIGINT); else ps.setLong(4, tableId);
            if (customerId == null) ps.setNull(5, Types.BIGINT); else ps.setLong(5, customerId);
            if (diningSessionId == null) ps.setNull(6, Types.BIGINT); else ps.setLong(6, diningSessionId);
            ps.setString(7, name);
            ps.setString(8, phone);
            ps.setString(9, AuthService.sha256(token));
            ps.setTimestamp(10, Timestamp.from(Instant.now().plus(6, ChronoUnit.HOURS)));
            ps.executeUpdate();
        }
        return token;
    }

    private static CustomerSession authenticateCustomerSession(Connection c, String rawToken) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT s.id, s.restaurant_id, s.branch_id, s.qr_code_id, s.table_id, s.customer_id,
                       s.dining_session_id, s.customer_name, s.customer_phone, s.created_at
                FROM qr_customer_sessions s
                JOIN restaurants r ON r.id = s.restaurant_id
                WHERE s.session_token_hash=? AND s.expires_at > NOW() AND r.status='active'
                LIMIT 1
                """)) {
            ps.setString(1, AuthService.sha256(rawToken));
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                return new CustomerSession(
                    rs.getLong("id"),
                    rs.getLong("restaurant_id"),
                    rs.getObject("branch_id", Long.class),
                    rs.getLong("qr_code_id"),
                    rs.getObject("table_id", Long.class),
                    rs.getObject("customer_id", Long.class),
                    rs.getObject("dining_session_id", Long.class),
                    rs.getString("customer_name"),
                    rs.getString("customer_phone"),
                    rs.getTimestamp("created_at")
                );
            }
        }
    }

    static void logoutCustomerSession(String sessionCookie) {
        if (sessionCookie == null || sessionCookie.isBlank()) return;
        try (Connection c = Database.getConnection();
             PreparedStatement ps = c.prepareStatement("DELETE FROM qr_customer_sessions WHERE session_token_hash=?")) {
            ps.setString(1, AuthService.sha256(sessionCookie));
            ps.executeUpdate();
        } catch (Exception e) {
            AppLog.error(null, "qr.logout.failed", e);
        }
    }

    private static void ensureCodesSynced(Connection c, long restaurantId, Long branchId) throws SQLException {
        String restCheck = branchId != null
            ? "SELECT id FROM qr_codes WHERE restaurant_id=? AND scope='restaurant' AND branch_id=?"
            : "SELECT id FROM qr_codes WHERE restaurant_id=? AND scope='restaurant' AND branch_id IS NULL";
        boolean hasRest;
        try (PreparedStatement ps = c.prepareStatement(restCheck)) {
            ps.setLong(1, restaurantId);
            if (branchId != null) ps.setLong(2, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                hasRest = rs.next();
            }
        }
        if (!hasRest) {
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO qr_codes (restaurant_id, branch_id, scope, table_id, token, is_active)
                    VALUES (?, ?, 'restaurant', NULL, ?, 1)
                    """)) {
                ins.setLong(1, restaurantId);
                if (branchId == null) ins.setNull(2, Types.BIGINT); else ins.setLong(2, branchId);
                ins.setString(3, newQrToken());
                ins.executeUpdate();
            }
        }

        StringBuilder tblSql = new StringBuilder("""
            SELECT t.id, t.branch_id
            FROM dining_tables t
            WHERE t.restaurant_id=? AND t.status<>'inactive'
              AND NOT EXISTS (SELECT 1 FROM qr_codes q WHERE q.table_id=t.id)
            """);
        if (branchId != null) tblSql.append(" AND t.branch_id=?");
        List<long[]> missing = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(tblSql.toString())) {
            ps.setLong(1, restaurantId);
            if (branchId != null) ps.setLong(2, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long b = rs.getObject("branch_id") != null ? rs.getLong("branch_id") : (branchId != null ? branchId : 0L);
                    missing.add(new long[]{rs.getLong("id"), b});
                }
            }
        }
        for (long[] pair : missing) {
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO qr_codes (restaurant_id, branch_id, scope, table_id, token, is_active)
                    VALUES (?, ?, 'table', ?, ?, 1)
                    """)) {
                ins.setLong(1, restaurantId);
                if (pair[1] <= 0) ins.setNull(2, Types.BIGINT); else ins.setLong(2, pair[1]);
                ins.setLong(3, pair[0]);
                ins.setString(4, newQrToken());
                ins.executeUpdate();
            }
        }
    }

    private static Map<String, Object> getCodeById(Connection c, long restaurantId, long qrId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT q.id, q.restaurant_id, q.branch_id, q.scope, q.table_id,
                       t.table_number, q.token, q.is_active, q.scan_count, q.created_at, q.updated_at
                FROM qr_codes q
                LEFT JOIN dining_tables t ON t.id = q.table_id
                WHERE q.id=? AND q.restaurant_id=?
                """)) {
            ps.setLong(1, qrId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("QR code not found.");
                return mapCode(rs);
            }
        }
    }

    private static String resolveAuthoritativePublicBaseUrl() {
        String base = CONFIG.publicBaseUrl();
        if (base == null || base.isBlank()) return "";
        try {
            java.net.URI uri = java.net.URI.create(base);
            if (AppConfig.isLocalOrLoopbackHost(uri.getHost())) return "";
            return base;
        } catch (Exception e) {
            return "";
        }
    }

    static String buildPublicQrUrl(String baseUrl, String token) {
        if (baseUrl == null || baseUrl.isBlank()) return null;
        try {
            java.net.URI uri = java.net.URI.create(baseUrl.trim());
            if (AppConfig.isLocalOrLoopbackHost(uri.getHost())) return null;
        } catch (Exception e) {
            return null;
        }
        String clean = baseUrl.trim();
        while (clean.endsWith("/")) clean = clean.substring(0, clean.length() - 1);
        String encodedToken = java.net.URLEncoder.encode(
            token == null ? "" : token, java.nio.charset.StandardCharsets.UTF_8
        );
        if (clean.toLowerCase(Locale.ROOT).endsWith("/qr-menu.html")) {
            return clean + "?token=" + encodedToken;
        }
        return clean + "/qr-menu.html?token=" + encodedToken;
    }

    private static Map<String, Object> mapCode(ResultSet rs) throws SQLException {
        Map<String, Object> q = new LinkedHashMap<>();
        String token = rs.getString("token");
        String publicUrl = buildPublicQrUrl(resolveAuthoritativePublicBaseUrl(), token);
        q.put("id", rs.getLong("id"));
        q.put("restaurantId", rs.getLong("restaurant_id"));
        q.put("branchId", rs.getObject("branch_id", Long.class));
        q.put("scope", rs.getString("scope"));
        q.put("tableId", rs.getObject("table_id", Long.class));
        q.put("tableNumber", rs.getString("table_number"));
        q.put("token", token);
        q.put("publicUrl", publicUrl);
        q.put("active", rs.getBoolean("is_active"));
        q.put("isActive", rs.getBoolean("is_active"));
        q.put("scanCount", rs.getLong("scan_count"));
        q.put("simulatedScans", rs.getLong("scan_count"));
        q.put("createdAt", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
        q.put("updatedAt", rs.getTimestamp("updated_at") != null ? rs.getTimestamp("updated_at").toString() : null);
        return q;
    }

    private static String newQrToken() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return HexFormat.of().formatHex(bytes);
    }

    record CustomerSessionResult(String cookieToken, Map<String, Object> payload) {}
    private record CustomerSession(
        long id, long restaurantId, Long branchId, long qrCodeId, Long tableId, Long customerId,
        Long diningSessionId, String customerName, String customerPhone, Timestamp createdAt
    ) {}
}
