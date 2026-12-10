package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class ActivityLogController {
    private ActivityLogController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            if (!"/api/activity-logs".equals(path) || !"GET".equals(method)) {
                HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Activity log endpoint not found.");
                return;
            }
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "reports.view", true);
            Map<String, Object> res = new LinkedHashMap<>(AuditService.list(user.restaurantId(), HttpUtil.queryParams(x)));
            res.put("success", true);
            HttpUtil.sendOk(x, 200, res);
        } catch (Exception e) {
            HttpUtil.handleException(x, "activity_logs.request.failed", e);
        }
    }
}
