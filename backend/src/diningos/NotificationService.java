package diningos;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Types;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

final class NotificationService {
    private NotificationService() {}

    static void notify(
        Connection c,
        Long restaurantId,
        Long branchId,
        Long userId,
        String targetRole,
        String type,
        String title,
        String message,
        String entityType,
        Long entityId
    ) {
        String sql = """
            INSERT INTO notifications
                (restaurant_id, branch_id, user_id, target_role, type, title, message, entity_type, entity_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            if (restaurantId == null) ps.setNull(1, Types.BIGINT); else ps.setLong(1, restaurantId);
            if (branchId == null) ps.setNull(2, Types.BIGINT); else ps.setLong(2, branchId);
            if (userId == null) ps.setNull(3, Types.BIGINT); else ps.setLong(3, userId);
            if (targetRole == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, targetRole);
            ps.setString(5, type);
            ps.setString(6, title);
            ps.setString(7, message);
            if (entityType == null) ps.setNull(8, Types.VARCHAR); else ps.setString(8, entityType);
            if (entityId == null) ps.setNull(9, Types.BIGINT); else ps.setLong(9, entityId);
            ps.executeUpdate();
        } catch (Exception ignored) {}
    }

    static Map<String, Object> listForUser(AuthService.UserSession user, Map<String, String> query) throws Exception {
        int limit = Math.min(POSValidation.queryInt(query, "limit", 30), 100);
        boolean unreadOnly = "true".equalsIgnoreCase(query.get("unreadOnly"));
        try (Connection c = Database.getConnection()) {
            StringBuilder sql = new StringBuilder("""
                SELECT id, restaurant_id, branch_id, type, title, message, entity_type, entity_id,
                       is_read, read_at, created_at
                FROM notifications
                WHERE 1=1
                """);
            List<Object> params = new ArrayList<>();
            if ("super_admin".equals(user.role())) {
                sql.append(" AND (restaurant_id IS NULL OR user_id=? OR target_role='super_admin')");
                params.add(user.id());
            } else {
                sql.append(" AND restaurant_id=? AND (user_id IS NULL OR user_id=?)");
                params.add(user.restaurantId());
                params.add(user.id());
                sql.append(" AND (target_role IS NULL OR target_role=?)");
                params.add(user.role());
                if (user.activeBranchId() != null) {
                    sql.append(" AND (branch_id IS NULL OR branch_id=?)");
                    params.add(user.activeBranchId());
                }
            }
            if (unreadOnly) {
                sql.append(" AND is_read=0");
            }
            sql.append(" ORDER BY created_at DESC, id DESC LIMIT ?");
            params.add(limit);

            List<Map<String, Object>> items = new ArrayList<>();
            int unreadCount = 0;
            try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
                POSValidation.bind(ps, params);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        boolean read = rs.getBoolean("is_read");
                        if (!read) unreadCount++;
                        Map<String, Object> item = new LinkedHashMap<>();
                        item.put("id", rs.getLong("id"));
                        item.put("restaurantId", rs.getObject("restaurant_id", Long.class));
                        item.put("branchId", rs.getObject("branch_id", Long.class));
                        item.put("type", rs.getString("type"));
                        item.put("title", rs.getString("title"));
                        item.put("message", rs.getString("message"));
                        item.put("entityType", rs.getString("entity_type"));
                        item.put("entityId", rs.getObject("entity_id", Long.class));
                        item.put("isRead", read);
                        item.put("status", read ? "read" : "unread");
                        item.put("readAt", rs.getTimestamp("read_at") != null ? rs.getTimestamp("read_at").toString() : null);
                        item.put("date", rs.getTimestamp("created_at") != null ? rs.getTimestamp("created_at").toString() : null);
                        items.add(item);
                    }
                }
            }
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("notifications", items);
            out.put("unreadCount", unreadCount);
            return out;
        }
    }

    static void markRead(AuthService.UserSession user, long notificationId) throws Exception {
        try (Connection c = Database.getConnection()) {
            String sql = "super_admin".equals(user.role())
                ? "UPDATE notifications SET is_read=1, read_at=NOW() WHERE id=? AND (restaurant_id IS NULL OR user_id=?)"
                : "UPDATE notifications SET is_read=1, read_at=NOW() WHERE id=? AND restaurant_id=? AND (user_id IS NULL OR user_id=?)";
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                ps.setLong(1, notificationId);
                if ("super_admin".equals(user.role())) {
                    ps.setLong(2, user.id());
                } else {
                    ps.setLong(2, user.restaurantId());
                    ps.setLong(3, user.id());
                }
                if (ps.executeUpdate() == 0) {
                    throw new POSException.NotFound("Notification not found.");
                }
            }
        }
    }

    static void markAllRead(AuthService.UserSession user) throws Exception {
        try (Connection c = Database.getConnection()) {
            String sql = "super_admin".equals(user.role())
                ? "UPDATE notifications SET is_read=1, read_at=NOW() WHERE is_read=0 AND (restaurant_id IS NULL OR user_id=?)"
                : "UPDATE notifications SET is_read=1, read_at=NOW() WHERE is_read=0 AND restaurant_id=? AND (user_id IS NULL OR user_id=?)";
            try (PreparedStatement ps = c.prepareStatement(sql)) {
                if ("super_admin".equals(user.role())) {
                    ps.setLong(1, user.id());
                } else {
                    ps.setLong(1, user.restaurantId());
                    ps.setLong(2, user.id());
                }
                ps.executeUpdate();
            }
        }
    }
}
