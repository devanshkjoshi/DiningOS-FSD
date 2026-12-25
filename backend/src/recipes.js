import { logAudit } from "./audit.js";
import { requireAccess, restaurantId } from "./auth.js";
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
import {
    optionalDecimal,
    optionalObjectList,
    optionalString,
    requiredDecimal,
    requiredPositiveId
} from "./validation.js";

async function loadRecipeIngredients(executor, rid) {
    const rows = await executor.query(
        `SELECT ri.recipe_id, ri.ingredient_id, i.name AS ingredient_name, i.unit,
                i.unit_cost, ri.quantity_required
         FROM recipe_ingredients ri
         JOIN recipes r ON r.id = ri.recipe_id
         JOIN ingredients i ON i.id = ri.ingredient_id
         WHERE r.restaurant_id=?
         ORDER BY i.name ASC`,
        [rid]
    );
    const map = new Map();
    for (const r of rows) {
        const ridKey = Number(r.recipe_id);
        if (!map.has(ridKey)) map.set(ridKey, []);
        const qty = Number(r.quantity_required);
        const unitCost = Number(r.unit_cost);
        map.get(ridKey).push({
            ingredientId: Number(r.ingredient_id),
            ingredientName: r.ingredient_name,
            unit: r.unit,
            unitCost,
            quantityRequired: qty,
            lineCost: money(qty * unitCost)
        });
    }
    return map;
}

function buildRecipeMap(r, lines) {
    let totalCost = 0;
    for (const line of lines) totalCost = money(totalCost + line.lineCost);
    const yieldQty = Number(r.yield_quantity);
    const costPerServing = yieldQty > 0 ? money(totalCost / yieldQty) : totalCost;
    return {
        id: Number(r.id),
        menuItemId: Number(r.menu_item_id),
        menuItemName: r.menu_item_name,
        menuPrice: Number(r.menu_price),
        yieldQuantity: yieldQty,
        instructions: r.instructions ?? null,
        ingredients: lines,
        totalCost,
        costPerServing,
        updatedAt: r.updated_at != null ? String(r.updated_at) : null
    };
}

async function getRecipeById(executor, rid, recipeId) {
    const lines = await loadRecipeIngredients(executor, rid);
    const rows = await executor.query(
        `SELECT r.id, r.menu_item_id, m.name AS menu_item_name, m.price AS menu_price,
                r.yield_quantity, r.instructions, r.updated_at
         FROM recipes r JOIN menu_items m ON m.id = r.menu_item_id
         WHERE r.id=? AND r.restaurant_id=?`,
        [recipeId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Recipe not found.");
    return buildRecipeMap(rows[0], lines.get(recipeId) ?? []);
}

export async function handleRecipes(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "inventory.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/recipes" && method === "GET") {
            const linesByRecipe = await loadRecipeIngredients(db, rid);
            const rows = await db.query(
                `SELECT r.id, r.menu_item_id, m.name AS menu_item_name, m.price AS menu_price,
                        r.yield_quantity, r.instructions, r.updated_at
                 FROM recipes r JOIN menu_items m ON m.id = r.menu_item_id
                 WHERE r.restaurant_id=? ORDER BY m.name ASC`,
                [rid]
            );
            sendOk(req, res, 200, {
                success: true,
                recipes: rows.map((r) => buildRecipeMap(r, linesByRecipe.get(Number(r.id)) ?? []))
            });
            return;
        }

        const saveRecipe = async (recipeId) => {
            const body = await readJsonObject(req);
            const menuItemId = requiredPositiveId(body, "menuItemId");
            const yieldQty = optionalDecimal(body, "yieldQuantity", 3) ?? 1;
            if (yieldQty <= 0) throw new BadRequestError("Yield quantity must be greater than zero.");
            const instructions = optionalString(body, "instructions", 4000);
            const ingredients = optionalObjectList(body, "ingredients");
            if (!ingredients || ingredients.length === 0) {
                throw new BadRequestError("At least one recipe ingredient is required.");
            }
            const parsedLines = [];
            const seen = new Set();
            for (const row of ingredients) {
                const ingId = requiredPositiveId(row, "ingredientId");
                if (seen.has(ingId)) throw new BadRequestError("Duplicate ingredient in recipe.");
                seen.add(ingId);
                const qtyReq = requiredDecimal(row, "quantityRequired", 3);
                if (qtyReq <= 0) throw new BadRequestError("Ingredient quantity must be positive.");
                parsedLines.push({ ingId, qtyReq });
            }

            return db.withTransaction(async (tx) => {
                const mRows = await tx.query("SELECT id FROM menu_items WHERE id=? AND restaurant_id=?", [menuItemId, rid]);
                if (mRows.length === 0) throw new NotFoundError("Menu item not found.");
                for (const line of parsedLines) {
                    const iRows = await tx.query("SELECT id FROM ingredients WHERE id=? AND restaurant_id=?", [line.ingId, rid]);
                    if (iRows.length === 0) throw new NotFoundError("Ingredient not found.");
                }
                let targetId;
                if (recipeId === null) {
                    const ins = await tx.exec(
                        "INSERT INTO recipes (restaurant_id, menu_item_id, yield_quantity, instructions) VALUES (?, ?, ?, ?)",
                        [rid, menuItemId, db.dec(scale(yieldQty, 3).toFixed(3)), instructions]
                    );
                    targetId = ins.insertId;
                } else {
                    targetId = recipeId;
                    const upd = await tx.exec(
                        "UPDATE recipes SET menu_item_id=?, yield_quantity=?, instructions=? WHERE id=? AND restaurant_id=?",
                        [menuItemId, db.dec(scale(yieldQty, 3).toFixed(3)), instructions, targetId, rid]
                    );
                    if (!upd.affectedRows) throw new NotFoundError("Recipe not found.");
                    await tx.exec("DELETE FROM recipe_ingredients WHERE recipe_id=?", [targetId]);
                }
                for (const line of parsedLines) {
                    await tx.exec(
                        "INSERT INTO recipe_ingredients (recipe_id, ingredient_id, quantity_required) VALUES (?, ?, ?)",
                        [targetId, line.ingId, db.dec(scale(line.qtyReq, 3).toFixed(3))]
                    );
                }
                await logAudit(
                    tx,
                    rid,
                    user.activeBranchId,
                    user.id,
                    recipeId === null ? "recipe.created" : "recipe.updated",
                    "recipe",
                    targetId,
                    `Recipe saved for menu item #${menuItemId}`,
                    ip
                );
                return getRecipeById(tx, rid, targetId);
            });
        };

        if (path === "/api/recipes" && method === "POST") {
            sendData(req, res, 201, await saveRecipe(null));
            return;
        }
        const segs = path.split("/");
        if (segs.length === 4) {
            const id = parseId(segs[3]);
            if (method === "PUT" || method === "PATCH") {
                sendData(req, res, 200, await saveRecipe(id));
                return;
            }
            if (method === "DELETE") {
                await db.withTransaction(async (tx) => {
                    const del = await tx.exec("DELETE FROM recipes WHERE id=? AND restaurant_id=?", [id, rid]);
                    if (!del.affectedRows) throw new NotFoundError("Recipe not found.");
                    await logAudit(tx, rid, user.activeBranchId, user.id, "recipe.deleted", "recipe", id, "Recipe deleted", ip);
                });
                sendMessage(req, res, 200, "Recipe deleted.", null);
                return;
            }
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Recipe endpoint not found.");
    } catch (err) {
        handleException(req, res, "recipes.request.failed", err);
    }
}
