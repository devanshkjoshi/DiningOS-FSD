package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.Map;
import java.util.Set;

final class BranchController {
    private BranchController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            if ("/api/branches".equals(path) && "GET".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier", "kitchen_staff"), null, true);
                Map<String, Object> res = BranchService.list(user);
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/branches/switch".equals(path) && "POST".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin", "cashier", "kitchen_staff"), null, true);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                long branchId = POSValidation.requiredPositiveId(body, "branchId");
                AuthService.switchBranch(user, AuthService.cookieToken(x), branchId);
                HttpUtil.sendMessage(x, 200, "Active branch updated.", Map.of("branchId", branchId));
                return;
            }
            if ("/api/branches".equals(path) && "POST".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin"), "branches.manage", true);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, BranchService.create(user, body, HttpUtil.clientIp(x)));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4 && ("PUT".equals(method) || "PATCH".equals(method))) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin"), "branches.manage", true);
                long branchId = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, BranchService.update(user, branchId, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 4 && "DELETE".equals(method)) {
                AuthService.UserSession user = Authorization.requireAccess(
                    x, Set.of("restaurant_admin"), "branches.manage", true);
                long branchId = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, BranchService.deleteOrArchive(user, branchId, HttpUtil.clientIp(x)));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Branch endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "branches.request.failed", e);
        }
    }
}
