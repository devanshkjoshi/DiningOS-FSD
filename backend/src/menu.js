import { logAudit } from "./audit.js";
import { requireAccess, restaurantId } from "./auth.js";
import { money, validateMoney } from "./billing.js";
import * as db from "./db.js";
import { BadRequestError, ConflictError, NotFoundError } from "./errors.js";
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
import { saveBase64Image } from "./uploads.js";
import {
    booleanOrDefault,
    optionalDecimal,
    optionalInt,
    optionalObjectList,
    optionalPositiveId,
    optionalQuery,
    optionalString,
    requiredDecimal,
    requiredPositiveId,
    requiredString
} from "./validation.js";

function mapCategory(r) {
    return {
        id: Number(r.id),
        name: r.name,
        description: r.description ?? null,
        displayOrder: Number(r.display_order),
        isActive: Boolean(r.is_active),
        itemCount: Number(r.item_count ?? 0),
        createdAt: r.created_at != null ? String(r.created_at) : null,
        updatedAt: r.updated_at != null ? String(r.updated_at) : null
    };
}

function mapMenuItem(r) {
    const available = Boolean(r.is_available);
    return {
        id: Number(r.id),
        categoryId: Number(r.category_id),
        categoryName: r.category_name,
        name: r.name,
        description: r.description ?? null,
        imagePath: r.image_path ?? null,
        price: Number(r.price),
        available,
        isAvailable: available,
        isActive: Boolean(r.is_active),
        preparationMinutes:
            r.preparation_minutes === null || r.preparation_minutes === undefined
                ? null
                : Number(r.preparation_minutes),
        createdAt: r.created_at != null ? String(r.created_at) : null,
        updatedAt: r.updated_at != null ? String(r.updated_at) : null
    };
}

export async function loadModifiers(executor, rid) {
    const rows = await executor.query(
        `SELECT id, menu_item_id, name, price_delta, is_active
         FROM menu_item_modifiers
         WHERE restaurant_id=? AND is_active=1
         ORDER BY id ASC`,
        [rid]
    );
    const map = new Map();
    for (const r of rows) {
        const itemId = Number(r.menu_item_id);
        if (!map.has(itemId)) map.set(itemId, []);
        map.get(itemId).push({
            id: Number(r.id),
            name: r.name,
            priceDelta: Number(r.price_delta),
            isActive: Boolean(r.is_active)
        });
    }
    return map;
}

async function getCategoryById(executor, rid, id) {
    const rows = await executor.query(
        `SELECT c.id, c.name, c.description, c.display_order, c.is_active, c.created_at, c.updated_at,
                (SELECT COUNT(*) FROM menu_items m WHERE m.category_id=c.id AND m.is_active=1) AS item_count
         FROM categories c WHERE c.id=? AND c.restaurant_id=?`,
        [id, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Category not found.");
    return mapCategory(rows[0]);
}

async function getMenuItemById(executor, rid, itemId) {
    const rows = await executor.query(
        `SELECT m.id, m.category_id, c.name AS category_name, m.name, m.description,
                m.image_path, m.price, m.is_available, m.is_active, m.preparation_minutes,
                m.created_at, m.updated_at
         FROM menu_items m
         JOIN categories c ON c.id = m.category_id
         WHERE m.id=? AND m.restaurant_id=?`,
        [itemId, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Menu item not found.");
    const item = mapMenuItem(rows[0]);
    const mods = await loadModifiers(executor, rid);
    item.modifiers = mods.get(itemId) ?? [];
    return item;
}

async function verifyCategory(tx, rid, categoryId) {
    const rows = await tx.query("SELECT id FROM categories WHERE id=? AND restaurant_id=?", [categoryId, rid]);
    if (rows.length === 0) throw new NotFoundError("Category not found.");
}

async function syncModifiers(tx, rid, itemId, modifiers) {
    await tx.exec("UPDATE menu_item_modifiers SET is_active=0 WHERE menu_item_id=? AND restaurant_id=?", [itemId, rid]);
    for (const mod of modifiers) {
        const modName = requiredString(mod, "name", 100);
        let delta = optionalDecimal(mod, "priceDelta", 2);
        if (delta === null) delta = 0;
        validateMoney(delta, "Modifier price");
        delta = money(delta);
        const active = booleanOrDefault(mod, "isActive", true);
        const modId = optionalPositiveId(mod, "id");
        if (modId !== null) {
            const upd = await tx.exec(
                "UPDATE menu_item_modifiers SET name=?, price_delta=?, is_active=? WHERE id=? AND menu_item_id=? AND restaurant_id=?",
                [modName, db.dec(delta.toFixed(2)), active, modId, itemId, rid]
            );
            if (upd.affectedRows > 0) continue;
        }
        await tx.exec(
            "INSERT INTO menu_item_modifiers (restaurant_id, menu_item_id, name, price_delta, is_active) VALUES (?, ?, ?, ?, ?)",
            [rid, itemId, modName, db.dec(delta.toFixed(2)), active]
        );
    }
}

export async function handleCategories(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        if (path === "/api/categories" && method === "GET") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier", "kitchen_staff", "waiter"]), null, true);
            const rid = restaurantId(user);
            const search = optionalQuery(req.searchParams, "search");
            const activeOnly = String(req.searchParams.get("activeOnly") || "").toLowerCase() === "true";
            let sql = `SELECT c.id, c.name, c.description, c.display_order, c.is_active, c.created_at, c.updated_at,
                              (SELECT COUNT(*) FROM menu_items m WHERE m.category_id=c.id AND m.is_active=1) AS item_count
                       FROM categories c WHERE c.restaurant_id=?`;
            const params = [rid];
            if (activeOnly) sql += " AND c.is_active=1";
            if (search) {
                sql += " AND (c.name LIKE ? OR c.description LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like);
            }
            sql += " ORDER BY c.display_order ASC, c.name ASC";
            const rows = await db.query(sql, params);
            sendOk(req, res, 200, { success: true, categories: rows.map(mapCategory) });
            return;
        }

        const user = await requireAccess(req, new Set(["restaurant_admin"]), "menu.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/categories" && method === "POST") {
            const body = await readJsonObject(req);
            const name = requiredString(body, "name", 100);
            const description = optionalString(body, "description", 255);
            const order = Math.max(0, optionalInt(body, "displayOrder") ?? 0);
            const isActive = booleanOrDefault(body, "isActive", true);
            const created = await db.withTransaction(async (tx) => {
                const ins = await tx.exec(
                    "INSERT INTO categories (restaurant_id, name, description, display_order, is_active) VALUES (?, ?, ?, ?, ?)",
                    [rid, name, description, order, isActive]
                );
                await logAudit(tx, rid, user.activeBranchId, user.id, "category.created", "category", ins.insertId, `Category created: ${name}`, ip);
                return getCategoryById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }

        const segs = path.split("/");
        if (segs.length === 4) {
            const categoryId = parseId(segs[3]);
            if (method === "PUT" || method === "PATCH") {
                const body = await readJsonObject(req);
                const name = requiredString(body, "name", 100);
                const description = optionalString(body, "description", 255);
                const order = Math.max(0, optionalInt(body, "displayOrder") ?? 0);
                const isActive = booleanOrDefault(body, "isActive", true);
                const updated = await db.withTransaction(async (tx) => {
                    const upd = await tx.exec(
                        "UPDATE categories SET name=?, description=?, display_order=?, is_active=? WHERE id=? AND restaurant_id=?",
                        [name, description, order, isActive, categoryId, rid]
                    );
                    if (!upd.affectedRows) throw new NotFoundError("Category not found.");
                    await logAudit(tx, rid, user.activeBranchId, user.id, "category.updated", "category", categoryId, `Category updated: ${name}`, ip);
                    return getCategoryById(tx, rid, categoryId);
                });
                sendData(req, res, 200, updated);
                return;
            }
            if (method === "DELETE") {
                const resData = await db.withTransaction(async (tx) => {
                    const chk = await tx.query("SELECT id FROM categories WHERE id=? AND restaurant_id=? FOR UPDATE", [categoryId, rid]);
                    if (chk.length === 0) throw new NotFoundError("Category not found.");
                    const activeCnt = Number(
                        (await tx.query("SELECT COUNT(*) AS cnt FROM menu_items WHERE category_id=? AND restaurant_id=? AND is_active=1", [categoryId, rid]))[0]?.cnt ?? 0
                    );
                    if (activeCnt > 0) {
                        throw new ConflictError("Deactivate or reassign active menu items before removing this category.");
                    }
                    const totalCnt = Number(
                        (await tx.query("SELECT COUNT(*) AS cnt FROM menu_items WHERE category_id=? AND restaurant_id=?", [categoryId, rid]))[0]?.cnt ?? 0
                    );
                    const softDeleted = totalCnt > 0;
                    if (softDeleted) {
                        await tx.exec("UPDATE categories SET is_active=0 WHERE id=? AND restaurant_id=?", [categoryId, rid]);
                    } else {
                        await tx.exec("DELETE FROM categories WHERE id=? AND restaurant_id=?", [categoryId, rid]);
                    }
                    await logAudit(
                        tx,
                        rid,
                        user.activeBranchId,
                        user.id,
                        "category.deleted",
                        "category",
                        categoryId,
                        softDeleted ? "Category deactivated (archived items exist)" : "Category deleted",
                        ip
                    );
                    return { archived: softDeleted };
                });
                sendData(req, res, 200, resData);
                return;
            }
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Category endpoint not found.");
    } catch (err) {
        handleException(req, res, "categories.request.failed", err);
    }
}

export async function handleMenuItems(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const segs = path.split("/");
        if (method === "GET") {
            const user = await requireAccess(req, new Set(["restaurant_admin", "cashier", "kitchen_staff", "waiter"]), null, true);
            const rid = restaurantId(user);
            if (path === "/api/menu-items") {
                const search = optionalQuery(req.searchParams, "search");
                const categoryParam = optionalQuery(req.searchParams, "categoryId");
                const availableParam = optionalQuery(req.searchParams, "available");
                const includeInactive = String(req.searchParams.get("includeInactive") || "").toLowerCase() === "true";

                let sql = `SELECT m.id, m.category_id, c.name AS category_name, m.name, m.description,
                                  m.image_path, m.price, m.is_available, m.is_active, m.preparation_minutes,
                                  m.created_at, m.updated_at
                           FROM menu_items m JOIN categories c ON c.id = m.category_id
                           WHERE m.restaurant_id=?`;
                const params = [rid];
                if (!includeInactive) sql += " AND m.is_active=1";
                if (categoryParam) {
                    sql += " AND m.category_id=?";
                    params.push(parseId(categoryParam));
                }
                if (availableParam && (availableParam.toLowerCase() === "true" || availableParam === "1")) {
                    sql += " AND m.is_available=1";
                } else if (availableParam && (availableParam.toLowerCase() === "false" || availableParam === "0")) {
                    sql += " AND m.is_available=0";
                }
                if (search) {
                    sql += " AND (m.name LIKE ? OR m.description LIKE ? OR c.name LIKE ?)";
                    const like = `%${search}%`;
                    params.push(like, like, like);
                }
                sql += " ORDER BY c.display_order ASC, m.name ASC";

                const modifiersByItem = await loadModifiers(db, rid);
                const rows = await db.query(sql, params);
                const menuItems = rows.map((r) => {
                    const item = mapMenuItem(r);
                    item.modifiers = modifiersByItem.get(item.id) ?? [];
                    return item;
                });
                sendOk(req, res, 200, { success: true, menuItems });
                return;
            }
            if (segs.length === 4) {
                sendData(req, res, 200, await getMenuItemById(db, rid, parseId(segs[3])));
                return;
            }
        }

        const user = await requireAccess(req, new Set(["restaurant_admin"]), "menu.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/menu-items" && method === "POST") {
            const body = await readJsonObject(req);
            const categoryId = requiredPositiveId(body, "categoryId");
            const name = requiredString(body, "name", 140);
            const description = optionalString(body, "description", 2000);
            let price = requiredDecimal(body, "price", 2);
            validateMoney(price, "Price");
            price = money(price);
            const prepMinutes = optionalInt(body, "preparationMinutes");
            if (prepMinutes !== null && (prepMinutes < 0 || prepMinutes > 1440)) {
                throw new BadRequestError("Preparation minutes must be between 0 and 1440.");
            }
            const available = Object.hasOwn(body, "available")
                ? booleanOrDefault(body, "available", true)
                : booleanOrDefault(body, "isAvailable", true);
            const imageData = optionalString(body, "imageData", 300_000);
            const imagePath = imageData
                ? await saveBase64Image("menu", imageData)
                : optionalString(body, "imagePath", 255);
            const modifiers = optionalObjectList(body, "modifiers");

            const created = await db.withTransaction(async (tx) => {
                await verifyCategory(tx, rid, categoryId);
                const ins = await tx.exec(
                    `INSERT INTO menu_items
                        (restaurant_id, category_id, name, description, image_path, price, is_available, is_active, preparation_minutes)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
                    [rid, categoryId, name, description, imagePath, db.dec(price.toFixed(2)), available, prepMinutes]
                );
                if (modifiers !== null) await syncModifiers(tx, rid, ins.insertId, modifiers);
                await logAudit(tx, rid, user.activeBranchId, user.id, "menu_item.created", "menu_item", ins.insertId, `Menu item created: ${name}`, ip);
                return getMenuItemById(tx, rid, ins.insertId);
            });
            sendData(req, res, 201, created);
            return;
        }

        if (segs.length === 4) {
            const itemId = parseId(segs[3]);
            if (method === "PUT" || method === "PATCH") {
                const body = await readJsonObject(req);
                const categoryId = requiredPositiveId(body, "categoryId");
                const name = requiredString(body, "name", 140);
                const description = optionalString(body, "description", 2000);
                let price = requiredDecimal(body, "price", 2);
                validateMoney(price, "Price");
                price = money(price);
                const prepMinutes = optionalInt(body, "preparationMinutes");
                if (prepMinutes !== null && (prepMinutes < 0 || prepMinutes > 1440)) {
                    throw new BadRequestError("Preparation minutes must be between 0 and 1440.");
                }
                const available = Object.hasOwn(body, "available")
                    ? booleanOrDefault(body, "available", true)
                    : booleanOrDefault(body, "isAvailable", true);
                const active = booleanOrDefault(body, "isActive", true);
                const imageData = optionalString(body, "imageData", 300_000);
                const explicitImagePath = optionalString(body, "imagePath", 255);
                const modifiers = optionalObjectList(body, "modifiers");
                const uploadedImage = imageData ? await saveBase64Image("menu", imageData) : null;

                const updated = await db.withTransaction(async (tx) => {
                    const chk = await tx.query("SELECT image_path FROM menu_items WHERE id=? AND restaurant_id=? FOR UPDATE", [itemId, rid]);
                    if (chk.length === 0) throw new NotFoundError("Menu item not found.");
                    await verifyCategory(tx, rid, categoryId);
                    const finalImage = uploadedImage ?? (Object.hasOwn(body, "imagePath") ? explicitImagePath : chk[0].image_path ?? null);
                    await tx.exec(
                        `UPDATE menu_items
                         SET category_id=?, name=?, description=?, image_path=?, price=?,
                             is_available=?, is_active=?, preparation_minutes=?
                         WHERE id=? AND restaurant_id=?`,
                        [categoryId, name, description, finalImage, db.dec(price.toFixed(2)), available && active, active, prepMinutes, itemId, rid]
                    );
                    if (modifiers !== null) await syncModifiers(tx, rid, itemId, modifiers);
                    await logAudit(tx, rid, user.activeBranchId, user.id, "menu_item.updated", "menu_item", itemId, `Menu item updated: ${name}`, ip);
                    return getMenuItemById(tx, rid, itemId);
                });
                sendData(req, res, 200, updated);
                return;
            }
            if (method === "DELETE") {
                const resData = await db.withTransaction(async (tx) => {
                    const chk = await tx.query("SELECT id FROM menu_items WHERE id=? AND restaurant_id=? FOR UPDATE", [itemId, rid]);
                    if (chk.length === 0) throw new NotFoundError("Menu item not found.");
                    const refs = await tx.query(
                        "SELECT ((SELECT COUNT(*) FROM order_items WHERE menu_item_id=?) + (SELECT COUNT(*) FROM recipes WHERE menu_item_id=?)) AS cnt",
                        [itemId, itemId]
                    );
                    const hasRefs = Number(refs[0]?.cnt ?? 0) > 0;
                    if (hasRefs) {
                        await tx.exec("UPDATE menu_items SET is_active=0, is_available=0 WHERE id=? AND restaurant_id=?", [itemId, rid]);
                    } else {
                        await tx.exec("DELETE FROM menu_items WHERE id=? AND restaurant_id=?", [itemId, rid]);
                    }
                    await logAudit(
                        tx,
                        rid,
                        user.activeBranchId,
                        user.id,
                        "menu_item.deleted",
                        "menu_item",
                        itemId,
                        hasRefs ? "Menu item archived (historical orders exist)" : "Menu item deleted",
                        ip
                    );
                    return { archived: hasRefs };
                });
                sendData(req, res, 200, resData);
                return;
            }
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Menu item endpoint not found.");
    } catch (err) {
        handleException(req, res, "menu_items.request.failed", err);
    }
}
