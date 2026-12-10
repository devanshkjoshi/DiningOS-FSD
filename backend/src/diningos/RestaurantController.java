package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.Map;

final class RestaurantController {
    private RestaurantController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession actor = Authorization.requireBusinessAccess(
                x, "super_admin", "platform.manage", false);
            if ("/api/restaurants".equals(path)) {
                if ("GET".equals(method)) {
                    ApiResponse.send(x, 200, RestaurantService.listJson());
                    return;
                }
                if ("POST".equals(method)) {
                    create(x, actor);
                    return;
                }
            }
            String[] segs = path.split("/");
            if (segs.length == 4) {
                long id = HttpUtil.parseId(segs[3]);
                if ("GET".equals(method)) {
                    HttpUtil.sendData(x, 200, RestaurantService.detail(id));
                    return;
                }
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, RestaurantService.updateRestaurant(actor, id, body, HttpUtil.clientIp(x)));
                    return;
                }
            }
            if (segs.length == 5 && "users".equals(segs[4]) && "GET".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, RestaurantService.detail(id).get("users"));
                return;
            }
            ApiResponse.send(x, 404, "{\"success\":false,\"message\":\"Restaurant endpoint not found\"}");
        } catch (Authorization.AuthorizationException e) {
            if (e.status() == 401) {
                ApiResponse.send(x, 401, "{\"success\":false,\"message\":\"Authentication required\"}");
            } else if ("PASSWORD_CHANGE_REQUIRED".equals(e.code())) {
                ApiResponse.send(x, 403, "{\"success\":false,\"code\":\"PASSWORD_CHANGE_REQUIRED\"}");
            } else {
                ApiResponse.send(x, 403, "{\"success\":false,\"message\":\"Super Admin access required\"}");
            }
        } catch (IllegalArgumentException e) {
            ApiResponse.send(x, 400, "{\"success\":false,\"message\":\"" + ApiResponse.escape(e.getMessage()) + "\"}");
        } catch (Exception e) {
            if (e instanceof SQLException sql && "23000".equals(sql.getSQLState())) {
                ApiResponse.send(x, 409, "{\"success\":false,\"message\":\"Administrator email or restaurant slug already exists\"}");
                return;
            }
            HttpUtil.handleException(x, "restaurants.request.failed", e);
        }
    }

    private static void create(HttpExchange x, AuthService.UserSession actor) throws Exception {
        String contentType = x.getRequestHeaders().getFirst("Content-Type");
        Map<String, String> f;
        if (contentType != null && contentType.toLowerCase(java.util.Locale.ROOT).startsWith("application/json")) {
            Map<String, Object> json = HttpUtil.readJsonObject(x);
            f = new java.util.HashMap<>();
            json.forEach((k, v) -> f.put(k, v == null ? "" : String.valueOf(v)));
        } else {
            String body = new String(x.getRequestBody().readNBytes(16385), StandardCharsets.UTF_8);
            if (body.length() > 16384) {
                ApiResponse.send(x, 413, "{\"success\":false,\"message\":\"Request too large\"}");
                return;
            }
            f = AuthService.parseForm(body);
        }

        String rEmail = f.getOrDefault("restaurantEmail", "");
        if (rEmail.isBlank()) rEmail = f.getOrDefault("email", "");
        String rPhone = f.getOrDefault("restaurantPhone", "");
        if (rPhone.isBlank()) rPhone = f.getOrDefault("phone", "");
        RestaurantService.CreatedRestaurant r = RestaurantService.create(
            f.getOrDefault("restaurantName", ""),
            rEmail,
            rPhone,
            f.getOrDefault("address", ""),
            f.getOrDefault("taxNumber", ""),
            f.getOrDefault("currencyCode", "INR"),
            f.getOrDefault("adminName", ""),
            f.getOrDefault("adminEmail", ""),
            f.getOrDefault("adminPhone", ""),
            f.getOrDefault("plan", ""),
            actor.id(),
            HttpUtil.clientIp(x)
        );
        String adminEmailNorm = f.getOrDefault("adminEmail", "").trim().toLowerCase();
        Map<String, Object> data = new java.util.LinkedHashMap<>();
        data.put("restaurantId", r.restaurantId());
        data.put("adminId", r.adminId());
        data.put("slug", r.slug());
        data.put("adminEmail", adminEmailNorm);
        data.put("temporaryPassword", r.temporaryPassword());
        data.put("showTemporaryPasswordOnce", true);
        Map<String, Object> out = new java.util.LinkedHashMap<>(data);
        out.put("success", true);
        out.put("message", "Restaurant created successfully");
        out.put("data", data);
        HttpUtil.sendOk(x, 201, out);
    }
}
