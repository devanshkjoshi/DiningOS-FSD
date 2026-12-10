package diningos;

import java.math.BigDecimal;
import java.sql.*;

final class CustomerLedger {
    private CustomerLedger() {}

    static Long resolveOrCreateCustomer(Connection c, long restaurantId, String name, String phone)
            throws SQLException {
        if (phone == null || phone.isBlank()) return null;
        String normalizedPhone = normalizePhone(phone);
        if (normalizedPhone.isEmpty()) return null;

        try (PreparedStatement sel = c.prepareStatement(
                "SELECT id, name FROM customers WHERE restaurant_id=? AND phone=? FOR UPDATE")) {
            sel.setLong(1, restaurantId);
            sel.setString(2, normalizedPhone);
            try (ResultSet rs = sel.executeQuery()) {
                if (rs.next()) {
                    long id = rs.getLong("id");
                    if (name != null && !name.isBlank() && !name.trim().equals(rs.getString("name"))) {
                        try (PreparedStatement upd = c.prepareStatement(
                                "UPDATE customers SET name=? WHERE id=?")) {
                            upd.setString(1, name.trim());
                            upd.setLong(2, id);
                            upd.executeUpdate();
                        }
                    }
                    return id;
                }
            }
        }

        String displayName = (name == null || name.isBlank()) ? "Guest " + normalizedPhone : name.trim();
        try (PreparedStatement ins = c.prepareStatement(
                "INSERT INTO customers (restaurant_id, name, phone, is_active) VALUES (?, ?, ?, 1)",
                Statement.RETURN_GENERATED_KEYS)) {
            ins.setLong(1, restaurantId);
            ins.setString(2, displayName);
            ins.setString(3, normalizedPhone);
            ins.executeUpdate();
            try (ResultSet keys = ins.getGeneratedKeys()) {
                return keys.next() ? keys.getLong(1) : null;
            }
        }
    }

    static void syncInvoiceCustomerMetrics(Connection c, long restaurantId, long invoiceId) throws SQLException {
        Long customerId = null;
        String invStatus;
        BigDecimal invTotal;
        boolean prevVisit;
        BigDecimal prevCredited;
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT COALESCE(ds.customer_id, o.customer_id) AS customer_id,
                       i.status, i.total_amount, i.customer_visit_recorded, i.customer_credited_amount
                FROM invoices i
                JOIN orders o ON o.id = i.order_id
                LEFT JOIN dining_sessions ds ON ds.id = i.dining_session_id
                WHERE i.id=? AND i.restaurant_id=? AND o.restaurant_id=?
                FOR UPDATE
                """)) {
            ps.setLong(1, invoiceId);
            ps.setLong(2, restaurantId);
            ps.setLong(3, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return;
                customerId = rs.getObject("customer_id", Long.class);
                invStatus = rs.getString("status");
                invTotal = POSBilling.money(rs.getBigDecimal("total_amount"));
                prevVisit = rs.getBoolean("customer_visit_recorded");
                prevCredited = rs.getBigDecimal("customer_credited_amount") != null
                    ? POSBilling.money(rs.getBigDecimal("customer_credited_amount"))
                    : BigDecimal.ZERO.setScale(2);
            }
        }
        if (customerId == null) return;

        BigDecimal recordedPaid = BigDecimal.ZERO.setScale(2);
        try (PreparedStatement sum = c.prepareStatement(
                "SELECT COALESCE(SUM(amount),0) FROM payments WHERE invoice_id=? AND restaurant_id=? AND status='recorded'")) {
            sum.setLong(1, invoiceId);
            sum.setLong(2, restaurantId);
            try (ResultSet rs = sum.executeQuery()) {
                if (rs.next()) recordedPaid = POSBilling.money(rs.getBigDecimal(1));
            }
        }

        boolean targetVisit = "paid".equals(invStatus);
        BigDecimal targetCredited;
        if ("paid".equals(invStatus)) {
            targetCredited = recordedPaid.min(invTotal);
        } else if ("partially_paid".equals(invStatus) && prevCredited.signum() > 0) {
            targetCredited = recordedPaid.min(invTotal);
        } else {
            targetCredited = BigDecimal.ZERO.setScale(2);
        }

        int deltaVisits = (targetVisit ? 1 : 0) - (prevVisit ? 1 : 0);
        BigDecimal deltaSpend = POSBilling.money(targetCredited.subtract(prevCredited));
        if (deltaVisits == 0 && deltaSpend.signum() == 0) return;

        try (PreparedStatement updInv = c.prepareStatement(
                "UPDATE invoices SET customer_visit_recorded=?, customer_credited_amount=? WHERE id=? AND restaurant_id=?")) {
            updInv.setBoolean(1, targetVisit);
            updInv.setBigDecimal(2, targetCredited);
            updInv.setLong(3, invoiceId);
            updInv.setLong(4, restaurantId);
            updInv.executeUpdate();
        }

        if (deltaVisits > 0) {
            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE customers
                    SET total_visits = GREATEST(0, total_visits + ?),
                        lifetime_spend = GREATEST(0.00, lifetime_spend + ?),
                        last_visit_at = NOW()
                    WHERE id=? AND restaurant_id=?
                    """)) {
                upd.setInt(1, deltaVisits);
                upd.setBigDecimal(2, deltaSpend);
                upd.setLong(3, customerId);
                upd.setLong(4, restaurantId);
                upd.executeUpdate();
            }
        } else {
            try (PreparedStatement upd = c.prepareStatement("""
                    UPDATE customers
                    SET total_visits = GREATEST(0, total_visits + ?),
                        lifetime_spend = GREATEST(0.00, lifetime_spend + ?),
                        last_visit_at = (
                            SELECT MAX(inv.issued_at)
                            FROM invoices inv
                            JOIN orders ord ON ord.id = inv.order_id
                            LEFT JOIN dining_sessions dss ON dss.id = inv.dining_session_id
                            WHERE COALESCE(dss.customer_id, ord.customer_id) = ?
                              AND inv.restaurant_id = ? AND inv.customer_visit_recorded = 1
                        )
                    WHERE id=? AND restaurant_id=?
                    """)) {
                upd.setInt(1, deltaVisits);
                upd.setBigDecimal(2, deltaSpend);
                upd.setLong(3, customerId);
                upd.setLong(4, restaurantId);
                upd.setLong(5, customerId);
                upd.setLong(6, restaurantId);
                upd.executeUpdate();
            }
        }
    }

    static String normalizePhone(String phone) {
        if (phone == null) return "";
        String trimmed = phone.trim();
        String digits = trimmed.replaceAll("[^0-9+]", "");
        return digits.length() > 30 ? digits.substring(0, 30) : digits;
    }
}
