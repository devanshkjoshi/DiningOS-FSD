package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class InventoryController {
    private InventoryController() {}

    static void handleInventory(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            if ("/api/inventory/ingredients".equals(path) && "GET".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier"), "inventory.view", true);
                Map<String, Object> res = new LinkedHashMap<>(InventoryService.listIngredients(user, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/inventory/movements".equals(path) && "GET".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier"), "inventory.view", true);
                Map<String, Object> res = new LinkedHashMap<>(InventoryService.listMovements(user, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }

            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "inventory.manage", true);
            String ip = HttpUtil.clientIp(x);

            if ("/api/inventory/ingredients".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, InventoryService.createIngredient(user, body, ip));
                return;
            }
            if ("/api/inventory/adjustments".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, InventoryService.adjustStock(user, body, ip));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 5 && "ingredients".equals(segs[3])) {
                long id = HttpUtil.parseId(segs[4]);
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, InventoryService.updateIngredient(user, id, body, ip));
                    return;
                }
                if ("DELETE".equals(method)) {
                    InventoryService.deactivateIngredient(user, id, ip);
                    HttpUtil.sendMessage(x, 200, "Ingredient deactivated.", null);
                    return;
                }
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Inventory endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "inventory.request.failed", e);
        }
    }

    static void handleWastage(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            if ("/api/wastage".equals(path) && "GET".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier"), "inventory.view", true);
                Map<String, Object> res = new LinkedHashMap<>(InventoryService.listWastage(user, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/wastage".equals(path) && "POST".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin"), "inventory.manage", true);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, InventoryService.recordWastage(user, body, HttpUtil.clientIp(x)));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Wastage endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "wastage.request.failed", e);
        }
    }
}
