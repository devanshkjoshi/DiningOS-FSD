import { logAudit } from "./audit.js";
import { activeBranchId, ensureBranchAccess, requireAccess, restaurantId, scopedBranchId } from "./auth.js";
import * as db from "./db.js";
import { AuthorizationError, BadRequestError, ConflictError, NotFoundError } from "./errors.js";
import {
    clientIp,
    handleException,
    parseId,
    preflightOrRejectOrigin,
    readJsonObject,
    sendData,
    sendError,
    sendOk
} from "./http-utils.js";
import {
    allowedQuery,
    optionalPositiveId,
    optionalQuery,
    optionalString,
    requiredPositiveInteger,
    requiredString
} from "./validation.js";

const VALID_STATUSES = new Set(["available", "occupied", "reserved", "inactive"]);

function mapTable(r) {
    const loc = r.location_label ?? null;
    return {
        id: Number(r.id),
        branchId: r.branch_id ?? null,
        branchName: r.branch_name ?? null,
        tableNumber: r.table_number,
        capacity: Number(r.capacity),
        locationLabel: loc,
        location: loc,
        status: r.status,
        activeSessionId: r.active_session_id ?? null,
        activeSessionNumber: r.active_session_number ?? null,
        guestName: r.active_guest_name ?? null,
        guestPhone: r.active_guest_phone ?? null,
        sessionOpenedAt: r.active_session_opened_at != null ? String(r.active_session_opened_at) : null,
        activeOrderCount: Number(r.active_order_count ?? 0),
        currentBillAmount: Number(r.session_bill_total ?? 0),
        activeInvoiceId: r.active_invoice_id ?? null,
        activeInvoiceNumber: r.active_invoice_number ?? null,
        activeInvoiceStatus: r.active_invoice_status ?? null,
        activeOrderId: r.active_order_id ?? null,
        activeOrderNumber: r.active_order_number ?? null,
        createdAt: r.created_at != null ? String(r.created_at) : null
    };
}

const TABLE_SELECT = `SELECT t.id, t.branch_id, b.name AS branch_name, t.table_number, t.capacity,
        t.location_label, t.status, t.created_at,
        ds.id AS active_session_id,
        ds.session_number AS active_session_number,
        ds.guest_name AS active_guest_name,
        ds.guest_phone AS active_guest_phone,
        ds.opened_at AS active_session_opened_at,
        (SELECT COUNT(*) FROM orders o
         WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
           AND o.status<>'cancelled') AS active_order_count,
        (SELECT COALESCE(SUM(o.total_amount), 0) FROM orders o
         WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id
           AND o.status<>'cancelled') AS session_bill_total,
        (SELECT i.id FROM invoices i
         WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
           AND i.status<>'void'
         ORDER BY i.id DESC LIMIT 1) AS active_invoice_id,
        (SELECT i.invoice_number FROM invoices i
         WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
           AND i.status<>'void'
         ORDER BY i.id DESC LIMIT 1) AS active_invoice_number,
        (SELECT i.status FROM invoices i
         WHERE i.dining_session_id=ds.id AND i.restaurant_id=t.restaurant_id
           AND i.status<>'void'
         ORDER BY i.id DESC LIMIT 1) AS active_invoice_status,
        (SELECT o.id FROM orders o
         WHERE o.table_id=t.id AND o.restaurant_id=t.restaurant_id
           AND o.status NOT IN ('completed','cancelled')
         ORDER BY o.id DESC LIMIT 1) AS active_order_id,
        (SELECT o.order_number FROM orders o
         WHERE o.table_id=t.id AND o.restaurant_id=t.restaurant_id
           AND o.status NOT IN ('completed','cancelled')
         ORDER BY o.id DESC LIMIT 1) AS active_order_number
 FROM dining_tables t
 LEFT JOIN branches b ON b.id = t.branch_id
 LEFT JOIN dining_sessions ds ON ds.active_table_id = t.id AND ds.status = 'active'`;

async function getById(executor, rid, tableId) {
    const rows = await executor.query(`${TABLE_SELECT} WHERE t.id=? AND t.restaurant_id=?`, [tableId, rid]);
    if (rows.length === 0) throw new NotFoundError("Table not found.");
    return mapTable(rows[0]);
}

async function hasActiveSessionOrOrders(tx, rid, tableId) {
    const s = await tx.query("SELECT COUNT(*) AS cnt FROM dining_sessions WHERE table_id=? AND restaurant_id=? AND status='active'", [tableId, rid]);
    if (Number(s[0]?.cnt ?? 0) > 0) return true;
    const o = await tx.query("SELECT COUNT(*) AS cnt FROM orders WHERE table_id=? AND restaurant_id=? AND status NOT IN ('completed','cancelled')", [tableId, rid]);
    return Number(o[0]?.cnt ?? 0) > 0;
}

export async function handleTables(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin", "cashier", "waiter"]), "tables.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);
        const segs = path.split("/");

        if (path === "/api/tables" && method === "GET") {
            const branchId = scopedBranchId(user);
            const status = allowedQuery(req.searchParams, "status", VALID_STATUSES);
            const search = optionalQuery(req.searchParams, "search");
            let sql = `${TABLE_SELECT} WHERE t.restaurant_id=?`;
            const params = [rid];
            if (branchId !== null) { sql += " AND t.branch_id=?"; params.push(branchId); }
            if (status) { sql += " AND t.status=?"; params.push(status); }
            if (search) {
                sql += " AND (t.table_number LIKE ? OR t.location_label LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like);
            }
            sql += " ORDER BY t.table_number ASC";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, { success: true, tables: rows.map(mapTable) });
            return;
        }

        if (segs.length === 4 && method === "GET") {
            const table = await getById(db, rid, parseId(segs[3]));
            ensureBranchAccess(user, table.branchId);
            sendData(req, res, 200, table);
            return;
        }

        if (path === "/api/tables" && method === "POST") {
            const body = await readJsonObject(req);
            const requestedBranch = optionalPositiveId(body, "branchId");
            const branchId =
                user.assignedBranchId !== null
                    ? user.assignedBranchId
                    : requestedBranch ?? activeBranchId(user);
            if (user.assignedBranchId !== null && requestedBranch !== null && requestedBranch !== user.assignedBranchId) {
                throw new AuthorizationError(403, "BRANCH_FORBIDDEN", "Cannot create tables outside assigned branch.");
            }
            const tableNumber = requiredString(body, "tableNumber", 30);
            const capacity = requiredPositiveInteger(body, "capacity");
            if (capacity > 50) throw new BadRequestError("Table capacity cannot exceed 50.");
            const locationLabel = Object.hasOwn(body, "locationLabel")
                ? optionalString(body, "locationLabel", 80)
                : optionalString(body, "location", 80);
            const status = Object.hasOwn(body, "status") ? requiredString(body, "status", 20) : "available";
            if (!VALID_STATUSES.has(status)) throw new BadRequestError("Invalid table status.");

            const created = await db.withTransaction(async (tx) => {
                const br = await tx.query("SELECT id FROM branches WHERE id=? AND restaurant_id=? AND is_active=1", [branchId, rid]);
                if (br.length === 0) throw new NotFoundError("Branch not found or inactive.");
                const ins = await tx.exec(
                    "INSERT INTO dining_tables (restaurant_id, branch_id, table_number, capacity, location_label, status) VALUES (?, ?, ?, ?, ?, ?)",
                    [rid, branchId, tableNumber, capacity, locationLabel, status]
                );
                await logAudit(tx, rid, branchId, user.id, "table.created", "table", ins.insertId, `Table created: ${tableNumber}`, ip);
                return getById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }

        if (segs.length === 4 && (method === "PUT" || method === "PATCH")) {
            const tableId = parseId(segs[3]);
            const body = await readJsonObject(req);
            const tableNumber = requiredString(body, "tableNumber", 30);
            const capacity = requiredPositiveInteger(body, "capacity");
            if (capacity > 50) throw new BadRequestError("Table capacity cannot exceed 50.");
            const locationLabel = Object.hasOwn(body, "locationLabel")
                ? optionalString(body, "locationLabel", 80)
                : optionalString(body, "location", 80);
            const status = requiredString(body, "status", 20);
            if (!VALID_STATUSES.has(status)) throw new BadRequestError("Invalid table status.");

            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT id, branch_id FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE", [tableId, rid]);
                if (chk.length === 0) throw new NotFoundError("Table not found.");
                ensureBranchAccess(user, chk[0].branch_id ?? null);
                if (status !== "occupied" && (await hasActiveSessionOrOrders(tx, rid, tableId))) {
                    throw new ConflictError("Table has an active dining session or open orders and cannot leave occupied status until settled.");
                }
                await tx.exec(
                    "UPDATE dining_tables SET table_number=?, capacity=?, location_label=?, status=? WHERE id=? AND restaurant_id=?",
                    [tableNumber, capacity, locationLabel, status, tableId, rid]
                );
                await logAudit(tx, rid, user.activeBranchId, user.id, "table.updated", "table", tableId, `Table updated: ${tableNumber} -> ${status}`, ip);
                return getById(tx, rid, tableId);
            });
            sendData(req, res, 200, updated);
            return;
        }

        if (segs.length === 4 && method === "DELETE") {
            const tableId = parseId(segs[3]);
            const result = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT id, branch_id FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE", [tableId, rid]);
                if (chk.length === 0) throw new NotFoundError("Table not found.");
                ensureBranchAccess(user, chk[0].branch_id ?? null);
                if (await hasActiveSessionOrOrders(tx, rid, tableId)) {
                    throw new ConflictError("Cannot delete or deactivate a table with an active dining session or open orders.");
                }
                const resCnt = Number(
                    (await tx.query("SELECT COUNT(*) AS cnt FROM reservations WHERE table_id=? AND restaurant_id=? AND status IN ('pending','confirmed','seated')", [tableId, rid]))[0]?.cnt ?? 0
                );
                if (resCnt > 0) throw new ConflictError("Cannot remove a table with active reservations.");
                const hist = Number(
                    (await tx.query(
                        "SELECT ((SELECT COUNT(*) FROM orders WHERE table_id=? AND restaurant_id=?) + (SELECT COUNT(*) FROM dining_sessions WHERE table_id=? AND restaurant_id=?)) AS cnt",
                        [tableId, rid, tableId, rid]
                    ))[0]?.cnt ?? 0
                );
                const hasHistory = hist > 0;
                if (hasHistory) {
                    await tx.exec("UPDATE dining_tables SET status='inactive' WHERE id=? AND restaurant_id=?", [tableId, rid]);
                } else {
                    await tx.exec("DELETE FROM dining_tables WHERE id=? AND restaurant_id=?", [tableId, rid]);
                }
                await logAudit(
                    tx,
                    rid,
                    user.activeBranchId,
                    user.id,
                    "table.deleted",
                    "table",
                    tableId,
                    hasHistory ? "Table deactivated (historical orders exist)" : "Table deleted",
                    ip
                );
                return { archived: hasHistory };
            });
            sendData(req, res, 200, result);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Table endpoint not found.");
    } catch (err) {
        handleException(req, res, "tables.request.failed", err);
    }
}
