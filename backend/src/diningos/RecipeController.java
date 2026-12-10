package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class RecipeController {
    private RecipeController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "inventory.manage", true);
            String ip = HttpUtil.clientIp(x);

            if ("/api/recipes".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(RecipeService.list(user.restaurantId()));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/recipes".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, RecipeService.save(user, null, body, ip));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4) {
                long id = HttpUtil.parseId(segs[3]);
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, RecipeService.save(user, id, body, ip));
                    return;
                }
                if ("DELETE".equals(method)) {
                    RecipeService.delete(user, id, ip);
                    HttpUtil.sendMessage(x, 200, "Recipe deleted.", null);
                    return;
                }
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Recipe endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "recipes.request.failed", e);
        }
    }
}
