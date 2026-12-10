package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class CustomerController {
    private CustomerController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin", "cashier"), "customers.manage", true);

            String[] segs = path.split("/");
            if ("/api/customers".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(CustomerService.list(user.restaurantId(), HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if (segs.length == 4 && "GET".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, CustomerService.detail(user.restaurantId(), id));
                return;
            }
            if ("/api/customers".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, CustomerService.create(user, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && ("PUT".equals(method) || "PATCH".equals(method))) {
                long id = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, CustomerService.update(user, id, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && "DELETE".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                CustomerService.deactivate(user, id, HttpUtil.clientIp(x));
                HttpUtil.sendMessage(x, 200, "Customer deactivated.", null);
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Customer endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "customers.request.failed", e);
        }
    }
}
