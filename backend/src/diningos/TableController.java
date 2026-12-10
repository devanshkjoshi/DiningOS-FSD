package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class TableController {
    private TableController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin", "cashier"), "tables.manage", true);

            String[] segs = path.split("/");
            if ("/api/tables".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(TableService.list(user, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if (segs.length == 4 && "GET".equals(method)) {
                long tableId = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, TableService.get(user, tableId));
                return;
            }
            if ("/api/tables".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, TableService.create(user, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && ("PUT".equals(method) || "PATCH".equals(method))) {
                long tableId = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, TableService.update(user, tableId, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && "DELETE".equals(method)) {
                long tableId = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, TableService.delete(user, tableId, HttpUtil.clientIp(x)));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Table endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "tables.request.failed", e);
        }
    }
}
