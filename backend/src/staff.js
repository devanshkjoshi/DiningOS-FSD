import crypto from "node:crypto";
import { logAudit } from "./audit.js";
import { requireAccess, restaurantId } from "./auth.js";
import * as db from "./db.js";
import { BadRequestError, ConflictError, NotFoundError, SecurityError } from "./errors.js";
import {
    clientIp,
    handleException,
    parseId,
    preflightOrRejectOrigin,
    readJsonObject,
    sendData,
    sendError,
    sendMessage,
    sendOk
} from "./http-utils.js";
import { hashPassword } from "./password.js";
import { allowedQuery, booleanOrDefault, optionalPositiveId, optionalQuery, optionalString, requiredString } from "./validation.js";

const ALLOWED_STAFF_ROLES = new Set(["restaurant_admin", "cashier", "kitchen_staff", "waiter"]);
const TEMP_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";

function generateTempPassword() {
    let out = "";
    for (let i = 0; i < 16; i += 1) out += TEMP_ALPHABET[crypto.randomInt(TEMP_ALPHABET.length)];
    return out;
}

function mapUser(r) {
    const status = r.status;
    return {
        id: Number(r.id),
        fullName: r.full_name,
        name: r.full_name,
        email: r.email,
        phone: r.phone ?? null,
        role: r.role_name,
        branchId: r.branch_id ?? null,
        branchName: r.branch_name ?? null,
        status,
        active: status === "active",
        mustChangePassword: Boolean(r.must_change_password),
        lastLoginAt: r.last_login_at != null ? String(r.last_login_at) : null,
        createdAt: r.created_at != null ? String(r.created_at) : null
    };
}

async function getStaffById(executor, rid, staffId) {
    const rows = await executor.query(
        `SELECT u.id, u.full_name, u.email, u.phone, u.status, u.must_change_password,
                u.last_login_at, u.created_at, u.branch_id, r.name AS role_name,
                b.name AS branch_name
         FROM users u
         JOIN roles r ON r.id = u.role_id
         LEFT JOIN branches b ON b.id = u.branch_id
         WHERE u.id=? AND u.restaurant_id=?`,
        [staffId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Staff member not found.");
    return mapUser(rows[0]);
}

async function enforceUserPlanLimit(tx, rid) {
    const rows = await tx.query(
        `SELECT p.max_users,
                (SELECT COUNT(*) FROM users u WHERE u.restaurant_id=? AND u.status='active') AS current_count
         FROM restaurant_subscriptions rs
         JOIN subscription_plans p ON p.id = rs.plan_id
         WHERE rs.restaurant_id=? AND rs.status IN ('trial','active')
         ORDER BY rs.id DESC LIMIT 1`,
        [rid, rid]
    );
    if (rows.length > 0) {
        const max = Number(rows[0].max_users);
        const current = Number(rows[0].current_count);
        if (max > 0 && current >= max) {
            throw new ConflictError(`Current subscription plan allows at most ${max} active users.`);
        }
    }
}

async function verifyBranch(tx, rid, branchId) {
    const rows = await tx.query(
        "SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1",
        [branchId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Branch not found.");
}

async function findRoleId(tx, roleName) {
    const rows = await tx.query("SELECT id FROM roles WHERE name=?", [roleName]);
    if (rows.length === 0) throw new Error(`Role missing: ${roleName}`);
    return Number(rows[0].id);
}

export async function handleStaff(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "staff.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/staff" && method === "GET") {
            const search = optionalQuery(req.searchParams, "search");
            const role = allowedQuery(req.searchParams, "role", ALLOWED_STAFF_ROLES);
            const status = allowedQuery(req.searchParams, "status", new Set(["active", "inactive", "locked"]));
            let sql = `SELECT u.id, u.full_name, u.email, u.phone, u.status, u.must_change_password,
                              u.last_login_at, u.created_at, u.branch_id, r.name AS role_name,
                              b.name AS branch_name
                       FROM users u
                       JOIN roles r ON r.id = u.role_id
                       LEFT JOIN branches b ON b.id = u.branch_id
                       WHERE u.restaurant_id = ?`;
            const params = [rid];
            if (role) { sql += " AND r.name = ?"; params.push(role); }
            if (status) { sql += " AND u.status = ?"; params.push(status); }
            if (search) {
                sql += " AND (u.full_name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like, like);
            }
            sql += " ORDER BY u.id DESC";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, { success: true, staff: rows.map(mapUser) });
            return;
        }
        if (path === "/api/staff" && method === "POST") {
            const body = await readJsonObject(req);
            const fullName = requiredString(body, "fullName", 120);
            const email = requiredString(body, "email", 190).toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                throw new BadRequestError("A valid email address is required.");
            }
            const phone = optionalString(body, "phone", 30);
            const role = requiredString(body, "role", 40);
            if (!ALLOWED_STAFF_ROLES.has(role)) {
                throw new SecurityError("Role must be restaurant_admin, cashier, kitchen_staff, or waiter.");
            }
            const branchId = optionalPositiveId(body, "branchId");
            const active = booleanOrDefault(body, "active", true);
            const status = active ? "active" : "inactive";
            const tempPass = generateTempPassword();
            const hash = hashPassword(tempPass);

            const created = await db.withTransaction(async (tx) => {
                await enforceUserPlanLimit(tx, rid);
                if (branchId !== null) await verifyBranch(tx, rid, branchId);
                const roleId = await findRoleId(tx, role);
                const ins = await tx.exec(
                    `INSERT INTO users
                        (restaurant_id, branch_id, role_id, full_name, email, phone, password_hash, must_change_password, status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
                    [rid, branchId, roleId, fullName, email, phone, hash, status]
                );
                await logAudit(tx, rid, branchId, user.id, "staff.created", "user", ins.insertId, `Staff created (${role}): ${email}`, ip);
                const rec = await getStaffById(tx, rid, ins.insertId);
                rec.temporaryPassword = tempPass;
                rec.showTemporaryPasswordOnce = true;
                return rec;
            });
            sendData(req, res, 201, created);
            return;
        }
        const segs = path.split("/");
        if (segs.length === 4 && (method === "PUT" || method === "PATCH")) {
            const staffId = parseId(segs[3]);
            const body = await readJsonObject(req);
            const fullName = requiredString(body, "fullName", 120);
            const phone = optionalString(body, "phone", 30);
            const role = requiredString(body, "role", 40);
            if (!ALLOWED_STAFF_ROLES.has(role)) {
                throw new SecurityError("Role must be restaurant_admin, cashier, kitchen_staff, or waiter.");
            }
            const branchId = optionalPositiveId(body, "branchId");
            const status = Object.hasOwn(body, "status")
                ? requiredString(body, "status", 20)
                : booleanOrDefault(body, "active", true)
                  ? "active"
                  : "inactive";
            if (!["active", "inactive", "locked"].includes(status)) {
                throw new BadRequestError("Status must be active, inactive, or locked.");
            }
            if (staffId === user.id && (status !== "active" || role !== "restaurant_admin")) {
                throw new ConflictError("You cannot deactivate or demote your own account.");
            }
            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT id FROM users WHERE id=? AND restaurant_id=? FOR UPDATE", [staffId, rid]);
                if (chk.length === 0) throw new NotFoundError("Staff member not found.");
                if (branchId !== null) await verifyBranch(tx, rid, branchId);
                const roleId = await findRoleId(tx, role);
                await tx.exec(
                    "UPDATE users SET full_name=?, phone=?, role_id=?, branch_id=?, status=? WHERE id=? AND restaurant_id=?",
                    [fullName, phone, roleId, branchId, status, staffId, rid]
                );
                if (status !== "active") {
                    await tx.exec("DELETE FROM user_sessions WHERE user_id=?", [staffId]);
                }
                await logAudit(tx, rid, branchId, user.id, "staff.updated", "user", staffId, `Staff updated (${role}, ${status})`, ip);
                return getStaffById(tx, rid, staffId);
            });
            sendData(req, res, 200, updated);
            return;
        }
        if (segs.length === 4 && method === "DELETE") {
            const staffId = parseId(segs[3]);
            if (staffId === user.id) throw new ConflictError("You cannot deactivate your own account.");
            await db.withTransaction(async (tx) => {
                const upd = await tx.exec("UPDATE users SET status='inactive' WHERE id=? AND restaurant_id=?", [staffId, rid]);
                if (!upd.affectedRows) throw new NotFoundError("Staff member not found.");
                await tx.exec("DELETE FROM user_sessions WHERE user_id=?", [staffId]);
                await logAudit(tx, rid, user.activeBranchId, user.id, "staff.deactivated", "user", staffId, "Staff deactivated", ip);
            });
            sendMessage(req, res, 200, "Staff member deactivated.", null);
            return;
        }
        if (segs.length === 5 && segs[4] === "reset-password" && method === "POST") {
            const staffId = parseId(segs[3]);
            const tempPass = generateTempPassword();
            const hash = hashPassword(tempPass);
            const data = await db.withTransaction(async (tx) => {
                const upd = await tx.exec(
                    "UPDATE users SET password_hash=?, must_change_password=1 WHERE id=? AND restaurant_id=?",
                    [hash, staffId, rid]
                );
                if (!upd.affectedRows) throw new NotFoundError("Staff member not found.");
                await tx.exec("DELETE FROM user_sessions WHERE user_id=?", [staffId]);
                await logAudit(tx, rid, user.activeBranchId, user.id, "staff.password_reset", "user", staffId, "Temporary password reset by admin", ip);
                return { staffId, temporaryPassword: tempPass, showTemporaryPasswordOnce: true };
            });
            sendData(req, res, 200, data);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Staff endpoint not found.");
    } catch (err) {
        handleException(req, res, "staff.request.failed", err);
    }
}
