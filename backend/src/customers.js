import { logAudit } from "./audit.js";
import { requireAccess, restaurantId } from "./auth.js";
import { centsToStr, toCents } from "./billing.js";
import * as db from "./db.js";
import { BadRequestError, NotFoundError } from "./errors.js";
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
import { booleanOrDefault, optionalQuery, optionalString, queryInt, requiredString } from "./validation.js";

export function normalizePhone(phone) {
    if (!phone) return "";
    const digits = String(phone).trim().replace(/[^0-9+]/g, "");
    return digits.length > 30 ? digits.slice(0, 30) : digits;
}

export async function resolveOrCreateCustomer(executor, restId, name, phone) {
    if (!phone || !String(phone).trim()) return null;
    const normalized = normalizePhone(phone);
    if (!normalized) return null;

    const existing = await executor.query(
        "SELECT id, name FROM customers WHERE restaurant_id=? AND phone=? FOR UPDATE",
        [restId, normalized]
    );
    if (existing.length > 0) {
        const id = Number(existing[0].id);
        if (name && name.trim() && name.trim() !== existing[0].name) {
            await executor.exec("UPDATE customers SET name=? WHERE id=?", [name.trim(), id]);
        }
        return id;
    }

    const displayName = !name || !name.trim() ? `Guest ${normalized}` : name.trim();
    const res = await executor.exec(
        "INSERT INTO customers (restaurant_id, name, phone, is_active) VALUES (?, ?, ?, 1)",
        [restId, displayName, normalized]
    );
    return res.insertId ?? null;
}

export async function syncInvoiceCustomerMetrics(executor, restId, invoiceId) {
    const rows = await executor.query(
        `SELECT COALESCE(ds.customer_id, o.customer_id) AS customer_id,
                i.status, i.total_amount, i.customer_visit_recorded, i.customer_credited_amount
         FROM invoices i
         JOIN orders o ON o.id = i.order_id
         LEFT JOIN dining_sessions ds ON ds.id = i.dining_session_id
         WHERE i.id=? AND i.restaurant_id=? AND o.restaurant_id=?
         FOR UPDATE`,
        [invoiceId, restId, restId]
    );
    if (rows.length === 0) return;
    const row = rows[0];
    const customerId = row.customer_id ?? null;
    if (customerId === null) return;

    const invStatus = row.status;
    const invTotalCents = toCents(row.total_amount);
    const prevVisit = Boolean(row.customer_visit_recorded);
    const prevCreditedCents = toCents(row.customer_credited_amount ?? 0);

    const paidRows = await executor.query(
        "SELECT COALESCE(SUM(amount),0) AS paid FROM payments WHERE invoice_id=? AND restaurant_id=? AND status='recorded'",
        [invoiceId, restId]
    );
    const recordedPaidCents = toCents(paidRows[0]?.paid ?? 0);
    const cappedCents = recordedPaidCents < invTotalCents ? recordedPaidCents : invTotalCents;

    const targetVisit = invStatus === "paid";
    let targetCreditedCents = 0n;
    if (invStatus === "paid") targetCreditedCents = cappedCents;
    else if (invStatus === "partially_paid" && prevCreditedCents > 0n) targetCreditedCents = cappedCents;

    const deltaVisits = (targetVisit ? 1 : 0) - (prevVisit ? 1 : 0);
    const deltaSpendCents = targetCreditedCents - prevCreditedCents;
    if (deltaVisits === 0 && deltaSpendCents === 0n) return;

    await executor.exec(
        "UPDATE invoices SET customer_visit_recorded=?, customer_credited_amount=? WHERE id=? AND restaurant_id=?",
        [targetVisit, db.dec(centsToStr(targetCreditedCents)), invoiceId, restId]
    );

    if (deltaVisits > 0) {
        await executor.exec(
            `UPDATE customers
             SET total_visits = GREATEST(0, total_visits + ?),
                 lifetime_spend = GREATEST(0.00, lifetime_spend + ?),
                 last_visit_at = NOW()
             WHERE id=? AND restaurant_id=?`,
            [deltaVisits, db.dec(centsToStr(deltaSpendCents)), customerId, restId]
        );
    } else {
        await executor.exec(
            `UPDATE customers
             SET total_visits = GREATEST(0, total_visits + ?),
                 lifetime_spend = GREATEST(0.00, lifetime_spend + ?),
                 last_visit_at = (
                     SELECT MAX(inv.issued_at)
                     FROM invoices inv
                     JOIN orders ord ON ord.id = inv.order_id
                     LEFT JOIN dining_sessions dss ON dss.id = inv.dining_session_id
                     WHERE COALESCE(dss.customer_id, ord.customer_id) = ?
                       AND inv.restaurant_id = ? AND inv.customer_visit_recorded = 1
                 )
             WHERE id=? AND restaurant_id=?`,
            [deltaVisits, db.dec(centsToStr(deltaSpendCents)), customerId, restId, customerId, restId]
        );
    }
}

function mapCustomer(r) {
    return {
        id: Number(r.id),
        name: r.name,
        phone: r.phone,
        email: r.email ?? null,
        notes: r.notes ?? null,
        visits: Number(r.total_visits ?? 0),
        totalVisits: Number(r.total_visits ?? 0),
        totalSpend: Number(r.lifetime_spend ?? 0),
        lifetimeSpend: Number(r.lifetime_spend ?? 0),
        lastVisitAt: r.last_visit_at != null ? String(r.last_visit_at) : null,
        isActive: Boolean(r.is_active),
        createdAt: r.created_at != null ? String(r.created_at) : null
    };
}

async function listCustomers(restId, searchParams) {
    const page = queryInt(searchParams, "page", 1);
    const limit = Math.min(queryInt(searchParams, "limit", 25), 100);
    const offset = (page - 1) * limit;
    const search = optionalQuery(searchParams, "search");
    const includeInactive = String(searchParams.get("includeInactive") || "").toLowerCase() === "true";

    let where = " FROM customers WHERE restaurant_id=?";
    const params = [restId];
    if (!includeInactive) where += " AND is_active=1";
    if (search) {
        where += " AND (name LIKE ? OR phone LIKE ? OR email LIKE ?)";
        const like = `%${search}%`;
        params.push(like, like, like);
    }

    const total = Number((await db.query(`SELECT COUNT(*) AS cnt${where}`, params))[0]?.cnt ?? 0);
    const rows = await db.query(
        `SELECT id, name, phone, email, notes, total_visits, lifetime_spend, last_visit_at, is_active, created_at
         ${where} ORDER BY last_visit_at DESC, id DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset]
    );
    return {
        customers: rows.map(mapCustomer),
        pagination: { page, limit, total, totalPages: total === 0 ? 0 : Math.ceil(total / limit) }
    };
}

async function getCustomerById(executor, restId, customerId) {
    const rows = await executor.query(
        "SELECT id, name, phone, email, notes, total_visits, lifetime_spend, last_visit_at, is_active, created_at FROM customers WHERE id=? AND restaurant_id=?",
        [customerId, restId]
    );
    if (rows.length === 0) throw new NotFoundError("Customer not found.");
    return mapCustomer(rows[0]);
}

async function getCustomerDetail(restId, customerId) {
    const customer = await getCustomerById(db, restId, customerId);
    const orderRows = await db.query(
        `SELECT id, order_number, fulfillment_type, status, total_amount, created_at
         FROM orders WHERE restaurant_id=? AND customer_id=?
         ORDER BY created_at DESC LIMIT 20`,
        [restId, customerId]
    );
    customer.orders = orderRows.map((r) => ({
        id: Number(r.id),
        orderNumber: r.order_number,
        orderType: r.fulfillment_type,
        status: r.status,
        totalAmount: Number(r.total_amount),
        createdAt: String(r.created_at)
    }));
    return customer;
}

export async function handleCustomers(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin", "cashier"]), "customers.manage", true);
        const rid = restaurantId(user);
        const segs = path.split("/");

        if (path === "/api/customers" && method === "GET") {
            const data = await listCustomers(rid, req.searchParams);
            sendOk(req, res, 200, { ...data, success: true });
            return;
        }
        if (segs.length === 4 && method === "GET") {
            sendData(req, res, 200, await getCustomerDetail(rid, parseId(segs[3])));
            return;
        }
        if (path === "/api/customers" && method === "POST") {
            const body = await readJsonObject(req);
            const name = requiredString(body, "name", 120);
            const phone = normalizePhone(requiredString(body, "phone", 30));
            if (phone.length < 7) throw new BadRequestError("A valid phone number is required.");
            const email = optionalString(body, "email", 190);
            const notes = optionalString(body, "notes", 2000);
            const created = await db.withTransaction(async (tx) => {
                const ins = await tx.exec(
                    "INSERT INTO customers (restaurant_id, name, phone, email, notes, is_active) VALUES (?, ?, ?, ?, ?, 1)",
                    [rid, name, phone, email, notes]
                );
                await logAudit(tx, rid, user.activeBranchId, user.id, "customer.created", "customer", ins.insertId, `Customer created: ${name}`, clientIp(req));
                return getCustomerById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }
        if (segs.length === 4 && (method === "PUT" || method === "PATCH")) {
            const id = parseId(segs[3]);
            const body = await readJsonObject(req);
            const name = requiredString(body, "name", 120);
            const phone = normalizePhone(requiredString(body, "phone", 30));
            if (phone.length < 7) throw new BadRequestError("A valid phone number is required.");
            const email = optionalString(body, "email", 190);
            const notes = optionalString(body, "notes", 2000);
            const active = booleanOrDefault(body, "isActive", true);
            const updated = await db.withTransaction(async (tx) => {
                const upd = await tx.exec(
                    "UPDATE customers SET name=?, phone=?, email=?, notes=?, is_active=? WHERE id=? AND restaurant_id=?",
                    [name, phone, email, notes, active, id, rid]
                );
                if (!upd.affectedRows) throw new NotFoundError("Customer not found.");
                await logAudit(tx, rid, user.activeBranchId, user.id, "customer.updated", "customer", id, `Customer updated: ${name}`, clientIp(req));
                return getCustomerById(tx, rid, id);
            });
            sendData(req, res, 200, updated);
            return;
        }
        if (segs.length === 4 && method === "DELETE") {
            const id = parseId(segs[3]);
            await db.withTransaction(async (tx) => {
                const upd = await tx.exec("UPDATE customers SET is_active=0 WHERE id=? AND restaurant_id=?", [id, rid]);
                if (!upd.affectedRows) throw new NotFoundError("Customer not found.");
                await logAudit(tx, rid, user.activeBranchId, user.id, "customer.deactivated", "customer", id, "Customer deactivated", clientIp(req));
            });
            sendMessage(req, res, 200, "Customer deactivated.", null);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Customer endpoint not found.");
    } catch (err) {
        handleException(req, res, "customers.request.failed", err);
    }
}
