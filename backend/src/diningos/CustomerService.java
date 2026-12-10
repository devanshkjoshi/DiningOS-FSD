package diningos;

import java.sql.*;
import java.util.*;

final class CustomerService {
    private CustomerService() {}

    static Map<String, Object> list(long restaurantId, Map<String, String> query) throws Exception {
        int page = POSValidation.queryInt(query, "page", 1);
        int limit = Math.min(POSValidation.queryInt(query, "limit", 25), 100);
        int offset = (page - 1) * limit;
        String search = POSValidation.optionalQuery(query, "search");
        boolean includeInactive = "true".equalsIgnoreCase(query.get("includeInactive"));

        StringBuilder where = new StringBuilder(" FROM customers WHERE restaurant_id=?");
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (!includeInactive) where.append(" AND is_active=1");
        if (search != null) {
            where.append(" AND (name LIKE ? OR phone LIKE ? OR email LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }

        try (Connection c = Database.getConnection()) {
            long total;
            try (PreparedStatement ps = c.prepareStatement("SELECT COUNT(*)" + where)) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    total = rs.getLong(1);
                }
            }
            List<Map<String, Object>> customers = new ArrayList<>();
            List<Object> dataParams = new ArrayList<>(params);
            dataParams.add(limit);
            dataParams.add(offset);
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT id, name, phone, email, notes, total_visits, lifetime_spend, last_visit_at, is_active, created_at"
                    + where + " ORDER BY last_visit_at DESC, id DESC LIMIT ? OFFSET ?")) {
                POSValidation.bind(ps, dataParams);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) customers.add(mapCustomer(rs));
                }
            }
            Map<String, Object> pagination = Map.of(
                "page", page, "limit", limit, "total", total,
                "totalPages", total == 0 ? 0 : (int) Math.ceil((double) total / limit)
            );
            return Map.of("customers", customers, "pagination", pagination);
        }
    }

    static Map<String, Object> detail(long restaurantId, long customerId) throws Exception {
        try (Connection c = Database.getConnection()) {
            Map<String, Object> customer = getById(c, restaurantId, customerId);
            List<Map<String, Object>> orders = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT id, order_number, fulfillment_type, status, total_amount, created_at
                    FROM orders WHERE restaurant_id=? AND customer_id=?
                    ORDER BY created_at DESC LIMIT 20
                    """)) {
                ps.setLong(1, restaurantId);
                ps.setLong(2, customerId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> o = new LinkedHashMap<>();
                        o.put("id", rs.getLong("id"));
                        o.put("orderNumber", rs.getString("order_number"));
                        o.put("orderType", rs.getString("fulfillment_type"));
                        o.put("status", rs.getString("status"));
                        o.put("totalAmount", rs.getBigDecimal("total_amount"));
                        o.put("createdAt", rs.getTimestamp("created_at").toString());
                        orders.add(o);
                    }
                }
            }
            customer.put("orders", orders);
            return customer;
        }
    }

    static Map<String, Object> create(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 120);
        String phone = CustomerLedger.normalizePhone(POSValidation.requiredString(body, "phone", 30));
        if (phone.length() < 7) throw new POSException.BadRequest("A valid phone number is required.");
        String email = POSValidation.optionalString(body, "email", 190);
        String notes = POSValidation.optionalString(body, "notes", 2000);

        return Database.inTransaction(c -> {
            long id;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO customers (restaurant_id, name, phone, email, notes, is_active)
                    VALUES (?, ?, ?, ?, ?, 1)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setString(2, name);
                ps.setString(3, phone);
                if (email == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, email);
                if (notes == null) ps.setNull(5, Types.VARCHAR); else ps.setString(5, notes);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    keys.next();
                    id = keys.getLong(1);
                }
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "customer.created", "customer", id, "Customer created: " + name, ip);
            return getById(c, restaurantId, id);
        });
    }

    static Map<String, Object> update(AuthService.UserSession user, long customerId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 120);
        String phone = CustomerLedger.normalizePhone(POSValidation.requiredString(body, "phone", 30));
        if (phone.length() < 7) throw new POSException.BadRequest("A valid phone number is required.");
        String email = POSValidation.optionalString(body, "email", 190);
        String notes = POSValidation.optionalString(body, "notes", 2000);
        boolean active = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE customers SET name=?, phone=?, email=?, notes=?, is_active=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                ps.setString(1, name);
                ps.setString(2, phone);
                if (email == null) ps.setNull(3, Types.VARCHAR); else ps.setString(3, email);
                if (notes == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, notes);
                ps.setBoolean(5, active);
                ps.setLong(6, customerId);
                ps.setLong(7, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Customer not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "customer.updated", "customer", customerId, "Customer updated: " + name, ip);
            return getById(c, restaurantId, customerId);
        });
    }

    static void deactivate(AuthService.UserSession user, long customerId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE customers SET is_active=0 WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, customerId);
                ps.setLong(2, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Customer not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "customer.deactivated", "customer", customerId, "Customer deactivated", ip);
            return null;
        });
    }

    private static Map<String, Object> getById(Connection c, long restaurantId, long customerId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT id, name, phone, email, notes, total_visits, lifetime_spend, last_visit_at, is_active, created_at FROM customers WHERE id=? AND restaurant_id=?")) {
            ps.setLong(1, customerId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Customer not found.");
                return mapCustomer(rs);
            }
        }
    }

    private static Map<String, Object> mapCustomer(ResultSet rs) throws SQLException {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", rs.getLong("id"));
        m.put("name", rs.getString("name"));
        m.put("phone", rs.getString("phone"));
        m.put("email", rs.getString("email"));
        m.put("notes", rs.getString("notes"));
        m.put("visits", rs.getInt("total_visits"));
        m.put("totalVisits", rs.getInt("total_visits"));
        m.put("totalSpend", rs.getBigDecimal("lifetime_spend"));
        m.put("lifetimeSpend", rs.getBigDecimal("lifetime_spend"));
        m.put("lastVisitAt", rs.getTimestamp("last_visit_at") != null ? rs.getTimestamp("last_visit_at").toString() : null);
        m.put("isActive", rs.getBoolean("is_active"));
        m.put("createdAt", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
        return m;
    }
}
