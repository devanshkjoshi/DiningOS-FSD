import crypto from "node:crypto";
import { currentConfig } from "./config.js";
import * as db from "./db.js";
import {
    RequestTooLargeError,
    headerFirst,
    readBody,
    rejectUnsafeMutationOrigin,
    sendJson,
    sendMethodNotAllowed,
    sendOptions
} from "./http-utils.js";
import { logError } from "./logger.js";
import { hashPassword, verifyPassword } from "./password.js";
import { LoginRateLimiter } from "./rate-limiter.js";

const SESSION_DAYS = 1;
let rateLimiter = null;

function getRateLimiter() {
    if (!rateLimiter) {
        const cfg = currentConfig();
        rateLimiter = new LoginRateLimiter(
            cfg.loginMaxFailures,
            cfg.loginWindowMinutes,
            cfg.loginLockMinutes,
            cfg.loginMaxLockMinutes
        );
    }
    return rateLimiter;
}

export function resetAuthRateLimiter() {
    rateLimiter = null;
}

export class AuthorizationError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = "AuthorizationException";
        this.status = status;
        this.code = code;
    }
}

export function parseForm(body) {
    const values = new Map();
    if (!body || !body.trim()) return values;
    for (const pair of body.split("&")) {
        const eqIdx = pair.indexOf("=");
        const rawKey = eqIdx < 0 ? pair : pair.slice(0, eqIdx);
        const rawVal = eqIdx < 0 ? "" : pair.slice(eqIdx + 1);
        const key = decodeURIComponent(rawKey.replace(/\+/g, " "));
        const val = decodeURIComponent(rawVal.replace(/\+/g, " "));
        values.set(key, val);
    }
    return values;
}

export function sha256Hex(value) {
    return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function cookieToken(req) {
    const rawCookie = headerFirst(req, "cookie");
    if (!rawCookie) return null;
    const headers = Array.isArray(req.headers?.cookie) ? req.headers.cookie : [rawCookie];
    for (const header of headers) {
        for (const item of header.split(";")) {
            const trimmed = item.trim();
            const eqIdx = trimmed.indexOf("=");
            if (eqIdx < 0) continue;
            if (trimmed.slice(0, eqIdx) === "DININGOS_SESSION") {
                return trimmed.slice(eqIdx + 1);
            }
        }
    }
    return null;
}

export async function loginUser(email, password, address) {
    const normalizedEmail = email.trim().toLowerCase();
    const limiter = getRateLimiter();
    if (limiter.isBlocked(normalizedEmail, address)) return null;

    const rows = await db.query(
        "SELECT u.id,u.password_hash,u.status FROM users u WHERE u.email=? LIMIT 1",
        [normalizedEmail]
    );
    if (rows.length === 0 || rows[0].status !== "active") {
        limiter.recordFailure(normalizedEmail, address);
        return null;
    }

    let passwordMatches = false;
    try {
        passwordMatches = verifyPassword(password, rows[0].password_hash);
    } catch {
        passwordMatches = false;
    }
    if (!passwordMatches) {
        limiter.recordFailure(normalizedEmail, address);
        return null;
    }

    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    const userId = rows[0].id;

    await db.withTransaction(async (tx) => {
        await tx.exec("UPDATE users SET last_login_at=NOW() WHERE id=?", [userId]);
        await tx.exec(
            "INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES(?,?,?)",
            [userId, sha256Hex(token), expiresAt]
        );
    });

    limiter.recordSuccess(normalizedEmail, address);
    return token;
}

export async function authenticate(token) {
    if (!token || !token.trim()) return null;
    const tokenHash = sha256Hex(token);
    const rows = await db.query(
        `SELECT u.id,u.restaurant_id,u.full_name,u.email,r.name AS role_name,
                u.must_change_password
         FROM user_sessions s
         JOIN users u ON u.id=s.user_id
         JOIN roles r ON r.id=u.role_id
         WHERE s.token_hash=? AND s.expires_at>NOW() AND u.status='active'
         LIMIT 1`,
        [tokenHash]
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    await db.exec(
        `UPDATE user_sessions SET last_seen_at=NOW()
         WHERE token_hash=? AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL 1 MINUTE)`,
        [tokenHash]
    );
    return {
        id: Number(row.id),
        restaurantId: row.restaurant_id === null || row.restaurant_id === undefined
            ? null
            : Number(row.restaurant_id),
        name: row.full_name,
        email: row.email,
        role: row.role_name,
        mustChangePassword: Boolean(row.must_change_password)
    };
}

export async function changeUserPassword(userId, currentPassword, newPassword) {
    if (typeof newPassword !== "string" || newPassword.length < 12) {
        throw new Error("New password must contain at least 12 characters.");
    }
    await db.withTransaction(async (tx) => {
        const rows = await tx.query(
            "SELECT password_hash FROM users WHERE id=? AND status='active' FOR UPDATE",
            [userId]
        );
        if (rows.length === 0) {
            const err = new Error("User account not found.");
            err.isSecurity = true;
            throw err;
        }
        if (!verifyPassword(currentPassword, rows[0].password_hash)) {
            const err = new Error("Current password is incorrect.");
            err.isSecurity = true;
            throw err;
        }
        await tx.exec(
            "UPDATE users SET password_hash=?,must_change_password=0 WHERE id=?",
            [hashPassword(newPassword), userId]
        );
    });
}

export async function logoutToken(token) {
    if (!token || !token.trim()) return;
    await db.exec("DELETE FROM user_sessions WHERE token_hash=?", [sha256Hex(token)]);
}

export async function getUserPermissions(userId) {
    const rows = await db.query(
        `SELECT p.permission_key
         FROM users u
         JOIN role_permissions rp ON rp.role_id=u.role_id
         JOIN permissions p ON p.id=rp.permission_id
         WHERE u.id=?
         ORDER BY p.permission_key`,
        [userId]
    );
    return rows.map((r) => r.permission_key);
}

export async function hasPermission(userId, permission) {
    const rows = await db.query(
        `SELECT 1
         FROM users u
         JOIN role_permissions rp ON rp.role_id=u.role_id
         JOIN permissions p ON p.id=rp.permission_id
         WHERE u.id=? AND u.status='active' AND p.permission_key=?
         LIMIT 1`,
        [userId, permission]
    );
    return rows.length > 0;
}

export async function requireSession(req) {
    const user = await authenticate(cookieToken(req));
    if (!user) {
        throw new AuthorizationError(401, "AUTHENTICATION_REQUIRED", "Authentication required");
    }
    return user;
}

export async function requireBusinessAccess(
    req,
    requiredRole,
    requiredPermission,
    requireRestaurant
) {
    const user = await requireSession(req);
    if (user.mustChangePassword) {
        throw new AuthorizationError(403, "PASSWORD_CHANGE_REQUIRED", "Password change required");
    }
    if (user.role !== requiredRole) {
        throw new AuthorizationError(403, "ROLE_REQUIRED", "Required role access is not available");
    }
    if (requireRestaurant && user.restaurantId === null) {
        throw new AuthorizationError(403, "RESTAURANT_REQUIRED", "Restaurant access required");
    }
    if (requiredPermission && !(await hasPermission(user.id, requiredPermission))) {
        throw new AuthorizationError(
            403,
            "PERMISSION_REQUIRED",
            "Required permission is not available"
        );
    }
    return user;
}

export function requireRestaurantId(user) {
    if (user.restaurantId === null || user.restaurantId === undefined) {
        throw new AuthorizationError(403, "RESTAURANT_REQUIRED", "Restaurant access required");
    }
    return user.restaurantId;
}

function sessionCookie(token, maxAge) {
    const cfg = currentConfig();
    return (
        `DININGOS_SESSION=${token}; HttpOnly; SameSite=${cfg.sameSite}; Path=/; Max-Age=${maxAge}` +
        (cfg.secureCookie ? "; Secure" : "")
    );
}

function beginAuthRoute(req, res, expectedPath, allowedMethod) {
    if (req.pathname !== expectedPath) {
        sendJson(req, res, 404, { success: false, message: "Endpoint not found" });
        return false;
    }
    const methods = `${allowedMethod}, OPTIONS`;
    if (req.method.toUpperCase() === "OPTIONS") {
        sendOptions(req, res, methods);
        return false;
    }
    if (req.method.toUpperCase() !== allowedMethod) {
        sendMethodNotAllowed(req, res, methods, {
            success: false,
            message: "Method not allowed"
        });
        return false;
    }
    return !rejectUnsafeMutationOrigin(req, res);
}

export async function handleLogin(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/login", "POST")) return;
    try {
        const body = await readBody(req, 8192);
        let fields;
        try {
            fields = parseForm(body);
        } catch {
            sendJson(req, res, 400, { success: false, message: "Malformed form request" });
            return;
        }
        const email = (fields.get("email") ?? "").trim();
        const password = fields.get("password") ?? "";
        if (!email || !password || email.length > 190) {
            sendJson(req, res, 400, {
                success: false,
                message: "Email and password are required"
            });
            return;
        }

        const address = req.socket?.remoteAddress || "unknown";
        const token = await loginUser(email, password, address);
        if (!token) {
            sendJson(req, res, 401, {
                success: false,
                message: "Invalid email or password"
            });
            return;
        }
        sendJson(
            req,
            res,
            200,
            { success: true, message: "Login successful" },
            { "Set-Cookie": sessionCookie(token, 86400) }
        );
    } catch (err) {
        if (err instanceof RequestTooLargeError) {
            sendJson(req, res, 413, { success: false, message: "Request too large" });
            return;
        }
        logError(req, "auth.login.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to complete login" });
    }
}

export async function handleMe(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/me", "GET")) return;
    try {
        const user = await requireSession(req);
        const permissions = await getUserPermissions(user.id);
        sendJson(req, res, 200, {
            success: true,
            authenticated: true,
            user: {
                id: user.id,
                restaurantId: user.restaurantId,
                name: user.name,
                email: user.email,
                role: user.role,
                mustChangePassword: user.mustChangePassword,
                permissions
            }
        });
    } catch (err) {
        if (err instanceof AuthorizationError) {
            sendJson(req, res, err.status, { success: false, authenticated: false });
            return;
        }
        logError(req, "auth.session_check.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to verify session" });
    }
}

export async function handleChangePassword(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/change-password", "POST")) return;
    try {
        const user = await requireSession(req);
        const body = await readBody(req, 8192);
        let fields;
        try {
            fields = parseForm(body);
        } catch {
            sendJson(req, res, 400, { success: false, message: "Malformed form request" });
            return;
        }
        const currentPassword = fields.get("currentPassword") ?? "";
        const newPassword = fields.get("newPassword") ?? "";
        if (!currentPassword || newPassword.length < 12) {
            sendJson(req, res, 400, {
                success: false,
                message:
                    "Current password is required and new password must contain at least 12 characters"
            });
            return;
        }
        await changeUserPassword(user.id, currentPassword, newPassword);
        sendJson(req, res, 200, {
            success: true,
            message: "Password changed successfully"
        });
    } catch (err) {
        if (err instanceof AuthorizationError) {
            sendJson(req, res, err.status, {
                success: false,
                message: "Authentication required"
            });
            return;
        }
        if (err instanceof RequestTooLargeError) {
            sendJson(req, res, 413, { success: false, message: "Request too large" });
            return;
        }
        if (err.isSecurity || err.message?.includes("at least 12")) {
            sendJson(req, res, 400, { success: false, message: err.message });
            return;
        }
        logError(req, "auth.password_change.failed", err);
        sendJson(req, res, 500, {
            success: false,
            message: "Unable to change password"
        });
    }
}

export async function handleLogout(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/logout", "POST")) return;
    try {
        await logoutToken(cookieToken(req));
        sendJson(
            req,
            res,
            200,
            { success: true, message: "Logged out" },
            { "Set-Cookie": sessionCookie("", 0) }
        );
    } catch (err) {
        logError(req, "auth.logout.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to log out" });
    }
}
