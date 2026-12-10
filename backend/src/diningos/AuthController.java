package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

final class AuthController {
    private AuthController() {}

    static void login(HttpExchange exchange) throws IOException {
        if (!begin(exchange, "/api/auth/login", "POST")) return;
        char[] password = new char[0];
        try {
            String body = new String(
                exchange.getRequestBody().readNBytes(8193),
                StandardCharsets.UTF_8
            );
            if (body.length() > 8192) {
                ApiResponse.send(exchange, 413,
                    "{\"success\":false,\"message\":\"Request too large\"}");
                return;
            }
            Map<String, String> fields = AuthService.parseForm(body);
            String email = fields.getOrDefault("email", "").trim();
            password = fields.getOrDefault("password", "").toCharArray();
            if (email.isBlank() || password.length == 0 || email.length() > 190) {
                ApiResponse.send(exchange, 400,
                    "{\"success\":false,\"message\":\"Email and password are required\"}");
                return;
            }

            String address = HttpUtil.clientIp(exchange);
            String token = AuthService.login(email, password, address);
            if (token == null) {
                ApiResponse.send(exchange, 401,
                    "{\"success\":false,\"message\":\"Invalid email or password\"}");
                return;
            }
            exchange.getResponseHeaders().add("Set-Cookie", sessionCookie(token, 86400));
            ApiResponse.send(exchange, 200,
                "{\"success\":true,\"message\":\"Login successful\"}");
        } catch (IllegalArgumentException e) {
            ApiResponse.send(exchange, 400,
                "{\"success\":false,\"message\":\"Malformed form request\"}");
        } catch (Exception e) {
            AppLog.error(exchange, "auth.login.failed", e);
            ApiResponse.send(exchange, 500,
                "{\"success\":false,\"message\":\"Unable to complete login\"}");
        } finally {
            Arrays.fill(password, '\0');
        }
    }

    static void me(HttpExchange exchange) throws IOException {
        if (!begin(exchange, "/api/auth/me", "GET")) return;
        try {
            AuthService.UserSession user = Authorization.requireSession(exchange);
            List<String> permissions = AuthService.permissions(user.id());
            StringBuilder permissionJson = new StringBuilder("[");
            for (int i = 0; i < permissions.size(); i++) {
                if (i > 0) permissionJson.append(',');
                permissionJson.append('"')
                    .append(ApiResponse.escape(permissions.get(i)))
                    .append('"');
            }
            permissionJson.append(']');
            String restaurantId = user.restaurantId() == null ? "null" : user.restaurantId().toString();
            String branchId = user.activeBranchId() == null ? "null" : user.activeBranchId().toString();
            String assignedBranchId = user.assignedBranchId() == null ? "null" : user.assignedBranchId().toString();
            String json = "{\"success\":true,\"authenticated\":true,\"user\":{\"id\":"
                + user.id()
                + ",\"restaurantId\":" + restaurantId
                + ",\"branchId\":" + branchId
                + ",\"assignedBranchId\":" + assignedBranchId
                + ",\"name\":\"" + ApiResponse.escape(user.name())
                + "\",\"email\":\"" + ApiResponse.escape(user.email())
                + "\",\"role\":\"" + ApiResponse.escape(user.role())
                + "\",\"mustChangePassword\":" + user.mustChangePassword()
                + ",\"permissions\":" + permissionJson + "}}";
            ApiResponse.send(exchange, 200, json);
        } catch (Authorization.AuthorizationException e) {
            ApiResponse.send(exchange, e.status(),
                "{\"success\":false,\"authenticated\":false}");
        } catch (Exception e) {
            AppLog.error(exchange, "auth.session_check.failed", e);
            ApiResponse.send(exchange, 500,
                "{\"success\":false,\"message\":\"Unable to verify session\"}");
        }
    }

    static void changePassword(HttpExchange exchange) throws IOException {
        if (!begin(exchange, "/api/auth/change-password", "POST")) return;
        char[] current = new char[0];
        char[] next = new char[0];
        try {
            AuthService.UserSession user = Authorization.requireSession(exchange);
            String body = new String(
                exchange.getRequestBody().readNBytes(8193),
                StandardCharsets.UTF_8
            );
            if (body.length() > 8192) {
                ApiResponse.send(exchange, 413,
                    "{\"success\":false,\"message\":\"Request too large\"}");
                return;
            }
            Map<String, String> fields = AuthService.parseForm(body);
            current = fields.getOrDefault("currentPassword", "").toCharArray();
            next = fields.getOrDefault("newPassword", "").toCharArray();
            if (current.length == 0 || next.length < 12) {
                ApiResponse.send(exchange, 400,
                    "{\"success\":false,\"message\":\"Current password is required and new password must contain at least 12 characters\"}");
                return;
            }
            AuthService.changePassword(
                user.id(),
                AuthService.cookieToken(exchange),
                current,
                next,
                HttpUtil.clientIp(exchange)
            );
            ApiResponse.send(exchange, 200,
                "{\"success\":true,\"message\":\"Password changed successfully\"}");
        } catch (Authorization.AuthorizationException e) {
            ApiResponse.send(exchange, e.status(),
                "{\"success\":false,\"message\":\"Authentication required\"}");
        } catch (SecurityException | IllegalArgumentException e) {
            ApiResponse.send(exchange, 400,
                "{\"success\":false,\"message\":\""
                    + ApiResponse.escape(e.getMessage()) + "\"}");
        } catch (Exception e) {
            AppLog.error(exchange, "auth.password_change.failed", e);
            ApiResponse.send(exchange, 500,
                "{\"success\":false,\"message\":\"Unable to change password\"}");
        } finally {
            Arrays.fill(current, '\0');
            Arrays.fill(next, '\0');
        }
    }

    static void logout(HttpExchange exchange) throws IOException {
        if (!begin(exchange, "/api/auth/logout", "POST")) return;
        try {
            AuthService.logout(AuthService.cookieToken(exchange), HttpUtil.clientIp(exchange));
            exchange.getResponseHeaders().add("Set-Cookie", sessionCookie("", 0));
            ApiResponse.send(exchange, 200,
                "{\"success\":true,\"message\":\"Logged out\"}");
        } catch (Exception e) {
            AppLog.error(exchange, "auth.logout.failed", e);
            ApiResponse.send(exchange, 500,
                "{\"success\":false,\"message\":\"Unable to log out\"}");
        }
    }

    static void logoutAll(HttpExchange exchange) throws IOException {
        if (!begin(exchange, "/api/auth/logout-all", "POST")) return;
        try {
            AuthService.UserSession user = Authorization.requireSession(exchange);
            AuthService.logoutAll(user.id(), user.restaurantId(), HttpUtil.clientIp(exchange));
            exchange.getResponseHeaders().add("Set-Cookie", sessionCookie("", 0));
            ApiResponse.send(exchange, 200,
                "{\"success\":true,\"message\":\"Logged out from all devices\"}");
        } catch (Authorization.AuthorizationException e) {
            ApiResponse.send(exchange, e.status(),
                "{\"success\":false,\"message\":\"Authentication required\"}");
        } catch (Exception e) {
            AppLog.error(exchange, "auth.logout_all.failed", e);
            ApiResponse.send(exchange, 500,
                "{\"success\":false,\"message\":\"Unable to log out from all devices\"}");
        }
    }

    static void forgotPassword(HttpExchange exchange) throws IOException {
        if (!begin(exchange, "/api/auth/forgot-password", "POST")) return;
        try {
            String contentType = exchange.getRequestHeaders().getFirst("Content-Type");
            String email;
            if (contentType != null && contentType.toLowerCase(java.util.Locale.ROOT).startsWith("application/json")) {
                Map<String, Object> body = HttpUtil.readJsonObject(exchange);
                email = POSValidation.requiredString(body, "email", 190);
            } else {
                String body = new String(exchange.getRequestBody().readNBytes(8193), StandardCharsets.UTF_8);
                email = AuthService.parseForm(body).getOrDefault("email", "").trim();
            }
            Map<String, Object> result = AuthService.requestPasswordReset(email, HttpUtil.clientIp(exchange));
            Map<String, Object> out = new java.util.LinkedHashMap<>();
            out.put("success", true);
            out.put("message", Boolean.TRUE.equals(result.get("emailConfigured"))
                ? "If an active account matches that email, password reset instructions have been sent."
                : "If an active account matches that email, a development reset token has been generated.");
            out.put("data", result);
            HttpUtil.sendOk(exchange, 200, out);
        } catch (Exception e) {
            HttpUtil.handleException(exchange, "auth.forgot_password.failed", e);
        }
    }

    static void resetPassword(HttpExchange exchange) throws IOException {
        if (!begin(exchange, "/api/auth/reset-password", "POST")) return;
        char[] newPassword = new char[0];
        try {
            Map<String, Object> body = HttpUtil.readJsonObject(exchange);
            String token = POSValidation.requiredString(body, "token", 256);
            String pw = POSValidation.requiredString(body, "newPassword", 200);
            newPassword = pw.toCharArray();
            AuthService.confirmPasswordReset(token, newPassword, HttpUtil.clientIp(exchange));
            ApiResponse.send(exchange, 200,
                "{\"success\":true,\"message\":\"Password reset successfully. Please sign in.\"}");
        } catch (Exception e) {
            HttpUtil.handleException(xOrNull(exchange), "auth.reset_password.failed", e);
        } finally {
            Arrays.fill(newPassword, '\0');
        }
    }

    private static HttpExchange xOrNull(HttpExchange x) { return x; }

    private static boolean begin(
        HttpExchange exchange,
        String expectedPath,
        String allowedMethod
    ) throws IOException {
        if (!expectedPath.equals(exchange.getRequestURI().getPath())) {
            ApiResponse.send(exchange, 404,
                "{\"success\":false,\"message\":\"Endpoint not found\"}");
            return false;
        }
        String methods = allowedMethod + ", OPTIONS";
        if ("OPTIONS".equalsIgnoreCase(exchange.getRequestMethod())) {
            ApiResponse.options(exchange, methods);
            return false;
        }
        if (!allowedMethod.equalsIgnoreCase(exchange.getRequestMethod())) {
            ApiResponse.methodNotAllowed(
                exchange,
                methods,
                "{\"success\":false,\"message\":\"Method not allowed\"}"
            );
            return false;
        }
        return !ApiResponse.rejectUnsafeMutationOrigin(exchange);
    }

    private static String sessionCookie(String token, int maxAge) {
        AppConfig config = AppConfig.current();
        return "DININGOS_SESSION=" + token
            + "; HttpOnly; SameSite=" + config.sameSite()
            + "; Path=/; Max-Age=" + maxAge
            + (config.secureCookie() ? "; Secure" : "");
    }
}
