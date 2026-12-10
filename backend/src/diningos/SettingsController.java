package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class SettingsController {
    private SettingsController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            if (!"/api/settings".equals(path)) {
                HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Settings endpoint not found.");
                return;
            }
            if ("GET".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier"), null, true);
                Map<String, Object> data = SettingsService.get(user);
                Map<String, Object> res = new LinkedHashMap<>(data);
                res.put("success", true);
                res.put("data", data);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "restaurant.settings", true);
            Map<String, Object> body = HttpUtil.readJsonObject(x);
            Map<String, Object> updated = SettingsService.update(user, body, HttpUtil.clientIp(x));
            HttpUtil.sendMessage(x, 200, "Settings saved.", updated);
        } catch (Exception e) {
            HttpUtil.handleException(x, "settings.request.failed", e);
        }
    }
}
