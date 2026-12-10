package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.Map;
import java.util.Set;

final class NotificationController {
    private NotificationController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PATCH, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x,
                Set.of("super_admin", "restaurant_admin", "cashier", "kitchen_staff"),
                null,
                false
            );
            if ("/api/notifications".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = NotificationService.listForUser(user, HttpUtil.queryParams(x));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/notifications/read-all".equals(path) && "POST".equals(method)) {
                NotificationService.markAllRead(user);
                HttpUtil.sendMessage(x, 200, "All notifications marked as read.", null);
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 5 && "read".equals(segs[4]) && ("POST".equals(method) || "PATCH".equals(method))) {
                long id = HttpUtil.parseId(segs[3]);
                NotificationService.markRead(user, id);
                HttpUtil.sendMessage(x, 200, "Notification marked as read.", null);
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Notification endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "notifications.request.failed", e);
        }
    }
}
