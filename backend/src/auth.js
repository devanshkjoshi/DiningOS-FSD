import crypto from "node:crypto";
import { logAudit } from "./audit.js";
import { currentConfig } from "./config.js";
import * as db from "./db.js";
import { getEmailProvider } from "./delivery-providers.js";
import {
    AuthorizationError,
    NotFoundError,
    RequestTooLargeError,
    SecurityError,
    ServiceUnavailableError
} from "./errors.js";
import {
    clientIp,
    handleException,
    headerFirst,
    readBody,
    readJsonObject,
    rejectUnsafeMutationOrigin,
    sendJson,
    sendMethodNotAllowed,
    sendOk,
    sendOptions
} from "./http-utils.js";
import { logError } from "./logger.js";
import { hashPassword, verifyPassword } from "./password.js";
import { LoginRateLimiter } from "./rate-limiter.js";
import { requiredString } from "./validation.js";

const DEFAULT_SESSION_MINUTES = 1440;
let loginRateLimiter = null;
const recoveryRateLimiter = new LoginRateLimiter(5, 15, 15, 60);

function getLoginRateLimiter() {
    if (!loginRateLimiter) {
        const cfg = currentConfig();
        loginRateLimiter = new LoginRateLimiter(
            cfg.loginMaxFailures,
            cfg.loginWindowMinutes,
            cfg.loginLockMinutes,
            cfg.loginMaxLockMinutes
        );
    }
    return loginRateLimiter;
}

export function resetAuthRateLimiter() {
    loginRateLimiter = null;
}

export function generateToken() {
    return crypto.randomBytes(32).toString("base64url");
}

export function sha256(value) {
    return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

export function parseForm(body) {
    const values = new Map();
    if (!body || !body.trim()) return values;
    for (const pair of body.split("&")) {
        const eqIdx = pair.indexOf("=");
        const rawKey = eqIdx < 0 ? pair : pair.slice(0, eqIdx);
        const rawVal = eqIdx < 0 ? "" : pair.slice(eqIdx + 1);
        values.set(
            decodeURIComponent(rawKey.replace(/\+/g, " ")),
            decodeURIComponent(rawVal.replace(/\+/g, " "))
        );
    }
    return values;
}

export function cookieToken(req) {
    const rawCookie = headerFirst(req, "cookie");
    if (!rawCookie) return null;
    const headers = Array.isArray(req.headers?.cookie) ? req.headers.cookie : [rawCookie];
    for (const header of headers) {
        for (const item of header.split(";")) {
            const trimmed = item.trim();
            const eqIdx = trimmed.indexOf("=");
            if (eqIdx > 0 && trimmed.slice(0, eqIdx) === "DININGOS_SESSION") {
                return trimmed.slice(eqIdx + 1);
            }
        }
    }
    return null;
}

async function resolveInitialBranch(executor, restaurantId, assignedBranchId) {
    if (restaurantId === null || restaurantId === undefined) return null;
    if (assignedBranchId !== null && assignedBranchId !== undefined) {
        const rows = await executor.query(
            "SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1",
            [assignedBranchId, restaurantId]
        );
        return rows.length > 0 ? Number(rows[0].id) : null;
    }
    const rows = await executor.query(
        "SELECT id FROM branches WHERE restaurant_id=? AND is_active=1 ORDER BY is_default DESC, id ASC LIMIT 1",
        [restaurantId]
    );
    return rows.length > 0 ? Number(rows[0].id) : null;
}

async function resolveSessionDurationMinutes() {
    try {
        const rows = await db.query(
            "SELECT settings_json FROM platform_settings WHERE setting_group='system'"
        );
        if (rows.length > 0 && rows[0].settings_json) {
            const parsed = JSON.parse(rows[0].settings_json);
            const raw = parsed?.sessionDurationMinutes ?? parsed?.superAdminSessionMinutes;
            if (typeof raw === "number") {
                const val = Math.trunc(raw);
                if (val >= 15 && val <= 43200) return val;
            }
        }
    } catch {
        // Fallback to default
    }
    return DEFAULT_SESSION_MINUTES;
}

export async function login(email, password, address) {
    const normalizedEmail = email.trim().toLowerCase();
    const limiter = getLoginRateLimiter();
    if (limiter.isBlocked(normalizedEmail, address)) return null;

    const rows = await db.query(
        `SELECT u.id, u.restaurant_id, u.branch_id, u.password_hash, u.status,
                r.status AS restaurant_status
         FROM users u
         LEFT JOIN restaurants r ON r.id = u.restaurant_id
         WHERE u.email = ? LIMIT 1`,
        [normalizedEmail]
    );
    if (rows.length === 0) {
        limiter.recordFailure(normalizedEmail, address);
        await logAudit(db, null, null, null, "auth.login_failed", "user", null, "Unknown email login attempt", address);
        return null;
    }

    const row = rows[0];
    const userId = Number(row.id);
    const restaurantId = row.restaurant_id ?? null;
    const assignedBranchId = row.branch_id ?? null;

    if (row.status !== "active" || (restaurantId !== null && row.restaurant_status !== "active")) {
        limiter.recordFailure(normalizedEmail, address);
        await logAudit(
            db,
            restaurantId,
            assignedBranchId,
            userId,
            "auth.login_blocked",
            "user",
            userId,
            "Inactive user or suspended restaurant",
            address
        );
        return null;
    }

    let passwordMatches = false;
    try {
        passwordMatches = verifyPassword(password, row.password_hash);
    } catch {
        passwordMatches = false;
    }
    if (!passwordMatches) {
        limiter.recordFailure(normalizedEmail, address);
        await logAudit(db, restaurantId, assignedBranchId, userId, "auth.login_failed", "user", userId, "Invalid credentials", address);
        return null;
    }

    const activeBranchId = await resolveInitialBranch(db, restaurantId, assignedBranchId);
    if (assignedBranchId !== null && activeBranchId === null) {
        limiter.recordFailure(normalizedEmail, address);
        await logAudit(
            db,
            restaurantId,
            assignedBranchId,
            userId,
            "auth.login_blocked",
            "user",
            userId,
            "Assigned branch is inactive",
            address
        );
        return null;
    }

    const sessionMinutes = await resolveSessionDurationMinutes();
    const token = generateToken();
    const expiresAt = new Date(Date.now() + sessionMinutes * 60_000);

    await db.withTransaction(async (tx) => {
        await tx.exec("UPDATE users SET last_login_at=NOW() WHERE id=?", [userId]);
        await tx.exec(
            "INSERT INTO user_sessions(user_id,active_branch_id,token_hash,expires_at) VALUES(?,?,?,?)",
            [userId, activeBranchId, sha256(token), expiresAt]
        );
        await logAudit(tx, restaurantId, activeBranchId, userId, "auth.login_success", "user", userId, "User signed in", address);
    });

    limiter.recordSuccess(normalizedEmail, address);
    return token;
}

export async function authenticate(token) {
    if (!token || !token.trim()) return null;
    const tokenHash = sha256(token);
    const rows = await db.query(
        `SELECT u.id, u.restaurant_id, u.branch_id, s.active_branch_id,
                u.full_name, u.email, r.name AS role_name, u.must_change_password,
                rest.status AS restaurant_status
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         JOIN roles r ON r.id = u.role_id
         LEFT JOIN restaurants rest ON rest.id = u.restaurant_id
         WHERE s.token_hash = ? AND s.expires_at > NOW() AND u.status = 'active'
         LIMIT 1`,
        [tokenHash]
    );
    if (rows.length === 0) return null;
    const rs = rows[0];
    const restaurantId = rs.restaurant_id ?? null;
    if (restaurantId !== null && rs.restaurant_status !== "active") return null;

    const assignedBranchId = rs.branch_id ?? null;
    let activeBranchId = rs.active_branch_id ?? null;
    if (assignedBranchId !== null) {
        activeBranchId = await resolveInitialBranch(db, restaurantId, assignedBranchId);
        if (activeBranchId === null) return null;
    } else if (activeBranchId === null && restaurantId !== null) {
        activeBranchId = await resolveInitialBranch(db, restaurantId, null);
    }

    await db.exec(
        `UPDATE user_sessions SET last_seen_at=NOW()
         WHERE token_hash=? AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL 1 MINUTE)`,
        [tokenHash]
    );

    return {
        id: Number(rs.id),
        restaurantId,
        assignedBranchId,
        activeBranchId,
        name: rs.full_name,
        email: rs.email,
        role: rs.role_name,
        mustChangePassword: Boolean(rs.must_change_password)
    };
}

export async function switchBranch(user, token, branchId) {
    const rid = restaurantId(user);
    if (user.assignedBranchId !== null && user.assignedBranchId !== branchId) {
        throw new AuthorizationError(403, "BRANCH_FORBIDDEN", "Staff account is restricted to its assigned branch.");
    }
    const rows = await db.query(
        "SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1",
        [branchId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Active branch not found.");
    await db.exec(
        "UPDATE user_sessions SET active_branch_id=? WHERE token_hash=? AND user_id=?",
        [branchId, sha256(token), user.id]
    );
}

export async function permissions(userId) {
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

export async function requireBusinessAccess(req, requiredRole, requiredPermission, requireRestaurant) {
    return requireAccess(
        req,
        requiredRole ? new Set([requiredRole]) : null,
        requiredPermission,
        requireRestaurant
    );
}

export async function requireAccess(req, allowedRoles, requiredPermission, requireRestaurant) {
    const user = await requireSession(req);
    if (user.mustChangePassword) {
        throw new AuthorizationError(403, "PASSWORD_CHANGE_REQUIRED", "Password change required");
    }
    const roleSet = allowedRoles
        ? (allowedRoles instanceof Set ? allowedRoles : new Set(allowedRoles))
        : null;
    if (roleSet && !roleSet.has(user.role)) {
        throw new AuthorizationError(403, "ROLE_REQUIRED", "Required role access is not available");
    }
    if (requireRestaurant && user.restaurantId === null) {
        throw new AuthorizationError(403, "RESTAURANT_REQUIRED", "Restaurant access required");
    }
    if (requiredPermission && !(await hasPermission(user.id, requiredPermission))) {
        throw new AuthorizationError(403, "PERMISSION_REQUIRED", "Required permission is not available");
    }
    return user;
}

export function restaurantId(user) {
    if (user.restaurantId === null || user.restaurantId === undefined) {
        throw new AuthorizationError(403, "RESTAURANT_REQUIRED", "Restaurant access required");
    }
    return user.restaurantId;
}

export function scopedBranchId(user) {
    return user.assignedBranchId !== null ? user.assignedBranchId : user.activeBranchId;
}

export function activeBranchId(user) {
    const branchId = scopedBranchId(user);
    if (branchId === null || branchId === undefined) {
        throw new AuthorizationError(403, "BRANCH_REQUIRED", "Active restaurant branch is required");
    }
    return branchId;
}

export function ensureBranchAccess(user, recordBranchId) {
    const allowed = activeBranchId(user);
    if (allowed !== (recordBranchId ?? null)) {
        throw new AuthorizationError(403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
    }
}

export async function changePassword(userId, currentToken, currentPassword, nextPassword, ip) {
    if (!nextPassword || nextPassword.length < 12) {
        throw new Error("New password must contain at least 12 characters.");
    }
    await db.withTransaction(async (tx) => {
        const rows = await tx.query(
            "SELECT restaurant_id, password_hash FROM users WHERE id=? AND status='active' FOR UPDATE",
            [userId]
        );
        if (rows.length === 0) throw new SecurityError("User account not found.");
        if (!verifyPassword(currentPassword, rows[0].password_hash)) {
            throw new SecurityError("Current password is incorrect.");
        }
        await tx.exec("UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?", [
            hashPassword(nextPassword),
            userId
        ]);
        if (currentToken && currentToken.trim()) {
            await tx.exec("DELETE FROM user_sessions WHERE user_id=? AND token_hash<>?", [
                userId,
                sha256(currentToken)
            ]);
        }
        await logAudit(
            tx,
            rows[0].restaurant_id ?? null,
            null,
            userId,
            "auth.password_changed",
            "user",
            userId,
            "Password changed and other sessions revoked",
            ip
        );
    });
}

async function requestPasswordReset(email, ip) {
    const normalized = String(email || "").trim().toLowerCase();
    if (!normalized || normalized.length > 190 || !normalized.includes("@")) {
        throw new Error("A valid email address is required.");
    }
    const rateKey = `forgot:${normalized}`;
    if (recoveryRateLimiter.isBlocked(rateKey, ip)) {
        throw new AuthorizationError(429, "RATE_LIMITED", "Too many password reset requests. Please try again later.");
    }
    recoveryRateLimiter.recordFailure(rateKey, ip);

    const cfg = currentConfig();
    const emailProvider = getEmailProvider();
    const emailConfigured = emailProvider.isConfigured();
    const devEcho = cfg.devResetTokenEcho;
    if (!emailConfigured && !devEcho) {
        throw new ServiceUnavailableError(
            "EMAIL_PROVIDER_UNCONFIGURED",
            "Password recovery email delivery is not configured on this server. Contact your administrator."
        );
    }

    const rows = await db.query(
        `SELECT u.id, u.restaurant_id
         FROM users u
         LEFT JOIN restaurants r ON r.id = u.restaurant_id
         WHERE u.email=? AND u.status='active' AND (u.restaurant_id IS NULL OR r.status='active')
         LIMIT 1`,
        [normalized]
    );
    if (rows.length === 0) return { emailConfigured };

    const userId = Number(rows[0].id);
    const restId = rows[0].restaurant_id ?? null;
    const token = generateToken();
    const expiresAt = new Date(Date.now() + cfg.resetTokenMinutes * 60_000);

    await db.withTransaction(async (tx) => {
        await tx.exec("UPDATE password_reset_tokens SET used_at=NOW() WHERE user_id=? AND used_at IS NULL", [userId]);
        await tx.exec("INSERT INTO password_reset_tokens(user_id, token_hash, expires_at) VALUES(?,?,?)", [
            userId,
            sha256(token),
            expiresAt
        ]);
        await logAudit(tx, restId, null, userId, "auth.password_reset_requested", "user", userId, "Password reset token issued", ip);
    });

    if (emailConfigured) {
        const base = cfg.publicAppUrl;
        const resetLink = `${base || ""}/forgot-password.html?token=${encodeURIComponent(token)}`;
        await emailProvider.sendPasswordReset(normalized, resetLink, cfg.resetTokenMinutes);
    }

    const out = { emailConfigured };
    if (devEcho) out.devResetToken = token;
    return out;
}

async function confirmPasswordReset(token, newPassword, ip) {
    if (recoveryRateLimiter.isBlocked("reset", ip)) {
        throw new AuthorizationError(429, "RATE_LIMITED", "Too many password reset attempts. Please try again later.");
    }
    if (!token || !token.trim()) {
        recoveryRateLimiter.recordFailure("reset", ip);
        throw new Error("Reset token is required.");
    }
    if (!newPassword || newPassword.length < 12) {
        throw new Error("New password must contain at least 12 characters.");
    }
    const tokenHash = sha256(token.trim());
    await db.withTransaction(async (tx) => {
        const rows = await tx.query(
            `SELECT t.id, t.user_id, u.restaurant_id
             FROM password_reset_tokens t
             JOIN users u ON u.id = t.user_id
             LEFT JOIN restaurants r ON r.id = u.restaurant_id
             WHERE t.token_hash=? AND t.used_at IS NULL AND t.expires_at > NOW()
               AND u.status='active' AND (u.restaurant_id IS NULL OR r.status='active')
             FOR UPDATE`,
            [tokenHash]
        );
        if (rows.length === 0) {
            recoveryRateLimiter.recordFailure("reset", ip);
            throw new SecurityError("Reset token is invalid or expired.");
        }
        const userId = Number(rows[0].user_id);
        const restId = rows[0].restaurant_id ?? null;
        await tx.exec("UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?", [
            hashPassword(newPassword),
            userId
        ]);
        await tx.exec("UPDATE password_reset_tokens SET used_at=NOW() WHERE user_id=? AND used_at IS NULL", [userId]);
        await tx.exec("DELETE FROM user_sessions WHERE user_id=?", [userId]);
        await logAudit(tx, restId, null, userId, "auth.password_reset_completed", "user", userId, "Password reset completed", ip);
        recoveryRateLimiter.recordSuccess("reset", ip);
    });
}

async function logout(token, ip) {
    if (!token || !token.trim()) return;
    const hash = sha256(token);
    const rows = await db.query(
        "SELECT s.user_id, u.restaurant_id FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?",
        [hash]
    );
    await db.exec("DELETE FROM user_sessions WHERE token_hash=?", [hash]);
    if (rows.length > 0) {
        await logAudit(db, rows[0].restaurant_id ?? null, null, Number(rows[0].user_id), "auth.logout", "user", Number(rows[0].user_id), "User signed out", ip);
    }
}

async function logoutAll(userId, restId, ip) {
    await db.exec("DELETE FROM user_sessions WHERE user_id=?", [userId]);
    await logAudit(db, restId ?? null, null, userId, "auth.logout_all", "user", userId, "All sessions revoked", ip);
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
        sendMethodNotAllowed(req, res, methods, { success: false, message: "Method not allowed" });
        return false;
    }
    return !rejectUnsafeMutationOrigin(req, res);
}

export async function handleAuthLogin(req, res) {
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
            sendJson(req, res, 400, { success: false, message: "Email and password are required" });
            return;
        }
        const token = await login(email, password, clientIp(req));
        if (!token) {
            sendJson(req, res, 401, { success: false, message: "Invalid email or password" });
            return;
        }
        sendJson(req, res, 200, { success: true, message: "Login successful" }, { "Set-Cookie": sessionCookie(token, 86400) });
    } catch (err) {
        if (err instanceof RequestTooLargeError) {
            sendJson(req, res, 413, { success: false, message: "Request too large" });
            return;
        }
        logError(req, "auth.login.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to complete login" });
    }
}

export async function handleAuthMe(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/me", "GET")) return;
    try {
        const user = await requireSession(req);
        const perms = await permissions(user.id);
        sendJson(req, res, 200, {
            success: true,
            authenticated: true,
            user: {
                id: user.id,
                restaurantId: user.restaurantId,
                branchId: user.activeBranchId,
                assignedBranchId: user.assignedBranchId,
                name: user.name,
                email: user.email,
                role: user.role,
                mustChangePassword: user.mustChangePassword,
                permissions: perms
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

export async function handleAuthChangePassword(req, res) {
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
        const current = fields.get("currentPassword") ?? "";
        const next = fields.get("newPassword") ?? "";
        if (!current || next.length < 12) {
            sendJson(req, res, 400, {
                success: false,
                message: "Current password is required and new password must contain at least 12 characters"
            });
            return;
        }
        await changePassword(user.id, cookieToken(req), current, next, clientIp(req));
        sendJson(req, res, 200, { success: true, message: "Password changed successfully" });
    } catch (err) {
        if (err instanceof AuthorizationError) {
            sendJson(req, res, err.status, { success: false, message: "Authentication required" });
            return;
        }
        if (err instanceof RequestTooLargeError) {
            sendJson(req, res, 413, { success: false, message: "Request too large" });
            return;
        }
        if (err instanceof SecurityError || err.message?.includes("at least 12")) {
            sendJson(req, res, 400, { success: false, message: err.message });
            return;
        }
        logError(req, "auth.password_change.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to change password" });
    }
}

export async function handleAuthLogout(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/logout", "POST")) return;
    try {
        await logout(cookieToken(req), clientIp(req));
        sendJson(req, res, 200, { success: true, message: "Logged out" }, { "Set-Cookie": sessionCookie("", 0) });
    } catch (err) {
        logError(req, "auth.logout.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to log out" });
    }
}

export async function handleAuthLogoutAll(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/logout-all", "POST")) return;
    try {
        const user = await requireSession(req);
        await logoutAll(user.id, user.restaurantId, clientIp(req));
        sendJson(req, res, 200, { success: true, message: "Logged out from all devices" }, { "Set-Cookie": sessionCookie("", 0) });
    } catch (err) {
        if (err instanceof AuthorizationError) {
            sendJson(req, res, err.status, { success: false, message: "Authentication required" });
            return;
        }
        logError(req, "auth.logout_all.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to log out from all devices" });
    }
}

export async function handleAuthForgotPassword(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/forgot-password", "POST")) return;
    try {
        const ct = headerFirst(req, "content-type");
        let email;
        if (ct && ct.toLowerCase().startsWith("application/json")) {
            const body = await readJsonObject(req);
            email = requiredString(body, "email", 190);
        } else {
            const body = await readBody(req, 8192);
            email = (parseForm(body).get("email") ?? "").trim();
        }
        const data = await requestPasswordReset(email, clientIp(req));
        sendOk(req, res, 200, {
            success: true,
            message: data.emailConfigured
                ? "If an active account matches that email, password reset instructions have been sent."
                : "If an active account matches that email, a development reset token has been generated.",
            data
        });
    } catch (err) {
        handleException(req, res, "auth.forgot_password.failed", err);
    }
}

export async function handleAuthResetPassword(req, res) {
    if (!beginAuthRoute(req, res, "/api/auth/reset-password", "POST")) return;
    try {
        const body = await readJsonObject(req);
        const token = requiredString(body, "token", 256);
        const pw = requiredString(body, "newPassword", 200);
        await confirmPasswordReset(token, pw, clientIp(req));
        sendJson(req, res, 200, { success: true, message: "Password reset successfully. Please sign in." });
    } catch (err) {
        handleException(req, res, "auth.reset_password.failed", err);
    }
}
