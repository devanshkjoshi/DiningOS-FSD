package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.time.LocalDate;
import java.util.*;

final class POSInvoiceService {
    private POSInvoiceService() {}

    static String create(AuthService.UserSession user, long orderId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long userId = user.id();
        long expectedBranchId = Authorization.activeBranchId(user);
        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                Long diningSessionId;
                try (PreparedStatement ps = c.prepareStatement(
                        "SELECT branch_id, dining_session_id FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                    ps.setLong(1, orderId);
                    ps.setLong(2, restaurantId);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Order not found.");
                        Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                        diningSessionId = rs.getObject("dining_session_id", Long.class);
                    }
                }
                Map<String, Object> data = diningSessionId != null
                    ? createOrSyncForSessionInTx(c, restaurantId, expectedBranchId, userId, diningSessionId, null, ip)
                    : createInTx(c, restaurantId, expectedBranchId, userId, orderId, ip);
                c.commit();
                Map<String, Object> response = new LinkedHashMap<>();
                response.put("success", true);
                response.put("message", diningSessionId != null
                    ? "Consolidated session invoice ready"
                    : "Invoice created successfully");
                response.put("data", data);
                return POSJson.stringify(response);
            } catch (SQLException e) {
                c.rollback();
                if ("23000".equals(e.getSQLState())) {
                    throw new POSException.Conflict("An active invoice already exists for this order or session.");
                }
                throw e;
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }
        }
    }

    static String createForSession(
        AuthService.UserSession user,
        long sessionId,
        Map<String, Object> body,
        String ip
    ) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long userId = user.id();
        long expectedBranchId = Authorization.activeBranchId(user);
        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                Map<String, Object> data = createOrSyncForSessionInTx(
                    c, restaurantId, expectedBranchId, userId, sessionId, body, ip
                );
                c.commit();
                Map<String, Object> response = new LinkedHashMap<>();
                response.put("success", true);
                response.put("message", "Consolidated invoice generated");
                response.put("data", data);
                return POSJson.stringify(response);
            } catch (SQLException e) {
                c.rollback();
                if ("23000".equals(e.getSQLState())) {
                    throw new POSException.Conflict("An active consolidated invoice already exists for this dining session.");
                }
                throw e;
            } catch (Exception e) {
                c.rollback();
                throw e;
            } finally {
                c.setAutoCommit(true);
            }
        }
    }

    static Map<String, Object> createAndPayInTx(
        Connection c,
        long restaurantId,
        Long branchId,
        long userId,
        long orderId,
        Long diningSessionId,
        String paymentMethod,
        String reference,
        String ip
    ) throws Exception {
        Map<String, Object> invoice = diningSessionId != null
            ? createOrSyncForSessionInTx(c, restaurantId, branchId, userId, diningSessionId, null, ip)
            : createInTx(c, restaurantId, branchId, userId, orderId, ip);
        long invoiceId = (Long) invoice.get("invoiceId");
        BigDecimal total = (BigDecimal) invoice.get("totalAmount");
        if (total.signum() > 0) {
            // Upfront collectPaymentNow on an initial dine-in order keeps session active until food is served & session closed
            boolean closeSession = (diningSessionId == null);
            Map<String, Object> pay = recordPaymentInTx(
                c, restaurantId, branchId, userId, invoiceId, paymentMethod, total, reference, closeSession, ip
            );
            invoice.put("status", pay.get("invoiceStatus"));
            invoice.put("totalPaid", pay.get("totalPaid"));
            invoice.put("outstandingAmount", pay.get("outstandingAmount"));
            invoice.put("paymentId", pay.get("paymentId"));
        }
        return invoice;
    }

    static Map<String, Object> createOrSyncForSessionInTx(
        Connection c,
        long restaurantId,
        Long expectedBranchId,
        long userId,
        long sessionId,
        Map<String, Object> body,
        String ip
    ) throws Exception {
        DiningSessionService.ActiveSession session = DiningSessionService.lockSessionById(c, restaurantId, sessionId);
        if (expectedBranchId != null && !Objects.equals(expectedBranchId, session.branchId())) {
            throw new Authorization.AuthorizationException(
                403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
        }

        List<Long> orderIds = new ArrayList<>();
        BigDecimal subtotal = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        BigDecimal summedOrderDiscount = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        try (PreparedStatement ops = c.prepareStatement("""
                SELECT id, subtotal, discount_amount
                FROM orders
                WHERE dining_session_id=? AND restaurant_id=? AND status<>'cancelled'
                ORDER BY id ASC
                FOR UPDATE
                """)) {
            ops.setLong(1, sessionId);
            ops.setLong(2, restaurantId);
            try (ResultSet rs = ops.executeQuery()) {
                while (rs.next()) {
                    orderIds.add(rs.getLong("id"));
                    subtotal = POSBilling.money(subtotal.add(rs.getBigDecimal("subtotal")));
                    summedOrderDiscount = POSBilling.money(summedOrderDiscount.add(rs.getBigDecimal("discount_amount")));
                }
            }
        }
        if (orderIds.isEmpty()) {
            throw new POSException.Conflict("No non-cancelled orders exist in this dining session to bill.");
        }

        Long existingInvoiceId = null;
        String existingStatus = null;
        BigDecimal existingTotal = null;
        try (PreparedStatement ips = c.prepareStatement("""
                SELECT id, status, total_amount
                FROM invoices
                WHERE dining_session_id=? AND restaurant_id=? AND status<>'void'
                ORDER BY id DESC LIMIT 1
                FOR UPDATE
                """)) {
            ips.setLong(1, sessionId);
            ips.setLong(2, restaurantId);
            try (ResultSet rs = ips.executeQuery()) {
                if (rs.next()) {
                    existingInvoiceId = rs.getLong("id");
                    existingStatus = rs.getString("status");
                    existingTotal = POSBilling.money(rs.getBigDecimal("total_amount"));
                }
            }
        }

        boolean hasCustomDiscount = body != null && body.get("discount") instanceof Map<?, ?>;
        String discountType = "fixed";
        BigDecimal discountValue = summedOrderDiscount.min(subtotal);
        if (hasCustomDiscount) {
            @SuppressWarnings("unchecked")
            Map<String, Object> disc = (Map<String, Object>) body.get("discount");
            discountType = POSValidation.requiredString(disc, "type", 20);
            discountValue = POSValidation.requiredDecimal(disc, "value");
            POSBilling.validateMoney(discountValue, "Discount value");
            if (!Set.of("fixed", "percentage").contains(discountType)) {
                throw new POSException.BadRequest("Discount type must be fixed or percentage.");
            }
        }
        Map<String, Object> settings = POSOrderService.getSettings(c, restaurantId);
        Map<String, Object> bill = POSBilling.calculate(
            subtotal, discountType, discountValue,
            (BigDecimal) settings.get("taxRate"),
            (BigDecimal) settings.get("serviceChargeRate")
        );
        BigDecimal newTotal = (BigDecimal) bill.get("grandTotal");

        if (existingInvoiceId != null) {
            Set<Long> currentBilledOrders = new HashSet<>();
            try (PreparedStatement iops = c.prepareStatement(
                    "SELECT order_id FROM invoice_orders WHERE invoice_id=?")) {
                iops.setLong(1, existingInvoiceId);
                try (ResultSet rs = iops.executeQuery()) {
                    while (rs.next()) currentBilledOrders.add(rs.getLong(1));
                }
            }
            boolean sameOrders = currentBilledOrders.containsAll(orderIds) && orderIds.size() == currentBilledOrders.size();
            boolean sameTotal = existingTotal != null && existingTotal.compareTo(newTotal) == 0;
            if ((sameOrders && sameTotal && !hasCustomDiscount) || "paid".equals(existingStatus)) {
                return loadInvoiceMapInTx(c, restaurantId, existingInvoiceId);
            }

            BigDecimal alreadyPaid = recordedPaidForInvoice(c, restaurantId, existingInvoiceId);
            if (alreadyPaid.compareTo(newTotal) > 0) {
                throw new POSException.Conflict(
                    "Cannot lower consolidated bill below already recorded payments (" + alreadyPaid.toPlainString() + "). Refund first."
                );
            }
            String nextStatus = alreadyPaid.compareTo(newTotal) >= 0 && newTotal.signum() > 0 ? "paid"
                : alreadyPaid.signum() > 0 ? "partially_paid" : "unpaid";

            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE invoices
                    SET subtotal=?, discount_amount=?, service_charge_amount=?, tax_amount=?, total_amount=?, status=?
                    WHERE id=? AND restaurant_id=?
                    """)) {
                upd.setBigDecimal(1, (BigDecimal) bill.get("subtotal"));
                upd.setBigDecimal(2, (BigDecimal) bill.get("discountAmount"));
                upd.setBigDecimal(3, (BigDecimal) bill.get("serviceChargeAmount"));
                upd.setBigDecimal(4, (BigDecimal) bill.get("taxAmount"));
                upd.setBigDecimal(5, newTotal);
                upd.setString(6, nextStatus);
                upd.setLong(7, existingInvoiceId);
                upd.setLong(8, restaurantId);
                upd.executeUpdate();
            }
            insertInvoiceOrdersBatch(c, existingInvoiceId, orderIds);
            try (PreparedStatement delItems = c.prepareStatement(
                    "DELETE FROM invoice_items WHERE invoice_id=?")) {
                delItems.setLong(1, existingInvoiceId);
                delItems.executeUpdate();
            }
            persistFrozenInvoiceItemsForOrders(c, existingInvoiceId, orderIds);
            CustomerLedger.syncInvoiceCustomerMetrics(c, restaurantId, existingInvoiceId);
            AuditService.log(c, restaurantId, session.branchId(), userId, "invoice.updated", "invoice", existingInvoiceId,
                "Updated consolidated invoice for dining session " + session.sessionNumber(), ip);
            return loadInvoiceMapInTx(c, restaurantId, existingInvoiceId);
        }

        if (!"active".equals(session.status())) {
            throw new POSException.Conflict("Cannot issue a new invoice for a closed or cancelled dining session.");
        }

        String prefix = "INV";
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT invoice_prefix FROM restaurant_settings WHERE restaurant_id=?")) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next() && rs.getString(1) != null) prefix = rs.getString(1);
            }
        }
        String invoiceNumber = generate(prefix);
        long firstOrderId = orderIds.get(0);
        long invoiceId;
        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO invoices (
                    restaurant_id, branch_id, order_id, dining_session_id, active_session_id,
                    invoice_number, subtotal, discount_amount, service_charge_amount, tax_amount,
                    total_amount, status, issued_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', NOW())
                """, Statement.RETURN_GENERATED_KEYS)) {
            ps.setLong(1, restaurantId);
            if (session.branchId() == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, session.branchId());
            ps.setLong(3, firstOrderId);
            ps.setLong(4, sessionId);
            ps.setLong(5, sessionId);
            ps.setString(6, invoiceNumber);
            ps.setBigDecimal(7, (BigDecimal) bill.get("subtotal"));
            ps.setBigDecimal(8, (BigDecimal) bill.get("discountAmount"));
            ps.setBigDecimal(9, (BigDecimal) bill.get("serviceChargeAmount"));
            ps.setBigDecimal(10, (BigDecimal) bill.get("taxAmount"));
            ps.setBigDecimal(11, newTotal);
            ps.executeUpdate();
            try (ResultSet keys = ps.getGeneratedKeys()) {
                if (!keys.next()) throw new SQLException("Invoice ID was not generated.");
                invoiceId = keys.getLong(1);
            }
        }

        insertInvoiceOrdersBatch(c, invoiceId, orderIds);
        persistFrozenInvoiceItemsForOrders(c, invoiceId, orderIds);

        AuditService.log(c, restaurantId, session.branchId(), userId, "invoice.created", "invoice", invoiceId,
            "Consolidated invoice " + invoiceNumber + " issued for session " + session.sessionNumber()
                + " (" + orderIds.size() + " order(s))", ip);
        return loadInvoiceMapInTx(c, restaurantId, invoiceId);
    }

    private static Map<String, Object> createInTx(
        Connection c,
        long restaurantId,
        Long expectedBranchId,
        long userId,
        long orderId,
        String ip
    ) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT i.id FROM invoices i
                LEFT JOIN invoice_orders io ON io.invoice_id = i.id
                WHERE i.restaurant_id=? AND i.status<>'void' AND (i.order_id=? OR io.order_id=?)
                LIMIT 1
                """)) {
            ps.setLong(1, restaurantId);
            ps.setLong(2, orderId);
            ps.setLong(3, orderId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) throw new POSException.Conflict("An active invoice already exists for this order.");
            }
        }

        Map<String, Object> order = new LinkedHashMap<>();
        Long branchId;
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT branch_id, order_number, status, subtotal, discount_amount,
                       service_charge_amount, tax_amount, total_amount
                FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE
                """)) {
            ps.setLong(1, orderId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Order not found.");
                if ("cancelled".equals(rs.getString("status"))) {
                    throw new POSException.Conflict("Cannot issue an invoice for a cancelled order.");
                }
                branchId = rs.getObject("branch_id", Long.class);
                if (expectedBranchId != null && !Objects.equals(expectedBranchId, branchId)) {
                    throw new Authorization.AuthorizationException(
                        403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
                }
                order.put("orderNumber", rs.getString("order_number"));
                order.put("subtotal", rs.getBigDecimal("subtotal"));
                order.put("discountAmount", rs.getBigDecimal("discount_amount"));
                order.put("serviceChargeAmount", rs.getBigDecimal("service_charge_amount"));
                order.put("taxAmount", rs.getBigDecimal("tax_amount"));
                order.put("totalAmount", rs.getBigDecimal("total_amount"));
            }
        }

        String prefix = "INV";
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT invoice_prefix FROM restaurant_settings WHERE restaurant_id=?")) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next() && rs.getString(1) != null) prefix = rs.getString(1);
            }
        }

        String invoiceNumber = generate(prefix);
        long invoiceId;
        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO invoices (
                    restaurant_id, branch_id, order_id, invoice_number, subtotal, discount_amount,
                    service_charge_amount, tax_amount, total_amount, status, issued_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', NOW())
                """, Statement.RETURN_GENERATED_KEYS)) {
            ps.setLong(1, restaurantId);
            if (branchId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, branchId);
            ps.setLong(3, orderId);
            ps.setString(4, invoiceNumber);
            ps.setBigDecimal(5, (BigDecimal) order.get("subtotal"));
            ps.setBigDecimal(6, (BigDecimal) order.get("discountAmount"));
            ps.setBigDecimal(7, (BigDecimal) order.get("serviceChargeAmount"));
            ps.setBigDecimal(8, (BigDecimal) order.get("taxAmount"));
            ps.setBigDecimal(9, (BigDecimal) order.get("totalAmount"));
            ps.executeUpdate();
            try (ResultSet keys = ps.getGeneratedKeys()) {
                if (!keys.next()) throw new SQLException("Invoice ID was not generated.");
                invoiceId = keys.getLong(1);
            }
        }

        insertInvoiceOrdersBatch(c, invoiceId, List.of(orderId));
        persistFrozenInvoiceItemsForOrders(c, invoiceId, List.of(orderId));

        AuditService.log(c, restaurantId, branchId, userId, "invoice.created", "invoice", invoiceId,
            "Invoice " + invoiceNumber + " issued for order " + order.get("orderNumber"), ip);

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("id", invoiceId);
        data.put("invoiceId", invoiceId);
        data.put("invoiceNumber", invoiceNumber);
        data.put("orderId", orderId);
        data.put("orderNumber", order.get("orderNumber"));
        data.put("status", "unpaid");
        data.put("totalAmount", order.get("totalAmount"));
        data.put("outstandingAmount", order.get("totalAmount"));
        return data;
    }

    private static void insertInvoiceOrdersBatch(Connection c, long invoiceId, List<Long> orderIds)
            throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "INSERT IGNORE INTO invoice_orders (invoice_id, order_id) VALUES (?, ?)")) {
            for (Long oid : orderIds) {
                ps.setLong(1, invoiceId);
                ps.setLong(2, oid);
                ps.addBatch();
            }
            ps.executeBatch();
        }
    }

    private static void persistFrozenInvoiceItemsForOrders(Connection c, long invoiceId, List<Long> orderIds)
            throws SQLException {
        if (orderIds.isEmpty()) return;
        List<Object[]> itemsToInsert = new ArrayList<>();
        for (Long oid : orderIds) {
            Map<Long, List<Map<String, Object>>> itemMods = POSReadService.loadOrderItemModifiers(c, oid);
            try (PreparedStatement oiPs = c.prepareStatement("""
                    SELECT id, item_name_snapshot, unit_price, unit_modifier_total, quantity, line_total
                    FROM order_items WHERE order_id=? ORDER BY kot_batch ASC, id ASC
                    """)) {
                oiPs.setLong(1, oid);
                try (ResultSet rs = oiPs.executeQuery()) {
                    while (rs.next()) {
                        long oiId = rs.getLong("id");
                        String name = rs.getString("item_name_snapshot");
                        List<Map<String, Object>> mods = itemMods.get(oiId);
                        if (mods != null && !mods.isEmpty()) {
                            StringBuilder sb = new StringBuilder(name).append(" (");
                            for (int i = 0; i < mods.size(); i++) {
                                if (i > 0) sb.append(", ");
                                sb.append(mods.get(i).get("name"));
                            }
                            sb.append(')');
                            name = sb.length() > 140 ? sb.substring(0, 140) : sb.toString();
                        }
                        BigDecimal effectiveUnit = POSBilling.money(
                            rs.getBigDecimal("unit_price").add(rs.getBigDecimal("unit_modifier_total")));
                        itemsToInsert.add(new Object[]{
                            name, rs.getInt("quantity"), effectiveUnit, rs.getBigDecimal("line_total")
                        });
                    }
                }
            }
        }
        try (PreparedStatement iiPs = c.prepareStatement(
                "INSERT INTO invoice_items (invoice_id, item_name, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)")) {
            for (Object[] row : itemsToInsert) {
                iiPs.setLong(1, invoiceId);
                iiPs.setString(2, (String) row[0]);
                iiPs.setInt(3, (Integer) row[1]);
                iiPs.setBigDecimal(4, (BigDecimal) row[2]);
                iiPs.setBigDecimal(5, (BigDecimal) row[3]);
                iiPs.addBatch();
            }
            iiPs.executeBatch();
        }
    }

    private static BigDecimal recordedPaidForInvoice(Connection c, long restaurantId, long invoiceId)
            throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id=? AND restaurant_id=? AND status='recorded'")) {
            ps.setLong(1, invoiceId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? POSBilling.money(rs.getBigDecimal(1)) : BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
            }
        }
    }

    static String detail(AuthService.UserSession user, long invoiceId) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        try (Connection c = Database.getConnection()) {
            try (PreparedStatement br = c.prepareStatement(
                    "SELECT branch_id FROM invoices WHERE id=? AND restaurant_id=?")) {
                br.setLong(1, invoiceId);
                br.setLong(2, restaurantId);
                try (ResultSet rs = br.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Invoice not found.");
                    Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                }
            }
            return detailInTx(c, restaurantId, invoiceId);
        }
    }

    static String detailInTx(Connection c, long restaurantId, long invoiceId) throws Exception {
        Map<String, Object> invoice = loadInvoiceMapInTx(c, restaurantId, invoiceId);
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("success", true);
        response.put("invoice", invoice);
        return POSJson.stringify(response);
    }

    static Map<String, Object> loadInvoiceMapInTx(Connection c, long restaurantId, long invoiceId) throws Exception {
            Map<String, Object> invoice;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT i.*, o.order_number, o.fulfillment_type, o.order_type,
                           COALESCE(ds.guest_name, o.customer_name) AS effective_customer_name,
                           COALESCE(ds.guest_phone, o.customer_phone) AS effective_customer_phone,
                           ds.session_number AS dining_session_number, ds.status AS dining_session_status,
                           t.id AS table_id, t.table_number, r.name AS restaurant_name, r.currency_code,
                           r.address AS restaurant_address, r.tax_number,
                           COALESCE(rs.receipt_footer, 'Thank you for dining with us.') AS receipt_footer,
                           COALESCE(rs.tax_name, 'Tax') AS tax_name
                    FROM invoices i
                    JOIN orders o ON o.id=i.order_id
                    LEFT JOIN dining_sessions ds ON ds.id=i.dining_session_id
                    JOIN restaurants r ON r.id=i.restaurant_id
                    LEFT JOIN restaurant_settings rs ON rs.restaurant_id=r.id
                    LEFT JOIN dining_tables t ON t.id=COALESCE(ds.table_id, o.table_id)
                    WHERE i.id=? AND i.restaurant_id=? AND o.restaurant_id=?
                    """)) {
                ps.setLong(1, invoiceId);
                ps.setLong(2, restaurantId);
                ps.setLong(3, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Invoice not found.");
                    invoice = new LinkedHashMap<>();
                    invoice.put("id", rs.getLong("id"));
                    invoice.put("invoiceId", rs.getLong("id"));
                    invoice.put("invoiceNumber", rs.getString("invoice_number"));
                    invoice.put("orderId", rs.getLong("order_id"));
                    invoice.put("orderNumber", rs.getString("order_number"));
                    invoice.put("diningSessionId", rs.getObject("dining_session_id", Long.class));
                    invoice.put("diningSessionNumber", rs.getString("dining_session_number"));
                    invoice.put("diningSessionStatus", rs.getString("dining_session_status"));
                    invoice.put("orderType", rs.getString("fulfillment_type") != null
                        ? rs.getString("fulfillment_type") : rs.getString("order_type"));
                    invoice.put("customerName", rs.getString("effective_customer_name"));
                    invoice.put("customerPhone", rs.getString("effective_customer_phone"));
                    invoice.put("restaurantName", rs.getString("restaurant_name"));
                    invoice.put("restaurantAddress", rs.getString("restaurant_address"));
                    invoice.put("taxNumber", rs.getString("tax_number"));
                    invoice.put("taxName", rs.getString("tax_name"));
                    invoice.put("receiptFooter", rs.getString("receipt_footer"));
                    invoice.put("currency", rs.getString("currency_code"));
                    invoice.put("subtotal", rs.getBigDecimal("subtotal"));
                    invoice.put("discountAmount", rs.getBigDecimal("discount_amount"));
                    invoice.put("serviceChargeAmount", rs.getBigDecimal("service_charge_amount"));
                    invoice.put("taxAmount", rs.getBigDecimal("tax_amount"));
                    invoice.put("totalAmount", rs.getBigDecimal("total_amount"));
                    invoice.put("status", rs.getString("status"));
                    invoice.put("voidReason", rs.getString("void_reason"));
                    invoice.put("issuedAt", timestamp(rs.getTimestamp("issued_at")));
                    Map<String, Object> table = null;
                    if (rs.getObject("table_id") != null) {
                        table = new LinkedHashMap<>();
                        table.put("id", rs.getLong("table_id"));
                        table.put("tableNumber", rs.getString("table_number"));
                    }
                    invoice.put("table", table);
                }
            }

            List<Long> includedOrderIds = new ArrayList<>();
            List<Map<String, Object>> includedOrders = new ArrayList<>();
            try (PreparedStatement iops = c.prepareStatement("""
                    SELECT o.id, o.order_number, o.source, o.status, o.total_amount
                    FROM invoice_orders io
                    JOIN orders o ON o.id = io.order_id
                    WHERE io.invoice_id=? AND o.restaurant_id=?
                    ORDER BY o.id ASC
                    """)) {
                iops.setLong(1, invoiceId);
                iops.setLong(2, restaurantId);
                try (ResultSet rs = iops.executeQuery()) {
                    while (rs.next()) {
                        long oid = rs.getLong("id");
                        includedOrderIds.add(oid);
                        Map<String, Object> oSummary = new LinkedHashMap<>();
                        oSummary.put("id", oid);
                        oSummary.put("orderNumber", rs.getString("order_number"));
                        oSummary.put("source", rs.getString("source"));
                        oSummary.put("status", rs.getString("status"));
                        oSummary.put("totalAmount", rs.getBigDecimal("total_amount"));
                        includedOrders.add(oSummary);
                    }
                }
            }
            if (includedOrderIds.isEmpty() && invoice.get("orderId") != null) {
                includedOrderIds.add((Long) invoice.get("orderId"));
            }
            invoice.put("includedOrderIds", includedOrderIds);
            invoice.put("includedOrders", includedOrders);

            List<Map<String, Object>> items = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT item_name, unit_price, quantity, line_total FROM invoice_items WHERE invoice_id=? ORDER BY id")) {
                ps.setLong(1, invoiceId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> item = new LinkedHashMap<>();
                        item.put("name", rs.getString("item_name"));
                        item.put("unitPrice", rs.getBigDecimal("unit_price"));
                        item.put("quantity", rs.getInt("quantity"));
                        item.put("lineTotal", rs.getBigDecimal("line_total"));
                        items.add(item);
                    }
                }
            }
            if (items.isEmpty()) {
                // Legacy fallback for V1 pre-existing invoices
                try (PreparedStatement ps = c.prepareStatement("""
                        SELECT oi.item_name_snapshot, oi.unit_price, oi.quantity, oi.line_total, oi.item_notes
                        FROM order_items oi JOIN invoices i ON i.order_id=oi.order_id
                        WHERE i.id=? AND i.restaurant_id=? ORDER BY oi.id
                        """)) {
                    ps.setLong(1, invoiceId);
                    ps.setLong(2, restaurantId);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            Map<String, Object> item = new LinkedHashMap<>();
                            item.put("name", rs.getString("item_name_snapshot"));
                            item.put("unitPrice", rs.getBigDecimal("unit_price"));
                            item.put("quantity", rs.getInt("quantity"));
                            item.put("lineTotal", rs.getBigDecimal("line_total"));
                            item.put("notes", rs.getString("item_notes"));
                            items.add(item);
                        }
                    }
                }
            }
            invoice.put("items", items);

            List<Map<String, Object>> payments = new ArrayList<>();
            BigDecimal totalPaid = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT id, payment_method, amount, reference_number, status, refund_reason, paid_at
                    FROM payments WHERE invoice_id=? AND restaurant_id=?
                    ORDER BY paid_at, id
                    """)) {
                ps.setLong(1, invoiceId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> payment = new LinkedHashMap<>();
                        payment.put("id", rs.getLong("id"));
                        payment.put("paymentMethod", rs.getString("payment_method"));
                        payment.put("amount", rs.getBigDecimal("amount"));
                        payment.put("referenceNumber", rs.getString("reference_number"));
                        payment.put("status", rs.getString("status"));
                        payment.put("refundReason", rs.getString("refund_reason"));
                        payment.put("paidAt", timestamp(rs.getTimestamp("paid_at")));
                        payments.add(payment);
                        if ("recorded".equals(rs.getString("status"))) {
                            totalPaid = POSBilling.money(totalPaid.add(rs.getBigDecimal("amount")));
                        }
                    }
                }
            }
            BigDecimal total = (BigDecimal) invoice.get("totalAmount");
            BigDecimal outstanding = POSBilling.money(total.subtract(totalPaid));
            if (outstanding.signum() < 0) outstanding = BigDecimal.ZERO.setScale(2);
            invoice.put("payments", payments);
            invoice.put("totalPaid", totalPaid);
            invoice.put("outstandingAmount", outstanding);
            return invoice;
    }

    static String recordPayment(
        AuthService.UserSession user,
        long invoiceId,
        Map<String, Object> body,
        String ip
    ) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        long userId = user.id();
        String method = POSValidation.requiredString(body, "paymentMethod", 20);
        if (!Set.of("cash", "upi", "card", "other").contains(method)) {
            throw new POSException.BadRequest("Payment method must be cash, upi, card, or other.");
        }
        BigDecimal amount = POSValidation.requiredDecimal(body, "amount");
        POSBilling.validateMoney(amount, "Payment amount");
        amount = POSBilling.money(amount);
        if (amount.signum() <= 0) {
            throw new POSException.SemanticValidation("Payment amount must be greater than zero.");
        }
        String reference = POSValidation.optionalString(body, "referenceNumber", 100);

        final BigDecimal finalAmount = amount;
        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                Map<String, Object> data = recordPaymentInTx(
                    c, restaurantId, branchId, userId, invoiceId, method, finalAmount, reference, true, ip);
                c.commit();
                Map<String, Object> response = new LinkedHashMap<>();
                response.put("success", true);
                response.put("message", "Payment recorded successfully");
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

    private static Map<String, Object> recordPaymentInTx(
        Connection c,
        long restaurantId,
        Long branchId,
        long userId,
        long invoiceId,
        String method,
        BigDecimal amount,
        String reference,
        boolean closeSessionOnFullPay,
        String ip
    ) throws SQLException {
        BigDecimal total;
        String oldStatus;
        long orderId;
        Long diningSessionId;
        Long invBranchId;
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT order_id, dining_session_id, branch_id, total_amount, status FROM invoices
                WHERE id=? AND restaurant_id=? FOR UPDATE
                """)) {
            ps.setLong(1, invoiceId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Invoice not found.");
                orderId = rs.getLong("order_id");
                diningSessionId = rs.getObject("dining_session_id", Long.class);
                invBranchId = rs.getObject("branch_id", Long.class);
                if (branchId != null && !Objects.equals(branchId, invBranchId)) {
                    throw new Authorization.AuthorizationException(
                        403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
                }
                total = rs.getBigDecimal("total_amount");
                oldStatus = rs.getString("status");
            }
        }
        if ("void".equals(oldStatus)) {
            throw new POSException.Conflict("Payments cannot be recorded on a void invoice.");
        }
        if ("paid".equals(oldStatus)) {
            throw new POSException.Conflict("This invoice is already paid in full.");
        }

        BigDecimal paid = recordedPaidForInvoice(c, restaurantId, invoiceId);
        BigDecimal outstanding = POSBilling.money(total.subtract(paid));
        if (amount.compareTo(outstanding) > 0) {
            throw new POSException.Conflict("Payment amount exceeds the outstanding balance.");
        }

        long paymentId;
        Long effectiveBranch = invBranchId != null ? invBranchId : branchId;
        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO payments (
                    restaurant_id, branch_id, invoice_id, payment_method, amount,
                    reference_number, status, received_by, paid_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'recorded', ?, NOW())
                """, Statement.RETURN_GENERATED_KEYS)) {
            ps.setLong(1, restaurantId);
            if (effectiveBranch == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, effectiveBranch);
            ps.setLong(3, invoiceId);
            ps.setString(4, method);
            ps.setBigDecimal(5, amount);
            ps.setString(6, reference);
            ps.setLong(7, userId);
            ps.executeUpdate();
            try (ResultSet keys = ps.getGeneratedKeys()) {
                if (!keys.next()) throw new SQLException("Payment ID was not generated.");
                paymentId = keys.getLong(1);
            }
        }

        BigDecimal newPaid = POSBilling.money(paid.add(amount));
        String newStatus = newPaid.compareTo(total) >= 0 ? "paid"
            : newPaid.signum() > 0 ? "partially_paid" : "unpaid";

        try (PreparedStatement ps = c.prepareStatement(
                "UPDATE invoices SET status=? WHERE id=? AND restaurant_id=?")) {
            ps.setString(1, newStatus);
            ps.setLong(2, invoiceId);
            ps.setLong(3, restaurantId);
            ps.executeUpdate();
        }

        CustomerLedger.syncInvoiceCustomerMetrics(c, restaurantId, invoiceId);

        boolean sessionClosed = false;
        if ("paid".equals(newStatus) && diningSessionId != null && closeSessionOnFullPay) {
            DiningSessionService.closeSessionAfterSettlementInTx(
                c, restaurantId, diningSessionId, userId, ip
            );
            sessionClosed = true;
        }

        AuditService.log(c, restaurantId, effectiveBranch, userId, "payment.recorded", "payment", paymentId,
            "Recorded " + method + " payment of " + amount.toPlainString() + " on invoice #" + invoiceId, ip);

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("paymentId", paymentId);
        data.put("paymentMethod", method);
        data.put("amount", amount);
        data.put("totalPaid", newPaid);
        data.put("outstandingAmount", POSBilling.money(total.subtract(newPaid)));
        data.put("invoiceStatus", newStatus);
        data.put("diningSessionId", diningSessionId);
        data.put("diningSessionClosed", sessionClosed);
        data.put("tableReleased", sessionClosed);
        return data;
    }

    static String voidInvoice(AuthService.UserSession user, long invoiceId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long userId = user.id();
        String reason = POSValidation.requiredString(body, "reason", 255);
        return Database.inTransaction(c -> {
            String status;
            Long branchId;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT branch_id, status FROM invoices WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                ps.setLong(1, invoiceId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Invoice not found.");
                    branchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, branchId);
                    status = rs.getString("status");
                }
            }
            if ("void".equals(status)) throw new POSException.Conflict("Invoice is already void.");
            try (PreparedStatement payCheck = c.prepareStatement(
                    "SELECT COUNT(*) FROM payments WHERE invoice_id=? AND restaurant_id=? AND status='recorded'")) {
                payCheck.setLong(1, invoiceId);
                payCheck.setLong(2, restaurantId);
                try (ResultSet rs = payCheck.executeQuery()) {
                    rs.next();
                    if (rs.getLong(1) > 0) {
                        throw new POSException.Conflict("Refund recorded payments before voiding this invoice.");
                    }
                }
            }
            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE invoices
                    SET status='void', active_session_id=NULL, void_reason=?, voided_by=?, voided_at=NOW()
                    WHERE id=? AND restaurant_id=?
                    """)) {
                upd.setString(1, reason);
                upd.setLong(2, userId);
                upd.setLong(3, invoiceId);
                upd.setLong(4, restaurantId);
                upd.executeUpdate();
            }
            CustomerLedger.syncInvoiceCustomerMetrics(c, restaurantId, invoiceId);
            AuditService.log(c, restaurantId, branchId, userId, "invoice.voided", "invoice", invoiceId,
                "Invoice voided: " + reason, ip);
            return detailInTx(c, restaurantId, invoiceId);
        });
    }

    static String refundPayment(AuthService.UserSession user, long paymentId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long userId = user.id();
        String reason = POSValidation.requiredString(body, "reason", 255);
        return Database.inTransaction(c -> {
            long invoiceId;
            Long branchId;
            BigDecimal amount;
            String payStatus;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT invoice_id, branch_id, amount, status FROM payments WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                ps.setLong(1, paymentId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Payment not found.");
                    invoiceId = rs.getLong("invoice_id");
                    branchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, branchId);
                    amount = rs.getBigDecimal("amount");
                    payStatus = rs.getString("status");
                }
            }
            if (!"recorded".equals(payStatus)) {
                throw new POSException.Conflict("Only recorded payments can be refunded.");
            }
            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE payments SET status='refunded', refund_reason=?, refunded_by=?, refunded_at=NOW()
                    WHERE id=? AND restaurant_id=?
                    """)) {
                upd.setString(1, reason);
                upd.setLong(2, userId);
                upd.setLong(3, paymentId);
                upd.setLong(4, restaurantId);
                upd.executeUpdate();
            }

            BigDecimal total = BigDecimal.ZERO;
            String invStatus = "unpaid";
            try (PreparedStatement inv = c.prepareStatement(
                    "SELECT total_amount, status FROM invoices WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                inv.setLong(1, invoiceId);
                inv.setLong(2, restaurantId);
                try (ResultSet rs = inv.executeQuery()) {
                    if (rs.next()) {
                        total = rs.getBigDecimal("total_amount");
                        invStatus = rs.getString("status");
                    }
                }
            }
            if (!"void".equals(invStatus)) {
                BigDecimal remainingPaid = BigDecimal.ZERO;
                try (PreparedStatement sum = c.prepareStatement(
                        "SELECT COALESCE(SUM(amount), 0) FROM payments WHERE invoice_id=? AND restaurant_id=? AND status='recorded'")) {
                    sum.setLong(1, invoiceId);
                    sum.setLong(2, restaurantId);
                    try (ResultSet rs = sum.executeQuery()) {
                        if (rs.next()) remainingPaid = POSBilling.money(rs.getBigDecimal(1));
                    }
                }
                String newInvStatus = remainingPaid.compareTo(total) >= 0 && total.signum() > 0 ? "paid"
                    : remainingPaid.signum() > 0 ? "partially_paid" : "unpaid";
                try (PreparedStatement updInv = c.prepareStatement(
                        "UPDATE invoices SET status=? WHERE id=? AND restaurant_id=?")) {
                    updInv.setString(1, newInvStatus);
                    updInv.setLong(2, invoiceId);
                    updInv.setLong(3, restaurantId);
                    updInv.executeUpdate();
                }
                CustomerLedger.syncInvoiceCustomerMetrics(c, restaurantId, invoiceId);
            }
            AuditService.log(c, restaurantId, branchId, userId, "payment.refunded", "payment", paymentId,
                "Refunded " + amount.toPlainString() + ": " + reason, ip);
            return detailInTx(c, restaurantId, invoiceId);
        });
    }

    private static String generate(String prefix) {
        String date = LocalDate.now().toString().replace("-", "");
        return prefix + "-" + date + "-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
    }

    private static String timestamp(Timestamp value) {
        return value == null ? null : value.toString();
    }
}
