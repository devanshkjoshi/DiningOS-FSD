import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parseForm } from "../src/auth.js";
import { calculateBill } from "../src/billing.js";
import { currentConfig, fromEnvironment, resetConfigCache } from "../src/config.js";
import * as db from "../src/db.js";
import { hashPassword, verifyPassword } from "../src/password.js";
import { LoginRateLimiter } from "../src/rate-limiter.js";
import { createServer } from "../src/server.js";

const PASSWORD = "ValidTestPassword#123";
const ORIGIN = "http://localhost";
const FIXTURE_PREFIX = "p0-phase0-";

let passed = 0;

function check(cond, message) {
    assert.ok(cond, message);
}

function expectThrows(fn, message) {
    let threw = false;
    try {
        fn();
    } catch {
        threw = true;
    }
    check(threw, message);
}

async function runTest(name, fn) {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
}

function testConfiguration() {
    const dev = fromEnvironment({ DININGOS_ENV: "development" });
    check(dev.databaseName === "diningos_dev", "development default must target diningos_dev");
    check(dev.allowedOrigins.has("http://localhost"), "development localhost origins must remain available");
    check(dev.apiHost === "0.0.0.0", "development apiHost should default to 0.0.0.0");

    expectThrows(
        () =>
            fromEnvironment({
                DININGOS_ENV: "development",
                DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos"
            }),
        "development must reject the original production database"
    );

    expectThrows(
        () =>
            fromEnvironment({
                DININGOS_ENV: "production",
                DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos_dev",
                DININGOS_DB_USER: "root",
                DININGOS_DB_PASSWORD: "secret",
                DININGOS_ALLOWED_ORIGINS: "https://pos.example.com"
            }),
        "production must reject diningos_dev and unencrypted JDBC URLs"
    );

    expectThrows(
        () =>
            fromEnvironment({
                DININGOS_ENV: "production",
                DININGOS_DB_URL: "jdbc:mariadb://db.example.com:3306/diningos?sslMode=disable",
                DININGOS_DB_USER: "app",
                DININGOS_DB_PASSWORD: "secret",
                DININGOS_ALLOWED_ORIGINS: "https://pos.example.com"
            }),
        "production must reject sslMode=disable"
    );

    expectThrows(
        () =>
            fromEnvironment({
                DININGOS_ENV: "production",
                DININGOS_DB_URL: "jdbc:mariadb://db.example.com:3306/diningos?sslMode=verify-full",
                DININGOS_DB_USER: "app",
                DININGOS_DB_PASSWORD: "secret",
                DININGOS_ALLOWED_ORIGINS: "*"
            }),
        "production must reject wildcard CORS"
    );

    expectThrows(
        () =>
            fromEnvironment({
                DININGOS_ENV: "development",
                DININGOS_PUBLIC_BASE_URL: "http://localhost:8081"
            }),
        "public base URL must reject localhost/loopback"
    );

    const prod = fromEnvironment({
        DININGOS_ENV: "production",
        DININGOS_DB_URL: "jdbc:mariadb://db.example.com:3306/diningos?sslMode=verify-full",
        DININGOS_DB_USER: "app",
        DININGOS_DB_PASSWORD: "secret",
        DININGOS_ALLOWED_ORIGINS: "https://pos.example.com",
        DININGOS_PUBLIC_BASE_URL: "https://qr.example.com",
        DININGOS_DEV_OTP_ECHO: "true",
        DININGOS_DEV_RESET_TOKEN_ECHO: "true"
    });
    check(prod.apiHost === "127.0.0.1", "production apiHost defaults to 127.0.0.1");
    check(prod.secureCookie === true, "production forces secureCookie=true");
    check(prod.allowedOrigins.has("https://qr.example.com"), "production adds publicBaseUrl origin");
    check(prod.devOtpEcho === false, "production disables devOtpEcho even when set");
    check(prod.devResetTokenEcho === false, "production disables devResetTokenEcho even when set");

    expectThrows(
        () =>
            fromEnvironment({
                DININGOS_ENV: "test",
                DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos_dev"
            }),
        "test must reject diningos_dev"
    );
}

function testRateLimiter() {
    let now = 1_700_000_000_000;
    const limiter = new LoginRateLimiter(5, 15, 1, 15, () => now);
    const email = "cashier@example.test";
    const ip = "127.0.0.1";

    for (let i = 0; i < 4; i += 1) {
        limiter.recordFailure(email, ip);
        check(!limiter.isBlocked(email, ip), "4 failures should not lock yet");
    }
    limiter.recordFailure(email, ip);
    check(limiter.isBlocked(email, ip), "5th failure triggers initial lock");

    now += 61_000;
    check(!limiter.isBlocked(email, ip), "lock expires after cooldown window");

    for (let i = 0; i < 5; i += 1) limiter.recordFailure(email, ip);
    check(limiter.isBlocked(email, ip), "10th failure triggers escalated lock");
    now += 90_000;
    check(limiter.isBlocked(email, ip), "2nd tier lock lasts longer than 90s");
    now += 40_000;
    check(!limiter.isBlocked(email, ip), "2nd tier lock expires after 2m");

    limiter.recordSuccess(email, ip);
    limiter.recordFailure(email, ip);
    check(!limiter.isBlocked(email, ip), "successful login resets failure counter");
}

function testBillingPrecision() {
    const pct = calculateBill({
        subtotalCents: 10050n,
        discountType: "percentage",
        discountValue: 10,
        taxRate: 5,
        serviceRate: 2.5
    });
    check(pct.subtotal === 100.5, "subtotal must match 100.50");
    check(pct.discountAmount === 10.05, "10% discount on 100.50 must be 10.05");
    check(pct.discountedSubtotal === 90.45, "discounted subtotal must be 90.45");
    check(pct.serviceChargeAmount === 2.26, "2.5% service on 90.45 rounds half-up to 2.26");
    check(pct.taxableAmount === 92.71, "taxable amount must be 92.71");
    check(pct.taxAmount === 4.64, "5% tax on 92.71 rounds half-up to 4.64");
    check(pct.grandTotal === 97.35, "grand total must be 97.35");

    expectThrows(
        () =>
            calculateBill({
                subtotalCents: 1000n,
                discountType: "fixed",
                discountValue: 12,
                taxRate: 0,
                serviceRate: 0
            }),
        "fixed discount exceeding subtotal must fail"
    );
}

function testPasswordAndFormUtils() {
    const hash = hashPassword(PASSWORD);
    check(hash.startsWith("pbkdf2_sha256$210000$"), "hash must use PBKDF2-SHA256 format");
    check(verifyPassword(PASSWORD, hash), "valid password must verify");
    check(!verifyPassword("WrongPassword!99", hash), "wrong password must not verify");
    check(!verifyPassword(PASSWORD, "invalid$hash"), "malformed stored hash must fail safely");

    const parsed = parseForm("email=User%2B1%40Example.COM&code=123+456");
    check(parsed.get("email") === "User+1@Example.COM", "parseForm must decode URL-encoded values");
    check(parsed.get("code") === "123 456", "parseForm must decode + as space");
}

async function testOfflineHttpGuards() {
    const prevEnv = process.env.DININGOS_ENV;
    process.env.DININGOS_ENV = "development";
    resetConfigCache();
    currentConfig();

    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
        const missing = await fetch(`${base}/api/does-not-exist`);
        check(missing.status === 404, "unknown endpoint returns 404");
        check(Boolean(missing.headers.get("x-request-id")), "response must include X-Request-ID");

        const wrongMethod = await fetch(`${base}/api/health`, { method: "POST" });
        check(wrongMethod.status === 405, "/api/health rejects POST with 405");
        check(wrongMethod.headers.get("allow") === "GET, OPTIONS", "/api/health Allow header preserved");

        const preflightOk = await fetch(`${base}/api/pos/orders`, {
            method: "OPTIONS",
            headers: { Origin: ORIGIN }
        });
        check(preflightOk.status === 204, "allowed origin OPTIONS returns 204");
        check(preflightOk.headers.get("access-control-allow-origin") === ORIGIN, "CORS origin echoed");

        const preflightBad = await fetch(`${base}/api/pos/orders`, {
            method: "OPTIONS",
            headers: { Origin: "https://evil.example.net" }
        });
        check(preflightBad.status === 403, "disallowed origin OPTIONS rejected with 403");

        const csrfOrigin = await fetch(`${base}/api/auth/login`, {
            method: "POST",
            headers: {
                Origin: "https://evil.example.net",
                "Content-Type": "application/json"
            },
            body: "{}"
        });
        check(csrfOrigin.status === 403, "disallowed Origin mutation rejected with 403");

        const csrfFetchSite = await fetch(`${base}/api/auth/login`, {
            method: "POST",
            headers: {
                "Sec-Fetch-Site": "cross-site",
                "Content-Type": "application/json"
            },
            body: "{}"
        });
        check(csrfFetchSite.status === 403, "Sec-Fetch-Site=cross-site without allowed Origin rejected with 403");
    } finally {
        await new Promise((resolve) => server.close(resolve));
        if (prevEnv === undefined) delete process.env.DININGOS_ENV;
        else process.env.DININGOS_ENV = prevEnv;
        resetConfigCache();
    }
}

class CookieClient {
    #cookies = new Map();
    #base;

    constructor(base) {
        this.#base = base;
    }

    async request(method, reqPath, body = null, headers = {}) {
        const reqHeaders = {
            Origin: ORIGIN,
            ...headers
        };
        if (this.#cookies.size > 0) {
            reqHeaders.Cookie = [...this.#cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
        }
        let payload;
        if (body !== null && body !== undefined) {
            payload = typeof body === "string" ? body : JSON.stringify(body);
            if (!reqHeaders["Content-Type"]) reqHeaders["Content-Type"] = "application/json";
        }
        const res = await fetch(`${this.#base}${reqPath}`, { method, headers: reqHeaders, body: payload });
        const setCookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
        for (const sc of setCookies) {
            const pair = sc.split(";")[0];
            const eq = pair.indexOf("=");
            if (eq > 0) {
                const name = pair.slice(0, eq).trim();
                const val = pair.slice(eq + 1).trim();
                if (!val) this.#cookies.delete(name);
                else this.#cookies.set(name, val);
            }
        }
        const text = await res.text();
        let json = null;
        try {
            json = text ? JSON.parse(text) : null;
        } catch {
            // keep text
        }
        return { status: res.status, headers: res.headers, text, json };
    }
}

async function createFixture() {
    const token = crypto.randomUUID().slice(0, 8);
    const hash = hashPassword(PASSWORD);
    return db.withTransaction(async (tx) => {
        const r = await tx.exec(
            `INSERT INTO restaurants (name, slug, email, phone, currency_code, status)
             VALUES (?, ?, ?, '9000000001', 'INR', 'active')`,
            [`Test Rest ${token}`, `${FIXTURE_PREFIX}${token}`, `${FIXTURE_PREFIX}${token}@example.test`]
        );
        const rid = r.insertId;
        await tx.exec("INSERT INTO restaurant_settings (restaurant_id) VALUES (?)", [rid]);

        const roleAdmin = Number((await tx.query("SELECT id FROM roles WHERE name='restaurant_admin'"))[0].id);
        const roleCashier = Number((await tx.query("SELECT id FROM roles WHERE name='cashier'"))[0].id);
        const roleSuper = Number((await tx.query("SELECT id FROM roles WHERE name='super_admin'"))[0].id);

        const adminEmail = `${FIXTURE_PREFIX}admin-${token}@example.test`;
        const cashierEmail = `${FIXTURE_PREFIX}cashier-${token}@example.test`;
        const superEmail = `${FIXTURE_PREFIX}super-${token}@example.test`;

        const adminRes = await tx.exec(
            `INSERT INTO users (restaurant_id, role_id, full_name, email, password_hash, status)
             VALUES (?, ?, 'Fixture Admin', ?, ?, 'active')`,
            [rid, roleAdmin, adminEmail, hash]
        );
        const cashierRes = await tx.exec(
            `INSERT INTO users (restaurant_id, role_id, full_name, email, password_hash, status)
             VALUES (?, ?, 'Fixture Cashier', ?, ?, 'active')`,
            [rid, roleCashier, cashierEmail, hash]
        );
        const superRes = await tx.exec(
            `INSERT INTO users (restaurant_id, role_id, full_name, email, password_hash, status)
             VALUES (NULL, ?, 'Fixture Super', ?, ?, 'active')`,
            [roleSuper, superEmail, hash]
        );

        const tableRes = await tx.exec(
            `INSERT INTO dining_tables (restaurant_id, table_number, seating_capacity, section_name, status)
             VALUES (?, 'T99', 4, 'Main', 'available')`,
            [rid]
        );
        const catRes = await tx.exec(
            `INSERT INTO categories (restaurant_id, name, display_order, is_active)
             VALUES (?, 'Mains', 1, 1)`,
            [rid]
        );
        const itemRes = await tx.exec(
            `INSERT INTO menu_items (restaurant_id, category_id, name, price, is_available)
             VALUES (?, ?, 'Test Dish', 250.00, 1)`,
            [rid, catRes.insertId]
        );

        return {
            restaurantId: rid,
            adminId: adminRes.insertId,
            adminEmail,
            cashierId: cashierRes.insertId,
            cashierEmail,
            superId: superRes.insertId,
            superEmail,
            tableId: tableRes.insertId,
            categoryId: catRes.insertId,
            menuItemId: itemRes.insertId
        };
    });
}

async function cleanupFixture(fix) {
    if (!fix) return;
    await db.exec("DELETE FROM restaurants WHERE id=?", [fix.restaurantId]);
    await db.exec("DELETE FROM users WHERE id IN (?, ?, ?)", [fix.adminId, fix.cashierId, fix.superId]);
}

async function runDatabaseSuite() {
    const cfg = currentConfig();
    check(cfg.environment === "test", "tests must use DININGOS_ENV=test");
    check(!["diningos", "diningos_dev", "diningos_fresh"].includes(cfg.databaseName), "must not target dev or prod db");

    await db.verifyConnection();
    await db.verifySchemaReadiness();

    const fix = await createFixture();
    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
        await runTest("health and schema readiness", async () => {
            const r = await fetch(`${base}/api/health`);
            check(r.status === 200, "/api/health returns 200");
        });

        await runTest("authentication and cookie session", async () => {
            const client = new CookieClient(base);
            const bad = await client.request("POST", "/api/auth/login", {
                email: fix.cashierEmail,
                password: "WrongPassword#123"
            });
            check(bad.status === 401, "invalid credentials rejected with 401");

            const login = await client.request("POST", "/api/auth/login", {
                email: fix.cashierEmail,
                password: PASSWORD
            });
            check(login.status === 200 && login.json?.success === true, "valid login succeeds");

            const me = await client.request("GET", "/api/auth/me");
            check(me.status === 200 && me.json?.user?.email === fix.cashierEmail, "/api/auth/me returns user");

            const logout = await client.request("POST", "/api/auth/logout", {});
            check(logout.status === 200, "logout succeeds");

            const afterLogout = await client.request("GET", "/api/auth/me");
            check(afterLogout.status === 401, "session invalid after logout");
        });

        await runTest("dashboard role and POS order/invoice flow", async () => {
            const client = new CookieClient(base);
            const login = await client.request("POST", "/api/auth/login", {
                email: fix.adminEmail,
                password: PASSWORD
            });
            check(login.status === 200, "admin login succeeds");

            const dash = await client.request("GET", "/api/dashboard");
            check(dash.status === 200 && dash.json?.success === true, "admin can read dashboard");

            const boot = await client.request("GET", "/api/pos/bootstrap");
            check(boot.status === 200 && Array.isArray(boot.json?.tables), "POS bootstrap returns tables");

            const order = await client.request("POST", "/api/pos/orders", {
                orderType: "dine_in",
                tableId: fix.tableId,
                items: [{ menuItemId: fix.menuItemId, quantity: 2 }]
            });
            check(order.status === 201 && order.json?.order?.id, "dine-in POS order created");

            const orderId = order.json.order.id;
            const inv = await client.request("POST", "/api/pos/invoices", { orderId });
            check(inv.status === 201 && inv.json?.invoice?.id, "invoice created for order");
        });

        await runTest("super admin endpoints require super_admin", async () => {
            const adminClient = new CookieClient(base);
            await adminClient.request("POST", "/api/auth/login", {
                email: fix.adminEmail,
                password: PASSWORD
            });
            const denied = await adminClient.request("GET", "/api/super/dashboard");
            check(denied.status === 403, "restaurant_admin denied super dashboard");

            const superClient = new CookieClient(base);
            const sl = await superClient.request("POST", "/api/auth/login", {
                email: fix.superEmail,
                password: PASSWORD
            });
            check(sl.status === 200, "super admin login succeeds");
            const ok = await superClient.request("GET", "/api/super/dashboard");
            check(ok.status === 200 && ok.json?.summary, "super admin dashboard loads");
        });
    } finally {
        await new Promise((resolve) => server.close(resolve));
        await cleanupFixture(fix);
        await db.closeDb();
    }
}

async function main() {
    const args = process.argv.slice(2);
    await runTest("configuration isolation", testConfiguration);
    await runTest("rate limit cooldown and reset", testRateLimiter);
    await runTest("billing precision and discount bounds", testBillingPrecision);
    await runTest("password PBKDF2 hashing and form parsing", testPasswordAndFormUtils);
    await runTest("offline HTTP routing, CORS, and CSRF guards", testOfflineHttpGuards);

    if (args.length === 1 && args[0] === "--configuration-only") {
        console.log(`RESULT: ${passed} database-independent test groups passed.`);
        return;
    }

    await runDatabaseSuite();
    console.log(`RESULT: ${passed} test groups passed.`);
}

main().catch(async (err) => {
    console.error("TEST FAILED:", err);
    try {
        await db.closeDb();
    } catch {
        // ignore
    }
    process.exit(1);
});
