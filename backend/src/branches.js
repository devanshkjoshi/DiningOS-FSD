import { logAudit } from "./audit.js";
import { cookieToken, requireAccess, restaurantId, switchBranch } from "./auth.js";
import * as db from "./db.js";
import { BadRequestError, ConflictError, NotFoundError, SemanticValidationError } from "./errors.js";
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
import { booleanOrDefault, optionalString, parseTimeString, requiredPositiveId, requiredString } from "./validation.js";

function mapBranch(r) {
    const active = Boolean(r.is_active);
    return {
        id: Number(r.id),
        name: r.name,
        code: r.code,
        email: r.email ?? null,
        phone: r.phone ?? null,
        address: r.address ?? null,
        timezone: r.timezone ?? null,
        openingTime: r.opening_time != null ? String(r.opening_time) : null,
        closingTime: r.closing_time != null ? String(r.closing_time) : null,
        isDefault: Boolean(r.is_default),
        isActive: active,
        status: active ? "active" : "inactive",
        createdAt: r.created_at != null ? String(r.created_at) : null
    };
}

async function getBranchById(executor, rid, branchId) {
    const rows = await executor.query(
        `SELECT id, name, code, email, phone, address, timezone,
                opening_time, closing_time, is_default, is_active, created_at
         FROM branches WHERE id=? AND restaurant_id=?`,
        [branchId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Branch not found.");
    return mapBranch(rows[0]);
}

async function enforceBranchPlanLimit(tx, rid) {
    const rows = await tx.query(
        `SELECT p.max_branches,
                (SELECT COUNT(*) FROM branches b WHERE b.restaurant_id=? AND b.is_active=1) AS current_count
         FROM restaurant_subscriptions rs
         JOIN subscription_plans p ON p.id = rs.plan_id
         WHERE rs.restaurant_id=? AND rs.status IN ('trial','active')
         ORDER BY rs.id DESC LIMIT 1`,
        [rid, rid]
    );
    if (rows.length > 0) {
        const max = Number(rows[0].max_branches);
        const current = Number(rows[0].current_count);
        if (max > 0 && current >= max) {
            throw new ConflictError(`Current subscription plan allows at most ${max} active branches.`);
        }
    }
}

async function branchHasDependents(tx, branchId) {
    const checks = [
        "SELECT 1 FROM users WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM dining_tables WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM orders WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM invoices WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM payments WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM reservations WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM purchase_orders WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM expenses WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM branch_inventory_stock WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM stock_movements WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM wastage_records WHERE branch_id=? LIMIT 1",
        "SELECT 1 FROM qr_codes WHERE branch_id=? LIMIT 1"
    ];
    for (const sql of checks) {
        const rows = await tx.query(sql, [branchId]);
        if (rows.length > 0) return true;
    }
    return false;
}

export async function handleBranches(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        if (path === "/api/branches" && method === "GET") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier", "kitchen_staff", "waiter"]), null, true);
            const rid = restaurantId(user);
            let sql = `SELECT id, name, code, email, phone, address, timezone,
                              opening_time, closing_time, is_default, is_active, created_at
                       FROM branches WHERE restaurant_id=?`;
            const params = [rid];
            if (user.assignedBranchId !== null) {
                sql += " AND id=?";
                params.push(user.assignedBranchId);
            }
            sql += " ORDER BY is_default DESC, name ASC";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, {
                success: true,
                branches: rows.map(mapBranch),
                activeBranchId: user.activeBranchId
            });
            return;
        }
        if (path === "/api/branches/switch" && method === "POST") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier", "kitchen_staff", "waiter"]), null, true);
            const body = await readJsonObject(req);
            const branchId = requiredPositiveId(body, "branchId");
            await switchBranch(user, cookieToken(req), branchId);
            sendMessage(req, res, 200, "Active branch updated.", { branchId });
            return;
        }
        if (path === "/api/branches" && method === "POST") {
            const user = await requireAccess(req, new Set(["restaurant_admin"]), "branches.manage", true);
            const rid = restaurantId(user);
            const body = await readJsonObject(req);
            const name = requiredString(body, "name", 150);
            const code = requiredString(body, "code", 40).toUpperCase();
            if (!/^[A-Z0-9_-]{2,40}$/.test(code)) {
                throw new BadRequestError("Branch code must contain 2-40 uppercase letters, digits, hyphens, or underscores.");
            }
            const email = optionalString(body, "email", 190);
            const phone = optionalString(body, "phone", 30);
            const address = optionalString(body, "address", 2000);
            const timezone = optionalString(body, "timezone", 60);
            const openRaw = optionalString(body, "openingTime", 8);
            const closeRaw = optionalString(body, "closingTime", 8);
            const openTime = openRaw ? db.sqlTime(parseTimeString(openRaw, "Time must use HH:MM or HH:MM:SS format.")) : null;
            const closeTime = closeRaw ? db.sqlTime(parseTimeString(closeRaw, "Time must use HH:MM or HH:MM:SS format.")) : null;
            const isDefault = booleanOrDefault(body, "isDefault", false);
            const isActive = booleanOrDefault(body, "isActive", true);

            const created = await db.withTransaction(async (tx) => {
                await enforceBranchPlanLimit(tx, rid);
                if (isDefault) await tx.exec("UPDATE branches SET is_default=0 WHERE restaurant_id=?", [rid]);
                const ins = await tx.exec(
                    `INSERT INTO branches
                        (restaurant_id, name, code, email, phone, address, timezone, opening_time, closing_time, is_default, is_active)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [rid, name, code, email, phone, address, timezone, openTime, closeTime, isDefault, isActive]
                );
                await logAudit(tx, rid, ins.insertId, user.id, "branch.created", "branch", ins.insertId, `Branch created: ${name}`, clientIp(req));
                return getBranchById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }
        const segs = path.split("/");
        if (segs.length === 4 && (method === "PUT" || method === "PATCH")) {
            const user = await requireAccess(req, new Set(["restaurant_admin"]), "branches.manage", true);
            const rid = restaurantId(user);
            const branchId = parseId(segs[3]);
            const body = await readJsonObject(req);
            const name = requiredString(body, "name", 150);
            const code = requiredString(body, "code", 40).toUpperCase();
            const email = optionalString(body, "email", 190);
            const phone = optionalString(body, "phone", 30);
            const address = optionalString(body, "address", 2000);
            const timezone = optionalString(body, "timezone", 60);
            const openRaw = optionalString(body, "openingTime", 8);
            const closeRaw = optionalString(body, "closingTime", 8);
            const openTime = openRaw ? db.sqlTime(parseTimeString(openRaw, "Time must use HH:MM or HH:MM:SS format.")) : null;
            const closeTime = closeRaw ? db.sqlTime(parseTimeString(closeRaw, "Time must use HH:MM or HH:MM:SS format.")) : null;
            const isDefault = booleanOrDefault(body, "isDefault", false);
            const isActive = booleanOrDefault(body, "isActive", true);

            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT id FROM branches WHERE id=? AND restaurant_id=? FOR UPDATE", [branchId, rid]);
                if (chk.length === 0) throw new NotFoundError("Branch not found.");
                if (!isActive) {
                    const activeRows = await tx.query(
                        "SELECT COUNT(*) AS cnt FROM branches WHERE restaurant_id=? AND is_active=1 AND id<>?",
                        [rid, branchId]
                    );
                    if (Number(activeRows[0]?.cnt ?? 0) === 0) {
                        throw new ConflictError("At least one active branch must remain.");
                    }
                }
                if (isDefault) {
                    if (!isActive) throw new SemanticValidationError("Default branch must be active.");
                    await tx.exec("UPDATE branches SET is_default=0 WHERE restaurant_id=?", [rid]);
                }
                await tx.exec(
                    `UPDATE branches SET name=?, code=?, email=?, phone=?, address=?, timezone=?,
                                         opening_time=?, closing_time=?, is_default=?, is_active=?
                     WHERE id=? AND restaurant_id=?`,
                    [name, code, email, phone, address, timezone, openTime, closeTime, isDefault, isActive, branchId, rid]
                );
                await logAudit(tx, rid, branchId, user.id, "branch.updated", "branch", branchId, `Branch updated: ${name}`, clientIp(req));
                return getBranchById(tx, rid, branchId);
            });
            sendData(req, res, 200, updated);
            return;
        }
        if (segs.length === 4 && method === "DELETE") {
            const user = await requireAccess(req, new Set(["restaurant_admin"]), "branches.manage", true);
            const rid = restaurantId(user);
            const branchId = parseId(segs[3]);
            const result = await db.withTransaction(async (tx) => {
                const chk = await tx.query(
                    "SELECT name, is_default FROM branches WHERE id=? AND restaurant_id=? FOR UPDATE",
                    [branchId, rid]
                );
                if (chk.length === 0) throw new NotFoundError("Branch not found.");
                if (Boolean(chk[0].is_default)) {
                    throw new ConflictError("Cannot delete or deactivate the default branch. Reassign default branch first.");
                }
                const activeRows = await tx.query(
                    "SELECT COUNT(*) AS cnt FROM branches WHERE restaurant_id=? AND is_active=1 AND id<>?",
                    [rid, branchId]
                );
                if (Number(activeRows[0]?.cnt ?? 0) === 0) {
                    throw new ConflictError("At least one active branch must remain.");
                }
                const hasRefs = await branchHasDependents(tx, branchId);
                if (hasRefs) {
                    await tx.exec("UPDATE branches SET is_active=0 WHERE id=? AND restaurant_id=?", [branchId, rid]);
                } else {
                    await tx.exec("DELETE FROM branches WHERE id=? AND restaurant_id=?", [branchId, rid]);
                }
                await tx.exec(
                    `UPDATE user_sessions s
                     JOIN users u ON u.id = s.user_id
                     SET s.active_branch_id = (
                         SELECT id FROM branches WHERE restaurant_id=? AND is_active=1 ORDER BY is_default DESC, id ASC LIMIT 1
                     )
                     WHERE u.restaurant_id=? AND s.active_branch_id=?`,
                    [rid, rid, branchId]
                );
                await logAudit(
                    tx,
                    rid,
                    hasRefs ? branchId : null,
                    user.id,
                    hasRefs ? "branch.deactivated" : "branch.deleted",
                    "branch",
                    branchId,
                    hasRefs ? `Branch deactivated safely (historical records preserved): ${chk[0].name}` : `Branch deleted: ${chk[0].name}`,
                    clientIp(req)
                );
                return { id: branchId, archived: hasRefs, deleted: !hasRefs };
            });
            sendData(req, res, 200, result);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Branch endpoint not found.");
    } catch (err) {
        handleException(req, res, "branches.request.failed", err);
    }
}
