package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class PurchasingController {
    private PurchasingController() {}

    static void handleSuppliers(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "purchasing.manage", true);
            String ip = HttpUtil.clientIp(x);

            if ("/api/suppliers".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(PurchasingService.listSuppliers(user.restaurantId(), HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/suppliers".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, PurchasingService.saveSupplier(user, null, body, ip));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4) {
                long id = HttpUtil.parseId(segs[3]);
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, PurchasingService.saveSupplier(user, id, body, ip));
                    return;
                }
                if ("DELETE".equals(method)) {
                    PurchasingService.deactivateSupplier(user, id, ip);
                    HttpUtil.sendMessage(x, 200, "Supplier deactivated.", null);
                    return;
                }
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Supplier endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "suppliers.request.failed", e);
        }
    }

    static void handlePurchaseOrders(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "purchasing.manage", true);
            String ip = HttpUtil.clientIp(x);

            if ("/api/purchase-orders".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(PurchasingService.listPurchaseOrders(user, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/purchase-orders".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, PurchasingService.createPurchaseOrder(user, body, ip));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4 && "GET".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, PurchasingService.getPurchaseOrder(user, id));
                return;
            }
            if (segs.length == 5 && "receive".equals(segs[4]) && "POST".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, PurchasingService.receivePurchaseOrder(user, id, body, ip));
                return;
            }
            if (segs.length == 5 && "cancel".equals(segs[4]) && "POST".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, PurchasingService.cancelPurchaseOrder(user, id, ip));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Purchase order endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "purchase_orders.request.failed", e);
        }
    }
}
