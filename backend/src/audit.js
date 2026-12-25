import * as db from "./db.js";
import { optionalQuery, queryInt } from "./validation.js";

function truncate(val, max) {
    if (val === null || val === undefined) return null;
    const s = String(val);
    return s.length <= max ? s : s.slice(0, max);
}

export async function logAudit(
    executor,
    restaurantId,
    branchId,
    userId,
    action,
    entityType,
    entityId,
    details,
    ipAddress
) {
    try {
        await executor.exec(
            `INSERT INTO activity_logs
                (restaurant_id, branch_id, user_id, action, entity_type, entity_id, details, ip_address)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                restaurantId ?? null,
                branchId ?? null,
                userId ?? null,
                truncate(action, 100),
                truncate(entityType, 80),
                entityId ?? null,
                truncate(details, 1000),
                truncate(ipAddress, 45)
            ]
        );
    } catch {
        // Audit failure must never crash primary business flow or leak credentials
    }
}

export async function listActivityLogs(restaurantIdFilter, searchParams) {
    const page = queryInt(searchParams, "page", 1);
    const limit = Math.min(queryInt(searchParams, "limit", 25), 100);
    const offset = (page - 1) * limit;
    const search = optionalQuery(searchParams, "search");
    const action = optionalQuery(searchParams, "action");

    let where =
        " FROM activity_logs a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN restaurants r ON r.id=a.restaurant_id WHERE 1=1";
    const params = [];
    if (restaurantIdFilter !== null && restaurantIdFilter !== undefined) {
        where += " AND a.restaurant_id=?";
        params.push(restaurantIdFilter);
    }
    if (action) {
        where += " AND a.action=?";
        params.push(action);
    }
    if (search) {
        where +=
            " AND (a.action LIKE ? OR a.entity_type LIKE ? OR a.details LIKE ? OR u.full_name LIKE ? OR r.name LIKE ?)";
        const like = `%${search}%`;
        params.push(like, like, like, like, like);
    }

    const totalRows = await db.query(`SELECT COUNT(*) AS cnt${where}`, params);
    const total = Number(totalRows[0]?.cnt ?? 0);

    const rows = await db.query(
        `SELECT a.id, a.restaurant_id, r.name AS restaurant_name, a.branch_id,
                a.user_id, u.full_name AS actor_name, u.email AS actor_email,
                a.action, a.entity_type, a.entity_id, a.details, a.ip_address, a.created_at
         ${where} ORDER BY a.created_at DESC, a.id DESC LIMIT ? OFFSET ?`,
        [...params, limit, offset]
    );

    return {
        logs: rows.map((r) => ({
            id: Number(r.id),
            restaurantId: r.restaurant_id ?? null,
            restaurantName: r.restaurant_name ?? null,
            branchId: r.branch_id ?? null,
            userId: r.user_id ?? null,
            actor: r.actor_name || "System",
            actorEmail: r.actor_email ?? null,
            action: r.action,
            entityType: r.entity_type ?? null,
            entityId: r.entity_id ?? null,
            target: r.entity_type
                ? `${r.entity_type}${r.entity_id !== null && r.entity_id !== undefined ? ` #${r.entity_id}` : ""}`
                : "Platform",
            details: r.details ?? null,
            ipAddress: r.ip_address ?? null,
            timestamp: r.created_at != null ? String(r.created_at) : null
        })),
        pagination: {
            page,
            limit,
            total,
            totalPages: total === 0 ? 0 : Math.ceil(total / limit)
        }
    };
}
