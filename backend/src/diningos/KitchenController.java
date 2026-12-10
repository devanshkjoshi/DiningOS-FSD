package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class KitchenController {
    private static final Set<String> KITCHEN_ROLES = Set.of("restaurant_admin", "kitchen_staff");

    private KitchenController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, KITCHEN_ROLES, "kitchen.manage", true);

            if ("/api/kitchen/orders".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(KitchenService.listActive(user));
                res.put("success", true);
                res.put("data", res.get("orders"));
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 6 && "orders".equals(segs[3]) && "status".equals(segs[5]) && "POST".equals(method)) {
                long orderId = HttpUtil.parseId(segs[4]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                ApiResponse.send(x, 200, POSReadService.updateStatus(
                    user, orderId, body, HttpUtil.clientIp(x)));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Kitchen endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "kitchen.request.failed", e);
        }
    }
}
