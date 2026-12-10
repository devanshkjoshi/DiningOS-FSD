package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class ReservationController {
    private ReservationController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin", "cashier"), "reservations.manage", true);

            String[] segs = path.split("/");
            if ("/api/reservations".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(ReservationService.list(user, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/reservations".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, ReservationService.create(user, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && ("PUT".equals(method) || "PATCH".equals(method))) {
                long id = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, ReservationService.update(user, id, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && "DELETE".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                ReservationService.cancel(user, id, HttpUtil.clientIp(x));
                HttpUtil.sendMessage(x, 200, "Reservation cancelled.", null);
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Reservation endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "reservations.request.failed", e);
        }
    }
}
