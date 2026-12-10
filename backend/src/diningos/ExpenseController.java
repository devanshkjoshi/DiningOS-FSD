package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class ExpenseController {
    private ExpenseController() {}

    static void handleCategories(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "expenses.manage", true);
            String ip = HttpUtil.clientIp(x);

            if ("/api/expense-categories".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(ExpenseService.listCategories(user.restaurantId()));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/expense-categories".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, ExpenseService.saveCategory(user, null, body, ip));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4) {
                long id = HttpUtil.parseId(segs[3]);
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, ExpenseService.saveCategory(user, id, body, ip));
                    return;
                }
                if ("DELETE".equals(method)) {
                    ExpenseService.deleteCategory(user, id, ip);
                    HttpUtil.sendMessage(x, 200, "Expense category deleted.", null);
                    return;
                }
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Expense category endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "expense_categories.request.failed", e);
        }
    }

    static void handleExpenses(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "expenses.manage", true);
            String ip = HttpUtil.clientIp(x);

            if ("/api/expenses".equals(path) && "GET".equals(method)) {
                Map<String, Object> res = new LinkedHashMap<>(ExpenseService.list(user, HttpUtil.queryParams(x)));
                res.put("success", true);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/expenses".equals(path) && "POST".equals(method)) {
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 201, ExpenseService.save(user, null, body, ip));
                return;
            }
            String[] segs = path.split("/");
            if (segs.length == 4) {
                long id = HttpUtil.parseId(segs[3]);
                if ("PUT".equals(method) || "PATCH".equals(method)) {
                    Map<String, Object> body = HttpUtil.readJsonObject(x);
                    HttpUtil.sendData(x, 200, ExpenseService.save(user, id, body, ip));
                    return;
                }
                if ("DELETE".equals(method)) {
                    HttpUtil.sendData(x, 200, ExpenseService.voidExpense(user, id, null, ip));
                    return;
                }
            }
            if (segs.length == 5 && "void".equals(segs[4]) && "POST".equals(method)) {
                long id = HttpUtil.parseId(segs[3]);
                Map<String, Object> body = HttpUtil.readJsonObject(x);
                HttpUtil.sendData(x, 200, ExpenseService.voidExpense(user, id, body, ip));
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Expense endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "expenses.request.failed", e);
        }
    }
}
