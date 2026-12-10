package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.time.LocalDate;
import java.util.*;

final class POSOrderService {
    private POSOrderService() {}

    static String create(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.activeBranchId(user);
        long userId = user.id();
        return createInternal(restaurantId, branchId, userId, null, null, "pos", body, ip);
    }

    static String createInternal(
        long restaurantId,
        Long branchId,
        Long userId,
        Long explicitCustomerId,
        Long qrCustomerSessionId,
        String source,
        Map<String, Object> body,
        String ip
    ) throws Exception {
        try (Connection c = Database.getConnection()) {
            c.setAutoCommit(false);
            try {
                Map<String, Object> data = createWithinTx(
                    c, restaurantId, branchId, userId, explicitCustomerId,
                    qrCustomerSessionId, source, body, ip, false
                );
                c.commit();
                Map<String, Object> response = new LinkedHashMap<>();
                response.put("success", true);
                response.put("message", "Order created successfully");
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

    static Map<String, Object> createWithinTx(
        Connection c,
        long restaurantId,
        Long branchId,
        Long userId,
        Long explicitCustomerId,
        Long qrCustomerSessionId,
        String source,
        Map<String, Object> body,
        String ip,
        boolean allowJoinActivePos
    ) throws Exception {
        String requestedType = POSValidation.requiredString(body, "orderType", 20);
        if (!Set.of("dine_in", "takeaway", "delivery").contains(requestedType)) {
            throw new POSException.SemanticValidation("Order type must be dine_in, takeaway, or delivery.");
        }
        String dbOrderType = "dine_in".equals(requestedType) ? "dine_in" : "takeaway";
        Long tableId = "dine_in".equals(requestedType)
            ? POSValidation.requiredPositiveId(body, "tableId") : null;
        if (!"dine_in".equals(requestedType) && body.get("tableId") != null) {
            throw new POSException.BadRequest("Non-dine-in orders must not include a table ID.");
        }
        String deliveryAddress = "delivery".equals(requestedType)
            ? POSValidation.requiredString(body, "deliveryAddress", 255)
            : POSValidation.optionalString(body, "deliveryAddress", 255);

        Long bodyCustomerId = HttpUtil.optionalPositiveId(body, "customerId");
        String customerName = POSValidation.optionalString(body, "customerName", 120);
        String customerPhone = POSValidation.optionalString(body, "customerPhone", 30);
        String notes = POSValidation.optionalString(body, "notes", 255);

        String discountType = "fixed";
        BigDecimal discountValue = BigDecimal.ZERO;
        if (body.get("discount") instanceof Map<?, ?> rawDiscount) {
            @SuppressWarnings("unchecked")
            Map<String, Object> discount = (Map<String, Object>) rawDiscount;
            discountType = POSValidation.requiredString(discount, "type", 20);
            discountValue = POSValidation.requiredDecimal(discount, "value");
            POSBilling.validateMoney(discountValue, "Discount value");
            if (!Set.of("fixed", "percentage").contains(discountType)) {
                throw new POSException.BadRequest("Discount type must be fixed or percentage.");
            }
        } else if ("pos".equals(source)) {
            throw new POSException.BadRequest("Discount is required.");
        }

        Object rawItems = body.get("items");
        if (!(rawItems instanceof List<?> items) || items.isEmpty()) {
            throw new POSException.BadRequest("At least one menu item is required.");
        }
        if (items.size() > 100) throw new POSException.BadRequest("At most 100 items are allowed.");

        boolean collectPaymentNow = HttpUtil.booleanOrDefault(body, "collectPaymentNow", false);
        String paymentMethod = collectPaymentNow
            ? POSValidation.requiredString(body, "paymentMethod", 20)
            : POSValidation.optionalString(body, "paymentMethod", 20);
        if (collectPaymentNow && !Set.of("cash", "upi", "card", "other").contains(paymentMethod)) {
            throw new POSException.BadRequest("Payment method must be cash, upi, card, or other.");
        }
        String paymentRef = POSValidation.optionalString(body, "paymentReference", 100);

        List<RequestedLine> requestedLines = parseRequestedLines(items);
        final String finalDiscountType = discountType;
        final BigDecimal finalDiscountValue = POSBilling.money(discountValue);

        Map<String, Object> tableInfo = null;
        String tableStatus = null;
        if (tableId != null) {
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT id, branch_id, table_number, capacity, location_label, status
                    FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE
                    """)) {
                ps.setLong(1, tableId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Table not found.");
                    Long tBranch = rs.getObject("branch_id", Long.class);
                    if (branchId != null && !branchId.equals(tBranch)) {
                        throw new POSException.NotFound("Table does not belong to the active branch.");
                    }
                    if (branchId == null && tBranch != null) {
                        branchId = tBranch;
                    }
                    tableStatus = rs.getString("status");
                    if ("inactive".equals(tableStatus)) {
                        throw new POSException.Conflict("Selected table is inactive.");
                    }
                    tableInfo = new LinkedHashMap<>();
                    tableInfo.put("id", rs.getLong("id"));
                    tableInfo.put("tableNumber", rs.getString("table_number"));
                    tableInfo.put("capacity", rs.getInt("capacity"));
                    tableInfo.put("locationLabel", rs.getString("location_label"));
                }
            }
        }

        Long customerId = explicitCustomerId != null ? explicitCustomerId : bodyCustomerId;
        if (customerId != null) {
            try (PreparedStatement cust = c.prepareStatement(
                    "SELECT name, phone FROM customers WHERE id=? AND restaurant_id=?")) {
                cust.setLong(1, customerId);
                cust.setLong(2, restaurantId);
                try (ResultSet rs = cust.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Customer not found.");
                    if (customerName == null) customerName = rs.getString("name");
                    if (customerPhone == null) customerPhone = rs.getString("phone");
                }
            }
        } else if (customerPhone != null) {
            customerId = CustomerLedger.resolveOrCreateCustomer(c, restaurantId, customerName, customerPhone);
        }

        DiningSessionService.ActiveSession diningSession = null;
        if (tableId != null) {
            if (!allowJoinActivePos) {
                ReservationService.validateTableReservationForOrder(
                    c, restaurantId, tableId, tableStatus, source, customerPhone
                );
            }
            diningSession = DiningSessionService.openOrJoinInTx(
                c, restaurantId, branchId, tableId, customerId, customerName, customerPhone,
                userId, source, qrCustomerSessionId, allowJoinActivePos
            );
            ReservationService.promoteMatchingConfirmedReservationToSeated(
                c, restaurantId, tableId, customerPhone
            );
            if (qrCustomerSessionId != null) {
                try (PreparedStatement qcsUpd = c.prepareStatement("""
                        UPDATE qr_customer_sessions
                        SET dining_session_id=?
                        WHERE id=? AND restaurant_id=? AND dining_session_id IS NULL
                        """)) {
                    qcsUpd.setLong(1, diningSession.id());
                    qcsUpd.setLong(2, qrCustomerSessionId);
                    qcsUpd.setLong(3, restaurantId);
                    qcsUpd.executeUpdate();
                }
            }
        }

        Map<String, Object> settings = getSettings(c, restaurantId);
        VerifiedLines verified = verifyAndPriceLines(c, restaurantId, requestedLines);

        Map<String, Object> bill = POSBilling.calculate(
            verified.subtotal(), finalDiscountType, finalDiscountValue,
            (BigDecimal) settings.get("taxRate"),
            (BigDecimal) settings.get("serviceChargeRate"));
        bill.put("taxName", settings.get("taxName"));

        String orderNumber = generateOrderNumber();
        long orderId;
        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO orders (
                    restaurant_id, branch_id, table_id, dining_session_id, customer_id,
                    qr_customer_session_id, order_number, order_type, fulfillment_type,
                    delivery_address, source, status, customer_name, customer_phone, notes,
                    subtotal, discount_type, discount_value, discount_amount,
                    service_charge_amount, tax_amount, total_amount, created_by
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, Statement.RETURN_GENERATED_KEYS)) {
            ps.setLong(1, restaurantId);
            if (branchId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, branchId);
            if (tableId == null) ps.setNull(3, Types.BIGINT); else ps.setLong(3, tableId);
            if (diningSession == null) ps.setNull(4, Types.BIGINT); else ps.setLong(4, diningSession.id());
            if (customerId == null) ps.setNull(5, Types.BIGINT); else ps.setLong(5, customerId);
            if (qrCustomerSessionId == null) ps.setNull(6, Types.BIGINT); else ps.setLong(6, qrCustomerSessionId);
            ps.setString(7, orderNumber);
            ps.setString(8, dbOrderType);
            ps.setString(9, requestedType);
            if (deliveryAddress == null) ps.setNull(10, Types.VARCHAR); else ps.setString(10, deliveryAddress);
            ps.setString(11, source);
            ps.setString(12, customerName);
            ps.setString(13, customerPhone);
            ps.setString(14, notes);
            ps.setBigDecimal(15, (BigDecimal) bill.get("subtotal"));
            ps.setString(16, finalDiscountType);
            ps.setBigDecimal(17, finalDiscountValue);
            ps.setBigDecimal(18, (BigDecimal) bill.get("discountAmount"));
            ps.setBigDecimal(19, (BigDecimal) bill.get("serviceChargeAmount"));
            ps.setBigDecimal(20, (BigDecimal) bill.get("taxAmount"));
            ps.setBigDecimal(21, (BigDecimal) bill.get("grandTotal"));
            if (userId == null) ps.setNull(22, Types.BIGINT); else ps.setLong(22, userId);
            ps.executeUpdate();
            try (ResultSet keys = ps.getGeneratedKeys()) {
                if (!keys.next()) throw new SQLException("Order ID was not generated.");
                orderId = keys.getLong(1);
            }
        }

        insertOrderItems(c, orderId, verified.lines(), 1);

        if (tableId != null) {
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE dining_tables SET status='occupied' WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, tableId);
                ps.setLong(2, restaurantId);
                ps.executeUpdate();
            }
        }

        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note)
                VALUES (?, NULL, 'pending', ?, ?)
                """)) {
            ps.setLong(1, orderId);
            if (userId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, userId);
            ps.setString(3, "qr".equals(source) ? "QR customer order placed" : "POS order created");
            ps.executeUpdate();
        }

        Map<String, Object> invoiceData = null;
        if (collectPaymentNow && "pos".equals(source) && userId != null) {
            invoiceData = POSInvoiceService.createAndPayInTx(
                c, restaurantId, branchId, userId, orderId,
                diningSession != null ? diningSession.id() : null,
                paymentMethod, paymentRef, ip
            );
        }

        NotificationService.notify(
            c, restaurantId, branchId, null, "kitchen_staff",
            "new_order",
            "New " + ("qr".equals(source) ? "QR " : "") + "order " + orderNumber,
            verified.lines().size() + " item(s) waiting for kitchen acceptance.",
            "order", orderId
        );

        AuditService.log(c, restaurantId, branchId, userId, "order.created", "order", orderId,
            "Order " + orderNumber + " (" + requestedType + ", " + source + ")", ip);

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("orderId", orderId);
        data.put("orderNumber", orderNumber);
        data.put("orderType", requestedType);
        data.put("fulfillmentType", requestedType);
        data.put("source", source);
        data.put("status", "pending");
        data.put("diningSessionId", diningSession != null ? diningSession.id() : null);
        data.put("diningSessionNumber", diningSession != null ? diningSession.sessionNumber() : null);
        data.put("customerName", customerName);
        data.put("customerPhone", customerPhone);
        data.put("notes", notes);
        data.put("table", tableInfo);
        data.put("items", verified.lines());
        data.put("bill", bill);
        if (invoiceData != null) data.put("invoice", invoiceData);
        return data;
    }

    static String addItemsToOrder(AuthService.UserSession user, long orderId, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Object rawItems = body.get("items");
        if (!(rawItems instanceof List<?> items) || items.isEmpty()) {
            throw new POSException.BadRequest("At least one menu item is required.");
        }
        List<RequestedLine> requestedLines = parseRequestedLines(items);

        return Database.inTransaction(c -> {
            try (PreparedStatement ord = c.prepareStatement(
                    "SELECT branch_id FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                ord.setLong(1, orderId);
                ord.setLong(2, restaurantId);
                try (ResultSet rs = ord.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Order not found.");
                    Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                }
            }
            Long branchId = Authorization.scopedBranchId(user);
            appendLinesInTx(c, restaurantId, branchId, user.id(), orderId, requestedLines, ip);
            return POSReadService.detailInTx(c, restaurantId, orderId);
        });
    }

    static void appendLinesInTx(
        Connection c,
        long restaurantId,
        Long expectedBranchId,
        long userId,
        long orderId,
        List<RequestedLine> requestedLines,
        String ip
    ) throws Exception {
        String discountType;
        BigDecimal discountValue;
        Long branchId;
        Long diningSessionId;
        String status;
        try (PreparedStatement ord = c.prepareStatement("""
                SELECT branch_id, dining_session_id, status, discount_type, discount_value, discount_amount
                FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE
                """)) {
            ord.setLong(1, orderId);
            ord.setLong(2, restaurantId);
            try (ResultSet rs = ord.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Order not found.");
                branchId = rs.getObject("branch_id", Long.class);
                if (expectedBranchId != null && !Objects.equals(expectedBranchId, branchId)) {
                    throw new Authorization.AuthorizationException(
                        403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
                }
                diningSessionId = rs.getObject("dining_session_id", Long.class);
                status = rs.getString("status");
                discountType = rs.getString("discount_type");
                if (discountType == null || discountType.isBlank()) discountType = "fixed";
                discountValue = rs.getBigDecimal("discount_value");
                if (discountValue == null || (discountValue.signum() == 0 && rs.getBigDecimal("discount_amount").signum() > 0 && "fixed".equals(discountType))) {
                    discountValue = rs.getBigDecimal("discount_amount");
                }
            }
        }
        if (Set.of("completed", "cancelled").contains(status)) {
            throw new POSException.Conflict("Cannot add items to a completed or cancelled order.");
        }
        try (PreparedStatement inv = c.prepareStatement("""
                SELECT i.id, i.status
                FROM invoices i
                LEFT JOIN invoice_orders io ON io.invoice_id = i.id
                WHERE i.restaurant_id=? AND i.status<>'void'
                  AND (i.order_id=? OR io.order_id=? OR (i.dining_session_id IS NOT NULL AND i.dining_session_id=?))
                LIMIT 1
                """)) {
            inv.setLong(1, restaurantId);
            inv.setLong(2, orderId);
            inv.setLong(3, orderId);
            if (diningSessionId == null) inv.setNull(4, Types.BIGINT); else inv.setLong(4, diningSessionId);
            try (ResultSet rs = inv.executeQuery()) {
                if (rs.next()) {
                    throw new POSException.Conflict("Cannot modify items on an order after an active invoice has been issued.");
                }
            }
        }

        int nextBatch = 1;
        try (PreparedStatement bps = c.prepareStatement(
                "SELECT COALESCE(MAX(kot_batch), 0) + 1 FROM order_items WHERE order_id=?")) {
            bps.setLong(1, orderId);
            try (ResultSet rs = bps.executeQuery()) {
                if (rs.next()) nextBatch = Math.max(1, rs.getInt(1));
            }
        }

        VerifiedLines added = verifyAndPriceLines(c, restaurantId, requestedLines);
        insertOrderItems(c, orderId, added.lines(), nextBatch);

        BigDecimal newSubtotal = BigDecimal.ZERO;
        try (PreparedStatement sum = c.prepareStatement(
                "SELECT COALESCE(SUM(line_total), 0) FROM order_items WHERE order_id=?")) {
            sum.setLong(1, orderId);
            try (ResultSet rs = sum.executeQuery()) {
                if (rs.next()) newSubtotal = POSBilling.money(rs.getBigDecimal(1));
            }
        }
        if ("fixed".equals(discountType) && discountValue.compareTo(newSubtotal) > 0) {
            discountValue = newSubtotal;
        }
        Map<String, Object> settings = getSettings(c, restaurantId);
        Map<String, Object> bill = POSBilling.calculate(
            newSubtotal, discountType, discountValue,
            (BigDecimal) settings.get("taxRate"),
            (BigDecimal) settings.get("serviceChargeRate"));

        String nextOrderStatus = "ready".equals(status) ? "preparing" : status;
        try (PreparedStatement upd = c.prepareStatement("""
                UPDATE orders
                SET status=?, subtotal=?, discount_type=?, discount_value=?, discount_amount=?,
                    service_charge_amount=?, tax_amount=?, total_amount=?, updated_at=CURRENT_TIMESTAMP
                WHERE id=? AND restaurant_id=?
                """)) {
            upd.setString(1, nextOrderStatus);
            upd.setBigDecimal(2, (BigDecimal) bill.get("subtotal"));
            upd.setString(3, discountType);
            upd.setBigDecimal(4, discountValue);
            upd.setBigDecimal(5, (BigDecimal) bill.get("discountAmount"));
            upd.setBigDecimal(6, (BigDecimal) bill.get("serviceChargeAmount"));
            upd.setBigDecimal(7, (BigDecimal) bill.get("taxAmount"));
            upd.setBigDecimal(8, (BigDecimal) bill.get("grandTotal"));
            upd.setLong(9, orderId);
            upd.setLong(10, restaurantId);
            upd.executeUpdate();
        }
        if (!nextOrderStatus.equals(status)) {
            try (PreparedStatement hist = c.prepareStatement("""
                    INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note)
                    VALUES (?, ?, ?, ?, ?)
                    """)) {
                hist.setLong(1, orderId);
                hist.setString(2, status);
                hist.setString(3, nextOrderStatus);
                hist.setLong(4, userId);
                hist.setString(5, "New items added (Round #" + nextBatch + "); returned to kitchen preparation");
                hist.executeUpdate();
            }
        }

        if (Set.of("accepted", "preparing", "ready").contains(nextOrderStatus)) {
            StockLedger.deductRecipesForOrder(c, restaurantId, orderId, userId);
        }

        NotificationService.notify(
            c, restaurantId, branchId, null, "kitchen_staff",
            "order_updated",
            "Round #" + nextBatch + " added to order #" + orderId,
            added.lines().size() + " additional item(s) waiting in kitchen.",
            "order", orderId
        );
        AuditService.log(c, restaurantId, branchId, userId, "order.items_added", "order", orderId,
            "Added " + added.lines().size() + " item line(s) in Round #" + nextBatch, ip);
    }

    static List<RequestedLine> parseRequestedLines(List<?> items) {
        List<RequestedLine> result = new ArrayList<>();
        int totalQty = 0;
        for (Object raw : items) {
            if (!(raw instanceof Map<?, ?> rawMap)) {
                throw new POSException.BadRequest("Each item must be an object.");
            }
            @SuppressWarnings("unchecked")
            Map<String, Object> item = (Map<String, Object>) rawMap;
            Long itemId = POSValidation.requiredPositiveId(item, "menuItemId");
            Integer quantity = POSValidation.requiredPositiveInteger(item, "quantity");
            if (quantity > 100) throw new POSException.BadRequest("Item quantity cannot exceed 100.");
            totalQty += quantity;
            if (totalQty > 500) throw new POSException.BadRequest("Total item quantity cannot exceed 500.");
            String itemNote = POSValidation.optionalString(item, "notes", 255);
            List<Long> modifierIds = new ArrayList<>();
            if (item.get("modifierIds") instanceof List<?> rawMods) {
                for (Object rawMod : rawMods) {
                    if (rawMod instanceof BigDecimal bd && bd.stripTrailingZeros().scale() <= 0 && bd.signum() > 0) {
                        modifierIds.add(bd.longValueExact());
                    } else {
                        throw new POSException.BadRequest("modifierIds must contain positive integers.");
                    }
                }
            }
            result.add(new RequestedLine(itemId, quantity, itemNote, modifierIds));
        }
        return result;
    }

    private static VerifiedLines verifyAndPriceLines(
        Connection c,
        long restaurantId,
        List<RequestedLine> requestedLines
    ) throws SQLException {
        BigDecimal subtotal = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        List<Map<String, Object>> verified = new ArrayList<>();

        for (RequestedLine line : requestedLines) {
            String itemName;
            BigDecimal unitPrice;
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT m.restaurant_id, m.name, m.price, m.is_available, m.is_active, c.is_active AS cat_active
                    FROM menu_items m JOIN categories c ON c.id=m.category_id
                    WHERE m.id=? FOR UPDATE
                    """)) {
                ps.setLong(1, line.menuItemId());
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Menu item not found.");
                    if (rs.getLong("restaurant_id") != restaurantId) {
                        throw new POSException.NotFound("Menu item does not belong to this restaurant.");
                    }
                    if (rs.getInt("is_available") != 1 || rs.getInt("is_active") != 1 || rs.getInt("cat_active") != 1) {
                        throw new POSException.SemanticValidation("One or more menu items are unavailable.");
                    }
                    itemName = rs.getString("name");
                    unitPrice = POSBilling.money(rs.getBigDecimal("price"));
                }
            }

            BigDecimal modTotal = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
            List<Map<String, Object>> verifiedMods = new ArrayList<>();
            for (Long modId : line.modifierIds()) {
                try (PreparedStatement mps = c.prepareStatement("""
                        SELECT id, name, price_delta
                        FROM menu_item_modifiers
                        WHERE id=? AND menu_item_id=? AND restaurant_id=? AND is_active=1
                        """)) {
                    mps.setLong(1, modId);
                    mps.setLong(2, line.menuItemId());
                    mps.setLong(3, restaurantId);
                    try (ResultSet mrs = mps.executeQuery()) {
                        if (!mrs.next()) {
                            throw new POSException.NotFound("Selected modifier is invalid for this menu item.");
                        }
                        BigDecimal delta = POSBilling.money(mrs.getBigDecimal("price_delta"));
                        modTotal = POSBilling.money(modTotal.add(delta));
                        Map<String, Object> m = new LinkedHashMap<>();
                        m.put("id", mrs.getLong("id"));
                        m.put("name", mrs.getString("name"));
                        m.put("priceDelta", delta);
                        verifiedMods.add(m);
                    }
                }
            }

            BigDecimal effectiveUnit = POSBilling.money(unitPrice.add(modTotal));
            BigDecimal lineTotal = POSBilling.money(effectiveUnit.multiply(BigDecimal.valueOf(line.quantity())));
            subtotal = POSBilling.money(subtotal.add(lineTotal));

            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", line.menuItemId());
            item.put("name", itemName);
            item.put("price", unitPrice);
            item.put("unitModifierTotal", modTotal);
            item.put("quantity", line.quantity());
            item.put("lineTotal", lineTotal);
            item.put("notes", line.notes());
            item.put("modifiers", verifiedMods);
            verified.add(item);
        }
        return new VerifiedLines(subtotal, verified);
    }

    @SuppressWarnings("unchecked")
    private static void insertOrderItems(Connection c, long orderId, List<Map<String, Object>> verifiedLines, int kotBatch)
            throws SQLException {
        for (Map<String, Object> item : verifiedLines) {
            long orderItemId;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO order_items
                        (order_id, menu_item_id, item_name_snapshot, unit_price, unit_modifier_total,
                         quantity, line_total, item_notes, kitchen_status, kot_batch)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, orderId);
                ps.setLong(2, (Long) item.get("id"));
                ps.setString(3, (String) item.get("name"));
                ps.setBigDecimal(4, (BigDecimal) item.get("price"));
                ps.setBigDecimal(5, (BigDecimal) item.get("unitModifierTotal"));
                ps.setInt(6, (Integer) item.get("quantity"));
                ps.setBigDecimal(7, (BigDecimal) item.get("lineTotal"));
                ps.setString(8, (String) item.get("notes"));
                ps.setInt(9, kotBatch);
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    keys.next();
                    orderItemId = keys.getLong(1);
                }
            }
            List<Map<String, Object>> mods = (List<Map<String, Object>>) item.get("modifiers");
            if (mods != null && !mods.isEmpty()) {
                try (PreparedStatement mps = c.prepareStatement("""
                        INSERT INTO order_item_modifiers
                            (order_item_id, modifier_id, modifier_name_snapshot, price_delta)
                        VALUES (?, ?, ?, ?)
                        """)) {
                    for (Map<String, Object> mod : mods) {
                        mps.setLong(1, orderItemId);
                        mps.setLong(2, (Long) mod.get("id"));
                        mps.setString(3, (String) mod.get("name"));
                        mps.setBigDecimal(4, (BigDecimal) mod.get("priceDelta"));
                        mps.addBatch();
                    }
                    mps.executeBatch();
                }
            }
        }
    }

    static Map<String, Object> getSettings(Connection c, long restaurantId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT COALESCE(tax_name,'Tax'), COALESCE(tax_rate,0), COALESCE(service_charge_rate,0)
                FROM restaurant_settings WHERE restaurant_id=?
                """)) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                Map<String, Object> values = new LinkedHashMap<>();
                if (!rs.next()) {
                    values.put("taxName", "Tax");
                    values.put("taxRate", BigDecimal.ZERO);
                    values.put("serviceChargeRate", BigDecimal.ZERO);
                } else {
                    values.put("taxName", rs.getString(1));
                    values.put("taxRate", rs.getBigDecimal(2));
                    values.put("serviceChargeRate", rs.getBigDecimal(3));
                }
                return values;
            }
        }
    }

    private static String generateOrderNumber() {
        String date = LocalDate.now().toString().replace("-", "");
        return "ORD-" + date + "-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
    }

    static record RequestedLine(long menuItemId, int quantity, String notes, List<Long> modifierIds) {}
    private record VerifiedLines(BigDecimal subtotal, List<Map<String, Object>> lines) {}
}
