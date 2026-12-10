package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;

final class ReportController {
    private ReportController() {}

    static void handle(HttpExchange x) throws IOException {
        if (!HttpUtil.preflightOrRejectOrigin(x, "GET, OPTIONS")) return;
        String path = x.getRequestURI().getPath();
        String method = x.getRequestMethod().toUpperCase(java.util.Locale.ROOT);
        try {
            if (!"GET".equals(method)) {
                HttpUtil.sendError(x, 405, "METHOD_NOT_ALLOWED", "Method not allowed.");
                return;
            }
            AuthService.UserSession user = Authorization.requireAccess(
                x, Set.of("restaurant_admin"), "reports.view", true);
            Map<String, String> query = HttpUtil.queryParams(x);

            if ("/api/reports/sales".equals(path)) {
                Map<String, Object> report = ReportService.salesReport(user, query);
                Map<String, Object> res = new LinkedHashMap<>();
                res.put("success", true);
                res.put("data", report);
                HttpUtil.sendOk(x, 200, res);
                return;
            }
            if ("/api/reports/export".equals(path)) {
                String csv = ReportService.exportSalesCsv(user, query);
                ApiResponse.sendCsv(x, "diningos-sales-report.csv", csv);
                return;
            }
            HttpUtil.sendError(x, 404, "ENDPOINT_NOT_FOUND", "Report endpoint not found.");
        } catch (Exception e) {
            HttpUtil.handleException(x, "reports.request.failed", e);
        }
    }
}
