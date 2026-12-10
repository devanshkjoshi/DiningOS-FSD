package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.time.LocalDate;
import java.util.*;

final class DiningSessionService {
    private DiningSessionService() {}

    record ActiveSession(
        long id,
        long restaurantId,
        Long branchId,
        long tableId,
        String sessionNumber,
        String status,
        Long customerId,
        String guestName,
        String guestPhone
    ) {}

    static ActiveSession lockActiveSessionForTable(Connection c, long restaurantId, long tableId)
            throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, restaurant_id, branch_id, table_id, session_number, status,
                       customer_id, guest_name, guest_phone
                FROM dining_sessions
                WHERE active_table_id=? AND restaurant_id=? AND status='active'
                FOR UPDATE
                """)) {
            ps.setLong(1, tableId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                return mapSessionRow(rs);
            }
        }
    }

    static ActiveSession lockSessionById(Connection c, long restaurantId, long sessionId)
            throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, restaurant_id, branch_id, table_id, session_number, status,
                       customer_id, guest_name, guest_phone
                FROM dining_sessions
                WHERE id=? AND restaurant_id=?
                FOR UPDATE
                """)) {
            ps.setLong(1, sessionId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Dining session not found.");
                return mapSessionRow(rs);
            }
        }
    }

    static ActiveSession openOrJoinInTx(
        Connection c,
        long restaurantId,
        Long branchId,
        long tableId,
        Long customerId,
        String guestName,
        String guestPhone,
        Long userId,
        String source,
        Long expectedQrSessionId,
        boolean allowJoinPos
    ) throws Exception {
        ActiveSession existing = lockActiveSessionForTable(c, restaurantId, tableId);
        String normalizedPhone = CustomerLedger.normalizePhone(guestPhone);

        if (existing != null) {
            if ("qr".equals(source)) {
                boolean authorized = isQrGuestAuthorizedForSession(
                    c, restaurantId, existing, customerId, normalizedPhone, expectedQrSessionId
                );
                if (!authorized) {
                    throw new POSException.Conflict(
                        "This table already has an active dining session. Continue on the primary guest's phone or ask staff for assistance."
                    );
                }
                try (PreparedStatement inv = c.prepareStatement(
                        "SELECT id, status FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' LIMIT 1")) {
                    inv.setLong(1, existing.id());
                    inv.setLong(2, restaurantId);
                    try (ResultSet rs = inv.executeQuery()) {
                        if (rs.next()) {
                            throw new POSException.Conflict(
                                "A bill has already been generated for this table. Please ask staff to add more items."
                            );
                        }
                    }
                }
            } else if (!allowJoinPos) {
                throw new POSException.Conflict(
                    "Selected table already has an active dining session. Open the occupied table to view or add items."
                );
            }

            if ((existing.customerId() == null && customerId != null)
                    || ((existing.guestName() == null || existing.guestName().isBlank()) && guestName != null && !guestName.isBlank())
                    || ((existing.guestPhone() == null || existing.guestPhone().isBlank()) && !normalizedPhone.isEmpty())) {
                Long newCustId = existing.customerId() != null ? existing.customerId() : customerId;
                String newName = (existing.guestName() != null && !existing.guestName().isBlank())
                    ? existing.guestName()
                    : (guestName == null || guestName.isBlank() ? null : guestName.trim());
                String newPhone = (existing.guestPhone() != null && !existing.guestPhone().isBlank())
                    ? existing.guestPhone()
                    : (normalizedPhone.isEmpty() ? null : normalizedPhone);
                try (PreparedStatement upd = c.prepareStatement("""
                        UPDATE dining_sessions
                        SET customer_id=?, guest_name=?, guest_phone=?
                        WHERE id=? AND restaurant_id=?
                        """)) {
                    if (newCustId == null) upd.setNull(1, Types.BIGINT); else upd.setLong(1, newCustId);
                    if (newName == null) upd.setNull(2, Types.VARCHAR); else upd.setString(2, newName);
                    if (newPhone == null) upd.setNull(3, Types.VARCHAR); else upd.setString(3, newPhone);
                    upd.setLong(4, existing.id());
                    upd.setLong(5, restaurantId);
                    upd.executeUpdate();
                }
                existing = new ActiveSession(
                    existing.id(), restaurantId, existing.branchId(), existing.tableId(),
                    existing.sessionNumber(), existing.status(), newCustId, newName, newPhone
                );
            }
            return existing;
        }

        String sessionNumber = generateSessionNumber();
        long sessionId;
        String storedName = (guestName == null || guestName.isBlank()) ? null : guestName.trim();
        String storedPhone = normalizedPhone.isEmpty() ? null : normalizedPhone;
        try (PreparedStatement ins = c.prepareStatement("""
                INSERT INTO dining_sessions (
                    restaurant_id, branch_id, table_id, active_table_id, session_number,
                    status, customer_id, guest_name, guest_phone, opened_at, created_by
                ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NOW(), ?)
                """, Statement.RETURN_GENERATED_KEYS)) {
            ins.setLong(1, restaurantId);
            if (branchId == null) ins.setNull(2, Types.BIGINT); else ins.setLong(2, branchId);
            ins.setLong(3, tableId);
            ins.setLong(4, tableId);
            ins.setString(5, sessionNumber);
            if (customerId == null) ins.setNull(6, Types.BIGINT); else ins.setLong(6, customerId);
            if (storedName == null) ins.setNull(7, Types.VARCHAR); else ins.setString(7, storedName);
            if (storedPhone == null) ins.setNull(8, Types.VARCHAR); else ins.setString(8, storedPhone);
            if (userId == null) ins.setNull(9, Types.BIGINT); else ins.setLong(9, userId);
            ins.executeUpdate();
            try (ResultSet keys = ins.getGeneratedKeys()) {
                if (!keys.next()) throw new SQLException("Dining session ID was not generated.");
                sessionId = keys.getLong(1);
            }
        }

        AuditService.log(
            c, restaurantId, branchId, userId,
            "dining_session.opened", "dining_session", sessionId,
            "Opened dining session " + sessionNumber + " on table #" + tableId + " (" + source + ")", null
        );
        return new ActiveSession(
            sessionId, restaurantId, branchId, tableId, sessionNumber, "active",
            customerId, storedName, storedPhone
        );
    }

    static boolean isQrGuestAuthorizedForSession(
        Connection c,
        long restaurantId,
        ActiveSession session,
        Long customerId,
        String normalizedPhone,
        Long qrSessionId
    ) throws SQLException {
        if (qrSessionId != null) {
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT dining_session_id FROM qr_customer_sessions WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, qrSessionId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        Long linkedDs = rs.getObject("dining_session_id", Long.class);
                        if (linkedDs != null) {
                            return linkedDs.equals(session.id());
                        }
                    }
                }
            }
        }
        String sessionPhone = CustomerLedger.normalizePhone(session.guestPhone());
        if (!sessionPhone.isEmpty()) {
            if (!normalizedPhone.isEmpty() && sessionPhone.equals(normalizedPhone)) return true;
        }
        if (session.customerId() != null && customerId != null && session.customerId().equals(customerId)) {
            return true;
        }
        return false;
    }

    static String getTableActiveSession(AuthService.UserSession user, long tableId) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        try (Connection c = Database.getConnection()) {
            Long tableBranchId;
            try (PreparedStatement tps = c.prepareStatement(
                    "SELECT branch_id FROM dining_tables WHERE id=? AND restaurant_id=?")) {
                tps.setLong(1, tableId);
                tps.setLong(2, restaurantId);
                try (ResultSet rs = tps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Table not found.");
                    tableBranchId = rs.getObject("branch_id", Long.class);
                }
            }
            Authorization.ensureBranchAccess(user, tableBranchId);

            Long sessionId = null;
            try (PreparedStatement dps = c.prepareStatement(
                    "SELECT id FROM dining_sessions WHERE active_table_id=? AND restaurant_id=? AND status='active' LIMIT 1")) {
                dps.setLong(1, tableId);
                dps.setLong(2, restaurantId);
                try (ResultSet rs = dps.executeQuery()) {
                    if (rs.next()) sessionId = rs.getLong("id");
                }
            }
            if (sessionId == null) {
                Map<String, Object> table = loadTableInfo(c, restaurantId, tableId);
                Map<String, Object> payload = new LinkedHashMap<>();
                payload.put("table", table);
                payload.put("session", null);
                payload.put("orders", List.of());
                payload.put("invoice", null);
                payload.put("summary", Map.of(
                    "orderCount", 0,
                    "billableOrderCount", 0,
                    "subtotal", BigDecimal.ZERO.setScale(2),
                    "discountAmount", BigDecimal.ZERO.setScale(2),
                    "serviceChargeAmount", BigDecimal.ZERO.setScale(2),
                    "taxAmount", BigDecimal.ZERO.setScale(2),
                    "grandTotal", BigDecimal.ZERO.setScale(2),
                    "hasUnbilledOrders", false
                ));
                return POSJson.stringify(Map.of("success", true, "data", payload));
            }
            return buildSessionDetailJson(c, restaurantId, sessionId);
        }
    }

    static String getSessionDetail(AuthService.UserSession user, long sessionId) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        try (Connection c = Database.getConnection()) {
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT branch_id FROM dining_sessions WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, sessionId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Dining session not found.");
                    Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                }
            }
            return buildSessionDetailJson(c, restaurantId, sessionId);
        }
    }

    static String addItemsToSession(
        AuthService.UserSession user,
        long sessionId,
        Map<String, Object> body,
        String ip
    ) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Object rawItems = body.get("items");
        if (!(rawItems instanceof List<?> items) || items.isEmpty()) {
            throw new POSException.BadRequest("At least one menu item is required.");
        }
        Long preferredOrderId = HttpUtil.optionalPositiveId(body, "orderId");
        String notes = POSValidation.optionalString(body, "notes", 255);
        List<POSOrderService.RequestedLine> requestedLines = POSOrderService.parseRequestedLines(items);

        return Database.inTransaction(c -> {
            ActiveSession session = lockSessionById(c, restaurantId, sessionId);
            Authorization.ensureBranchAccess(user, session.branchId());
            if (!"active".equals(session.status())) {
                throw new POSException.Conflict("Dining session is no longer active.");
            }

            // Lock table too
            try (PreparedStatement tps = c.prepareStatement(
                    "SELECT status FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                tps.setLong(1, session.tableId());
                tps.setLong(2, restaurantId);
                try (ResultSet trs = tps.executeQuery()) {
                    if (!trs.next() || "inactive".equals(trs.getString("status"))) {
                        throw new POSException.Conflict("Table is inactive.");
                    }
                }
            }

            // Check existing consolidated invoice status
            Long existingInvoiceId = null;
            String existingInvoiceStatus = null;
            try (PreparedStatement ips = c.prepareStatement(
                    "SELECT id, status FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' FOR UPDATE")) {
                ips.setLong(1, sessionId);
                ips.setLong(2, restaurantId);
                try (ResultSet rs = ips.executeQuery()) {
                    if (rs.next()) {
                        existingInvoiceId = rs.getLong("id");
                        existingInvoiceStatus = rs.getString("status");
                    }
                }
            }
            if ("paid".equals(existingInvoiceStatus) || "partially_paid".equals(existingInvoiceStatus)) {
                throw new POSException.Conflict(
                    "Payment has already been recorded on this session's bill. Void/refund first or settle and open a new session."
                );
            }

            // Find an eligible open uninvoiced order to append a new KOT batch into, else create a new POS order in the session
            Long targetOrderId = null;
            if (preferredOrderId != null) {
                try (PreparedStatement ops = c.prepareStatement("""
                        SELECT o.id, o.status FROM orders o
                        WHERE o.id=? AND o.dining_session_id=? AND o.restaurant_id=?
                          AND o.status NOT IN ('completed', 'cancelled')
                          AND NOT EXISTS (
                              SELECT 1 FROM invoice_orders io
                              JOIN invoices i ON i.id = io.invoice_id
                              WHERE io.order_id = o.id AND i.status <> 'void'
                          )
                        FOR UPDATE
                        """)) {
                    ops.setLong(1, preferredOrderId);
                    ops.setLong(2, sessionId);
                    ops.setLong(3, restaurantId);
                    try (ResultSet rs = ops.executeQuery()) {
                        if (rs.next()) targetOrderId = rs.getLong("id");
                    }
                }
            }
            if (targetOrderId == null && existingInvoiceId == null) {
                try (PreparedStatement ops = c.prepareStatement("""
                        SELECT o.id FROM orders o
                        WHERE o.dining_session_id=? AND o.restaurant_id=?
                          AND o.status NOT IN ('completed', 'cancelled')
                          AND NOT EXISTS (
                              SELECT 1 FROM invoice_orders io
                              JOIN invoices i ON i.id = io.invoice_id
                              WHERE io.order_id = o.id AND i.status <> 'void'
                          )
                        ORDER BY o.id DESC LIMIT 1
                        """)) {
                    ops.setLong(1, sessionId);
                    ops.setLong(2, restaurantId);
                    try (ResultSet rs = ops.executeQuery()) {
                        if (rs.next()) targetOrderId = rs.getLong("id");
                    }
                }
            }

            if (targetOrderId != null) {
                POSOrderService.appendLinesInTx(c, restaurantId, session.branchId(), user.id(), targetOrderId, requestedLines, ip);
            } else {
                Map<String, Object> orderPayload = new LinkedHashMap<>();
                orderPayload.put("orderType", "dine_in");
                orderPayload.put("tableId", BigDecimal.valueOf(session.tableId()));
                if (session.customerId() != null) orderPayload.put("customerId", BigDecimal.valueOf(session.customerId()));
                if (session.guestName() != null) orderPayload.put("customerName", session.guestName());
                if (session.guestPhone() != null) orderPayload.put("customerPhone", session.guestPhone());
                if (notes != null) orderPayload.put("notes", notes);
                orderPayload.put("discount", Map.of("type", "fixed", "value", BigDecimal.ZERO));
                orderPayload.put("items", items);
                POSOrderService.createWithinTx(
                    c, restaurantId, session.branchId(), user.id(), session.customerId(), null,
                    "pos", orderPayload, ip, true
                );
            }

            if (existingInvoiceId != null && "unpaid".equals(existingInvoiceStatus)) {
                POSInvoiceService.createOrSyncForSessionInTx(c, restaurantId, session.branchId(), user.id(), sessionId, null, ip);
            }

            return buildSessionDetailJson(c, restaurantId, sessionId);
        });
    }

    static String closeSession(AuthService.UserSession user, long sessionId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        return Database.inTransaction(c -> {
            ActiveSession session = lockSessionById(c, restaurantId, sessionId);
            Authorization.ensureBranchAccess(user, session.branchId());
            if (!"active".equals(session.status())) {
                return buildSessionDetailJson(c, restaurantId, sessionId);
            }

            long nonCancelledOrders;
            try (PreparedStatement ops = c.prepareStatement(
                    "SELECT COUNT(*) FROM orders WHERE dining_session_id=? AND restaurant_id=? AND status<>'cancelled'")) {
                ops.setLong(1, sessionId);
                ops.setLong(2, restaurantId);
                try (ResultSet rs = ops.executeQuery()) {
                    rs.next();
                    nonCancelledOrders = rs.getLong(1);
                }
            }

            String activeInvStatus = null;
            Long activeInvId = null;
            try (PreparedStatement ips = c.prepareStatement(
                    "SELECT id, status FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' FOR UPDATE")) {
                ips.setLong(1, sessionId);
                ips.setLong(2, restaurantId);
                try (ResultSet rs = ips.executeQuery()) {
                    if (rs.next()) {
                        activeInvId = rs.getLong("id");
                        activeInvStatus = rs.getString("status");
                    }
                }
            }

            if (nonCancelledOrders > 0) {
                if (activeInvId == null || !"paid".equals(activeInvStatus)) {
                    throw new POSException.Conflict(
                        "Cannot close dining session until the consolidated bill is generated and paid in full."
                    );
                }
                closeSessionAfterSettlementInTx(c, restaurantId, sessionId, user.id(), ip);
            } else {
                if (activeInvId != null) {
                    throw new POSException.Conflict("Void the active invoice before closing an empty session.");
                }
                cancelEmptySessionInTx(c, restaurantId, sessionId, user.id(), ip);
            }
            return buildSessionDetailJson(c, restaurantId, sessionId);
        });
    }

    static void closeSessionAfterSettlementInTx(
        Connection c,
        long restaurantId,
        long sessionId,
        Long userId,
        String ip
    ) throws SQLException {
        ActiveSession session = lockSessionById(c, restaurantId, sessionId);
        if (!"active".equals(session.status())) return;

        // Lock table row before releasing
        try (PreparedStatement tlock = c.prepareStatement(
                "SELECT id FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE")) {
            tlock.setLong(1, session.tableId());
            tlock.setLong(2, restaurantId);
            tlock.executeQuery().close();
        }

        // Complete any remaining non-cancelled orders in the session & ensure stock deduction runs
        List<long[]> toComplete = new ArrayList<>();
        List<String[]> orderStatusMeta = new ArrayList<>();
        try (PreparedStatement ops = c.prepareStatement("""
                SELECT id, status, order_number FROM orders
                WHERE dining_session_id=? AND restaurant_id=? AND status NOT IN ('completed', 'cancelled')
                FOR UPDATE
                """)) {
            ops.setLong(1, sessionId);
            ops.setLong(2, restaurantId);
            try (ResultSet rs = ops.executeQuery()) {
                while (rs.next()) {
                    toComplete.add(new long[]{rs.getLong("id")});
                    orderStatusMeta.add(new String[]{rs.getString("status"), rs.getString("order_number")});
                }
            }
        }
        for (int i = 0; i < toComplete.size(); i++) {
            long oid = toComplete.get(i)[0];
            String oldStatus = orderStatusMeta.get(i)[0];
            try (PreparedStatement upd = c.prepareStatement(
                    "UPDATE orders SET status='completed', updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?")) {
                upd.setLong(1, oid);
                upd.setLong(2, restaurantId);
                upd.executeUpdate();
            }
            try (PreparedStatement oiUpd = c.prepareStatement(
                    "UPDATE order_items SET kitchen_status='completed' WHERE order_id=? AND kitchen_status<>'cancelled'")) {
                oiUpd.setLong(1, oid);
                oiUpd.executeUpdate();
            }
            try (PreparedStatement hist = c.prepareStatement("""
                    INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note)
                    VALUES (?, ?, 'completed', ?, ?)
                    """)) {
                hist.setLong(1, oid);
                hist.setString(2, oldStatus);
                if (userId == null) hist.setNull(3, Types.BIGINT); else hist.setLong(3, userId);
                hist.setString(4, "Completed upon full bill settlement");
                hist.executeUpdate();
            }
            StockLedger.deductRecipesForOrder(c, restaurantId, oid, userId);
        }

        // Complete any seated reservation on this table matching the session
        ReservationService.completeSeatedReservationsForTable(c, restaurantId, session.tableId());

        try (PreparedStatement updDs = c.prepareStatement("""
                UPDATE dining_sessions
                SET status='closed', active_table_id=NULL, closed_at=NOW(), closed_by=?
                WHERE id=? AND restaurant_id=?
                """)) {
            if (userId == null) updDs.setNull(1, Types.BIGINT); else updDs.setLong(1, userId);
            updDs.setLong(2, sessionId);
            updDs.setLong(3, restaurantId);
            updDs.executeUpdate();
        }

        String releaseStatus = ReservationService.determineTableReleaseStatus(c, restaurantId, session.tableId());
        try (PreparedStatement rel = c.prepareStatement(
                "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status='occupied'")) {
            rel.setString(1, releaseStatus);
            rel.setLong(2, session.tableId());
            rel.setLong(3, restaurantId);
            rel.executeUpdate();
        }

        AuditService.log(
            c, restaurantId, session.branchId(), userId,
            "dining_session.closed", "dining_session", sessionId,
            "Closed dining session " + session.sessionNumber + " -> table #" + session.tableId() + " set to " + releaseStatus,
            ip
        );
    }

    static void cancelEmptySessionIfNeededInTx(
        Connection c,
        long restaurantId,
        long sessionId,
        Long userId,
        String ip
    ) throws SQLException {
        ActiveSession session = lockSessionById(c, restaurantId, sessionId);
        if (!"active".equals(session.status())) return;

        long billableOrders;
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT COUNT(*) FROM orders WHERE dining_session_id=? AND restaurant_id=? AND status<>'cancelled'")) {
            ps.setLong(1, sessionId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                billableOrders = rs.getLong(1);
            }
        }
        long activeInvoices;
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT COUNT(*) FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void'")) {
            ps.setLong(1, sessionId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                activeInvoices = rs.getLong(1);
            }
        }
        if (billableOrders == 0 && activeInvoices == 0) {
            cancelEmptySessionInTx(c, restaurantId, sessionId, userId, ip);
        }
    }

    private static void cancelEmptySessionInTx(
        Connection c,
        long restaurantId,
        long sessionId,
        Long userId,
        String ip
    ) throws SQLException {
        ActiveSession session = lockSessionById(c, restaurantId, sessionId);
        try (PreparedStatement updDs = c.prepareStatement("""
                UPDATE dining_sessions
                SET status='cancelled', active_table_id=NULL, closed_at=NOW(), closed_by=?
                WHERE id=? AND restaurant_id=?
                """)) {
            if (userId == null) updDs.setNull(1, Types.BIGINT); else updDs.setLong(1, userId);
            updDs.setLong(2, sessionId);
            updDs.setLong(3, restaurantId);
            updDs.executeUpdate();
        }
        String releaseStatus = ReservationService.determineTableReleaseStatus(c, restaurantId, session.tableId());
        try (PreparedStatement rel = c.prepareStatement(
                "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status='occupied'")) {
            rel.setString(1, releaseStatus);
            rel.setLong(2, session.tableId());
            rel.setLong(3, restaurantId);
            rel.executeUpdate();
        }
        AuditService.log(
            c, restaurantId, session.branchId(), userId,
            "dining_session.cancelled", "dining_session", sessionId,
            "Cancelled empty dining session " + session.sessionNumber + " -> table set to " + releaseStatus, ip
        );
    }

    static String buildSessionDetailJson(Connection c, long restaurantId, long sessionId) throws Exception {
        Map<String, Object> sessionMap;
        long tableId;
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, branch_id, table_id, session_number, status, customer_id,
                       guest_name, guest_phone, opened_at, closed_at
                FROM dining_sessions
                WHERE id=? AND restaurant_id=?
                """)) {
            ps.setLong(1, sessionId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Dining session not found.");
                tableId = rs.getLong("table_id");
                sessionMap = new LinkedHashMap<>();
                sessionMap.put("id", rs.getLong("id"));
                sessionMap.put("branchId", rs.getObject("branch_id", Long.class));
                sessionMap.put("tableId", tableId);
                sessionMap.put("sessionNumber", rs.getString("session_number"));
                sessionMap.put("status", rs.getString("status"));
                sessionMap.put("customerId", rs.getObject("customer_id", Long.class));
                sessionMap.put("guestName", rs.getString("guest_name"));
                sessionMap.put("guestPhone", rs.getString("guest_phone"));
                sessionMap.put("openedAt", ts(rs.getTimestamp("opened_at")));
                sessionMap.put("closedAt", ts(rs.getTimestamp("closed_at")));
            }
        }

        Map<String, Object> table = loadTableInfo(c, restaurantId, tableId);
        Map<String, Object> settings = POSOrderService.getSettings(c, restaurantId);
        String currency = restaurantCurrency(c, restaurantId);

        List<Map<String, Object>> orders = new ArrayList<>();
        BigDecimal billableSubtotal = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        BigDecimal billableDiscount = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        int billableOrderCount = 0;
        int activeOrderCount = 0;
        Set<Long> billableOrderIds = new LinkedHashSet<>();

        try (PreparedStatement ops = c.prepareStatement("""
                SELECT id, order_number, fulfillment_type, order_type, source, status,
                       customer_name, customer_phone, notes, subtotal, discount_type,
                       discount_value, discount_amount, service_charge_amount, tax_amount,
                       total_amount, created_at
                FROM orders
                WHERE dining_session_id=? AND restaurant_id=?
                ORDER BY id ASC
                """)) {
            ops.setLong(1, sessionId);
            ops.setLong(2, restaurantId);
            try (ResultSet rs = ops.executeQuery()) {
                while (rs.next()) {
                    long oid = rs.getLong("id");
                    String st = rs.getString("status");
                    Map<String, Object> o = new LinkedHashMap<>();
                    o.put("id", oid);
                    o.put("orderNumber", rs.getString("order_number"));
                    o.put("orderType", rs.getString("fulfillment_type") != null
                        ? rs.getString("fulfillment_type") : rs.getString("order_type"));
                    o.put("source", rs.getString("source"));
                    o.put("status", st);
                    o.put("customerName", rs.getString("customer_name"));
                    o.put("customerPhone", rs.getString("customer_phone"));
                    o.put("notes", rs.getString("notes"));
                    o.put("subtotal", rs.getBigDecimal("subtotal"));
                    o.put("discountType", rs.getString("discount_type"));
                    o.put("discountValue", rs.getBigDecimal("discount_value"));
                    o.put("discountAmount", rs.getBigDecimal("discount_amount"));
                    o.put("serviceChargeAmount", rs.getBigDecimal("service_charge_amount"));
                    o.put("taxAmount", rs.getBigDecimal("tax_amount"));
                    o.put("grandTotal", rs.getBigDecimal("total_amount"));
                    o.put("createdAt", ts(rs.getTimestamp("created_at")));
                    o.put("items", loadSessionOrderItems(c, oid));
                    orders.add(o);

                    if (!"cancelled".equals(st)) {
                        billableOrderCount++;
                        billableOrderIds.add(oid);
                        billableSubtotal = POSBilling.money(billableSubtotal.add(rs.getBigDecimal("subtotal")));
                        billableDiscount = POSBilling.money(billableDiscount.add(rs.getBigDecimal("discount_amount")));
                        if (!"completed".equals(st)) activeOrderCount++;
                    }
                }
            }
        }

        if (billableDiscount.compareTo(billableSubtotal) > 0) {
            billableDiscount = billableSubtotal;
        }
        Map<String, Object> previewBill = POSBilling.calculate(
            billableSubtotal, "fixed", billableDiscount,
            (BigDecimal) settings.get("taxRate"),
            (BigDecimal) settings.get("serviceChargeRate")
        );
        previewBill.put("taxName", settings.get("taxName"));

        Long activeInvId = null;
        try (PreparedStatement ips = c.prepareStatement("""
                SELECT id FROM invoices
                WHERE dining_session_id=? AND restaurant_id=? AND status<>'void'
                ORDER BY id DESC LIMIT 1
                """)) {
            ips.setLong(1, sessionId);
            ips.setLong(2, restaurantId);
            try (ResultSet rs = ips.executeQuery()) {
                if (rs.next()) activeInvId = rs.getLong("id");
            }
        }
        Map<String, Object> invoiceMap = activeInvId != null
            ? POSInvoiceService.loadInvoiceMapInTx(c, restaurantId, activeInvId)
            : null;

        boolean hasUnbilledOrders = false;
        if (invoiceMap != null) {
            @SuppressWarnings("unchecked")
            List<Long> billedIds = (List<Long>) invoiceMap.get("includedOrderIds");
            Set<Long> billedSet = billedIds != null ? new HashSet<>(billedIds) : Set.of();
            for (Long boid : billableOrderIds) {
                if (!billedSet.contains(boid)) {
                    hasUnbilledOrders = true;
                    break;
                }
            }
        } else if (billableOrderCount > 0) {
            hasUnbilledOrders = true;
        }

        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("currency", currency);
        summary.put("orderCount", orders.size());
        summary.put("activeOrderCount", activeOrderCount);
        summary.put("billableOrderCount", billableOrderCount);
        summary.put("subtotal", previewBill.get("subtotal"));
        summary.put("discountAmount", previewBill.get("discountAmount"));
        summary.put("serviceChargeAmount", previewBill.get("serviceChargeAmount"));
        summary.put("taxAmount", previewBill.get("taxAmount"));
        summary.put("taxName", previewBill.get("taxName"));
        summary.put("grandTotal", previewBill.get("grandTotal"));
        summary.put("hasUnbilledOrders", hasUnbilledOrders);

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("currency", currency);
        data.put("table", table);
        data.put("session", sessionMap);
        data.put("orders", orders);
        data.put("invoice", invoiceMap);
        data.put("summary", summary);

        return POSJson.stringify(Map.of("success", true, "data", data));
    }

    private static List<Map<String, Object>> loadSessionOrderItems(Connection c, long orderId) throws SQLException {
        Map<Long, List<Map<String, Object>>> mods = POSReadService.loadOrderItemModifiers(c, orderId);
        List<Map<String, Object>> items = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, menu_item_id, item_name_snapshot, unit_price, unit_modifier_total,
                       quantity, line_total, item_notes, kitchen_status, kot_batch
                FROM order_items
                WHERE order_id=?
                ORDER BY kot_batch ASC, id ASC
                """)) {
            ps.setLong(1, orderId);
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
                    item.put("modifiers", mods.getOrDefault(oiId, List.of()));
                    items.add(item);
                }
            }
        }
        return items;
    }

    private static Map<String, Object> loadTableInfo(Connection c, long restaurantId, long tableId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT id, branch_id, table_number, capacity, location_label, status
                FROM dining_tables WHERE id=? AND restaurant_id=?
                """)) {
            ps.setLong(1, tableId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Table not found.");
                Map<String, Object> table = new LinkedHashMap<>();
                table.put("id", rs.getLong("id"));
                table.put("branchId", rs.getObject("branch_id", Long.class));
                table.put("tableNumber", rs.getString("table_number"));
                table.put("capacity", rs.getInt("capacity"));
                table.put("locationLabel", rs.getString("location_label"));
                table.put("status", rs.getString("status"));
                return table;
            }
        }
    }

    private static String restaurantCurrency(Connection c, long restaurantId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT currency_code FROM restaurants WHERE id=?")) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getString(1) : "INR";
            }
        }
    }

    private static ActiveSession mapSessionRow(ResultSet rs) throws SQLException {
        return new ActiveSession(
            rs.getLong("id"),
            rs.getLong("restaurant_id"),
            rs.getObject("branch_id", Long.class),
            rs.getLong("table_id"),
            rs.getString("session_number"),
            rs.getString("status"),
            rs.getObject("customer_id", Long.class),
            rs.getString("guest_name"),
            rs.getString("guest_phone")
        );
    }

    private static String generateSessionNumber() {
        String date = LocalDate.now().toString().replace("-", "");
        return "DS-" + date + "-" + UUID.randomUUID().toString().substring(0, 6).toUpperCase();
    }

    private static String ts(Timestamp value) {
        return value == null ? null : value.toString();
    }
}
