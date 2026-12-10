package diningos;

import java.sql.*;
import java.time.Duration;
import java.time.Instant;
import java.util.*;

final class KitchenService {
    private KitchenService() {}

    static Map<String, Object> listActive(AuthService.UserSession user) throws Exception {
        long restaurantId = Authorization.restaurantId(user);
        Long branchId = Authorization.scopedBranchId(user);
        try (Connection c = Database.getConnection()) {
            StringBuilder sql = new StringBuilder("""
                SELECT o.id, o.order_number, o.fulfillment_type, o.order_type, o.source, o.status,
                       o.dining_session_id, ds.session_number, o.customer_name, o.notes, o.created_at, o.updated_at,
                       t.table_number
                FROM orders o
                LEFT JOIN dining_tables t ON t.id = o.table_id
                LEFT JOIN dining_sessions ds ON ds.id = o.dining_session_id
                WHERE o.restaurant_id=?
                  AND (o.status IN ('pending','accepted','preparing','ready')
                       OR EXISTS (
                           SELECT 1 FROM order_items oi
                           WHERE oi.order_id = o.id
                             AND oi.kitchen_status IN ('pending','accepted','preparing','ready')
                       ))
                """);
            List<Object> params = new ArrayList<>();
            params.add(restaurantId);
            if (branchId != null) {
                sql.append(" AND o.branch_id=?");
                params.add(branchId);
            }
            sql.append(" ORDER BY o.created_at ASC, o.id ASC");

            List<Map<String, Object>> orders = new ArrayList<>();
            List<Long> orderIds = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        long oid = rs.getLong("id");
                        orderIds.add(oid);
                        Timestamp created = rs.getTimestamp("created_at");
                        long elapsedSec = created != null
                            ? Math.max(0L, Duration.between(created.toInstant(), Instant.now()).getSeconds())
                            : 0L;
                        Map<String, Object> o = new LinkedHashMap<>();
                        o.put("id", oid);
                        o.put("orderNumber", rs.getString("order_number"));
                        o.put("orderType", rs.getString("fulfillment_type") != null
                            ? rs.getString("fulfillment_type") : rs.getString("order_type"));
                        o.put("source", rs.getString("source"));
                        o.put("status", rs.getString("status"));
                        o.put("diningSessionId", rs.getObject("dining_session_id", Long.class));
                        o.put("diningSessionNumber", rs.getString("session_number"));
                        o.put("customerName", rs.getString("customer_name"));
                        o.put("tableNumber", rs.getString("table_number"));
                        o.put("notes", rs.getString("notes"));
                        o.put("createdAt", created != null ? created.toString() : null);
                        o.put("elapsedSeconds", elapsedSec);
                        o.put("priority", elapsedSec >= 900 ? "urgent" : elapsedSec >= 480 ? "high" : "normal");
                        o.put("items", new ArrayList<Map<String, Object>>());
                        orders.add(o);
                    }
                }
            }

            if (!orderIds.isEmpty()) {
                Map<Long, List<Map<String, Object>>> itemsByOrder = loadItems(c, orderIds);
                for (Map<String, Object> o : orders) {
                    o.put("items", itemsByOrder.getOrDefault((Long) o.get("id"), List.of()));
                }
            }
            return Map.of("orders", orders);
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<Long, List<Map<String, Object>>> loadItems(Connection c, List<Long> orderIds)
            throws SQLException {
        String placeholders = String.join(",", Collections.nCopies(orderIds.size(), "?"));
        Map<Long, List<Map<String, Object>>> modsByOrderItem = new HashMap<>();
        String modSql = "SELECT oim.order_item_id, oim.modifier_name_snapshot, oim.price_delta "
            + "FROM order_item_modifiers oim "
            + "JOIN order_items oi ON oi.id = oim.order_item_id "
            + "WHERE oi.order_id IN (" + placeholders + ") ORDER BY oim.id ASC";
        try (PreparedStatement mps = c.prepareStatement(modSql)) {
            for (int i = 0; i < orderIds.size(); i++) mps.setLong(i + 1, orderIds.get(i));
            try (ResultSet mrs = mps.executeQuery()) {
                while (mrs.next()) {
                    long oiId = mrs.getLong("order_item_id");
                    Map<String, Object> mod = new LinkedHashMap<>();
                    mod.put("name", mrs.getString("modifier_name_snapshot"));
                    mod.put("priceDelta", mrs.getBigDecimal("price_delta"));
                    modsByOrderItem.computeIfAbsent(oiId, k -> new ArrayList<>()).add(mod);
                }
            }
        }

        String sql = "SELECT oi.id, oi.order_id, oi.item_name_snapshot, oi.quantity, oi.item_notes, "
            + "oi.kitchen_status, oi.kot_batch, m.preparation_minutes "
            + "FROM order_items oi LEFT JOIN menu_items m ON m.id=oi.menu_item_id "
            + "WHERE oi.order_id IN (" + placeholders + ") ORDER BY oi.kot_batch ASC, oi.id ASC";
        Map<Long, List<Map<String, Object>>> map = new LinkedHashMap<>();
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            for (int i = 0; i < orderIds.size(); i++) ps.setLong(i + 1, orderIds.get(i));
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long orderId = rs.getLong("order_id");
                    long oiId = rs.getLong("id");
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", oiId);
                    item.put("name", rs.getString("item_name_snapshot"));
                    item.put("quantity", rs.getInt("quantity"));
                    item.put("notes", rs.getString("item_notes"));
                    item.put("kitchenStatus", rs.getString("kitchen_status"));
                    item.put("kotBatch", rs.getInt("kot_batch"));
                    int prep = rs.getInt("preparation_minutes");
                    item.put("preparationMinutes", rs.wasNull() ? null : prep);
                    item.put("modifiers", modsByOrderItem.getOrDefault(oiId, List.of()));
                    map.computeIfAbsent(orderId, k -> new ArrayList<>()).add(item);
                }
            }
        }
        return map;
    }
}
