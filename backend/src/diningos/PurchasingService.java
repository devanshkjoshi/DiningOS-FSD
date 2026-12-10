package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.time.LocalDate;
import java.util.*;

final class PurchasingService {
    private PurchasingService() {}

    static Map<String, Object> listSuppliers(long restaurantId, Map<String, String> query) throws Exception {
        String search = POSValidation.optionalQuery(query, "search");
        boolean includeInactive = "true".equalsIgnoreCase(query.get("includeInactive"));

        StringBuilder sql = new StringBuilder("""
            SELECT s.id, s.name, s.contact_person, s.phone, s.email, s.address, s.is_active,
                   (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id=s.id AND po.restaurant_id=s.restaurant_id) AS po_count
            FROM suppliers s
            WHERE s.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (!includeInactive) sql.append(" AND s.is_active=1");
        if (search != null) {
            sql.append(" AND (s.name LIKE ? OR s.contact_person LIKE ? OR s.phone LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }
        sql.append(" ORDER BY s.name ASC");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> suppliers = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) suppliers.add(mapSupplier(rs));
            }
            return Map.of("suppliers", suppliers);
        }
    }

    static Map<String, Object> saveSupplier(AuthService.UserSession user, Long id, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 140);
        String contact = POSValidation.optionalString(body, "contactPerson", 120);
        String phone = POSValidation.optionalString(body, "phone", 30);
        String email = POSValidation.optionalString(body, "email", 190);
        String address = POSValidation.optionalString(body, "address", 2000);
        boolean active = HttpUtil.booleanOrDefault(body, "isActive", true);

        return Database.inTransaction(c -> {
            long targetId;
            if (id == null) {
                try (PreparedStatement ps = c.prepareStatement("""
                        INSERT INTO suppliers (restaurant_id, name, contact_person, phone, email, address, is_active)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """, Statement.RETURN_GENERATED_KEYS)) {
                    ps.setLong(1, restaurantId);
                    ps.setString(2, name);
                    setNullable(ps, 3, contact);
                    setNullable(ps, 4, phone);
                    setNullable(ps, 5, email);
                    setNullable(ps, 6, address);
                    ps.setBoolean(7, active);
                    ps.executeUpdate();
                    try (ResultSet keys = ps.getGeneratedKeys()) {
                        keys.next();
                        targetId = keys.getLong(1);
                    }
                }
            } else {
                targetId = id;
                try (PreparedStatement ps = c.prepareStatement("""
                        UPDATE suppliers SET name=?, contact_person=?, phone=?, email=?, address=?, is_active=?
                        WHERE id=? AND restaurant_id=?
                        """)) {
                    ps.setString(1, name);
                    setNullable(ps, 2, contact);
                    setNullable(ps, 3, phone);
                    setNullable(ps, 4, email);
                    setNullable(ps, 5, address);
                    ps.setBoolean(6, active);
                    ps.setLong(7, targetId);
                    ps.setLong(8, restaurantId);
                    if (ps.executeUpdate() == 0) throw new POSException.NotFound("Supplier not found.");
                }
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                id == null ? "supplier.created" : "supplier.updated", "supplier", targetId,
                "Supplier saved: " + name, ip);
            return getSupplierById(c, restaurantId, targetId);
        });
    }

    static void deactivateSupplier(AuthService.UserSession user, long id, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE suppliers SET is_active=0 WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, id);
                ps.setLong(2, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Supplier not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "supplier.deactivated", "supplier", id, "Supplier deactivated", ip);
            return null;
        });
    }

    static Map<String, Object> listPurchaseOrders(AuthService.UserSession user, Map<String, String> query)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        String status = POSValidation.allowedQuery(query, "status",
            Set.of("draft", "ordered", "partially_received", "received", "cancelled"));

        StringBuilder sql = new StringBuilder("""
            SELECT po.id, po.branch_id, po.supplier_id, s.name AS supplier_name, po.purchase_number,
                   po.status, po.subtotal, po.tax_amount, po.total_amount, po.notes,
                   po.ordered_at, po.received_at, po.created_at
            FROM purchase_orders po
            JOIN suppliers s ON s.id = po.supplier_id
            WHERE po.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (branchId != null) {
            sql.append(" AND po.branch_id=?");
            params.add(branchId);
        }
        if (status != null) {
            sql.append(" AND po.status=?");
            params.add(status);
        }
        sql.append(" ORDER BY po.created_at DESC, po.id DESC LIMIT 100");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            POSValidation.bind(ps, params);
            List<Map<String, Object>> orders = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) orders.add(mapPO(rs));
            }
            return Map.of("purchaseOrders", orders);
        }
    }

    static Map<String, Object> getPurchaseOrder(AuthService.UserSession user, long poId) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        try (Connection c = Database.getConnection()) {
            Map<String, Object> po = getPOById(c, restaurantId, poId);
            Authorization.ensureBranchAccess(user, (Long) po.get("branchId"));
            return po;
        }
    }

    static Map<String, Object> createPurchaseOrder(AuthService.UserSession user, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        long supplierId = POSValidation.requiredPositiveId(body, "supplierId");
        String status = body.containsKey("status") ? POSValidation.requiredString(body, "status", 20) : "ordered";
        if (!Set.of("draft", "ordered").contains(status)) {
            throw new POSException.BadRequest("Initial PO status must be draft or ordered.");
        }
        BigDecimal taxAmount = HttpUtil.optionalDecimal(body, "taxAmount", 2);
        if (taxAmount == null) taxAmount = BigDecimal.ZERO.setScale(2);
        if (taxAmount.signum() < 0) throw new POSException.BadRequest("Tax amount cannot be negative.");
        String notes = POSValidation.optionalString(body, "notes", 2000);
        List<Map<String, Object>> items = HttpUtil.optionalObjectList(body, "items");
        if (items == null || items.isEmpty()) throw new POSException.BadRequest("At least one PO item is required.");

        List<POLine> lines = new ArrayList<>();
        BigDecimal subtotal = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
        for (Map<String, Object> row : items) {
            long ingId = POSValidation.requiredPositiveId(row, "ingredientId");
            BigDecimal qty = HttpUtil.requiredDecimal(row, "quantityOrdered", 3);
            if (qty.signum() <= 0) throw new POSException.BadRequest("Quantity ordered must be positive.");
            BigDecimal unitCost = HttpUtil.requiredDecimal(row, "unitCost", 4);
            if (unitCost.signum() < 0) throw new POSException.BadRequest("Unit cost cannot be negative.");
            BigDecimal lineTotal = qty.multiply(unitCost).setScale(2, RoundingMode.HALF_UP);
            subtotal = subtotal.add(lineTotal);
            lines.add(new POLine(ingId, qty, unitCost, lineTotal));
        }
        BigDecimal totalAmount = subtotal.add(taxAmount).setScale(2, RoundingMode.HALF_UP);

        final BigDecimal finalSub = subtotal;
        final BigDecimal finalTax = taxAmount;
        return Database.inTransaction(c -> {
            try (PreparedStatement sps = c.prepareStatement(
                    "SELECT id FROM suppliers WHERE id=? AND restaurant_id=? AND is_active=1")) {
                sps.setLong(1, supplierId);
                sps.setLong(2, restaurantId);
                try (ResultSet rs = sps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Active supplier not found.");
                }
            }
            for (POLine line : lines) {
                try (PreparedStatement ips = c.prepareStatement(
                        "SELECT id FROM ingredients WHERE id=? AND restaurant_id=?")) {
                    ips.setLong(1, line.ingredientId());
                    ips.setLong(2, restaurantId);
                    try (ResultSet rs = ips.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Ingredient not found.");
                    }
                }
            }

            String poNumber = "PO-" + LocalDate.now().toString().replace("-", "") + "-"
                + UUID.randomUUID().toString().substring(0, 6).toUpperCase();
            long poId;
            try (PreparedStatement ps = c.prepareStatement("""
                    INSERT INTO purchase_orders
                        (restaurant_id, branch_id, supplier_id, purchase_number, status,
                         subtotal, tax_amount, total_amount, notes, ordered_at, created_by)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, Statement.RETURN_GENERATED_KEYS)) {
                ps.setLong(1, restaurantId);
                ps.setLong(2, branchId);
                ps.setLong(3, supplierId);
                ps.setString(4, poNumber);
                ps.setString(5, status);
                ps.setBigDecimal(6, finalSub);
                ps.setBigDecimal(7, finalTax);
                ps.setBigDecimal(8, totalAmount);
                setNullable(ps, 9, notes);
                if ("ordered".equals(status)) ps.setTimestamp(10, new Timestamp(System.currentTimeMillis()));
                else ps.setNull(10, Types.TIMESTAMP);
                ps.setLong(11, user.id());
                ps.executeUpdate();
                try (ResultSet keys = ps.getGeneratedKeys()) {
                    keys.next();
                    poId = keys.getLong(1);
                }
            }

            try (PreparedStatement lps = c.prepareStatement("""
                    INSERT INTO purchase_order_items
                        (purchase_order_id, ingredient_id, quantity_ordered, quantity_received, unit_cost, line_total)
                    VALUES (?, ?, ?, 0.000, ?, ?)
                    """)) {
                for (POLine line : lines) {
                    lps.setLong(1, poId);
                    lps.setLong(2, line.ingredientId());
                    lps.setBigDecimal(3, line.qty());
                    lps.setBigDecimal(4, line.unitCost());
                    lps.setBigDecimal(5, line.lineTotal());
                    lps.addBatch();
                }
                lps.executeBatch();
            }

            AuditService.log(c, restaurantId, branchId, user.id(), "purchase_order.created", "purchase_order", poId,
                "Created " + poNumber + " (" + status + ")", ip);
            return getPOById(c, restaurantId, poId);
        });
    }

    static Map<String, Object> receivePurchaseOrder(
        AuthService.UserSession user, long poId, Map<String, Object> body, String ip
    ) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        List<Map<String, Object>> items = HttpUtil.optionalObjectList(body, "items");

        return Database.inTransaction(c -> {
            String status;
            Long poBranchId;
            String poNumber;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT branch_id, purchase_number, status FROM purchase_orders WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                ps.setLong(1, poId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Purchase order not found.");
                    poBranchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, poBranchId);
                    poNumber = rs.getString("purchase_number");
                    status = rs.getString("status");
                }
            }
            if (Set.of("received", "cancelled").contains(status)) {
                throw new POSException.Conflict("Purchase order is already " + status + ".");
            }

            Long effectiveBranch = poBranchId != null ? poBranchId : Authorization.activeBranchId(user);
            Map<Long, BigDecimal> toReceive = new LinkedHashMap<>();
            if (items == null || items.isEmpty()) {
                // Receive all remaining quantities
                try (PreparedStatement ips = c.prepareStatement(
                        "SELECT id, quantity_ordered - quantity_received AS remaining FROM purchase_order_items WHERE purchase_order_id=? FOR UPDATE")) {
                    ips.setLong(1, poId);
                    try (ResultSet rs = ips.executeQuery()) {
                        while (rs.next()) {
                            BigDecimal rem = rs.getBigDecimal("remaining");
                            if (rem.signum() > 0) toReceive.put(rs.getLong("id"), rem);
                        }
                    }
                }
            } else {
                for (Map<String, Object> row : items) {
                    long lineId = POSValidation.requiredPositiveId(row, "purchaseOrderItemId");
                    BigDecimal qty = HttpUtil.requiredDecimal(row, "quantityReceived", 3);
                    if (qty.signum() < 0) throw new POSException.BadRequest("Received quantity cannot be negative.");
                    if (qty.signum() > 0) toReceive.merge(lineId, qty, BigDecimal::add);
                }
            }
            if (toReceive.isEmpty()) {
                throw new POSException.SemanticValidation("No positive quantities specified to receive.");
            }

            for (Map.Entry<Long, BigDecimal> entry : toReceive.entrySet()) {
                long lineId = entry.getKey();
                BigDecimal addQty = entry.getValue();
                long ingId;
                BigDecimal ordered;
                BigDecimal received;
                BigDecimal unitCost;
                try (PreparedStatement lps = c.prepareStatement("""
                        SELECT ingredient_id, quantity_ordered, quantity_received, unit_cost
                        FROM purchase_order_items
                        WHERE id=? AND purchase_order_id=? FOR UPDATE
                        """)) {
                    lps.setLong(1, lineId);
                    lps.setLong(2, poId);
                    try (ResultSet rs = lps.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Purchase order line item not found.");
                        ingId = rs.getLong("ingredient_id");
                        ordered = rs.getBigDecimal("quantity_ordered");
                        received = rs.getBigDecimal("quantity_received");
                        unitCost = rs.getBigDecimal("unit_cost");
                    }
                }
                BigDecimal newReceived = received.add(addQty);
                if (newReceived.compareTo(ordered) > 0) {
                    throw new POSException.Conflict("Cannot receive more than ordered quantity.");
                }
                try (PreparedStatement updLine = c.prepareStatement(
                        "UPDATE purchase_order_items SET quantity_received=? WHERE id=?")) {
                    updLine.setBigDecimal(1, newReceived);
                    updLine.setLong(2, lineId);
                    updLine.executeUpdate();
                }
                try (PreparedStatement updCost = c.prepareStatement(
                        "UPDATE ingredients SET unit_cost=? WHERE id=? AND restaurant_id=?")) {
                    updCost.setBigDecimal(1, unitCost);
                    updCost.setLong(2, ingId);
                    updCost.setLong(3, restaurantId);
                    updCost.executeUpdate();
                }
                StockLedger.applyMovement(c, restaurantId, effectiveBranch, ingId, "purchase",
                    addQty, unitCost, "purchase_order", poId, "Received via " + poNumber, user.id());
            }

            boolean allReceived = true;
            try (PreparedStatement chk = c.prepareStatement(
                    "SELECT COUNT(*) FROM purchase_order_items WHERE purchase_order_id=? AND quantity_received < quantity_ordered")) {
                chk.setLong(1, poId);
                try (ResultSet rs = chk.executeQuery()) {
                    rs.next();
                    allReceived = rs.getLong(1) == 0;
                }
            }
            String newStatus = allReceived ? "received" : "partially_received";
            try (PreparedStatement updPo = c.prepareStatement("""
                    UPDATE purchase_orders
                    SET status=?, received_at=CASE WHEN ?='received' THEN NOW() ELSE received_at END
                    WHERE id=? AND restaurant_id=?
                    """)) {
                updPo.setString(1, newStatus);
                updPo.setString(2, newStatus);
                updPo.setLong(3, poId);
                updPo.setLong(4, restaurantId);
                updPo.executeUpdate();
            }

            AuditService.log(c, restaurantId, effectiveBranch, user.id(),
                "purchase_order.received", "purchase_order", poId,
                poNumber + " marked " + newStatus, ip);
            return getPOById(c, restaurantId, poId);
        });
    }

    static Map<String, Object> cancelPurchaseOrder(AuthService.UserSession user, long poId, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        return Database.inTransaction(c -> {
            String status;
            Long poBranchId;
            String poNumber;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT branch_id, purchase_number, status FROM purchase_orders WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                ps.setLong(1, poId);
                ps.setLong(2, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Purchase order not found.");
                    poBranchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, poBranchId);
                    poNumber = rs.getString("purchase_number");
                    status = rs.getString("status");
                }
            }
            if (!Set.of("draft", "ordered").contains(status)) {
                throw new POSException.Conflict("Only draft or ordered purchase orders can be cancelled.");
            }
            try (PreparedStatement upd = c.prepareStatement(
                    "UPDATE purchase_orders SET status='cancelled' WHERE id=? AND restaurant_id=?")) {
                upd.setLong(1, poId);
                upd.setLong(2, restaurantId);
                upd.executeUpdate();
            }
            AuditService.log(c, restaurantId, poBranchId, user.id(),
                "purchase_order.cancelled", "purchase_order", poId, "Cancelled " + poNumber, ip);
            return getPOById(c, restaurantId, poId);
        });
    }

    private static Map<String, Object> getSupplierById(Connection c, long restaurantId, long id) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT s.id, s.name, s.contact_person, s.phone, s.email, s.address, s.is_active,
                       (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id=s.id AND po.restaurant_id=s.restaurant_id) AS po_count
                FROM suppliers s WHERE s.id=? AND s.restaurant_id=?
                """)) {
            ps.setLong(1, id);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Supplier not found.");
                return mapSupplier(rs);
            }
        }
    }

    private static Map<String, Object> getPOById(Connection c, long restaurantId, long poId) throws SQLException {
        Map<String, Object> po;
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT po.id, po.branch_id, po.supplier_id, s.name AS supplier_name, po.purchase_number,
                       po.status, po.subtotal, po.tax_amount, po.total_amount, po.notes,
                       po.ordered_at, po.received_at, po.created_at
                FROM purchase_orders po
                JOIN suppliers s ON s.id = po.supplier_id
                WHERE po.id=? AND po.restaurant_id=?
                """)) {
            ps.setLong(1, poId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Purchase order not found.");
                po = mapPO(rs);
            }
        }
        List<Map<String, Object>> items = new ArrayList<>();
        try (PreparedStatement lps = c.prepareStatement("""
                SELECT poi.id, poi.ingredient_id, i.name AS ingredient_name, i.unit,
                       poi.quantity_ordered, poi.quantity_received, poi.unit_cost, poi.line_total
                FROM purchase_order_items poi
                JOIN ingredients i ON i.id = poi.ingredient_id
                WHERE poi.purchase_order_id=?
                ORDER BY poi.id ASC
                """)) {
            lps.setLong(1, poId);
            try (ResultSet rs = lps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> line = new LinkedHashMap<>();
                    line.put("id", rs.getLong("id"));
                    line.put("ingredientId", rs.getLong("ingredient_id"));
                    line.put("ingredientName", rs.getString("ingredient_name"));
                    line.put("unit", rs.getString("unit"));
                    line.put("quantityOrdered", rs.getBigDecimal("quantity_ordered"));
                    line.put("quantityReceived", rs.getBigDecimal("quantity_received"));
                    line.put("unitCost", rs.getBigDecimal("unit_cost"));
                    line.put("lineTotal", rs.getBigDecimal("line_total"));
                    items.add(line);
                }
            }
        }
        po.put("items", items);
        return po;
    }

    private static Map<String, Object> mapSupplier(ResultSet rs) throws SQLException {
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("id", rs.getLong("id"));
        s.put("name", rs.getString("name"));
        s.put("contactPerson", rs.getString("contact_person"));
        s.put("phone", rs.getString("phone"));
        s.put("email", rs.getString("email"));
        s.put("address", rs.getString("address"));
        s.put("isActive", rs.getBoolean("is_active"));
        s.put("purchaseOrderCount", rs.getInt("po_count"));
        return s;
    }

    private static Map<String, Object> mapPO(ResultSet rs) throws SQLException {
        Map<String, Object> po = new LinkedHashMap<>();
        po.put("id", rs.getLong("id"));
        po.put("branchId", rs.getObject("branch_id", Long.class));
        po.put("supplierId", rs.getLong("supplier_id"));
        po.put("supplierName", rs.getString("supplier_name"));
        po.put("purchaseNumber", rs.getString("purchase_number"));
        po.put("status", rs.getString("status"));
        po.put("subtotal", rs.getBigDecimal("subtotal"));
        po.put("taxAmount", rs.getBigDecimal("tax_amount"));
        po.put("totalAmount", rs.getBigDecimal("total_amount"));
        po.put("notes", rs.getString("notes"));
        po.put("orderedAt", rs.getTimestamp("ordered_at") != null ? rs.getTimestamp("ordered_at").toString() : null);
        po.put("receivedAt", rs.getTimestamp("received_at") != null ? rs.getTimestamp("received_at").toString() : null);
        po.put("createdAt", rs.getTimestamp("created_at").toString());
        return po;
    }

    private static void setNullable(PreparedStatement ps, int idx, String val) throws SQLException {
        if (val == null || val.isBlank()) ps.setNull(idx, Types.VARCHAR);
        else ps.setString(idx, val.trim());
    }

    private record POLine(long ingredientId, BigDecimal qty, BigDecimal unitCost, BigDecimal lineTotal) {}
}
