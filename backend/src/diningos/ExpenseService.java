package diningos;

import java.math.BigDecimal;
import java.sql.*;
import java.time.LocalDate;
import java.util.*;

final class ExpenseService {
    private ExpenseService() {}

    static Map<String, Object> listCategories(long restaurantId) throws Exception {
        try (Connection c = Database.getConnection();
             PreparedStatement ps = c.prepareStatement(
                 "SELECT id, name FROM expense_categories WHERE restaurant_id=? ORDER BY name ASC")) {
            ps.setLong(1, restaurantId);
            List<Map<String, Object>> cats = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    cats.add(Map.of("id", rs.getLong("id"), "name", rs.getString("name")));
                }
            }
            return Map.of("categories", cats);
        }
    }

    static Map<String, Object> saveCategory(AuthService.UserSession user, Long id, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String name = POSValidation.requiredString(body, "name", 100);
        return Database.inTransaction(c -> {
            long targetId;
            if (id == null) {
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO expense_categories (restaurant_id, name) VALUES (?, ?)",
                        Statement.RETURN_GENERATED_KEYS)) {
                    ps.setLong(1, restaurantId);
                    ps.setString(2, name);
                    ps.executeUpdate();
                    try (ResultSet keys = ps.getGeneratedKeys()) {
                        keys.next();
                        targetId = keys.getLong(1);
                    }
                }
            } else {
                targetId = id;
                try (PreparedStatement ps = c.prepareStatement(
                        "UPDATE expense_categories SET name=? WHERE id=? AND restaurant_id=?")) {
                    ps.setString(1, name);
                    ps.setLong(2, targetId);
                    ps.setLong(3, restaurantId);
                    if (ps.executeUpdate() == 0) throw new POSException.NotFound("Expense category not found.");
                }
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                id == null ? "expense_category.created" : "expense_category.updated",
                "expense_category", targetId, "Category: " + name, ip);
            return Map.of("id", targetId, "name", name);
        });
    }

    static void deleteCategory(AuthService.UserSession user, long id, String ip) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Database.inTransaction(c -> {
            try (PreparedStatement ps = c.prepareStatement(
                    "DELETE FROM expense_categories WHERE id=? AND restaurant_id=?")) {
                ps.setLong(1, id);
                ps.setLong(2, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Expense category not found.");
            }
            AuditService.log(c, restaurantId, user.activeBranchId(), user.id(),
                "expense_category.deleted", "expense_category", id, "Expense category deleted", ip);
            return null;
        });
    }

    static Map<String, Object> list(AuthService.UserSession user, Map<String, String> query) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        String search = POSValidation.optionalQuery(query, "search");
        String catParam = POSValidation.optionalQuery(query, "categoryId");
        LocalDate from = POSValidation.dateQuery(query, "from");
        LocalDate to = POSValidation.dateQuery(query, "to");
        boolean includeVoid = "true".equalsIgnoreCase(query.get("includeVoid"));

        StringBuilder sql = new StringBuilder("""
            SELECT e.id, e.branch_id, e.category_id, ec.name AS category_name, e.title,
                   e.amount, e.expense_date, e.payment_method, e.notes, e.receipt_path,
                   e.status, e.void_reason, e.created_at, u.full_name AS actor_name
            FROM expenses e
            JOIN expense_categories ec ON ec.id = e.category_id
            LEFT JOIN users u ON u.id = e.created_by
            WHERE e.restaurant_id=?
            """);
        List<Object> params = new ArrayList<>();
        params.add(restaurantId);
        if (branchId != null) {
            sql.append(" AND e.branch_id=?");
            params.add(branchId);
        }
        if (!includeVoid) sql.append(" AND e.status='active'");
        if (catParam != null) {
            sql.append(" AND e.category_id=?");
            params.add(HttpUtil.parseId(catParam));
        }
        if (from != null) {
            sql.append(" AND e.expense_date >= ?");
            params.add(java.sql.Date.valueOf(from));
        }
        if (to != null) {
            sql.append(" AND e.expense_date <= ?");
            params.add(java.sql.Date.valueOf(to));
        }
        if (search != null) {
            sql.append(" AND (e.title LIKE ? OR e.notes LIKE ? OR ec.name LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like);
        }
        sql.append(" ORDER BY e.expense_date DESC, e.id DESC LIMIT 100");

        try (Connection c = Database.getConnection(); PreparedStatement ps = c.prepareStatement(sql.toString())) {
            for (int i = 0; i < params.size(); i++) {
                Object val = params.get(i);
                if (val instanceof java.sql.Date d) ps.setDate(i + 1, d);
                else if (val instanceof Long l) ps.setLong(i + 1, l);
                else ps.setString(i + 1, String.valueOf(val));
            }
            List<Map<String, Object>> expenses = new ArrayList<>();
            BigDecimal totalActive = BigDecimal.ZERO;
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> e = mapExpense(rs);
                    if ("active".equals(rs.getString("status"))) {
                        totalActive = totalActive.add(rs.getBigDecimal("amount"));
                    }
                    expenses.add(e);
                }
            }
            return Map.of("expenses", expenses, "totalAmount", totalActive);
        }
    }

    static Map<String, Object> save(AuthService.UserSession user, Long id, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        long branchId = Authorization.activeBranchId(user);
        long categoryId = POSValidation.requiredPositiveId(body, "categoryId");
        String title = POSValidation.requiredString(body, "title", 150);
        BigDecimal amount = POSValidation.requiredDecimal(body, "amount");
        POSBilling.validateMoney(amount, "Amount");
        if (amount.signum() <= 0) throw new POSException.BadRequest("Expense amount must be greater than zero.");
        LocalDate date;
        try {
            date = LocalDate.parse(POSValidation.requiredString(body, "expenseDate", 20));
        } catch (Exception e) {
            throw new POSException.BadRequest("Expense date must use YYYY-MM-DD.");
        }
        String method = POSValidation.requiredString(body, "paymentMethod", 20);
        if (!Set.of("cash", "upi", "card", "bank_transfer", "other").contains(method)) {
            throw new POSException.BadRequest("Invalid payment method.");
        }
        String notes = POSValidation.optionalString(body, "notes", 2000);
        String receiptData = POSValidation.optionalString(body, "receiptData", 300_000);

        return Database.inTransaction(c -> {
            try (PreparedStatement cps = c.prepareStatement(
                    "SELECT id FROM expense_categories WHERE id=? AND restaurant_id=?")) {
                cps.setLong(1, categoryId);
                cps.setLong(2, restaurantId);
                try (ResultSet rs = cps.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Expense category not found.");
                }
            }
            String receiptPath = receiptData != null ? UploadService.saveBase64Image("receipts", receiptData) : null;

            long targetId;
            if (id == null) {
                try (PreparedStatement ps = c.prepareStatement("""
                        INSERT INTO expenses
                            (restaurant_id, branch_id, category_id, title, amount, expense_date, payment_method, notes, receipt_path, status, created_by)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
                        """, Statement.RETURN_GENERATED_KEYS)) {
                    ps.setLong(1, restaurantId);
                    ps.setLong(2, branchId);
                    ps.setLong(3, categoryId);
                    ps.setString(4, title);
                    ps.setBigDecimal(5, POSBilling.money(amount));
                    ps.setDate(6, java.sql.Date.valueOf(date));
                    ps.setString(7, method);
                    if (notes == null) ps.setNull(8, Types.VARCHAR); else ps.setString(8, notes);
                    if (receiptPath == null) ps.setNull(9, Types.VARCHAR); else ps.setString(9, receiptPath);
                    ps.setLong(10, user.id());
                    ps.executeUpdate();
                    try (ResultSet keys = ps.getGeneratedKeys()) {
                        keys.next();
                        targetId = keys.getLong(1);
                    }
                }
            } else {
                targetId = id;
                String existingStatus;
                String existingReceipt;
                try (PreparedStatement chk = c.prepareStatement(
                        "SELECT branch_id, status, receipt_path FROM expenses WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                    chk.setLong(1, targetId);
                    chk.setLong(2, restaurantId);
                    try (ResultSet rs = chk.executeQuery()) {
                        if (!rs.next()) throw new POSException.NotFound("Expense not found.");
                        Authorization.ensureBranchAccess(user, rs.getObject("branch_id", Long.class));
                        existingStatus = rs.getString("status");
                        existingReceipt = rs.getString("receipt_path");
                    }
                }
                if ("void".equals(existingStatus)) {
                    throw new POSException.Conflict("Voided expenses cannot be edited.");
                }
                String finalReceipt = receiptPath != null ? receiptPath : existingReceipt;
                try (PreparedStatement ps = c.prepareStatement("""
                        UPDATE expenses
                        SET category_id=?, title=?, amount=?, expense_date=?, payment_method=?, notes=?, receipt_path=?
                        WHERE id=? AND restaurant_id=?
                        """)) {
                    ps.setLong(1, categoryId);
                    ps.setString(2, title);
                    ps.setBigDecimal(3, POSBilling.money(amount));
                    ps.setDate(4, java.sql.Date.valueOf(date));
                    ps.setString(5, method);
                    if (notes == null) ps.setNull(6, Types.VARCHAR); else ps.setString(6, notes);
                    if (finalReceipt == null) ps.setNull(7, Types.VARCHAR); else ps.setString(7, finalReceipt);
                    ps.setLong(8, targetId);
                    ps.setLong(9, restaurantId);
                    ps.executeUpdate();
                }
            }

            AuditService.log(c, restaurantId, branchId, user.id(),
                id == null ? "expense.created" : "expense.updated", "expense", targetId,
                title + " (" + amount.toPlainString() + ")", ip);
            return getById(c, restaurantId, targetId);
        });
    }

    static Map<String, Object> voidExpense(AuthService.UserSession user, long id, Map<String, Object> body, String ip)
            throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        String reason = body != null && body.containsKey("reason")
            ? POSValidation.requiredString(body, "reason", 255)
            : "Voided by administrator";
        return Database.inTransaction(c -> {
            Long expBranchId;
            try (PreparedStatement chk = c.prepareStatement(
                    "SELECT branch_id, status FROM expenses WHERE id=? AND restaurant_id=? FOR UPDATE")) {
                chk.setLong(1, id);
                chk.setLong(2, restaurantId);
                try (ResultSet rs = chk.executeQuery()) {
                    if (!rs.next()) throw new POSException.NotFound("Expense not found.");
                    expBranchId = rs.getObject("branch_id", Long.class);
                    Authorization.ensureBranchAccess(user, expBranchId);
                    if (!"active".equals(rs.getString("status"))) {
                        throw new POSException.NotFound("Active expense not found.");
                    }
                }
            }
            try (PreparedStatement ps = c.prepareStatement("""
                    UPDATE expenses SET status='void', void_reason=?, voided_by=?, voided_at=NOW()
                    WHERE id=? AND restaurant_id=? AND status='active'
                    """)) {
                ps.setString(1, reason);
                ps.setLong(2, user.id());
                ps.setLong(3, id);
                ps.setLong(4, restaurantId);
                if (ps.executeUpdate() == 0) throw new POSException.NotFound("Active expense not found.");
            }
            AuditService.log(c, restaurantId, expBranchId, user.id(),
                "expense.voided", "expense", id, "Expense voided: " + reason, ip);
            return getById(c, restaurantId, id);
        });
    }

    private static Map<String, Object> getById(Connection c, long restaurantId, long id) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT e.id, e.branch_id, e.category_id, ec.name AS category_name, e.title,
                       e.amount, e.expense_date, e.payment_method, e.notes, e.receipt_path,
                       e.status, e.void_reason, e.created_at, u.full_name AS actor_name
                FROM expenses e
                JOIN expense_categories ec ON ec.id = e.category_id
                LEFT JOIN users u ON u.id = e.created_by
                WHERE e.id=? AND e.restaurant_id=?
                """)) {
            ps.setLong(1, id);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new POSException.NotFound("Expense not found.");
                return mapExpense(rs);
            }
        }
    }

    private static Map<String, Object> mapExpense(ResultSet rs) throws SQLException {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("id", rs.getLong("id"));
        e.put("branchId", rs.getObject("branch_id", Long.class));
        e.put("categoryId", rs.getLong("category_id"));
        e.put("categoryName", rs.getString("category_name"));
        e.put("title", rs.getString("title"));
        e.put("amount", rs.getBigDecimal("amount"));
        e.put("expenseDate", rs.getDate("expense_date").toString());
        e.put("paymentMethod", rs.getString("payment_method"));
        e.put("notes", rs.getString("notes"));
        e.put("receiptPath", rs.getString("receipt_path"));
        e.put("status", rs.getString("status"));
        e.put("voidReason", rs.getString("void_reason"));
        e.put("actorName", rs.getString("actor_name"));
        e.put("createdAt", rs.getTimestamp("created_at").toString());
        return e;
    }
}
