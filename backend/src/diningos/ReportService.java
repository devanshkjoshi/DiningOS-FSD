package diningos;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.*;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.*;

final class ReportService {
    private ReportService() {}

    static Map<String, Object> salesReport(AuthService.UserSession user, Map<String, String> query) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);

        try (Connection c = Database.getConnection()) {
            String currency = "INR";
            String tz = "Asia/Kolkata";
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT r.currency_code, COALESCE(rs.timezone, 'Asia/Kolkata')
                    FROM restaurants r LEFT JOIN restaurant_settings rs ON rs.restaurant_id=r.id
                    WHERE r.id=?
                    """)) {
                ps.setLong(1, restaurantId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        currency = rs.getString(1);
                        tz = rs.getString(2);
                    }
                }
            }

            ZoneId zone;
            try { zone = ZoneId.of(tz); } catch (Exception e) { zone = ZoneId.of("Asia/Kolkata"); }
            DateRange range = resolveRange(query, zone);
            String branchWhere = branchId != null ? " AND branch_id=? " : "";

            // Order aggregates
            long totalOrders = 0;
            long completedOrders = 0;
            long cancelledOrders = 0;
            BigDecimal orderRevenue = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
            BigDecimal taxCollected = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
            BigDecimal discountsGiven = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);

            String ordSql = """
                SELECT COUNT(*) AS total_orders,
                       SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed_orders,
                       SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS cancelled_orders,
                       COALESCE(SUM(CASE WHEN status<>'cancelled' THEN total_amount ELSE 0 END), 0) AS revenue,
                       COALESCE(SUM(CASE WHEN status<>'cancelled' THEN tax_amount ELSE 0 END), 0) AS tax_total,
                       COALESCE(SUM(CASE WHEN status<>'cancelled' THEN discount_amount ELSE 0 END), 0) AS discount_total
                FROM orders
                WHERE restaurant_id=? AND created_at>=? AND created_at<?
                """ + branchWhere;
            try (PreparedStatement ps = c.prepareStatement(ordSql)) {
                ps.setLong(1, restaurantId);
                ps.setTimestamp(2, range.startTs());
                ps.setTimestamp(3, range.endTs());
                if (branchId != null) ps.setLong(4, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        totalOrders = rs.getLong("total_orders");
                        completedOrders = rs.getLong("completed_orders");
                        cancelledOrders = rs.getLong("cancelled_orders");
                        orderRevenue = POSBilling.money(rs.getBigDecimal("revenue"));
                        taxCollected = POSBilling.money(rs.getBigDecimal("tax_total"));
                        discountsGiven = POSBilling.money(rs.getBigDecimal("discount_total"));
                    }
                }
            }

            // Recorded payments in period
            BigDecimal totalSales = scalarSum(c,
                "SELECT COALESCE(SUM(amount),0) FROM payments WHERE restaurant_id=? AND status='recorded' AND paid_at>=? AND paid_at<?" + branchWhere,
                restaurantId, range.startTs(), range.endTs(), branchId);

            // Payment method breakdown
            List<Map<String, Object>> paymentBreakdown = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT payment_method, COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt FROM payments "
                        + "WHERE restaurant_id=? AND status='recorded' AND paid_at>=? AND paid_at<?" + branchWhere
                        + " GROUP BY payment_method ORDER BY amt DESC")) {
                ps.setLong(1, restaurantId);
                ps.setTimestamp(2, range.startTs());
                ps.setTimestamp(3, range.endTs());
                if (branchId != null) ps.setLong(4, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        paymentBreakdown.add(Map.of(
                            "method", rs.getString("payment_method"),
                            "count", rs.getLong("cnt"),
                            "amount", POSBilling.money(rs.getBigDecimal("amt"))
                        ));
                    }
                }
            }

            // Expenses in period
            BigDecimal totalExpenses = BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT COALESCE(SUM(amount),0) FROM expenses WHERE restaurant_id=? AND status='active' AND expense_date>=? AND expense_date<=?" + branchWhere)) {
                ps.setLong(1, restaurantId);
                ps.setDate(2, java.sql.Date.valueOf(range.from()));
                ps.setDate(3, java.sql.Date.valueOf(range.to()));
                if (branchId != null) ps.setLong(4, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) totalExpenses = POSBilling.money(rs.getBigDecimal(1));
                }
            }

            // Purchase spend
            BigDecimal purchaseSpend = scalarSum(c,
                "SELECT COALESCE(SUM(total_amount),0) FROM purchase_orders WHERE restaurant_id=? AND status IN ('partially_received','received') AND received_at>=? AND received_at<?" + branchWhere,
                restaurantId, range.startTs(), range.endTs(), branchId);

            // COGS (consumption movements) & Wastage cost
            BigDecimal estimatedCogs = scalarSum(c,
                "SELECT COALESCE(SUM(ABS(quantity_change) * COALESCE(unit_cost,0)),0) FROM stock_movements WHERE restaurant_id=? AND movement_type='consumption' AND created_at>=? AND created_at<?" + branchWhere,
                restaurantId, range.startTs(), range.endTs(), branchId);

            BigDecimal wastageCost = scalarSum(c,
                "SELECT COALESCE(SUM(w.quantity * i.unit_cost),0) FROM wastage_records w JOIN ingredients i ON i.id=w.ingredient_id WHERE w.restaurant_id=? AND w.recorded_at>=? AND w.recorded_at<?"
                    + (branchId != null ? " AND w.branch_id=?" : ""),
                restaurantId, range.startTs(), range.endTs(), branchId);

            long nonCancelled = Math.max(0, totalOrders - cancelledOrders);
            BigDecimal avgOrder = nonCancelled > 0
                ? orderRevenue.divide(BigDecimal.valueOf(nonCancelled), 2, RoundingMode.HALF_UP)
                : BigDecimal.ZERO.setScale(2, RoundingMode.HALF_UP);

            BigDecimal estimatedProfit = orderRevenue.subtract(estimatedCogs).subtract(totalExpenses).subtract(wastageCost)
                .setScale(2, RoundingMode.HALF_UP);

            // Daily trend
            Map<LocalDate, BigDecimal> salesByDay = new LinkedHashMap<>();
            Map<LocalDate, Long> ordersByDay = new LinkedHashMap<>();
            for (LocalDate d = range.from(); !d.isAfter(range.to()); d = d.plusDays(1)) {
                salesByDay.put(d, BigDecimal.ZERO.setScale(2));
                ordersByDay.put(d, 0L);
            }
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT created_at, status, total_amount
                    FROM orders
                    WHERE restaurant_id=? AND created_at>=? AND created_at<?
                    """ + branchWhere + " ORDER BY created_at ASC")) {
                ps.setLong(1, restaurantId);
                ps.setTimestamp(2, range.startTs());
                ps.setTimestamp(3, range.endTs());
                if (branchId != null) ps.setLong(4, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Timestamp ts = rs.getTimestamp("created_at");
                        if (ts == null) continue;
                        LocalDate d = ts.toInstant().atZone(zone).toLocalDate();
                        if (salesByDay.containsKey(d)) {
                            ordersByDay.put(d, ordersByDay.get(d) + 1L);
                            if (!"cancelled".equals(rs.getString("status"))) {
                                BigDecimal prev = salesByDay.get(d);
                                salesByDay.put(d, POSBilling.money(prev.add(rs.getBigDecimal("total_amount"))));
                            }
                        }
                    }
                }
            }
            List<Map<String, Object>> dailyTrend = new ArrayList<>();
            for (LocalDate d : salesByDay.keySet()) {
                dailyTrend.add(Map.of(
                    "date", d.toString(),
                    "sales", salesByDay.get(d),
                    "orders", ordersByDay.get(d)
                ));
            }

            // Category sales
            List<Map<String, Object>> categorySales = new ArrayList<>();
            String oBranch = branchId != null ? " AND o.branch_id=? " : "";
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT c.name AS category_name, COALESCE(SUM(oi.quantity),0) AS qty,
                           COALESCE(SUM(oi.line_total),0) AS rev
                    FROM order_items oi
                    JOIN orders o ON o.id = oi.order_id
                    JOIN menu_items m ON m.id = oi.menu_item_id
                    JOIN categories c ON c.id = m.category_id
                    WHERE o.restaurant_id=? AND o.status<>'cancelled' AND o.created_at>=? AND o.created_at<?
                    """ + oBranch + " GROUP BY c.id, c.name ORDER BY rev DESC")) {
                ps.setLong(1, restaurantId);
                ps.setTimestamp(2, range.startTs());
                ps.setTimestamp(3, range.endTs());
                if (branchId != null) ps.setLong(4, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        categorySales.add(Map.of(
                            "categoryName", rs.getString("category_name"),
                            "quantity", rs.getLong("qty"),
                            "revenue", POSBilling.money(rs.getBigDecimal("rev"))
                        ));
                    }
                }
            }

            // Best-selling items
            List<Map<String, Object>> topItems = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT oi.item_name_snapshot AS name, COALESCE(SUM(oi.quantity),0) AS qty,
                           COALESCE(SUM(oi.line_total),0) AS rev
                    FROM order_items oi
                    JOIN orders o ON o.id = oi.order_id
                    WHERE o.restaurant_id=? AND o.status<>'cancelled' AND o.created_at>=? AND o.created_at<?
                    """ + oBranch + " GROUP BY oi.item_name_snapshot ORDER BY qty DESC, rev DESC LIMIT 10")) {
                ps.setLong(1, restaurantId);
                ps.setTimestamp(2, range.startTs());
                ps.setTimestamp(3, range.endTs());
                if (branchId != null) ps.setLong(4, branchId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        topItems.add(Map.of(
                            "name", rs.getString("name"),
                            "quantity", rs.getLong("qty"),
                            "revenue", POSBilling.money(rs.getBigDecimal("rev"))
                        ));
                    }
                }
            }

            Map<String, Object> summary = new LinkedHashMap<>();
            summary.put("currency", currency);
            summary.put("timezone", tz);
            summary.put("from", range.from().toString());
            summary.put("to", range.to().toString());
            summary.put("totalSales", totalSales);
            summary.put("orderRevenue", orderRevenue);
            summary.put("totalOrders", totalOrders);
            summary.put("completedOrders", completedOrders);
            summary.put("cancelledOrders", cancelledOrders);
            summary.put("averageOrderValue", avgOrder);
            summary.put("taxCollected", taxCollected);
            summary.put("discountsGiven", discountsGiven);
            summary.put("totalExpenses", totalExpenses);
            summary.put("purchaseSpend", purchaseSpend);
            summary.put("estimatedCogs", estimatedCogs);
            summary.put("wastageCost", wastageCost);
            summary.put("estimatedGrossProfit", estimatedProfit);

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("summary", summary);
            out.put("dailyTrend", dailyTrend);
            out.put("paymentBreakdown", paymentBreakdown);
            out.put("categorySales", categorySales);
            out.put("topItems", topItems);
            return out;
        }
    }

    @SuppressWarnings("unchecked")
    static String exportSalesCsv(AuthService.UserSession user, Map<String, String> query) throws Exception {
        Map<String, Object> report = salesReport(user, query);
        Map<String, Object> summary = (Map<String, Object>) report.get("summary");
        List<Map<String, Object>> trend = (List<Map<String, Object>>) report.get("dailyTrend");

        StringBuilder csv = new StringBuilder();
        csv.append("DiningOS Sales Report,").append(summary.get("from")).append(" to ").append(summary.get("to")).append('\n');
        csv.append("Currency,").append(summary.get("currency")).append('\n');
        csv.append("Total Collected Sales,").append(summary.get("totalSales")).append('\n');
        csv.append("Order Revenue,").append(summary.get("orderRevenue")).append('\n');
        csv.append("Total Orders,").append(summary.get("totalOrders")).append('\n');
        csv.append("Completed Orders,").append(summary.get("completedOrders")).append('\n');
        csv.append("Cancelled Orders,").append(summary.get("cancelledOrders")).append('\n');
        csv.append("Tax Collected,").append(summary.get("taxCollected")).append('\n');
        csv.append("Total Expenses,").append(summary.get("totalExpenses")).append('\n');
        csv.append("Estimated COGS,").append(summary.get("estimatedCogs")).append('\n');
        csv.append("Wastage Cost,").append(summary.get("wastageCost")).append('\n');
        csv.append("Estimated Profit,").append(summary.get("estimatedGrossProfit")).append("\n\n");
        csv.append("Date,Orders,Order Revenue\n");
        for (Map<String, Object> day : trend) {
            csv.append(day.get("date")).append(',')
               .append(day.get("orders")).append(',')
               .append(day.get("sales")).append('\n');
        }
        return csv.toString();
    }

    private static BigDecimal scalarSum(Connection c, String sql, long restaurantId, Timestamp start, Timestamp end, Long branchId)
            throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, restaurantId);
            ps.setTimestamp(2, start);
            ps.setTimestamp(3, end);
            if (branchId != null) ps.setLong(4, branchId);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return POSBilling.money(rs.getBigDecimal(1));
            }
        }
    }

    private static DateRange resolveRange(Map<String, String> query, ZoneId zone) {
        LocalDate today = LocalDate.now(zone);
        String period = query.getOrDefault("period", "weekly");
        LocalDate from = POSValidation.dateQuery(query, "from");
        LocalDate to = POSValidation.dateQuery(query, "to");
        if (from == null || to == null) {
            switch (period) {
                case "daily" -> { from = today; to = today; }
                case "monthly" -> { from = today.minusDays(29); to = today; }
                default -> { from = today.minusDays(6); to = today; }
            }
        }
        if (from.isAfter(to)) {
            throw new POSException.BadRequest("From date cannot be after to date.");
        }
        Timestamp startTs = Timestamp.from(from.atStartOfDay(zone).toInstant());
        Timestamp endTs = Timestamp.from(to.plusDays(1).atStartOfDay(zone).toInstant());
        return new DateRange(from, to, startTs, endTs);
    }

    private record DateRange(LocalDate from, LocalDate to, Timestamp startTs, Timestamp endTs) {}
}
