import crypto from "node:crypto";
import { logAudit } from "./audit.js";
import { ensureBranchAccess, restaurantId } from "./auth.js";
import { calculateBill, centsToNumber, toCents } from "./billing.js";
import { normalizePhone } from "./customers.js";
import * as db from "./db.js";
import { ConflictError, NotFoundError } from "./errors.js";
import {
    appendLinesInTx,
    createOrSyncForSessionInTx,
    createWithinTx,
    getSettings,
    loadInvoiceMapInTx,
    loadOrderItemModifiers,
    parseRequestedLines
} from "./pos-service.js";
import { completeSeatedReservationsForTable, determineTableReleaseStatus } from "./reservations.js";
import { deductRecipesForOrder } from "./stock-ledger.js";
import { optionalPositiveId, optionalString, requiredPositiveId } from "./validation.js";

function mapSessionRow(r) {
    return {
        id: Number(r.id),
        restaurantId: Number(r.restaurant_id),
        branchId: r.branch_id ?? null,
        tableId: Number(r.table_id),
        sessionNumber: r.session_number,
        status: r.status,
        customerId: r.customer_id ?? null,
        guestName: r.guest_name ?? null,
        guestPhone: r.guest_phone ?? null
    };
}

function generateSessionNumber() {
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return `DS-${date}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

export async function lockActiveSessionForTable(executor, rid, tableId) {
    const rows = await executor.query(
        `SELECT id, restaurant_id, branch_id, table_id, session_number, status,
                customer_id, guest_name, guest_phone
         FROM dining_sessions
         WHERE active_table_id=? AND restaurant_id=? AND status='active'
         FOR UPDATE`,
        [tableId, rid]
    );
    return rows.length === 0 ? null : mapSessionRow(rows[0]);
}

export async function lockSessionById(executor, rid, sessionId) {
    const rows = await executor.query(
        `SELECT id, restaurant_id, branch_id, table_id, session_number, status,
                customer_id, guest_name, guest_phone
         FROM dining_sessions
         WHERE id=? AND restaurant_id=?
         FOR UPDATE`,
        [sessionId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Dining session not found.");
    return mapSessionRow(rows[0]);
}

export async function isQrGuestAuthorizedForSession(executor, rid, session, customerId, normalizedPhone, qrSessionId) {
    if (qrSessionId !== null && qrSessionId !== undefined) {
        const rows = await executor.query(
            "SELECT dining_session_id FROM qr_customer_sessions WHERE id=? AND restaurant_id=?",
            [qrSessionId, rid]
        );
        if (rows.length > 0 && rows[0].dining_session_id !== null && rows[0].dining_session_id !== undefined) {
            return Number(rows[0].dining_session_id) === session.id;
        }
    }
    const sessionPhone = normalizePhone(session.guestPhone);
    if (sessionPhone && normalizedPhone && sessionPhone === normalizedPhone) return true;
    if (session.customerId !== null && customerId !== null && session.customerId === customerId) return true;
    return false;
}

export async function openOrJoinInTx(
    tx,
    rid,
    branchId,
    tableId,
    customerId,
    guestName,
    guestPhone,
    userId,
    source,
    expectedQrSessionId,
    allowJoinPos
) {
    let existing = await lockActiveSessionForTable(tx, rid, tableId);
    const normalizedPhone = normalizePhone(guestPhone);

    if (existing) {
        if (source === "qr") {
            const authorized = await isQrGuestAuthorizedForSession(
                tx,
                rid,
                existing,
                customerId,
                normalizedPhone,
                expectedQrSessionId
            );
            if (!authorized) {
                throw new ConflictError(
                    "This table already has an active dining session. Continue on the primary guest's phone or ask staff for assistance."
                );
            }
            const invRows = await tx.query(
                "SELECT id, status FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' LIMIT 1",
                [existing.id, rid]
            );
            if (invRows.length > 0) {
                throw new ConflictError(
                    "A bill has already been generated for this table. Please ask staff to add more items."
                );
            }
        } else if (!allowJoinPos) {
            throw new ConflictError(
                "Selected table already has an active dining session. Open the occupied table to view or add items."
            );
        }

        if (
            (existing.customerId === null && customerId !== null) ||
            ((!existing.guestName || !existing.guestName.trim()) && guestName && guestName.trim()) ||
            ((!existing.guestPhone || !existing.guestPhone.trim()) && normalizedPhone)
        ) {
            const newCustId = existing.customerId ?? customerId;
            const newName =
                existing.guestName && existing.guestName.trim()
                    ? existing.guestName
                    : guestName && guestName.trim()
                      ? guestName.trim()
                      : null;
            const newPhone =
                existing.guestPhone && existing.guestPhone.trim()
                    ? existing.guestPhone
                    : normalizedPhone || null;
            await tx.exec(
                "UPDATE dining_sessions SET customer_id=?, guest_name=?, guest_phone=? WHERE id=? AND restaurant_id=?",
                [newCustId, newName, newPhone, existing.id, rid]
            );
            existing = { ...existing, customerId: newCustId, guestName: newName, guestPhone: newPhone };
        }
        return existing;
    }

    const sessionNumber = generateSessionNumber();
    const storedName = guestName && guestName.trim() ? guestName.trim() : null;
    const storedPhone = normalizedPhone || null;
    const ins = await tx.exec(
        `INSERT INTO dining_sessions (
            restaurant_id, branch_id, table_id, active_table_id, session_number,
            status, customer_id, guest_name, guest_phone, opened_at, created_by
         ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, NOW(), ?)`,
        [rid, branchId ?? null, tableId, tableId, sessionNumber, customerId ?? null, storedName, storedPhone, userId ?? null]
    );
    const sessionId = ins.insertId;
    await logAudit(
        tx,
        rid,
        branchId ?? null,
        userId ?? null,
        "dining_session.opened",
        "dining_session",
        sessionId,
        `Opened dining session ${sessionNumber} on table #${tableId} (${source})`,
        null
    );
    return {
        id: sessionId,
        restaurantId: rid,
        branchId: branchId ?? null,
        tableId,
        sessionNumber,
        status: "active",
        customerId: customerId ?? null,
        guestName: storedName,
        guestPhone: storedPhone
    };
}

async function loadTableInfo(executor, rid, tableId) {
    const rows = await executor.query(
        "SELECT id, branch_id, table_number, capacity, location_label, status FROM dining_tables WHERE id=? AND restaurant_id=?",
        [tableId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Table not found.");
    const t = rows[0];
    return {
        id: Number(t.id),
        branchId: t.branch_id ?? null,
        tableNumber: t.table_number,
        capacity: Number(t.capacity),
        locationLabel: t.location_label ?? null,
        status: t.status
    };
}

async function loadSessionOrderItems(executor, orderId) {
    const mods = await loadOrderItemModifiers(executor, orderId);
    const rows = await executor.query(
        `SELECT id, menu_item_id, item_name_snapshot, unit_price, unit_modifier_total,
                quantity, line_total, item_notes, kitchen_status, kot_batch
         FROM order_items WHERE order_id=? ORDER BY kot_batch ASC, id ASC`,
        [orderId]
    );
    return rows.map((r) => {
        const oiId = Number(r.id);
        return {
            id: oiId,
            menuItemId: Number(r.menu_item_id),
            name: r.item_name_snapshot,
            unitPrice: Number(r.unit_price),
            unitModifierTotal: Number(r.unit_modifier_total),
            quantity: Number(r.quantity),
            lineTotal: Number(r.line_total),
            notes: r.item_notes ?? null,
            kitchenStatus: r.kitchen_status,
            kotBatch: Number(r.kot_batch),
            modifiers: mods.get(oiId) ?? []
        };
    });
}

export async function buildSessionDetailPayload(executor, rid, sessionId) {
    const sRows = await executor.query(
        `SELECT id, branch_id, table_id, session_number, status, customer_id,
                guest_name, guest_phone, opened_at, closed_at
         FROM dining_sessions WHERE id=? AND restaurant_id=?`,
        [sessionId, rid]
    );
    if (sRows.length === 0) throw new NotFoundError("Dining session not found.");
    const s = sRows[0];
    const tableId = Number(s.table_id);
    const sessionMap = {
        id: Number(s.id),
        branchId: s.branch_id ?? null,
        tableId,
        sessionNumber: s.session_number,
        status: s.status,
        customerId: s.customer_id ?? null,
        guestName: s.guest_name ?? null,
        guestPhone: s.guest_phone ?? null,
        openedAt: s.opened_at != null ? String(s.opened_at) : null,
        closedAt: s.closed_at != null ? String(s.closed_at) : null
    };

    const table = await loadTableInfo(executor, rid, tableId);
    const settings = await getSettings(executor, rid);
    const currRows = await executor.query("SELECT currency_code FROM restaurants WHERE id=?", [rid]);
    const currency = currRows[0]?.currency_code || "INR";

    const ordRows = await executor.query(
        `SELECT id, order_number, fulfillment_type, order_type, source, status,
                customer_name, customer_phone, notes, subtotal, discount_type,
                discount_value, discount_amount, service_charge_amount, tax_amount,
                total_amount, created_at
         FROM orders WHERE dining_session_id=? AND restaurant_id=? ORDER BY id ASC`,
        [sessionId, rid]
    );

    const orders = [];
    let billableSubtotalCents = 0n;
    let billableDiscountCents = 0n;
    let billableOrderCount = 0;
    let activeOrderCount = 0;
    const billableOrderIds = new Set();

    for (const r of ordRows) {
        const oid = Number(r.id);
        const st = r.status;
        orders.push({
            id: oid,
            orderNumber: r.order_number,
            orderType: r.fulfillment_type || r.order_type,
            source: r.source,
            status: st,
            customerName: r.customer_name ?? null,
            customerPhone: r.customer_phone ?? null,
            notes: r.notes ?? null,
            subtotal: Number(r.subtotal),
            discountType: r.discount_type,
            discountValue: Number(r.discount_value),
            discountAmount: Number(r.discount_amount),
            serviceChargeAmount: Number(r.service_charge_amount),
            taxAmount: Number(r.tax_amount),
            grandTotal: Number(r.total_amount),
            createdAt: r.created_at != null ? String(r.created_at) : null,
            items: await loadSessionOrderItems(executor, oid)
        });
        if (st !== "cancelled") {
            billableOrderCount += 1;
            billableOrderIds.add(oid);
            billableSubtotalCents += toCents(r.subtotal);
            billableDiscountCents += toCents(r.discount_amount);
            if (st !== "completed") activeOrderCount += 1;
        }
    }

    if (billableDiscountCents > billableSubtotalCents) billableDiscountCents = billableSubtotalCents;
    const previewBill = calculateBill({
        subtotalCents: billableSubtotalCents,
        discountType: "fixed",
        discountValue: centsToNumber(billableDiscountCents),
        taxRate: settings.taxRate,
        serviceRate: settings.serviceChargeRate
    });
    previewBill.taxName = settings.taxName;

    const invRows = await executor.query(
        "SELECT id FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' ORDER BY id DESC LIMIT 1",
        [sessionId, rid]
    );
    const invoiceMap = invRows.length > 0 ? await loadInvoiceMapInTx(executor, rid, Number(invRows[0].id)) : null;

    let hasUnbilledOrders = false;
    if (invoiceMap) {
        const billedSet = new Set(invoiceMap.includedOrderIds || []);
        for (const boid of billableOrderIds) {
            if (!billedSet.has(boid)) {
                hasUnbilledOrders = true;
                break;
            }
        }
    } else if (billableOrderCount > 0) {
        hasUnbilledOrders = true;
    }

    return {
        success: true,
        data: {
            currency,
            table,
            session: sessionMap,
            orders,
            invoice: invoiceMap,
            summary: {
                currency,
                orderCount: orders.length,
                activeOrderCount,
                billableOrderCount,
                subtotal: previewBill.subtotal,
                discountAmount: previewBill.discountAmount,
                serviceChargeAmount: previewBill.serviceChargeAmount,
                taxAmount: previewBill.taxAmount,
                taxName: previewBill.taxName,
                grandTotal: previewBill.grandTotal,
                hasUnbilledOrders
            }
        }
    };
}

export async function getTableActiveSession(user, tableId) {
    const rid = restaurantId(user);
    const tRows = await db.query("SELECT branch_id FROM dining_tables WHERE id=? AND restaurant_id=?", [tableId, rid]);
    if (tRows.length === 0) throw new NotFoundError("Table not found.");
    ensureBranchAccess(user, tRows[0].branch_id ?? null);

    const dsRows = await db.query(
        "SELECT id FROM dining_sessions WHERE active_table_id=? AND restaurant_id=? AND status='active' LIMIT 1",
        [tableId, rid]
    );
    if (dsRows.length === 0) {
        const table = await loadTableInfo(db, rid, tableId);
        return {
            success: true,
            data: {
                table,
                session: null,
                orders: [],
                invoice: null,
                summary: {
                    orderCount: 0,
                    billableOrderCount: 0,
                    subtotal: 0,
                    discountAmount: 0,
                    serviceChargeAmount: 0,
                    taxAmount: 0,
                    grandTotal: 0,
                    hasUnbilledOrders: false
                }
            }
        };
    }
    return buildSessionDetailPayload(db, rid, Number(dsRows[0].id));
}

export async function getSessionDetail(user, sessionId) {
    const rid = restaurantId(user);
    const rows = await db.query("SELECT branch_id FROM dining_sessions WHERE id=? AND restaurant_id=?", [sessionId, rid]);
    if (rows.length === 0) throw new NotFoundError("Dining session not found.");
    ensureBranchAccess(user, rows[0].branch_id ?? null);
    return buildSessionDetailPayload(db, rid, sessionId);
}

export async function addItemsToSession(user, sessionId, body, ip) {
    const rid = restaurantId(user);
    const items = body.items;
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error("At least one menu item is required.");
    }
    const preferredOrderId = optionalPositiveId(body, "orderId");
    const notes = optionalString(body, "notes", 255);
    const requestedLines = parseRequestedLines(items);

    return db.withTransaction(async (tx) => {
        const session = await lockSessionById(tx, rid, sessionId);
        ensureBranchAccess(user, session.branchId);
        if (session.status !== "active") throw new ConflictError("Dining session is no longer active.");

        const tRows = await tx.query("SELECT status FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE", [
            session.tableId,
            rid
        ]);
        if (tRows.length === 0 || tRows[0].status === "inactive") {
            throw new ConflictError("Table is inactive.");
        }

        const invRows = await tx.query(
            "SELECT id, status FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' FOR UPDATE",
            [sessionId, rid]
        );
        const existingInvoiceId = invRows.length > 0 ? Number(invRows[0].id) : null;
        const existingInvoiceStatus = invRows.length > 0 ? invRows[0].status : null;
        if (existingInvoiceStatus === "paid" || existingInvoiceStatus === "partially_paid") {
            throw new ConflictError(
                "Payment has already been recorded on this session's bill. Void/refund first or settle and open a new session."
            );
        }

        let targetOrderId = null;
        if (preferredOrderId !== null) {
            const oRows = await tx.query(
                `SELECT o.id FROM orders o
                 WHERE o.id=? AND o.dining_session_id=? AND o.restaurant_id=?
                   AND o.status NOT IN ('completed', 'cancelled')
                   AND NOT EXISTS (
                       SELECT 1 FROM invoice_orders io
                       JOIN invoices i ON i.id = io.invoice_id
                       WHERE io.order_id = o.id AND i.status <> 'void'
                   ) FOR UPDATE`,
                [preferredOrderId, sessionId, rid]
            );
            if (oRows.length > 0) targetOrderId = Number(oRows[0].id);
        }
        if (targetOrderId === null && existingInvoiceId === null) {
            const oRows = await tx.query(
                `SELECT o.id FROM orders o
                 WHERE o.dining_session_id=? AND o.restaurant_id=?
                   AND o.status NOT IN ('completed', 'cancelled')
                   AND NOT EXISTS (
                       SELECT 1 FROM invoice_orders io
                       JOIN invoices i ON i.id = io.invoice_id
                       WHERE io.order_id = o.id AND i.status <> 'void'
                   ) ORDER BY o.id DESC LIMIT 1`,
                [sessionId, rid]
            );
            if (oRows.length > 0) targetOrderId = Number(oRows[0].id);
        }

        if (targetOrderId !== null) {
            await appendLinesInTx(tx, rid, session.branchId, user.id, targetOrderId, requestedLines, ip);
        } else {
            const orderPayload = {
                orderType: "dine_in",
                tableId: session.tableId,
                discount: { type: "fixed", value: 0 },
                items
            };
            if (session.customerId !== null) orderPayload.customerId = session.customerId;
            if (session.guestName !== null) orderPayload.customerName = session.guestName;
            if (session.guestPhone !== null) orderPayload.customerPhone = session.guestPhone;
            if (notes !== null) orderPayload.notes = notes;
            await createWithinTx(tx, rid, session.branchId, user.id, session.customerId, null, "pos", orderPayload, ip, true);
        }

        if (existingInvoiceId !== null && existingInvoiceStatus === "unpaid") {
            await createOrSyncForSessionInTx(tx, rid, session.branchId, user.id, sessionId, null, ip);
        }
        return buildSessionDetailPayload(tx, rid, sessionId);
    });
}

export async function closeSessionAfterSettlementInTx(tx, rid, sessionId, userId, ip) {
    const session = await lockSessionById(tx, rid, sessionId);
    if (session.status !== "active") return;

    await tx.query("SELECT id FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE", [session.tableId, rid]);

    const toComplete = await tx.query(
        "SELECT id, status, order_number FROM orders WHERE dining_session_id=? AND restaurant_id=? AND status NOT IN ('completed', 'cancelled') FOR UPDATE",
        [sessionId, rid]
    );
    for (const row of toComplete) {
        const oid = Number(row.id);
        await tx.exec("UPDATE orders SET status='completed', updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?", [oid, rid]);
        await tx.exec("UPDATE order_items SET kitchen_status='completed' WHERE order_id=? AND kitchen_status<>'cancelled'", [oid]);
        await tx.exec(
            "INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note) VALUES (?, ?, 'completed', ?, ?)",
            [oid, row.status, userId ?? null, "Completed upon full bill settlement"]
        );
        await deductRecipesForOrder(tx, rid, oid, userId ?? null);
    }

    await completeSeatedReservationsForTable(tx, rid, session.tableId);
    await tx.exec(
        "UPDATE dining_sessions SET status='closed', active_table_id=NULL, closed_at=NOW(), closed_by=? WHERE id=? AND restaurant_id=?",
        [userId ?? null, sessionId, rid]
    );

    const releaseStatus = await determineTableReleaseStatus(tx, rid, session.tableId);
    await tx.exec(
        "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status='occupied'",
        [releaseStatus, session.tableId, rid]
    );

    await logAudit(
        tx,
        rid,
        session.branchId,
        userId ?? null,
        "dining_session.closed",
        "dining_session",
        sessionId,
        `Closed dining session ${session.sessionNumber} -> table #${session.tableId} set to ${releaseStatus}`,
        ip
    );
}

async function cancelEmptySessionInTx(tx, rid, sessionId, userId, ip) {
    const session = await lockSessionById(tx, rid, sessionId);
    await tx.exec(
        "UPDATE dining_sessions SET status='cancelled', active_table_id=NULL, closed_at=NOW(), closed_by=? WHERE id=? AND restaurant_id=?",
        [userId ?? null, sessionId, rid]
    );
    const releaseStatus = await determineTableReleaseStatus(tx, rid, session.tableId);
    await tx.exec(
        "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status='occupied'",
        [releaseStatus, session.tableId, rid]
    );
    await logAudit(
        tx,
        rid,
        session.branchId,
        userId ?? null,
        "dining_session.cancelled",
        "dining_session",
        sessionId,
        `Cancelled empty dining session ${session.sessionNumber} -> table set to ${releaseStatus}`,
        ip
    );
}

export async function cancelEmptySessionIfNeededInTx(tx, rid, sessionId, userId, ip) {
    const session = await lockSessionById(tx, rid, sessionId);
    if (session.status !== "active") return;
    const billableOrders = Number(
        (await tx.query("SELECT COUNT(*) AS cnt FROM orders WHERE dining_session_id=? AND restaurant_id=? AND status<>'cancelled'", [sessionId, rid]))[0]?.cnt ?? 0
    );
    const activeInvoices = Number(
        (await tx.query("SELECT COUNT(*) AS cnt FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void'", [sessionId, rid]))[0]?.cnt ?? 0
    );
    if (billableOrders === 0 && activeInvoices === 0) {
        await cancelEmptySessionInTx(tx, rid, sessionId, userId, ip);
    }
}

export async function closeSession(user, sessionId, ip) {
    const rid = restaurantId(user);
    return db.withTransaction(async (tx) => {
        const session = await lockSessionById(tx, rid, sessionId);
        ensureBranchAccess(user, session.branchId);
        if (session.status !== "active") return buildSessionDetailPayload(tx, rid, sessionId);

        const nonCancelled = Number(
            (await tx.query("SELECT COUNT(*) AS cnt FROM orders WHERE dining_session_id=? AND restaurant_id=? AND status<>'cancelled'", [sessionId, rid]))[0]?.cnt ?? 0
        );
        const invRows = await tx.query(
            "SELECT id, status FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' FOR UPDATE",
            [sessionId, rid]
        );
        const activeInvId = invRows.length > 0 ? Number(invRows[0].id) : null;
        const activeInvStatus = invRows.length > 0 ? invRows[0].status : null;

        if (nonCancelled > 0) {
            if (activeInvId === null || activeInvStatus !== "paid") {
                throw new ConflictError("Cannot close dining session until the consolidated bill is generated and paid in full.");
            }
            await closeSessionAfterSettlementInTx(tx, rid, sessionId, user.id, ip);
        } else {
            if (activeInvId !== null) throw new ConflictError("Void the active invoice before closing an empty session.");
            await cancelEmptySessionInTx(tx, rid, sessionId, user.id, ip);
        }
        return buildSessionDetailPayload(tx, rid, sessionId);
    });
}

export async function transferSessionTable(user, sessionId, body, ip) {
    const rid = restaurantId(user);
    const targetTableId = requiredPositiveId(body, "targetTableId");

    return db.withTransaction(async (tx) => {
        const session = await lockSessionById(tx, rid, sessionId);
        ensureBranchAccess(user, session.branchId);
        if (session.status !== "active") {
            throw new ConflictError("Only active dining sessions can be moved to another table.");
        }
        const oldTableId = session.tableId;
        if (oldTableId === targetTableId) {
            throw new ConflictError("Dining session is already on this table.");
        }

        const firstId = Math.min(oldTableId, targetTableId);
        const secondId = Math.max(oldTableId, targetTableId);
        await tx.query("SELECT id FROM dining_tables WHERE id IN (?, ?) AND restaurant_id=? ORDER BY id ASC FOR UPDATE", [
            firstId,
            secondId,
            rid
        ]);

        const targetRows = await tx.query(
            "SELECT id, branch_id, table_number, status FROM dining_tables WHERE id=? AND restaurant_id=?",
            [targetTableId, rid]
        );
        if (targetRows.length === 0) throw new NotFoundError("Destination table not found.");
        const dest = targetRows[0];
        if (session.branchId !== null && (dest.branch_id ?? null) !== session.branchId) {
            throw new ConflictError("Destination table belongs to a different branch.");
        }
        if (dest.status === "inactive") throw new ConflictError("Destination table is inactive.");
        if (dest.status !== "available") {
            throw new ConflictError(`Destination table ${dest.table_number} is currently ${dest.status}. Choose an available table.`);
        }

        const destSession = await lockActiveSessionForTable(tx, rid, targetTableId);
        if (destSession) {
            throw new ConflictError(`Destination table ${dest.table_number} already has an active dining session.`);
        }

        const oldTableRows = await tx.query("SELECT table_number FROM dining_tables WHERE id=? AND restaurant_id=?", [
            oldTableId,
            rid
        ]);
        const oldTableNum = oldTableRows[0]?.table_number || `#${oldTableId}`;

        await tx.exec(
            "UPDATE dining_sessions SET table_id=?, active_table_id=? WHERE id=? AND restaurant_id=?",
            [targetTableId, targetTableId, sessionId, rid]
        );
        await tx.exec(
            "UPDATE orders SET table_id=? WHERE dining_session_id=? AND restaurant_id=?",
            [targetTableId, sessionId, rid]
        );

        const releaseStatus = await determineTableReleaseStatus(tx, rid, oldTableId);
        await tx.exec(
            "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=?",
            [releaseStatus, oldTableId, rid]
        );
        await tx.exec(
            "UPDATE dining_tables SET status='occupied' WHERE id=? AND restaurant_id=?",
            [targetTableId, rid]
        );

        await logAudit(
            tx,
            rid,
            session.branchId,
            user.id,
            "dining_session.transferred",
            "dining_session",
            sessionId,
            `Moved dining session ${session.sessionNumber} from Table ${oldTableNum} to Table ${dest.table_number}`,
            ip
        );

        const payload = await buildSessionDetailPayload(tx, rid, sessionId);
        payload.message = `Moved Table ${oldTableNum} to Table ${dest.table_number}.`;
        return payload;
    });
}
