import crypto from "node:crypto";
import * as db from "../db.js";
import {
    calculateBill,
    centsToDecimalString,
    centsToNumber,
    parseMoneyToCents
} from "./billing.js";
import {
    BadRequestError,
    ConflictError,
    NotFoundError,
    SemanticValidationError
} from "./errors.js";
import {
    allowedQuery,
    dateQuery,
    optionalQuery,
    optionalString,
    queryInt,
    requiredDecimal,
    requiredPositiveId,
    requiredPositiveInteger,
    requiredString
} from "./validation.js";

const VALID_STATUSES = new Set([
    "pending",
    "accepted",
    "preparing",
    "ready",
    "completed",
    "cancelled"
]);
const VALID_ORDER_TYPES = new Set(["dine_in", "takeaway"]);
const VALID_PAYMENT_METHODS = new Set(["cash", "upi", "card", "other"]);

function ts(val) {
    return val === null || val === undefined ? null : String(val);
}

function randomCode8() {
    return crypto.randomBytes(4).toString("hex").toUpperCase();
}

function todayYyyymmdd() {
    return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

export async function getBootstrap(restaurantId) {
    const restRows = await db.query(
        `SELECT r.name, r.currency_code,
                COALESCE(rs.tax_name, 'Tax') AS tax_name,
                COALESCE(rs.tax_rate, 0) AS tax_rate,
                COALESCE(rs.service_charge_rate, 0) AS service_charge_rate,
                COALESCE(rs.invoice_prefix, 'INV') AS invoice_prefix
         FROM restaurants r
         LEFT JOIN restaurant_settings rs ON rs.restaurant_id=r.id
         WHERE r.id=? AND r.status='active'`,
        [restaurantId]
    );
    if (restRows.length === 0) {
        const err = new Error("Restaurant not found or inactive.");
        err.isSecurity = true;
        throw err;
    }
    const r = restRows[0];
    const restaurant = {
        name: r.name,
        currency: r.currency_code,
        taxName: r.tax_name,
        taxRate: Number(r.tax_rate),
        serviceChargeRate: Number(r.service_charge_rate),
        invoicePrefix: r.invoice_prefix
    };

    const [catRows, menuRows, tableRows] = await Promise.all([
        db.query(
            `SELECT id,name,description,display_order
             FROM categories
             WHERE restaurant_id=? AND is_active=1
             ORDER BY display_order ASC,name ASC`,
            [restaurantId]
        ),
        db.query(
            `SELECT m.id,m.category_id,m.name,m.description,m.image_path,
                    m.price,m.preparation_minutes
             FROM menu_items m
             JOIN categories c ON c.id=m.category_id
             WHERE m.restaurant_id=? AND m.is_available=1 AND c.is_active=1
             ORDER BY c.display_order ASC,m.name ASC`,
            [restaurantId]
        ),
        db.query(
            `SELECT id,table_number,capacity,location_label
             FROM dining_tables
             WHERE restaurant_id=? AND status='available'
             ORDER BY table_number ASC`,
            [restaurantId]
        )
    ]);

    return {
        success: true,
        restaurant,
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
            preparationMinutes:
                m.preparation_minutes === null || m.preparation_minutes === undefined
                    ? null
                    : Number(m.preparation_minutes)
        })),
        tables: tableRows.map((t) => ({
            id: Number(t.id),
            tableNumber: t.table_number,
            capacity: Number(t.capacity),
            locationLabel: t.location_label ?? null
        }))
    };
}

export async function createOrder(restaurantId, userId, body) {
    const orderType = requiredString(body, "orderType", 20);
    if (!VALID_ORDER_TYPES.has(orderType)) {
        throw new SemanticValidationError("Order type must be dine_in or takeaway.");
    }
    const tableId = orderType === "dine_in" ? requiredPositiveId(body, "tableId") : null;
    if (orderType === "takeaway" && body.tableId !== null && body.tableId !== undefined) {
        throw new BadRequestError("Takeaway orders must not include a table ID.");
    }
    const customerName = optionalString(body, "customerName", 120);
    const customerPhone = optionalString(body, "customerPhone", 30);
    const notes = optionalString(body, "notes", 255);

    const discount = body.discount;
    if (!discount || typeof discount !== "object" || Array.isArray(discount)) {
        throw new BadRequestError("Discount is required.");
    }
    const discountType = requiredString(discount, "type", 20);
    const discountValue = requiredDecimal(discount, "value");
    parseMoneyToCents(discountValue, "Discount value");
    if (discountType !== "fixed" && discountType !== "percentage") {
        throw new BadRequestError("Discount type must be fixed or percentage.");
    }

    const items = body.items;
    if (!Array.isArray(items) || items.length === 0) {
        throw new BadRequestError("At least one menu item is required.");
    }
    if (items.length > 100) {
        throw new BadRequestError("At most 100 items are allowed.");
    }

    const quantities = new Map();
    const itemNotes = new Map();
    for (const raw of items) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            throw new BadRequestError("Each item must be an object.");
        }
        const itemId = requiredPositiveId(raw, "menuItemId");
        const quantity = requiredPositiveInteger(raw, "quantity");
        if (quantity > 100) {
            throw new BadRequestError("Item quantity cannot exceed 100.");
        }
        const nextQty = (quantities.get(itemId) ?? 0) + quantity;
        if (nextQty > 100) {
            throw new BadRequestError("Duplicate item quantity cannot exceed 100.");
        }
        quantities.set(itemId, nextQty);
        const itemNote = optionalString(raw, "notes", 255);
        if (itemNote !== null) itemNotes.set(itemId, itemNote);
    }

    return db.withTransaction(async (tx) => {
        let tableInfo = null;
        if (tableId !== null) {
            const tRows = await tx.query(
                `SELECT id,table_number,capacity,location_label,status
                 FROM dining_tables WHERE id=? AND restaurant_id=? FOR UPDATE`,
                [tableId, restaurantId]
            );
            if (tRows.length === 0) throw new NotFoundError("Table not found.");
            if (tRows[0].status !== "available") {
                throw new ConflictError("Selected table is not available.");
            }
            tableInfo = {
                id: Number(tRows[0].id),
                tableNumber: tRows[0].table_number,
                capacity: Number(tRows[0].capacity),
                locationLabel: tRows[0].location_label ?? null
            };
        }

        const settingsRows = await tx.query(
            `SELECT COALESCE(tax_name,'Tax') AS tax_name,
                    COALESCE(tax_rate,0) AS tax_rate,
                    COALESCE(service_charge_rate,0) AS service_charge_rate
             FROM restaurant_settings WHERE restaurant_id=?`,
            [restaurantId]
        );
        const settings = settingsRows[0] ?? {
            tax_name: "Tax",
            tax_rate: 0,
            service_charge_rate: 0
        };

        let subtotalCents = 0n;
        const verified = [];
        for (const [itemId, quantity] of quantities.entries()) {
            const mRows = await tx.query(
                `SELECT m.restaurant_id,m.name,m.price,m.is_available,c.is_active
                 FROM menu_items m JOIN categories c ON c.id=m.category_id
                 WHERE m.id=? FOR UPDATE`,
                [itemId]
            );
            if (mRows.length === 0) throw new NotFoundError("Menu item not found.");
            const m = mRows[0];
            if (Number(m.restaurant_id) !== restaurantId) {
                throw new NotFoundError("Menu item does not belong to this restaurant.");
            }
            if (Number(m.is_available) !== 1 || Number(m.is_active) !== 1) {
                throw new SemanticValidationError("One or more menu items are unavailable.");
            }
            const priceCents = parseMoneyToCents(Number(m.price), "Menu item price");
            const lineCents = priceCents * BigInt(quantity);
            subtotalCents += lineCents;
            verified.push({
                id: itemId,
                name: m.name,
                price: centsToNumber(priceCents),
                quantity,
                lineTotal: centsToNumber(lineCents),
                notes: itemNotes.get(itemId) ?? null,
                _priceCents: priceCents,
                _lineCents: lineCents
            });
        }

        const bill = calculateBill({
            subtotalCents,
            discountType,
            discountValue,
            taxRate: settings.tax_rate,
            serviceRate: settings.service_charge_rate
        });
        bill.taxName = settings.tax_name;

        const orderNumber = `ORD-${todayYyyymmdd()}-${randomCode8()}`;
        const orderRes = await tx.exec(
            `INSERT INTO orders (
                restaurant_id,table_id,order_number,order_type,source,status,
                customer_name,customer_phone,notes,subtotal,discount_amount,
                service_charge_amount,tax_amount,total_amount,created_by
            ) VALUES (?,?,?,?, 'pos','pending',?,?,?,?,?,?,?,?,?)`,
            [
                restaurantId,
                tableId,
                orderNumber,
                orderType,
                customerName,
                customerPhone,
                notes,
                db.dec(centsToDecimalString(bill._cents.subtotal)),
                db.dec(centsToDecimalString(bill._cents.discountAmount)),
                db.dec(centsToDecimalString(bill._cents.serviceChargeAmount)),
                db.dec(centsToDecimalString(bill._cents.taxAmount)),
                db.dec(centsToDecimalString(bill._cents.grandTotal)),
                userId
            ]
        );
        const orderId = orderRes.insertId;
        if (!orderId) throw new Error("Order ID was not generated.");

        for (const item of verified) {
            await tx.exec(
                `INSERT INTO order_items
                    (order_id,menu_item_id,item_name_snapshot,unit_price,quantity,line_total,item_notes)
                 VALUES (?,?,?,?,?,?,?)`,
                [
                    orderId,
                    item.id,
                    item.name,
                    db.dec(centsToDecimalString(item._priceCents)),
                    item.quantity,
                    db.dec(centsToDecimalString(item._lineCents)),
                    item.notes
                ]
            );
        }

        if (tableId !== null) {
            const tblUpd = await tx.exec(
                "UPDATE dining_tables SET status='occupied' WHERE id=? AND restaurant_id=?",
                [tableId, restaurantId]
            );
            if (tblUpd.affectedRows !== 1) {
                throw new ConflictError("Table could not be occupied.");
            }
        }

        await tx.exec(
            `INSERT INTO order_status_history
                (order_id,old_status,new_status,changed_by,note)
             VALUES (?,NULL,'pending',?,'POS order created')`,
            [orderId, userId]
        );

        const publicItems = verified.map(({ _priceCents, _lineCents, ...rest }) => rest);
        const { _cents, ...publicBill } = bill;
        return {
            success: true,
            message: "Order created successfully",
            data: {
                orderId,
                orderNumber,
                orderType,
                status: "pending",
                customerName,
                customerPhone,
                notes,
                table: tableInfo,
                items: publicItems,
                bill: publicBill
            }
        };
    });
}

export async function listOrders(restaurantId, searchParams) {
    const page = queryInt(searchParams, "page", 1);
    const limit = Math.min(queryInt(searchParams, "limit", 20), 100);
    const offset = (page - 1) * limit;
    const search = optionalQuery(searchParams, "search");
    const status = allowedQuery(searchParams, "status", VALID_STATUSES);
    const orderType = allowedQuery(searchParams, "orderType", VALID_ORDER_TYPES);
    const from = dateQuery(searchParams, "from");
    const to = dateQuery(searchParams, "to");
    if (from && to && from > to) {
        throw new BadRequestError("From date cannot be after to date.");
    }

    let where = "FROM orders o LEFT JOIN dining_tables t ON t.id=o.table_id WHERE o.restaurant_id=?";
    const params = [restaurantId];
    if (search) {
        where += " AND o.order_number LIKE ?";
        params.push(`%${search}%`);
    }
    if (status) {
        where += " AND o.status=?";
        params.push(status);
    }
    if (orderType) {
        where += " AND o.order_type=?";
        params.push(orderType);
    }
    if (from) {
        where += " AND o.created_at>=?";
        params.push(`${from} 00:00:00`);
    }
    if (to) {
        const nextDay = new Date(`${to}T00:00:00Z`);
        nextDay.setUTCDate(nextDay.getUTCDate() + 1);
        where += " AND o.created_at<?";
        params.push(`${nextDay.toISOString().slice(0, 10)} 00:00:00`);
    }

    const countRows = await db.query(`SELECT COUNT(*) AS cnt ${where}`, params);
    const total = Number(countRows[0]?.cnt ?? 0);

    const rows = await db.query(
        `SELECT o.id,o.order_number,o.order_type,o.source,o.status,
                o.customer_name,o.customer_phone,o.subtotal,o.discount_amount,
                o.service_charge_amount,o.tax_amount,o.total_amount,
                o.created_at,o.updated_at,t.id AS table_id,t.table_number
         ${where}
         ORDER BY o.created_at DESC,o.id DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset]
    );

    return {
        success: true,
        orders: rows.map((r) => ({
            id: Number(r.id),
            orderNumber: r.order_number,
            orderType: r.order_type,
            source: r.source,
            status: r.status,
            customerName: r.customer_name ?? null,
            customerPhone: r.customer_phone ?? null,
            subtotal: Number(r.subtotal),
            discountAmount: Number(r.discount_amount),
            serviceChargeAmount: Number(r.service_charge_amount),
            taxAmount: Number(r.tax_amount),
            grandTotal: Number(r.total_amount),
            createdAt: ts(r.created_at),
            updatedAt: ts(r.updated_at),
            table:
                r.table_id === null || r.table_id === undefined
                    ? null
                    : { id: Number(r.table_id), tableNumber: r.table_number }
        })),
        pagination: {
            page,
            limit,
            total,
            totalPages: total === 0 ? 0 : Math.ceil(total / limit)
        }
    };
}

export async function getOrderDetail(restaurantId, orderId) {
    const orderRows = await db.query(
        `SELECT o.*,t.id AS table_id,t.table_number,t.capacity,t.location_label
         FROM orders o LEFT JOIN dining_tables t ON t.id=o.table_id
         WHERE o.id=? AND o.restaurant_id=?`,
        [orderId, restaurantId]
    );
    if (orderRows.length === 0) throw new NotFoundError("Order not found.");
    const o = orderRows[0];

    const [itemRows, historyRows, invoiceRows] = await Promise.all([
        db.query(
            `SELECT oi.id,oi.menu_item_id,oi.item_name_snapshot,oi.unit_price,
                    oi.quantity,oi.line_total,oi.item_notes
             FROM order_items oi JOIN orders o ON o.id=oi.order_id
             WHERE oi.order_id=? AND o.restaurant_id=? ORDER BY oi.id`,
            [orderId, restaurantId]
        ),
        db.query(
            `SELECT h.old_status,h.new_status,h.changed_by,h.note,h.created_at
             FROM order_status_history h JOIN orders o ON o.id=h.order_id
             WHERE h.order_id=? AND o.restaurant_id=? ORDER BY h.created_at,h.id`,
            [orderId, restaurantId]
        ),
        db.query(
            `SELECT i.id,i.invoice_number,i.status,i.total_amount,i.issued_at
             FROM invoices i WHERE i.order_id=? AND i.restaurant_id=?`,
            [orderId, restaurantId]
        )
    ]);

    const inv = invoiceRows[0];
    return {
        success: true,
        order: {
            id: Number(o.id),
            orderNumber: o.order_number,
            orderType: o.order_type,
            source: o.source,
            status: o.status,
            customerName: o.customer_name ?? null,
            customerPhone: o.customer_phone ?? null,
            notes: o.notes ?? null,
            subtotal: Number(o.subtotal),
            discountAmount: Number(o.discount_amount),
            serviceChargeAmount: Number(o.service_charge_amount),
            taxAmount: Number(o.tax_amount),
            grandTotal: Number(o.total_amount),
            createdAt: ts(o.created_at),
            updatedAt: ts(o.updated_at),
            table:
                o.table_id === null || o.table_id === undefined
                    ? null
                    : {
                          id: Number(o.table_id),
                          tableNumber: o.table_number,
                          capacity: Number(o.capacity),
                          locationLabel: o.location_label ?? null
                      },
            items: itemRows.map((i) => ({
                id: Number(i.id),
                menuItemId: Number(i.menu_item_id),
                name: i.item_name_snapshot,
                unitPrice: Number(i.unit_price),
                quantity: Number(i.quantity),
                lineTotal: Number(i.line_total),
                notes: i.item_notes ?? null
            })),
            statusHistory: historyRows.map((h) => ({
                oldStatus: h.old_status ?? null,
                newStatus: h.new_status,
                changedBy: Number(h.changed_by),
                note: h.note ?? null,
                createdAt: ts(h.created_at)
            })),
            invoice: inv
                ? {
                      id: Number(inv.id),
                      invoiceNumber: inv.invoice_number,
                      status: inv.status,
                      totalAmount: Number(inv.total_amount),
                      issuedAt: ts(inv.issued_at)
                  }
                : null
        }
    };
}

function validateTransition(oldStatus, newStatus) {
    if (oldStatus === newStatus) {
        throw new ConflictError("The order is already in that status.");
    }
    if (oldStatus === "completed" || oldStatus === "cancelled") {
        throw new ConflictError("Completed or cancelled orders cannot change status.");
    }
    const allowedNext = {
        pending: new Set(["accepted", "cancelled"]),
        accepted: new Set(["preparing", "cancelled"]),
        preparing: new Set(["ready", "cancelled"]),
        ready: new Set(["completed", "cancelled"])
    }[oldStatus];
    if (!allowedNext || !allowedNext.has(newStatus)) {
        throw new ConflictError(`Invalid status transition from ${oldStatus} to ${newStatus}.`);
    }
}

export async function updateOrderStatus(restaurantId, userId, orderId, body) {
    const newStatus = requiredString(body, "status", 20);
    const note = optionalString(body, "note", 255);
    if (!VALID_STATUSES.has(newStatus)) {
        throw new BadRequestError("Invalid order status.");
    }

    return db.withTransaction(async (tx) => {
        const rows = await tx.query(
            `SELECT status,table_id FROM orders
             WHERE id=? AND restaurant_id=? FOR UPDATE`,
            [orderId, restaurantId]
        );
        if (rows.length === 0) throw new NotFoundError("Order not found.");
        const oldStatus = rows[0].status;
        const tableId =
            rows[0].table_id === null || rows[0].table_id === undefined
                ? null
                : Number(rows[0].table_id);

        validateTransition(oldStatus, newStatus);

        await tx.exec(
            "UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND restaurant_id=?",
            [newStatus, orderId, restaurantId]
        );
        await tx.exec(
            `INSERT INTO order_status_history
                (order_id,old_status,new_status,changed_by,note)
             VALUES (?,?,?,?,?)`,
            [orderId, oldStatus, newStatus, userId, note]
        );

        if (tableId !== null && (newStatus === "completed" || newStatus === "cancelled")) {
            const openRows = await tx.query(
                `SELECT COUNT(*) AS cnt FROM orders
                 WHERE table_id=? AND restaurant_id=?
                   AND status NOT IN ('completed','cancelled')`,
                [tableId, restaurantId]
            );
            if (Number(openRows[0]?.cnt ?? 0) === 0) {
                await tx.exec(
                    "UPDATE dining_tables SET status='available' WHERE id=? AND restaurant_id=?",
                    [tableId, restaurantId]
                );
            }
        }

        return {
            success: true,
            message: "Order status updated",
            data: {
                orderId,
                oldStatus,
                status: newStatus,
                newStatus,
                note
            }
        };
    });
}

export async function createInvoice(restaurantId, orderId) {
    try {
        return await db.withTransaction(async (tx) => {
            const existing = await tx.query(
                "SELECT id FROM invoices WHERE order_id=? AND restaurant_id=?",
                [orderId, restaurantId]
            );
            if (existing.length > 0) {
                throw new ConflictError("An invoice already exists for this order.");
            }

            const orderRows = await tx.query(
                `SELECT order_number,subtotal,discount_amount,
                        service_charge_amount,tax_amount,total_amount
                 FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE`,
                [orderId, restaurantId]
            );
            if (orderRows.length === 0) throw new NotFoundError("Order not found.");
            const order = orderRows[0];

            const prefixRows = await tx.query(
                "SELECT invoice_prefix FROM restaurant_settings WHERE restaurant_id=?",
                [restaurantId]
            );
            const prefix = prefixRows[0]?.invoice_prefix || "INV";
            const invoiceNumber = `${prefix}-${todayYyyymmdd()}-${randomCode8()}`;

            const invRes = await tx.exec(
                `INSERT INTO invoices (
                    restaurant_id,order_id,invoice_number,subtotal,discount_amount,
                    service_charge_amount,tax_amount,total_amount,status,issued_at
                ) VALUES (?,?,?,?,?,?,?,?, 'unpaid',NOW())`,
                [
                    restaurantId,
                    orderId,
                    invoiceNumber,
                    db.dec(order.subtotal),
                    db.dec(order.discount_amount),
                    db.dec(order.service_charge_amount),
                    db.dec(order.tax_amount),
                    db.dec(order.total_amount)
                ]
            );
            const invoiceId = invRes.insertId;
            if (!invoiceId) throw new Error("Invoice ID was not generated.");

            const total = Number(order.total_amount);
            return {
                success: true,
                message: "Invoice created successfully",
                data: {
                    invoiceId,
                    invoiceNumber,
                    orderId,
                    orderNumber: order.order_number,
                    status: "unpaid",
                    totalAmount: total,
                    outstandingAmount: total
                }
            };
        });
    } catch (err) {
        if (err.sqlState === "23000") {
            throw new ConflictError("An invoice already exists for this order.");
        }
        throw err;
    }
}

export async function getInvoiceDetail(restaurantId, invoiceId) {
    const invRows = await db.query(
        `SELECT i.*,o.order_number,o.order_type,o.customer_name,o.customer_phone,
                t.id AS table_id,t.table_number,r.name AS restaurant_name,r.currency_code
         FROM invoices i JOIN orders o ON o.id=i.order_id
         JOIN restaurants r ON r.id=i.restaurant_id
         LEFT JOIN dining_tables t ON t.id=o.table_id
         WHERE i.id=? AND i.restaurant_id=? AND o.restaurant_id=?`,
        [invoiceId, restaurantId, restaurantId]
    );
    if (invRows.length === 0) throw new NotFoundError("Invoice not found.");
    const i = invRows[0];

    const [itemRows, paymentRows] = await Promise.all([
        db.query(
            `SELECT oi.item_name_snapshot,oi.unit_price,oi.quantity,oi.line_total,oi.item_notes
             FROM order_items oi JOIN invoices i ON i.order_id=oi.order_id
             WHERE i.id=? AND i.restaurant_id=? ORDER BY oi.id`,
            [invoiceId, restaurantId]
        ),
        db.query(
            `SELECT id,payment_method,amount,reference_number,status,paid_at
             FROM payments WHERE invoice_id=? AND restaurant_id=?
             ORDER BY paid_at,id`,
            [invoiceId, restaurantId]
        )
    ]);

    let totalPaidCents = 0n;
    const payments = paymentRows.map((p) => {
        if (p.status === "recorded") {
            totalPaidCents += parseMoneyToCents(Number(p.amount), "Payment");
        }
        return {
            id: Number(p.id),
            paymentMethod: p.payment_method,
            amount: Number(p.amount),
            referenceNumber: p.reference_number ?? null,
            status: p.status,
            paidAt: ts(p.paid_at)
        };
    });

    const totalCents = parseMoneyToCents(Number(i.total_amount), "Invoice total");
    let outstandingCents = totalCents - totalPaidCents;
    if (outstandingCents < 0n) outstandingCents = 0n;

    return {
        success: true,
        invoice: {
            id: Number(i.id),
            invoiceNumber: i.invoice_number,
            orderId: Number(i.order_id),
            orderNumber: i.order_number,
            orderType: i.order_type,
            customerName: i.customer_name ?? null,
            customerPhone: i.customer_phone ?? null,
            restaurantName: i.restaurant_name,
            currency: i.currency_code,
            subtotal: Number(i.subtotal),
            discountAmount: Number(i.discount_amount),
            serviceChargeAmount: Number(i.service_charge_amount),
            taxAmount: Number(i.tax_amount),
            totalAmount: Number(i.total_amount),
            status: i.status,
            issuedAt: ts(i.issued_at),
            table:
                i.table_id === null || i.table_id === undefined
                    ? null
                    : { id: Number(i.table_id), tableNumber: i.table_number },
            items: itemRows.map((it) => ({
                name: it.item_name_snapshot,
                unitPrice: Number(it.unit_price),
                quantity: Number(it.quantity),
                lineTotal: Number(it.line_total),
                notes: it.item_notes ?? null
            })),
            payments,
            totalPaid: centsToNumber(totalPaidCents),
            outstandingAmount: centsToNumber(outstandingCents)
        }
    };
}

export async function recordPayment(restaurantId, userId, invoiceId, body) {
    const method = requiredString(body, "paymentMethod", 20);
    if (!VALID_PAYMENT_METHODS.has(method)) {
        throw new BadRequestError("Payment method must be cash, upi, card, or other.");
    }
    const rawAmount = requiredDecimal(body, "amount");
    const amountCents = parseMoneyToCents(rawAmount, "Payment amount");
    if (amountCents <= 0n) {
        throw new SemanticValidationError("Payment amount must be greater than zero.");
    }
    const reference = optionalString(body, "referenceNumber", 100);

    return db.withTransaction(async (tx) => {
        const invRows = await tx.query(
            `SELECT total_amount,status FROM invoices
             WHERE id=? AND restaurant_id=? FOR UPDATE`,
            [invoiceId, restaurantId]
        );
        if (invRows.length === 0) throw new NotFoundError("Invoice not found.");
        const totalCents = parseMoneyToCents(Number(invRows[0].total_amount), "Invoice total");
        if (invRows[0].status === "void") {
            throw new ConflictError("Payments cannot be recorded on a void invoice.");
        }

        const paidRows = await tx.query(
            `SELECT COALESCE(SUM(amount),0) AS paid FROM payments
             WHERE invoice_id=? AND restaurant_id=? AND status='recorded'`,
            [invoiceId, restaurantId]
        );
        const paidCents = parseMoneyToCents(Number(paidRows[0]?.paid ?? 0), "Paid total");
        const outstandingCents = totalCents - paidCents;
        if (amountCents > outstandingCents) {
            throw new ConflictError("Payment amount exceeds the outstanding balance.");
        }

        const payRes = await tx.exec(
            `INSERT INTO payments (
                restaurant_id,invoice_id,payment_method,amount,
                reference_number,status,received_by,paid_at
            ) VALUES (?,?,?,?,?,'recorded',?,NOW())`,
            [
                restaurantId,
                invoiceId,
                method,
                db.dec(centsToDecimalString(amountCents)),
                reference,
                userId
            ]
        );
        const paymentId = payRes.insertId;
        if (!paymentId) throw new Error("Payment ID was not generated.");

        const newPaidCents = paidCents + amountCents;
        const newStatus =
            newPaidCents >= totalCents
                ? "paid"
                : newPaidCents > 0n
                  ? "partially_paid"
                  : "unpaid";

        await tx.exec("UPDATE invoices SET status=? WHERE id=? AND restaurant_id=?", [
            newStatus,
            invoiceId,
            restaurantId
        ]);

        return {
            success: true,
            message: "Payment recorded successfully",
            data: {
                paymentId,
                paymentMethod: method,
                amount: centsToNumber(amountCents),
                totalPaid: centsToNumber(newPaidCents),
                outstandingAmount: centsToNumber(totalCents - newPaidCents),
                invoiceStatus: newStatus
            }
        };
    });
}
