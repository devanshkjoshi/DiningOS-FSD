import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fromEnvironment, resetConfigCache } from "../src/config.js";
import * as db from "../src/db.js";
import { applyMigrations } from "../src/migrate.js";
import { hashPassword, verifyPassword } from "../src/password.js";
import { parseForm } from "../src/auth.js";
import { calculateBill } from "../src/pos/billing.js";
import { LoginRateLimiter } from "../src/rate-limiter.js";
import { createServer } from "../src/server.js";

const FIXTURE_PREFIX = "diningos-test-";
const PASSWORD = "TestPassword123!";
const ORIGIN = "http://localhost";
const FORBIDDEN_DATABASES = new Set(["diningos", "diningos_dev"]);

let passed = 0;
let baseUrl = "";
let fixture = null;

function productionEnvironment(overrides = {}) {
    return {
        DININGOS_ENV: "production",
        DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos?sslMode=verify-full",
        DININGOS_DB_USER: "diningos_app",
        DININGOS_DB_PASSWORD: "secret-test-value",
        DININGOS_ALLOWED_ORIGINS: "https://app.diningos.example,https://admin.diningos.example",
        ...overrides
    };
}

function testConfiguration() {
    const dev = fromEnvironment({ DININGOS_ENV: "development" });
    assert.equal(dev.databaseName, "diningos_dev");
    assert.ok(dev.allowedOrigins.has("http://localhost"));

    const prod = fromEnvironment(productionEnvironment());
    assert.equal(prod.databaseName, "diningos");
    assert.equal(prod.secureCookie, true);
    assert.equal(prod.allowedOrigins.size, 2);

    assert.throws(() => fromEnvironment({ DININGOS_ENV: "production" }));
    assert.throws(() =>
        fromEnvironment(
            productionEnvironment({
                DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos?sslMode=disable"
            })
        )
    );
    assert.throws(() =>
        fromEnvironment(
            productionEnvironment({
                DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos"
            })
        )
    );
    assert.throws(() =>
        fromEnvironment(
            productionEnvironment({
                DININGOS_DB_URL:
                    "jdbc:mariadb://127.0.0.1:3307/diningos?sslMode=verify-full&sslMode=disable"
            })
        )
    );
    assert.throws(() =>
        fromEnvironment(
            productionEnvironment({
                DININGOS_ALLOWED_ORIGINS: "http://app.diningos.example"
            })
        )
    );
    assert.throws(() =>
        fromEnvironment(
            productionEnvironment({
                DININGOS_ALLOWED_ORIGINS: "https://localhost:8080"
            })
        )
    );
    assert.throws(() =>
        fromEnvironment(
            productionEnvironment({
                DININGOS_ALLOWED_ORIGINS: "https://127.0.0.1"
            })
        )
    );
    assert.throws(() =>
        fromEnvironment(
            productionEnvironment({
                DININGOS_ALLOWED_ORIGINS: "*"
            })
        )
    );
    assert.throws(() =>
        fromEnvironment({
            DININGOS_ENV: "test",
            DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos_dev?sslMode=disable"
        })
    );
    assert.throws(() =>
        fromEnvironment({
            DININGOS_ENV: "development",
            DININGOS_DB_URL: "jdbc:mariadb://127.0.0.1:3307/diningos?sslMode=disable"
        })
    );
    assert.throws(() =>
        fromEnvironment({
            DININGOS_ENV: "development",
            DININGOS_LOGIN_MAX_LOCK_MINUTES: "1",
            DININGOS_LOGIN_LOCK_MINUTES: "5"
        })
    );
    passed += 1;
    console.log("PASS: configuration isolation");
}

function testRateLimiter() {
    let nowMs = Date.UTC(2026, 0, 1, 0, 0, 0);
    const limiter = new LoginRateLimiter(3, 15, 1, 5, () => nowMs);
    const identity = "rate-limit@example.test";
    const address = "127.0.0.1";

    for (let i = 0; i < 3; i += 1) {
        assert.equal(limiter.isBlocked(identity, address), false);
        limiter.recordFailure(identity, address);
    }
    assert.equal(limiter.isBlocked(identity, address), true);
    nowMs += 61_000;
    assert.equal(limiter.isBlocked(identity, address), false);

    for (let i = 0; i < 3; i += 1) limiter.recordFailure(identity, address);
    assert.equal(limiter.isBlocked(identity, address), true);
    nowMs += 121_000;
    assert.equal(limiter.isBlocked(identity, address), false);

    limiter.recordFailure(identity, address);
    limiter.recordSuccess(identity, address);
    assert.equal(limiter.isBlocked(identity, address), false);

    passed += 1;
    console.log("PASS: rate limit cooldown and reset");
}

function testBillingPrecision() {
    const bill = calculateBill({
        subtotalCents: 1000n,
        discountType: "percentage",
        discountValue: 12.5,
        taxRate: 5,
        serviceRate: 10
    });
    assert.equal(bill.discountAmount, 1.25);
    assert.equal(bill.discountedSubtotal, 8.75);
    assert.equal(bill.serviceChargeAmount, 0.88);
    assert.equal(bill.taxableAmount, 9.63);
    assert.equal(bill.taxAmount, 0.48);
    assert.equal(bill.grandTotal, 10.11);

    passed += 1;
    console.log("PASS: fixed-point billing calculation");
}

function testPasswordAndForm() {
    const hash = hashPassword(PASSWORD);
    assert.ok(hash.startsWith("pbkdf2_sha256$210000$"));
    assert.equal(verifyPassword(PASSWORD, hash), true);
    assert.equal(verifyPassword("wrong-password", hash), false);
    assert.equal(verifyPassword(PASSWORD, "invalid-format"), false);

    const parsed = parseForm("email=admin%40example.com&password=hello+world%21");
    assert.equal(parsed.get("email"), "admin@example.com");
    assert.equal(parsed.get("password"), "hello world!");
    assert.throws(() => parseForm("email=%ZZ"));

    passed += 1;
    console.log("PASS: PBKDF2 password hashing and form parsing");
}

async function testOfflineHttpRoutesAndGuards() {
    const server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const prevBase = baseUrl;
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
        const anon = new CookieClient();
        assert.equal((await anon.request("GET", "/api/missing")).status, 404);
        assert.equal((await anon.request("GET", "/api/health/extra")).status, 404);

        const healthPut = await anon.request("PUT", "/api/health", "", null, ORIGIN);
        assert.equal(healthPut.status, 405);
        assert.equal(healthPut.headers.get("allow"), "GET, OPTIONS");

        const authPut = await anon.request("PUT", "/api/auth/me", "", null, null);
        assert.equal(authPut.status, 405);
        assert.equal(authPut.headers.get("allow"), "GET, OPTIONS");

        const posOpts = await anon.request("OPTIONS", "/api/pos/bootstrap", null, null, ORIGIN);
        assert.equal(posOpts.status, 204);
        assert.equal(posOpts.headers.get("access-control-allow-methods"), "GET, OPTIONS");

        const badOpts = await anon.request(
            "OPTIONS",
            "/api/pos/bootstrap",
            null,
            null,
            "https://evil.example"
        );
        assert.equal(badOpts.status, 403);

        const badOrigin = await anon.request(
            "POST",
            "/api/pos/orders",
            '{"orderType":"takeaway"}',
            "application/json",
            "https://evil.example"
        );
        assert.equal(badOrigin.status, 403);

        const badLogin = await anon.request(
            "POST",
            "/api/auth/login",
            "email=&password=",
            "application/x-www-form-urlencoded",
            ORIGIN
        );
        assert.equal(badLogin.status, 400);

        passed += 1;
        console.log("PASS: offline HTTP routing, CORS, and CSRF guards");
    } finally {
        baseUrl = prevBase;
        server.close();
    }
}

class CookieClient {
    constructor() {
        this.cookies = new Map();
    }

    async request(method, reqPath, body = null, contentType = null, origin = null) {
        const headers = {};
        if (contentType) headers["Content-Type"] = contentType;
        if (origin) headers["Origin"] = origin;
        if (this.cookies.size > 0) {
            headers["Cookie"] = [...this.cookies.entries()]
                .map(([k, v]) => `${k}=${v}`)
                .join("; ");
        }
        const res = await fetch(`${baseUrl}${reqPath}`, {
            method,
            headers,
            body
        });
        const setCookie = res.headers.get("set-cookie");
        if (setCookie) {
            const firstPair = setCookie.split(";")[0];
            const eq = firstPair.indexOf("=");
            if (eq > 0) {
                const name = firstPair.slice(0, eq).trim();
                const val = firstPair.slice(eq + 1).trim();
                if (!val) this.cookies.delete(name);
                else this.cookies.set(name, val);
            }
        }
        const text = await res.text();
        return { status: res.status, headers: res.headers, body: text };
    }

    postJson(reqPath, obj) {
        return this.request("POST", reqPath, JSON.stringify(obj), "application/json", ORIGIN);
    }
}

async function queryScalar(sql, params = []) {
    const rows = await db.query(sql, params);
    if (rows.length === 0) return null;
    return Object.values(rows[0])[0];
}

async function loginAs(email, password) {
    const client = new CookieClient();
    const res = await client.request(
        "POST",
        "/api/auth/login",
        new URLSearchParams({ email, password }).toString(),
        "application/x-www-form-urlencoded",
        ORIGIN
    );
    assert.equal(res.status, 200, `Login failed for ${email}: ${res.body}`);
    return client;
}

async function testMigrationIntegrity() {
    assert.equal(Number(await queryScalar("SELECT COUNT(*) FROM schema_migrations WHERE version>?", [1])), 0);
    const originalChecksum = await queryScalar("SELECT checksum FROM schema_migrations WHERE version=?", [1]);
    assert.ok(originalChecksum);
    await applyMigrations();

    await db.exec("UPDATE schema_migrations SET checksum=? WHERE version=1", ["0".repeat(64)]);
    let rejected = false;
    try {
        await applyMigrations();
    } catch {
        rejected = true;
    } finally {
        await db.exec("UPDATE schema_migrations SET checksum=? WHERE version=1", [originalChecksum]);
    }
    assert.equal(rejected, true, "migration runner accepted a changed applied checksum");

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "diningos-mig-test-"));
    const prevMigDir = process.env.DININGOS_MIGRATIONS_DIR;
    try {
        fs.copyFileSync(
            path.resolve("../database/migrations/V1__baseline.sql"),
            path.join(tempDir, "V1__baseline.sql")
        );
        fs.writeFileSync(path.join(tempDir, "V2__drop_test.sql"), "DROP TABLE roles;\n");
        process.env.DININGOS_MIGRATIONS_DIR = tempDir;
        await assert.rejects(() => applyMigrations());
    } finally {
        if (prevMigDir === undefined) delete process.env.DININGOS_MIGRATIONS_DIR;
        else process.env.DININGOS_MIGRATIONS_DIR = prevMigDir;
        fs.rmSync(tempDir, { recursive: true, force: true });
    }

    passed += 1;
    console.log("PASS: migration integrity and idempotence");
}

async function testHealthAndRoutes() {
    const anon = new CookieClient();
    const health = await anon.request("GET", "/api/health");
    assert.equal(health.status, 200);
    const parsed = JSON.parse(health.body);
    assert.equal(parsed.api, "running");
    assert.equal(parsed.database, "connected");
    assert.equal("version" in parsed, false);
    assert.ok(health.headers.get("x-request-id"));

    const notFound = await anon.request("GET", "/api/health/extra");
    assert.equal(notFound.status, 404);
    assert.equal((await anon.request("GET", "/api/missing")).status, 404);

    passed += 1;
    console.log("PASS: health and exact routes");
}

async function testAuthentication() {
    const c1 = new CookieClient();
    const invalid = await c1.request(
        "POST",
        "/api/auth/login",
        new URLSearchParams({ email: fixture.raAEmail, password: "wrong-password" }).toString(),
        "application/x-www-form-urlencoded",
        ORIGIN
    );
    assert.equal(invalid.status, 401);

    const c2 = new CookieClient();
    const inactive = await c2.request(
        "POST",
        "/api/auth/login",
        new URLSearchParams({ email: fixture.inactiveEmail, password: PASSWORD }).toString(),
        "application/x-www-form-urlencoded",
        ORIGIN
    );
    assert.equal(inactive.status, 401);
    assert.equal(invalid.body, inactive.body);

    const admin = await loginAs(fixture.raAEmail, PASSWORD);
    const me = await admin.request("GET", "/api/auth/me");
    assert.equal(me.status, 200);
    const meJson = JSON.parse(me.body);
    assert.equal(meJson.authenticated, true);
    assert.equal(meJson.user.role, "restaurant_admin");

    await db.exec(
        "INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES(?,?,NOW() - INTERVAL 1 HOUR)",
        [fixture.raAId, crypto.createHash("sha256").update("expired-test-token").digest("hex")]
    );
    const removed = await db.cleanupExpiredSessions();
    assert.ok(removed >= 1);

    const logout = await admin.request("POST", "/api/auth/logout", "", "application/x-www-form-urlencoded", ORIGIN);
    assert.equal(logout.status, 200);
    const meAfter = await admin.request("GET", "/api/auth/me");
    assert.equal(meAfter.status, 401);

    passed += 1;
    console.log("PASS: authentication and cookie session");
}

async function testPasswordChangeGate() {
    const forced = await loginAs(fixture.forcedAdminEmail, PASSWORD);
    assert.equal((await forced.request("GET", "/api/dashboard")).status, 403);
    assert.equal((await forced.request("GET", "/api/pos/bootstrap")).status, 403);

    const newPwd = "UpdatedTestPass123!";
    const ch = await forced.request(
        "POST",
        "/api/auth/change-password",
        new URLSearchParams({ currentPassword: PASSWORD, newPassword: newPwd }).toString(),
        "application/x-www-form-urlencoded",
        ORIGIN
    );
    assert.equal(ch.status, 200);
    assert.equal((await forced.request("GET", "/api/dashboard")).status, 200);

    passed += 1;
    console.log("PASS: password-change enforcement");
}

async function testDashboardAndPos() {
    const adminA = await loginAs(fixture.raAEmail, PASSWORD);
    const adminB = await loginAs(fixture.raBEmail, PASSWORD);

    const orderBRes = await adminB.postJson("/api/pos/orders", {
        orderType: "dine_in",
        tableId: fixture.tableB,
        customerName: `B-ONLY-${fixture.suffix}`,
        discount: { type: "fixed", value: 0 },
        items: [{ menuItemId: fixture.itemB, quantity: 1 }]
    });
    assert.equal(orderBRes.status, 201);
    fixture.orderB = JSON.parse(orderBRes.body).data.orderId;

    const dash = await adminA.request("GET", "/api/dashboard");
    assert.equal(dash.status, 200);
    assert.ok(dash.body.includes(fixture.restaurantAName));
    assert.equal(dash.body.includes(`B-ONLY-${fixture.suffix}`), false);
    assert.equal(dash.body.includes(fixture.restaurantBName), false);

    const bootstrap = await adminA.request("GET", `/api/pos/bootstrap?restaurantId=${fixture.restaurantB}`);
    assert.equal(bootstrap.status, 200);
    assert.ok(bootstrap.body.includes(fixture.itemAName));
    assert.equal(bootstrap.body.includes(fixture.itemBName), false);

    const created = await adminA.postJson("/api/pos/orders", {
        orderType: "dine_in",
        tableId: fixture.tableA,
        discount: { type: "fixed", value: 0 },
        items: [{ menuItemId: fixture.itemA, quantity: 2 }]
    });
    assert.equal(created.status, 201);
    const orderA = JSON.parse(created.body).data.orderId;
    fixture.orderA = orderA;
    assert.equal(await queryScalar("SELECT status FROM dining_tables WHERE id=?", [fixture.tableA]), "occupied");

    for (const status of ["accepted", "preparing", "ready", "completed"]) {
        assert.equal(
            (await adminA.postJson(`/api/pos/orders/${orderA}/status`, { status })).status,
            200
        );
    }
    assert.equal(await queryScalar("SELECT status FROM dining_tables WHERE id=?", [fixture.tableA]), "available");

    const invRes = await adminA.postJson(`/api/pos/orders/${orderA}/invoice`, {});
    assert.equal(invRes.status, 201);
    const invA = JSON.parse(invRes.body).data.invoiceId;
    assert.equal(
        (await adminA.postJson(`/api/pos/invoices/${invA}/payments`, { paymentMethod: "cash", amount: 5.0 })).status,
        201
    );
    assert.equal(
        (await adminA.postJson(`/api/pos/invoices/${invA}/payments`, { paymentMethod: "cash", amount: 1000.0 })).status,
        409
    );

    passed += 1;
    console.log("PASS: dashboard, POS orders, invoices, and payments");
}

async function testRestaurantsAndGuards() {
    const sa = await loginAs(fixture.superAdminEmail, PASSWORD);
    const ra = await loginAs(fixture.raAEmail, PASSWORD);

    assert.equal((await sa.request("GET", "/api/restaurants")).status, 200);
    assert.equal((await ra.request("GET", "/api/restaurants")).status, 403);

    const adminEmail = `${FIXTURE_PREFIX}gen-${fixture.suffix}@example.test`;
    const created = await sa.request(
        "POST",
        "/api/restaurants",
        new URLSearchParams({
            restaurantName: `${FIXTURE_PREFIX}created-${fixture.suffix}`,
            currencyCode: "INR",
            adminName: "Generated Admin",
            adminEmail
        }).toString(),
        "application/x-www-form-urlencoded",
        ORIGIN
    );
    assert.equal(created.status, 201);
    const createdBody = JSON.parse(created.body);
    fixture.restaurants.push(createdBody.restaurantId);
    assert.ok(createdBody.temporaryPassword.length >= 12);

    const badOrigin = await ra.request(
        "POST",
        "/api/pos/orders",
        '{"orderType":"takeaway"}',
        "application/json",
        "https://attacker.example"
    );
    assert.equal(badOrigin.status, 403);

    passed += 1;
    console.log("PASS: restaurant provisioning and CSRF guards");
}

async function createFixture() {
    const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 10);
    const f = {
        suffix,
        restaurants: [],
        restaurantAName: `Restaurant A ${suffix}`,
        restaurantBName: `Restaurant B ${suffix}`,
        superAdminEmail: `${FIXTURE_PREFIX}sa-${suffix}@example.test`,
        raAEmail: `${FIXTURE_PREFIX}ra-a-${suffix}@example.test`,
        raBEmail: `${FIXTURE_PREFIX}ra-b-${suffix}@example.test`,
        forcedAdminEmail: `${FIXTURE_PREFIX}forced-ra-${suffix}@example.test`,
        inactiveEmail: `${FIXTURE_PREFIX}inactive-${suffix}@example.test`,
        itemAName: `Item A ${suffix}`,
        itemBName: `Item B ${suffix}`
    };

    const insRest = async (slug, name) => {
        const res = await db.exec(
            "INSERT INTO restaurants(name,slug,currency_code,status) VALUES(?,?, 'INR','active')",
            [name, slug]
        );
        f.restaurants.push(res.insertId);
        await db.exec(
            "INSERT INTO restaurant_settings(restaurant_id,timezone,tax_rate,service_charge_rate,invoice_prefix) VALUES(?,'Asia/Kolkata',0,0,'TST')",
            [res.insertId]
        );
        return res.insertId;
    };
    const insUser = async (rid, roleName, email, mustChange, status) => {
        const roleId = Number(await queryScalar("SELECT id FROM roles WHERE name=?", [roleName]));
        const res = await db.exec(
            "INSERT INTO users(restaurant_id,role_id,full_name,email,password_hash,must_change_password,status) VALUES(?,?,?,?,?,?,?)",
            [rid, roleId, "Test User", email, hashPassword(PASSWORD), mustChange, status]
        );
        return res.insertId;
    };

    f.restaurantA = await insRest(`${FIXTURE_PREFIX}a-${suffix}`, f.restaurantAName);
    f.restaurantB = await insRest(`${FIXTURE_PREFIX}b-${suffix}`, f.restaurantBName);
    f.superAdminId = await insUser(null, "super_admin", f.superAdminEmail, false, "active");
    f.raAId = await insUser(f.restaurantA, "restaurant_admin", f.raAEmail, false, "active");
    f.raBId = await insUser(f.restaurantB, "restaurant_admin", f.raBEmail, false, "active");
    await insUser(f.restaurantA, "restaurant_admin", f.forcedAdminEmail, true, "active");
    await insUser(f.restaurantA, "restaurant_admin", f.inactiveEmail, false, "inactive");

    f.categoryA = (
        await db.exec("INSERT INTO categories(restaurant_id,name,display_order,is_active) VALUES(?,?,1,1)", [
            f.restaurantA,
            `Category A ${suffix}`
        ])
    ).insertId;
    f.categoryB = (
        await db.exec("INSERT INTO categories(restaurant_id,name,display_order,is_active) VALUES(?,?,1,1)", [
            f.restaurantB,
            `Category B ${suffix}`
        ])
    ).insertId;
    f.itemA = (
        await db.exec(
            "INSERT INTO menu_items(restaurant_id,category_id,name,price,is_available) VALUES(?,?,?,10.00,1)",
            [f.restaurantA, f.categoryA, f.itemAName]
        )
    ).insertId;
    f.itemB = (
        await db.exec(
            "INSERT INTO menu_items(restaurant_id,category_id,name,price,is_available) VALUES(?,?,?,10.00,1)",
            [f.restaurantB, f.categoryB, f.itemBName]
        )
    ).insertId;
    f.tableA = (
        await db.exec(
            "INSERT INTO dining_tables(restaurant_id,table_number,capacity,status) VALUES(?,?,4,'available')",
            [f.restaurantA, `A-${suffix}`]
        )
    ).insertId;
    f.tableB = (
        await db.exec(
            "INSERT INTO dining_tables(restaurant_id,table_number,capacity,status) VALUES(?,?,4,'available')",
            [f.restaurantB, `B-${suffix}`]
        )
    ).insertId;
    return f;
}

async function cleanupFixture() {
    if (!fixture) return;
    try {
        await db.exec("DELETE FROM users WHERE email LIKE ?", [`${FIXTURE_PREFIX}%`]);
        for (const rid of [...fixture.restaurants].reverse()) {
            await db.exec("DELETE FROM payments WHERE restaurant_id=?", [rid]);
            await db.exec("DELETE FROM invoices WHERE restaurant_id=?", [rid]);
            await db.exec("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id=?)", [rid]);
            await db.exec("DELETE FROM order_status_history WHERE order_id IN (SELECT id FROM orders WHERE restaurant_id=?)", [rid]);
            await db.exec("DELETE FROM orders WHERE restaurant_id=?", [rid]);
            await db.exec("DELETE FROM dining_tables WHERE restaurant_id=?", [rid]);
            await db.exec("DELETE FROM menu_items WHERE restaurant_id=?", [rid]);
            await db.exec("DELETE FROM categories WHERE restaurant_id=?", [rid]);
            await db.exec("DELETE FROM restaurant_settings WHERE restaurant_id=?", [rid]);
            await db.exec("DELETE FROM restaurants WHERE id=?", [rid]);
        }
    } catch {
        // Ignore cleanup errors
    }
}

async function main() {
    const configOnly = process.argv.includes("--configuration-only");
    testConfiguration();
    testRateLimiter();
    testBillingPrecision();
    testPasswordAndForm();
    await testOfflineHttpRoutesAndGuards();

    if (configOnly) {
        console.log(`RESULT: ${passed} offline backend tests passed.`);
        return;
    }

    resetConfigCache();
    const cfg = fromEnvironment(process.env);
    assert.equal(cfg.environment, "test", "tests must use DININGOS_ENV=test");
    assert.equal(FORBIDDEN_DATABASES.has(cfg.databaseName), false);

    let server = null;
    try {
        await db.verifyConnection();
        fixture = await createFixture();
        server = createServer();
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;

        await testMigrationIntegrity();
        await testHealthAndRoutes();
        await testAuthentication();
        await testPasswordChangeGate();
        await testDashboardAndPos();
        await testRestaurantsAndGuards();

        console.log(`RESULT: ${passed} integration tests passed.`);
    } finally {
        await cleanupFixture();
        if (server) server.close();
        await db.closeDb();
    }
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
