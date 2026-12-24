import crypto from "node:crypto";
import { AuthorizationError, parseForm, requireBusinessAccess } from "./auth.js";
import * as db from "./db.js";
import {
    RequestTooLargeError,
    readBody,
    rejectUnsafeMutationOrigin,
    sendJson,
    sendMethodNotAllowed,
    sendOptions
} from "./http-utils.js";
import { logError } from "./logger.js";
import { hashPassword } from "./password.js";

const TEMP_PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";

class BadRequestError extends Error {}

function validEmail(email) {
    return typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validateProvisionInput({
    restaurantName,
    restaurantEmail,
    restaurantPhone,
    address,
    currencyCode,
    adminName,
    adminEmail
}) {
    if (!restaurantName || !restaurantName.trim() || restaurantName.trim().length > 150) {
        throw new BadRequestError("Restaurant name is required (maximum 150 characters).");
    }
    if (!adminName || !adminName.trim() || adminName.trim().length > 120) {
        throw new BadRequestError("Administrator name is required (maximum 120 characters).");
    }
    if (!validEmail(adminEmail) || adminEmail.length > 190) {
        throw new BadRequestError("A valid administrator email is required.");
    }
    if (
        restaurantEmail &&
        restaurantEmail.trim() &&
        (!validEmail(restaurantEmail) || restaurantEmail.length > 190)
    ) {
        throw new BadRequestError("Restaurant email is invalid.");
    }
    if (restaurantPhone && restaurantPhone.length > 30) {
        throw new BadRequestError("Restaurant phone is too long.");
    }
    if (address && address.length > 6000) {
        throw new BadRequestError("Restaurant address is too long.");
    }
    if (!currencyCode || !/^[A-Za-z]{3}$/.test(currencyCode.trim())) {
        throw new BadRequestError("Currency must be a three-letter code such as INR.");
    }
}

function slugify(input) {
    let v = input
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/(^-|-$)/g, "");
    if (!v) v = "restaurant";
    return v.length > 150 ? v.slice(0, 150).replace(/-$/, "") : v;
}

function randomDigits(count) {
    let out = "";
    for (let i = 0; i < count; i += 1) {
        out += String(crypto.randomInt(10));
    }
    return out;
}

function generateTemporaryPassword() {
    let out = "";
    for (let i = 0; i < 20; i += 1) {
        out += TEMP_PASSWORD_ALPHABET[crypto.randomInt(TEMP_PASSWORD_ALPHABET.length)];
    }
    return out;
}

function nullable(val) {
    return !val || !val.trim() ? null : val.trim();
}

async function createRestaurant(input) {
    validateProvisionInput(input);
    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = hashPassword(temporaryPassword);
    const slug = `${slugify(input.restaurantName)}-${randomDigits(6)}`;

    const ids = await db.withTransaction(async (tx) => {
        const roles = await tx.query(
            "SELECT id FROM roles WHERE id=2 AND name='restaurant_admin'"
        );
        if (roles.length === 0) {
            throw new Error("Expected restaurant_admin role with id=2 was not found.");
        }

        const restaurantRes = await tx.exec(
            `INSERT INTO restaurants(name,slug,email,phone,address,tax_number,currency_code,status)
             VALUES(?,?,?,?,?,?,?,'active')`,
            [
                input.restaurantName.trim(),
                slug,
                nullable(input.restaurantEmail),
                nullable(input.restaurantPhone),
                nullable(input.address),
                nullable(input.taxNumber),
                input.currencyCode.trim().toUpperCase()
            ]
        );
        const restaurantId = restaurantRes.insertId;
        if (!restaurantId) throw new Error("Could not retrieve restaurant ID.");

        const userRes = await tx.exec(
            `INSERT INTO users(restaurant_id,role_id,full_name,email,phone,password_hash,must_change_password,status)
             VALUES(?,2,?,?,?,?,1,'active')`,
            [
                restaurantId,
                input.adminName.trim(),
                input.adminEmail.trim().toLowerCase(),
                nullable(input.adminPhone),
                passwordHash
            ]
        );
        const adminId = userRes.insertId;
        if (!adminId) throw new Error("Could not retrieve administrator ID.");

        await tx.exec(
            `INSERT INTO restaurant_settings(restaurant_id,timezone,tax_rate,service_charge_rate,invoice_prefix)
             VALUES(?,'Asia/Kolkata',0.0000,0.0000,'INV')`,
            [restaurantId]
        );
        return { restaurantId, adminId };
    });

    return {
        ...ids,
        slug,
        temporaryPassword
    };
}

async function listRestaurants() {
    const rows = await db.query(
        `SELECT r.id,r.name,r.slug,r.email,r.phone,r.status,r.created_at,
                (SELECT COUNT(*) FROM users u WHERE u.restaurant_id=r.id) AS user_count
         FROM restaurants r
         ORDER BY r.id DESC`
    );
    return {
        success: true,
        restaurants: rows.map((r) => ({
            id: Number(r.id),
            name: r.name ?? "",
            slug: r.slug ?? "",
            email: r.email ?? "",
            phone: r.phone ?? "",
            status: r.status ?? "",
            userCount: Number(r.user_count ?? 0),
            createdAt: r.created_at == null ? "null" : String(r.created_at)
        }))
    };
}

export async function handleRestaurants(req, res) {
    if (req.pathname !== "/api/restaurants") {
        sendJson(req, res, 404, {
            success: false,
            message: "Restaurant endpoint not found"
        });
        return;
    }
    const method = req.method.toUpperCase();
    if (method === "OPTIONS") {
        sendOptions(req, res, "GET, POST, OPTIONS");
        return;
    }
    if (method !== "GET" && method !== "POST") {
        sendMethodNotAllowed(req, res, "GET, POST, OPTIONS", {
            success: false,
            message: "Method not allowed"
        });
        return;
    }
    if (rejectUnsafeMutationOrigin(req, res)) return;

    try {
        await requireBusinessAccess(req, "super_admin", "platform.manage", false);
        if (method === "GET") {
            sendJson(req, res, 200, await listRestaurants());
            return;
        }
        const body = await readBody(req, 16384);
        let f;
        try {
            f = parseForm(body);
        } catch {
            sendJson(req, res, 400, { success: false, message: "Malformed form request" });
            return;
        }
        const adminEmail = (f.get("adminEmail") ?? "").trim().toLowerCase();
        const created = await createRestaurant({
            restaurantName: f.get("restaurantName") ?? "",
            restaurantEmail: f.get("restaurantEmail") ?? "",
            restaurantPhone: f.get("restaurantPhone") ?? "",
            address: f.get("address") ?? "",
            taxNumber: f.get("taxNumber") ?? "",
            currencyCode: f.get("currencyCode") ?? "INR",
            adminName: f.get("adminName") ?? "",
            adminEmail,
            adminPhone: f.get("adminPhone") ?? ""
        });
        sendJson(req, res, 201, {
            success: true,
            message: "Restaurant created successfully",
            restaurantId: created.restaurantId,
            adminId: created.adminId,
            slug: created.slug,
            adminEmail,
            temporaryPassword: created.temporaryPassword,
            showTemporaryPasswordOnce: true
        });
    } catch (err) {
        if (err instanceof AuthorizationError) {
            if (err.status === 401) {
                sendJson(req, res, 401, {
                    success: false,
                    message: "Authentication required"
                });
            } else if (err.code === "PASSWORD_CHANGE_REQUIRED") {
                sendJson(req, res, 403, {
                    success: false,
                    code: "PASSWORD_CHANGE_REQUIRED"
                });
            } else {
                sendJson(req, res, 403, {
                    success: false,
                    message: "Super Admin access required"
                });
            }
            return;
        }
        if (err instanceof RequestTooLargeError) {
            sendJson(req, res, 413, { success: false, message: "Request too large" });
            return;
        }
        if (err instanceof BadRequestError) {
            sendJson(req, res, 400, { success: false, message: err.message });
            return;
        }
        if (err.sqlState === "23000") {
            sendJson(req, res, 409, {
                success: false,
                message: "Administrator email or restaurant slug already exists"
            });
            return;
        }
        logError(req, "restaurants.request.failed", err);
        sendJson(req, res, 500, {
            success: false,
            message: "Unable to process restaurant request"
        });
    }
}
