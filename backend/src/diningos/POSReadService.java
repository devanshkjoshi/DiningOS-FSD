package diningos;

import java.sql.*;
import java.time.LocalDate;
import java.util.*;

final class POSReadService {
    private POSReadService() {}

    static String list(AuthService.UserSession user, Map<String, String> query) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        int page = POSValidation.queryInt(query, "page", 1);
        int limit = Math.min(POSValidation.queryInt(query, "limit", 20), 100);
        int offset = (page - 1) * limit;
        String search = POSValidation.optionalQuery(query, "search");
        String status = POSValidation.allowedQuery(query, "status",
            Set.of("pending", "accepted", "preparing", "ready", "completed", "cancelled"));
        String orderType = POSValidation.allowedQuery(query, "orderType",
            Set.of("dine_in", "takeaway", "delivery"));
        LocalDate from = POSValidation.dateQuery(query, "from");
        LocalDate to = POSValidation.dateQuery(query, "to");
        if (from != null && to != null && from.isAfter(to)) {
            throw new POSException.BadRequest("From date cannot be after to date.");
        }

        StringBuilder where = new StringBuilder(
            "FROM orders o LEFT JOIN dining_tables t ON t.id=o.table_id WHERE o.restaurant_id=?");
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (branchId != null) {
            where.append(" AND o.branch_id=?");
            params.add(branchId);
        }
        if (search != null) {
            where.append(" AND (o.order_number LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }
        if (status != null) {
            where.append(" AND o.status=?");
            params.add(status);
        }
        if (orderType != null) {
            where.append(" AND o.fulfillment_type=?");
            params.add(orderType);
        }
        if (from != null) {
            where.append(" AND o.created_at>=?");
            params.add(Timestamp.valueOf(from.atStartOfDay()));
        }
        if (to != null) {
            where.append(" AND o.created_at<?");
            params.add(Timestamp.valueOf(to.plusDays(1).atStartOfDay()));
        }

        try (Connection c = Database.getConnection()) {
            String currency = restaurantCurrency(c, restaurantId);
            long total;
            try (PreparedStatement ps = c.prepareStatement("SELECT COUNT(*) " + where)) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    total = rs.getLong(1);
                }
            }
            List<Map<String, Object>> orders = new ArrayList<>();
            String sql = """
                SELECT o.id, o.order_number, o.order_type, o.fulfillment_type, o.source, o.status,
                       o.dining_session_id, o.customer_name, o.customer_phone, o.subtotal, o.discount_amount,
                       o.service_charge_amount, o.tax_amount, o.total_amount,
                       o.created_at, o.updated_at, t.id AS table_id, t.table_number
                """ + where + " ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?";
            List<Object> dataParams = new ArrayList<>(params);
            dataParams.add(limit);
            dataParams.add(offset);
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                POSValidation.bind(ps, dataParams);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> order = new LinkedHashMap<>();
                        order.put("id", rs.getLong("id"));
                        order.put("orderNumber", rs.getString("order_number"));
                        order.put("orderType", rs.getString("fulfillment_type") != null
                            ? rs.getString("fulfillment_type") : rs.getString("order_type"));
                        order.put("source", rs.getString("source"));
                        order.put("status", rs.getString("status"));
                        order.put("diningSessionId", rs.getObject("dining_session_id", Long.class));
                        order.put("customerName", rs.getString("customer_name"));
                        order.put("customerPhone", rs.getString("customer_phone"));
                        order.put("subtotal", rs.getBigDecimal("subtotal"));
                        order.put("discountAmount", rs.getBigDecimal("discount_amount"));
                        order.put("serviceChargeAmount", rs.getBigDecimal("service_charge_amount"));
                        order.put("taxAmount", rs.getBigDecimal("tax_amount"));
                        order.put("grandTotal", rs.getBigDecimal("total_amount"));
                        order.put("currency", currency);
                        order.put("createdAt", timestamp(rs.getTimestamp("created_at")));
                        order.put("updatedAt", timestamp(rs.getTimestamp("updated_at")));
                        Map<String, Object> table = null;
                        if (rs.getObject("table_id") != null) {
                            table = new LinkedHashMap<>();
                            table.put("id", rs.getLong("table_id"));
                            table.put("tableNumber", rs.getString("table_number"));
                        }
                        order.put("table", table);
                        orders.add(order);
                    }
                }
            }
            Map<String, Object> pagination = new LinkedHashMap<>();
            pagination.put("page", page);
            pagination.put("limit", limit);
            pagination.put("total", total);
            pagination.put("totalPages", total == 0 ? 0 : (int) Math.ceil((double) total / limit));
            Map<String, Object> response = new LinkedHashMap<>();
            response.put("success", true);
            response.put("currency", currency);
            response.put("orders", orders);
            response.put("pagination", pagination);
            return POSJson.stringify(response);
        }
    }

    static String detail(AuthService.UserSession user, long orderId) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        try (Connection c = Database.getConnection()) {
            try (PreparedStatement br = c.prepareStatement(
                    "SELECT branch_id FROM orders WHERE id=? AND restaurant_id=?")) {
                br.setLong(1, orderId);
                br.setLong(2, restaurantId);
                try (ResultSet rs = br.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Order not found.");
                    Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                }
            }
            return detailInTx(c, restaurantId, orderId);
        }
    }

    static String detailInTx(Connection c, long restaurantId, long orderId) throws Exception {
        String currency = restaurantCurrency(c, restaurantId);
        Map<String, Object> order;
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT o.*, t.id AS table_id, t.table_number, t.capacity, t.location_label,
                       ds.session_number AS dining_session_number, ds.status AS dining_session_status
                FROM orders o
                LEFT JOIN dining_tables t ON t.id=o.table_id
                LEFT JOIN dining_sessions ds ON ds.id=o.dining_session_id
                WHERE o.id=? AND o.restaurant_id=?
                """)) {
            ps.setLong(1, orderId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Order not found.");
                order = new LinkedHashMap<>();
                order.put("id", rs.getLong("id"));
                order.put("orderNumber", rs.getString("order_number"));
                order.put("orderType", rs.getString("fulfillment_type") != null
                    ? rs.getString("fulfillment_type") : rs.getString("order_type"));
                order.put("deliveryAddress", rs.getString("delivery_address"));
                order.put("source", rs.getString("source"));
                order.put("status", rs.getString("status"));
                order.put("cancelledReason", rs.getString("cancelled_reason"));
                order.put("diningSessionId", rs.getObject("dining_session_id", Long.class));
                order.put("diningSessionNumber", rs.getString("dining_session_number"));
                order.put("diningSessionStatus", rs.getString("dining_session_status"));
                order.put("customerId", rs.getObject("customer_id", Long.class));
                order.put("customerName", rs.getString("customer_name"));
                order.put("customerPhone", rs.getString("customer_phone"));
                order.put("notes", rs.getString("notes"));
                order.put("currency", currency);
                order.put("subtotal", rs.getBigDecimal("subtotal"));
                order.put("discountType", rs.getString("discount_type"));
                order.put("discountValue", rs.getBigDecimal("discount_value"));
                order.put("discountAmount", rs.getBigDecimal("discount_amount"));
                order.put("serviceChargeAmount", rs.getBigDecimal("service_charge_amount"));
                order.put("taxAmount", rs.getBigDecimal("tax_amount"));
                order.put("grandTotal", rs.getBigDecimal("total_amount"));
                order.put("createdAt", timestamp(rs.getTimestamp("created_at")));
                order.put("updatedAt", timestamp(rs.getTimestamp("updated_at")));
                Map<String, Object> table = null;
                if (rs.getObject("table_id") != null) {
                    table = new LinkedHashMap<>();
                    table.put("id", rs.getLong("table_id"));
                    table.put("tableNumber", rs.getString("table_number"));
                    table.put("capacity", rs.getInt("capacity"));
                    table.put("locationLabel", rs.getString("location_label"));
                }
                order.put("table", table);
            }
        }

        Map<Long, List<Map<String, Object>>> itemMods = loadOrderItemModifiers(c, orderId);
        List<Map<String, Object>> items = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT oi.id, oi.menu_item_id, oi.item_name_snapshot, oi.unit_price,
                       oi.unit_modifier_total, oi.quantity, oi.line_total, oi.item_notes,
                       oi.kitchen_status, oi.kot_batch
                FROM order_items oi JOIN orders o ON o.id=oi.order_id
                WHERE oi.order_id=? AND o.restaurant_id=? ORDER BY oi.kot_batch ASC, oi.id ASC
                """)) {
            ps.setLong(1, orderId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long oiId = rs.getLong("id");
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", oiId);
                    item.put("menuItemId", rs.getLong("menu_item_id"));
                    item.put("name", rs.getString("item_name_snapshot"));
                    item.put("unitPrice", rs.getBigDecimal("unit_price"));
                    item.put("unitModifierTotal", rs.getBigDecimal("unit_modifier_total"));
                    item.put("quantity", rs.getInt("quantity"));
                    item.put("lineTotal", rs.getBigDecimal("line_total"));
                    item.put("notes", rs.getString("item_notes"));
                    item.put("kitchenStatus", rs.getString("kitchen_status"));
                    item.put("kotBatch", rs.getInt("kot_batch"));
                    item.put("modifiers", itemMods.getOrDefault(oiId, List.of()));
                    items.add(item);
                }
            }
        }
        order.put("items", items);

        List<Map<String, Object>> history = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT h.old_status, h.new_status, h.changed_by, u.full_name AS actor_name, h.note, h.created_at
                FROM order_status_history h
                JOIN orders o ON o.id=h.order_id
                LEFT JOIN users u ON u.id=h.changed_by
                WHERE h.order_id=? AND o.restaurant_id=? ORDER BY h.created_at, h.id
                """)) {
            ps.setLong(1, orderId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> entry = new LinkedHashMap<>();
                    entry.put("oldStatus", rs.getString("old_status"));
                    entry.put("newStatus", rs.getString("new_status"));
                    entry.put("changedBy", rs.getObject("changed_by", Long.class));
                    entry.put("changedByName", rs.getString("actor_name"));
                    entry.put("note", rs.getString("note"));
                    entry.put("createdAt", timestamp(rs.getTimestamp("created_at")));
                    history.add(entry);
                }
            }
        }
        order.put("statusHistory", history);
        order.put("invoice", invoiceSummary(c, restaurantId, orderId));

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("success", true);
        response.put("order", order);
        return POSJson.stringify(response);
    }

    static String updateStatus(
        AuthService.UserSession user,
        long orderId,
        Map<String, Object> body,
        String ip
    ) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long userId = user.id();
        String userRole = user.role();
        String newStatus = POSValidation.requiredString(body, "status", 20);
        String note = POSValidation.optionalString(body, "note", 255);
        String reason = POSValidation.optionalString(body, "reason", 255);
        if (note == null) note = reason;
        if (!Set.of("pending", "accepted", "preparing", "ready", "completed", "cancelled").contains(newStatus)) {
            throw new POSException.BadRequest("Invalid order status.");
        }
        if ("cancelled".equals(newStatus) && "kitchen_staff".equals(userRole)) {
            throw new SecurityException("Kitchen staff cannot cancel orders.");
        }

        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                String oldStatus;
                Long tableId;
                Long diningSessionId;
                Long branchId;
                String orderNumber;
                try (PreparedStatement ps = c.prepareStatement("""
                        SELECT branch_id, status, table_id, dining_session_id, order_number FROM orders
                        WHERE id=? AND restaurant_id=? FOR UPDATE
                        """)) {
                    ps.setLong(1, orderId);
                    ps.setLong(2, restaurantId);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Order not found.");
                        branchId = rs.getObject("branch_id", Long.class);
                        Authorization.ensureBranchAccess(user, branchId);
                        oldStatus = rs.getString("status");
                        tableId = rs.getObject("table_id", Long.class);
                        diningSessionId = rs.getObject("dining_session_id", Long.class);
                        orderNumber = rs.getString("order_number");
                    }
                }
                validateTransition(oldStatus, newStatus);

                if ("cancelled".equals(newStatus)) {
                    try (PreparedStatement invChk = c.prepareStatement("""
                            SELECT i.id FROM invoices i
                            LEFT JOIN invoice_orders io ON io.invoice_id = i.id
                            WHERE i.restaurant_id=? AND i.status<>'void'
                              AND (i.order_id=? OR io.order_id=?)
                            LIMIT 1
                            """)) {
                        invChk.setLong(1, restaurantId);
                        invChk.setLong(2, orderId);
                        invChk.setLong(3, orderId);
                        try (ResultSet irs = invChk.executeQuery()) {
                            if (irs.next()) {
                                throw new POSException.Conflict(
                                    "Cannot cancel an order that is included on an active invoice. Void or refund the invoice first."
                                );
                            }
                        }
                    }
                }

                try (PreparedStatement ps = c.prepareStatement("""
                        UPDATE orders
                        SET status=?, cancelled_reason=COALESCE(?, cancelled_reason), updated_at=CURRENT_TIMESTAMP
                        WHERE id=? AND restaurant_id=?
                        """)) {
                    ps.setString(1, newStatus);
                    if ("cancelled".equals(newStatus) && reason != null) ps.setString(2, reason);
                    else ps.setNull(2, Types.VARCHAR);
                    ps.setLong(3, orderId);
                    ps.setLong(4, restaurantId);
                    ps.executeUpdate();
                }
                try (PreparedStatement oiPs = c.prepareStatement(
                        "UPDATE order_items SET kitchen_status=? WHERE order_id=? AND kitchen_status<>'cancelled'")) {
                    oiPs.setString(1, newStatus);
                    oiPs.setLong(2, orderId);
                    oiPs.executeUpdate();
                }
                try (PreparedStatement ps = c.prepareStatement("""
                        INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note)
                        VALUES (?, ?, ?, ?, ?)
                        """)) {
                    ps.setLong(1, orderId);
                    ps.setString(2, oldStatus);
                    ps.setString(3, newStatus);
                    ps.setLong(4, userId);
                    ps.setString(5, note);
                    ps.executeUpdate();
                }

                // Deduct recipe inventory once upon acceptance or completion
                if ("accepted".equals(newStatus) || "completed".equals(newStatus)) {
                    StockLedger.deductRecipesForOrder(c, restaurantId, orderId, userId);
                }

                // CRITICAL: KDS/order completion NEVER releases an occupied table or closes a dining session.
                // Cancellation ONLY releases an empty dining session with zero remaining active orders and zero active invoices.
                if ("cancelled".equals(newStatus)) {
                    if (diningSessionId != null) {
                        DiningSessionService.cancelEmptySessionIfNeededInTx(
                            c, restaurantId, diningSessionId, userId, ip
                        );
                    } else if (tableId != null) {
                        DiningSessionService.ActiveSession activeDs =
                            DiningSessionService.lockActiveSessionForTable(c, restaurantId, tableId);
                        if (activeDs == null) {
                            long openOrders;
                            try (PreparedStatement ops = c.prepareStatement("""
                                    SELECT COUNT(*) FROM orders
                                    WHERE table_id=? AND restaurant_id=? AND status<>'cancelled'
                                      AND id NOT IN (SELECT i.order_id FROM invoices i WHERE i.restaurant_id=? AND i.status='paid')
                                    """)) {
                                ops.setLong(1, tableId);
                                ops.setLong(2, restaurantId);
                                ops.setLong(3, restaurantId);
                                try (ResultSet rs = ops.executeQuery()) {
                                    rs.next();
                                    openOrders = rs.getLong(1);
                                }
                            }
                            if (openOrders == 0) {
                                String releaseStatus = ReservationService.determineTableReleaseStatus(c, restaurantId, tableId);
                                try (PreparedStatement release = c.prepareStatement(
                                        "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status='occupied'")) {
                                    release.setString(1, releaseStatus);
                                    release.setLong(2, tableId);
                                    release.setLong(3, restaurantId);
                                    release.executeUpdate();
                                }
                            }
                        }
                    }
                }

                if ("ready".equals(newStatus)) {
                    NotificationService.notify(
                        c, restaurantId, branchId, null, "cashier",
                        "order_ready",
                        "Order " + orderNumber + " is ready",
                        "Kitchen marked order " + orderNumber + " as ready for service.",
                        "order", orderId
                    );
                }
                AuditService.log(c, restaurantId, branchId, userId,
                    "cancelled".equals(newStatus) ? "order.cancelled" : "order.status_updated",
                    "order", orderId,
                    orderNumber + ": " + oldStatus + " -> " + newStatus + (note != null ? " (" + note + ")" : ""),
                    ip);

                c.commit();
                Map<String, Object> data = new LinkedHashMap<>();
                data.put("orderId", orderId);
                data.put("oldStatus", oldStatus);
                data.put("status", newStatus);
                data.put("newStatus", newStatus);
                data.put("note", note);
                Map<String, Object> response = new LinkedHashMap<>();
                response.put("success", true);
                response.put("message", "Order status updated");
                response.put("data", data);
                return POSJson.stringify(response);
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }
        }
    }

    private static void validateTransition(String oldStatus, String newStatus) {
        if (oldStatus.equals(newStatus)) throw new POSException.Conflict("The order is already in that status.");
        if (Set.of("completed", "cancelled").contains(oldStatus)) {
            throw new POSException.Conflict("Completed or cancelled orders cannot change status.");
        }
        boolean allowed = switch (oldStatus) {
            case "pending" -> Set.of("accepted", "cancelled").contains(newStatus);
            case "accepted" -> Set.of("preparing", "cancelled").contains(newStatus);
            case "preparing" -> Set.of("ready", "cancelled").contains(newStatus);
            case "ready" -> Set.of("completed", "cancelled").contains(newStatus);
            default -> false;
        };
        if (!allowed) {
            throw new POSException.Conflict("Invalid status transition from " + oldStatus + " to " + newStatus + ".");
        }
    }

    private static Map<String, Object> invoiceSummary(Connection c, long restaurantId, long orderId) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT DISTINCT i.id, i.invoice_number, i.status, i.total_amount, i.issued_at, i.dining_session_id
                FROM invoices i
                LEFT JOIN invoice_orders io ON io.invoice_id = i.id
                LEFT JOIN orders o2 ON o2.id = ? AND o2.restaurant_id = i.restaurant_id
                WHERE i.restaurant_id=?
                  AND (i.order_id=? OR io.order_id=?
                       OR (i.dining_session_id IS NOT NULL AND i.dining_session_id = o2.dining_session_id AND i.status<>'void'))
                ORDER BY CASE WHEN i.status='void' THEN 1 ELSE 0 END ASC, i.id DESC
                LIMIT 1
                """)) {
            ps.setLong(1, orderId);
            ps.setLong(2, restaurantId);
            ps.setLong(3, orderId);
            ps.setLong(4, orderId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                Map<String, Object> invoice = new LinkedHashMap<>();
                invoice.put("id", rs.getLong("id"));
                invoice.put("invoiceNumber", rs.getString("invoice_number"));
                invoice.put("diningSessionId", rs.getObject("dining_session_id", Long.class));
                invoice.put("status", rs.getString("status"));
                invoice.put("totalAmount", rs.getBigDecimal("total_amount"));
                invoice.put("issuedAt", timestamp(rs.getTimestamp("issued_at")));
                return invoice;
            }
        }
    }

    static Map<Long, List<Map<String, Object>>> loadOrderItemModifiers(Connection c, long orderId) throws SQLException {
        Map<Long, List<Map<String, Object>>> map = new LinkedHashMap<>();
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT oim.order_item_id, oim.modifier_id, oim.modifier_name_snapshot, oim.price_delta
                FROM order_item_modifiers oim
                JOIN order_items oi ON oi.id = oim.order_item_id
                WHERE oi.order_id = ?
                ORDER BY oim.id ASC
                """)) {
            ps.setLong(1, orderId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long oiId = rs.getLong("order_item_id");
                    Map<String, Object> mod = new LinkedHashMap<>();
                    mod.put("modifierId", rs.getObject("modifier_id", Long.class));
                    mod.put("name", rs.getString("modifier_name_snapshot"));
                    mod.put("priceDelta", rs.getBigDecimal("price_delta"));
                    map.computeIfAbsent(oiId, k -> new ArrayList<>()).add(mod);
                }
            }
        }
        return map;
    }

    private static String restaurantCurrency(Connection c, long restaurantId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT currency_code FROM restaurants WHERE id=?")) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getString(1) : "INR";
            }
        }
    }

    private static String timestamp(Timestamp value) {
        return value == null ? null : value.toString();
    }
}
