package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.Map;
import java.util.Set;

final class POSController {
    private static final Set<String> POS_ROLES = Set.of("restaurant_admin", "cashier");

    private POSController() {}

    static void handle(HttpExchange x) throws IOException {
        String path = x.getRequestURI().getPath();
        boolean bootstrap = "/api/pos/bootstrap".equals(path);
        Route route;
        try {
            route = bootstrap ? new Route("orders.manage", "GET") : classifyRoute(path);
        } catch (IllegalArgumentException e) {
            HttpUtil.sendError(x, 400, "INVALID_REQUEST", e.getMessage());
            return;
        }
        if (route == null) {
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "POS endpoint not found");
            return;
        }
        if (!HttpUtil.preflightOrRejectOrigin(x, route.allowedMethods())) return;

        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, route.roles(), route.permission(), true
            );
            dispatch(x, user, bootstrap, method);
        } catch (Exception e) {
            HttpUtil.handleException(x, "pos.request.failed", e);
        }
    }

    private static void dispatch(
        HttpExchange x,
        AuthService.UserSession user,
        boolean bootstrap,
        String method
    ) throws Exception {
        String path = x.getRequestURI().getPath();
        long restaurantId = Authorization.restaurantId(user);
        String ip = HttpUtil.clientIp(x);

        if (bootstrap) {
            ApiResponse.send(x, 200, POSService.getBootstrapJson(user));
            return;
        }

        Map<String, Object> body = "POST".equals(method) ? HttpUtil.readJsonObject(x) : null;

        if ("/api/pos/orders".equals(path) && "POST".equals(method)) {
            ApiResponse.send(x, 201, POSOrderService.create(user, body, ip));
            return;
        }
        if ("/api/pos/orders".equals(path) && "GET".equals(method)) {
            ApiResponse.send(x, 200, POSReadService.list(user, HttpUtil.queryParams(x)));
            return;
        }

        String[] segments = path.split("/");
        if (segments.length == 6 && "tables".equals(segments[3]) && "active-session".equals(segments[5]) && "GET".equals(method)) {
            long tableId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, DiningSessionService.getTableActiveSession(user, tableId));
            return;
        }
        if (segments.length == 5 && "dining-sessions".equals(segments[3]) && "GET".equals(method)) {
            long sessionId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, DiningSessionService.getSessionDetail(user, sessionId));
            return;
        }
        if (segments.length == 6 && "dining-sessions".equals(segments[3]) && "items".equals(segments[5]) && "POST".equals(method)) {
            long sessionId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, DiningSessionService.addItemsToSession(user, sessionId, body, ip));
            return;
        }
        if (segments.length == 6 && "dining-sessions".equals(segments[3]) && "invoice".equals(segments[5]) && "POST".equals(method)) {
            long sessionId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 201, POSInvoiceService.createForSession(user, sessionId, body, ip));
            return;
        }
        if (segments.length == 6 && "dining-sessions".equals(segments[3]) && "close".equals(segments[5]) && "POST".equals(method)) {
            long sessionId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, DiningSessionService.closeSession(user, sessionId, ip));
            return;
        }
        if (segments.length == 5 && "orders".equals(segments[3]) && "GET".equals(method)) {
            long orderId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, POSReadService.detail(user, orderId));
            return;
        }
        if (segments.length == 6 && "orders".equals(segments[3]) && "status".equals(segments[5]) && "POST".equals(method)) {
            long orderId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, POSReadService.updateStatus(user, orderId, body, ip));
            return;
        }
        if (segments.length == 6 && "orders".equals(segments[3]) && "items".equals(segments[5]) && "POST".equals(method)) {
            long orderId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, POSOrderService.addItemsToOrder(user, orderId, body, ip));
            return;
        }
        if (segments.length == 6 && "orders".equals(segments[3]) && "invoice".equals(segments[5]) && "POST".equals(method)) {
            long orderId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 201, POSInvoiceService.create(user, orderId, ip));
            return;
        }
        if (segments.length == 5 && "invoices".equals(segments[3]) && "GET".equals(method)) {
            long invoiceId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, POSInvoiceService.detail(user, invoiceId));
            return;
        }
        if (segments.length == 6 && "invoices".equals(segments[3]) && "payments".equals(segments[5]) && "POST".equals(method)) {
            long invoiceId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 201, POSInvoiceService.recordPayment(user, invoiceId, body, ip));
            return;
        }
        if (segments.length == 6 && "invoices".equals(segments[3]) && "void".equals(segments[5]) && "POST".equals(method)) {
            long invoiceId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, POSInvoiceService.voidInvoice(user, invoiceId, body, ip));
            return;
        }
        if (segments.length == 6 && "payments".equals(segments[3]) && "refund".equals(segments[5]) && "POST".equals(method)) {
            long paymentId = HttpUtil.parseId(segments[4]);
            ApiResponse.send(x, 200, POSInvoiceService.refundPayment(user, paymentId, body, ip));
            return;
        }

        HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "POS endpoint not found");
    }

    private static Route classifyRoute(String path) {
        if ("/api/pos/orders".equals(path)) {
            return new Route("orders.manage", "POST", "GET");
        }
        String[] segments = path.split("/");
        if (segments.length == 6 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "tables".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            if ("active-session".equals(segments[5])) return new Route("orders.manage", "GET");
            return null;
        }
        if (segments.length == 5 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "dining-sessions".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            return new Route("orders.manage", "GET");
        }
        if (segments.length == 6 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "dining-sessions".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            if ("items".equals(segments[5])) return new Route("orders.manage", "POST");
            if ("invoice".equals(segments[5])) return new Route("billing.manage", "POST");
            if ("close".equals(segments[5])) return new Route("billing.manage", "POST");
            return null;
        }
        if (segments.length == 6 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "orders".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            if ("status".equals(segments[5])) return new Route("orders.manage", "POST");
            if ("items".equals(segments[5])) return new Route("orders.manage", "POST");
            if ("invoice".equals(segments[5])) return new Route("billing.manage", "POST");
            return null;
        }
        if (segments.length == 5 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "orders".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            return new Route("orders.manage", "GET");
        }
        if (segments.length == 6 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "invoices".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            if ("payments".equals(segments[5])) return new Route("billing.manage", POS_ROLES, "POST");
            if ("void".equals(segments[5])) return new Route("billing.refund_void", Set.of("restaurant_admin"), "POST");
            return null;
        }
        if (segments.length == 5 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "invoices".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            return new Route("billing.manage", POS_ROLES, "GET");
        }
        if (segments.length == 6 && "api".equals(segments[1]) && "pos".equals(segments[2]) && "payments".equals(segments[3])) {
            HttpUtil.parseId(segments[4]);
            if ("refund".equals(segments[5])) return new Route("billing.refund_void", Set.of("restaurant_admin"), "POST");
            return null;
        }
        return null;
    }

    private static final class Route {
        private final String permission;
        private final Set<String> roles;
        private final String[] methods;

        Route(String permission, String... methods) {
            this(permission, POS_ROLES, methods);
        }

        Route(String permission, Set<String> roles, String... methods) {
            this.permission = permission;
            this.roles = roles;
            this.methods = methods;
        }

        String permission() { return permission; }
        Set<String> roles() { return roles; }

        String allowedMethods() {
            StringBuilder result = new StringBuilder();
            for (String method : methods) {
                if (result.length() > 0) result.append(", ");
                result.append(method);
            }
            return result.append(", OPTIONS").toString();
        }
    }
}
