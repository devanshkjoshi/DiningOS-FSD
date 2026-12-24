import { AuthorizationError, requireBusinessAccess, requireRestaurantId } from "./auth.js";
import * as db from "./db.js";
import { sendJson, sendMethodNotAllowed, sendOptions } from "./http-utils.js";
import { logError } from "./logger.js";

async function getDashboardPayload(restaurantId) {
    if (!restaurantId || restaurantId <= 0) {
        throw new Error("Invalid restaurant.");
    }

    const restaurantRows = await db.query(
        "SELECT name, currency_code FROM restaurants WHERE id=? AND status='active'",
        [restaurantId]
    );
    if (restaurantRows.length === 0) {
        const err = new Error("Restaurant not found or inactive.");
        err.isSecurity = true;
        throw err;
    }
    const restaurant = restaurantRows[0];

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
        recentRows
    ] = await Promise.all([
        db.query(
            "SELECT COALESCE(SUM(amount),0) AS val FROM payments WHERE restaurant_id=? AND status='recorded' AND DATE(paid_at)=CURDATE()",
            [restaurantId]
        ),
        db.query(
            "SELECT COUNT(*) AS val FROM orders WHERE restaurant_id=? AND DATE(created_at)=CURDATE()",
            [restaurantId]
        ),
        db.query(
            "SELECT COUNT(*) AS val FROM orders WHERE restaurant_id=? AND status IN ('pending','accepted','preparing','ready')",
            [restaurantId]
        ),
        db.query(
            "SELECT COUNT(*) AS val FROM orders WHERE restaurant_id=? AND status='completed' AND DATE(created_at)=CURDATE()",
            [restaurantId]
        ),
        db.query("SELECT COUNT(*) AS val FROM menu_items WHERE restaurant_id=?", [restaurantId]),
        db.query(
            "SELECT COUNT(*) AS val FROM menu_items WHERE restaurant_id=? AND is_available=1",
            [restaurantId]
        ),
        db.query(
            "SELECT COUNT(*) AS val FROM dining_tables WHERE restaurant_id=? AND status='available'",
            [restaurantId]
        ),
        db.query(
            "SELECT COUNT(*) AS val FROM dining_tables WHERE restaurant_id=? AND status='occupied'",
            [restaurantId]
        ),
        db.query(
            "SELECT COUNT(*) AS val FROM dining_tables WHERE restaurant_id=? AND status='reserved'",
            [restaurantId]
        ),
        db.query(
            `SELECT order_number,order_type,status,total_amount,customer_name,created_at
             FROM orders
             WHERE restaurant_id=?
             ORDER BY created_at DESC,id DESC
             LIMIT 5`,
            [restaurantId]
        )
    ]);

    return {
        success: true,
        restaurant: {
            name: restaurant.name,
            currency: restaurant.currency_code
        },
        summary: {
            todaySales: Number(todaySalesRows[0]?.val ?? 0),
            todayOrders: Number(todayOrdersRows[0]?.val ?? 0),
            activeOrders: Number(activeOrdersRows[0]?.val ?? 0),
            completedOrders: Number(completedOrdersRows[0]?.val ?? 0),
            totalMenuItems: Number(totalMenuRows[0]?.val ?? 0),
            availableMenuItems: Number(availableMenuRows[0]?.val ?? 0),
            availableTables: Number(availableTablesRows[0]?.val ?? 0),
            occupiedTables: Number(occupiedTablesRows[0]?.val ?? 0),
            reservedTables: Number(reservedTablesRows[0]?.val ?? 0)
        },
        recentOrders: recentRows.map((r) => ({
            orderNumber: r.order_number,
            orderType: r.order_type,
            status: r.status,
            totalAmount: Number(r.total_amount),
            customerName: r.customer_name ?? "Walk-in customer",
            createdAt: r.created_at == null ? "null" : String(r.created_at)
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
        sendMethodNotAllowed(req, res, "GET, OPTIONS", {
            success: false,
            message: "Method not allowed"
        });
        return;
    }
    try {
        const user = await requireBusinessAccess(req, "restaurant_admin", "reports.view", true);
        const payload = await getDashboardPayload(requireRestaurantId(user));
        sendJson(req, res, 200, payload);
    } catch (err) {
        if (err instanceof AuthorizationError) {
            if (err.status === 401) {
                sendJson(req, res, 401, {
                    success: false,
                    message: "Authentication required"
                });
            } else if (err.code === "PASSWORD_CHANGE_REQUIRED") {
                sendJson(req, res, 403, {
                    success: false,
                    code: "PASSWORD_CHANGE_REQUIRED"
                });
            } else if (err.code === "ROLE_REQUIRED" || err.code === "RESTAURANT_REQUIRED") {
                sendJson(req, res, 403, {
                    success: false,
                    message: "Restaurant Admin access required"
                });
            } else {
                sendJson(req, res, 403, {
                    success: false,
                    message: "Dashboard permission required"
                });
            }
            return;
        }
        logError(req, "dashboard.request.failed", err);
        sendJson(req, res, 500, { success: false, message: "Unable to load dashboard" });
    }
}
