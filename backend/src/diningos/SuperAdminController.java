package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class SuperAdminController {
    private SuperAdminController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        String ip = HttpUtil.clientIp(x);
        try {
            AuthService.UserSession actor = Authorization.requireAccess(
                x, Set.of("super_admin"), "platform.manage", false);
            String[] segs = path.split("/");

            if ("/api/super/dashboard".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(SuperAdminService.dashboard());
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/super/plans".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(SuperAdminService.listPlans());
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/super/plans".equals(path) && "POST".equals(method)) {
                HttpUtil.sendData(x, 201, SuperAdminService.savePlan(actor, null, HttpUtil.readJsonObject(x), ip));
                return;
            }
            if (segs.length == 5 && "plans".equals(segs[3]) && ("PUT".equals(method) || "PATCH".equals(method))) {
                HttpUtil.sendData(x, 200, SuperAdminService.savePlan(actor, HttpUtil.parseId(segs[4]), HttpUtil.readJsonObject(x), ip));
                return;
            }

            if ("/api/super/subscriptions".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(SuperAdminService.listSubscriptions(HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/super/subscriptions".equals(path) && "POST".equals(method)) {
                HttpUtil.sendData(x, 201, SuperAdminService.assignOrUpdateSubscription(actor, null, HttpUtil.readJsonObject(x), ip));
                return;
            }
            if (segs.length == 5 && "subscriptions".equals(segs[3]) && ("PUT".equals(method) || "PATCH".equals(method))) {
                HttpUtil.sendData(x, 200, SuperAdminService.assignOrUpdateSubscription(actor, HttpUtil.parseId(segs[4]), HttpUtil.readJsonObject(x), ip));
                return;
            }

            if ("/api/super/billing".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(SuperAdminService.listPlatformInvoicesAndPayments());
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/super/payments".equals(path) && "POST".equals(method)) {
                HttpUtil.sendData(x, 201, SuperAdminService.recordPlatformPayment(actor, HttpUtil.readJsonObject(x), ip));
                return;
            }

            if ("/api/super/applications".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(SuperAdminService.listApplications(HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if (segs.length == 6 && "applications".equals(segs[3]) && "review".equals(segs[5]) && "POST".equals(method)) {
                HttpUtil.sendData(x, 200, SuperAdminService.reviewApplication(actor, HttpUtil.parseId(segs[4]), HttpUtil.readJsonObject(x), ip));
                return;
            }

            if ("/api/super/users".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(SuperAdminService.listPlatformUsers(HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/super/users".equals(path) && "POST".equals(method)) {
                HttpUtil.sendData(x, 201, SuperAdminService.createSuperAdmin(actor, HttpUtil.readJsonObject(x), ip));
                return;
            }
            if (segs.length == 5 && "users".equals(segs[3]) && ("PATCH".equals(method) || "PUT".equals(method))) {
                HttpUtil.sendData(x, 200, SuperAdminService.updatePlatformUserStatus(actor, HttpUtil.parseId(segs[4]), HttpUtil.readJsonObject(x), ip));
                return;
            }

            if ("/api/super/tickets".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(SuperAdminService.listTickets(HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/super/tickets".equals(path) && "POST".equals(method)) {
                HttpUtil.sendData(x, 201, SuperAdminService.createTicket(actor, HttpUtil.readJsonObject(x), ip));
                return;
            }
            if (segs.length == 5 && "tickets".equals(segs[3]) && ("PATCH".equals(method) || "PUT".equals(method))) {
                HttpUtil.sendData(x, 200, SuperAdminService.updateTicket(actor, HttpUtil.parseId(segs[4]), HttpUtil.readJsonObject(x), ip));
                return;
            }

            if ("/api/super/notifications".equals(path) && "POST".equals(method)) {
                HttpUtil.sendData(x, 201, SuperAdminService.broadcastNotification(actor, HttpUtil.readJsonObject(x), ip));
                return;
            }

            if ("/api/super/audit".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(AuditService.list(null, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }

            if (segs.length == 5 && "settings".equals(segs[3])) {
                String group = segs[4];
                if ("GET".equals(method)) {
                    HttpUtil.sendData(x, 200, SuperAdminService.getPlatformSettings(group));
                    return;
                }
                if ("PUT".equals(method) || "POST".equals(method)) {
                    HttpUtil.sendData(x, 200, SuperAdminService.savePlatformSettings(actor, group, HttpUtil.readJsonObject(x), ip));
                    return;
                }
            }

            if ("/api/super/system-info".equals(path) && "GET".equals(method)) {
                HttpUtil.sendData(x, 200, SuperAdminService.systemInfo());
                return;
            }

            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Super Admin endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "super_admin.request.failed", e);
        }
    }

    static void handlePublicApplications(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        String ip = HttpUtil.clientIp(x);
        try {
            if ("/api/public/plans".equals(path) && "GET".equals(method)) {
                HttpUtil.sendData(x, 200, SuperAdminService.publicApplicationConfig());
                return;
            }
            if ("/api/public/applications".equals(path) && "POST".equals(method)) {
                HttpUtil.sendData(x, 201, SuperAdminService.submitPublicApplication(HttpUtil.readJsonObject(x), ip));
                return;
            }
            if ("/api/public/applications/status".equals(path) && "GET".equals(method)) {
                Map<String, String> q = HttpUtil.queryParams(x);
                HttpUtil.sendData(x, 200, SuperAdminService.lookupPublicApplicationStatus(
                    q.get("code"), q.get("email"), ip));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Public registration endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "public.applications.failed", e);
        }
    }
}
