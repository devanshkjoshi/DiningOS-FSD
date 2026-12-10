package diningos;

import java.math.BigDecimal;
import java.sql.*;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class DashboardService {
    private DashboardService() {}

    static String getDashboardJson(AuthService.UserSession user) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        if (restaurantId <= 0) throw new IllegalArgumentException("Invalid restaurant.");

        String restaurantName;
        String currency;
        String timezone = "Asia/Kolkata";

        long todayOrders;
        long activeOrders;
        long completedOrders;
        long totalMenuItems;
        long availableMenuItems;
        long availableTables;
        long occupiedTables;
        long reservedTables;
        long lowStockCount;
        long unreadNotifications;
        BigDecimal todaySales;
        List<Map<String, Object>> recentOrders = new ArrayList<>();

        try (Connection c = Database.getConnection()) {
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT r.name, r.currency_code, COALESCE(rs.timezone, 'Asia/Kolkata') AS tz
                    FROM restaurants r
                    LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
                    WHERE r.id=? AND r.status='active'
                    """)) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) throw new SecurityException("Restaurant not found or inactive.");
                    restaurantName = rs.getString("name");
                    currency = rs.getString("currency_code");
                    timezone = rs.getString("tz");
                }
            }

            ZoneId zone;
            try { zone = ZoneId.of(timezone); }
            catch (Exception e) { zone = ZoneId.of("Asia/Kolkata"); }
            LocalDate today = LocalDate.now(zone);
            Timestamp startTs = Timestamp.from(today.atStartOfDay(zone).toInstant());
            Timestamp endTs = Timestamp.from(today.plusDays(1).atStartOfDay(zone).toInstant());

            String branchFilter = branchId != null ? " AND branch_id=? " : "";

            todaySales = decimalRange(c,
                "SELECT COALESCE(SUM(amount),0) FROM payments WHERE restaurant_id=? AND status='recorded' "
                    + "AND paid_at >= ? AND paid_at < ?" + branchFilter,
                restaurantId, startTs, endTs, branchId);

            todayOrders = countRange(c,
                "SELECT COUNT(*) FROM orders WHERE restaurant_id=? AND created_at >= ? AND created_at < ?" + branchFilter,
                restaurantId, startTs, endTs, branchId);

            activeOrders = countScoped(c,
                "SELECT COUNT(*) FROM orders WHERE restaurant_id=? AND status IN ('pending','accepted','preparing','ready')" + branchFilter,
                restaurantId, branchId);

            completedOrders = countRange(c,
                "SELECT COUNT(*) FROM orders WHERE restaurant_id=? AND status='completed' AND created_at >= ? AND created_at < ?" + branchFilter,
                restaurantId, startTs, endTs, branchId);

            totalMenuItems = count(c,
                "SELECT COUNT(*) FROM menu_items WHERE restaurant_id=? AND is_active=1",
                restaurantId);

            availableMenuItems = count(c,
                "SELECT COUNT(*) FROM menu_items WHERE restaurant_id=? AND is_active=1 AND is_available=1",
                restaurantId);

            availableTables = tableCount(c, restaurantId, branchId, "available");
            occupiedTables = tableCount(c, restaurantId, branchId, "occupied");
            reservedTables = tableCount(c, restaurantId, branchId, "reserved");

            lowStockCount = branchId != null
                ? countBranchLowStock(c, restaurantId, branchId)
                : count(c,
                    "SELECT COUNT(*) FROM ingredients i LEFT JOIN inventory_stock s ON s.ingredient_id=i.id "
                        + "WHERE i.restaurant_id=? AND i.is_active=1 AND COALESCE(s.quantity_on_hand,0)<=i.minimum_stock",
                    restaurantId);

            unreadNotifications = countUnreadNotifications(c, user, branchId);

            StringBuilder recSql = new StringBuilder(
                "SELECT id, order_number, COALESCE(fulfillment_type, order_type) AS otype, status, total_amount, customer_name, created_at "
                    + "FROM orders WHERE restaurant_id=? ");
            if (branchId != null) recSql.append("AND branch_id=? ");
            recSql.append("ORDER BY created_at DESC, id DESC LIMIT 5");

            try (PreparedStatement ps = c.prepareStatement(recSql.toString())) {
                ps.setLong(1, restaurantId);
                if (branchId != null) ps.setLong(2, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> row = new LinkedHashMap<>();
                        row.put("id", rs.getLong("id"));
                        row.put("orderNumber", rs.getString("order_number"));
                        row.put("orderType", rs.getString("otype"));
                        row.put("status", rs.getString("status"));
                        row.put("totalAmount", rs.getBigDecimal("total_amount"));
                        row.put("customerName", rs.getString("customer_name") == null ? "Walk-in customer" : rs.getString("customer_name"));
                        row.put("createdAt", String.valueOf(rs.getTimestamp("created_at")));
                        recentOrders.add(row);
                    }
                }
            }
        }

        Map<String, Object> restaurant = new LinkedHashMap<>();
        restaurant.put("name", restaurantName);
        restaurant.put("currency", currency);
        restaurant.put("timezone", timezone);

        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("todaySales", todaySales);
        summary.put("todayOrders", todayOrders);
        summary.put("activeOrders", activeOrders);
        summary.put("completedOrders", completedOrders);
        summary.put("totalMenuItems", totalMenuItems);
        summary.put("availableMenuItems", availableMenuItems);
        summary.put("availableTables", availableTables);
        summary.put("occupiedTables", occupiedTables);
        summary.put("reservedTables", reservedTables);
        summary.put("lowStockCount", lowStockCount);
        summary.put("unreadNotifications", unreadNotifications);

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("success", true);
        payload.put("activeBranchId", branchId);
        payload.put("restaurant", restaurant);
        payload.put("summary", summary);
        payload.put("recentOrders", recentOrders);
        return POSJson.stringify(payload);
    }

    private static long count(Connection c, String sql, long restaurantId) throws Exception {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private static long countScoped(Connection c, String sql, long restaurantId, Long branchId) throws Exception {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            if (branchId != null) ps.setLong(2, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private static long countRange(Connection c, String sql, long restaurantId, Timestamp start, Timestamp end, Long branchId)
            throws Exception {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            ps.setTimestamp(2, start);
            ps.setTimestamp(3, end);
            if (branchId != null) ps.setLong(4, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private static BigDecimal decimalRange(Connection c, String sql, long restaurantId, Timestamp start, Timestamp end, Long branchId)
            throws Exception {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            ps.setTimestamp(2, start);
            ps.setTimestamp(3, end);
            if (branchId != null) ps.setLong(4, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                BigDecimal value = rs.getBigDecimal(1);
                return value == null ? BigDecimal.ZERO : value;
            }
        }
    }

    private static long tableCount(Connection c, long restaurantId, Long branchId, String status) throws Exception {
        String sql = "SELECT COUNT(*) FROM dining_tables WHERE restaurant_id=? AND status=?"
            + (branchId != null ? " AND branch_id=?" : "");
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            ps.setString(2, status);
            if (branchId != null) ps.setLong(3, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private static long countUnreadNotifications(Connection c, AuthService.UserSession user, Long branchId)
            throws Exception {
        StringBuilder sql = new StringBuilder("""
            SELECT COUNT(*) FROM notifications
            WHERE restaurant_id=? AND is_read=0
              AND (user_id IS NULL OR user_id=?)
              AND (target_role IS NULL OR target_role=?)
            """);
        if (branchId != null) {
            sql.append(" AND (branch_id IS NULL OR branch_id=?)");
        }
        try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
            ps.setLong(1, user.restaurantId());
            ps.setLong(2, user.id());
            ps.setString(3, user.role());
            if (branchId != null) ps.setLong(4, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }

    private static long countBranchLowStock(Connection c, long restaurantId, long branchId) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("""
                SELECT COUNT(*) FROM ingredients i
                LEFT JOIN branch_inventory_stock bis ON bis.ingredient_id=i.id AND bis.branch_id=?
                WHERE i.restaurant_id=? AND i.is_active=1 AND COALESCE(bis.quantity_on_hand,0)<=i.minimum_stock
                """)) {
            ps.setLong(1, branchId);
            ps.setLong(2, restaurantId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        }
    }
}
