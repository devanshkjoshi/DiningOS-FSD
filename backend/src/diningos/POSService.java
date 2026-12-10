package diningos;

import java.sql.*;
import java.util.*;

final class POSService {
    private POSService() {}

    static String getBootstrapJson(AuthService.UserSession user) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        Map<String, Object> response = new LinkedHashMap<>();
        try (Connection c = Database.getConnection()) {
            Map<String, Object> restaurant = new LinkedHashMap<>();
            try (PreparedStatement ps = c.prepareStatement("""
                SELECT r.name, r.currency_code,
                       COALESCE(rs.tax_name, 'Tax'),
                       COALESCE(rs.tax_rate, 0),
                       COALESCE(rs.service_charge_rate, 0),
                       COALESCE(rs.invoice_prefix, 'INV'),
                       COALESCE(rs.receipt_footer, 'Thank you for dining with us.'),
                       COALESCE(rs.order_types_enabled, 'dine_in,takeaway,delivery'),
                       COALESCE(rs.timezone, 'Asia/Kolkata')
                FROM restaurants r
                LEFT JOIN restaurant_settings rs ON rs.restaurant_id=r.id
                WHERE r.id=? AND r.status='active'
                """)) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new SecurityException("Restaurant not found or inactive.");
                    restaurant.put("name", rs.getString(1));
                    restaurant.put("currency", rs.getString(2));
                    restaurant.put("taxName", rs.getString(3));
                    restaurant.put("taxRate", rs.getBigDecimal(4));
                    restaurant.put("serviceChargeRate", rs.getBigDecimal(5));
                    restaurant.put("invoicePrefix", rs.getString(6));
                    restaurant.put("receiptFooter", rs.getString(7));
                    restaurant.put("orderTypesEnabled", rs.getString(8));
                    restaurant.put("timezone", rs.getString(9));
                }
            }

            List<Map<String, Object>> categories = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                SELECT id,name,description,display_order
                FROM categories
                WHERE restaurant_id=? AND is_active=1
                ORDER BY display_order ASC,name ASC
                """)) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> item = new LinkedHashMap<>();
                        item.put("id", rs.getLong("id"));
                        item.put("name", rs.getString("name"));
                        item.put("description", rs.getString("description"));
                        item.put("displayOrder", rs.getInt("display_order"));
                        categories.add(item);
                    }
                }
            }

            Map<Long, List<Map<String, Object>>> modifiersByItem = MenuService.loadModifiers(c, restaurantId);
            List<Map<String, Object>> menuItems = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                SELECT m.id,m.category_id,m.name,m.description,m.image_path,
                       m.price,m.preparation_minutes
                FROM menu_items m
                JOIN categories c ON c.id=m.category_id
                WHERE m.restaurant_id=? AND m.is_available=1 AND m.is_active=1 AND c.is_active=1
                ORDER BY c.display_order ASC,m.name ASC
                """)) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        long id = rs.getLong("id");
                        Map<String, Object> item = new LinkedHashMap<>();
                        item.put("id", id);
                        item.put("categoryId", rs.getLong("category_id"));
                        item.put("name", rs.getString("name"));
                        item.put("description", rs.getString("description"));
                        item.put("imagePath", rs.getString("image_path"));
                        item.put("price", rs.getBigDecimal("price"));
                        int minutes = rs.getInt("preparation_minutes");
                        item.put("preparationMinutes", rs.wasNull() ? null : minutes);
                        item.put("modifiers", modifiersByItem.getOrDefault(id, List.of()));
                        menuItems.add(item);
                    }
                }
            }

            List<Map<String, Object>> tables = new ArrayList<>();
            StringBuilder tableSql = new StringBuilder("""
                SELECT t.id, t.table_number, t.capacity, t.location_label, t.status,
                       ds.id AS active_session_id,
                       ds.session_number AS active_session_number,
                       ds.guest_name AS active_guest_name,
                       ds.guest_phone AS active_guest_phone,
                       ds.opened_at AS active_session_opened_at,
                       (SELECT COUNT(*) FROM orders o
                        WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
                          AND o.status<>'cancelled') AS active_order_count,
                       (SELECT COALESCE(SUM(o.total_amount),0) FROM orders o
                        WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
                          AND o.status<>'cancelled') AS session_bill_total,
                       inv.id AS active_invoice_id,
                       inv.invoice_number AS active_invoice_number,
                       inv.status AS active_invoice_status,
                       inv.total_amount AS active_invoice_total,
                       COALESCE((
                           SELECT SUM(p.amount) FROM payments p
                           WHERE p.invoice_id=inv.id AND p.restaurant_id=t.restaurant_id AND p.status='recorded'
                       ), 0) AS active_invoice_paid,
                       (SELECT CONCAT(r.customer_name, ' · ', TIME_FORMAT(r.reservation_time, '%H:%i'))
                        FROM reservations r
                        WHERE r.restaurant_id=t.restaurant_id AND r.table_id=t.id
                          AND r.reservation_date=?
                          AND r.status IN ('confirmed','seated')
                        ORDER BY r.reservation_time ASC LIMIT 1) AS reservation_summary
                FROM dining_tables t
                LEFT JOIN dining_sessions ds ON ds.active_table_id = t.id AND ds.status = 'active'
                LEFT JOIN invoices inv ON inv.active_session_id = ds.id AND inv.status <> 'void'
                WHERE t.restaurant_id=? AND t.status<>'inactive'
                """);
            if (branchId != null) {
                tableSql.append(" AND t.branch_id=?");
            }
            tableSql.append(" ORDER BY t.table_number ASC");
            java.time.LocalDate today = java.time.LocalDate.now(ReservationService.restaurantZone(c, restaurantId));
            try (PreparedStatement ps = c.prepareStatement(tableSql.toString())) {
                ps.setDate(1, java.sql.Date.valueOf(today));
                ps.setLong(2, restaurantId);
                if (branchId != null) ps.setLong(3, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> item = new LinkedHashMap<>();
                        item.put("id", rs.getLong("id"));
                        item.put("tableNumber", rs.getString("table_number"));
                        item.put("capacity", rs.getInt("capacity"));
                        item.put("locationLabel", rs.getString("location_label"));
                        item.put("status", rs.getString("status"));
                        item.put("activeSessionId", rs.getObject("active_session_id", Long.class));
                        item.put("activeSessionNumber", rs.getString("active_session_number"));
                        item.put("guestName", rs.getString("active_guest_name"));
                        item.put("guestPhone", rs.getString("active_guest_phone"));
                        Timestamp opened = rs.getTimestamp("active_session_opened_at");
                        item.put("sessionOpenedAt", opened != null ? opened.toString() : null);
                        item.put("activeOrderCount", rs.getInt("active_order_count"));
                        item.put("sessionBillTotal", rs.getBigDecimal("session_bill_total"));
                        Long invId = rs.getObject("active_invoice_id", Long.class);
                        item.put("activeInvoiceId", invId);
                        item.put("activeInvoiceNumber", rs.getString("active_invoice_number"));
                        item.put("activeInvoiceStatus", rs.getString("active_invoice_status"));
                        if (invId != null) {
                            java.math.BigDecimal invTotal = POSBilling.money(rs.getBigDecimal("active_invoice_total"));
                            java.math.BigDecimal invPaid = POSBilling.money(rs.getBigDecimal("active_invoice_paid"));
                            java.math.BigDecimal out = POSBilling.money(invTotal.subtract(invPaid));
                            item.put("activeInvoiceTotal", invTotal);
                            item.put("activeInvoicePaid", invPaid);
                            item.put("outstandingAmount", out.signum() < 0 ? java.math.BigDecimal.ZERO.setScale(2) : out);
                        } else {
                            item.put("activeInvoiceTotal", null);
                            item.put("activeInvoicePaid", null);
                            item.put("outstandingAmount", null);
                        }
                        item.put("reservationSummary", rs.getString("reservation_summary"));
                        tables.add(item);
                    }
                }
            }

            response.put("success", true);
            response.put("activeBranchId", branchId);
            response.put("restaurant", restaurant);
            response.put("categories", categories);
            response.put("menuItems", menuItems);
            response.put("tables", tables);
            return POSJson.stringify(response);
        }
    }
}
