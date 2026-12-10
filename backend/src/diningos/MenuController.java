package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class MenuController {
    private MenuController() {}

    static void handleCategories(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            if ("/api/categories".equals(path) && "GET".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier", "kitchen_staff"), null, true);
                Map<String, Object> res = new LinkedHashMap<>(MenuService.listCategories(user.restaurantId(), HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "menu.manage", true);
            if ("/api/categories".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, MenuService.createCategory(user, body, HttpUtil.clientIp(x)));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4) {
                long categoryId = HttpUtil.parseId(segs[3]);
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, MenuService.updateCategory(user, categoryId, body, HttpUtil.clientIp(x)));
                    return;
                }
                if ("DELETE".equals(method)) {
                    HttpUtil.sendData(x, 200, MenuService.deleteCategory(user, categoryId, HttpUtil.clientIp(x)));
                    return;
                }
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Category endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "categories.request.failed", e);
        }
    }

    static void handleMenuItems(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            String[] segs = path.split("/");
            if ("GET".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier", "kitchen_staff"), null, true);
                if ("/api/menu-items".equals(path)) {
                    Map<String, Object> res = new LinkedHashMap<>(MenuService.listMenuItems(user.restaurantId(), HttpUtil.queryParams(x)));
                    res.put("success", true);
                    HttpUtil.sendOk(x, 200, res);
                    return;
                }
                if (segs.length == 4) {
                    long itemId = HttpUtil.parseId(segs[3]);
                    HttpUtil.sendData(x, 200, MenuService.getMenuItem(user.restaurantId(), itemId));
                    return;
                }
            }
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "menu.manage", true);
            if ("/api/menu-items".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, MenuService.createMenuItem(user, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4) {
                long itemId = HttpUtil.parseId(segs[3]);
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, MenuService.updateMenuItem(user, itemId, body, HttpUtil.clientIp(x)));
                    return;
                }
                if ("DELETE".equals(method)) {
                    HttpUtil.sendData(x, 200, MenuService.deleteMenuItem(user, itemId, HttpUtil.clientIp(x)));
                    return;
                }
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Menu item endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "menu_items.request.failed", e);
        }
    }
}
