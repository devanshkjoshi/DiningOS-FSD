import crypto from "node:crypto";
import { logAudit } from "./audit.js";
import { activeBranchId, ensureBranchAccess, hasPermission, requireAccess, restaurantId, scopedBranchId } from "./auth.js";
import {
    calculateBill,
    centsToNumber,
    centsToStr,
    money,
    parseMoneyToCents,
    toCents,
    validateMoney
} from "./billing.js";
import { resolveOrCreateCustomer, syncInvoiceCustomerMetrics } from "./customers.js";
import * as db from "./db.js";
import {
    addItemsToSession,
    cancelEmptySessionIfNeededInTx,
    closeSession,
    closeSessionAfterSettlementInTx,
    getSessionDetail,
    getTableActiveSession,
    lockActiveSessionForTable,
    lockSessionById,
    openOrJoinInTx,
    transferSessionTable
} from "./dining-sessions.js";
import {
    AuthorizationError,
    BadRequestError,
    ConflictError,
    NotFoundError,
    SecurityError,
    SemanticValidationError
} from "./errors.js";
import {
    clientIp,
    handleException,
    parseId,
    preflightOrRejectOrigin,
    readJsonObject,
    sendError,
    sendJson
} from "./http-utils.js";
import { loadModifiers } from "./menu.js";
import { notify } from "./notifications.js";
import {
    determineTableReleaseStatus,
    promoteMatchingConfirmedReservationToSeated,
    restaurantZone,
    validateTableReservationForOrder,
    verifyTableReservationPhone
} from "./reservations.js";
import { deductRecipesForOrder } from "./stock-ledger.js";
import {
    allowedQuery,
    booleanOrDefault,
    dateQuery,
    optionalPositiveId,
    optionalQuery,
    optionalString,
    queryInt,
    requiredDecimal,
    requiredPositiveId,
    requiredPositiveInteger,
    requiredString
} from "./validation.js";

const POS_ROLES = new Set(["restaurant_admin", "cashier", "waiter"]);
const VALID_STATUSES = new Set(["pending", "accepted", "preparing", "ready", "completed", "cancelled"]);
const VALID_ORDER_TYPES = new Set(["dine_in", "takeaway", "delivery"]);

function todayInZone(tz) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(
        new Date()
    );
}

function generateOrderNumber() {
    return `ORD-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function generateInvoiceNumber(prefix) {
    return `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

export async function getSettings(executor, rid) {
    const rows = await executor.query(
        "SELECT COALESCE(tax_name,'Tax') AS tax_name, COALESCE(tax_rate,0) AS tax_rate, COALESCE(service_charge_rate,0) AS service_charge_rate FROM restaurant_settings WHERE restaurant_id=?",
        [rid]
    );
    if (rows.length === 0) return { taxName: "Tax", taxRate: 0, serviceChargeRate: 0 };
    return {
        taxName: rows[0].tax_name,
        taxRate: Number(rows[0].tax_rate),
        serviceChargeRate: Number(rows[0].service_charge_rate)
    };
}

async function restaurantCurrency(executor, rid) {
    const rows = await executor.query("SELECT currency_code FROM restaurants WHERE id=?", [rid]);
    return rows[0]?.currency_code || "INR";
}

export async function loadOrderItemModifiers(executor, orderId) {
    const rows = await executor.query(
        `SELECT oim.order_item_id, oim.modifier_id, oim.modifier_name_snapshot, oim.price_delta
         FROM order_item_modifiers oim
         JOIN order_items oi ON oi.id = oim.order_item_id
         WHERE oi.order_id = ?
         ORDER BY oim.id ASC`,
        [orderId]
    );
    const map = new Map();
    for (const r of rows) {
        const oiId = Number(r.order_item_id);
        if (!map.has(oiId)) map.set(oiId, []);
        map.get(oiId).push({
            modifierId: r.modifier_id ?? null,
            name: r.modifier_name_snapshot,
            priceDelta: Number(r.price_delta)
        });
    }
    return map;
}

export function parseRequestedLines(items) {
    const result = [];
    let totalQty = 0;
    for (const item of items) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
            throw new BadRequestError("Each item must be an object.");
        }
        const menuItemId = requiredPositiveId(item, "menuItemId");
        const quantity = requiredPositiveInteger(item, "quantity");
        if (quantity > 100) throw new BadRequestError("Item quantity cannot exceed 100.");
        totalQty += quantity;
        if (totalQty > 500) throw new BadRequestError("Total item quantity cannot exceed 500.");
        const notes = optionalString(item, "notes", 255);
        const modifierIds = [];
        if (Array.isArray(item.modifierIds)) {
            for (const rawMod of item.modifierIds) {
                if (typeof rawMod === "number" && Number.isSafeInteger(rawMod) && rawMod > 0) {
                    modifierIds.push(rawMod);
                } else {
                    throw new BadRequestError("modifierIds must contain positive integers.");
                }
            }
        }
        result.push({ menuItemId, quantity, notes, modifierIds });
    }
    return result;
}

async function verifyAndPriceLines(tx, rid, requestedLines) {
    let subtotalCents = 0n;
    const lines = [];
    for (const line of requestedLines) {
        const mRows = await tx.query(
            `SELECT m.restaurant_id, m.name, m.price, m.is_available, m.is_active, c.is_active AS cat_active
             FROM menu_items m JOIN categories c ON c.id=m.category_id
             WHERE m.id=? FOR UPDATE`,
            [line.menuItemId]
        );
        if (mRows.length === 0) throw new NotFoundError("Menu item not found.");
        const m = mRows[0];
        if (Number(m.restaurant_id) !== rid) throw new NotFoundError("Menu item does not belong to this restaurant.");
        if (Number(m.is_available) !== 1 || Number(m.is_active) !== 1 || Number(m.cat_active) !== 1) {
            throw new SemanticValidationError("One or more menu items are unavailable.");
        }
        const unitPriceCents = toCents(m.price);
        let modTotalCents = 0n;
        const verifiedMods = [];
        for (const modId of line.modifierIds) {
            const modRows = await tx.query(
                "SELECT id, name, price_delta FROM menu_item_modifiers WHERE id=? AND menu_item_id=? AND restaurant_id=? AND is_active=1",
                [modId, line.menuItemId, rid]
            );
            if (modRows.length === 0) throw new NotFoundError("Selected modifier is invalid for this menu item.");
            const deltaCents = toCents(modRows[0].price_delta);
            modTotalCents += deltaCents;
            verifiedMods.push({
                id: Number(modRows[0].id),
                name: modRows[0].name,
                priceDelta: centsToNumber(deltaCents),
                _deltaCents: deltaCents
            });
        }
        const effectiveUnitCents = unitPriceCents + modTotalCents;
        const lineTotalCents = effectiveUnitCents * BigInt(line.quantity);
        subtotalCents += lineTotalCents;
        lines.push({
            id: line.menuItemId,
            name: m.name,
            price: centsToNumber(unitPriceCents),
            unitModifierTotal: centsToNumber(modTotalCents),
            quantity: line.quantity,
            lineTotal: centsToNumber(lineTotalCents),
            notes: line.notes,
            modifiers: verifiedMods.map(({ _deltaCents, ...rest }) => rest),
            _priceCents: unitPriceCents,
            _modCents: modTotalCents,
            _lineCents: lineTotalCents,
            _rawMods: verifiedMods
        });
    }
    return { subtotalCents, lines };
}

async function insertOrderItems(tx, orderId, verifiedLines, kotBatch) {
    for (const item of verifiedLines) {
        const oiRes = await tx.exec(
            `INSERT INTO order_items
                (order_id, menu_item_id, item_name_snapshot, unit_price, unit_modifier_total,
                 quantity, line_total, item_notes, kitchen_status, kot_batch)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
            [
                orderId,
                item.id,
                item.name,
                db.dec(centsToStr(item._priceCents)),
                db.dec(centsToStr(item._modCents)),
                item.quantity,
                db.dec(centsToStr(item._lineCents)),
                item.notes,
                kotBatch
            ]
        );
        const orderItemId = oiRes.insertId;
        for (const mod of item._rawMods || []) {
            await tx.exec(
                "INSERT INTO order_item_modifiers (order_item_id, modifier_id, modifier_name_snapshot, price_delta) VALUES (?, ?, ?, ?)",
                [orderItemId, mod.id, mod.name, db.dec(centsToStr(mod._deltaCents))]
            );
        }
    }
}

export async function createWithinTx(
    tx,
    rid,
    branchId,
    userId,
    explicitCustomerId,
    qrCustomerSessionId,
    source,
    body,
    ip,
    allowJoinActivePos
) {
    const requestedType = requiredString(body, "orderType", 20);
    if (!VALID_ORDER_TYPES.has(requestedType)) {
        throw new SemanticValidationError("Order type must be dine_in, takeaway, or delivery.");
    }
    const dbOrderType = requestedType === "dine_in" ? "dine_in" : "takeaway";
    const tableId = requestedType === "dine_in" ? requiredPositiveId(body, "tableId") : null;
    if (requestedType !== "dine_in" && body.tableId !== null && body.tableId !== undefined) {
        throw new BadRequestError("Non-dine-in orders must not include a table ID.");
    }
    const deliveryAddress =
        requestedType === "delivery"
            ? requiredString(body, "deliveryAddress", 255)
            : optionalString(body, "deliveryAddress", 255);

    const bodyCustomerId = optionalPositiveId(body, "customerId");
    let customerName = optionalString(body, "customerName", 120);
    let customerPhone = optionalString(body, "customerPhone", 30);
    const notes = optionalString(body, "notes", 255);

    let discountType = "fixed";
    let discountValue = 0;
    if (body.discount && typeof body.discount === "object" && !Array.isArray(body.discount)) {
        discountType = requiredString(body.discount, "type", 20);
        discountValue = requiredDecimal(body.discount, "value", 2);
        validateMoney(discountValue, "Discount value");
        if (discountType !== "fixed" && discountType !== "percentage") {
            throw new BadRequestError("Discount type must be fixed or percentage.");
        }
    } else if (source === "pos") {
        throw new BadRequestError("Discount is required.");
    }

    const items = body.items;
    if (!Array.isArray(items) || items.length === 0) throw new BadRequestError("At least one menu item is required.");
    if (items.length > 100) throw new BadRequestError("At most 100 items are allowed.");

    const collectPaymentNow = booleanOrDefault(body, "collectPaymentNow", false);
    if (collectPaymentNow && source === "pos" && userId !== null && !(await hasPermission(userId, "billing.manage"))) {
        throw new AuthorizationError(403, "PERMISSION_REQUIRED", "Billing permission is required to collect payment.");
    }
    const paymentMethod = collectPaymentNow
        ? requiredString(body, "paymentMethod", 20)
        : optionalString(body, "paymentMethod", 20);
    if (collectPaymentNow && !["cash", "upi", "card", "other"].includes(paymentMethod)) {
        throw new BadRequestError("Payment method must be cash, upi, card, or other.");
    }
    const paymentRef = optionalString(body, "paymentReference", 100);

    const requestedLines = parseRequestedLines(items);

    let tableInfo = null;
    let tableStatus = null;
    if (tableId !== null) {
        const tRows = await tx.query(
            "SELECT id, branch_id, table_number, capacity, location_label, status FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE",
            [tableId, rid]
        );
        if (tRows.length === 0) throw new NotFoundError("Table not found.");
        const t = tRows[0];
        const tBranch = t.branch_id ?? null;
        if (branchId !== null && branchId !== tBranch) {
            throw new NotFoundError("Table does not belong to the active branch.");
        }
        if (branchId === null && tBranch !== null) branchId = tBranch;
        tableStatus = t.status;
        if (tableStatus === "inactive") throw new ConflictError("Selected table is inactive.");
        tableInfo = {
            id: Number(t.id),
            tableNumber: t.table_number,
            capacity: Number(t.capacity),
            locationLabel: t.location_label ?? null
        };
    }

    let customerId = explicitCustomerId ?? bodyCustomerId;
    if (customerId !== null) {
        const custRows = await tx.query("SELECT name, phone FROM customers WHERE id=? AND restaurant_id=?", [customerId, rid]);
        if (custRows.length === 0) throw new NotFoundError("Customer not found.");
        if (!customerName) customerName = custRows[0].name;
        if (!customerPhone) customerPhone = custRows[0].phone;
    } else if (customerPhone) {
        customerId = await resolveOrCreateCustomer(tx, rid, customerName, customerPhone);
    }

    let diningSession = null;
    if (tableId !== null) {
        if (!allowJoinActivePos) {
            await validateTableReservationForOrder(tx, rid, tableId, tableStatus, source, customerPhone);
        }
        diningSession = await openOrJoinInTx(
            tx,
            rid,
            branchId,
            tableId,
            customerId,
            customerName,
            customerPhone,
            userId,
            source,
            qrCustomerSessionId,
            allowJoinActivePos
        );
        await promoteMatchingConfirmedReservationToSeated(tx, rid, tableId, customerPhone);
        if (qrCustomerSessionId !== null && qrCustomerSessionId !== undefined) {
            await tx.exec(
                "UPDATE qr_customer_sessions SET dining_session_id=? WHERE id=? AND restaurant_id=? AND dining_session_id IS NULL",
                [diningSession.id, qrCustomerSessionId, rid]
            );
        }
    }

    const settings = await getSettings(tx, rid);
    const verified = await verifyAndPriceLines(tx, rid, requestedLines);
    const bill = calculateBill({
        subtotalCents: verified.subtotalCents,
        discountType,
        discountValue,
        taxRate: settings.taxRate,
        serviceRate: settings.serviceChargeRate
    });
    bill.taxName = settings.taxName;

    const orderNumber = generateOrderNumber();
    const ordIns = await tx.exec(
        `INSERT INTO orders (
            restaurant_id, branch_id, table_id, dining_session_id, customer_id,
            qr_customer_session_id, order_number, order_type, fulfillment_type,
            delivery_address, source, status, customer_name, customer_phone, notes,
            subtotal, discount_type, discount_value, discount_amount,
            service_charge_amount, tax_amount, total_amount, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            rid,
            branchId ?? null,
            tableId,
            diningSession ? diningSession.id : null,
            customerId ?? null,
            qrCustomerSessionId ?? null,
            orderNumber,
            dbOrderType,
            requestedType,
            deliveryAddress,
            source,
            customerName,
            customerPhone,
            notes,
            db.dec(centsToStr(bill._cents.subtotal)),
            discountType,
            db.dec(money(discountValue).toFixed(2)),
            db.dec(centsToStr(bill._cents.discountAmount)),
            db.dec(centsToStr(bill._cents.serviceChargeAmount)),
            db.dec(centsToStr(bill._cents.taxAmount)),
            db.dec(centsToStr(bill._cents.grandTotal)),
            userId ?? null
        ]
    );
    const orderId = ordIns.insertId;
    await insertOrderItems(tx, orderId, verified.lines, 1);

    if (tableId !== null) {
        await tx.exec("UPDATE dining_tables SET status='occupied' WHERE id=? AND restaurant_id=?", [tableId, rid]);
    }
    await tx.exec(
        "INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note) VALUES (?, NULL, 'pending', ?, ?)",
        [orderId, userId ?? null, source === "qr" ? "QR customer order placed" : "POS order created"]
    );

    let invoiceData = null;
    if (collectPaymentNow && source === "pos" && userId !== null) {
        invoiceData = await createAndPayInTx(
            tx,
            rid,
            branchId,
            userId,
            orderId,
            diningSession ? diningSession.id : null,
            paymentMethod,
            paymentRef,
            ip
        );
    }

    await notify(
        tx,
        rid,
        branchId ?? null,
        null,
        "kitchen_staff",
        "new_order",
        `New ${source === "qr" ? "QR " : ""}order ${orderNumber}`,
        `${verified.lines.length} item(s) waiting for kitchen acceptance.`,
        "order",
        orderId
    );
    await logAudit(tx, rid, branchId ?? null, userId ?? null, "order.created", "order", orderId, `Order ${orderNumber} (${requestedType}, ${source})`, ip);

    const publicLines = verified.lines.map(({ _priceCents, _modCents, _lineCents, _rawMods, ...rest }) => rest);
    const { _cents, ...publicBill } = bill;
    const data = {
        orderId,
        orderNumber,
        orderType: requestedType,
        fulfillmentType: requestedType,
        source,
        status: "pending",
        diningSessionId: diningSession ? diningSession.id : null,
        diningSessionNumber: diningSession ? diningSession.sessionNumber : null,
        customerName,
        customerPhone,
        notes,
        table: tableInfo,
        items: publicLines,
        bill: publicBill
    };
    if (invoiceData !== null) data.invoice = invoiceData;
    return data;
}

export async function createOrderInternal(rid, branchId, userId, explicitCustomerId, qrCustomerSessionId, source, body, ip) {
    const data = await db.withTransaction((tx) =>
        createWithinTx(tx, rid, branchId, userId, explicitCustomerId, qrCustomerSessionId, source, body, ip, false)
    );
    return { success: true, message: "Order created successfully", data };
}

export async function appendLinesInTx(tx, rid, expectedBranchId, userId, orderId, requestedLines, ip) {
    const ordRows = await tx.query(
        "SELECT branch_id, dining_session_id, status, discount_type, discount_value, discount_amount FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE",
        [orderId, rid]
    );
    if (ordRows.length === 0) throw new NotFoundError("Order not found.");
    const ord = ordRows[0];
    const branchId = ord.branch_id ?? null;
    if (expectedBranchId !== null && expectedBranchId !== branchId) {
        throw new AuthorizationError(403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
    }
    const diningSessionId = ord.dining_session_id ?? null;
    const status = ord.status;
    let discountType = ord.discount_type || "fixed";
    let discountValue = Number(ord.discount_value ?? 0);
    if (discountValue === 0 && Number(ord.discount_amount ?? 0) > 0 && discountType === "fixed") {
        discountValue = Number(ord.discount_amount);
    }
    if (status === "completed" || status === "cancelled") {
        throw new ConflictError("Cannot add items to a completed or cancelled order.");
    }

    const invChk = await tx.query(
        `SELECT i.id FROM invoices i
         LEFT JOIN invoice_orders io ON io.invoice_id = i.id
         WHERE i.restaurant_id=? AND i.status<>'void'
           AND (i.order_id=? OR io.order_id=? OR (i.dining_session_id IS NOT NULL AND i.dining_session_id=?))
         LIMIT 1`,
        [rid, orderId, orderId, diningSessionId]
    );
    if (invChk.length > 0) {
        throw new ConflictError("Cannot modify items on an order after an active invoice has been issued.");
    }

    const batchRows = await tx.query("SELECT COALESCE(MAX(kot_batch), 0) + 1 AS next_batch FROM order_items WHERE order_id=?", [orderId]);
    const nextBatch = Math.max(1, Number(batchRows[0]?.next_batch ?? 1));

    const added = await verifyAndPriceLines(tx, rid, requestedLines);
    await insertOrderItems(tx, orderId, added.lines, nextBatch);

    const sumRows = await tx.query("SELECT COALESCE(SUM(line_total), 0) AS sub FROM order_items WHERE order_id=?", [orderId]);
    const newSubtotalCents = toCents(sumRows[0]?.sub ?? 0);
    if (discountType === "fixed" && toCents(discountValue) > newSubtotalCents) {
        discountValue = centsToNumber(newSubtotalCents);
    }
    const settings = await getSettings(tx, rid);
    const bill = calculateBill({
        subtotalCents: newSubtotalCents,
        discountType,
        discountValue,
        taxRate: settings.taxRate,
        serviceRate: settings.serviceChargeRate
    });

    const nextOrderStatus = status === "ready" ? "preparing" : status;
    await tx.exec(
        `UPDATE orders
         SET status=?, subtotal=?, discount_type=?, discount_value=?, discount_amount=?,
             service_charge_amount=?, tax_amount=?, total_amount=?, updated_at=CURRENT_TIMESTAMP
         WHERE id=? AND restaurant_id=?`,
        [
            nextOrderStatus,
            db.dec(centsToStr(bill._cents.subtotal)),
            discountType,
            db.dec(money(discountValue).toFixed(2)),
            db.dec(centsToStr(bill._cents.discountAmount)),
            db.dec(centsToStr(bill._cents.serviceChargeAmount)),
            db.dec(centsToStr(bill._cents.taxAmount)),
            db.dec(centsToStr(bill._cents.grandTotal)),
            orderId,
            rid
        ]
    );
    if (nextOrderStatus !== status) {
        await tx.exec(
            "INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note) VALUES (?, ?, ?, ?, ?)",
            [orderId, status, nextOrderStatus, userId, `New items added (Round #${nextBatch}); returned to kitchen preparation`]
        );
    }
    if (["accepted", "preparing", "ready"].includes(nextOrderStatus)) {
        await deductRecipesForOrder(tx, rid, orderId, userId);
    }
    await notify(
        tx,
        rid,
        branchId,
        null,
        "kitchen_staff",
        "order_updated",
        `Round #${nextBatch} added to order #${orderId}`,
        `${added.lines.length} additional item(s) waiting in kitchen.`,
        "order",
        orderId
    );
    await logAudit(tx, rid, branchId, userId, "order.items_added", "order", orderId, `Added ${added.lines.length} item line(s) in Round #${nextBatch}`, ip);
}

async function getOrderDetailInTx(executor, rid, orderId) {
    const currency = await restaurantCurrency(executor, rid);
    const oRows = await executor.query(
        `SELECT o.*, t.id AS table_id, t.table_number, t.capacity, t.location_label,
                ds.session_number AS dining_session_number, ds.status AS dining_session_status
         FROM orders o
         LEFT JOIN dining_tables t ON t.id=o.table_id
         LEFT JOIN dining_sessions ds ON ds.id=o.dining_session_id
         WHERE o.id=? AND o.restaurant_id=?`,
        [orderId, rid]
    );
    if (oRows.length === 0) throw new NotFoundError("Order not found.");
    const o = oRows[0];

    const [itemMods, itemRows, histRows, invRows] = await Promise.all([
        loadOrderItemModifiers(executor, orderId),
        executor.query(
            `SELECT oi.id, oi.menu_item_id, oi.item_name_snapshot, oi.unit_price,
                    oi.unit_modifier_total, oi.quantity, oi.line_total, oi.item_notes,
                    oi.kitchen_status, oi.kot_batch
             FROM order_items oi JOIN orders o ON o.id=oi.order_id
             WHERE oi.order_id=? AND o.restaurant_id=? ORDER BY oi.kot_batch ASC, oi.id ASC`,
            [orderId, rid]
        ),
        executor.query(
            `SELECT h.old_status, h.new_status, h.changed_by, u.full_name AS actor_name, h.note, h.created_at
             FROM order_status_history h JOIN orders o ON o.id=h.order_id
             LEFT JOIN users u ON u.id=h.changed_by
             WHERE h.order_id=? AND o.restaurant_id=? ORDER BY h.created_at, h.id`,
            [orderId, rid]
        ),
        executor.query(
            `SELECT DISTINCT i.id, i.invoice_number, i.status, i.total_amount, i.issued_at, i.dining_session_id
             FROM invoices i
             LEFT JOIN invoice_orders io ON io.invoice_id = i.id
             LEFT JOIN orders o2 ON o2.id = ? AND o2.restaurant_id = i.restaurant_id
             WHERE i.restaurant_id=?
               AND (i.order_id=? OR io.order_id=? OR (i.dining_session_id IS NOT NULL AND i.dining_session_id = o2.dining_session_id AND i.status<>'void'))
             ORDER BY CASE WHEN i.status='void' THEN 1 ELSE 0 END ASC, i.id DESC LIMIT 1`,
            [orderId, rid, orderId, orderId]
        )
    ]);

    const inv = invRows[0];
    return {
        success: true,
        order: {
            id: Number(o.id),
            orderNumber: o.order_number,
            orderType: o.fulfillment_type || o.order_type,
            deliveryAddress: o.delivery_address ?? null,
            source: o.source,
            status: o.status,
            cancelledReason: o.cancelled_reason ?? null,
            diningSessionId: o.dining_session_id ?? null,
            diningSessionNumber: o.dining_session_number ?? null,
            diningSessionStatus: o.dining_session_status ?? null,
            customerId: o.customer_id ?? null,
            customerName: o.customer_name ?? null,
            customerPhone: o.customer_phone ?? null,
            notes: o.notes ?? null,
            currency,
            subtotal: Number(o.subtotal),
            discountType: o.discount_type,
            discountValue: Number(o.discount_value),
            discountAmount: Number(o.discount_amount),
            serviceChargeAmount: Number(o.service_charge_amount),
            taxAmount: Number(o.tax_amount),
            grandTotal: Number(o.total_amount),
            createdAt: o.created_at != null ? String(o.created_at) : null,
            updatedAt: o.updated_at != null ? String(o.updated_at) : null,
            table:
                o.table_id !== null && o.table_id !== undefined
                    ? {
                          id: Number(o.table_id),
                          tableNumber: o.table_number,
                          capacity: Number(o.capacity),
                          locationLabel: o.location_label ?? null
                      }
                    : null,
            items: itemRows.map((i) => ({
                id: Number(i.id),
                menuItemId: Number(i.menu_item_id),
                name: i.item_name_snapshot,
                unitPrice: Number(i.unit_price),
                unitModifierTotal: Number(i.unit_modifier_total),
                quantity: Number(i.quantity),
                lineTotal: Number(i.line_total),
                notes: i.item_notes ?? null,
                kitchenStatus: i.kitchen_status,
                kotBatch: Number(i.kot_batch),
                modifiers: itemMods.get(Number(i.id)) ?? []
            })),
            statusHistory: histRows.map((h) => ({
                oldStatus: h.old_status ?? null,
                newStatus: h.new_status,
                changedBy: h.changed_by ?? null,
                changedByName: h.actor_name ?? null,
                note: h.note ?? null,
                createdAt: h.created_at != null ? String(h.created_at) : null
            })),
            invoice: inv
                ? {
                      id: Number(inv.id),
                      invoiceNumber: inv.invoice_number,
                      diningSessionId: inv.dining_session_id ?? null,
                      status: inv.status,
                      totalAmount: Number(inv.total_amount),
                      issuedAt: inv.issued_at != null ? String(inv.issued_at) : null
                  }
                : null
        }
    };
}

function validateTransition(oldStatus, newStatus) {
    if (oldStatus === newStatus) throw new ConflictError("The order is already in that status.");
    if (oldStatus === "completed" || oldStatus === "cancelled") {
        throw new ConflictError("Completed or cancelled orders cannot change status.");
    }
    const allowed = {
        pending: new Set(["accepted", "cancelled"]),
        accepted: new Set(["preparing", "cancelled"]),
        preparing: new Set(["ready", "cancelled"]),
        ready: new Set(["completed", "cancelled"])
    }[oldStatus];
    if (!allowed || !allowed.has(newStatus)) {
        throw new ConflictError(`Invalid status transition from ${oldStatus} to ${newStatus}.`);
    }
}

export async function updateOrderStatus(user, orderId, body, ip) {
    const rid = restaurantId(user);
    const newStatus = requiredString(body, "status", 20);
    const reason = optionalString(body, "reason", 255);
    const note = optionalString(body, "note", 255) ?? reason;
    if (!VALID_STATUSES.has(newStatus)) throw new BadRequestError("Invalid order status.");
    if (newStatus === "cancelled" && user.role === "kitchen_staff") {
        throw new SecurityError("Kitchen staff cannot cancel orders.");
    }

    const data = await db.withTransaction(async (tx) => {
        const rows = await tx.query(
            `SELECT o.branch_id, o.status, o.table_id, o.dining_session_id, o.order_number, t.table_number
             FROM orders o LEFT JOIN dining_tables t ON t.id = o.table_id
             WHERE o.id=? AND o.restaurant_id=? FOR UPDATE`,
            [orderId, rid]
        );
        if (rows.length === 0) throw new NotFoundError("Order not found.");
        const row = rows[0];
        const branchId = row.branch_id ?? null;
        ensureBranchAccess(user, branchId);
        const oldStatus = row.status;
        const tableId = row.table_id ?? null;
        const tableNumber = row.table_number ?? null;
        const diningSessionId = row.dining_session_id ?? null;
        const orderNumber = row.order_number;

        validateTransition(oldStatus, newStatus);

        if (newStatus === "cancelled") {
            const invChk = await tx.query(
                "SELECT i.id FROM invoices i LEFT JOIN invoice_orders io ON io.invoice_id = i.id WHERE i.restaurant_id=? AND i.status<>'void' AND (i.order_id=? OR io.order_id=?) LIMIT 1",
                [rid, orderId, orderId]
            );
            if (invChk.length > 0) {
                throw new ConflictError(
                    "Cannot cancel an order that is included on an active invoice. Void or refund the invoice first."
                );
            }
        }

        await tx.exec(
            "UPDATE orders SET status=?, cancelled_reason=COALESCE(?, cancelled_reason), updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?",
            [newStatus, newStatus === "cancelled" && reason ? reason : null, orderId, rid]
        );
        await tx.exec("UPDATE order_items SET kitchen_status=? WHERE order_id=? AND kitchen_status<>'cancelled'", [
            newStatus,
            orderId
        ]);
        await tx.exec(
            "INSERT INTO order_status_history (order_id, old_status, new_status, changed_by, note) VALUES (?, ?, ?, ?, ?)",
            [orderId, oldStatus, newStatus, user.id, note]
        );

        if (newStatus === "accepted" || newStatus === "completed") {
            await deductRecipesForOrder(tx, rid, orderId, user.id);
        }

        if (newStatus === "cancelled") {
            if (diningSessionId !== null) {
                await cancelEmptySessionIfNeededInTx(tx, rid, diningSessionId, user.id, ip);
            } else if (tableId !== null) {
                const activeDs = await lockActiveSessionForTable(tx, rid, tableId);
                if (!activeDs) {
                    const openRows = await tx.query(
                        `SELECT COUNT(*) AS cnt FROM orders
                         WHERE table_id=? AND restaurant_id=? AND status<>'cancelled'
                           AND id NOT IN (SELECT i.order_id FROM invoices i WHERE i.restaurant_id=? AND i.status='paid')`,
                        [tableId, rid, rid]
                    );
                    if (Number(openRows[0]?.cnt ?? 0) === 0) {
                        const relStatus = await determineTableReleaseStatus(tx, rid, tableId);
                        await tx.exec(
                            "UPDATE dining_tables SET status=? WHERE id=? AND restaurant_id=? AND status='occupied'",
                            [relStatus, tableId, rid]
                        );
                    }
                }
            }
        }

        if (newStatus === "ready") {
            const readyTitle = tableNumber
                ? `Table ${tableNumber} · Order ${orderNumber} is ready`
                : `Order ${orderNumber} is ready`;
            const readyMsg = tableNumber
                ? `Kitchen marked order ${orderNumber} for Table ${tableNumber} ready to serve.`
                : `Kitchen marked order ${orderNumber} as ready for service.`;
            await notify(tx, rid, branchId, null, "waiter", "order_ready", readyTitle, readyMsg, tableId !== null ? "table" : "order", tableId !== null ? tableId : orderId);
            await notify(tx, rid, branchId, null, "cashier", "order_ready", readyTitle, readyMsg, "order", orderId);
        }
        await logAudit(
            tx,
            rid,
            branchId,
            user.id,
            newStatus === "cancelled" ? "order.cancelled" : "order.status_updated",
            "order",
            orderId,
            `${orderNumber}: ${oldStatus} -> ${newStatus}${note ? ` (${note})` : ""}`,
            ip
        );

        return { orderId, oldStatus, status: newStatus, newStatus, note };
    });
    return { success: true, message: "Order status updated", data };
}

async function insertInvoiceOrdersBatch(tx, invoiceId, orderIds) {
    for (const oid of orderIds) {
        await tx.exec("INSERT IGNORE INTO invoice_orders (invoice_id, order_id) VALUES (?, ?)", [invoiceId, oid]);
    }
}

async function persistFrozenInvoiceItemsForOrders(tx, invoiceId, orderIds) {
    for (const oid of orderIds) {
        const itemMods = await loadOrderItemModifiers(tx, oid);
        const oiRows = await tx.query(
            "SELECT id, item_name_snapshot, unit_price, unit_modifier_total, quantity, line_total FROM order_items WHERE order_id=? ORDER BY kot_batch ASC, id ASC",
            [oid]
        );
        for (const r of oiRows) {
            let name = r.item_name_snapshot;
            const mods = itemMods.get(Number(r.id));
            if (mods && mods.length > 0) {
                name = `${name} (${mods.map((m) => m.name).join(", ")})`;
                if (name.length > 140) name = name.slice(0, 140);
            }
            const effectiveUnitCents = toCents(r.unit_price) + toCents(r.unit_modifier_total);
            await tx.exec(
                "INSERT INTO invoice_items (invoice_id, item_name, quantity, unit_price, line_total) VALUES (?, ?, ?, ?, ?)",
                [invoiceId, name, Number(r.quantity), db.dec(centsToStr(effectiveUnitCents)), db.dec(r.line_total)]
            );
        }
    }
}

async function recordedPaidCentsForInvoice(tx, rid, invoiceId) {
    const rows = await tx.query(
        "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id=? AND restaurant_id=? AND status='recorded'",
        [invoiceId, rid]
    );
    return toCents(rows[0]?.paid ?? 0);
}

export async function loadInvoiceMapInTx(executor, rid, invoiceId) {
    const rows = await executor.query(
        `SELECT i.*, o.order_number, o.fulfillment_type, o.order_type,
                COALESCE(ds.guest_name, o.customer_name) AS effective_customer_name,
                COALESCE(ds.guest_phone, o.customer_phone) AS effective_customer_phone,
                ds.session_number AS dining_session_number, ds.status AS dining_session_status,
                t.id AS table_id, t.table_number, r.name AS restaurant_name, r.currency_code,
                r.address AS restaurant_address, r.tax_number,
                COALESCE(rs.receipt_footer, 'Thank you for dining with us.') AS receipt_footer,
                COALESCE(rs.tax_name, 'Tax') AS tax_name
         FROM invoices i
         JOIN orders o ON o.id=i.order_id
         LEFT JOIN dining_sessions ds ON ds.id=i.dining_session_id
         JOIN restaurants r ON r.id=i.restaurant_id
         LEFT JOIN restaurant_settings rs ON rs.restaurant_id=r.id
         LEFT JOIN dining_tables t ON t.id=COALESCE(ds.table_id, o.table_id)
         WHERE i.id=? AND i.restaurant_id=? AND o.restaurant_id=?`,
        [invoiceId, rid, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Invoice not found.");
    const i = rows[0];

    const [ioRows, frozenItems, payRows] = await Promise.all([
        executor.query(
            "SELECT o.id, o.order_number, o.source, o.status, o.total_amount FROM invoice_orders io JOIN orders o ON o.id = io.order_id WHERE io.invoice_id=? AND o.restaurant_id=? ORDER BY o.id ASC",
            [invoiceId, rid]
        ),
        executor.query("SELECT item_name, unit_price, quantity, line_total FROM invoice_items WHERE invoice_id=? ORDER BY id", [
            invoiceId
        ]),
        executor.query(
            "SELECT id, payment_method, amount, reference_number, status, refund_reason, paid_at FROM payments WHERE invoice_id=? AND restaurant_id=? ORDER BY paid_at, id",
            [invoiceId, rid]
        )
    ]);

    const includedOrderIds = ioRows.map((r) => Number(r.id));
    if (includedOrderIds.length === 0 && i.order_id) includedOrderIds.push(Number(i.order_id));

    let items = frozenItems.map((it) => ({
        name: it.item_name,
        unitPrice: Number(it.unit_price),
        quantity: Number(it.quantity),
        lineTotal: Number(it.line_total)
    }));
    if (items.length === 0) {
        const legacy = await executor.query(
            "SELECT oi.item_name_snapshot, oi.unit_price, oi.quantity, oi.line_total, oi.item_notes FROM order_items oi JOIN invoices i ON i.order_id=oi.order_id WHERE i.id=? AND i.restaurant_id=? ORDER BY oi.id",
            [invoiceId, rid]
        );
        items = legacy.map((it) => ({
            name: it.item_name_snapshot,
            unitPrice: Number(it.unit_price),
            quantity: Number(it.quantity),
            lineTotal: Number(it.line_total),
            notes: it.item_notes ?? null
        }));
    }

    let totalPaidCents = 0n;
    const payments = payRows.map((p) => {
        if (p.status === "recorded") totalPaidCents += toCents(p.amount);
        return {
            id: Number(p.id),
            paymentMethod: p.payment_method,
            amount: Number(p.amount),
            referenceNumber: p.reference_number ?? null,
            status: p.status,
            refundReason: p.refund_reason ?? null,
            paidAt: p.paid_at != null ? String(p.paid_at) : null
        };
    });

    const totalCents = toCents(i.total_amount);
    const outstandingCents = totalCents > totalPaidCents ? totalCents - totalPaidCents : 0n;

    return {
        id: Number(i.id),
        invoiceId: Number(i.id),
        invoiceNumber: i.invoice_number,
        orderId: Number(i.order_id),
        orderNumber: i.order_number,
        diningSessionId: i.dining_session_id ?? null,
        diningSessionNumber: i.dining_session_number ?? null,
        diningSessionStatus: i.dining_session_status ?? null,
        orderType: i.fulfillment_type || i.order_type,
        customerName: i.effective_customer_name ?? null,
        customerPhone: i.effective_customer_phone ?? null,
        restaurantName: i.restaurant_name,
        restaurantAddress: i.restaurant_address ?? null,
        taxNumber: i.tax_number ?? null,
        taxName: i.tax_name,
        receiptFooter: i.receipt_footer,
        currency: i.currency_code,
        subtotal: Number(i.subtotal),
        discountAmount: Number(i.discount_amount),
        serviceChargeAmount: Number(i.service_charge_amount),
        taxAmount: Number(i.tax_amount),
        totalAmount: Number(i.total_amount),
        status: i.status,
        voidReason: i.void_reason ?? null,
        issuedAt: i.issued_at != null ? String(i.issued_at) : null,
        table: i.table_id !== null && i.table_id !== undefined ? { id: Number(i.table_id), tableNumber: i.table_number } : null,
        includedOrderIds,
        includedOrders: ioRows.map((o) => ({
            id: Number(o.id),
            orderNumber: o.order_number,
            source: o.source,
            status: o.status,
            totalAmount: Number(o.total_amount)
        })),
        items,
        payments,
        totalPaid: centsToNumber(totalPaidCents),
        outstandingAmount: centsToNumber(outstandingCents)
    };
}

export async function createOrSyncForSessionInTx(tx, rid, expectedBranchId, userId, sessionId, body, ip) {
    const session = await lockSessionById(tx, rid, sessionId);
    if (expectedBranchId !== null && expectedBranchId !== session.branchId) {
        throw new AuthorizationError(403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
    }

    const ordRows = await tx.query(
        "SELECT id, subtotal, discount_amount FROM orders WHERE dining_session_id=? AND restaurant_id=? AND status<>'cancelled' ORDER BY id ASC FOR UPDATE",
        [sessionId, rid]
    );
    if (ordRows.length === 0) {
        throw new ConflictError("No non-cancelled orders exist in this dining session to bill.");
    }

    const orderIds = ordRows.map((r) => Number(r.id));
    let subtotalCents = 0n;
    let summedDiscountCents = 0n;
    for (const r of ordRows) {
        subtotalCents += toCents(r.subtotal);
        summedDiscountCents += toCents(r.discount_amount);
    }

    const invRows = await tx.query(
        "SELECT id, status, total_amount FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' ORDER BY id DESC LIMIT 1 FOR UPDATE",
        [sessionId, rid]
    );
    const existingInvoiceId = invRows.length > 0 ? Number(invRows[0].id) : null;
    const existingStatus = invRows.length > 0 ? invRows[0].status : null;
    const existingTotalCents = invRows.length > 0 ? toCents(invRows[0].total_amount) : null;

    const hasCustomDiscount = Boolean(body?.discount && typeof body.discount === "object" && !Array.isArray(body.discount));
    let discountType = "fixed";
    let discountValue = centsToNumber(summedDiscountCents < subtotalCents ? summedDiscountCents : subtotalCents);
    if (hasCustomDiscount) {
        discountType = requiredString(body.discount, "type", 20);
        discountValue = requiredDecimal(body.discount, "value", 2);
        validateMoney(discountValue, "Discount value");
        if (discountType !== "fixed" && discountType !== "percentage") {
            throw new BadRequestError("Discount type must be fixed or percentage.");
        }
    }

    const settings = await getSettings(tx, rid);
    const bill = calculateBill({
        subtotalCents,
        discountType,
        discountValue,
        taxRate: settings.taxRate,
        serviceRate: settings.serviceChargeRate
    });
    const newTotalCents = bill._cents.grandTotal;

    if (existingInvoiceId !== null) {
        const ioRows = await tx.query("SELECT order_id FROM invoice_orders WHERE invoice_id=?", [existingInvoiceId]);
        const currentBilled = new Set(ioRows.map((r) => Number(r.order_id)));
        const sameOrders = orderIds.length === currentBilled.size && orderIds.every((id) => currentBilled.has(id));
        const sameTotal = existingTotalCents !== null && existingTotalCents === newTotalCents;
        if ((sameOrders && sameTotal && !hasCustomDiscount) || existingStatus === "paid") {
            return loadInvoiceMapInTx(tx, rid, existingInvoiceId);
        }

        const alreadyPaidCents = await recordedPaidCentsForInvoice(tx, rid, existingInvoiceId);
        if (alreadyPaidCents > newTotalCents) {
            throw new ConflictError(
                `Cannot lower consolidated bill below already recorded payments (${centsToStr(alreadyPaidCents)}). Refund first.`
            );
        }
        const nextStatus =
            alreadyPaidCents >= newTotalCents && newTotalCents > 0n
                ? "paid"
                : alreadyPaidCents > 0n
                  ? "partially_paid"
                  : "unpaid";

        await tx.exec(
            "UPDATE invoices SET subtotal=?, discount_amount=?, service_charge_amount=?, tax_amount=?, total_amount=?, status=? WHERE id=? AND restaurant_id=?",
            [
                db.dec(centsToStr(bill._cents.subtotal)),
                db.dec(centsToStr(bill._cents.discountAmount)),
                db.dec(centsToStr(bill._cents.serviceChargeAmount)),
                db.dec(centsToStr(bill._cents.taxAmount)),
                db.dec(centsToStr(newTotalCents)),
                nextStatus,
                existingInvoiceId,
                rid
            ]
        );
        await insertInvoiceOrdersBatch(tx, existingInvoiceId, orderIds);
        await tx.exec("DELETE FROM invoice_items WHERE invoice_id=?", [existingInvoiceId]);
        await persistFrozenInvoiceItemsForOrders(tx, existingInvoiceId, orderIds);
        await syncInvoiceCustomerMetrics(tx, rid, existingInvoiceId);
        await logAudit(tx, rid, session.branchId, userId, "invoice.updated", "invoice", existingInvoiceId, `Updated consolidated invoice for dining session ${session.sessionNumber}`, ip);
        return loadInvoiceMapInTx(tx, rid, existingInvoiceId);
    }

    if (session.status !== "active") {
        throw new ConflictError("Cannot issue a new invoice for a closed or cancelled dining session.");
    }

    const prefRows = await tx.query("SELECT invoice_prefix FROM restaurant_settings WHERE restaurant_id=?", [rid]);
    const prefix = prefRows[0]?.invoice_prefix || "INV";
    const invoiceNumber = generateInvoiceNumber(prefix);
    const ins = await tx.exec(
        `INSERT INTO invoices (
            restaurant_id, branch_id, order_id, dining_session_id, active_session_id,
            invoice_number, subtotal, discount_amount, service_charge_amount, tax_amount,
            total_amount, status, issued_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', NOW())`,
        [
            rid,
            session.branchId,
            orderIds[0],
            sessionId,
            sessionId,
            invoiceNumber,
            db.dec(centsToStr(bill._cents.subtotal)),
            db.dec(centsToStr(bill._cents.discountAmount)),
            db.dec(centsToStr(bill._cents.serviceChargeAmount)),
            db.dec(centsToStr(bill._cents.taxAmount)),
            db.dec(centsToStr(newTotalCents))
        ]
    );
    const invoiceId = ins.insertId;
    await insertInvoiceOrdersBatch(tx, invoiceId, orderIds);
    await persistFrozenInvoiceItemsForOrders(tx, invoiceId, orderIds);
    await logAudit(
        tx,
        rid,
        session.branchId,
        userId,
        "invoice.created",
        "invoice",
        invoiceId,
        `Consolidated invoice ${invoiceNumber} issued for session ${session.sessionNumber} (${orderIds.length} order(s))`,
        ip
    );
    return loadInvoiceMapInTx(tx, rid, invoiceId);
}

async function createSingleInvoiceInTx(tx, rid, expectedBranchId, userId, orderId, ip) {
    const existing = await tx.query(
        "SELECT i.id FROM invoices i LEFT JOIN invoice_orders io ON io.invoice_id = i.id WHERE i.restaurant_id=? AND i.status<>'void' AND (i.order_id=? OR io.order_id=?) LIMIT 1",
        [rid, orderId, orderId]
    );
    if (existing.length > 0) throw new ConflictError("An active invoice already exists for this order.");

    const ordRows = await tx.query(
        "SELECT branch_id, order_number, status, subtotal, discount_amount, service_charge_amount, tax_amount, total_amount FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE",
        [orderId, rid]
    );
    if (ordRows.length === 0) throw new NotFoundError("Order not found.");
    const ord = ordRows[0];
    if (ord.status === "cancelled") throw new ConflictError("Cannot issue an invoice for a cancelled order.");
    const branchId = ord.branch_id ?? null;
    if (expectedBranchId !== null && expectedBranchId !== branchId) {
        throw new AuthorizationError(403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
    }

    const prefRows = await tx.query("SELECT invoice_prefix FROM restaurant_settings WHERE restaurant_id=?", [rid]);
    const prefix = prefRows[0]?.invoice_prefix || "INV";
    const invoiceNumber = generateInvoiceNumber(prefix);
    const ins = await tx.exec(
        `INSERT INTO invoices (
            restaurant_id, branch_id, order_id, invoice_number, subtotal, discount_amount,
            service_charge_amount, tax_amount, total_amount, status, issued_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'unpaid', NOW())`,
        [
            rid,
            branchId,
            orderId,
            invoiceNumber,
            db.dec(ord.subtotal),
            db.dec(ord.discount_amount),
            db.dec(ord.service_charge_amount),
            db.dec(ord.tax_amount),
            db.dec(ord.total_amount)
        ]
    );
    const invoiceId = ins.insertId;
    await insertInvoiceOrdersBatch(tx, invoiceId, [orderId]);
    await persistFrozenInvoiceItemsForOrders(tx, invoiceId, [orderId]);
    await logAudit(tx, rid, branchId, userId, "invoice.created", "invoice", invoiceId, `Invoice ${invoiceNumber} issued for order ${ord.order_number}`, ip);

    const total = Number(ord.total_amount);
    return {
        id: invoiceId,
        invoiceId,
        invoiceNumber,
        orderId,
        orderNumber: ord.order_number,
        status: "unpaid",
        totalAmount: total,
        outstandingAmount: total
    };
}

async function recordPaymentInTx(tx, rid, branchId, userId, invoiceId, method, amountCents, reference, closeSessionOnFullPay, ip) {
    const invRows = await tx.query(
        "SELECT order_id, dining_session_id, branch_id, total_amount, status FROM invoices WHERE id=? AND restaurant_id=? FOR UPDATE",
        [invoiceId, rid]
    );
    if (invRows.length === 0) throw new NotFoundError("Invoice not found.");
    const inv = invRows[0];
    const invBranchId = inv.branch_id ?? null;
    if (branchId !== null && branchId !== invBranchId) {
        throw new AuthorizationError(403, "BRANCH_FORBIDDEN", "Access to another branch's records is forbidden");
    }
    if (inv.status === "void") throw new ConflictError("Payments cannot be recorded on a void invoice.");
    if (inv.status === "paid") throw new ConflictError("This invoice is already paid in full.");

    const totalCents = toCents(inv.total_amount);
    const paidCents = await recordedPaidCentsForInvoice(tx, rid, invoiceId);
    const outstandingCents = totalCents - paidCents;
    if (amountCents > outstandingCents) {
        throw new ConflictError("Payment amount exceeds the outstanding balance.");
    }

    const effectiveBranch = invBranchId ?? branchId;
    const payRes = await tx.exec(
        `INSERT INTO payments (
            restaurant_id, branch_id, invoice_id, payment_method, amount,
            reference_number, status, received_by, paid_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'recorded', ?, NOW())`,
        [rid, effectiveBranch, invoiceId, method, db.dec(centsToStr(amountCents)), reference, userId]
    );
    const paymentId = payRes.insertId;

    const newPaidCents = paidCents + amountCents;
    const newStatus = newPaidCents >= totalCents ? "paid" : newPaidCents > 0n ? "partially_paid" : "unpaid";
    await tx.exec("UPDATE invoices SET status=? WHERE id=? AND restaurant_id=?", [newStatus, invoiceId, rid]);
    await syncInvoiceCustomerMetrics(tx, rid, invoiceId);

    const diningSessionId = inv.dining_session_id ?? null;
    let sessionClosed = false;
    if (newStatus === "paid" && diningSessionId !== null && closeSessionOnFullPay) {
        await closeSessionAfterSettlementInTx(tx, rid, diningSessionId, userId, ip);
        sessionClosed = true;
    }

    await logAudit(tx, rid, effectiveBranch, userId, "payment.recorded", "payment", paymentId, `Recorded ${method} payment of ${centsToStr(amountCents)} on invoice #${invoiceId}`, ip);
    return {
        paymentId,
        paymentMethod: method,
        amount: centsToNumber(amountCents),
        totalPaid: centsToNumber(newPaidCents),
        outstandingAmount: centsToNumber(totalCents - newPaidCents),
        invoiceStatus: newStatus,
        diningSessionId,
        diningSessionClosed: sessionClosed,
        tableReleased: sessionClosed
    };
}

async function createAndPayInTx(tx, rid, branchId, userId, orderId, diningSessionId, paymentMethod, reference, ip) {
    const invoice =
        diningSessionId !== null
            ? await createOrSyncForSessionInTx(tx, rid, branchId, userId, diningSessionId, null, ip)
            : await createSingleInvoiceInTx(tx, rid, branchId, userId, orderId, ip);
    const invoiceId = invoice.invoiceId;
    const totalCents = toCents(invoice.totalAmount);
    if (totalCents > 0n) {
        const pay = await recordPaymentInTx(
            tx,
            rid,
            branchId,
            userId,
            invoiceId,
            paymentMethod,
            totalCents,
            reference,
            diningSessionId === null,
            ip
        );
        invoice.status = pay.invoiceStatus;
        invoice.totalPaid = pay.totalPaid;
        invoice.outstandingAmount = pay.outstandingAmount;
        invoice.paymentId = pay.paymentId;
    }
    return invoice;
}

export async function recordCustomerPaymentInTx(
    tx,
    { rid, branchId, diningSessionId, orderId, paymentMethod, amountCents, payFullRemaining, reference, ip }
) {
    const effectiveBranch = branchId ?? null;
    let invoice = null;

    if (diningSessionId !== null) {
        const dsRows = await tx.query(
            "SELECT status FROM dining_sessions WHERE id=? AND restaurant_id=? FOR UPDATE",
            [diningSessionId, rid]
        );
        if (dsRows.length === 0) throw new NotFoundError("Dining session not found.");
        const invExisting = await tx.query(
            "SELECT id, status FROM invoices WHERE dining_session_id=? AND restaurant_id=? AND status<>'void' ORDER BY id DESC LIMIT 1 FOR UPDATE",
            [diningSessionId, rid]
        );
        if (dsRows[0].status !== "active") {
            const existingId = invExisting.length > 0 ? Number(invExisting[0].id) : null;
            const existingPaid = existingId !== null ? await recordedPaidCentsForInvoice(tx, rid, existingId) : 0n;
            return {
                alreadySettled: true,
                paymentId: null,
                paymentMethod,
                amount: 0,
                totalPaid: centsToNumber(existingPaid),
                outstandingAmount: 0,
                invoiceId: existingId,
                invoiceStatus: existingId !== null ? invExisting[0].status : "paid",
                diningSessionId,
                diningSessionClosed: true,
                tableReleased: true
            };
        }
        invoice = await createOrSyncForSessionInTx(tx, rid, effectiveBranch, null, diningSessionId, null, ip);
    } else if (orderId !== null) {
        const existing = await tx.query(
            "SELECT i.id FROM invoices i LEFT JOIN invoice_orders io ON io.invoice_id = i.id WHERE i.restaurant_id=? AND i.status<>'void' AND (i.order_id=? OR io.order_id=?) LIMIT 1 FOR UPDATE",
            [rid, orderId, orderId]
        );
        invoice =
            existing.length > 0
                ? await loadInvoiceMapInTx(tx, rid, Number(existing[0].id))
                : await createSingleInvoiceInTx(tx, rid, effectiveBranch, null, orderId, ip);
    } else {
        throw new BadRequestError("No active dining session or order found for payment.");
    }

    const invoiceId = invoice.invoiceId ?? invoice.id;
    const totalCents = toCents(invoice.totalAmount);
    const paidCents = await recordedPaidCentsForInvoice(tx, rid, invoiceId);
    const outstandingCents = totalCents - paidCents;

    if (invoice.status === "paid" || outstandingCents <= 0n) {
        let sessionClosed = false;
        if (diningSessionId !== null) {
            await closeSessionAfterSettlementInTx(tx, rid, diningSessionId, null, ip);
            sessionClosed = true;
        }
        return {
            alreadySettled: true,
            paymentId: null,
            paymentMethod,
            amount: 0,
            totalPaid: centsToNumber(paidCents),
            outstandingAmount: 0,
            invoiceId,
            invoiceStatus: "paid",
            diningSessionId,
            diningSessionClosed: sessionClosed,
            tableReleased: sessionClosed
        };
    }

    const payCents =
        payFullRemaining || amountCents == null
            ? outstandingCents
            : amountCents <= outstandingCents
              ? amountCents
              : outstandingCents;

    if (payCents <= 0n) {
        throw new ConflictError("Remaining bill balance is already zero.");
    }

    const pay = await recordPaymentInTx(
        tx,
        rid,
        effectiveBranch,
        null,
        invoiceId,
        paymentMethod,
        payCents,
        reference,
        true,
        ip
    );
    return {
        alreadySettled: false,
        ...pay,
        invoiceId
    };
}

async function getBootstrap(user) {
    const rid = restaurantId(user);
    const branchId = scopedBranchId(user);
    const restRows = await db.query(
        `SELECT r.name, r.currency_code,
                COALESCE(rs.tax_name, 'Tax') AS tax_name,
                COALESCE(rs.tax_rate, 0) AS tax_rate,
                COALESCE(rs.service_charge_rate, 0) AS service_charge_rate,
                COALESCE(rs.invoice_prefix, 'INV') AS invoice_prefix,
                COALESCE(rs.receipt_footer, 'Thank you for dining with us.') AS receipt_footer,
                COALESCE(rs.order_types_enabled, 'dine_in,takeaway,delivery') AS order_types_enabled,
                COALESCE(rs.timezone, 'Asia/Kolkata') AS timezone
         FROM restaurants r LEFT JOIN restaurant_settings rs ON rs.restaurant_id=r.id
         WHERE r.id=? AND r.status='active'`,
        [rid]
    );
    if (restRows.length === 0) throw new SecurityError("Restaurant not found or inactive.");
    const rr = restRows[0];
    const tz = await restaurantZone(db, rid);
    const today = todayInZone(tz);

    const [catRows, modifiersByItem, menuRows, tableRows] = await Promise.all([
        db.query("SELECT id,name,description,display_order FROM categories WHERE restaurant_id=? AND is_active=1 ORDER BY display_order ASC,name ASC", [rid]),
        loadModifiers(db, rid),
        db.query(
            `SELECT m.id,m.category_id,m.name,m.description,m.image_path,m.price,m.preparation_minutes
             FROM menu_items m JOIN categories c ON c.id=m.category_id
             WHERE m.restaurant_id=? AND m.is_available=1 AND m.is_active=1 AND c.is_active=1
             ORDER BY c.display_order ASC,m.name ASC`,
            [rid]
        ),
        db.query(
            `SELECT t.id, t.table_number, t.capacity, t.location_label, t.status,
                    ds.id AS active_session_id,
                    ds.session_number AS active_session_number,
                    ds.guest_name AS active_guest_name,
                    ds.guest_phone AS active_guest_phone,
                    ds.opened_at AS active_session_opened_at,
                    (SELECT COUNT(*) FROM orders o WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id AND o.status<>'cancelled') AS active_order_count,
                    (SELECT COALESCE(SUM(o.total_amount),0) FROM orders o WHERE o.dining_session_id=ds.id AND o.restaurant_id=t.restaurant_id AND o.status<>'cancelled') AS session_bill_total,
                    inv.id AS active_invoice_id,
                    inv.invoice_number AS active_invoice_number,
                    inv.status AS active_invoice_status,
                    inv.total_amount AS active_invoice_total,
                    COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.invoice_id=inv.id AND p.restaurant_id=t.restaurant_id AND p.status='recorded'), 0) AS active_invoice_paid,
                    (SELECT CONCAT(r.customer_name, ' · ', TIME_FORMAT(r.reservation_time, '%H:%i'))
                     FROM reservations r WHERE r.restaurant_id=t.restaurant_id AND r.table_id=t.id AND r.reservation_date=? AND r.status IN ('confirmed','seated')
                     ORDER BY r.reservation_time ASC LIMIT 1) AS reservation_summary
             FROM dining_tables t
             LEFT JOIN dining_sessions ds ON ds.active_table_id = t.id AND ds.status = 'active'
             LEFT JOIN invoices inv ON inv.active_session_id = ds.id AND inv.status <> 'void'
             WHERE t.restaurant_id=? AND t.status<>'inactive' ${branchId !== null ? "AND t.branch_id=?" : ""}
             ORDER BY t.table_number ASC`,
            branchId !== null ? [db.sqlDate(today), rid, branchId] : [db.sqlDate(today), rid]
        )
    ]);

    return {
        success: true,
        activeBranchId: branchId,
        restaurant: {
            name: rr.name,
            currency: rr.currency_code,
            taxName: rr.tax_name,
            taxRate: Number(rr.tax_rate),
            serviceChargeRate: Number(rr.service_charge_rate),
            invoicePrefix: rr.invoice_prefix,
            receiptFooter: rr.receipt_footer,
            orderTypesEnabled: rr.order_types_enabled,
            timezone: rr.timezone
        },
        categories: catRows.map((c) => ({
            id: Number(c.id),
            name: c.name,
            description: c.description ?? null,
            displayOrder: Number(c.display_order)
        })),
        menuItems: menuRows.map((m) => ({
            id: Number(m.id),
            categoryId: Number(m.category_id),
            name: m.name,
            description: m.description ?? null,
            imagePath: m.image_path ?? null,
            price: Number(m.price),
            preparationMinutes: m.preparation_minutes ?? null,
            modifiers: modifiersByItem.get(Number(m.id)) ?? []
        })),
        tables: tableRows.map((t) => {
            const invId = t.active_invoice_id ?? null;
            let activeInvoiceTotal = null;
            let activeInvoicePaid = null;
            let outstandingAmount = null;
            if (invId !== null) {
                const totC = toCents(t.active_invoice_total);
                const paidC = toCents(t.active_invoice_paid);
                activeInvoiceTotal = centsToNumber(totC);
                activeInvoicePaid = centsToNumber(paidC);
                outstandingAmount = centsToNumber(totC > paidC ? totC - paidC : 0n);
            }
            return {
                id: Number(t.id),
                tableNumber: t.table_number,
                capacity: Number(t.capacity),
                locationLabel: t.location_label ?? null,
                status: t.status,
                activeSessionId: t.active_session_id ?? null,
                activeSessionNumber: t.active_session_number ?? null,
                guestName: t.active_guest_name ?? null,
                guestPhone: t.active_guest_phone ?? null,
                sessionOpenedAt: t.active_session_opened_at != null ? String(t.active_session_opened_at) : null,
                activeOrderCount: Number(t.active_order_count ?? 0),
                sessionBillTotal: Number(t.session_bill_total ?? 0),
                activeInvoiceId: invId,
                activeInvoiceNumber: t.active_invoice_number ?? null,
                activeInvoiceStatus: t.active_invoice_status ?? null,
                activeInvoiceTotal,
                activeInvoicePaid,
                outstandingAmount,
                reservationSummary: t.reservation_summary ?? null
            };
        })
    };
}

function classifyRoute(pathname) {
    if (pathname === "/api/pos/bootstrap") return { permission: "orders.manage", roles: POS_ROLES, methods: ["GET"] };
    if (pathname === "/api/pos/orders") return { permission: "orders.manage", roles: POS_ROLES, methods: ["POST", "GET"] };
    const segs = pathname.split("/");
    if (segs.length === 6 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "tables") {
        parseId(segs[4]);
        if (segs[5] === "active-session") return { permission: "orders.manage", roles: POS_ROLES, methods: ["GET"] };
        if (segs[5] === "verify-reservation") return { permission: "orders.manage", roles: POS_ROLES, methods: ["POST"] };
        return null;
    }
    if (segs.length === 5 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "dining-sessions") {
        parseId(segs[4]);
        return { permission: "orders.manage", roles: POS_ROLES, methods: ["GET"] };
    }
    if (segs.length === 6 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "dining-sessions") {
        parseId(segs[4]);
        if (segs[5] === "items") return { permission: "orders.manage", roles: POS_ROLES, methods: ["POST"] };
        if (segs[5] === "invoice") return { permission: "billing.manage", roles: POS_ROLES, methods: ["POST"] };
        if (segs[5] === "close") return { permission: "billing.manage", roles: POS_ROLES, methods: ["POST"] };
        if (segs[5] === "transfer") return { permission: "orders.manage", roles: POS_ROLES, methods: ["POST"] };
        return null;
    }
    if (segs.length === 6 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "orders") {
        parseId(segs[4]);
        if (segs[5] === "status" || segs[5] === "items") return { permission: "orders.manage", roles: POS_ROLES, methods: ["POST"] };
        if (segs[5] === "invoice") return { permission: "billing.manage", roles: POS_ROLES, methods: ["POST"] };
        return null;
    }
    if (segs.length === 5 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "orders") {
        parseId(segs[4]);
        return { permission: "orders.manage", roles: POS_ROLES, methods: ["GET"] };
    }
    if (segs.length === 6 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "invoices") {
        parseId(segs[4]);
        if (segs[5] === "payments") return { permission: "billing.manage", roles: POS_ROLES, methods: ["POST"] };
        if (segs[5] === "void") return { permission: "billing.refund_void", roles: new Set(["restaurant_admin"]), methods: ["POST"] };
        return null;
    }
    if (segs.length === 5 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "invoices") {
        parseId(segs[4]);
        return { permission: "billing.manage", roles: POS_ROLES, methods: ["GET"] };
    }
    if (segs.length === 6 && segs[1] === "api" && segs[2] === "pos" && segs[3] === "payments") {
        parseId(segs[4]);
        if (segs[5] === "refund") return { permission: "billing.refund_void", roles: new Set(["restaurant_admin"]), methods: ["POST"] };
        return null;
    }
    return null;
}

export async function handlePos(req, res) {
    let route;
    try {
        route = classifyRoute(req.pathname);
    } catch (err) {
        sendError(req, res, 400, "INVALID_REQUEST", err.message);
        return;
    }
    if (!route) {
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "POS endpoint not found");
        return;
    }
    if (!preflightOrRejectOrigin(req, res, `${route.methods.join(", ")}, OPTIONS`)) return;

    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, route.roles, route.permission, true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (req.pathname === "/api/pos/bootstrap") {
            sendJson(req, res, 200, await getBootstrap(user));
            return;
        }
        const body = method === "POST" ? await readJsonObject(req) : null;

        if (req.pathname === "/api/pos/orders" && method === "POST") {
            sendJson(req, res, 201, await createOrderInternal(rid, activeBranchId(user), user.id, null, null, "pos", body, ip));
            return;
        }
        if (req.pathname === "/api/pos/orders" && method === "GET") {
            const branchId = scopedBranchId(user);
            const page = queryInt(req.searchParams, "page", 1);
            const limit = Math.min(queryInt(req.searchParams, "limit", 20), 100);
            const offset = (page - 1) * limit;
            const search = optionalQuery(req.searchParams, "search");
            const status = allowedQuery(req.searchParams, "status", VALID_STATUSES);
            const orderType = allowedQuery(req.searchParams, "orderType", VALID_ORDER_TYPES);
            const from = dateQuery(req.searchParams, "from");
            const to = dateQuery(req.searchParams, "to");
            if (from && to && from > to) throw new BadRequestError("From date cannot be after to date.");

            let where = "FROM orders o LEFT JOIN dining_tables t ON t.id=o.table_id WHERE o.restaurant_id=?";
            const params = [rid];
            if (branchId !== null) { where += " AND o.branch_id=?"; params.push(branchId); }
            if (search) {
                where += " AND (o.order_number LIKE ? OR o.customer_name LIKE ? OR o.customer_phone LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like, like);
            }
            if (status) { where += " AND o.status=?"; params.push(status); }
            if (orderType) { where += " AND o.fulfillment_type=?"; params.push(orderType); }
            if (from) { where += " AND o.created_at>=?"; params.push(`${from} 00:00:00`); }
            if (to) {
                const nextDay = new Date(`${to}T00:00:00Z`);
                nextDay.setUTCDate(nextDay.getUTCDate() + 1);
                where += " AND o.created_at<?";
                params.push(`${nextDay.toISOString().slice(0, 10)} 00:00:00`);
            }
            const currency = await restaurantCurrency(db, rid);
            const total = Number((await db.query(`SELECT COUNT(*) AS cnt ${where}`, params))[0]?.cnt ?? 0);
            const rows = await db.query(
                `SELECT o.id, o.order_number, o.order_type, o.fulfillment_type, o.source, o.status,
                        o.dining_session_id, o.customer_name, o.customer_phone, o.subtotal, o.discount_amount,
                        o.service_charge_amount, o.tax_amount, o.total_amount,
                        o.created_at, o.updated_at, t.id AS table_id, t.table_number
                 ${where} ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?`,
                [...params, limit, offset]
            );
            sendJson(req, res, 200, {
                success: true,
                currency,
                orders: rows.map((r) => ({
                    id: Number(r.id),
                    orderNumber: r.order_number,
                    orderType: r.fulfillment_type || r.order_type,
                    source: r.source,
                    status: r.status,
                    diningSessionId: r.dining_session_id ?? null,
                    customerName: r.customer_name ?? null,
                    customerPhone: r.customer_phone ?? null,
                    subtotal: Number(r.subtotal),
                    discountAmount: Number(r.discount_amount),
                    serviceChargeAmount: Number(r.service_charge_amount),
                    taxAmount: Number(r.tax_amount),
                    grandTotal: Number(r.total_amount),
                    currency,
                    createdAt: r.created_at != null ? String(r.created_at) : null,
                    updatedAt: r.updated_at != null ? String(r.updated_at) : null,
                    table: r.table_id !== null && r.table_id !== undefined ? { id: Number(r.table_id), tableNumber: r.table_number } : null
                })),
                pagination: { page, limit, total, totalPages: total === 0 ? 0 : Math.ceil(total / limit) }
            });
            return;
        }

        const segs = req.pathname.split("/");
        if (segs.length === 6 && segs[3] === "tables" && segs[5] === "active-session" && method === "GET") {
            sendJson(req, res, 200, await getTableActiveSession(user, parseId(segs[4])));
            return;
        }
        if (segs.length === 6 && segs[3] === "tables" && segs[5] === "verify-reservation" && method === "POST") {
            const tableId = parseId(segs[4]);
            const phone = requiredString(body, "customerPhone", 30);
            const verified = await verifyTableReservationPhone(db, rid, tableId, phone);
            ensureBranchAccess(user, verified.branchId);
            sendJson(req, res, 200, { success: true, data: verified });
            return;
        }
        if (segs.length === 5 && segs[3] === "dining-sessions" && method === "GET") {
            sendJson(req, res, 200, await getSessionDetail(user, parseId(segs[4])));
            return;
        }
        if (segs.length === 6 && segs[3] === "dining-sessions" && segs[5] === "items" && method === "POST") {
            sendJson(req, res, 200, await addItemsToSession(user, parseId(segs[4]), body, ip));
            return;
        }
        if (segs.length === 6 && segs[3] === "dining-sessions" && segs[5] === "invoice" && method === "POST") {
            const sessionId = parseId(segs[4]);
            const data = await db.withTransaction((tx) =>
                createOrSyncForSessionInTx(tx, rid, activeBranchId(user), user.id, sessionId, body, ip)
            );
            sendJson(req, res, 201, { success: true, message: "Consolidated invoice generated", data });
            return;
        }
        if (segs.length === 6 && segs[3] === "dining-sessions" && segs[5] === "close" && method === "POST") {
            sendJson(req, res, 200, await closeSession(user, parseId(segs[4]), ip));
            return;
        }
        if (segs.length === 6 && segs[3] === "dining-sessions" && segs[5] === "transfer" && method === "POST") {
            sendJson(req, res, 200, await transferSessionTable(user, parseId(segs[4]), body, ip));
            return;
        }
        if (segs.length === 5 && segs[3] === "orders" && method === "GET") {
            const orderId = parseId(segs[4]);
            const brRows = await db.query("SELECT branch_id FROM orders WHERE id=? AND restaurant_id=?", [orderId, rid]);
            if (brRows.length === 0) throw new NotFoundError("Order not found.");
            ensureBranchAccess(user, brRows[0].branch_id ?? null);
            sendJson(req, res, 200, await getOrderDetailInTx(db, rid, orderId));
            return;
        }
        if (segs.length === 6 && segs[3] === "orders" && segs[5] === "status" && method === "POST") {
            sendJson(req, res, 200, await updateOrderStatus(user, parseId(segs[4]), body, ip));
            return;
        }
        if (segs.length === 6 && segs[3] === "orders" && segs[5] === "items" && method === "POST") {
            const orderId = parseId(segs[4]);
            const items = body.items;
            if (!Array.isArray(items) || items.length === 0) throw new BadRequestError("At least one menu item is required.");
            const requestedLines = parseRequestedLines(items);
            const detail = await db.withTransaction(async (tx) => {
                const ord = await tx.query("SELECT branch_id FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE", [orderId, rid]);
                if (ord.length === 0) throw new NotFoundError("Order not found.");
                ensureBranchAccess(user, ord[0].branch_id ?? null);
                await appendLinesInTx(tx, rid, scopedBranchId(user), user.id, orderId, requestedLines, ip);
                return getOrderDetailInTx(tx, rid, orderId);
            });
            sendJson(req, res, 200, detail);
            return;
        }
        if (segs.length === 6 && segs[3] === "orders" && segs[5] === "invoice" && method === "POST") {
            const orderId = parseId(segs[4]);
            const expectedBranch = activeBranchId(user);
            const out = await db.withTransaction(async (tx) => {
                const ord = await tx.query("SELECT branch_id, dining_session_id FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE", [orderId, rid]);
                if (ord.length === 0) throw new NotFoundError("Order not found.");
                ensureBranchAccess(user, ord[0].branch_id ?? null);
                const dsId = ord[0].dining_session_id ?? null;
                const data = dsId !== null
                    ? await createOrSyncForSessionInTx(tx, rid, expectedBranch, user.id, dsId, null, ip)
                    : await createSingleInvoiceInTx(tx, rid, expectedBranch, user.id, orderId, ip);
                return {
                    success: true,
                    message: dsId !== null ? "Consolidated session invoice ready" : "Invoice created successfully",
                    data
                };
            });
            sendJson(req, res, 201, out);
            return;
        }
        if (segs.length === 5 && segs[3] === "invoices" && method === "GET") {
            const invoiceId = parseId(segs[4]);
            const brRows = await db.query("SELECT branch_id FROM invoices WHERE id=? AND restaurant_id=?", [invoiceId, rid]);
            if (brRows.length === 0) throw new NotFoundError("Invoice not found.");
            ensureBranchAccess(user, brRows[0].branch_id ?? null);
            sendJson(req, res, 200, { success: true, invoice: await loadInvoiceMapInTx(db, rid, invoiceId) });
            return;
        }
        if (segs.length === 6 && segs[3] === "invoices" && segs[5] === "payments" && method === "POST") {
            const invoiceId = parseId(segs[4]);
            const payMethod = requiredString(body, "paymentMethod", 20);
            if (!["cash", "upi", "card", "other"].includes(payMethod)) {
                throw new BadRequestError("Payment method must be cash, upi, card, or other.");
            }
            const amount = requiredDecimal(body, "amount", 2);
            const amountCents = parseMoneyToCents(amount, "Payment amount");
            if (amountCents <= 0n) throw new SemanticValidationError("Payment amount must be greater than zero.");
            const reference = optionalString(body, "referenceNumber", 100);
            const data = await db.withTransaction((tx) =>
                recordPaymentInTx(tx, rid, activeBranchId(user), user.id, invoiceId, payMethod, amountCents, reference, true, ip)
            );
            sendJson(req, res, 201, { success: true, message: "Payment recorded successfully", data });
            return;
        }
        if (segs.length === 6 && segs[3] === "invoices" && segs[5] === "void" && method === "POST") {
            const invoiceId = parseId(segs[4]);
            const reason = requiredString(body, "reason", 255);
            const out = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id, status FROM invoices WHERE id=? AND restaurant_id=? FOR UPDATE", [invoiceId, rid]);
                if (chk.length === 0) throw new NotFoundError("Invoice not found.");
                const branchId = chk[0].branch_id ?? null;
                ensureBranchAccess(user, branchId);
                if (chk[0].status === "void") throw new ConflictError("Invoice is already void.");
                const payCnt = Number(
                    (await tx.query("SELECT COUNT(*) AS cnt FROM payments WHERE invoice_id=? AND restaurant_id=? AND status='recorded'", [invoiceId, rid]))[0]?.cnt ?? 0
                );
                if (payCnt > 0) throw new ConflictError("Refund recorded payments before voiding this invoice.");
                await tx.exec(
                    "UPDATE invoices SET status='void', active_session_id=NULL, void_reason=?, voided_by=?, voided_at=NOW() WHERE id=? AND restaurant_id=?",
                    [reason, user.id, invoiceId, rid]
                );
                await syncInvoiceCustomerMetrics(tx, rid, invoiceId);
                await logAudit(tx, rid, branchId, user.id, "invoice.voided", "invoice", invoiceId, `Invoice voided: ${reason}`, ip);
                return { success: true, invoice: await loadInvoiceMapInTx(tx, rid, invoiceId) };
            });
            sendJson(req, res, 200, out);
            return;
        }
        if (segs.length === 6 && segs[3] === "payments" && segs[5] === "refund" && method === "POST") {
            const paymentId = parseId(segs[4]);
            const reason = requiredString(body, "reason", 255);
            const out = await db.withTransaction(async (tx) => {
                const pRows = await tx.query("SELECT invoice_id, branch_id, amount, status FROM payments WHERE id=? AND restaurant_id=? FOR UPDATE", [paymentId, rid]);
                if (pRows.length === 0) throw new NotFoundError("Payment not found.");
                const p = pRows[0];
                const invoiceId = Number(p.invoice_id);
                const branchId = p.branch_id ?? null;
                ensureBranchAccess(user, branchId);
                if (p.status !== "recorded") throw new ConflictError("Only recorded payments can be refunded.");
                await tx.exec("UPDATE payments SET status='refunded', refund_reason=?, refunded_by=?, refunded_at=NOW() WHERE id=? AND restaurant_id=?", [
                    reason,
                    user.id,
                    paymentId,
                    rid
                ]);
                const invRows = await tx.query("SELECT total_amount, status FROM invoices WHERE id=? AND restaurant_id=? FOR UPDATE", [invoiceId, rid]);
                if (invRows.length > 0 && invRows[0].status !== "void") {
                    const totalCents = toCents(invRows[0].total_amount);
                    const remCents = await recordedPaidCentsForInvoice(tx, rid, invoiceId);
                    const newInvStatus = remCents >= totalCents && totalCents > 0n ? "paid" : remCents > 0n ? "partially_paid" : "unpaid";
                    await tx.exec("UPDATE invoices SET status=? WHERE id=? AND restaurant_id=?", [newInvStatus, invoiceId, rid]);
                    await syncInvoiceCustomerMetrics(tx, rid, invoiceId);
                }
                await logAudit(tx, rid, branchId, user.id, "payment.refunded", "payment", paymentId, `Refunded ${p.amount}: ${reason}`, ip);
                return { success: true, invoice: await loadInvoiceMapInTx(tx, rid, invoiceId) };
            });
            sendJson(req, res, 200, out);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "POS endpoint not found");
    } catch (err) {
        if (err?.sqlState === "23000" && req.pathname.endsWith("/invoice")) {
            sendError(req, res, 409, "CONFLICT", "An active invoice already exists for this order or session.");
            return;
        }
        handleException(req, res, "pos.request.failed", err);
    }
}
