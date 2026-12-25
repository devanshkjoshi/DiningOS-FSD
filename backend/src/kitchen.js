import { logAudit } from "./audit.js";
import { requireAccess, restaurantId, scopedBranchId } from "./auth.js";
import * as db from "./db.js";
import { BadRequestError, ConflictError, NotFoundError } from "./errors.js";
import { clientIp, handleException, parseId, preflightOrRejectOrigin, readJsonObject, sendError, sendJson, sendOk } from "./http-utils.js";
import { notify } from "./notifications.js";
import { updateOrderStatus } from "./pos-service.js";
import { deductRecipesForOrder } from "./stock-ledger.js";
import { optionalString, requiredString } from "./validation.js";

const KITCHEN_ROLES = new Set(["restaurant_admin", "kitchen_staff"]);
const ITEM_TRANSITIONS = {
    pending: new Set(["accepted", "preparing"]),
    accepted: new Set(["preparing", "ready"]),
    preparing: new Set(["ready"]),
    ready: new Set(["completed"])
};
const STAGE_ORDER = ["pending", "accepted", "preparing", "ready", "completed"];

async function listActive(user) {
    const rid = restaurantId(user);
    const branchId = scopedBranchId(user);

    let sql = `SELECT o.id, o.order_number, o.fulfillment_type, o.order_type, o.source, o.status,
                      o.dining_session_id, ds.session_number, o.customer_name, o.notes, o.created_at, o.updated_at,
                      t.table_number
               FROM orders o
               LEFT JOIN dining_tables t ON t.id = o.table_id
               LEFT JOIN dining_sessions ds ON ds.id = o.dining_session_id
               WHERE o.restaurant_id=?
                 AND (o.status IN ('pending','accepted','preparing','ready')
                      OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.kitchen_status IN ('pending','accepted','preparing','ready')))`;
    const params = [rid];
    if (branchId !== null) {
        sql += " AND o.branch_id=?";
        params.push(branchId);
    }
    sql += " ORDER BY o.created_at ASC, o.id ASC";

    const rows = await db.query(sql, params);
    const nowMs = Date.now();
    const orders = rows.map((r) => {
        const createdMs = r.created_at ? new Date(String(r.created_at).replace(" ", "T")).getTime() : nowMs;
        const elapsedSec = Number.isFinite(createdMs) ? Math.max(0, Math.floor((nowMs - createdMs) / 1000)) : 0;
        return {
            id: Number(r.id),
            orderNumber: r.order_number,
            orderType: r.fulfillment_type || r.order_type,
            source: r.source,
            status: r.status,
            diningSessionId: r.dining_session_id ?? null,
            diningSessionNumber: r.session_number ?? null,
            customerName: r.customer_name ?? null,
            tableNumber: r.table_number ?? null,
            notes: r.notes ?? null,
            createdAt: r.created_at != null ? String(r.created_at) : null,
            elapsedSeconds: elapsedSec,
            priority: elapsedSec >= 900 ? "urgent" : elapsedSec >= 480 ? "high" : "normal",
            items: []
        };
    });

    if (orders.length > 0) {
        const ids = orders.map((o) => o.id);
        const placeholders = ids.map(() => "?").join(",");
        const [modRows, itemRows] = await Promise.all([
            db.query(
                `SELECT oim.order_item_id, oim.modifier_name_snapshot, oim.price_delta
                 FROM order_item_modifiers oim
                 JOIN order_items oi ON oi.id = oim.order_item_id
                 WHERE oi.order_id IN (${placeholders}) ORDER BY oim.id ASC`,
                ids
            ),
            db.query(
                `SELECT oi.id, oi.order_id, oi.item_name_snapshot, oi.quantity, oi.item_notes,
                        oi.kitchen_status, oi.kot_batch, m.preparation_minutes
                 FROM order_items oi LEFT JOIN menu_items m ON m.id=oi.menu_item_id
                 WHERE oi.order_id IN (${placeholders}) ORDER BY oi.kot_batch ASC, oi.id ASC`,
                ids
            )
        ]);
        const modsByItem = new Map();
        for (const m of modRows) {
            const oiId = Number(m.order_item_id);
            if (!modsByItem.has(oiId)) modsByItem.set(oiId, []);
            modsByItem.get(oiId).push({ name: m.modifier_name_snapshot, priceDelta: Number(m.price_delta) });
        }
        const itemsByOrder = new Map();
        for (const it of itemRows) {
            const oid = Number(it.order_id);
            const oiId = Number(it.id);
            if (!itemsByOrder.has(oid)) itemsByOrder.set(oid, []);
            itemsByOrder.get(oid).push({
                id: oiId,
                name: it.item_name_snapshot,
                quantity: Number(it.quantity),
                notes: it.item_notes ?? null,
                kitchenStatus: it.kitchen_status,
                kotBatch: Number(it.kot_batch),
                preparationMinutes: it.preparation_minutes ?? null,
                modifiers: modsByItem.get(oiId) ?? []
            });
        }
        for (const o of orders) o.items = itemsByOrder.get(o.id) ?? [];
    }
    return { orders };
}

export async function handleKitchen(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, OPTIONS")) return;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, KITCHEN_ROLES, "kitchen.manage", true);
        if (req.pathname === "/api/kitchen/orders" && method === "GET") {
            const data = await listActive(user);
            sendOk(req, res, 200, { ...data, success: true, data: data.orders });
            return;
        }
        const segs = req.pathname.split("/");
        if (segs.length === 6 && segs[3] === "orders" && segs[5] === "status" && method === "POST") {
            const orderId = parseId(segs[4]);
            const body = await readJsonObject(req);
            sendJson(req, res, 200, await updateOrderStatus(user, orderId, body, clientIp(req)));
            return;
        }
        if (segs.length === 6 && segs[3] === "items" && segs[5] === "status" && method === "POST") {
            const itemId = parseId(segs[4]);
            const body = await readJsonObject(req);
            sendJson(req, res, 200, await updateItemStatus(user, itemId, body, clientIp(req)));
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Kitchen endpoint not found.");
    } catch (err) {
        handleException(req, res, "kitchen.request.failed", err);
    }
}

async function updateItemStatus(user, itemId, body, ip) {
    const rid = restaurantId(user);
    const branchScope = scopedBranchId(user);
    const newStatus = requiredString(body, "status", 20);
    const note = optionalString(body, "note", 255);
    if (!["accepted", "preparing", "ready", "completed"].includes(newStatus)) {
        throw new BadRequestError("Invalid item kitchen status.");
    }

    const data = await db.withTransaction(async (tx) => {
        const rows = await tx.query(
            `SELECT oi.id, oi.order_id, oi.item_name_snapshot, oi.quantity, oi.kitchen_status,
                    o.restaurant_id, o.branch_id, o.status AS order_status, o.order_number,
                    o.table_id, t.table_number
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             LEFT JOIN dining_tables t ON t.id = o.table_id
             WHERE oi.id=? AND o.restaurant_id=? FOR UPDATE`,
            [itemId, rid]
        );
        if (rows.length === 0) throw new NotFoundError("Order item not found.");
        const row = rows[0];
        const branchId = row.branch_id ?? null;
        if (branchScope !== null && branchScope !== branchId) {
            throw new ConflictError("Access to another branch's records is forbidden.");
        }
        const oldItemStatus = row.kitchen_status;
        const allowed = ITEM_TRANSITIONS[oldItemStatus];
        if (!allowed || !allowed.has(newStatus)) {
            throw new ConflictError(`Invalid dish transition from ${oldItemStatus} to ${newStatus}.`);
        }

        const orderId = Number(row.order_id);
        await tx.exec("UPDATE order_items SET kitchen_status=? WHERE id=?", [newStatus, itemId]);

        if (newStatus === "accepted" || newStatus === "completed") {
            await deductRecipesForOrder(tx, rid, orderId, user.id);
        }

        const siblingRows = await tx.query(
            "SELECT kitchen_status FROM order_items WHERE order_id=? AND kitchen_status<>'cancelled'",
            [orderId]
        );
        let derivedOrderStatus = row.order_status;
        if (siblingRows.length > 0 && row.order_status !== "cancelled") {
            let minRank = STAGE_ORDER.length - 1;
            for (const s of siblingRows) {
                const idx = STAGE_ORDER.indexOf(s.kitchen_status);
                if (idx >= 0 && idx < minRank) minRank = idx;
            }
            derivedOrderStatus = STAGE_ORDER[minRank];
        }

        if (derivedOrderStatus !== row.order_status) {
            await tx.exec("UPDATE orders SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?", [
                derivedOrderStatus,
                orderId,
                rid
            ]);
            await tx.exec(
                "INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note) VALUES (?, ?, ?, ?, ?)",
                [orderId, row.order_status, derivedOrderStatus, user.id, note || `Dish ${row.item_name_snapshot} -> ${newStatus}`]
            );
        }

        const tableNumber = row.table_number ?? null;
        const tableId = row.table_id ?? null;
        if (newStatus === "ready") {
            const title = tableNumber
                ? `Table ${tableNumber} · ${row.item_name_snapshot} is ready`
                : `${row.item_name_snapshot} (${row.order_number}) is ready`;
            const msg = `${Number(row.quantity)} × ${row.item_name_snapshot} from ${row.order_number}${tableNumber ? ` (Table ${tableNumber})` : ""} is ready to serve.`;
            await notify(
                tx,
                rid,
                branchId,
                null,
                "waiter",
                "order_ready",
                title,
                msg,
                tableId !== null ? "table" : "order",
                tableId !== null ? tableId : orderId
            );
            if (derivedOrderStatus === "ready") {
                await notify(tx, rid, branchId, null, "cashier", "order_ready", title, msg, "order", orderId);
            }
        }

        await logAudit(
            tx,
            rid,
            branchId,
            user.id,
            "kitchen.item_status_updated",
            "order_item",
            itemId,
            `${row.order_number} · ${row.item_name_snapshot}: ${oldItemStatus} -> ${newStatus}`,
            ip
        );

        return {
            itemId,
            orderId,
            kitchenStatus: newStatus,
            orderStatus: derivedOrderStatus
        };
    });

    return { success: true, message: "Dish status updated", data };
}
