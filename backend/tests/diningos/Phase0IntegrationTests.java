package diningos;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.math.BigDecimal;
import java.net.CookieManager;
import java.net.CookieHandler;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class Phase0IntegrationTests {
    private static final String PASSWORD = "ValidTestPassword#123";
    private static final String ORIGIN = "http://localhost";
    private static final String FIXTURE_PREFIX = "p0-phase0-";

    private static int passed;
    private static URI baseUri;
    private static Fixture fixture;

    private Phase0IntegrationTests() {}

    public static void main(String[] args) throws Exception {
        if (args.length == 1 && "--configuration-only".equals(args[0])) {
            run("configuration isolation", Phase0IntegrationTests::testConfiguration);
            System.out.println("RESULT: " + passed + " database-independent test groups passed.");
            return;
        }
        requireTestEnvironment();
        fixture = createFixture();
        HttpServer server = Main.createServer(0);
        server.start();
        baseUri = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        try {
            run("configuration isolation", Phase0IntegrationTests::testConfiguration);
            run("rate limit cooldown and reset", Phase0IntegrationTests::testRateLimiter);
            run("health and exact routes", Phase0IntegrationTests::testHealthAndRoutes);
            run("migration integrity and idempotence", Phase0IntegrationTests::testMigrationIntegrity);
            run("authentication and cookie session", Phase0IntegrationTests::testAuthentication);
            run("password-change enforcement", Phase0IntegrationTests::testPasswordChangeGate);
            run("dashboard role and tenant isolation", Phase0IntegrationTests::testDashboard);
            run("POS bootstrap and order validation", Phase0IntegrationTests::testPosBootstrapAndValidation);
            run("orders, transitions, and table state", Phase0IntegrationTests::testOrders);
            run("invoices and manual payments", Phase0IntegrationTests::testInvoicesAndPayments);
            run("Super Admin restaurant provisioning", Phase0IntegrationTests::testRestaurantProvisioning);
            run("CSRF origin and unsupported methods", Phase0IntegrationTests::testRequestGuards);
        } finally {
            server.stop(0);
            cleanupFixture();
        }
        System.out.println("RESULT: " + passed + " test groups passed.");
    }

    private static void run(String name, TestAction action) throws Exception {
        action.run();
        passed++;
        System.out.println("PASS: " + name);
    }

    private static void requireTestEnvironment() {
        AppConfig config = AppConfig.current();
        check("test".equals(config.environment()), "tests must use DININGOS_ENV=test");
        check(!SetNames.FORBIDDEN_DATABASES.contains(config.databaseName()),
            "test suite must not connect to diningos or diningos_dev");
    }

    private static void testConfiguration() {
        AppConfig dev = AppConfig.fromEnvironment(Map.of(
            "DININGOS_ENV", "development"
        ));
        check("diningos_dev".equals(dev.databaseName()),
            "development default must target diningos_dev");
        check(dev.allowedOrigins().contains("http://localhost"),
            "development localhost origins must remain available");

        expectIllegalState(() -> AppConfig.fromEnvironment(Map.of(
            "DININGOS_ENV", "development",
            "DININGOS_DB_URL", "jdbc:mariadb://127.0.0.1:3307/diningos"
        )), "development must reject the original database");

        expectIllegalState(() -> AppConfig.fromEnvironment(Map.of(
            "DININGOS_ENV", "production"
        )), "production must require explicit configuration");

        AppConfig production = AppConfig.fromEnvironment(productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos?sslMode=verify-full",
            "https://admin.example.test,https://platform.example.test"
        ));
        check("diningos".equals(production.databaseName()),
            "production must target diningos");
        check(production.secureCookie(),
            "production cookies must be Secure");
        check(production.allowedOrigins().size() == 2,
            "production must use the explicit origin list");

        expectIllegalState(() -> AppConfig.fromEnvironment(Map.of(
            "DININGOS_ENV", "production",
            "DININGOS_DB_URL", "jdbc:mariadb://db.internal:3307/diningos_dev?sslMode=verify-full",
            "DININGOS_DB_USER", "diningos_app",
            "DININGOS_DB_PASSWORD", "test-only-placeholder-secret",
            "DININGOS_ALLOWED_ORIGINS", "https://admin.example.test"
        )), "production must reject diningos_dev");

        expectIllegalState(() -> AppConfig.fromEnvironment(productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos?sslMode=disable",
            "https://admin.example.test"
        )), "production must reject sslMode=disable");

        expectIllegalState(() -> AppConfig.fromEnvironment(productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos",
            "https://admin.example.test"
        )), "production must require secure JDBC transport");

        check("production".equals(AppConfig.fromEnvironment(productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos?sslMode=verify-ca",
            "https://admin.example.test"
        )).environment()), "verify-ca must be accepted as secure transport");

        expectIllegalState(() -> AppConfig.fromEnvironment(productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos?sslMode=verify-full&sslMode=disable",
            "https://admin.example.test"
        )), "production must reject duplicate sslMode parameters");

        Map<String, String> noProductionOrigins = productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos?sslMode=verify-full",
            "https://admin.example.test"
        );
        noProductionOrigins.remove("DININGOS_ALLOWED_ORIGINS");
        expectIllegalState(() -> AppConfig.fromEnvironment(noProductionOrigins),
            "production must require explicit CORS origins");

        for (String origin : List.of(
                "*",
                "http://admin.example.test",
                "https://localhost",
                "https://admin.localhost",
                "https://127.0.0.1",
                "https://127.1",
                "https://[::1]",
                "https://admin.example.test/path")) {
            expectIllegalState(() -> AppConfig.fromEnvironment(productionEnvironment(
                "jdbc:mariadb://db.internal:3307/diningos?sslMode=verify-full",
                origin
            )), "production must reject an unsafe CORS origin");
        }

        Map<String, String> missingPassword = productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos?sslMode=verify-full",
            "https://admin.example.test"
        );
        missingPassword.remove("DININGOS_DB_PASSWORD");
        expectIllegalState(() -> AppConfig.fromEnvironment(missingPassword),
            "production must not default to an empty database password");

        Map<String, String> missingUser = productionEnvironment(
            "jdbc:mariadb://db.internal:3307/diningos?sslMode=verify-full",
            "https://admin.example.test"
        );
        missingUser.remove("DININGOS_DB_USER");
        expectIllegalState(() -> AppConfig.fromEnvironment(missingUser),
            "production must not default to root database user");

        expectIllegalState(() -> AppConfig.fromEnvironment(Map.of(
            "DININGOS_ENV", "test",
            "DININGOS_DB_URL", "jdbc:mariadb://127.0.0.1:3307/diningos"
        )), "test mode must reject the original database");

        expectIllegalState(() -> AppConfig.fromEnvironment(Map.of(
            "DININGOS_ENV", "test",
            "DININGOS_DB_URL", "jdbc:mariadb://127.0.0.1:3307/diningos_dev"
        )), "test mode must reject the development database");
    }

    private static Map<String, String> productionEnvironment(
        String jdbcUrl,
        String origins
    ) {
        Map<String, String> environment = new java.util.HashMap<>();
        environment.put("DININGOS_ENV", "production");
        environment.put("DININGOS_DB_URL", jdbcUrl);
        environment.put("DININGOS_DB_USER", "diningos_app");
        environment.put("DININGOS_DB_PASSWORD", "test-only-placeholder-secret");
        if (origins != null) {
            environment.put("DININGOS_ALLOWED_ORIGINS", origins);
        }
        return environment;
    }

    private static void testRateLimiter() {
        MutableClock clock = new MutableClock(Instant.parse("2026-01-01T00:00:00Z"));
        LoginRateLimiter limiter = new LoginRateLimiter(
            3,
            Duration.ofMinutes(15),
            Duration.ofMinutes(1),
            Duration.ofMinutes(4),
            clock
        );
        String identity = "guest@example.test";
        String address = "127.0.0.1";
        for (int i = 0; i < 3; i++) {
            check(!limiter.isBlocked(identity, address),
                "attempt should not be blocked before threshold");
            limiter.recordFailure(identity, address);
        }
        check(limiter.isBlocked(identity, address), "threshold should start cooldown");
        clock.advance(Duration.ofMinutes(1));
        check(!limiter.isBlocked(identity, address),
            "cooldown must expire automatically");
        limiter.recordFailure(identity, address);
        check(limiter.isBlocked(identity, address),
            "failed retry after cooldown should be throttled again");
        clock.advance(Duration.ofMinutes(2));
        check(!limiter.isBlocked(identity, address),
            "temporary cooldown must not become permanent");
        limiter.recordSuccess(identity, address);
        check(!limiter.isBlocked(identity, address),
            "successful login should clear tracked failures");
    }

    private static void testMigrationIntegrity() throws Exception {
        MigrationRunner.applyMigrations();
        check(queryLong("SELECT COUNT(*) FROM schema_migrations WHERE version>?",
            0L) == 1,
            "migration runner did not keep a single V1 record");
        String checksum = queryString(
            "SELECT checksum FROM schema_migrations WHERE version=?",
            1L
        );
        try {
            updateMigrationChecksum("0".repeat(64));
            boolean rejected = false;
            try {
                MigrationRunner.applyMigrations();
            } catch (IllegalStateException expected) {
                rejected = true;
            }
            check(rejected, "migration runner accepted a changed applied checksum");
        } finally {
            updateMigrationChecksum(checksum);
        }
        MigrationRunner.applyMigrations();
        check(queryLong("SELECT COUNT(*) FROM schema_migrations WHERE version>?",
            0L) == 1,
            "reapplying V1 duplicated migration history");
    }

    private static void updateMigrationChecksum(String checksum) throws SQLException {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(
                 "UPDATE schema_migrations SET checksum=? WHERE version=1"
             )) {
            statement.setString(1, checksum);
            if (statement.executeUpdate() != 1) {
                throw new SQLException("Could not update isolated migration test fixture.");
            }
        }
    }

    private static void testHealthAndRoutes() throws Exception {
        Response health = request(newClient(), "GET", "/api/health", null, null, null);
        expectStatus(health, 200);
        check(health.body().contains("\"api\":\"running\""), "health API liveness missing");
        check(health.body().contains("\"database\":\"connected\""), "health DB readiness missing");
        check(!health.body().contains("version")
                && !health.body().contains("diningos")
                && !health.body().contains("3307"),
            "public health response must not expose database diagnostics");
        check(health.headers().firstValue("X-Request-ID").isPresent(),
            "response correlation id missing");

        expectStatus(request(newClient(), "GET", "/api/health/extra", null, null, null), 404);
        expectStatus(request(newClient(), "GET", "/api/auth/me/extra", null, null, null), 404);
        expectStatus(request(newClient(), "GET", "/api/dashboard/extra", null, null, null), 404);
        expectStatus(request(newClient(), "GET", "/api/restaurants/extra", null, null, null), 404);
        expectStatus(request(newClient(), "GET", "/api/pos/unknown", null, null, null), 404);
    }

    private static void testAuthentication() throws Exception {
        Response invalid = login(fixture.raAEmail(), "incorrect-password", newClient());
        expectStatus(invalid, 401);
        Response inactive = login(fixture.inactiveEmail(), PASSWORD, newClient());
        expectStatus(inactive, 401);
        check(invalid.body().equals(inactive.body()),
            "invalid and inactive users must receive the same response");

        Response csrf = request(newClient(), "POST", "/api/auth/login",
            form("email", fixture.raAEmail(), "password", PASSWORD),
            "application/x-www-form-urlencoded", "https://attacker.example");
        expectStatus(csrf, 403);

        HttpClient noCookie = newClient();
        expectStatus(request(noCookie, "GET", "/api/auth/me", null, null, null), 401);
        String expiredToken = "expired-test-token-" + UUID.randomUUID();
        insertSession(fixture.raAId(), expiredToken, Instant.now().minus(Duration.ofDays(1)));
        HttpClient expiredClient = newClientWithCookie(expiredToken);
        expectStatus(request(expiredClient, "GET", "/api/auth/me", null, null, null), 401);
        String expiredHash = AuthService.sha256(expiredToken);
        check(queryLong(
            "SELECT COUNT(*) FROM user_sessions WHERE token_hash=?",
            expiredHash
        ) == 1, "expired session fixture was not inserted");
        check(Database.cleanupExpiredSessions() >= 1,
            "expired session cleanup did not remove the expired fixture");
        check(queryLong(
            "SELECT COUNT(*) FROM user_sessions WHERE token_hash=?",
            expiredHash
        ) == 0, "expired session cleanup left the expired fixture");

        Login raLogin = login(fixture.raAEmail(), PASSWORD);
        expectStatus(raLogin.response(), 200);
        String cookie = raLogin.response().headers().firstValue("Set-Cookie").orElse("");
        check(cookie.contains("DININGOS_SESSION=") && cookie.contains("HttpOnly")
                && cookie.contains("SameSite=Lax") && cookie.contains("Max-Age=86400")
                && !cookie.contains("Secure"),
            "development session cookie attributes are not compatible");
        Response me = request(raLogin.client(), "GET", "/api/auth/me", null, null, null);
        expectStatus(me, 200);
        check(me.body().contains("\"role\":\"restaurant_admin\""),
            "authenticated role missing");
        check(!me.body().contains("DININGOS_SESSION")
                && !me.body().contains("password_hash")
                && !me.body().contains("token_hash"),
            "session response must not expose credentials");
        check(queryLong(
            "SELECT COUNT(*) FROM users WHERE id=? AND last_login_at IS NOT NULL",
            fixture.raAId()
        ) == 1, "last_login_at was not updated");
        check(queryLong(
            "SELECT COUNT(*) FROM user_sessions WHERE user_id=? AND last_seen_at IS NOT NULL",
            fixture.raAId()
        ) >= 1, "last_seen_at was not updated");

        Login logoutLogin = login(fixture.raAEmail(), PASSWORD);
        expectStatus(request(logoutLogin.client(), "POST", "/api/auth/logout",
            "", "application/x-www-form-urlencoded", ORIGIN), 200);
        expectStatus(request(logoutLogin.client(), "GET", "/api/auth/me", null, null, null), 401);
    }

    private static void testPasswordChangeGate() throws Exception {
        Login forcedAdmin = login(fixture.forcedAdminEmail(), PASSWORD);
        expectStatus(forcedAdmin.response(), 200);
        Response dashboardBlocked = request(forcedAdmin.client(),
            "GET", "/api/dashboard", null, null, null);
        expectStatus(dashboardBlocked, 403);
        check(dashboardBlocked.body().contains("PASSWORD_CHANGE_REQUIRED"),
            "Dashboard must enforce mandatory password change");
        Response posBlocked = request(forcedAdmin.client(),
            "GET", "/api/pos/bootstrap", null, null, null);
        expectStatus(posBlocked, 403);
        check(posBlocked.body().contains("PASSWORD_CHANGE_REQUIRED"),
            "POS must enforce mandatory password change");

        Response wrong = request(forcedAdmin.client(), "POST", "/api/auth/change-password",
            form("currentPassword", "not-the-current-password",
                "newPassword", "ChangedTestPassword#456"),
            "application/x-www-form-urlencoded", ORIGIN);
        expectStatus(wrong, 400);
        check(queryLong(
            "SELECT must_change_password FROM users WHERE id=?",
            fixture.forcedAdminId()
        ) == 1, "wrong current password must not clear the flag");

        Response changed = request(forcedAdmin.client(), "POST", "/api/auth/change-password",
            form("currentPassword", PASSWORD,
                "newPassword", "ChangedTestPassword#456"),
            "application/x-www-form-urlencoded", ORIGIN);
        expectStatus(changed, 200);
        check(queryLong(
            "SELECT must_change_password FROM users WHERE id=?",
            fixture.forcedAdminId()
        ) == 0, "successful password change must clear the flag");
        expectStatus(request(forcedAdmin.client(),
            "GET", "/api/dashboard", null, null, null), 200);

        Login forcedSuper = login(fixture.forcedSuperEmail(), PASSWORD);
        expectStatus(request(forcedSuper.client(),
            "GET", "/api/restaurants", null, null, null), 403);
        check(request(forcedSuper.client(), "GET", "/api/restaurants", null, null, null)
                .body().contains("PASSWORD_CHANGE_REQUIRED"),
            "Super Admin routes must enforce mandatory password change");
        expectStatus(request(forcedSuper.client(), "POST", "/api/auth/logout",
            "", "application/x-www-form-urlencoded", ORIGIN), 200);
    }

    private static void testDashboard() throws Exception {
        Login adminA = login(fixture.raAEmail(), PASSWORD);
        Login adminB = login(fixture.raBEmail(), PASSWORD);
        Map<String, Object> orderB = createOrder(adminB.client(), fixture.itemB(),
            fixture.tableB(), "B-ONLY-" + fixture.suffix(), "dine_in");
        fixture.setOrderB(idFromData(orderB));

        Response dashboard = request(adminA.client(), "GET", "/api/dashboard", null, null, null);
        expectStatus(dashboard, 200);
        check(dashboard.body().contains(fixture.restaurantAName()),
            "Restaurant Admin dashboard should include its restaurant");
        check(!dashboard.body().contains("B-ONLY-" + fixture.suffix()),
            "Dashboard exposed another restaurant's order");
        check(!dashboard.body().contains(fixture.restaurantBName()),
            "Dashboard exposed another restaurant's name");

        expectStatus(request(newClient(), "GET", "/api/dashboard", null, null, null), 401);
        expectStatus(request(login(fixture.cashierEmail(), PASSWORD).client(),
            "GET", "/api/dashboard", null, null, null), 403);
        expectStatus(request(adminA.client(), "GET",
            "/api/dashboard?restaurantId=" + fixture.restaurantB(), null, null, null), 200);
        check(!request(adminA.client(), "GET",
            "/api/dashboard?restaurantId=" + fixture.restaurantB(), null, null, null)
                .body().contains(fixture.restaurantBName()),
            "frontend-supplied restaurantId must not change tenant scope");
    }

    private static void testPosBootstrapAndValidation() throws Exception {
        Login adminA = login(fixture.raAEmail(), PASSWORD);
        Response bootstrap = request(adminA.client(), "GET",
            "/api/pos/bootstrap?restaurantId=" + fixture.restaurantB(), null, null, null);
        expectStatus(bootstrap, 200);
        check(bootstrap.body().contains(fixture.itemAName()),
            "bootstrap missing this restaurant's menu item");
        check(!bootstrap.body().contains(fixture.itemBName())
                && !bootstrap.body().contains(fixture.restaurantBName()),
            "bootstrap exposed another restaurant's data");

        String invalidMenu = orderBody(fixture.itemA(), fixture.tableA(), "dine_in", 1, null);
        invalidMenu = invalidMenu.replace("\"menuItemId\":" + fixture.itemA(),
            "\"menuItemId\":99999999");
        expectStatus(postJson(adminA.client(), "/api/pos/orders", invalidMenu), 404);

        expectStatus(postJson(adminA.client(), "/api/pos/orders",
            orderBody(fixture.itemB(), fixture.tableA(), "dine_in", 1, null)), 404);
        expectStatus(postJson(adminA.client(), "/api/pos/orders",
            orderBody(fixture.itemA(), fixture.tableB(), "dine_in", 1, null)), 404);
        expectStatus(postJson(adminA.client(), "/api/pos/orders",
            orderBody(fixture.itemA(), fixture.tableA(), "dine_in", 0, null)), 400);

        long before = queryLong("SELECT COUNT(*) FROM orders WHERE restaurant_id=?",
            fixture.restaurantA());
        String mixed = "{\"orderType\":\"takeaway\",\"discount\":{\"type\":\"fixed\",\"value\":0},"
            + "\"items\":[{\"menuItemId\":" + fixture.itemA() + ",\"quantity\":1},"
            + "{\"menuItemId\":" + fixture.itemB() + ",\"quantity\":1}]}";
        expectStatus(postJson(adminA.client(), "/api/pos/orders", mixed), 404);
        check(queryLong("SELECT COUNT(*) FROM orders WHERE restaurant_id=?",
            fixture.restaurantA()) == before,
            "failed order must roll back without persisting partial rows");
        check("available".equals(queryString(
            "SELECT status FROM dining_tables WHERE id=?", fixture.tableA()
        )), "failed order changed table state");

        Login cashier = login(fixture.cashierEmail(), PASSWORD);
        Login kitchen = login(fixture.kitchenEmail(), PASSWORD);
        expectStatus(request(cashier.client(), "GET", "/api/pos/bootstrap", null, null, null), 403);
        expectStatus(request(kitchen.client(), "GET", "/api/pos/bootstrap", null, null, null), 403);

        expectStatus(request(adminA.client(), "GET",
            "/api/menu/categories/" + fixture.categoryA(), null, null, null), 404);
        expectStatus(request(adminA.client(), "GET",
            "/api/staff/" + fixture.raBId(), null, null, null), 404);
        expectStatus(request(adminA.client(), "GET",
            "/api/qr/codes/" + fixture.tableB(), null, null, null), 404);
    }

    private static void testOrders() throws Exception {
        Login adminA = login(fixture.raAEmail(), PASSWORD);
        Response created = postJson(adminA.client(), "/api/pos/orders",
            orderBody(fixture.itemA(), fixture.tableA(), "dine_in", 2, null));
        expectStatus(created, 201);
        Map<String, Object> createdBody = parse(created.body());
        Map<String, Object> data = object(createdBody.get("data"));
        long orderId = number(data.get("orderId"));
        fixture.setOrderA(orderId);
        check("pending".equals(data.get("status")), "new order should be pending");
        check("occupied".equals(queryString(
            "SELECT status FROM dining_tables WHERE id=?", fixture.tableA()
        )), "dine-in order should occupy its table");

        String tampered = orderBody(fixture.itemA(), null, "takeaway", 1, null)
            .replace("\"quantity\":1", "\"quantity\":1,\"price\":0.01");
        Response tamperedOrder = postJson(adminA.client(), "/api/pos/orders", tampered);
        expectStatus(tamperedOrder, 201);
        Map<String, Object> tamperedData = object(parse(tamperedOrder.body()).get("data"));
        check(new BigDecimal("10.00").compareTo(
            new BigDecimal(object(tamperedData.get("bill")).get("grandTotal").toString())
        ) == 0, "client price must not override database price");

        Response list = request(adminA.client(), "GET",
            "/api/pos/orders?page=1&limit=1", null, null, null);
        expectStatus(list, 200);
        Map<String, Object> listBody = parse(list.body());
        check(array(listBody.get("orders")).size() == 1, "pagination limit was not applied");
        check(number(object(listBody.get("pagination")).get("total")) == 2,
            "order list total is incorrect");
        expectStatus(request(adminA.client(),
            "GET", "/api/pos/orders/" + orderId, null, null, null), 200);
        expectStatus(request(adminA.client(),
            "GET", "/api/pos/orders/not-a-number", null, null, null), 400);
        expectStatus(request(adminA.client(),
            "GET", "/api/pos/orders/99999999", null, null, null), 404);
        expectStatus(request(adminA.client(),
            "GET", "/api/pos/orders/" + fixture.orderB(), null, null, null), 404);

        Response accepted = postJson(adminA.client(), "/api/pos/orders/" + orderId + "/status",
            "{\"status\":\"accepted\"}");
        expectStatus(accepted, 200);
        expectStatus(postJson(adminA.client(),
            "/api/pos/orders/" + orderId + "/status",
            "{\"status\":\"completed\"}"), 409);

        for (String status : List.of("preparing", "ready", "completed")) {
            expectStatus(postJson(adminA.client(),
                "/api/pos/orders/" + orderId + "/status",
                "{\"status\":\"" + status + "\"}"), 200);
        }
        check("available".equals(queryString(
            "SELECT status FROM dining_tables WHERE id=?", fixture.tableA()
        )), "completed order should release the table");
        check(queryLong(
            "SELECT COUNT(*) FROM order_status_history WHERE order_id=?",
            orderId
        ) == 5, "status history should include creation and all transitions");
    }

    private static void testInvoicesAndPayments() throws Exception {
        Login adminA = login(fixture.raAEmail(), PASSWORD);
        Login adminB = login(fixture.raBEmail(), PASSWORD);
        Response invoiceResponse = postJson(adminA.client(),
            "/api/pos/orders/" + fixture.orderA() + "/invoice", "{}");
        expectStatus(invoiceResponse, 201);
        long invoiceA = number(object(parse(invoiceResponse.body()).get("data")).get("invoiceId"));
        fixture.setInvoiceA(invoiceA);
        expectStatus(postJson(adminA.client(),
            "/api/pos/orders/" + fixture.orderA() + "/invoice", "{}"), 409);
        expectStatus(request(adminA.client(),
            "GET", "/api/pos/invoices/" + invoiceA, null, null, null), 200);

        Response invoiceBResponse = postJson(adminB.client(),
            "/api/pos/orders/" + fixture.orderB() + "/invoice", "{}");
        expectStatus(invoiceBResponse, 201);
        long invoiceB = number(object(parse(invoiceBResponse.body()).get("data")).get("invoiceId"));
        fixture.setInvoiceB(invoiceB);
        expectStatus(request(adminA.client(),
            "GET", "/api/pos/invoices/" + invoiceB, null, null, null), 404);

        long beforePayments = queryLong(
            "SELECT COUNT(*) FROM payments WHERE restaurant_id=?",
            fixture.restaurantA()
        );
        Response payment = postJson(adminA.client(),
            "/api/pos/invoices/" + invoiceA + "/payments",
            "{\"paymentMethod\":\"cash\",\"amount\":5.00}");
        expectStatus(payment, 201);
        Response overpayment = postJson(adminA.client(),
            "/api/pos/invoices/" + invoiceA + "/payments",
            "{\"paymentMethod\":\"cash\",\"amount\":1000.00}");
        expectStatus(overpayment, 409);
        expectStatus(postJson(adminA.client(),
            "/api/pos/invoices/" + invoiceA + "/payments",
            "{\"paymentMethod\":\"cash\",\"amount\":-1.00}"), 400);
        expectStatus(postJson(adminA.client(),
            "/api/pos/invoices/" + invoiceB + "/payments",
            "{\"paymentMethod\":\"cash\",\"amount\":1.00}"), 404);
        check(queryLong(
            "SELECT COUNT(*) FROM payments WHERE restaurant_id=?",
            fixture.restaurantA()
        ) == beforePayments + 1,
            "rejected payments must not create partial payment rows");
        check(queryLong(
            "SELECT COUNT(*) FROM payments WHERE invoice_id=? AND status='recorded'",
            invoiceA
        ) == 1, "valid payment was not recorded exactly once");
    }

    private static void testRestaurantProvisioning() throws Exception {
        Login superAdmin = login(fixture.superAdminEmail(), PASSWORD);
        Login restaurantAdmin = login(fixture.raAEmail(), PASSWORD);
        expectStatus(request(superAdmin.client(),
            "GET", "/api/restaurants", null, null, null), 200);
        expectStatus(request(restaurantAdmin.client(),
            "GET", "/api/restaurants", null, null, null), 403);
        expectStatus(request(restaurantAdmin.client(), "POST", "/api/restaurants",
            form("restaurantName", FIXTURE_PREFIX + "denied",
                "adminName", "Denied Admin",
                "adminEmail", FIXTURE_PREFIX + "denied@example.test"),
            "application/x-www-form-urlencoded", ORIGIN), 403);

        String adminEmail = FIXTURE_PREFIX + "generated-" + fixture.suffix()
            + "@example.test";
        String restaurantName = FIXTURE_PREFIX + "created-" + fixture.suffix();
        Response created = request(superAdmin.client(), "POST", "/api/restaurants",
            form("restaurantName", restaurantName,
                "restaurantEmail", "",
                "restaurantPhone", "",
                "address", "",
                "taxNumber", "",
                "currencyCode", "INR",
                "adminName", "Generated Admin",
                "adminEmail", adminEmail,
                "adminPhone", ""),
            "application/x-www-form-urlencoded", ORIGIN);
        expectStatus(created, 201);
        Map<String, Object> body = parse(created.body());
        long restaurantId = number(body.get("restaurantId"));
        fixture.addRestaurant(restaurantId);
        String temporaryPassword = (String) body.get("temporaryPassword");
        check(temporaryPassword != null && temporaryPassword.length() >= 12,
            "provisioning must return a genuinely generated temporary credential once");
        check(Boolean.TRUE.equals(body.get("showTemporaryPasswordOnce")),
            "temporary credential one-time flag missing");
        check(queryLong(
            "SELECT must_change_password FROM users WHERE email=?",
            adminEmail
        ) == 1, "new administrator must be forced to change password");
        check(queryLong(
            "SELECT COUNT(*) FROM restaurant_settings WHERE restaurant_id=?",
            restaurantId
        ) == 1, "restaurant settings were not provisioned atomically");

        long before = queryLong(
            "SELECT COUNT(*) FROM restaurants WHERE slug LIKE ?",
            FIXTURE_PREFIX + "%"
        );
        Response duplicateEmail = request(superAdmin.client(), "POST",
            "/api/restaurants",
            form("restaurantName", FIXTURE_PREFIX + "duplicate-" + fixture.suffix(),
                "adminName", "Duplicate Email Admin",
                "adminEmail", fixture.raAEmail()),
            "application/x-www-form-urlencoded", ORIGIN);
        expectStatus(duplicateEmail, 409);
        check(queryLong(
            "SELECT COUNT(*) FROM restaurants WHERE slug LIKE ?",
            FIXTURE_PREFIX + "%"
        ) == before, "failed onboarding left a partial restaurant row");
    }

    private static void testRequestGuards() throws Exception {
        Login admin = login(fixture.raAEmail(), PASSWORD);
        Response method = request(admin.client(), "PUT",
            "/api/pos/bootstrap", "", "application/json", ORIGIN);
        expectStatus(method, 405);
        check(method.headers().firstValue("Allow").orElse("")
                .equals("GET, OPTIONS"),
            "unsupported POS method must return the correct Allow header");

        Response authMethod = request(newClient(), "PUT",
            "/api/auth/me", "", null, null);
        expectStatus(authMethod, 405);
        check(authMethod.headers().firstValue("Allow").orElse("")
                .equals("GET, OPTIONS"),
            "unsupported auth method must include Allow");

        Response options = request(newClient(), "OPTIONS",
            "/api/pos/bootstrap", null, null, ORIGIN);
        expectStatus(options, 204);
        check(options.headers().firstValue("Access-Control-Allow-Methods")
                .orElse("").equals("GET, OPTIONS"),
            "POS preflight methods must be route-specific");

        Response unknownOptions = request(newClient(), "OPTIONS",
            "/api/pos/no-such-route", null, null, ORIGIN);
        expectStatus(unknownOptions, 404);

        Response badOrigin = request(admin.client(), "POST", "/api/pos/orders",
            "{\"orderType\":\"takeaway\"}", "application/json",
            "https://attacker.example");
        expectStatus(badOrigin, 403);
    }

    private static Fixture createFixture() throws Exception {
        String suffix = UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        fixture = new Fixture(suffix);
        try {
            fixture.restaurantA = insertRestaurant(
                FIXTURE_PREFIX + "a-" + suffix,
                "Restaurant A " + suffix
            );
            fixture.restaurantAName = "Restaurant A " + suffix;
            fixture.restaurantB = insertRestaurant(
                FIXTURE_PREFIX + "b-" + suffix,
                "Restaurant B " + suffix
            );
            fixture.restaurantBName = "Restaurant B " + suffix;
            fixture.superAdminId = insertUser(null, "super_admin",
                FIXTURE_PREFIX + "sa-" + suffix + "@example.test", false, "active");
            fixture.forcedSuperId = insertUser(null, "super_admin",
                FIXTURE_PREFIX + "forced-sa-" + suffix + "@example.test", true, "active");
            fixture.raAId = insertUser(fixture.restaurantA, "restaurant_admin",
                FIXTURE_PREFIX + "ra-a-" + suffix + "@example.test", false, "active");
            fixture.raBId = insertUser(fixture.restaurantB, "restaurant_admin",
                FIXTURE_PREFIX + "ra-b-" + suffix + "@example.test", false, "active");
            fixture.forcedAdminId = insertUser(fixture.restaurantA, "restaurant_admin",
                FIXTURE_PREFIX + "forced-ra-" + suffix + "@example.test", true, "active");
            fixture.inactiveId = insertUser(fixture.restaurantA, "restaurant_admin",
                FIXTURE_PREFIX + "inactive-" + suffix + "@example.test", false, "inactive");
            insertUser(fixture.restaurantA, "cashier",
                FIXTURE_PREFIX + "cashier-" + suffix + "@example.test", false, "active");
            insertUser(fixture.restaurantA, "kitchen_staff",
                FIXTURE_PREFIX + "kitchen-" + suffix + "@example.test", false, "active");

            fixture.categoryA = insertCategory(fixture.restaurantA, "Category A " + suffix);
            fixture.categoryB = insertCategory(fixture.restaurantB, "Category B " + suffix);
            fixture.itemAName = "Item A " + suffix;
            fixture.itemBName = "Item B " + suffix;
            fixture.itemA = insertMenuItem(
                fixture.restaurantA, fixture.categoryA, fixture.itemAName
            );
            fixture.itemB = insertMenuItem(
                fixture.restaurantB, fixture.categoryB, fixture.itemBName
            );
            fixture.tableA = insertTable(fixture.restaurantA, "A-" + suffix);
            fixture.tableB = insertTable(fixture.restaurantB, "B-" + suffix);
            return fixture;
        } catch (Exception e) {
            cleanupFixture();
            throw e;
        }
    }

    private static long insertRestaurant(String slug, String name) throws SQLException {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(
                 "INSERT INTO restaurants(name,slug,currency_code,status) VALUES(?,?, 'INR','active')",
                 Statement.RETURN_GENERATED_KEYS
             )) {
            statement.setString(1, name);
            statement.setString(2, slug);
            statement.executeUpdate();
            try (ResultSet keys = statement.getGeneratedKeys()) {
                keys.next();
                long id = keys.getLong(1);
                fixture.restaurants.add(id);
                try (PreparedStatement settings = connection.prepareStatement(
                    "INSERT INTO restaurant_settings(restaurant_id,timezone,tax_rate,service_charge_rate,invoice_prefix) "
                        + "VALUES(?,'Asia/Kolkata',0,0,'TST')"
                )) {
                    settings.setLong(1, id);
                    settings.executeUpdate();
                }
                return id;
            }
        }
    }

    private static long insertUser(
        Long restaurantId,
        String roleName,
        String email,
        boolean mustChangePassword,
        String status
    ) throws Exception {
        long roleId = queryLong("SELECT id FROM roles WHERE name=?", roleName);
        char[] password = PASSWORD.toCharArray();
        String hash;
        try {
            hash = PasswordUtil.hash(password);
        } finally {
            Arrays.fill(password, '\0');
        }
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement("""
                 INSERT INTO users(
                     restaurant_id,role_id,full_name,email,password_hash,
                     must_change_password,status
                 ) VALUES(?,?,?,?,?,?,?)
                 """, Statement.RETURN_GENERATED_KEYS)) {
            if (restaurantId == null) statement.setNull(1, java.sql.Types.BIGINT);
            else statement.setLong(1, restaurantId);
            statement.setLong(2, roleId);
            statement.setString(3, "Test User");
            statement.setString(4, email);
            statement.setString(5, hash);
            statement.setBoolean(6, mustChangePassword);
            statement.setString(7, status);
            statement.executeUpdate();
            try (ResultSet keys = statement.getGeneratedKeys()) {
                keys.next();
                return keys.getLong(1);
            }
        }
    }

    private static long insertCategory(long restaurantId, String name) throws SQLException {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(
                 "INSERT INTO categories(restaurant_id,name,display_order,is_active) VALUES(?,?,1,1)",
                 Statement.RETURN_GENERATED_KEYS
             )) {
            statement.setLong(1, restaurantId);
            statement.setString(2, name);
            statement.executeUpdate();
            try (ResultSet keys = statement.getGeneratedKeys()) {
                keys.next();
                return keys.getLong(1);
            }
        }
    }

    private static long insertMenuItem(
        long restaurantId,
        long categoryId,
        String name
    ) throws SQLException {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(
                 "INSERT INTO menu_items(restaurant_id,category_id,name,price,is_available) "
                     + "VALUES(?,?,?,10.00,1)",
                 Statement.RETURN_GENERATED_KEYS
             )) {
            statement.setLong(1, restaurantId);
            statement.setLong(2, categoryId);
            statement.setString(3, name);
            statement.executeUpdate();
            try (ResultSet keys = statement.getGeneratedKeys()) {
                keys.next();
                return keys.getLong(1);
            }
        }
    }

    private static long insertTable(long restaurantId, String tableNumber)
    throws SQLException {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(
                 "INSERT INTO dining_tables(restaurant_id,table_number,capacity,status) "
                     + "VALUES(?,?,2,'available')",
                 Statement.RETURN_GENERATED_KEYS
             )) {
            statement.setLong(1, restaurantId);
            statement.setString(2, tableNumber);
            statement.executeUpdate();
            try (ResultSet keys = statement.getGeneratedKeys()) {
                keys.next();
                return keys.getLong(1);
            }
        }
    }

    private static void insertSession(long userId, String token, Instant expiresAt)
    throws Exception {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(
                 "INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES(?,?,?)"
             )) {
            statement.setLong(1, userId);
            statement.setString(2, AuthService.sha256(token));
            statement.setTimestamp(3, java.sql.Timestamp.from(expiresAt));
            statement.executeUpdate();
        }
    }

    private static void cleanupFixture() throws SQLException {
        if (fixture == null) return;
        String restaurantPattern = FIXTURE_PREFIX + "%";
        try (Connection connection = Database.getConnection()) {
            connection.setAutoCommit(false);
            try {
                execute(connection,
                    "DELETE FROM user_sessions WHERE user_id IN "
                        + "(SELECT id FROM users WHERE email LIKE ?)",
                    FIXTURE_PREFIX + "%"
                );
                execute(connection,
                    "DELETE FROM payments WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM invoice_items WHERE invoice_id IN "
                        + "(SELECT id FROM invoices WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?))",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM invoices WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM order_status_history WHERE order_id IN "
                        + "(SELECT id FROM orders WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?))",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM order_items WHERE order_id IN "
                        + "(SELECT id FROM orders WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?))",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM orders WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM activity_logs WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM menu_items WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM categories WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM dining_tables WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM restaurant_settings WHERE restaurant_id IN "
                        + "(SELECT id FROM restaurants WHERE slug LIKE ?)",
                    restaurantPattern
                );
                execute(connection,
                    "DELETE FROM users WHERE email LIKE ?",
                    FIXTURE_PREFIX + "%"
                );
                execute(connection,
                    "DELETE FROM restaurants WHERE slug LIKE ?",
                    restaurantPattern
                );
                connection.commit();
            } catch (SQLException e) {
                connection.rollback();
                throw e;
            } finally {
                connection.setAutoCommit(true);
            }
        }
    }

    private static void execute(Connection connection, String sql, String parameter)
    throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            statement.setString(1, parameter);
            statement.executeUpdate();
        }
    }

    private static Login login(String email, String password) throws Exception {
        HttpClient client = newClient();
        Response response = login(email, password, client);
        String setCookie = response.headers().firstValue("Set-Cookie").orElse("");
        String token = null;
        for (String part : setCookie.split(";")) {
            String cookie = part.trim();
            if (cookie.startsWith("DININGOS_SESSION=")) {
                token = cookie.substring("DININGOS_SESSION=".length());
                break;
            }
        }
        return new Login(
            token == null ? client : newClientWithCookie(token),
            response
        );
    }

    private static Response login(
        String email,
        String password,
        HttpClient client
    ) throws Exception {
        return request(client, "POST", "/api/auth/login",
            form("email", email, "password", password),
            "application/x-www-form-urlencoded", ORIGIN);
    }

    private static HttpClient newClient() {
        CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ALL);
        return HttpClient.newBuilder().cookieHandler(cookies).build();
    }

    private static HttpClient newClientWithCookie(String token) {
        CookieHandler cookies = new CookieHandler() {
            @Override
            public Map<String, List<String>> get(
                URI uri,
                Map<String, List<String>> requestHeaders
            ) {
                return Map.of("Cookie", List.of("DININGOS_SESSION=" + token));
            }

            @Override
            public void put(URI uri, Map<String, List<String>> responseHeaders) {}
        };
        return HttpClient.newBuilder().cookieHandler(cookies).build();
    }

    private static Response postJson(HttpClient client, String path, String json)
    throws Exception {
        return request(client, "POST", path, json, "application/json", ORIGIN);
    }

    private static Response request(
        HttpClient client,
        String method,
        String path,
        String body,
        String contentType,
        String origin
    ) throws IOException, InterruptedException {
        HttpRequest.Builder builder = HttpRequest.newBuilder(baseUri.resolve(path))
            .header("Accept", "application/json");
        if (origin != null) builder.header("Origin", origin);
        if (contentType != null) builder.header("Content-Type", contentType);
        HttpRequest.BodyPublisher publisher = body == null
            ? HttpRequest.BodyPublishers.noBody()
            : HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8);
        HttpRequest request = builder.method(method, publisher).build();
        HttpResponse<String> response = client.send(
            request,
            HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)
        );
        return new Response(response.statusCode(), response.body(), response.headers());
    }

    private static String orderBody(
        long itemId,
        Long tableId,
        String type,
        int quantity,
        String customerName
    ) {
        String table = tableId == null ? "" : ",\"tableId\":" + tableId;
        String customer = customerName == null
            ? ""
            : ",\"customerName\":\"" + customerName + "\"";
        return "{\"orderType\":\"" + type + "\"" + table + customer
            + ",\"discount\":{\"type\":\"fixed\",\"value\":0},"
            + "\"items\":[{\"menuItemId\":" + itemId
            + ",\"quantity\":" + quantity + "}]}";
    }

    private static Map<String, Object> createOrder(
        HttpClient client,
        long item,
        long table,
        String name,
        String type
    ) throws Exception {
        Response response = postJson(client, "/api/pos/orders",
            orderBody(item, table, type, 1, name));
        expectStatus(response, 201);
        return parse(response.body());
    }

    private static String form(String... values) {
        if (values.length % 2 != 0) throw new IllegalArgumentException("Invalid form fields.");
        List<String> pairs = new ArrayList<>();
        for (int i = 0; i < values.length; i += 2) {
            pairs.add(java.net.URLEncoder.encode(values[i], StandardCharsets.UTF_8)
                + "=" + java.net.URLEncoder.encode(values[i + 1], StandardCharsets.UTF_8));
        }
        return String.join("&", pairs);
    }

    private static Map<String, Object> parse(String json) {
        return POSJson.parseObject(json);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> object(Object value) {
        return (Map<String, Object>) value;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> array(Object value) {
        return (List<Object>) value;
    }

    private static long number(Object value) {
        if (value instanceof BigDecimal decimal) return decimal.longValueExact();
        if (value instanceof Number number) return number.longValue();
        throw new AssertionError("Expected numeric JSON value.");
    }

    private static long idFromData(Map<String, Object> response) {
        return number(object(response.get("data")).get("orderId"));
    }

    private static long queryLong(String sql, Object parameter) throws SQLException {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(sql)) {
            bind(statement, parameter);
            try (ResultSet result = statement.executeQuery()) {
                if (!result.next()) throw new SQLException("Test query had no result.");
                return result.getLong(1);
            }
        }
    }

    private static String queryString(String sql, Object parameter) throws SQLException {
        try (Connection connection = Database.getConnection();
             PreparedStatement statement = connection.prepareStatement(sql)) {
            bind(statement, parameter);
            try (ResultSet result = statement.executeQuery()) {
                if (!result.next()) throw new SQLException("Test query had no result.");
                return result.getString(1);
            }
        }
    }

    private static void bind(PreparedStatement statement, Object value)
    throws SQLException {
        if (value instanceof Long number) statement.setLong(1, number);
        else if (value instanceof String text) statement.setString(1, text);
        else throw new IllegalArgumentException("Unsupported test query parameter.");
    }

    private static void expectStatus(Response response, int expected) {
        check(response.status() == expected,
            "expected HTTP " + expected + " but got " + response.status()
                + ": " + response.body());
    }

    private static void expectIllegalState(Runnable action, String message) {
        try {
            action.run();
        } catch (IllegalStateException expected) {
            return;
        }
        throw new AssertionError(message);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    @FunctionalInterface
    private interface TestAction {
        void run() throws Exception;
    }

    private record Response(
        int status,
        String body,
        java.net.http.HttpHeaders headers
    ) {}

    private record Login(HttpClient client, Response response) {}

    private static final class Fixture {
        private final String suffix;
        private final List<Long> restaurants = new ArrayList<>();
        private long restaurantA;
        private long restaurantB;
        private String restaurantAName;
        private String restaurantBName;
        private long superAdminId;
        private long forcedSuperId;
        private long raAId;
        private long raBId;
        private long forcedAdminId;
        private long inactiveId;
        private long categoryA;
        private long categoryB;
        private long itemA;
        private long itemB;
        private String itemAName;
        private String itemBName;
        private long tableA;
        private long tableB;
        private String superAdminEmail() { return FIXTURE_PREFIX + "sa-" + suffix + "@example.test"; }
        private String forcedSuperEmail() { return FIXTURE_PREFIX + "forced-sa-" + suffix + "@example.test"; }
        private String raAEmail() { return FIXTURE_PREFIX + "ra-a-" + suffix + "@example.test"; }
        private String raBEmail() { return FIXTURE_PREFIX + "ra-b-" + suffix + "@example.test"; }
        private String forcedAdminEmail() { return FIXTURE_PREFIX + "forced-ra-" + suffix + "@example.test"; }
        private String inactiveEmail() { return FIXTURE_PREFIX + "inactive-" + suffix + "@example.test"; }
        private String cashierEmail() { return FIXTURE_PREFIX + "cashier-" + suffix + "@example.test"; }
        private String kitchenEmail() { return FIXTURE_PREFIX + "kitchen-" + suffix + "@example.test"; }
        private long restaurantA() { return restaurantA; }
        private long restaurantB() { return restaurantB; }
        private String restaurantAName() { return restaurantAName; }
        private String restaurantBName() { return restaurantBName; }
        private long raAId() { return raAId; }
        private long raBId() { return raBId; }
        private long forcedAdminId() { return forcedAdminId; }
        private long itemA() { return itemA; }
        private long itemB() { return itemB; }
        private long categoryA() { return categoryA; }
        private long tableA() { return tableA; }
        private long tableB() { return tableB; }

        private long orderA;
        private long orderB;
        private long invoiceA;
        private long invoiceB;

        private String suffix() { return suffix; }
        private String itemAName() { return itemAName; }
        private String itemBName() { return itemBName; }
        private void setOrderA(long id) { orderA = id; }
        private void setOrderB(long id) { orderB = id; }
        private void setInvoiceA(long id) { invoiceA = id; }
        private void setInvoiceB(long id) { invoiceB = id; }
        private long orderA() { return orderA; }
        private long orderB() { return orderB; }

        private Fixture(String suffix) {
            this.suffix = suffix;
        }

        private void addRestaurant(long id) { restaurants.add(id); }
    }

    private static final class MutableClock extends Clock {
        private Instant current;

        private MutableClock(Instant current) {
            this.current = current;
        }

        private void advance(Duration duration) {
            current = current.plus(duration);
        }

        @Override public ZoneId getZone() { return ZoneId.of("UTC"); }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return current; }
    }

    private static final class SetNames {
        private static final java.util.Set<String> FORBIDDEN_DATABASES =
            java.util.Set.of("diningos", "diningos_dev");
    }
}
