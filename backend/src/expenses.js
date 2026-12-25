import { logAudit } from "./audit.js";
import { activeBranchId, ensureBranchAccess, requireAccess, restaurantId, scopedBranchId } from "./auth.js";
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
    sendMessage,
    sendOk
} from "./http-utils.js";
import { saveBase64Image } from "./uploads.js";
import {
    dateQuery,
    optionalQuery,
    optionalString,
    parseDateString,
    requiredDecimal,
    requiredPositiveId,
    requiredString
} from "./validation.js";

function mapExpense(r) {
    return {
        id: Number(r.id),
        branchId: r.branch_id ?? null,
        categoryId: Number(r.category_id),
        categoryName: r.category_name,
        title: r.title,
        amount: Number(r.amount),
        expenseDate: String(r.expense_date).slice(0, 10),
        paymentMethod: r.payment_method,
        notes: r.notes ?? null,
        receiptPath: r.receipt_path ?? null,
        status: r.status,
        voidReason: r.void_reason ?? null,
        actorName: r.actor_name ?? null,
        createdAt: String(r.created_at)
    };
}

async function getExpenseById(executor, rid, id) {
    const rows = await executor.query(
        `SELECT e.id, e.branch_id, e.category_id, ec.name AS category_name, e.title,
                e.amount, e.expense_date, e.payment_method, e.notes, e.receipt_path,
                e.status, e.void_reason, e.created_at, u.full_name AS actor_name
         FROM expenses e
         JOIN expense_categories ec ON ec.id = e.category_id
         LEFT JOIN users u ON u.id = e.created_by
         WHERE e.id=? AND e.restaurant_id=?`,
        [id, rid]
    );
    if (rows.length === 0) throw new NotFoundError("Expense not found.");
    return mapExpense(rows[0]);
}

export async function handleExpenseCategories(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "expenses.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/expense-categories" && method === "GET") {
            const rows = await db.query(
                "SELECT id, name FROM expense_categories WHERE restaurant_id=? ORDER BY name ASC",
                [rid]
            );
            sendOk(req, res, 200, {
                success: true,
                categories: rows.map((r) => ({ id: Number(r.id), name: r.name }))
            });
            return;
        }
        const saveCat = async (id) => {
            const body = await readJsonObject(req);
            const name = requiredString(body, "name", 100);
            return db.withTransaction(async (tx) => {
                let targetId;
                if (id === null) {
                    const ins = await tx.exec(
                        "INSERT INTO expense_categories (restaurant_id, name) VALUES (?, ?)",
                        [rid, name]
                    );
                    targetId = ins.insertId;
                } else {
                    targetId = id;
                    const upd = await tx.exec(
                        "UPDATE expense_categories SET name=? WHERE id=? AND restaurant_id=?",
                        [name, targetId, rid]
                    );
                    if (!upd.affectedRows) throw new NotFoundError("Expense category not found.");
                }
                await logAudit(
                    tx,
                    rid,
                    user.activeBranchId,
                    user.id,
                    id === null ? "expense_category.created" : "expense_category.updated",
                    "expense_category",
                    targetId,
                    `Category: ${name}`,
                    ip
                );
                return { id: targetId, name };
            });
        };
        if (path === "/api/expense-categories" && method === "POST") {
            sendData(req, res, 201, await saveCat(null));
            return;
        }
        const segs = path.split("/");
        if (segs.length === 4) {
            const id = parseId(segs[3]);
            if (method === "PUT" || method === "PATCH") {
                sendData(req, res, 200, await saveCat(id));
                return;
            }
            if (method === "DELETE") {
                await db.withTransaction(async (tx) => {
                    const del = await tx.exec("DELETE FROM expense_categories WHERE id=? AND restaurant_id=?", [id, rid]);
                    if (!del.affectedRows) throw new NotFoundError("Expense category not found.");
                    await logAudit(tx, rid, user.activeBranchId, user.id, "expense_category.deleted", "expense_category", id, "Expense category deleted", ip);
                });
                sendMessage(req, res, 200, "Expense category deleted.", null);
                return;
            }
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Expense category endpoint not found.");
    } catch (err) {
        handleException(req, res, "expense_categories.request.failed", err);
    }
}

export async function handleExpenses(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PUT, PATCH, DELETE, OPTIONS")) return;
    const path = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "expenses.manage", true);
        const rid = restaurantId(user);
        const ip = clientIp(req);

        if (path === "/api/expenses" && method === "GET") {
            const branchId = scopedBranchId(user);
            const search = optionalQuery(req.searchParams, "search");
            const catParam = optionalQuery(req.searchParams, "categoryId");
            const from = dateQuery(req.searchParams, "from");
            const to = dateQuery(req.searchParams, "to");
            const includeVoid = String(req.searchParams.get("includeVoid") || "").toLowerCase() === "true";

            let sql = `SELECT e.id, e.branch_id, e.category_id, ec.name AS category_name, e.title,
                              e.amount, e.expense_date, e.payment_method, e.notes, e.receipt_path,
                              e.status, e.void_reason, e.created_at, u.full_name AS actor_name
                       FROM expenses e
                       JOIN expense_categories ec ON ec.id = e.category_id
                       LEFT JOIN users u ON u.id = e.created_by
                       WHERE e.restaurant_id=?`;
            const params = [rid];
            if (branchId !== null) { sql += " AND e.branch_id=?"; params.push(branchId); }
            if (!includeVoid) sql += " AND e.status='active'";
            if (catParam) { sql += " AND e.category_id=?"; params.push(parseId(catParam)); }
            if (from) { sql += " AND e.expense_date >= ?"; params.push(db.sqlDate(from)); }
            if (to) { sql += " AND e.expense_date <= ?"; params.push(db.sqlDate(to)); }
            if (search) {
                sql += " AND (e.title LIKE ? OR e.notes LIKE ? OR ec.name LIKE ?)";
                const like = `%${search}%`;
                params.push(like, like, like);
            }
            sql += " ORDER BY e.expense_date DESC, e.id DESC LIMIT 100";

            const rows = await db.query(sql, params);
            let totalAmount = 0;
            const expenses = rows.map((r) => {
                if (r.status === "active") totalAmount = money(totalAmount + Number(r.amount));
                return mapExpense(r);
            });
            sendOk(req, res, 200, { success: true, expenses, totalAmount });
            return;
        }

        const saveExpense = async (id) => {
            const body = await readJsonObject(req);
            const branchId = activeBranchId(user);
            const categoryId = requiredPositiveId(body, "categoryId");
            const title = requiredString(body, "title", 150);
            const amount = requiredDecimal(body, "amount", 2);
            validateMoney(amount, "Amount");
            if (amount <= 0) throw new BadRequestError("Expense amount must be greater than zero.");
            const expenseDate = parseDateString(requiredString(body, "expenseDate", 20), "Expense date must use YYYY-MM-DD.");
            const paymentMethod = requiredString(body, "paymentMethod", 20);
            if (!["cash", "upi", "card", "bank_transfer", "other"].includes(paymentMethod)) {
                throw new BadRequestError("Invalid payment method.");
            }
            const notes = optionalString(body, "notes", 2000);
            const receiptData = optionalString(body, "receiptData", 300_000);
            const receiptPath = receiptData ? await saveBase64Image("receipts", receiptData) : null;

            return db.withTransaction(async (tx) => {
                const cats = await tx.query("SELECT id FROM expense_categories WHERE id=? AND restaurant_id=?", [categoryId, rid]);
                if (cats.length === 0) throw new NotFoundError("Expense category not found.");
                let targetId;
                if (id === null) {
                    const ins = await tx.exec(
                        `INSERT INTO expenses
                            (restaurant_id, branch_id, category_id, title, amount, expense_date, payment_method, notes, receipt_path, status, created_by)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
                        [rid, branchId, categoryId, title, db.dec(money(amount).toFixed(2)), db.sqlDate(expenseDate), paymentMethod, notes, receiptPath, user.id]
                    );
                    targetId = ins.insertId;
                } else {
                    targetId = id;
                    const chk = await tx.query("SELECT branch_id, status, receipt_path FROM expenses WHERE id=? AND restaurant_id=? FOR UPDATE", [targetId, rid]);
                    if (chk.length === 0) throw new NotFoundError("Expense not found.");
                    ensureBranchAccess(user, chk[0].branch_id ?? null);
                    if (chk[0].status === "void") throw new ConflictError("Voided expenses cannot be edited.");
                    const finalReceipt = receiptPath ?? chk[0].receipt_path ?? null;
                    await tx.exec(
                        `UPDATE expenses SET category_id=?, title=?, amount=?, expense_date=?, payment_method=?, notes=?, receipt_path=?
                         WHERE id=? AND restaurant_id=?`,
                        [categoryId, title, db.dec(money(amount).toFixed(2)), db.sqlDate(expenseDate), paymentMethod, notes, finalReceipt, targetId, rid]
                    );
                }
                await logAudit(tx, rid, branchId, user.id, id === null ? "expense.created" : "expense.updated", "expense", targetId, `${title} (${amount})`, ip);
                return getExpenseById(tx, rid, targetId);
            });
        };

        const voidExp = async (id, body) => {
            const reason = body && Object.hasOwn(body, "reason") ? requiredString(body, "reason", 255) : "Voided by administrator";
            return db.withTransaction(async (tx) => {
                const chk = await tx.query("SELECT branch_id, status FROM expenses WHERE id=? AND restaurant_id=? FOR UPDATE", [id, rid]);
                if (chk.length === 0) throw new NotFoundError("Expense not found.");
                const expBranchId = chk[0].branch_id ?? null;
                ensureBranchAccess(user, expBranchId);
                if (chk[0].status !== "active") throw new NotFoundError("Active expense not found.");
                await tx.exec(
                    "UPDATE expenses SET status='void', void_reason=?, voided_by=?, voided_at=NOW() WHERE id=? AND restaurant_id=? AND status='active'",
                    [reason, user.id, id, rid]
                );
                await logAudit(tx, rid, expBranchId, user.id, "expense.voided", "expense", id, `Expense voided: ${reason}`, ip);
                return getExpenseById(tx, rid, id);
            });
        };

        if (path === "/api/expenses" && method === "POST") {
            sendData(req, res, 201, await saveExpense(null));
            return;
        }
        const segs = path.split("/");
        if (segs.length === 4) {
            const id = parseId(segs[3]);
            if (method === "PUT" || method === "PATCH") {
                sendData(req, res, 200, await saveExpense(id));
                return;
            }
            if (method === "DELETE") {
                sendData(req, res, 200, await voidExp(id, null));
                return;
            }
        }
        if (segs.length === 5 && segs[4] === "void" && method === "POST") {
            sendData(req, res, 200, await voidExp(parseId(segs[3]), await readJsonObject(req)));
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Expense endpoint not found.");
    } catch (err) {
        handleException(req, res, "expenses.request.failed", err);
    }
}
