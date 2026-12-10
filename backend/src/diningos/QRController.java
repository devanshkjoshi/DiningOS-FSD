package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class QRController {
    private static final String QR_COOKIE = "DININGOS_QR_SESSION";

    private QRController() {}

    static void handleAdmin(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PATCH, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "qr.manage", true);

            if ("/api/qr-codes".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(QRService.listCodes(user));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/qr-codes".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, QRService.createCode(user, body, HttpUtil.clientIp(x)));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4 && "PATCH".equals(method)) {
                long qrId = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, QRService.toggleCode(user, qrId, body, HttpUtil.clientIp(x)));
                return;
            }
            if (segs.length == 5 && "regenerate".equals(segs[4]) && "POST".equals(method)) {
                long qrId = HttpUtil.parseId(segs[3]);
                HttpUtil.sendData(x, 200, QRService.regenerateCode(user, qrId, HttpUtil.clientIp(x)));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "QR management endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "qr.admin.failed", e);
        }
    }

    static void handlePublic(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        String qrCookie = extractCookie(x, QR_COOKIE);
        String ip = HttpUtil.clientIp(x);
        try {
            String[] segs = path.split("/");
            if (segs.length == 5 && "menu".equals(segs[3]) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(QRService.resolvePublicMenu(segs[4], qrCookie));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/public/customer-sessions".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                QRService.CustomerSessionResult res = QRService.startCustomerSession(body, ip);
                if (res.cookieToken() != null) {
                    x.getResponseHeaders().add("Set-Cookie", qrSessionCookie(res.cookieToken(), 21600));
                }
                Map<String, Object> out = new LinkedHashMap<>(res.payload());
                out.put("success", true);
                HttpUtil.sendOk(x, 200, out);
                return;
            }
            if ("/api/public/customer-sessions/verify".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                QRService.CustomerSessionResult res = QRService.verifyOtp(body, ip);
                x.getResponseHeaders().add("Set-Cookie", qrSessionCookie(res.cookieToken(), 21600));
                Map<String, Object> out = new LinkedHashMap<>(res.payload());
                out.put("success", true);
                HttpUtil.sendOk(x, 200, out);
                return;
            }
            if ("/api/public/customer-sessions/logout".equals(path) && "POST".equals(method)) {
                QRService.logoutCustomerSession(qrCookie);
                x.getResponseHeaders().add("Set-Cookie", qrSessionCookie("", 0));
                HttpUtil.sendMessage(x, 200, "Customer session cleared.", null);
                return;
            }
            if ("/api/public/orders".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                ApiResponse.send(x, 201, QRService.submitPublicOrder(qrCookie, body, ip));
                return;
            }
            if ("/api/public/orders".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(QRService.listPublicOrders(qrCookie));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Public ordering endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "qr.public.failed", e);
        }
    }

    private static String extractCookie(HttpExchange x, String name) {
        List<String> cookies = x.getRequestHeaders().get("Cookie");
        if (cookies == null) return null;
        for (String h : cookies) {
            for (String item : h.split(";")) {
                String[] p = item.trim().split("=", 2);
                if (p.length == 2 && name.equals(p[0])) return p[1];
            }
        }
        return null;
    }

    private static String qrSessionCookie(String token, int maxAge) {
        AppConfig config = AppConfig.current();
        return QR_COOKIE + "=" + token
            + "; HttpOnly; SameSite=" + config.sameSite()
            + "; Path=/; Max-Age=" + maxAge
            + (config.secureCookie() ? "; Secure" : "");
    }
}
