package diningos;

import java.math.BigDecimal;
import java.security.SecureRandom;
import java.sql.*;
import java.time.LocalDate;
import java.util.*;

final class SuperAdminService {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final String ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    private static final LoginRateLimiter PUBLIC_APP_LIMITER = new LoginRateLimiter(
        6, java.time.Duration.ofMinutes(60), java.time.Duration.ofMinutes(15),
        java.time.Duration.ofMinutes(60), java.time.Clock.systemUTC()
    );

    private SuperAdminService() {}

    static Map<String, Object> dashboard() throws Exception {
        try (Connection c = Database.getConnection()) {
            long totalRestaurants = count(c, "SELECT COUNT(*) FROM restaurants");
            long activeRestaurants = count(c, "SELECT COUNT(*) FROM restaurants WHERE status='active'");
            long inactiveRestaurants = count(c, "SELECT COUNT(*) FROM restaurants WHERE status='inactive'");
            long suspendedRestaurants = count(c, "SELECT COUNT(*) FROM restaurants WHERE status='suspended'");
            long totalUsers = count(c, "SELECT COUNT(*) FROM users");
            long trialSubs = count(c, "SELECT COUNT(*) FROM restaurant_subscriptions WHERE status='trial'");
            long activeSubs = count(c, "SELECT COUNT(*) FROM restaurant_subscriptions WHERE status='active'");
            long expiredSubs = count(c, "SELECT COUNT(*) FROM restaurant_subscriptions WHERE status='expired'");

            BigDecimal platformRevenue = decimal(c, "SELECT COALESCE(SUM(amount),0) FROM platform_payments WHERE status='paid'");
            BigDecimal mrr = decimal(c, "SELECT COALESCE(SUM(amount),0) FROM restaurant_subscriptions WHERE status='active'");

            List<Map<String, Object>> planDistribution = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT p.name, COUNT(rs.id) AS cnt
                    FROM subscription_plans p
                    LEFT JOIN restaurant_subscriptions rs ON rs.plan_id = p.id AND rs.status IN ('trial','active')
                    GROUP BY p.id, p.name ORDER BY p.price ASC
                    """);
                 ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    planDistribution.add(Map.of("plan", rs.getString("name"), "count", rs.getLong("cnt")));
                }
            }

            List<Map<String, Object>> restaurantGrowth = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT DATE_FORMAT(created_at, '%Y-%m') AS month_key, COUNT(*) AS cnt
                    FROM restaurants GROUP BY month_key ORDER BY month_key DESC LIMIT 6
                    """);
                 ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    restaurantGrowth.add(Map.of("month", rs.getString("month_key"), "count", rs.getLong("cnt")));
                }
            }

            @SuppressWarnings("unchecked")
            List<Map<String, Object>> recentAudit = (List<Map<String, Object>>) AuditService.list(null, Map.of("limit", "10")).get("logs");

            Map<String, Object> summary = new LinkedHashMap<>();
            summary.put("totalRestaurants", totalRestaurants);
            summary.put("activeRestaurants", activeRestaurants);
            summary.put("inactiveRestaurants", inactiveRestaurants);
            summary.put("suspendedRestaurants", suspendedRestaurants);
            summary.put("totalUsers", totalUsers);
            summary.put("trialSubscriptions", trialSubs);
            summary.put("activeSubscriptions", activeSubs);
            summary.put("expiredSubscriptions", expiredSubs);
            summary.put("platformRevenue", platformRevenue);
            summary.put("monthlyRecurring", mrr);

            return Map.of(
                "summary", summary,
                "planDistribution", planDistribution,
                "restaurantGrowth", restaurantGrowth,
                "recentActivity", recentAudit
            );
        }
    }

    static Map<String, Object> listPlans() throws Exception {
        try (Connection c = Database.getConnection();
             PreparedStatement ps = c.prepareStatement("SELECT * FROM subscription_plans ORDER BY price ASC, id ASC");
             ResultSet rs = ps.executeQuery()) {
            List<Map<String, Object>> plans = new ArrayList<>();
            while (rs.next()) {
                Map<String, Object> p = new LinkedHashMap<>();
                p.put("id", rs.getLong("id"));
                p.put("name", rs.getString("name"));
                p.put("code", rs.getString("code"));
                p.put("price", rs.getBigDecimal("price"));
                p.put("billingCycle", rs.getString("billing_cycle"));
                p.put("durationDays", rs.getInt("duration_days"));
                p.put("trialDays", rs.getInt("trial_days"));
                p.put("maxBranches", rs.getInt("max_branches"));
                p.put("maxUsers", rs.getInt("max_users"));
                p.put("featuresJson", rs.getString("features_json"));
                p.put("status", rs.getBoolean("is_active") ? "active" : "inactive");
                p.put("isActive", rs.getBoolean("is_active"));
                plans.add(p);
            }
            return Map.of("plans", plans);
        }
    }

    static Map<String, Object> savePlan(AuthService.UserSession actor, Long id, Map<String, Object> body, String ip)
            throws Exception {
        String name = POSValidation.requiredString(body, "name", 80);
        String code = POSValidation.requiredString(body, "code", 40).toUpperCase(Locale.ROOT);
        BigDecimal price = POSValidation.requiredDecimal(body, "price");
        POSBilling.validateMoney(price, "Price");
        String cycle = POSValidation.requiredString(body, "billingCycle", 20);
        if (!Set.of("trial", "monthly", "annual").contains(cycle)) {
            throw new POSException.BadRequest("Billing cycle must be trial, monthly, or annual.");
        }
        int durationDays = POSValidation.requiredPositiveInteger(body, "durationDays");
        Integer trialDays = HttpUtil.optionalInt(body, "trialDays");
        Integer maxBranches = HttpUtil.optionalInt(body, "maxBranches");
        Integer maxUsers = HttpUtil.optionalInt(body, "maxUsers");
        String features = POSValidation.optionalString(body, "featuresJson", 4000);
        boolean active = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            long targetId;
            if (id == null) {
                try (PreparedStatement ps = c.prepareStatement("""
                        INSERT INTO subscription_plans
                            (name, code, price, billing_cycle, duration_days, trial_days, max_branches, max_users, features_json, is_active)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """, Statement.RETURN_GENERATED_KEYS)) {
                    ps.setString(1, name);
                    ps.setString(2, code);
                    ps.setBigDecimal(3, POSBilling.money(price));
                    ps.setString(4, cycle);
                    ps.setInt(5, durationDays);
                    ps.setInt(6, trialDays == null ? 0 : Math.max(0, trialDays));
                    ps.setInt(7, maxBranches == null ? 1 : Math.max(1, maxBranches));
                    ps.setInt(8, maxUsers == null ? 10 : Math.max(1, maxUsers));
                    ps.setString(9, features == null ? "[]" : features);
                    ps.setBoolean(10, active);
                    ps.executeUpdate();
                    try (ResultSet keys = ps.getGeneratedKeys()) {
                        keys.next();
                        targetId = keys.getLong(1);
                    }
                }
            } else {
                targetId = id;
                try (PreparedStatement ps = c.prepareStatement("""
                        UPDATE subscription_plans
                        SET name=?, code=?, price=?, billing_cycle=?, duration_days=?, trial_days=?,
                            max_branches=?, max_users=?, features_json=?, is_active=?
                        WHERE id=?
                        """)) {
                    ps.setString(1, name);
                    ps.setString(2, code);
                    ps.setBigDecimal(3, POSBilling.money(price));
                    ps.setString(4, cycle);
                    ps.setInt(5, durationDays);
                    ps.setInt(6, trialDays == null ? 0 : Math.max(0, trialDays));
                    ps.setInt(7, maxBranches == null ? 1 : Math.max(1, maxBranches));
                    ps.setInt(8, maxUsers == null ? 10 : Math.max(1, maxUsers));
                    ps.setString(9, features == null ? "[]" : features);
                    ps.setBoolean(10, active);
                    ps.setLong(11, targetId);
                    if (ps.executeUpdate() == 0) throw new POSException.NotFound("Plan not found.");
                }
            }
            AuditService.log(c, null, null, actor.id(), "platform.plan_saved", "subscription_plan", targetId,
                "Saved plan " + name, ip);
            return Map.of("id", targetId, "name", name, "code", code, "price", price);
        });
    }

    static Map<String, Object> listSubscriptions(Map<String, String> query) throws Exception {
        String status = POSValidation.allowedQuery(query, "status",
            Set.of("trial", "active", "past_due", "expired", "cancelled"));
        StringBuilder sql = new StringBuilder("""
            SELECT rs.id, rs.restaurant_id, r.name AS restaurant_name, rs.plan_id, p.name AS plan_name,
                   rs.status, rs.starts_at, rs.renews_at, rs.ends_at, rs.amount, rs.auto_renew
            FROM restaurant_subscriptions rs
            JOIN restaurants r ON r.id = rs.restaurant_id
            JOIN subscription_plans p ON p.id = rs.plan_id
            WHERE 1=1
            """);
        List<Object> params = new ArrayList<>();
        if (status != null) {
            sql.append(" AND rs.status=?");
            params.add(status);
        }
        sql.append(" ORDER BY rs.renews_at ASC, rs.id DESC");
        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> subs = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> s = new LinkedHashMap<>();
                    s.put("id", rs.getLong("id"));
                    s.put("restaurantId", rs.getLong("restaurant_id"));
                    s.put("restaurant", rs.getString("restaurant_name"));
                    s.put("planId", rs.getLong("plan_id"));
                    s.put("plan", rs.getString("plan_name"));
                    s.put("status", rs.getString("status"));
                    s.put("startsAt", rs.getDate("starts_at").toString());
                    s.put("renewal", rs.getDate("renews_at").toString());
                    s.put("renewsAt", rs.getDate("renews_at").toString());
                    s.put("endsAt", rs.getDate("ends_at") != null ? rs.getDate("ends_at").toString() : null);
                    s.put("amount", rs.getBigDecimal("amount"));
                    s.put("autoRenew", rs.getBoolean("auto_renew"));
                    subs.add(s);
                }
            }
            return Map.of("subscriptions", subs);
        }
    }

    static Map<String, Object> assignOrUpdateSubscription(
        AuthService.UserSession actor, Long subId, Map<String, Object> body, String ip
    ) throws Exception {
        return Database.inTransaction(c -> {
            if (subId == null) {
                long restaurantId = POSValidation.requiredPositiveId(body, "restaurantId");
                long planId = POSValidation.requiredPositiveId(body, "planId");
                BigDecimal amount;
                int duration;
                String cycle;
                try (PreparedStatement pps = c.prepareStatement(
                        "SELECT price, duration_days, billing_cycle FROM subscription_plans WHERE id=? AND is_active=1")) {
                    pps.setLong(1, planId);
                    try (ResultSet rs = pps.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Active plan not found.");
                        amount = rs.getBigDecimal("price");
                        duration = rs.getInt("duration_days");
                        cycle = rs.getString("billing_cycle");
                    }
                }
                LocalDate start = LocalDate.now();
                LocalDate renew = start.plusDays(Math.max(1, duration));
                String status = "trial".equals(cycle) ? "trial" : "active";
                long newId;
                try (PreparedStatement ins = c.prepareStatement("""
                        INSERT INTO restaurant_subscriptions
                            (restaurant_id, plan_id, status, starts_at, renews_at, amount, auto_renew)
                        VALUES (?, ?, ?, ?, ?, ?, 1)
                        """, Statement.RETURN_GENERATED_KEYS)) {
                    ins.setLong(1, restaurantId);
                    ins.setLong(2, planId);
                    ins.setString(3, status);
                    ins.setDate(4, java.sql.Date.valueOf(start));
                    ins.setDate(5, java.sql.Date.valueOf(renew));
                    ins.setBigDecimal(6, amount);
                    ins.executeUpdate();
                    try (ResultSet keys = ins.getGeneratedKeys()) {
                        keys.next();
                        newId = keys.getLong(1);
                    }
                }
                if (amount.signum() > 0) {
                    createPlatformInvoice(c, restaurantId, newId, amount, renew);
                }
                AuditService.log(c, restaurantId, null, actor.id(), "platform.subscription_created",
                    "restaurant_subscription", newId, "Assigned plan #" + planId, ip);
                return Map.of("id", newId, "status", status, "renewsAt", renew.toString());
            } else {
                long restId;
                long curPlanId;
                BigDecimal curAmount;
                LocalDate curRenews;
                LocalDate curEnds;
                boolean curAutoRenew;
                try (PreparedStatement cur = c.prepareStatement("""
                        SELECT restaurant_id, plan_id, amount, auto_renew, renews_at, ends_at
                        FROM restaurant_subscriptions WHERE id=? FOR UPDATE
                        """)) {
                    cur.setLong(1, subId);
                    try (ResultSet rs = cur.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Subscription not found.");
                        restId = rs.getLong("restaurant_id");
                        curPlanId = rs.getLong("plan_id");
                        curAmount = rs.getBigDecimal("amount");
                        curAutoRenew = rs.getBoolean("auto_renew");
                        curRenews = rs.getDate("renews_at") != null ? rs.getDate("renews_at").toLocalDate() : LocalDate.now();
                        curEnds = rs.getDate("ends_at") != null ? rs.getDate("ends_at").toLocalDate() : null;
                    }
                }

                Long requestedRest = HttpUtil.optionalPositiveId(body, "restaurantId");
                if (requestedRest != null && !requestedRest.equals(restId)) {
                    throw new POSException.Conflict("Subscription does not belong to the specified restaurant.");
                }
                Long reqPlanId = HttpUtil.optionalPositiveId(body, "planId");
                long planId = reqPlanId != null ? reqPlanId : curPlanId;
                BigDecimal planDefaultPrice = curAmount;
                if (reqPlanId != null) {
                    try (PreparedStatement pps = c.prepareStatement(
                            "SELECT price FROM subscription_plans WHERE id=?")) {
                        pps.setLong(1, planId);
                        try (ResultSet rs = pps.executeQuery()) {
                            if (!rs.next()) throw new POSException.NotFound("Selected subscription plan not found.");
                            planDefaultPrice = rs.getBigDecimal("price");
                        }
                    }
                }
                BigDecimal reqAmount = HttpUtil.optionalDecimal(body, "amount", 2);
                BigDecimal finalAmount = reqAmount != null
                    ? POSBilling.money(reqAmount)
                    : (reqPlanId != null && !reqPlanId.equals(curPlanId) ? POSBilling.money(planDefaultPrice) : curAmount);
                if (finalAmount.signum() < 0) {
                    throw new POSException.BadRequest("Subscription amount cannot be negative.");
                }

                String status = POSValidation.requiredString(body, "status", 20);
                if (!Set.of("trial", "active", "past_due", "expired", "cancelled").contains(status)) {
                    throw new POSException.BadRequest("Invalid subscription status.");
                }
                boolean autoRenew = HttpUtil.booleanOrDefault(body, "autoRenew", curAutoRenew);
                LocalDate renewsAt = body.containsKey("renewsAt")
                    ? parseOptionalDate(POSValidation.optionalString(body, "renewsAt", 20), "renewsAt")
                    : curRenews;
                if (renewsAt == null) renewsAt = curRenews;
                LocalDate endsAt = body.containsKey("endsAt")
                    ? parseOptionalDate(POSValidation.optionalString(body, "endsAt", 20), "endsAt")
                    : curEnds;
                if (endsAt != null && renewsAt != null && endsAt.isBefore(renewsAt.minusYears(10))) {
                    throw new POSException.BadRequest("End date is invalid.");
                }

                try (PreparedStatement upd = c.prepareStatement("""
                        UPDATE restaurant_subscriptions
                        SET plan_id=?, status=?, amount=?, auto_renew=?, renews_at=?, ends_at=?
                        WHERE id=?
                        """)) {
                    upd.setLong(1, planId);
                    upd.setString(2, status);
                    upd.setBigDecimal(3, finalAmount);
                    upd.setBoolean(4, autoRenew);
                    upd.setDate(5, java.sql.Date.valueOf(renewsAt));
                    if (endsAt == null) upd.setNull(6, Types.DATE); else upd.setDate(6, java.sql.Date.valueOf(endsAt));
                    upd.setLong(7, subId);
                    if (upd.executeUpdate() == 0) throw new POSException.NotFound("Subscription not found.");
                }
                AuditService.log(c, restId, null, actor.id(), "platform.subscription_updated",
                    "restaurant_subscription", subId,
                    "Updated subscription (plan=" + planId + ", status=" + status + ", amount=" + finalAmount.toPlainString() + ")",
                    ip);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("id", subId);
                out.put("restaurantId", restId);
                out.put("planId", planId);
                out.put("status", status);
                out.put("amount", finalAmount);
                out.put("autoRenew", autoRenew);
                out.put("renewsAt", renewsAt.toString());
                out.put("endsAt", endsAt != null ? endsAt.toString() : null);
                return out;
            }
        });
    }

    static Map<String, Object> listPlatformInvoicesAndPayments() throws Exception {
        try (Connection c = Database.getConnection()) {
            List<Map<String, Object>> invoices = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT pi.id, pi.restaurant_id, r.name AS restaurant_name, pi.invoice_number,
                           pi.amount, pi.tax_amount, pi.total_amount, pi.status, pi.due_date, pi.issued_at
                    FROM platform_invoices pi
                    JOIN restaurants r ON r.id = pi.restaurant_id
                    ORDER BY pi.issued_at DESC, pi.id DESC
                    """);
                 ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("id", rs.getLong("id"));
                    row.put("invoiceNumber", rs.getString("invoice_number"));
                    row.put("restaurantId", rs.getLong("restaurant_id"));
                    row.put("restaurant", rs.getString("restaurant_name"));
                    row.put("amount", rs.getBigDecimal("total_amount"));
                    row.put("status", rs.getString("status"));
                    row.put("dueDate", rs.getDate("due_date").toString());
                    row.put("date", rs.getTimestamp("issued_at").toString());
                    invoices.add(row);
                }
            }
            List<Map<String, Object>> payments = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT pp.id, pp.restaurant_id, r.name AS restaurant_name, pp.platform_invoice_id,
                           pi.invoice_number, pp.payment_method, pp.amount, pp.reference_number,
                           pp.status, pp.paid_at
                    FROM platform_payments pp
                    JOIN restaurants r ON r.id = pp.restaurant_id
                    JOIN platform_invoices pi ON pi.id = pp.platform_invoice_id
                    ORDER BY pp.paid_at DESC, pp.id DESC
                    """);
                 ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("id", rs.getLong("id"));
                    row.put("invoiceNumber", rs.getString("invoice_number"));
                    row.put("restaurant", rs.getString("restaurant_name"));
                    row.put("paymentMethod", rs.getString("payment_method"));
                    row.put("amount", rs.getBigDecimal("amount"));
                    row.put("reference", rs.getString("reference_number"));
                    row.put("status", rs.getString("status"));
                    row.put("date", rs.getTimestamp("paid_at").toString());
                    payments.add(row);
                }
            }
            return Map.of("invoices", invoices, "payments", payments);
        }
    }

    static Map<String, Object> recordPlatformPayment(AuthService.UserSession actor, Map<String, Object> body, String ip)
            throws Exception {
        long invoiceId = POSValidation.requiredPositiveId(body, "platformInvoiceId");
        String method = POSValidation.requiredString(body, "paymentMethod", 40);
        BigDecimal amount = POSValidation.requiredDecimal(body, "amount");
        POSBilling.validateMoney(amount, "Amount");
        if (amount.signum() <= 0) throw new POSException.BadRequest("Amount must be positive.");
        String reference = POSValidation.optionalString(body, "referenceNumber", 100);

        return Database.inTransaction(c -> {
            long restaurantId;
            BigDecimal total;
            String invStatus;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT restaurant_id, total_amount, status FROM platform_invoices WHERE id=? FOR UPDATE")) {
                ps.setLong(1, invoiceId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Platform invoice not found.");
                    restaurantId = rs.getLong("restaurant_id");
                    total = rs.getBigDecimal("total_amount");
                    invStatus = rs.getString("status");
                }
            }
            if ("void".equals(invStatus) || "paid".equals(invStatus)) {
                throw new POSException.Conflict("Invoice is already " + invStatus + ".");
            }
            long payId;
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO platform_payments
                        (restaurant_id, platform_invoice_id, payment_method, amount, reference_number, status, recorded_by)
                    VALUES (?, ?, ?, ?, ?, 'paid', ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ins.setLong(1, restaurantId);
                ins.setLong(2, invoiceId);
                ins.setString(3, method);
                ins.setBigDecimal(4, amount);
                ins.setString(5, reference);
                ins.setLong(6, actor.id());
                ins.executeUpdate();
                try (ResultSet keys = ins.getGeneratedKeys()) {
                    keys.next();
                    payId = keys.getLong(1);
                }
            }
            if (amount.compareTo(total) >= 0) {
                try (PreparedStatement upd = c.prepareStatement("UPDATE platform_invoices SET status='paid' WHERE id=?")) {
                    upd.setLong(1, invoiceId);
                    upd.executeUpdate();
                }
            }
            AuditService.log(c, restaurantId, null, actor.id(), "platform.payment_recorded",
                "platform_payment", payId, "Platform payment of " + amount.toPlainString(), ip);
            return Map.of("paymentId", payId, "platformInvoiceId", invoiceId, "amount", amount);
        });
    }

    static Map<String, Object> listApplications(Map<String, String> query) throws Exception {
        String status = POSValidation.allowedQuery(query, "status", Set.of("pending", "approved", "rejected"));
        StringBuilder sql = new StringBuilder("""
            SELECT a.*, p.name AS plan_name
            FROM restaurant_applications a
            LEFT JOIN subscription_plans p ON p.id = a.requested_plan_id
            WHERE 1=1
            """);
        List<Object> params = new ArrayList<>();
        if (status != null) {
            sql.append(" AND a.status=?");
            params.add(status);
        }
        sql.append(" ORDER BY a.created_at DESC, a.id DESC");
        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> apps = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("id", rs.getLong("id"));
                    row.put("referenceCode", rs.getString("reference_code"));
                    row.put("restaurantName", rs.getString("restaurant_name"));
                    row.put("businessEmail", rs.getString("business_email"));
                    row.put("phone", rs.getString("phone"));
                    row.put("applicantName", rs.getString("applicant_name"));
                    row.put("applicantEmail", rs.getString("applicant_email"));
                    row.put("plan", rs.getString("plan_name"));
                    row.put("status", rs.getString("status"));
                    row.put("reviewNotes", rs.getString("review_notes"));
                    row.put("createdRestaurantId", rs.getObject("created_restaurant_id", Long.class));
                    row.put("createdAt", rs.getTimestamp("created_at").toString());
                    apps.add(row);
                }
            }
            return Map.of("applications", apps);
        }
    }

    static Map<String, Object> reviewApplication(
        AuthService.UserSession actor, long appId, Map<String, Object> body, String ip
    ) throws Exception {
        String decision = POSValidation.requiredString(body, "decision", 20);
        if (!Set.of("approved", "rejected").contains(decision)) {
            throw new POSException.BadRequest("Decision must be approved or rejected.");
        }
        String notes = POSValidation.optionalString(body, "reviewNotes", 1000);

        return Database.inTransaction(c -> {
            String rName, bEmail, phone, addr, tax, curr, aName, aEmail, aPhone, planName, refCode;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT a.*, p.name AS plan_name
                    FROM restaurant_applications a
                    LEFT JOIN subscription_plans p ON p.id = a.requested_plan_id
                    WHERE a.id=? FOR UPDATE
                    """)) {
                ps.setLong(1, appId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Application not found.");
                    if (!"pending".equals(rs.getString("status")) || rs.getObject("created_restaurant_id") != null) {
                        throw new POSException.Conflict("Application has already been reviewed.");
                    }
                    refCode = rs.getString("reference_code");
                    rName = rs.getString("restaurant_name");
                    bEmail = rs.getString("business_email");
                    phone = rs.getString("phone");
                    addr = rs.getString("address");
                    tax = rs.getString("tax_number");
                    curr = rs.getString("currency_code");
                    aName = rs.getString("applicant_name");
                    aEmail = rs.getString("applicant_email");
                    aPhone = rs.getString("applicant_phone");
                    planName = rs.getString("plan_name");
                }
            }

            RestaurantService.CreatedRestaurant provisioned = "approved".equals(decision)
                ? RestaurantService.createInTx(
                    c, rName, bEmail, phone, addr, tax, curr, aName, aEmail, aPhone, planName, actor.id(), ip)
                : null;

            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE restaurant_applications
                    SET status=?, review_notes=?, reviewed_by=?, reviewed_at=NOW(), created_restaurant_id=?
                    WHERE id=? AND status='pending'
                    """)) {
                upd.setString(1, decision);
                upd.setString(2, notes);
                upd.setLong(3, actor.id());
                if (provisioned == null) upd.setNull(4, Types.BIGINT);
                else upd.setLong(4, provisioned.restaurantId());
                upd.setLong(5, appId);
                if (upd.executeUpdate() == 0) throw new POSException.Conflict("Application already processed.");
            }
            AuditService.log(c, provisioned != null ? provisioned.restaurantId() : null, null, actor.id(),
                "platform.application_" + decision, "restaurant_application", appId,
                "Application " + decision, ip);
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("id", appId);
            out.put("referenceCode", refCode);
            out.put("status", decision);
            if (provisioned != null) {
                out.put("restaurantId", provisioned.restaurantId());
                out.put("adminEmail", aEmail);
                out.put("temporaryPassword", provisioned.temporaryPassword());
                out.put("showTemporaryPasswordOnce", true);
            }
            return out;
        });
    }

    static Map<String, Object> publicApplicationConfig() throws Exception {
        try (Connection c = Database.getConnection()) {
            Map<String, Object> systemCfg = readSettingsGroup(c, "system");
            Map<String, Object> generalCfg = readSettingsGroup(c, "general");
            Map<String, Object> brandingCfg = readSettingsGroup(c, "branding");
            boolean open = Boolean.TRUE.equals(systemCfg.get("allowNewRegistrations"));

            List<Map<String, Object>> plans = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT id, name, code, billing_cycle, price, duration_days, max_branches, max_users
                    FROM subscription_plans WHERE is_active=1 ORDER BY price ASC, id ASC
                    """);
                 ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> p = new LinkedHashMap<>();
                    p.put("id", rs.getLong("id"));
                    p.put("name", rs.getString("name"));
                    p.put("code", rs.getString("code"));
                    p.put("billingCycle", rs.getString("billing_cycle"));
                    p.put("price", rs.getBigDecimal("price"));
                    p.put("durationDays", rs.getInt("duration_days"));
                    p.put("maxBranches", rs.getInt("max_branches"));
                    p.put("maxUsers", rs.getInt("max_users"));
                    plans.add(p);
                }
            }
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("allowNewRegistrations", open);
            out.put("defaultTrialDays", generalCfg.get("defaultTrialDays"));
            out.put("defaultCurrency", generalCfg.get("defaultCurrency"));
            out.put("platformName", brandingCfg.get("platformName"));
            out.put("plans", plans);
            return out;
        }
    }

    static Map<String, Object> submitPublicApplication(Map<String, Object> body, String ip) throws Exception {
        String restaurantName = POSValidation.requiredString(body, "restaurantName", 150);
        String businessEmail = POSValidation.requiredString(body, "businessEmail", 190).toLowerCase(Locale.ROOT);
        String phone = POSValidation.requiredString(body, "phone", 30);
        String address = POSValidation.requiredString(body, "address", 2000);
        String taxNumber = POSValidation.optionalString(body, "taxNumber", 60);
        String currencyCode = POSValidation.optionalString(body, "currencyCode", 3);
        if (currencyCode == null || currencyCode.isBlank()) currencyCode = "INR";
        currencyCode = currencyCode.toUpperCase(Locale.ROOT);
        if (!currencyCode.matches("^[A-Z]{3}$")) {
            throw new POSException.BadRequest("Currency code must be a 3-letter ISO code.");
        }
        String applicantName = POSValidation.requiredString(body, "applicantName", 120);
        String applicantEmail = POSValidation.requiredString(body, "applicantEmail", 190).toLowerCase(Locale.ROOT);
        String applicantPhone = POSValidation.optionalString(body, "applicantPhone", 30);
        Long planId = HttpUtil.optionalPositiveId(body, "requestedPlanId");

        if (!businessEmail.contains("@") || !applicantEmail.contains("@")) {
            throw new POSException.BadRequest("Valid business and applicant email addresses are required.");
        }
        final String finalCurrency = currencyCode;
        if (PUBLIC_APP_LIMITER.isBlocked("app:" + applicantEmail, ip)) {
            throw new Authorization.AuthorizationException(
                429, "RATE_LIMITED", "Too many applications submitted recently. Please wait and try again.");
        }
        PUBLIC_APP_LIMITER.recordFailure("app:" + applicantEmail, ip);

        return Database.inTransaction(c -> {
            Map<String, Object> systemCfg = readSettingsGroup(c, "system");
            if (!Boolean.TRUE.equals(systemCfg.get("allowNewRegistrations"))) {
                throw new POSException.Conflict("New restaurant registrations are currently closed.");
            }
            if (planId != null) {
                try (PreparedStatement pps = c.prepareStatement(
                        "SELECT id FROM subscription_plans WHERE id=? AND is_active=1")) {
                    pps.setLong(1, planId);
                    try (ResultSet rs = pps.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Selected subscription plan was not found.");
                    }
                }
            }
            try (PreparedStatement dup = c.prepareStatement("""
                    SELECT id FROM restaurant_applications
                    WHERE status='pending' AND (LOWER(business_email)=? OR LOWER(applicant_email)=?)
                    LIMIT 1
                    """)) {
                dup.setString(1, businessEmail);
                dup.setString(2, applicantEmail);
                try (ResultSet rs = dup.executeQuery()) {
                    if (rs.next()) {
                        throw new POSException.Conflict("A pending application already exists for this email address.");
                    }
                }
            }

            String referenceCode = "APP-" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(Locale.ROOT);
            long id;
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO restaurant_applications (
                        reference_code, restaurant_name, business_email, phone, address, tax_number,
                        currency_code, applicant_name, applicant_email, applicant_phone, requested_plan_id, status
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ins.setString(1, referenceCode);
                ins.setString(2, restaurantName);
                ins.setString(3, businessEmail);
                ins.setString(4, phone);
                ins.setString(5, address);
                if (taxNumber == null) ins.setNull(6, Types.VARCHAR); else ins.setString(6, taxNumber);
                ins.setString(7, finalCurrency);
                ins.setString(8, applicantName);
                ins.setString(9, applicantEmail);
                if (applicantPhone == null) ins.setNull(10, Types.VARCHAR); else ins.setString(10, applicantPhone);
                if (planId == null) ins.setNull(11, Types.BIGINT); else ins.setLong(11, planId);
                ins.executeUpdate();
                try (ResultSet keys = ins.getGeneratedKeys()) {
                    keys.next();
                    id = keys.getLong(1);
                }
            }
            NotificationService.notify(c, null, null, null, "super_admin",
                "application_submitted",
                "New restaurant application " + referenceCode,
                restaurantName + " submitted a registration application.",
                "restaurant_application", id);
            AuditService.log(c, null, null, null, "public.application_submitted", "restaurant_application", id,
                "Submitted application " + referenceCode + " for " + restaurantName, ip);

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("id", id);
            out.put("referenceCode", referenceCode);
            out.put("restaurantName", restaurantName);
            out.put("status", "pending");
            return out;
        });
    }

    static Map<String, Object> lookupPublicApplicationStatus(String referenceCode, String email, String ip)
            throws Exception {
        String code = referenceCode == null ? "" : referenceCode.trim().toUpperCase(Locale.ROOT);
        String normEmail = email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
        if (code.isBlank() || normEmail.isBlank()) {
            throw new POSException.BadRequest("Reference code and email address are required.");
        }
        if (PUBLIC_APP_LIMITER.isBlocked("app-status:" + normEmail, ip)) {
            throw new Authorization.AuthorizationException(429, "RATE_LIMITED", "Too many lookup attempts.");
        }
        PUBLIC_APP_LIMITER.recordFailure("app-status:" + normEmail, ip);

        try (Connection c = Database.getConnection();
             PreparedStatement ps = c.prepareStatement("""
                 SELECT a.reference_code, a.restaurant_name, a.status, a.review_notes,
                        a.created_at, a.reviewed_at, p.name AS plan_name
                 FROM restaurant_applications a
                 LEFT JOIN subscription_plans p ON p.id = a.requested_plan_id
                 WHERE a.reference_code=? AND (LOWER(a.business_email)=? OR LOWER(a.applicant_email)=?)
                 LIMIT 1
                 """)) {
            ps.setString(1, code);
            ps.setString(2, normEmail);
            ps.setString(3, normEmail);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) {
                    throw new POSException.NotFound("No matching application found for that reference code and email.");
                }
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("referenceCode", rs.getString("reference_code"));
                out.put("restaurantName", rs.getString("restaurant_name"));
                out.put("plan", rs.getString("plan_name"));
                out.put("status", rs.getString("status"));
                out.put("reviewNotes", rs.getString("review_notes"));
                out.put("createdAt", rs.getTimestamp("created_at").toString());
                out.put("reviewedAt", rs.getTimestamp("reviewed_at") != null ? rs.getTimestamp("reviewed_at").toString() : null);
                return out;
            }
        }
    }

    static Map<String, Object> listPlatformUsers(Map<String, String> query) throws Exception {
        String role = POSValidation.allowedQuery(query, "role",
            Set.of("super_admin", "restaurant_admin", "cashier", "kitchen_staff"));
        String status = POSValidation.allowedQuery(query, "status", Set.of("active", "inactive", "locked"));
        String search = POSValidation.optionalQuery(query, "search");
        boolean adminsOnly = "true".equalsIgnoreCase(query.get("adminsOnly"));

        StringBuilder sql = new StringBuilder("""
            SELECT u.id, u.full_name, u.email, u.phone, u.status, u.must_change_password,
                   u.last_login_at, u.restaurant_id, rest.name AS restaurant_name, r.name AS role_name
            FROM users u
            JOIN roles r ON r.id = u.role_id
            LEFT JOIN restaurants rest ON rest.id = u.restaurant_id
            WHERE 1=1
            """);
        List<Object> params = new ArrayList<>();
        if (adminsOnly) sql.append(" AND r.name='super_admin'");
        if (role != null) { sql.append(" AND r.name=?"); params.add(role); }
        if (status != null) { sql.append(" AND u.status=?"); params.add(status); }
        if (search != null) {
            sql.append(" AND (u.full_name LIKE ? OR u.email LIKE ? OR rest.name LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }
        sql.append(" ORDER BY u.id DESC LIMIT 200");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> users = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> u = new LinkedHashMap<>();
                    u.put("id", rs.getLong("id"));
                    u.put("name", rs.getString("full_name"));
                    u.put("email", rs.getString("email"));
                    u.put("phone", rs.getString("phone"));
                    u.put("role", rs.getString("role_name"));
                    u.put("status", rs.getString("status"));
                    u.put("restaurantId", rs.getObject("restaurant_id", Long.class));
                    u.put("restaurantName", rs.getString("restaurant_name"));
                    u.put("lastLoginAt", rs.getTimestamp("last_login_at") != null ? rs.getTimestamp("last_login_at").toString() : null);
                    users.add(u);
                }
            }
            return Map.of("users", users);
        }
    }

    static Map<String, Object> createSuperAdmin(AuthService.UserSession actor, Map<String, Object> body, String ip)
            throws Exception {
        String name = POSValidation.requiredString(body, "fullName", 120);
        String email = POSValidation.requiredString(body, "email", 190).toLowerCase(Locale.ROOT);
        String phone = POSValidation.optionalString(body, "phone", 30);
        char[] temp = generateTemp();
        String hash;
        try { hash = PasswordUtil.hash(temp); } finally { /* keep temp until copied below */ }
        String tempStr = new String(temp);
        Arrays.fill(temp, '\0');

        return Database.inTransaction(c -> {
            long roleId;
            try (PreparedStatement rps = c.prepareStatement("SELECT id FROM roles WHERE name='super_admin'")) {
                try (ResultSet rs = rps.executeQuery()) {
                    if (!rs.next()) throw new SQLException("super_admin role missing.");
                    roleId = rs.getLong(1);
                }
            }
            long id;
            try (PreparedStatement ins = c.prepareStatement("""
                    INSERT INTO users (restaurant_id, role_id, full_name, email, phone, password_hash, must_change_password, status)
                    VALUES (NULL, ?, ?, ?, ?, ?, 1, 'active')
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ins.setLong(1, roleId);
                ins.setString(2, name);
                ins.setString(3, email);
                ins.setString(4, phone);
                ins.setString(5, hash);
                ins.executeUpdate();
                try (ResultSet keys = ins.getGeneratedKeys()) {
                    keys.next();
                    id = keys.getLong(1);
                }
            }
            AuditService.log(c, null, null, actor.id(), "platform.super_admin_created", "user", id,
                "Created super admin " + email, ip);
            return Map.of("id", id, "email", email, "temporaryPassword", tempStr, "showTemporaryPasswordOnce", true);
        });
    }

    static Map<String, Object> updatePlatformUserStatus(
        AuthService.UserSession actor, long userId, Map<String, Object> body, String ip
    ) throws Exception {
        String status = POSValidation.requiredString(body, "status", 20);
        if (!Set.of("active", "inactive", "locked").contains(status)) {
            throw new POSException.BadRequest("Status must be active, inactive, or locked.");
        }
        if (userId == actor.id() && !"active".equals(status)) {
            throw new POSException.Conflict("You cannot deactivate your own account.");
        }
        return Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement("UPDATE users SET status=? WHERE id=?")) {
                ps.setString(1, status);
                ps.setLong(2, userId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("User not found.");
            }
            if (!"active".equals(status)) {
                try (PreparedStatement revoke = c.prepareStatement("DELETE FROM user_sessions WHERE user_id=?")) {
                    revoke.setLong(1, userId);
                    revoke.executeUpdate();
                }
            }
            AuditService.log(c, null, null, actor.id(), "platform.user_status_updated", "user", userId,
                "Status -> " + status, ip);
            return Map.of("id", userId, "status", status);
        });
    }

    static Map<String, Object> listTickets(Map<String, String> query) throws Exception {
        String status = POSValidation.allowedQuery(query, "status", Set.of("open", "in_progress", "resolved", "closed"));
        StringBuilder sql = new StringBuilder("""
            SELECT t.id, t.ticket_number, t.restaurant_id, r.name AS restaurant_name,
                   t.subject, t.description, t.priority, t.status, t.assigned_to,
                   a.full_name AS assignee_name, t.created_at, t.updated_at
            FROM support_tickets t
            LEFT JOIN restaurants r ON r.id = t.restaurant_id
            LEFT JOIN users a ON a.id = t.assigned_to
            WHERE 1=1
            """);
        List<Object> params = new ArrayList<>();
        if (status != null) { sql.append(" AND t.status=?"); params.add(status); }
        sql.append(" ORDER BY t.updated_at DESC, t.id DESC");
        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> tickets = new ArrayList<>();
            List<Long> ticketIds = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long tid = rs.getLong("id");
                    ticketIds.add(tid);
                    Map<String, Object> t = new LinkedHashMap<>();
                    t.put("id", tid);
                    t.put("ticketNumber", rs.getString("ticket_number"));
                    t.put("restaurantId", rs.getObject("restaurant_id", Long.class));
                    t.put("restaurant", rs.getString("restaurant_name") != null ? rs.getString("restaurant_name") : "Platform");
                    t.put("subject", rs.getString("subject"));
                    t.put("description", rs.getString("description"));
                    t.put("priority", rs.getString("priority"));
                    t.put("status", rs.getString("status"));
                    t.put("assignedTo", rs.getObject("assigned_to", Long.class));
                    t.put("assigneeName", rs.getString("assignee_name"));
                    t.put("createdAt", rs.getTimestamp("created_at").toString());
                    t.put("updatedAt", rs.getTimestamp("updated_at").toString());
                    t.put("messages", new ArrayList<Map<String, Object>>());
                    tickets.add(t);
                }
            }
            if (!ticketIds.isEmpty()) {
                String placeholders = String.join(",", Collections.nCopies(ticketIds.size(), "?"));
                Map<Long, List<Map<String, Object>>> messagesByTicket = new HashMap<>();
                String msgSql = """
                    SELECT m.id, m.ticket_id, m.sender_id, COALESCE(u.full_name, 'System') AS author_name,
                           m.message, m.created_at
                    FROM support_ticket_messages m
                    LEFT JOIN users u ON u.id = m.sender_id
                    WHERE m.ticket_id IN (""" + placeholders + ") ORDER BY m.created_at ASC, m.id ASC";
                try (PreparedStatement mps = c.prepareStatement(msgSql)) {
                    for (int i = 0; i < ticketIds.size(); i++) mps.setLong(i + 1, ticketIds.get(i));
                    try (ResultSet mrs = mps.executeQuery()) {
                        while (mrs.next()) {
                            long tid = mrs.getLong("ticket_id");
                            Map<String, Object> msg = new LinkedHashMap<>();
                            msg.put("id", mrs.getLong("id"));
                            msg.put("senderId", mrs.getObject("sender_id", Long.class));
                            msg.put("authorName", mrs.getString("author_name"));
                            msg.put("message", mrs.getString("message"));
                            msg.put("createdAt", mrs.getTimestamp("created_at").toString());
                            messagesByTicket.computeIfAbsent(tid, k -> new ArrayList<>()).add(msg);
                        }
                    }
                }
                for (Map<String, Object> t : tickets) {
                    t.put("messages", messagesByTicket.getOrDefault((Long) t.get("id"), List.of()));
                }
            }
            return Map.of("tickets", tickets);
        }
    }

    static Map<String, Object> createTicket(AuthService.UserSession actor, Map<String, Object> body, String ip)
            throws Exception {
        Long restaurantId = "super_admin".equals(actor.role())
            ? HttpUtil.optionalPositiveId(body, "restaurantId")
            : actor.restaurantId();
        String subject = POSValidation.requiredString(body, "subject", 180);
        String description = POSValidation.requiredString(body, "description", 4000);
        String priority = body.containsKey("priority") ? POSValidation.requiredString(body, "priority", 20) : "normal";
        if (!Set.of("low", "normal", "high", "urgent").contains(priority)) {
            throw new POSException.BadRequest("Invalid priority.");
        }
        String number = "SUP-" + UUID.randomUUID().toString().substring(0, 6).toUpperCase();
        return Database.inTransaction(c -> {
            long id;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO support_tickets (ticket_number, restaurant_id, created_by, subject, description, priority, status)
                    VALUES (?, ?, ?, ?, ?, ?, 'open')
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setString(1, number);
                if (restaurantId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, restaurantId);
                ps.setLong(3, actor.id());
                ps.setString(4, subject);
                ps.setString(5, description);
                ps.setString(6, priority);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    keys.next();
                    id = keys.getLong(1);
                }
            }
            AuditService.log(c, restaurantId, null, actor.id(), "support.ticket_created", "support_ticket", id,
                number + ": " + subject, ip);
            return Map.of("id", id, "ticketNumber", number, "status", "open");
        });
    }

    static Map<String, Object> updateTicket(AuthService.UserSession actor, long ticketId, Map<String, Object> body, String ip)
            throws Exception {
        String status = POSValidation.requiredString(body, "status", 20);
        if (!Set.of("open", "in_progress", "resolved", "closed").contains(status)) {
            throw new POSException.BadRequest("Invalid ticket status.");
        }
        String priority = body.containsKey("priority") ? POSValidation.requiredString(body, "priority", 20) : null;
        Long assignedTo = HttpUtil.optionalPositiveId(body, "assignedTo");
        String reply = POSValidation.optionalString(body, "message", 4000);

        return Database.inTransaction(c -> {
            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE support_tickets
                    SET status=?, priority=COALESCE(?, priority), assigned_to=COALESCE(?, assigned_to)
                    WHERE id=?
                    """)) {
                upd.setString(1, status);
                if (priority == null) upd.setNull(2, Types.VARCHAR); else upd.setString(2, priority);
                if (assignedTo == null) upd.setNull(3, Types.BIGINT); else upd.setLong(3, assignedTo);
                upd.setLong(4, ticketId);
                if (upd.executeUpdate() == 0) throw new POSException.NotFound("Support ticket not found.");
            }
            if (reply != null) {
                try (PreparedStatement msg = c.prepareStatement(
                        "INSERT INTO support_ticket_messages (ticket_id, sender_id, message) VALUES (?, ?, ?)")) {
                    msg.setLong(1, ticketId);
                    msg.setLong(2, actor.id());
                    msg.setString(3, reply);
                    msg.executeUpdate();
                }
            }
            AuditService.log(c, null, null, actor.id(), "support.ticket_updated", "support_ticket", ticketId,
                "Status -> " + status, ip);
            return Map.of("id", ticketId, "status", status);
        });
    }

    static Map<String, Object> broadcastNotification(AuthService.UserSession actor, Map<String, Object> body, String ip)
            throws Exception {
        Long restaurantId = HttpUtil.optionalPositiveId(body, "restaurantId");
        String targetRole = POSValidation.optionalString(body, "targetRole", 50);
        String title = POSValidation.requiredString(body, "title", 160);
        String message = POSValidation.requiredString(body, "message", 2000);

        return Database.inTransaction(c -> {
            NotificationService.notify(c, restaurantId, null, null, targetRole,
                "platform_announcement", title, message, "platform", null);
            AuditService.log(c, restaurantId, null, actor.id(), "platform.notification_sent",
                "notification", null, title, ip);
            return Map.of("sent", true, "title", title);
        });
    }

    static Map<String, Object> getPlatformSettings(String group) throws Exception {
        if (!Set.of("general", "branding", "system").contains(group)) {
            throw new POSException.BadRequest("Invalid settings group.");
        }
        try (Connection c = Database.getConnection()) {
            return readSettingsGroup(c, group);
        }
    }

    static Map<String, Object> readSettingsGroup(Connection c, String group) {
        Map<String, Object> merged = defaultSettingsFor(group);
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT settings_json FROM platform_settings WHERE setting_group=?")) {
            ps.setString(1, group);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    Map<String, Object> parsed = POSJson.parseObject(rs.getString(1));
                    if (parsed != null) merged.putAll(parsed);
                }
            }
        } catch (Exception ignored) {}
        return merged;
    }

    static Map<String, Object> savePlatformSettings(AuthService.UserSession actor, String group, Map<String, Object> body, String ip)
            throws Exception {
        if (!Set.of("general", "branding", "system").contains(group)) {
            throw new POSException.BadRequest("Invalid settings group.");
        }
        return Database.inTransaction(c -> {
            Map<String, Object> current = defaultSettingsFor(group);
            try (PreparedStatement sel = c.prepareStatement(
                    "SELECT settings_json FROM platform_settings WHERE setting_group=? FOR UPDATE")) {
                sel.setString(1, group);
                try (ResultSet rs = sel.executeQuery()) {
                    if (rs.next()) {
                        Map<String, Object> parsed = POSJson.parseObject(rs.getString(1));
                        if (parsed != null) current.putAll(parsed);
                    }
                }
            }
            Map<String, Object> updated = mergeValidatedSettings(group, current, body);
            String json = POSJson.stringify(updated);
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO platform_settings (setting_group, settings_json, updated_by)
                    VALUES (?, ?, ?)
                    ON DUPLICATE KEY UPDATE settings_json=VALUES(settings_json), updated_by=VALUES(updated_by)
                    """)) {
                ps.setString(1, group);
                ps.setString(2, json);
                ps.setLong(3, actor.id());
                ps.executeUpdate();
            }
            AuditService.log(c, null, null, actor.id(), "platform.settings_updated",
                "platform_settings", null, "Updated " + group + " settings", ip);
            return updated;
        });
    }

    private static Map<String, Object> defaultSettingsFor(String group) {
        Map<String, Object> m = new LinkedHashMap<>();
        switch (group) {
            case "general" -> {
                m.put("platformName", "DiningOS");
                m.put("supportEmail", "support@diningos.local");
                m.put("defaultCurrency", "INR");
                m.put("defaultTimezone", "Asia/Kolkata");
                m.put("taxRegistrationName", "DiningOS Platform");
                m.put("billingContact", "billing@diningos.local");
                m.put("defaultTrialDays", 15);
                m.put("gracePeriodDays", 7);
                m.put("businessAddress", "");
                m.put("legalEntityName", "DiningOS Technologies");
            }
            case "branding" -> {
                m.put("platformName", "DiningOS");
                m.put("primaryColour", "#252725");
                m.put("accentColour", "#9a7427");
                m.put("loginHeadline", "Platform operations");
                m.put("loginDescription", "Manage your DiningOS restaurant network.");
                m.put("logoPath", "");
                m.put("emailFromName", "DiningOS Platform");
                m.put("emailReplyTo", "no-reply@diningos.local");
                m.put("emailFooter", "DiningOS Platform");
            }
            case "system" -> {
                m.put("maintenanceMode", false);
                m.put("allowNewRegistrations", true);
                m.put("enforceTwoFactor", false);
                m.put("sessionDurationMinutes", 1440);
                m.put("superAdminSessionMinutes", 240);
                m.put("idleTimeoutMinutes", 30);
                m.put("failedLoginLimit", 5);
                m.put("requireQrOtpDefault", true);
                m.put("maxUploadKb", 200);
                m.put("auditRetentionDays", 365);
                m.put("backupFrequency", "daily");
                m.put("maintenanceMessage", "DiningOS platform maintenance is in progress.");
            }
            default -> {}
        }
        return m;
    }

    private static Map<String, Object> mergeValidatedSettings(
        String group, Map<String, Object> base, Map<String, Object> body
    ) {
        if (body == null) return base;
        Map<String, Object> out = new LinkedHashMap<>(base);
        switch (group) {
            case "general" -> {
                putOptString(out, body, "platformName", 120);
                putOptString(out, body, "supportEmail", 190);
                if (body.containsKey("defaultCurrency")) {
                    String cur = POSValidation.requiredString(body, "defaultCurrency", 3).toUpperCase(Locale.ROOT);
                    if (!cur.matches("^[A-Z]{3}$")) throw new POSException.BadRequest("Default currency must be a 3-letter code.");
                    out.put("defaultCurrency", cur);
                }
                putOptString(out, body, "defaultTimezone", 60);
                putOptString(out, body, "taxRegistrationName", 150);
                putOptString(out, body, "billingContact", 190);
                putIntBound(out, body, "defaultTrialDays", 1, 365);
                putIntBound(out, body, "gracePeriodDays", 0, 90);
                putOptString(out, body, "businessAddress", 500);
                putOptString(out, body, "legalEntityName", 150);
            }
            case "branding" -> {
                putOptString(out, body, "platformName", 120);
                Object rawColor = body.containsKey("primaryColour") ? body.get("primaryColour") : body.get("primaryColor");
                if (rawColor != null) {
                    String hex = String.valueOf(rawColor).trim();
                    if (!hex.matches("^#[0-9a-fA-F]{6}$")) {
                        throw new POSException.BadRequest("Primary colour must be a 6-digit hex colour (#RRGGBB).");
                    }
                    out.put("primaryColour", hex);
                }
                if (body.get("accentColour") != null) {
                    String hex = String.valueOf(body.get("accentColour")).trim();
                    if (!hex.matches("^#[0-9a-fA-F]{6}$")) {
                        throw new POSException.BadRequest("Accent colour must be a 6-digit hex colour (#RRGGBB).");
                    }
                    out.put("accentColour", hex);
                }
                putOptString(out, body, "loginHeadline", 180);
                putOptString(out, body, "loginDescription", 500);
                putOptString(out, body, "logoPath", 500);
                putOptString(out, body, "emailFromName", 120);
                putOptString(out, body, "emailReplyTo", 190);
                putOptString(out, body, "emailFooter", 500);
            }
            case "system" -> {
                if (body.containsKey("maintenanceMode")) out.put("maintenanceMode", HttpUtil.booleanOrDefault(body, "maintenanceMode", false));
                if (body.containsKey("allowNewRegistrations")) out.put("allowNewRegistrations", HttpUtil.booleanOrDefault(body, "allowNewRegistrations", true));
                if (body.containsKey("enforceTwoFactor")) out.put("enforceTwoFactor", HttpUtil.booleanOrDefault(body, "enforceTwoFactor", false));
                if (body.containsKey("requireQrOtpDefault")) out.put("requireQrOtpDefault", HttpUtil.booleanOrDefault(body, "requireQrOtpDefault", true));
                putIntBound(out, body, "sessionDurationMinutes", 15, 43200);
                putIntBound(out, body, "superAdminSessionMinutes", 15, 1440);
                putIntBound(out, body, "idleTimeoutMinutes", 5, 1440);
                putIntBound(out, body, "failedLoginLimit", 3, 20);
                putIntBound(out, body, "maxUploadKb", 32, 5120);
                putIntBound(out, body, "auditRetentionDays", 30, 3650);
                putOptString(out, body, "backupFrequency", 40);
                putOptString(out, body, "maintenanceMessage", 300);
            }
            default -> {}
        }
        return out;
    }

    private static void putOptString(Map<String, Object> out, Map<String, Object> body, String key, int maxLen) {
        if (!body.containsKey(key)) return;
        String val = POSValidation.optionalString(body, key, maxLen);
        out.put(key, val == null ? "" : val);
    }

    private static void putIntBound(Map<String, Object> out, Map<String, Object> body, String key, int min, int max) {
        if (!body.containsKey(key)) return;
        Integer v = HttpUtil.optionalInt(body, key);
        if (v == null || v < min || v > max) {
            throw new POSException.BadRequest(key + " must be between " + min + " and " + max + ".");
        }
        out.put(key, v);
    }

    private static LocalDate parseOptionalDate(String raw, String field) {
        if (raw == null || raw.isBlank()) return null;
        try {
            return LocalDate.parse(raw.trim());
        } catch (Exception e) {
            throw new POSException.BadRequest(field + " must use YYYY-MM-DD format.");
        }
    }

    static Map<String, Object> systemInfo() throws Exception {
        AppConfig cfg = AppConfig.current();
        boolean dbHealthy = false;
        try {
            Database.verifyConnection();
            dbHealthy = true;
        } catch (Exception ignored) {}
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("environment", cfg.environment());
        info.put("databaseConnected", dbHealthy);
        info.put("javaVersion", System.getProperty("java.version"));
        info.put("apiPort", cfg.apiPort());
        info.put("httpThreads", cfg.httpThreads());
        info.put("dbPoolSize", cfg.dbPoolSize());
        info.put("secureCookie", cfg.secureCookie());
        info.put("sameSite", cfg.sameSite());
        return info;
    }

    private static void createPlatformInvoice(
        Connection c, long restaurantId, long subscriptionId, BigDecimal amount, LocalDate dueDate
    ) throws SQLException {
        String num = "PINV-" + LocalDate.now().toString().replace("-", "") + "-"
            + UUID.randomUUID().toString().substring(0, 6).toUpperCase();
        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO platform_invoices
                    (restaurant_id, subscription_id, invoice_number, amount, tax_amount, total_amount, status, due_date)
                VALUES (?, ?, ?, ?, 0.00, ?, 'unpaid', ?)
                """)) {
            ps.setLong(1, restaurantId);
            ps.setLong(2, subscriptionId);
            ps.setString(3, num);
            ps.setBigDecimal(4, amount);
            ps.setBigDecimal(5, amount);
            ps.setDate(6, java.sql.Date.valueOf(dueDate));
            ps.executeUpdate();
        }
    }

    private static long count(Connection c, String sql) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql); ResultSet rs = ps.executeQuery()) {
            rs.next();
            return rs.getLong(1);
        }
    }

    private static BigDecimal decimal(Connection c, String sql) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql); ResultSet rs = ps.executeQuery()) {
            rs.next();
            BigDecimal v = rs.getBigDecimal(1);
            return v == null ? BigDecimal.ZERO : v;
        }
    }

    private static char[] generateTemp() {
        char[] p = new char[16];
        for (int i = 0; i < p.length; i++) p[i] = ALPHABET.charAt(RANDOM.nextInt(ALPHABET.length()));
        return p;
    }
}
