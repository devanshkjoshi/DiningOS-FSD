package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;

final class DashboardController {
    private DashboardController() {}

    static void handle(HttpExchange exchange) throws IOException {
        if (!"/api/dashboard".equals(exchange.getRequestURI().getPath())) {
            ApiResponse.send(exchange, 404,
                "{\"success\":false,\"message\":\"Endpoint not found\"}");
            return;
        }
        if ("OPTIONS".equalsIgnoreCase(exchange.getRequestMethod())) {
            ApiResponse.options(exchange, "GET, OPTIONS");
            return;
        }
        if (!"GET".equalsIgnoreCase(exchange.getRequestMethod())) {
            ApiResponse.methodNotAllowed(
                exchange,
                "GET, OPTIONS",
                "{\"success\":false,\"message\":\"Method not allowed\"}"
            );
            return;
        }

        try {
            AuthService.UserSession user = Authorization.requireBusinessAccess(
                exchange,
                "restaurant_admin",
                "reports.view",
                true
            );
            ApiResponse.send(exchange, 200,
                DashboardService.getDashboardJson(user));
        } catch (Authorization.AuthorizationException e) {
            if (e.status() == 401) {
                ApiResponse.send(exchange, 401,
                    "{\"success\":false,\"message\":\"Authentication required\"}");
            } else if ("PASSWORD_CHANGE_REQUIRED".equals(e.code())) {
                ApiResponse.send(exchange, 403,
                    "{\"success\":false,\"code\":\"PASSWORD_CHANGE_REQUIRED\"}");
            } else if ("ROLE_REQUIRED".equals(e.code())
                    || "RESTAURANT_REQUIRED".equals(e.code())) {
                ApiResponse.send(exchange, 403,
                    "{\"success\":false,\"message\":\"Restaurant Admin access required\"}");
            } else {
                ApiResponse.send(exchange, 403,
                    "{\"success\":false,\"message\":\"Dashboard permission required\"}");
            }
        } catch (Exception e) {
            AppLog.error(exchange, "dashboard.request.failed", e);
            ApiResponse.send(exchange, 500,
                "{\"success\":false,\"message\":\"Unable to load dashboard\"}");
        }
    }
}
