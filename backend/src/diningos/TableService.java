package diningos;

import java.sql.*;
import java.util.*;

final class TableService {
    private static final Set<String> VALID_STATUSES = Set.of("available", "occupied", "reserved", "inactive");

    private TableService() {}

    static Map<String, Object> list(AuthService.UserSession user, Map<String, String> query) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        String status = POSValidation.allowedQuery(query, "status", VALID_STATUSES);
        String search = POSValidation.optionalQuery(query, "search");

        StringBuilder sql = new StringBuilder("""
            SELECT t.id, t.branch_id, b.name AS branch_name, t.table_number, t.capacity,
                   t.location_label, t.status, t.created_at,
                   ds.id AS active_session_id,
                   ds.session_number AS active_session_number,
                   ds.guest_name AS active_guest_name,
                   ds.guest_phone AS active_guest_phone,
                   ds.opened_at AS active_session_opened_at,
                   (SELECT COUNT(*) FROM orders o
                    WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
                      AND o.status<>'cancelled') AS active_order_count,
                   (SELECT COALESCE(SUM(o.total_amount), 0) FROM orders o
                    WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
                      AND o.status<>'cancelled') AS session_bill_total,
                   (SELECT i.id FROM invoices i
                    WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
                      AND i.status<>'void'
                    ORDER BY i.id DESC LIMIT 1) AS active_invoice_id,
                   (SELECT i.invoice_number FROM invoices i
                    WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
                      AND i.status<>'void'
                    ORDER BY i.id DESC LIMIT 1) AS active_invoice_number,
                   (SELECT i.status FROM invoices i
                    WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
                      AND i.status<>'void'
                    ORDER BY i.id DESC LIMIT 1) AS active_invoice_status,
                   (SELECT o.id FROM orders o
                    WHERE o.table_id=t.id AND o.restaurant_id=t.restaurant_id
                      AND o.status NOT IN ('completed','cancelled')
                    ORDER BY o.id DESC LIMIT 1) AS active_order_id,
                   (SELECT o.order_number FROM orders o
                    WHERE o.table_id=t.id AND o.restaurant_id=t.restaurant_id
                      AND o.status NOT IN ('completed','cancelled')
                    ORDER BY o.id DESC LIMIT 1) AS active_order_number
            FROM dining_tables t
            LEFT JOIN branches b ON b.id = t.branch_id
            LEFT JOIN dining_sessions ds ON ds.active_table_id = t.id AND ds.status = 'active'
            WHERE t.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (branchId != null) {
            sql.append(" AND t.branch_id=?");
            params.add(branchId);
        }
        if (status != null) {
            sql.append(" AND t.status=?");
            params.add(status);
        }
        if (search != null) {
            sql.append(" AND (t.table_number LIKE ? OR t.location_label LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like);
        }
        sql.append(" ORDER BY t.table_number ASC");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> tables = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) tables.add(mapTable(rs));
            }
            return Map.of("tables", tables);
        }
    }

    static Map<String, Object> get(AuthService.UserSession user, long tableId) throws Exception {
        try (Connection c = Database.getConnection()) {
            Map<String, Object> table = getById(c, Authorization.restaurantId(user), tableId);
            Authorization.ensureBranchAccess(user, (Long) table.get("branchId"));
            return table;
        }
    }

    static Map<String, Object> create(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long requestedBranch = HttpUtil.optionalPositiveId(body, "branchId");
        long branchId = user.assignedBranchId() != null
            ? user.assignedBranchId()
            : (requestedBranch != null ? requestedBranch : Authorization.activeBranchId(user));
        if (user.assignedBranchId() != null && requestedBranch != null && !requestedBranch.equals(user.assignedBranchId())) {
            throw new Authorization.AuthorizationException(403, "BRANCH_FORBIDDEN", "Cannot create tables outside assigned branch.");
        }
        String tableNumber = POSValidation.requiredString(body, "tableNumber", 30);
        Integer capacity = POSValidation.requiredPositiveInteger(body, "capacity");
        if (capacity > 50) throw new POSException.BadRequest("Table capacity cannot exceed 50.");
        String locationLabel = body.containsKey("locationLabel")
            ? POSValidation.optionalString(body, "locationLabel", 80)
            : POSValidation.optionalString(body, "location", 80);
        String status = body.containsKey("status")
            ? POSValidation.requiredString(body, "status", 20)
            : "available";
        if (!VALID_STATUSES.contains(status)) {
            throw new POSException.BadRequest("Invalid table status.");
        }

        final Long targetBranchId = branchId;
        return Database.inTransaction(c -> {
            try (PreparedStatement bps = c.prepareStatement(
                    "SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1")) {
                bps.setLong(1, targetBranchId);
                bps.setLong(2, restaurantId);
                try (ResultSet brs = bps.executeQuery()) {
                    if (!brs.next()) throw new POSException.NotFound("Branch not found or inactive.");
                }
            }
            long id;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO dining_tables (restaurant_id, branch_id, table_number, capacity, location_label, status)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                if (targetBranchId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, targetBranchId);
                ps.setString(3, tableNumber);
                ps.setInt(4, capacity);
                if (locationLabel == null) ps.setNull(5, Types.VARCHAR); else ps.setString(5, locationLabel);
                ps.setString(6, status);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    if (!keys.next()) throw new SQLException("Table ID not generated.");
                    id = keys.getLong(1);
                }
            }
            AuditService.log(c, restaurantId, targetBranchId, user.id(),
                "table.created", "table", id, "Table created: " + tableNumber, ip);
            return getById(c, restaurantId, id);
        });
    }

    static Map<String, Object> update(AuthService.UserSession user, long tableId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String tableNumber = POSValidation.requiredString(body, "tableNumber", 30);
        Integer capacity = POSValidation.requiredPositiveInteger(body, "capacity");
        if (capacity > 50) throw new POSException.BadRequest("Table capacity cannot exceed 50.");
        String locationLabel = body.containsKey("locationLabel")
            ? POSValidation.optionalString(body, "locationLabel", 80)
            : POSValidation.optionalString(body, "location", 80);
        String status = POSValidation.requiredString(body, "status", 20);
        if (!VALID_STATUSES.contains(status)) {
            throw new POSException.BadRequest("Invalid table status.");
        }

        return Database.inTransaction(c -> {
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT id, branch_id FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, tableId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Table not found.");
                    Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                }
            }
            if (!"occupied".equals(status) && hasActiveSessionOrOrders(c, restaurantId, tableId)) {
                throw new POSException.Conflict("Table has an active dining session or open orders and cannot leave occupied status until settled.");
            }
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE dining_tables
                    SET table_number=?, capacity=?, location_label=?, status=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                ps.setString(1, tableNumber);
                ps.setInt(2, capacity);
                if (locationLabel == null) ps.setNull(3, Types.VARCHAR); else ps.setString(3, locationLabel);
                ps.setString(4, status);
                ps.setLong(5, tableId);
                ps.setLong(6, restaurantId);
                ps.executeUpdate();
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "table.updated", "table", tableId, "Table updated: " + tableNumber + " -> " + status, ip);
            return getById(c, restaurantId, tableId);
        });
    }

    static Map<String, Object> delete(AuthService.UserSession user, long tableId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        return Database.inTransaction(c -> {
            try (PreparedStatement check = c.prepareStatement(
                    "SELECT id, branch_id FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                check.setLong(1, tableId);
                check.setLong(2, restaurantId);
                try (ResultSet rs = check.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Table not found.");
                    Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                }
            }
            if (hasActiveSessionOrOrders(c, restaurantId, tableId)) {
                throw new POSException.Conflict("Cannot delete or deactivate a table with an active dining session or open orders.");
            }
            try (PreparedStatement resCheck = c.prepareStatement(
                    "SELECT COUNT(*) FROM reservations WHERE table_id=? AND restaurant_id=? AND status IN ('pending','confirmed','seated')")) {
                resCheck.setLong(1, tableId);
                resCheck.setLong(2, restaurantId);
                try (ResultSet rs = resCheck.executeQuery()) {
                    rs.next();
                    if (rs.getLong(1) > 0) {
                        throw new POSException.Conflict("Cannot remove a table with active reservations.");
                    }
                }
            }
            boolean hasOrderHistory;
            try (PreparedStatement hist = c.prepareStatement(
                    "SELECT (SELECT COUNT(*) FROM orders WHERE table_id=? AND restaurant_id=?) + (SELECT COUNT(*) FROM dining_sessions WHERE table_id=? AND restaurant_id=?)")) {
                hist.setLong(1, tableId);
                hist.setLong(2, restaurantId);
                hist.setLong(3, tableId);
                hist.setLong(4, restaurantId);
                try (ResultSet rs = hist.executeQuery()) {
                    rs.next();
                    hasOrderHistory = rs.getLong(1) > 0;
                }
            }
            if (hasOrderHistory) {
                try (PreparedStatement upd = c.prepareStatement(
                        "UPDATE dining_tables SET status='inactive' WHERE id=? AND restaurant_id=?")) {
                    upd.setLong(1, tableId);
                    upd.setLong(2, restaurantId);
                    upd.executeUpdate();
                }
            } else {
                try (PreparedStatement del = c.prepareStatement(
                        "DELETE FROM dining_tables WHERE id=? AND restaurant_id=?")) {
                    del.setLong(1, tableId);
                    del.setLong(2, restaurantId);
                    del.executeUpdate();
                }
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "table.deleted", "table", tableId,
                hasOrderHistory ? "Table deactivated (historical orders exist)" : "Table deleted", ip);
            return Map.of("archived", hasOrderHistory);
        });
    }

    private static boolean hasActiveSessionOrOrders(Connection c, long restaurantId, long tableId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT COUNT(*) FROM dining_sessions WHERE table_id=? AND restaurant_id=? AND status='active'")) {
            ps.setLong(1, tableId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                if (rs.getLong(1) > 0) return true;
            }
        }
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT COUNT(*) FROM orders WHERE table_id=? AND restaurant_id=? AND status NOT IN ('completed','cancelled')")) {
            ps.setLong(1, tableId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1) > 0;
            }
        }
    }

    private static Map<String, Object> getById(Connection c, long restaurantId, long tableId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT t.id, t.branch_id, b.name AS branch_name, t.table_number, t.capacity,
                       t.location_label, t.status, t.created_at,
                       ds.id AS active_session_id,
                       ds.session_number AS active_session_number,
                       ds.guest_name AS active_guest_name,
                       ds.guest_phone AS active_guest_phone,
                       ds.opened_at AS active_session_opened_at,
                       (SELECT COUNT(*) FROM orders o
                        WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
                          AND o.status<>'cancelled') AS active_order_count,
                       (SELECT COALESCE(SUM(o.total_amount), 0) FROM orders o
                        WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
                          AND o.status<>'cancelled') AS session_bill_total,
                       (SELECT i.id FROM invoices i
                        WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
                          AND i.status<>'void'
                        ORDER BY i.id DESC LIMIT 1) AS active_invoice_id,
                       (SELECT i.invoice_number FROM invoices i
                        WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
                          AND i.status<>'void'
                        ORDER BY i.id DESC LIMIT 1) AS active_invoice_number,
                       (SELECT i.status FROM invoices i
                        WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
                          AND i.status<>'void'
                        ORDER BY i.id DESC LIMIT 1) AS active_invoice_status,
                       (SELECT o.id FROM orders o
                        WHERE o.table_id=t.id AND o.restaurant_id=t.restaurant_id
                          AND o.status NOT IN ('completed','cancelled')
                        ORDER BY o.id DESC LIMIT 1) AS active_order_id,
                       (SELECT o.order_number FROM orders o
                        WHERE o.table_id=t.id AND o.restaurant_id=t.restaurant_id
                          AND o.status NOT IN ('completed','cancelled')
                        ORDER BY o.id DESC LIMIT 1) AS active_order_number
                FROM dining_tables t
                LEFT JOIN branches b ON b.id = t.branch_id
                LEFT JOIN dining_sessions ds ON ds.active_table_id = t.id AND ds.status = 'active'
                WHERE t.id=? AND t.restaurant_id=?
                """)) {
            ps.setLong(1, tableId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Table not found.");
                return mapTable(rs);
            }
        }
    }

    private static Map<String, Object> mapTable(ResultSet rs) throws SQLException {
        Map<String, Object> t = new LinkedHashMap<>();
        t.put("id", rs.getLong("id"));
        t.put("branchId", rs.getObject("branch_id", Long.class));
        t.put("branchName", rs.getString("branch_name"));
        t.put("tableNumber", rs.getString("table_number"));
        t.put("capacity", rs.getInt("capacity"));
        String loc = rs.getString("location_label");
        t.put("locationLabel", loc);
        t.put("location", loc);
        t.put("status", rs.getString("status"));
        t.put("activeSessionId", rs.getObject("active_session_id", Long.class));
        t.put("activeSessionNumber", rs.getString("active_session_number"));
        t.put("guestName", rs.getString("active_guest_name"));
        t.put("guestPhone", rs.getString("active_guest_phone"));
        Timestamp opened = rs.getTimestamp("active_session_opened_at");
        t.put("sessionOpenedAt", opened != null ? opened.toString() : null);
        t.put("activeOrderCount", rs.getInt("active_order_count"));
        t.put("currentBillAmount", rs.getBigDecimal("session_bill_total"));
        t.put("activeInvoiceId", rs.getObject("active_invoice_id", Long.class));
        t.put("activeInvoiceNumber", rs.getString("active_invoice_number"));
        t.put("activeInvoiceStatus", rs.getString("active_invoice_status"));
        t.put("activeOrderId", rs.getObject("active_order_id", Long.class));
        t.put("activeOrderNumber", rs.getString("active_order_number"));
        t.put("createdAt", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
        return t;
    }
}
