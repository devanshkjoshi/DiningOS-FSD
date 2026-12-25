import * as db from "./db.js";
import { NotFoundError } from "./errors.js";
import { queryInt } from "./validation.js";

export async function notify(
    executor,
    restaurantId,
    branchId,
    userId,
    targetRole,
    type,
    title,
    message,
    entityType,
    entityId
) {
    try {
        await executor.exec(
            `INSERT INTO notifications
                (restaurant_id, branch_id, user_id, target_role, type, title, message, entity_type, entity_id)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                restaurantId ?? null,
                branchId ?? null,
                userId ?? null,
                targetRole ?? null,
                type,
                title,
                message,
                entityType ?? null,
                entityId ?? null
            ]
        );
    } catch {
        // Notification insert failure must not crash primary workflow
    }
}

export async function listNotificationsForUser(user, searchParams) {
    const limit = Math.min(queryInt(searchParams, "limit", 30), 100);
    const unreadOnly = String(searchParams.get("unreadOnly") || "").toLowerCase() === "true";

    let sql = `SELECT id, restaurant_id, branch_id, type, title, message, entity_type, entity_id,
                      is_read, read_at, created_at
               FROM notifications WHERE 1=1`;
    const params = [];
    if (user.role === "super_admin") {
        sql += " AND (restaurant_id IS NULL OR user_id=? OR target_role='super_admin')";
        params.push(user.id);
    } else {
        sql += " AND restaurant_id=? AND (user_id IS NULL OR user_id=?)";
        params.push(user.restaurantId, user.id);
        sql += " AND (target_role IS NULL OR target_role=?)";
        params.push(user.role);
        if (user.activeBranchId !== null) {
            sql += " AND (branch_id IS NULL OR branch_id=?)";
            params.push(user.activeBranchId);
        }
    }
    if (unreadOnly) sql += " AND is_read=0";
    sql += " ORDER BY created_at DESC, id DESC LIMIT ?";
    params.push(limit);

    const rows = await db.query(sql, params);
    let unreadCount = 0;
    const notifications = rows.map((r) => {
        const read = Boolean(r.is_read);
        if (!read) unreadCount += 1;
        return {
            id: Number(r.id),
            restaurantId: r.restaurant_id ?? null,
            branchId: r.branch_id ?? null,
            type: r.type,
            title: r.title,
            message: r.message,
            entityType: r.entity_type ?? null,
            entityId: r.entity_id ?? null,
            isRead: read,
            status: read ? "read" : "unread",
            readAt: r.read_at != null ? String(r.read_at) : null,
            date: r.created_at != null ? String(r.created_at) : null
        };
    });
    return { notifications, unreadCount };
}

export async function markNotificationRead(user, notificationId) {
    const sql =
        user.role === "super_admin"
            ? "UPDATE notifications SET is_read=1, read_at=NOW() WHERE id=? AND (restaurant_id IS NULL OR user_id=?)"
            : "UPDATE notifications SET is_read=1, read_at=NOW() WHERE id=? AND restaurant_id=? AND (user_id IS NULL OR user_id=?)";
    const params =
        user.role === "super_admin"
            ? [notificationId, user.id]
            : [notificationId, user.restaurantId, user.id];
    const res = await db.exec(sql, params);
    if (!res.affectedRows) throw new NotFoundError("Notification not found.");
}

export async function markAllNotificationsRead(user) {
    const sql =
        user.role === "super_admin"
            ? "UPDATE notifications SET is_read=1, read_at=NOW() WHERE is_read=0 AND (restaurant_id IS NULL OR user_id=?)"
            : "UPDATE notifications SET is_read=1, read_at=NOW() WHERE is_read=0 AND restaurant_id=? AND (user_id IS NULL OR user_id=?)";
    const params = user.role === "super_admin" ? [user.id] : [user.restaurantId, user.id];
    await db.exec(sql, params);
}
