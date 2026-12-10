package diningos;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Types;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class AuditService {
    private AuditService() {}

    static void log(
        Connection c,
        Long restaurantId,
        Long branchId,
        Long userId,
        String action,
        String entityType,
        Long entityId,
        String details,
        String ipAddress
    ) {
        String sql = """
            INSERT INTO activity_logs
                (restaurant_id, branch_id, user_id, action, entity_type, entity_id, details, ip_address)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """;
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            if (restaurantId == null) ps.setNull(1, Types.BIGINT); else ps.setLong(1, restaurantId);
            if (branchId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, branchId);
            if (userId == null) ps.setNull(3, Types.BIGINT); else ps.setLong(3, userId);
            ps.setString(4, truncate(action, 100));
            if (entityType == null) ps.setNull(5, Types.VARCHAR); else ps.setString(5, truncate(entityType, 80));
            if (entityId == null) ps.setNull(6, Types.BIGINT); else ps.setLong(6, entityId);
            if (details == null) ps.setNull(7, Types.VARCHAR); else ps.setString(7, truncate(details, 1000));
            if (ipAddress == null) ps.setNull(8, Types.VARCHAR); else ps.setString(8, truncate(ipAddress, 45));
            ps.executeUpdate();
        } catch (Exception ignored) {
            // Audit failure must never crash primary business flow or leak credentials
        }
    }

    static void logIsolated(
        Long restaurantId,
        Long branchId,
        Long userId,
        String action,
        String entityType,
        Long entityId,
        String details,
        String ipAddress
    ) {
        try (Connection c = Database.getConnection()) {
            log(c, restaurantId, branchId, userId, action, entityType, entityId, details, ipAddress);
        } catch (Exception ignored) {}
    }

    static Map<String, Object> list(Long restaurantIdFilter, Map<String, String> query) throws Exception {
        int page = POSValidation.queryInt(query, "page", 1);
        int limit = Math.min(POSValidation.queryInt(query, "limit", 25), 100);
        int offset = (page - 1) * limit;
        String search = POSValidation.optionalQuery(query, "search");
        String action = POSValidation.optionalQuery(query, "action");

        StringBuilder where = new StringBuilder(" FROM activity_logs a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN restaurants r ON r.id=a.restaurant_id WHERE 1=1");
        List<Object> params = new ArrayList<>();
        if (restaurantIdFilter != null) {
            where.append(" AND a.restaurant_id=?");
            params.add(restaurantIdFilter);
        }
        if (action != null) {
            where.append(" AND a.action=?");
            params.add(action);
        }
        if (search != null) {
            where.append(" AND (a.action LIKE ? OR a.entity_type LIKE ? OR a.details LIKE ? OR u.full_name LIKE ? OR r.name LIKE ?)");
            String like = "%" + search + "%";
            params.add(like); params.add(like); params.add(like); params.add(like); params.add(like);
        }

        try (Connection c = Database.getConnection()) {
            long total;
            try (PreparedStatement ps = c.prepareStatement("SELECT COUNT(*)" + where)) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    rs.next();
                    total = rs.getLong(1);
                }
            }
            List<Map<String, Object>> rows = new ArrayList<>();
            String sql = """
                SELECT a.id, a.restaurant_id, r.name AS restaurant_name, a.branch_id,
                       a.user_id, u.full_name AS actor_name, u.email AS actor_email,
                       a.action, a.entity_type, a.entity_id, a.details, a.ip_address, a.created_at
                """ + where + " ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?";
            List<Object> dataParams = new ArrayList<>(params);
            dataParams.add(limit);
            dataParams.add(offset);
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                POSValidation.bind(ps, dataParams);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> row = new LinkedHashMap<>();
                        row.put("id", rs.getLong("id"));
                        row.put("restaurantId", rs.getObject("restaurant_id", Long.class));
                        row.put("restaurantName", rs.getString("restaurant_name"));
                        row.put("branchId", rs.getObject("branch_id", Long.class));
                        row.put("userId", rs.getObject("user_id", Long.class));
                        row.put("actor", rs.getString("actor_name") != null ? rs.getString("actor_name") : "System");
                        row.put("actorEmail", rs.getString("actor_email"));
                        row.put("action", rs.getString("action"));
                        row.put("entityType", rs.getString("entity_type"));
                        row.put("entityId", rs.getObject("entity_id", Long.class));
                        row.put("target", rs.getString("entity_type") != null
                            ? rs.getString("entity_type") + (rs.getObject("entity_id") != null ? " #" + rs.getObject("entity_id") : "")
                            : "Platform");
                        row.put("details", rs.getString("details"));
                        row.put("ipAddress", rs.getString("ip_address"));
                        row.put("timestamp", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
                        rows.add(row);
                    }
                }
            }
            Map<String, Object> pagination = new LinkedHashMap<>();
            pagination.put("page", page);
            pagination.put("limit", limit);
            pagination.put("total", total);
            pagination.put("totalPages", total == 0 ? 0 : (int) Math.ceil((double) total / limit));
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("logs", rows);
            result.put("pagination", pagination);
            return result;
        }
    }

    private static String truncate(String value, int max) {
        if (value == null) return null;
        return value.length() <= max ? value : value.substring(0, max);
    }
}
