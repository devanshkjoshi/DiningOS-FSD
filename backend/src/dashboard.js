import { requireBusinessAccess, restaurantId, scopedBranchId } from "./auth.js";
import * as db from "./db.js";
import { AuthorizationError, SecurityError } from "./errors.js";
import { sendJson, sendMethodNotAllowed, sendOptions } from "./http-utils.js";
import { logError } from "./logger.js";

function zonedDayBoundsUtc(timezone) {
    let tz = timezone || "Asia/Kolkata";
    try {
        new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    } catch {
        tz = "Asia/Kolkata";
    }
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(now);
    const y = Number(parts.find((p) => p.type === "year").value);
    const m = Number(parts.find((p) => p.type === "month").value);
    const d = Number(parts.find((p) => p.type === "day").value);

    const start = zonedMidnightUtc(y, m, d, tz);
    const next = zonedMidnightUtc(y, m, d + 1, tz);
    return { start, end: next, tz };
}

export function zonedMidnightUtc(year, month, day, tz) {
    const guess = new Date(Date.UTC(year, month - 1, day, 0, 0, 0));
    const fmt = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
    });
    const p = Object.fromEntries(fmt.formatToParts(guess).map((x) => [x.type, x.value]));
    const hh = p.hour === "24" ? 0 : Number(p.hour);
    const zonedAsUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), hh, Number(p.minute), Number(p.second));
    const offsetMs = zonedAsUtc - guess.getTime();
    return new Date(guess.getTime() - offsetMs);
}

async function getDashboardPayload(user) {
    const rid = restaurantId(user);
    const branchId = scopedBranchId(user);
    if (rid <= 0) throw new Error("Invalid restaurant.");

    const restRows = await db.query(
        `SELECT r.name, r.currency_code, COALESCE(rs.timezone, 'Asia/Kolkata') AS tz
         FROM restaurants r
         LEFT JOIN restaurant_settings rs ON rs.restaurant_id = r.id
         WHERE r.id=? AND r.status='active'`,
        [rid]
    );
    if (restRows.length === 0) throw new SecurityError("Restaurant not found or inactive.");
    const restaurantName = restRows[0].name;
    const currency = restRows[0].currency_code;
    const { start, end, tz } = zonedDayBoundsUtc(restRows[0].tz);

    const branchFilter = branchId !== null ? " AND branch_id=? " : "";
    const rangeParams = branchId !== null ? [rid, start, end, branchId] : [rid, start, end];
    const scopedParams = branchId !== null ? [rid, branchId] : [rid];

    const [
        todaySalesRows,
        todayOrdersRows,
        activeOrdersRows,
        completedOrdersRows,
        totalMenuRows,
        availableMenuRows,
        availableTablesRows,
        occupiedTablesRows,
        reservedTablesRows,
        lowStockRows,
        unreadRows,
        recentRows
    ] = await Promise.all([
        db.query(
            `SELECT COALESCE(SUM(amount),0) AS val FROM payments WHERE restaurant_id=? AND status='recorded' AND paid_at >= ? AND paid_at < ?${branchFilter}`,
            rangeParams
        ),
        db.query(
            `SELECT COUNT(*) AS val FROM orders WHERE restaurant_id=? AND created_at >= ? AND created_at < ?${branchFilter}`,
            rangeParams
        ),
        db.query(
            `SELECT COUNT(*) AS val FROM orders WHERE restaurant_id=? AND status IN ('pending','accepted','preparing','ready')${branchFilter}`,
            scopedParams
        ),
        db.query(
            `SELECT COUNT(*) AS val FROM orders WHERE restaurant_id=? AND status='completed' AND created_at >= ? AND created_at < ?${branchFilter}`,
            rangeParams
        ),
        db.query("SELECT COUNT(*) AS val FROM menu_items WHERE restaurant_id=? AND is_active=1", [rid]),
        db.query("SELECT COUNT(*) AS val FROM menu_items WHERE restaurant_id=? AND is_active=1 AND is_available=1", [rid]),
        db.query(
            `SELECT COUNT(*) AS val FROM dining_tables WHERE restaurant_id=? AND status='available'${branchFilter}`,
            scopedParams
        ),
        db.query(
            `SELECT COUNT(*) AS val FROM dining_tables WHERE restaurant_id=? AND status='occupied'${branchFilter}`,
            scopedParams
        ),
        db.query(
            `SELECT COUNT(*) AS val FROM dining_tables WHERE restaurant_id=? AND status='reserved'${branchFilter}`,
            scopedParams
        ),
        branchId !== null
            ? db.query(
                  `SELECT COUNT(*) AS val FROM ingredients i
                   LEFT JOIN branch_inventory_stock bis ON bis.ingredient_id=i.id AND bis.branch_id=?
                   WHERE i.restaurant_id=? AND i.is_active=1 AND COALESCE(bis.quantity_on_hand,0)<=i.minimum_stock`,
                  [branchId, rid]
              )
            : db.query(
                  `SELECT COUNT(*) AS val FROM ingredients i
                   LEFT JOIN inventory_stock s ON s.ingredient_id=i.id
                   WHERE i.restaurant_id=? AND i.is_active=1 AND COALESCE(s.quantity_on_hand,0)<=i.minimum_stock`,
                  [rid]
              ),
        db.query(
            `SELECT COUNT(*) AS val FROM notifications
             WHERE restaurant_id=? AND is_read=0
               AND (user_id IS NULL OR user_id=?)
               AND (target_role IS NULL OR target_role=?)
               ${branchId !== null ? "AND (branch_id IS NULL OR branch_id=?)" : ""}`,
            branchId !== null ? [rid, user.id, user.role, branchId] : [rid, user.id, user.role]
        ),
        db.query(
            `SELECT id, order_number, COALESCE(fulfillment_type, order_type) AS otype, status, total_amount, customer_name, created_at
             FROM orders WHERE restaurant_id=? ${branchId !== null ? "AND branch_id=? " : ""}
             ORDER BY created_at DESC, id DESC LIMIT 5`,
            scopedParams
        )
    ]);

    return {
        success: true,
        activeBranchId: branchId,
        restaurant: { name: restaurantName, currency, timezone: tz },
        summary: {
            todaySales: Number(todaySalesRows[0]?.val ?? 0),
            todayOrders: Number(todayOrdersRows[0]?.val ?? 0),
            activeOrders: Number(activeOrdersRows[0]?.val ?? 0),
            completedOrders: Number(completedOrdersRows[0]?.val ?? 0),
            totalMenuItems: Number(totalMenuRows[0]?.val ?? 0),
            availableMenuItems: Number(availableMenuRows[0]?.val ?? 0),
            availableTables: Number(availableTablesRows[0]?.val ?? 0),
            occupiedTables: Number(occupiedTablesRows[0]?.val ?? 0),
            reservedTables: Number(reservedTablesRows[0]?.val ?? 0),
            lowStockCount: Number(lowStockRows[0]?.val ?? 0),
            unreadNotifications: Number(unreadRows[0]?.val ?? 0)
        },
        recentOrders: recentRows.map((r) => ({
            id: Number(r.id),
            orderNumber: r.order_number,
            orderType: r.otype,
            status: r.status,
            totalAmount: Number(r.total_amount),
            customerName: r.customer_name ?? "Walk-in customer",
            createdAt: String(r.created_at)
        }))
    };
}

export async function handleDashboard(req, res) {
    if (req.pathname !== "/api/dashboard") {
        sendJson(req, res, 404, { success: false, message: "Endpoint not found" });
        return;
    }
    const method = req.method.toUpperCase();
    if (method === "OPTIONS") {
        sendOptions(req, res, "GET, OPTIONS");
        return;
    }
    if (method !== "GET") {
        sendMethodNotAllowed(req, res, "GET, OPTIONS", { success: false, message: "Method not allowed" });
        return;
    }
    try {
        const user = await requireBusinessAccess(req, "restaurant_admin", "reports.view", true);
        sendJson(req, res, 200, await getDashboardPayload(user));
    } catch (err) {
        if (err instanceof AuthorizationError) {
            if (err.status === 401) {
                sendJson(req, res, 401, { success: false, message: "Authentication required" });
            } else if (err.code === "PASSWORD_CHANGE_REQUIRED") {
                sendJson(req, res, 403, { success: false, code: "PASSWORD_CHANGE_REQUIRED" });
            } else if (err.code === "ROLE_REQUIRED" || err.code === "RESTAURANT_REQUIRED") {
                sendJson(req, res, 403, { success: false, message: "Restaurant Admin access required" });
            } else {
                sendJson(req, res, 403, { success: false, message: "Dashboard permission required" });
            }
            return;
        }
        logError(req, "dashboard.request.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to load dashboard" });
    }
}
