import { logAudit } from "./audit.js";
import { activeBranchId, requireAccess, restaurantId, scopedBranchId } from "./auth.js";
import { money, scale } from "./billing.js";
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
import { applyMovement } from "./stock-ledger.js";
import {
    allowedQuery,
    booleanOrDefault,
    optionalDecimal,
    optionalQuery,
    optionalString,
    requiredDecimal,
    requiredPositiveId,
    requiredString
} from "./validation.js";

async function getIngredient(executor, rid, branchId, id) {
    const stockExpr = branchId !== null ? "COALESCE(bis.quantity_on_hand, 0)" : "COALESCE(st.quantity_on_hand, 0)";
    const joinSql =
        branchId !== null
            ? "LEFT JOIN branch_inventory_stock bis ON bis.ingredient_id=i.id AND bis.branch_id=? "
            : "LEFT JOIN inventory_stock st ON st.ingredient_id=i.id ";
    const params = branchId !== null ? [branchId, id, rid] : [id, rid];
    const rows = await executor.query(
        `SELECT i.id, i.name, i.unit, i.minimum_stock, i.unit_cost, i.is_active, ${stockExpr} AS qty_on_hand
         FROM ingredients i ${joinSql} WHERE i.id=? AND i.restaurant_id=?`,
        params
    );
    if (rows.length === 0) throw new NotFoundError("Ingredient not found.");
    const r = rows[0];
    const qty = Number(r.qty_on_hand);
    const min = Number(r.minimum_stock);
    const cost = Number(r.unit_cost);
    return {
        id: Number(r.id),
        name: r.name,
        unit: r.unit,
        minimumStock: min,
        unitCost: cost,
        quantityOnHand: qty,
        stockValue: money(qty * cost),
        isLowStock: qty <= min,
        isActive: Boolean(r.is_active)
    };
}

export async function handleInventory(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        if (path === "/api/inventory/ingredients" && method === "GET") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier"]), "inventory.view", true);
            const rid = restaurantId(user);
            const branchId = scopedBranchId(user);
            const search = optionalQuery(req.searchParams, "search");
            const lowStockOnly = String(req.searchParams.get("lowStockOnly") || "").toLowerCase() === "true";
            const includeInactive = String(req.searchParams.get("includeInactive") || "").toLowerCase() === "true";

            const stockExpr = branchId !== null ? "COALESCE(bis.quantity_on_hand, 0)" : "COALESCE(st.quantity_on_hand, 0)";
            let sql = `SELECT i.id, i.name, i.unit, i.minimum_stock, i.unit_cost, i.is_active, ${stockExpr} AS qty_on_hand,
                              ${branchId !== null ? "bis.updated_at" : "st.updated_at"} AS stock_updated_at
                       FROM ingredients i
                       ${
                           branchId !== null
                               ? "LEFT JOIN branch_inventory_stock bis ON bis.ingredient_id=i.id AND bis.branch_id=? "
                               : "LEFT JOIN inventory_stock st ON st.ingredient_id=i.id "
                       }
                       WHERE i.restaurant_id=?`;
            const params = branchId !== null ? [branchId, rid] : [rid];
            if (!includeInactive) sql += " AND i.is_active=1";
            if (search) {
                sql += " AND (i.name LIKE ? OR i.unit LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like);
            }
            if (lowStockOnly) sql += ` AND ${stockExpr} <= i.minimum_stock`;
            sql += " ORDER BY i.name ASC";

            const rows = await db.query(sql, params);
            let totalValuation = 0;
            let lowStockCount = 0;
            const ingredients = rows.map((r) => {
                const qty = Number(r.qty_on_hand);
                const min = Number(r.minimum_stock);
                const cost = Number(r.unit_cost);
                const value = money(qty * cost);
                const isLow = qty <= min;
                if (isLow) lowStockCount += 1;
                totalValuation = money(totalValuation + value);
                return {
                    id: Number(r.id),
                    name: r.name,
                    unit: r.unit,
                    minimumStock: min,
                    unitCost: cost,
                    quantityOnHand: qty,
                    stockValue: value,
                    isLowStock: isLow,
                    isActive: Boolean(r.is_active),
                    updatedAt: r.stock_updated_at != null ? String(r.stock_updated_at) : null
                };
            });
            sendOk(req, res, 200, { success: true, ingredients, totalValuation, lowStockCount });
            return;
        }

        if (path === "/api/inventory/movements" && method === "GET") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier"]), "inventory.view", true);
            const rid = restaurantId(user);
            const branchId = scopedBranchId(user);
            const ingParam = optionalQuery(req.searchParams, "ingredientId");
            const type = allowedQuery(req.searchParams, "movementType", new Set(["purchase", "consumption", "wastage", "adjustment", "return"]));
            let sql = `SELECT sm.id, sm.ingredient_id, i.name AS ingredient_name, i.unit,
                              sm.movement_type, sm.quantity_change, sm.unit_cost,
                              sm.reference_type, sm.reference_id, sm.note, sm.created_at,
                              u.full_name AS actor_name
                       FROM stock_movements sm
                       JOIN ingredients i ON i.id = sm.ingredient_id
                       LEFT JOIN users u ON u.id = sm.created_by
                       WHERE sm.restaurant_id=?`;
            const params = [rid];
            if (branchId !== null) { sql += " AND sm.branch_id=?"; params.push(branchId); }
            if (ingParam) { sql += " AND sm.ingredient_id=?"; params.push(parseId(ingParam)); }
            if (type) { sql += " AND sm.movement_type=?"; params.push(type); }
            sql += " ORDER BY sm.created_at DESC, sm.id DESC LIMIT 100";

            const rows = await db.query(sql, params);
            sendOk(req, res, 200, {
                success: true,
                movements: rows.map((r) => ({
                    id: Number(r.id),
                    ingredientId: Number(r.ingredient_id),
                    ingredientName: r.ingredient_name,
                    unit: r.unit,
                    movementType: r.movement_type,
                    quantityChange: Number(r.quantity_change),
                    unitCost: r.unit_cost !== null && r.unit_cost !== undefined ? Number(r.unit_cost) : null,
                    referenceType: r.reference_type ?? null,
                    referenceId: r.reference_id ?? null,
                    note: r.note ?? null,
                    actorName: r.actor_name ?? null,
                    createdAt: String(r.created_at)
                }))
            });
            return;
        }

        const user = await requireAccess(req, new Set(["restaurant_admin"]), "inventory.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/inventory/ingredients" && method === "POST") {
            const body = await readJsonObject(req);
            const branchId = activeBranchId(user);
            const name = requiredString(body, "name", 120);
            const unit = requiredString(body, "unit", 20);
            const minStock = optionalDecimal(body, "minimumStock", 3) ?? 0;
            if (minStock < 0) throw new BadRequestError("Minimum stock cannot be negative.");
            const unitCost = optionalDecimal(body, "unitCost", 4) ?? 0;
            if (unitCost < 0) throw new BadRequestError("Unit cost cannot be negative.");
            const initialStock = optionalDecimal(body, "initialStock", 3);
            if (initialStock !== null && initialStock < 0) throw new BadRequestError("Initial stock cannot be negative.");

            const created = await db.withTransaction(async (tx) => {
                const ins = await tx.exec(
                    "INSERT INTO ingredients (restaurant_id, name, unit, minimum_stock, unit_cost, is_active) VALUES (?, ?, ?, ?, ?, 1)",
                    [rid, name, unit, db.dec(scale(minStock, 3).toFixed(3)), db.dec(scale(unitCost, 4).toFixed(4))]
                );
                if (initialStock !== null && initialStock > 0) {
                    await applyMovement(tx, rid, branchId, ins.insertId, "adjustment", initialStock, unitCost, "opening_stock", ins.insertId, "Opening stock", user.id);
                }
                await logAudit(tx, rid, branchId, user.id, "ingredient.created", "ingredient", ins.insertId, `Ingredient created: ${name}`, ip);
                return getIngredient(tx, rid, branchId, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }

        if (path === "/api/inventory/adjustments" && method === "POST") {
            const body = await readJsonObject(req);
            const branchId = activeBranchId(user);
            const ingredientId = requiredPositiveId(body, "ingredientId");
            const movementType = Object.hasOwn(body, "movementType") ? requiredString(body, "movementType", 20) : "adjustment";
            if (!["adjustment", "return", "purchase"].includes(movementType)) {
                throw new BadRequestError("Movement type must be adjustment, return, or purchase.");
            }
            const delta = requiredDecimal(body, "quantityChange", 3);
            if (delta === 0) throw new BadRequestError("Quantity change cannot be zero.");
            const note = requiredString(body, "note", 255);

            const updated = await db.withTransaction(async (tx) => {
                const cRows = await tx.query("SELECT unit_cost FROM ingredients WHERE id=? AND restaurant_id=?", [ingredientId, rid]);
                const cost = cRows.length > 0 ? Number(cRows[0].unit_cost) : null;
                await applyMovement(tx, rid, branchId, ingredientId, movementType, delta, cost, "manual_adjustment", null, note, user.id);
                await logAudit(tx, rid, branchId, user.id, "inventory.adjusted", "ingredient", ingredientId, `${movementType} ${delta}: ${note}`, ip);
                return getIngredient(tx, rid, branchId, ingredientId);
            });
            sendData(req, res, 201, updated);
            return;
        }

        const segs = path.split("/");
        if (segs.length === 5 && segs[3] === "ingredients") {
            const id = parseId(segs[4]);
            if (method === "PUT" || method === "PATCH") {
                const body = await readJsonObject(req);
                const name = requiredString(body, "name", 120);
                const unit = requiredString(body, "unit", 20);
                const minStock = requiredDecimal(body, "minimumStock", 3);
                const unitCost = requiredDecimal(body, "unitCost", 4);
                if (minStock < 0 || unitCost < 0) throw new BadRequestError("Minimum stock and unit cost must be non-negative.");
                const active = booleanOrDefault(body, "isActive", true);

                const updated = await db.withTransaction(async (tx) => {
                    const upd = await tx.exec(
                        "UPDATE ingredients SET name=?, unit=?, minimum_stock=?, unit_cost=?, is_active=? WHERE id=? AND restaurant_id=?",
                        [name, unit, db.dec(scale(minStock, 3).toFixed(3)), db.dec(scale(unitCost, 4).toFixed(4)), active, id, rid]
                    );
                    if (!upd.affectedRows) throw new NotFoundError("Ingredient not found.");
                    await logAudit(tx, rid, user.activeBranchId, user.id, "ingredient.updated", "ingredient", id, `Ingredient updated: ${name}`, ip);
                    return getIngredient(tx, rid, user.activeBranchId, id);
                });
                sendData(req, res, 200, updated);
                return;
            }
            if (method === "DELETE") {
                await db.withTransaction(async (tx) => {
                    const upd = await tx.exec("UPDATE ingredients SET is_active=0 WHERE id=? AND restaurant_id=?", [id, rid]);
                    if (!upd.affectedRows) throw new NotFoundError("Ingredient not found.");
                    await logAudit(tx, rid, user.activeBranchId, user.id, "ingredient.deactivated", "ingredient", id, "Ingredient deactivated", ip);
                });
                sendMessage(req, res, 200, "Ingredient deactivated.", null);
                return;
            }
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Inventory endpoint not found.");
    } catch (err) {
        handleException(req, res, "inventory.request.failed", err);
    }
}

export async function handleWastage(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, OPTIONS")) return;
    const method = req.method.toUpperCase();
    try {
        if (req.pathname === "/api/wastage" && method === "GET") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier"]), "inventory.view", true);
            const rid = restaurantId(user);
            const branchId = scopedBranchId(user);
            const reason = allowedQuery(req.searchParams, "reason", new Set(["expired", "damaged", "preparation_error", "other"]));
            let sql = `SELECT w.id, w.ingredient_id, i.name AS ingredient_name, i.unit, i.unit_cost,
                              w.quantity, w.reason, w.notes, w.recorded_at, u.full_name AS actor_name
                       FROM wastage_records w
                       JOIN ingredients i ON i.id = w.ingredient_id
                       LEFT JOIN users u ON u.id = w.recorded_by
                       WHERE w.restaurant_id=?`;
            const params = [rid];
            if (branchId !== null) { sql += " AND w.branch_id=?"; params.push(branchId); }
            if (reason) { sql += " AND w.reason=?"; params.push(reason); }
            sql += " ORDER BY w.recorded_at DESC, w.id DESC LIMIT 100";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, {
                success: true,
                wastage: rows.map((r) => {
                    const qty = Number(r.quantity);
                    const cost = Number(r.unit_cost);
                    return {
                        id: Number(r.id),
                        ingredientId: Number(r.ingredient_id),
                        ingredientName: r.ingredient_name,
                        unit: r.unit,
                        quantity: qty,
                        estimatedCost: money(qty * cost),
                        reason: r.reason,
                        notes: r.notes ?? null,
                        actorName: r.actor_name ?? null,
                        recordedAt: String(r.recorded_at)
                    };
                })
            });
            return;
        }
        if (req.pathname === "/api/wastage" && method === "POST") {
            const user = await requireAccess(req, new Set(["restaurant_admin"]), "inventory.manage", true);
            const rid = restaurantId(user);
            const branchId = user.activeBranchId;
            const body = await readJsonObject(req);
            const ingredientId = requiredPositiveId(body, "ingredientId");
            const quantity = requiredDecimal(body, "quantity", 3);
            if (quantity <= 0) throw new BadRequestError("Wastage quantity must be greater than zero.");
            const reason = requiredString(body, "reason", 30);
            if (!["expired", "damaged", "preparation_error", "other"].includes(reason)) {
                throw new BadRequestError("Reason must be expired, damaged, preparation_error, or other.");
            }
            const notes = optionalString(body, "notes", 255);

            const created = await db.withTransaction(async (tx) => {
                const ips = await tx.query("SELECT unit_cost FROM ingredients WHERE id=? AND restaurant_id=?", [ingredientId, rid]);
                if (ips.length === 0) throw new NotFoundError("Ingredient not found.");
                const unitCost = Number(ips[0].unit_cost);
                const ins = await tx.exec(
                    "INSERT INTO wastage_records (restaurant_id, branch_id, ingredient_id, quantity, reason, notes, recorded_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
                    [rid, branchId, ingredientId, db.dec(scale(quantity, 3).toFixed(3)), reason, notes, user.id]
                );
                await applyMovement(
                    tx,
                    rid,
                    branchId,
                    ingredientId,
                    "wastage",
                    -quantity,
                    unitCost,
                    "wastage",
                    ins.insertId,
                    `Wastage (${reason})${notes ? `: ${notes}` : ""}`,
                    user.id
                );
                await logAudit(tx, rid, branchId, user.id, "wastage.recorded", "wastage", ins.insertId, `Recorded wastage of ${quantity} (${reason})`, clientIp(req));
                return { id: ins.insertId, ingredientId, quantity, reason };
            });
            sendData(req, res, 201, created);
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Wastage endpoint not found.");
    } catch (err) {
        handleException(req, res, "wastage.request.failed", err);
    }
}
