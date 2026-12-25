import { scale } from "./billing.js";
import * as db from "./db.js";
import { ConflictError, NotFoundError } from "./errors.js";
import { notify } from "./notifications.js";

async function syncAggregateInventoryStock(tx, rid, ingredientId) {
    const rows = await tx.query(
        "SELECT COALESCE(SUM(quantity_on_hand), 0) AS total FROM branch_inventory_stock WHERE restaurant_id=? AND ingredient_id=?",
        [rid, ingredientId]
    );
    const total = scale(rows[0]?.total ?? 0, 3);
    await tx.exec(
        `INSERT INTO inventory_stock (restaurant_id, ingredient_id, quantity_on_hand)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE quantity_on_hand = VALUES(quantity_on_hand)`,
        [rid, ingredientId, db.dec(total.toFixed(3))]
    );
}

export async function applyMovement(
    tx,
    rid,
    branchId,
    ingredientId,
    movementType,
    quantityDelta,
    unitCost,
    referenceType,
    referenceId,
    note,
    userId
) {
    const delta = scale(quantityDelta, 3);
    if (delta === 0) return;

    const ingRows = await tx.query(
        "SELECT name, unit, minimum_stock FROM ingredients WHERE id=? AND restaurant_id=? FOR UPDATE",
        [ingredientId, rid]
    );
    if (ingRows.length === 0) throw new NotFoundError("Ingredient not found.");
    const ingredientName = ingRows[0].name;
    const unit = ingRows[0].unit;
    const minStock = Number(ingRows[0].minimum_stock ?? 0);

    let newQty;
    if (branchId !== null && branchId !== undefined) {
        const sel = await tx.query(
            "SELECT id, quantity_on_hand FROM branch_inventory_stock WHERE branch_id=? AND ingredient_id=? FOR UPDATE",
            [branchId, ingredientId]
        );
        const current = sel.length > 0 ? Number(sel[0].quantity_on_hand) : 0;
        newQty = scale(current + delta, 3);
        if (newQty < 0 && movementType !== "consumption") {
            throw new ConflictError(`Insufficient stock for ingredient: ${ingredientName}`);
        }
        if (newQty < 0) newQty = 0;
        if (sel.length === 0) {
            await tx.exec(
                "INSERT INTO branch_inventory_stock (restaurant_id, branch_id, ingredient_id, quantity_on_hand) VALUES (?, ?, ?, ?)",
                [rid, branchId, ingredientId, db.dec(newQty.toFixed(3))]
            );
        } else {
            await tx.exec("UPDATE branch_inventory_stock SET quantity_on_hand=? WHERE id=?", [
                db.dec(newQty.toFixed(3)),
                Number(sel[0].id)
            ]);
        }
        await syncAggregateInventoryStock(tx, rid, ingredientId);
    } else {
        const sel = await tx.query(
            "SELECT id, quantity_on_hand FROM inventory_stock WHERE ingredient_id=? AND restaurant_id=? FOR UPDATE",
            [ingredientId, rid]
        );
        const current = sel.length > 0 ? Number(sel[0].quantity_on_hand) : 0;
        newQty = scale(current + delta, 3);
        if (newQty < 0 && movementType !== "consumption") {
            throw new ConflictError(`Insufficient stock for ingredient: ${ingredientName}`);
        }
        if (newQty < 0) newQty = 0;
        if (sel.length === 0) {
            await tx.exec(
                "INSERT INTO inventory_stock (restaurant_id, ingredient_id, quantity_on_hand) VALUES (?, ?, ?)",
                [rid, ingredientId, db.dec(newQty.toFixed(3))]
            );
        } else {
            await tx.exec("UPDATE inventory_stock SET quantity_on_hand=? WHERE id=?", [
                db.dec(newQty.toFixed(3)),
                Number(sel[0].id)
            ]);
        }
    }

    await tx.exec(
        `INSERT INTO stock_movements
            (restaurant_id, branch_id, ingredient_id, movement_type, quantity_change, unit_cost,
             reference_type, reference_id, note, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            rid,
            branchId ?? null,
            ingredientId,
            movementType,
            db.dec(delta.toFixed(3)),
            unitCost !== null && unitCost !== undefined ? db.dec(scale(unitCost, 4).toFixed(4)) : null,
            referenceType ?? null,
            referenceId ?? null,
            note ?? null,
            userId ?? null
        ]
    );

    if (minStock > 0 && newQty <= minStock) {
        await notify(
            tx,
            rid,
            branchId ?? null,
            null,
            "restaurant_admin",
            "low_stock",
            `Low stock alert: ${ingredientName}`,
            `${ingredientName} is at ${newQty} ${unit} (minimum ${minStock} ${unit}).`,
            "ingredient",
            ingredientId
        );
    }
}

export async function deductRecipesForOrder(tx, rid, orderId, userId) {
    const setRows = await tx.query("SELECT auto_deduct_inventory FROM restaurant_settings WHERE restaurant_id=?", [rid]);
    const autoDeduct = setRows.length === 0 ? true : Boolean(setRows[0].auto_deduct_inventory);
    if (!autoDeduct) return;

    const ordRows = await tx.query(
        "SELECT branch_id, order_number FROM orders WHERE id=? AND restaurant_id=? FOR UPDATE",
        [orderId, rid]
    );
    if (ordRows.length === 0) return;
    const branchId = ordRows[0].branch_id ?? null;
    const orderNumber = ordRows[0].order_number;

    const undeducted = await tx.query(
        "SELECT id FROM order_items WHERE order_id=? AND inventory_deducted=0 FOR UPDATE",
        [orderId]
    );
    if (undeducted.length === 0) return;

    const deductions = await tx.query(
        `SELECT ri.ingredient_id,
                SUM(oi.quantity * (ri.quantity_required / r.yield_quantity)) AS total_needed,
                i.unit_cost
         FROM order_items oi
         JOIN recipes r ON r.menu_item_id = oi.menu_item_id AND r.restaurant_id = ?
         JOIN recipe_ingredients ri ON ri.recipe_id = r.id
         JOIN ingredients i ON i.id = ri.ingredient_id AND i.restaurant_id = ?
         WHERE oi.order_id = ? AND oi.inventory_deducted = 0
         GROUP BY ri.ingredient_id, i.unit_cost`,
        [rid, rid, orderId]
    );

    for (const row of deductions) {
        const qty = scale(row.total_needed, 3);
        if (qty > 0) {
            await applyMovement(
                tx,
                rid,
                branchId,
                Number(row.ingredient_id),
                "consumption",
                -qty,
                row.unit_cost,
                "order",
                orderId,
                `Auto consumption for order ${orderNumber}`,
                userId
            );
        }
    }

    await tx.exec("UPDATE order_items SET inventory_deducted=1 WHERE order_id=? AND inventory_deducted=0", [orderId]);
    await tx.exec("UPDATE orders SET inventory_deducted=1 WHERE id=? AND restaurant_id=?", [orderId, rid]);
}
