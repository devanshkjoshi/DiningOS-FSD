package diningos;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.UUID;
import java.util.concurrent.Executors;

public class Main {
    public static void main(String[] args) throws Exception {
        AppConfig config;
        try {
            config = AppConfig.current();
        } catch (IllegalStateException e) {
            System.err.println("Startup configuration error: " + e.getMessage());
            System.exit(2);
            return;
        }

        int removedSessions;
        try {
            Database.verifyConnection();
            Database.verifySchemaReadiness();
            removedSessions = Database.cleanupExpiredSessions();
        } catch (Exception e) {
            AppLog.startupError("startup.database.failed", e);
            System.err.println(
                "Startup failed: database readiness could not be verified (" + e.getMessage() + ")."
            );
            System.exit(1);
            return;
        }
        if (removedSessions > 0) {
            AppLog.info("session_cleanup", "expiredRowsRemoved=" + removedSessions);
        }

        HttpServer server = createServer(config.apiPort());
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            server.stop(2);
            Database.shutdownPool();
        }));
        server.start();
        AppLog.info("server_started",
            "environment=" + config.environment()
                + " database=" + config.databaseName()
                + " address=http://" + config.apiHost() + ":" + config.apiPort());
    }

    static HttpServer createServer(int port) throws IOException {
        AppConfig config = AppConfig.current();
        HttpServer server = HttpServer.create(
            new InetSocketAddress(config.apiHost(), port),
            0
        );
        server.createContext("/api/health", withRequestContext(Main::health));
        server.createContext("/api/auth/login", withRequestContext(AuthController::login));
        server.createContext("/api/auth/me", withRequestContext(AuthController::me));
        server.createContext("/api/auth/change-password", withRequestContext(AuthController::changePassword));
        server.createContext("/api/auth/logout", withRequestContext(AuthController::logout));
        server.createContext("/api/auth/logout-all", withRequestContext(AuthController::logoutAll));
        server.createContext("/api/auth/forgot-password", withRequestContext(AuthController::forgotPassword));
        server.createContext("/api/auth/reset-password", withRequestContext(AuthController::resetPassword));

        server.createContext("/api/restaurants", withRequestContext(RestaurantController::handle));
        server.createContext("/api/dashboard", withRequestContext(DashboardController::handle));
        server.createContext("/api/pos", withRequestContext(POSController::handle));
        server.createContext("/api/branches", withRequestContext(BranchController::handle));
        server.createContext("/api/staff", withRequestContext(StaffController::handle));
        server.createContext("/api/categories", withRequestContext(MenuController::handleCategories));
        server.createContext("/api/menu-items", withRequestContext(MenuController::handleMenuItems));
        server.createContext("/api/tables", withRequestContext(TableController::handle));
        server.createContext("/api/settings", withRequestContext(SettingsController::handle));
        server.createContext("/api/kitchen", withRequestContext(KitchenController::handle));
        server.createContext("/api/qr-codes", withRequestContext(QRController::handleAdmin));
        server.createContext("/api/public/applications", withRequestContext(SuperAdminController::handlePublicApplications));
        server.createContext("/api/public/plans", withRequestContext(SuperAdminController::handlePublicApplications));
        server.createContext("/api/public", withRequestContext(QRController::handlePublic));
        server.createContext("/api/customers", withRequestContext(CustomerController::handle));
        server.createContext("/api/reservations", withRequestContext(ReservationController::handle));
        server.createContext("/api/inventory", withRequestContext(InventoryController::handleInventory));
        server.createContext("/api/wastage", withRequestContext(InventoryController::handleWastage));
        server.createContext("/api/recipes", withRequestContext(RecipeController::handle));
        server.createContext("/api/suppliers", withRequestContext(PurchasingController::handleSuppliers));
        server.createContext("/api/purchase-orders", withRequestContext(PurchasingController::handlePurchaseOrders));
        server.createContext("/api/expense-categories", withRequestContext(ExpenseController::handleCategories));
        server.createContext("/api/expenses", withRequestContext(ExpenseController::handleExpenses));
        server.createContext("/api/reports", withRequestContext(ReportController::handle));
        server.createContext("/api/notifications", withRequestContext(NotificationController::handle));
        server.createContext("/api/activity-logs", withRequestContext(ActivityLogController::handle));
        server.createContext("/api/super", withRequestContext(SuperAdminController::handle));
        server.createContext("/api/uploads", withRequestContext(UploadController::handle));

        server.createContext("/", withRequestContext(exchange ->
            ApiResponse.send(exchange, 404,
                "{\"success\":false,\"message\":\"Endpoint not found\"}")));
        server.setExecutor(Executors.newFixedThreadPool(config.httpThreads()));
        return server;
    }

    private static void health(HttpExchange exchange) throws IOException {
        if (!"/api/health".equals(exchange.getRequestURI().getPath())) {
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
            Database.verifyConnection();
            ApiResponse.send(exchange, 200,
                "{\"success\":true,\"api\":\"running\",\"database\":\"connected\"}");
        } catch (Exception e) {
            AppLog.error(exchange, "health.readiness.failed", e);
            ApiResponse.send(exchange, 503,
                "{\"success\":false,\"api\":\"running\",\"database\":\"disconnected\"}");
        }
    }

    private static HttpHandler withRequestContext(HttpHandler handler) {
        return exchange -> {
            String requestId = UUID.randomUUID().toString();
            exchange.setAttribute("requestId", requestId);
            exchange.getResponseHeaders().set("X-Request-ID", requestId);
            try {
                handler.handle(exchange);
            } catch (IOException e) {
                throw e;
            } catch (RuntimeException e) {
                AppLog.error(exchange, "request.unhandled", e);
                if (exchange.getResponseCode() < 0) {
                    ApiResponse.send(exchange, 500,
                        "{\"success\":false,\"message\":\"Internal server error\"}");
                } else {
                    exchange.close();
                }
            }
        };
    }
}
