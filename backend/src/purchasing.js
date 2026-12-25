import crypto from "node:crypto";
import { logAudit } from "./audit.js";
import { activeBranchId, ensureBranchAccess, requireAccess, restaurantId, scopedBranchId } from "./auth.js";
import { money, scale } from "./billing.js";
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
import { applyMovement } from "./stock-ledger.js";
import {
    allowedQuery,
    booleanOrDefault,
    optionalDecimal,
    optionalObjectList,
    optionalQuery,
    optionalString,
    requiredDecimal,
    requiredPositiveId,
    requiredString
} from "./validation.js";

function mapSupplier(r) {
    return {
        id: Number(r.id),
        name: r.name,
        contactPerson: r.contact_person ?? null,
        phone: r.phone ?? null,
        email: r.email ?? null,
        address: r.address ?? null,
        isActive: Boolean(r.is_active),
        purchaseOrderCount: Number(r.po_count ?? 0)
    };
}

function mapPO(r) {
    return {
        id: Number(r.id),
        branchId: r.branch_id ?? null,
        supplierId: Number(r.supplier_id),
        supplierName: r.supplier_name,
        purchaseNumber: r.purchase_number,
        status: r.status,
        subtotal: Number(r.subtotal),
        taxAmount: Number(r.tax_amount),
        totalAmount: Number(r.total_amount),
        notes: r.notes ?? null,
        orderedAt: r.ordered_at != null ? String(r.ordered_at) : null,
        receivedAt: r.received_at != null ? String(r.received_at) : null,
        createdAt: String(r.created_at)
    };
}

async function getSupplierById(executor, rid, id) {
    const rows = await executor.query(
        `SELECT s.id, s.name, s.contact_person, s.phone, s.email, s.address, s.is_active,
                (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id=s.id AND po.restaurant_id=s.restaurant_id) AS po_count
         FROM suppliers s WHERE s.id=? AND s.restaurant_id=?`,
        [id, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Supplier not found.");
    return mapSupplier(rows[0]);
}

async function getPOById(executor, rid, poId) {
    const rows = await executor.query(
        `SELECT po.id, po.branch_id, po.supplier_id, s.name AS supplier_name, po.purchase_number,
                po.status, po.subtotal, po.tax_amount, po.total_amount, po.notes,
                po.ordered_at, po.received_at, po.created_at
         FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id
         WHERE po.id=? AND po.restaurant_id=?`,
        [poId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Purchase order not found.");
    const po = mapPO(rows[0]);
    const itemRows = await executor.query(
        `SELECT poi.id, poi.ingredient_id, i.name AS ingredient_name, i.unit,
                poi.quantity_ordered, poi.quantity_received, poi.unit_cost, poi.line_total
         FROM purchase_order_items poi
         JOIN ingredients i ON i.id = poi.ingredient_id
         WHERE poi.purchase_order_id=? ORDER BY poi.id ASC`,
        [poId]
    );
    po.items = itemRows.map((l) => ({
        id: Number(l.id),
        ingredientId: Number(l.ingredient_id),
        ingredientName: l.ingredient_name,
        unit: l.unit,
        quantityOrdered: Number(l.quantity_ordered),
        quantityReceived: Number(l.quantity_received),
        unitCost: Number(l.unit_cost),
        lineTotal: Number(l.line_total)
    }));
    return po;
}

export async function handleSuppliers(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "purchasing.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/suppliers" && method === "GET") {
            const search = optionalQuery(req.searchParams, "search");
            const includeInactive = String(req.searchParams.get("includeInactive") || "").toLowerCase() === "true";
            let sql = `SELECT s.id, s.name, s.contact_person, s.phone, s.email, s.address, s.is_active,
                              (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id=s.id AND po.restaurant_id=s.restaurant_id) AS po_count
                       FROM suppliers s WHERE s.restaurant_id=?`;
            const params = [rid];
            if (!includeInactive) sql += " AND s.is_active=1";
            if (search) {
                sql += " AND (s.name LIKE ? OR s.contact_person LIKE ? OR s.phone LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like, like);
            }
            sql += " ORDER BY s.name ASC";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, { success: true, suppliers: rows.map(mapSupplier) });
            return;
        }

        const saveSupplier = async (id) => {
            const body = await readJsonObject(req);
            const name = requiredString(body, "name", 140);
            const contact = optionalString(body, "contactPerson", 120);
            const phone = optionalString(body, "phone", 30);
            const email = optionalString(body, "email", 190);
            const address = optionalString(body, "address", 2000);
            const active = booleanOrDefault(body, "isActive", true);

            return db.withTransaction(async (tx) => {
                let targetId;
                if (id === null) {
                    const ins = await tx.exec(
                        "INSERT INTO suppliers (restaurant_id, name, contact_person, phone, email, address, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)",
                        [rid, name, contact, phone, email, address, active]
                    );
                    targetId = ins.insertId;
                } else {
                    targetId = id;
                    const upd = await tx.exec(
                        "UPDATE suppliers SET name=?, contact_person=?, phone=?, email=?, address=?, is_active=? WHERE id=? AND restaurant_id=?",
                        [name, contact, phone, email, address, active, targetId, rid]
                    );
                    if (!upd.affectedRows) throw new NotFoundError("Supplier not found.");
                }
                await logAudit(
                    tx,
                    rid,
                    user.activeBranchId,
                    user.id,
                    id === null ? "supplier.created" : "supplier.updated",
                    "supplier",
                    targetId,
                    `Supplier saved: ${name}`,
                    ip
                );
                return getSupplierById(tx, rid, targetId);
            });
        };

        if (path === "/api/suppliers" && method === "POST") {
            sendData(req, res, 201, await saveSupplier(null));
            return;
        }
        const segs = path.split("/");
        if (segs.length === 4) {
            const id = parseId(segs[3]);
            if (method === "PUT" || method === "PATCH") {
                sendData(req, res, 200, await saveSupplier(id));
                return;
            }
            if (method === "DELETE") {
                await db.withTransaction(async (tx) => {
                    const upd = await tx.exec("UPDATE suppliers SET is_active=0 WHERE id=? AND restaurant_id=?", [id, rid]);
                    if (!upd.affectedRows) throw new NotFoundError("Supplier not found.");
                    await logAudit(tx, rid, user.activeBranchId, user.id, "supplier.deactivated", "supplier", id, "Supplier deactivated", ip);
                });
                sendMessage(req, res, 200, "Supplier deactivated.", null);
                return;
            }
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Supplier endpoint not found.");
    } catch (err) {
        handleException(req, res, "suppliers.request.failed", err);
    }
}

export async function handlePurchaseOrders(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "purchasing.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/purchase-orders" && method === "GET") {
            const branchId = scopedBranchId(user);
            const status = allowedQuery(req.searchParams, "status", new Set(["draft", "ordered", "partially_received", "received", "cancelled"]));
            let sql = `SELECT po.id, po.branch_id, po.supplier_id, s.name AS supplier_name, po.purchase_number,
                              po.status, po.subtotal, po.tax_amount, po.total_amount, po.notes,
                              po.ordered_at, po.received_at, po.created_at
                       FROM purchase_orders po
                       JOIN suppliers s ON s.id = po.supplier_id
                       WHERE po.restaurant_id=?`;
            const params = [rid];
            if (branchId !== null) { sql += " AND po.branch_id=?"; params.push(branchId); }
            if (status) { sql += " AND po.status=?"; params.push(status); }
            sql += " ORDER BY po.created_at DESC, po.id DESC LIMIT 100";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, { success: true, purchaseOrders: rows.map(mapPO) });
            return;
        }

        if (path === "/api/purchase-orders" && method === "POST") {
            const body = await readJsonObject(req);
            const branchId = activeBranchId(user);
            const supplierId = requiredPositiveId(body, "supplierId");
            const status = Object.hasOwn(body, "status") ? requiredString(body, "status", 20) : "ordered";
            if (!["draft", "ordered"].includes(status)) throw new BadRequestError("Initial PO status must be draft or ordered.");
            const taxAmount = money(optionalDecimal(body, "taxAmount", 2) ?? 0);
            if (taxAmount < 0) throw new BadRequestError("Tax amount cannot be negative.");
            const notes = optionalString(body, "notes", 2000);
            const items = optionalObjectList(body, "items");
            if (!items || items.length === 0) throw new BadRequestError("At least one PO item is required.");

            const lines = [];
            let subtotal = 0;
            for (const row of items) {
                const ingId = requiredPositiveId(row, "ingredientId");
                const qty = requiredDecimal(row, "quantityOrdered", 3);
                if (qty <= 0) throw new BadRequestError("Quantity ordered must be positive.");
                const unitCost = requiredDecimal(row, "unitCost", 4);
                if (unitCost < 0) throw new BadRequestError("Unit cost cannot be negative.");
                const lineTotal = money(qty * unitCost);
                subtotal = money(subtotal + lineTotal);
                lines.push({ ingId, qty, unitCost, lineTotal });
            }
            const totalAmount = money(subtotal + taxAmount);

            const created = await db.withTransaction(async (tx) => {
                const sps = await tx.query("SELECT id FROM suppliers WHERE id=? AND restaurant_id=? AND is_active=1", [supplierId, rid]);
                if (sps.length === 0) throw new NotFoundError("Active supplier not found.");
                for (const line of lines) {
                    const ips = await tx.query("SELECT id FROM ingredients WHERE id=? AND restaurant_id=?", [line.ingId, rid]);
                    if (ips.length === 0) throw new NotFoundError("Ingredient not found.");
                }
                const poNumber = `PO-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
                const ins = await tx.exec(
                    `INSERT INTO purchase_orders
                        (restaurant_id, branch_id, supplier_id, purchase_number, status,
                         subtotal, tax_amount, total_amount, notes, ordered_at, created_by)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        rid,
                        branchId,
                        supplierId,
                        poNumber,
                        status,
                        db.dec(subtotal.toFixed(2)),
                        db.dec(taxAmount.toFixed(2)),
                        db.dec(totalAmount.toFixed(2)),
                        notes,
                        status === "ordered" ? new Date() : null,
                        user.id
                    ]
                );
                for (const line of lines) {
                    await tx.exec(
                        `INSERT INTO purchase_order_items
                            (purchase_order_id, ingredient_id, quantity_ordered, quantity_received, unit_cost, line_total)
                         VALUES (?, ?, ?, 0.000, ?, ?)`,
                        [
                            ins.insertId,
                            line.ingId,
                            db.dec(scale(line.qty, 3).toFixed(3)),
                            db.dec(scale(line.unitCost, 4).toFixed(4)),
                            db.dec(line.lineTotal.toFixed(2))
                        ]
                    );
                }
                await logAudit(tx, rid, branchId, user.id, "purchase_order.created", "purchase_order", ins.insertId, `Created ${poNumber} (${status})`, ip);
                return getPOById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }

        const segs = path.split("/");
        if (segs.length === 4 && method === "GET") {
            const po = await getPOById(db, rid, parseId(segs[3]));
            ensureBranchAccess(user, po.branchId);
            sendData(req, res, 200, po);
            return;
        }
        if (segs.length === 5 && segs[4] === "receive" && method === "POST") {
            const poId = parseId(segs[3]);
            const body = await readJsonObject(req);
            const items = optionalObjectList(body, "items");
            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id, purchase_number, status FROM purchase_orders WHERE id=? AND restaurant_id=? FOR UPDATE", [poId, rid]);
                if (chk.length === 0) throw new NotFoundError("Purchase order not found.");
                const poBranchId = chk[0].branch_id ?? null;
                ensureBranchAccess(user, poBranchId);
                if (["received", "cancelled"].includes(chk[0].status)) {
                    throw new ConflictError(`Purchase order is already ${chk[0].status}.`);
                }
                const effectiveBranch = poBranchId ?? activeBranchId(user);
                const toReceive = new Map();
                if (!items || items.length === 0) {
                    const remRows = await tx.query(
                        "SELECT id, quantity_ordered - quantity_received AS remaining FROM purchase_order_items WHERE purchase_order_id=? FOR UPDATE",
                        [poId]
                    );
                    for (const r of remRows) {
                        const rem = scale(r.remaining, 3);
                        if (rem > 0) toReceive.set(Number(r.id), rem);
                    }
                } else {
                    for (const row of items) {
                        const lineId = requiredPositiveId(row, "purchaseOrderItemId");
                        const qty = requiredDecimal(row, "quantityReceived", 3);
                        if (qty < 0) throw new BadRequestError("Received quantity cannot be negative.");
                        if (qty > 0) toReceive.set(lineId, scale((toReceive.get(lineId) ?? 0) + qty, 3));
                    }
                }
                if (toReceive.size === 0) {
                    throw new SemanticValidationError("No positive quantities specified to receive.");
                }
                for (const [lineId, addQty] of toReceive.entries()) {
                    const lRows = await tx.query(
                        "SELECT ingredient_id, quantity_ordered, quantity_received, unit_cost FROM purchase_order_items WHERE id=? AND purchase_order_id=? FOR UPDATE",
                        [lineId, poId]
                    );
                    if (lRows.length === 0) throw new NotFoundError("Purchase order line item not found.");
                    const l = lRows[0];
                    const newReceived = scale(Number(l.quantity_received) + addQty, 3);
                    if (newReceived > scale(Number(l.quantity_ordered), 3)) {
                        throw new ConflictError("Cannot receive more than ordered quantity.");
                    }
                    await tx.exec("UPDATE purchase_order_items SET quantity_received=? WHERE id=?", [
                        db.dec(newReceived.toFixed(3)),
                        lineId
                    ]);
                    await tx.exec("UPDATE ingredients SET unit_cost=? WHERE id=? AND restaurant_id=?", [
                        db.dec(scale(Number(l.unit_cost), 4).toFixed(4)),
                        Number(l.ingredient_id),
                        rid
                    ]);
                    await applyMovement(
                        tx,
                        rid,
                        effectiveBranch,
                        Number(l.ingredient_id),
                        "purchase",
                        addQty,
                        Number(l.unit_cost),
                        "purchase_order",
                        poId,
                        `Received via ${chk[0].purchase_number}`,
                        user.id
                    );
                }
                const remChk = await tx.query(
                    "SELECT COUNT(*) AS cnt FROM purchase_order_items WHERE purchase_order_id=? AND quantity_received < quantity_ordered",
                    [poId]
                );
                const newStatus = Number(remChk[0]?.cnt ?? 0) === 0 ? "received" : "partially_received";
                await tx.exec(
                    "UPDATE purchase_orders SET status=?, received_at=CASE WHEN ?='received' THEN NOW() ELSE received_at END WHERE id=? AND restaurant_id=?",
                    [newStatus, newStatus, poId, rid]
                );
                await logAudit(tx, rid, effectiveBranch, user.id, "purchase_order.received", "purchase_order", poId, `${chk[0].purchase_number} marked ${newStatus}`, ip);
                return getPOById(tx, rid, poId);
            });
            sendData(req, res, 200, updated);
            return;
        }
        if (segs.length === 5 && segs[4] === "cancel" && method === "POST") {
            const poId = parseId(segs[3]);
            const updated = await db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id, purchase_number, status FROM purchase_orders WHERE id=? AND restaurant_id=? FOR UPDATE", [poId, rid]);
                if (chk.length === 0) throw new NotFoundError("Purchase order not found.");
                const poBranchId = chk[0].branch_id ?? null;
                ensureBranchAccess(user, poBranchId);
                if (!["draft", "ordered"].includes(chk[0].status)) {
                    throw new ConflictError("Only draft or ordered purchase orders can be cancelled.");
                }
                await tx.exec("UPDATE purchase_orders SET status='cancelled' WHERE id=? AND restaurant_id=?", [poId, rid]);
                await logAudit(tx, rid, poBranchId, user.id, "purchase_order.cancelled", "purchase_order", poId, `Cancelled ${chk[0].purchase_number}`, ip);
                return getPOById(tx, rid, poId);
            });
            sendData(req, res, 200, updated);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Purchase order endpoint not found.");
    } catch (err) {
        handleException(req, res, "purchase_orders.request.failed", err);
    }
}
