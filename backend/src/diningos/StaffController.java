package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.Map;
import java.util.Set;

final class StaffController {
    private StaffController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "staff.manage", true);

            if ("/api/staff".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new java.util.LinkedHashMap<>(StaffService.list(user.restaurantId(), HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/staff".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, StaffService.create(user, body, HttpUtil.clientIp(x)));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4 && ("PUT".equals(method) || "PATCH".equals(method))) {
                long staffId = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, StaffService.update(user, staffId, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && "DELETE".equals(method)) {
                long staffId = HttpUtil.parseId(segs[3]);
                StaffService.deactivate(user, staffId, HttpUtil.clientIp(x));
                HttpUtil.sendMessage(x, 200, "Staff member deactivated.", null);
                return;
            }
            if (segs.length == 5 && "reset-password".equals(segs[4]) && "POST".equals(method)) {
                long staffId = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, StaffService.resetCredentials(user, staffId, HttpUtil.clientIp(x)));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Staff endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "staff.request.failed", e);
        }
    }
}
