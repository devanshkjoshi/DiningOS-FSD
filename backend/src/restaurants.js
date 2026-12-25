import crypto from "node:crypto";
import { logAudit } from "./audit.js";
import { parseForm, requireBusinessAccess } from "./auth.js";
import * as db from "./db.js";
import { AuthorizationError, BadRequestError, NotFoundError } from "./errors.js";
import {
    clientIp,
    handleException,
    headerFirst,
    parseId,
    preflightOrRejectOrigin,
    readBody,
    readJsonObject,
    sendData,
    sendError,
    sendJson,
    sendOk
} from "./http-utils.js";
import { hashPassword } from "./password.js";
import { readSettingsGroup } from "./platform-settings.js";
import { optionalString, requiredString } from "./validation.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";

function validEmail(s) {
    return typeof s === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

function validateProvision({ restaurantName, restaurantEmail, phone, address, currencyCode, adminName, adminEmail }) {
    if (!restaurantName || !restaurantName.trim() || restaurantName.trim().length > 150) {
        throw new BadRequestError("Restaurant name is required (maximum 150 characters).");
    }
    if (!adminName || !adminName.trim() || adminName.trim().length > 120) {
        throw new BadRequestError("Administrator name is required (maximum 120 characters).");
    }
    if (!validEmail(adminEmail) || adminEmail.length > 190) {
        throw new BadRequestError("A valid administrator email is required.");
    }
    if (restaurantEmail && restaurantEmail.trim() && (!validEmail(restaurantEmail) || restaurantEmail.length > 190)) {
        throw new BadRequestError("Restaurant email is invalid.");
    }
    if (phone && phone.length > 30) throw new BadRequestError("Restaurant phone is too long.");
    if (address && address.length > 6000) throw new BadRequestError("Restaurant address is too long.");
    if (!currencyCode || !/^[A-Za-z]{3}$/.test(currencyCode.trim())) {
        throw new BadRequestError("Currency must be a three-letter code such as INR.");
    }
}

function slugify(s) {
    let v = s
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
    if (!v) v = "restaurant";
    return v.length > 150 ? v.slice(0, 150).replace(/-$/, "") : v;
}

function randomDigits(n) {
    let out = "";
    for (let i = 0; i < n; i += 1) out += String(crypto.randomInt(10));
    return out;
}

function generateTemporaryPassword() {
    let out = "";
    for (let i = 0; i < 20; i += 1) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
    return out;
}

const nullable = (v) => (!v || !String(v).trim() ? null : String(v).trim());

async function assignInitialSubscription(tx, rid, requestedPlan, generalCfg) {
    const target = !requestedPlan || !requestedPlan.trim() ? "Trial" : requestedPlan.trim();
    try {
        const rows = await tx.query(
            "SELECT id, price, duration_days, billing_cycle FROM subscription_plans WHERE LOWER(name)=LOWER(?) OR LOWER(code)=LOWER(?) LIMIT 1",
            [target, target]
        );
        if (rows.length === 0) return;
        const plan = rows[0];
        let days = Math.max(1, Number(plan.duration_days));
        if (plan.billing_cycle === "trial" && typeof generalCfg?.defaultTrialDays === "number") {
            const cfgDays = Math.trunc(generalCfg.defaultTrialDays);
            if (cfgDays >= 1 && cfgDays <= 365) days = cfgDays;
        }
        const subStatus = plan.billing_cycle === "trial" ? "trial" : "active";
        const start = new Date();
        const renew = new Date(start.getTime() + days * 86_400_000);
        await tx.exec(
            `INSERT INTO restaurant_subscriptions
                (restaurant_id, plan_id, status, starts_at, renews_at, amount, auto_renew)
             VALUES (?, ?, ?, ?, ?, ?, 1)`,
            [
                rid,
                Number(plan.id),
                subStatus,
                db.sqlDate(start.toISOString().slice(0, 10)),
                db.sqlDate(renew.toISOString().slice(0, 10)),
                db.dec(plan.price)
            ]
        );
    } catch {
        // Keeps provisioning compatible if V2 subscription tables aren't present
    }
}

export async function createRestaurantInTx(
    tx,
    {
        restaurantName,
        restaurantEmail,
        phone,
        address,
        taxNumber,
        currencyCode,
        adminName,
        adminEmail,
        adminPhone,
        planName = null,
        actorId = null,
        ip = null
    }
) {
    validateProvision({ restaurantName, restaurantEmail, phone, address, currencyCode, adminName, adminEmail });
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = hashPassword(temporaryPassword);
    const slug = `${slugify(restaurantName)}-${randomDigits(6)}`;

    const roles = await tx.query("SELECT id FROM roles WHERE id=2 AND name='restaurant_admin'");
    if (roles.length === 0) throw new Error("Expected restaurant_admin role with id=2 was not found.");

    const generalCfg = await readSettingsGroup(tx, "general");
    const systemCfg = await readSettingsGroup(tx, "system");
    const defaultTz =
        typeof generalCfg.defaultTimezone === "string" && generalCfg.defaultTimezone.trim()
            ? generalCfg.defaultTimezone.trim()
            : "Asia/Kolkata";
    const defaultQrOtp = typeof systemCfg.requireQrOtpDefault === "boolean" ? systemCfg.requireQrOtpDefault : true;

    const restIns = await tx.exec(
        "INSERT INTO restaurants(name,slug,email,phone,address,tax_number,currency_code,status) VALUES(?,?,?,?,?,?,?,'active')",
        [
            restaurantName.trim(),
            slug,
            nullable(restaurantEmail),
            nullable(phone),
            nullable(address),
            nullable(taxNumber),
            currencyCode.trim().toUpperCase()
        ]
    );
    const restaurantId = restIns.insertId;
    if (!restaurantId) throw new Error("Could not retrieve restaurant ID.");

    const branchIns = await tx.exec(
        `INSERT INTO branches (restaurant_id, name, code, email, phone, address, timezone, is_default, is_active)
         VALUES (?, 'Main Branch', 'MAIN', ?, ?, ?, ?, 1, 1)`,
        [restaurantId, nullable(restaurantEmail), nullable(phone), nullable(address), defaultTz]
    );
    const mainBranchId = branchIns.insertId;

    const userIns = await tx.exec(
        `INSERT INTO users(restaurant_id,branch_id,role_id,full_name,email,phone,password_hash,must_change_password,status)
         VALUES(?,?,2,?,?,?,?,1,'active')`,
        [restaurantId, mainBranchId, adminName.trim(), adminEmail.trim().toLowerCase(), nullable(adminPhone), passwordHash]
    );
    const adminId = userIns.insertId;
    if (!adminId) throw new Error("Could not retrieve administrator ID.");

    await tx.exec(
        `INSERT INTO restaurant_settings
            (restaurant_id,timezone,tax_rate,service_charge_rate,address,invoice_prefix,require_qr_otp)
         VALUES(?,?,0.0000,0.0000,?,'INV',?)`,
        [restaurantId, defaultTz, nullable(address), defaultQrOtp]
    );

    await assignInitialSubscription(tx, restaurantId, planName, generalCfg);
    await logAudit(
        tx,
        restaurantId,
        mainBranchId,
        actorId,
        "restaurant.provisioned",
        "restaurant",
        restaurantId,
        `Provisioned restaurant ${restaurantName.trim()} (${slug})`,
        ip
    );
    return { restaurantId, adminId, slug, temporaryPassword };
}

async function listRestaurants() {
    const rows = await db.query(
        `SELECT r.id,r.name,r.slug,r.email,r.phone,r.address,r.tax_number,r.currency_code,r.status,r.created_at,
                (SELECT COUNT(*) FROM users u WHERE u.restaurant_id=r.id) AS user_count,
                (SELECT COUNT(*) FROM branches b WHERE b.restaurant_id=r.id AND b.is_active=1) AS branch_count,
                (SELECT sp.name FROM restaurant_subscriptions rs JOIN subscription_plans sp ON sp.id=rs.plan_id WHERE rs.restaurant_id=r.id ORDER BY rs.id DESC LIMIT 1) AS plan_name,
                (SELECT COALESCE(rs.amount,0) FROM restaurant_subscriptions rs WHERE rs.restaurant_id=r.id ORDER BY rs.id DESC LIMIT 1) AS sub_amount
         FROM restaurants r ORDER BY r.id DESC`
    );
    return {
        success: true,
        restaurants: rows.map((r) => ({
            id: Number(r.id),
            name: r.name ?? "",
            slug: r.slug ?? "",
            email: r.email ?? "",
            phone: r.phone ?? "",
            address: r.address ?? "",
            taxNumber: r.tax_number ?? "",
            currencyCode: r.currency_code ?? "",
            status: r.status ?? "",
            userCount: Number(r.user_count ?? 0),
            branchCount: Number(r.branch_count ?? 0),
            plan: r.plan_name ?? "Unassigned",
            mrr: Number(r.sub_amount ?? 0),
            createdAt: r.created_at != null ? String(r.created_at) : "null"
        }))
    };
}

async function detailInTx(executor, rid) {
    const rows = await executor.query(
        "SELECT id, name, slug, email, phone, address, tax_number, currency_code, status, created_at, updated_at FROM restaurants WHERE id=?",
        [rid]
    );
    if (rows.length === 0) throw new NotFoundError("Restaurant not found.");
    const r = rows[0];
    const userRows = await executor.query(
        `SELECT u.id, u.full_name, u.email, u.phone, u.status, r.name AS role_name, u.last_login_at
         FROM users u JOIN roles r ON r.id=u.role_id WHERE u.restaurant_id=? ORDER BY u.id ASC`,
        [rid]
    );
    return {
        id: Number(r.id),
        name: r.name,
        slug: r.slug,
        email: r.email ?? null,
        phone: r.phone ?? null,
        address: r.address ?? null,
        taxNumber: r.tax_number ?? null,
        currencyCode: r.currency_code,
        status: r.status,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
        users: userRows.map((u) => ({
            id: Number(u.id),
            name: u.full_name,
            email: u.email,
            phone: u.phone ?? null,
            role: u.role_name,
            status: u.status,
            lastLoginAt: u.last_login_at != null ? String(u.last_login_at) : null
        }))
    };
}

export async function handleRestaurants(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const actor = await requireBusinessAccess(req, "super_admin", "platform.manage", false);
        if (path === "/api/restaurants") {
            if (method === "GET") {
                sendJson(req, res, 200, await listRestaurants());
                return;
            }
            if (method === "POST") {
                const ct = headerFirst(req, "content-type");
                let f;
                if (ct && ct.toLowerCase().startsWith("application/json")) {
                    const obj = await readJsonObject(req);
                    f = new Map(Object.entries(obj).map(([k, v]) => [k, v == null ? "" : String(v)]));
                } else {
                    const body = await readBody(req, 16384);
                    f = parseForm(body);
                }
                const rEmail = (f.get("restaurantEmail") || f.get("email") || "");
                const rPhone = (f.get("restaurantPhone") || f.get("phone") || "");
                const adminEmail = (f.get("adminEmail") || "").trim().toLowerCase();
                const created = await db.withTransaction((tx) =>
                    createRestaurantInTx(tx, {
                        restaurantName: f.get("restaurantName") || "",
                        restaurantEmail: rEmail,
                        phone: rPhone,
                        address: f.get("address") || "",
                        taxNumber: f.get("taxNumber") || "",
                        currencyCode: f.get("currencyCode") || "INR",
                        adminName: f.get("adminName") || "",
                        adminEmail,
                        adminPhone: f.get("adminPhone") || "",
                        planName: f.get("plan") || "",
                        actorId: actor.id,
                        ip: clientIp(req)
                    })
                );
                const data = {
                    restaurantId: created.restaurantId,
                    adminId: created.adminId,
                    slug: created.slug,
                    adminEmail,
                    temporaryPassword: created.temporaryPassword,
                    showTemporaryPasswordOnce: true
                };
                sendOk(req, res, 201, { ...data, success: true, message: "Restaurant created successfully", data });
                return;
            }
        }
        const segs = path.split("/");
        if (segs.length === 4) {
            const id = parseId(segs[3]);
            if (method === "GET") {
                sendData(req, res, 200, await detailInTx(db, id));
                return;
            }
            if (method === "PUT" || method === "PATCH") {
                const body = await readJsonObject(req);
                const updated = await db.withTransaction(async (tx) => {
                    const rows = await tx.query(
                        "SELECT name, email, phone, address, tax_number, currency_code, status FROM restaurants WHERE id=? FOR UPDATE",
                        [id]
                    );
                    if (rows.length === 0) throw new NotFoundError("Restaurant not found.");
                    const cur = rows[0];
                    const name = Object.hasOwn(body, "name") ? requiredString(body, "name", 150) : cur.name;
                    const email = Object.hasOwn(body, "email") ? optionalString(body, "email", 190) : cur.email;
                    const phone = Object.hasOwn(body, "phone") ? optionalString(body, "phone", 30) : cur.phone;
                    const address = Object.hasOwn(body, "address") ? optionalString(body, "address", 6000) : cur.address;
                    const tax = Object.hasOwn(body, "taxNumber") ? optionalString(body, "taxNumber", 60) : cur.tax_number;
                    const currency = Object.hasOwn(body, "currencyCode")
                        ? requiredString(body, "currencyCode", 3).toUpperCase()
                        : cur.currency_code;
                    const status = Object.hasOwn(body, "status") ? requiredString(body, "status", 20) : cur.status;
                    if (!["active", "inactive", "suspended"].includes(status)) {
                        throw new BadRequestError("Status must be active, inactive, or suspended.");
                    }
                    await tx.exec(
                        "UPDATE restaurants SET name=?, email=?, phone=?, address=?, tax_number=?, currency_code=?, status=? WHERE id=?",
                        [name, nullable(email), nullable(phone), nullable(address), nullable(tax), currency, status, id]
                    );
                    if (status !== "active") {
                        await tx.exec(
                            "DELETE s FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE u.restaurant_id=?",
                            [id]
                        );
                    }
                    await logAudit(tx, id, null, actor.id, "restaurant.updated", "restaurant", id, `Updated restaurant (status=${status})`, clientIp(req));
                    return detailInTx(tx, id);
                });
                sendData(req, res, 200, updated);
                return;
            }
        }
        if (segs.length === 5 && segs[4] === "users" && method === "GET") {
            const id = parseId(segs[3]);
            sendData(req, res, 200, (await detailInTx(db, id)).users);
            return;
        }
        sendJson(req, res, 404, { success: false, message: "Restaurant endpoint not found" });
    } catch (err) {
        if (err instanceof AuthorizationError) {
            if (err.status === 401) sendJson(req, res, 401, { success: false, message: "Authentication required" });
            else if (err.code === "PASSWORD_CHANGE_REQUIRED") sendJson(req, res, 403, { success: false, code: "PASSWORD_CHANGE_REQUIRED" });
            else sendJson(req, res, 403, { success: false, message: "Super Admin access required" });
            return;
        }
        if (err instanceof BadRequestError) {
            sendJson(req, res, 400, { success: false, message: err.message });
            return;
        }
        if (err?.sqlState === "23000") {
            sendJson(req, res, 409, { success: false, message: "Administrator email or restaurant slug already exists" });
            return;
        }
        handleException(req, res, "restaurants.request.failed", err);
    }
}
