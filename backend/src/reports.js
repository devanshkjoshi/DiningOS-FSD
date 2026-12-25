import { requireAccess, restaurantId, scopedBranchId } from "./auth.js";
import { money } from "./billing.js";
import { zonedMidnightUtc } from "./dashboard.js";
import * as db from "./db.js";
import { BadRequestError } from "./errors.js";
import { handleException, preflightOrRejectOrigin, sendCsv, sendError, sendOk } from "./http-utils.js";
import { dateQuery } from "./validation.js";

function shiftDate(ymd, deltaDays) {
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return dt.toISOString().slice(0, 10);
}

function todayInZone(tz) {
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).format(new Date());
}

function resolveRange(searchParams, tz) {
    const today = todayInZone(tz);
    const period = searchParams.get("period") || "weekly";
    let from = dateQuery(searchParams, "from");
    let to = dateQuery(searchParams, "to");
    if (!from || !to) {
        if (period === "daily") {
            from = today;
            to = today;
        } else if (period === "monthly") {
            from = shiftDate(today, -29);
            to = today;
        } else {
            from = shiftDate(today, -6);
            to = today;
        }
    }
    if (from > to) throw new BadRequestError("From date cannot be after to date.");

    const [fy, fm, fd] = from.split("-").map(Number);
    const [ty, tm, td] = to.split("-").map(Number);
    const startTs = zonedMidnightUtc(fy, fm, fd, tz);
    const endTs = zonedMidnightUtc(ty, tm, td + 1, tz);
    return { from, to, startTs, endTs };
}

async function scalarSum(sql, rid, startTs, endTs, branchId) {
    const params = branchId !== null ? [rid, startTs, endTs, branchId] : [rid, startTs, endTs];
    const rows = await db.query(sql, params);
    return money(rows[0] ? Object.values(rows[0])[0] : 0);
}

async function salesReport(user, searchParams) {
    const rid = restaurantId(user);
    const branchId = scopedBranchId(user);
    const restRows = await db.query(
        "SELECT r.currency_code, COALESCE(rs.timezone, 'Asia/Kolkata') AS tz FROM restaurants r LEFT JOIN restaurant_settings rs ON rs.restaurant_id=r.id WHERE r.id=?",
        [rid]
    );
    const currency = restRows[0]?.currency_code || "INR";
    let tz = restRows[0]?.tz || "Asia/Kolkata";
    try {
        new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    } catch {
        tz = "Asia/Kolkata";
    }

    const range = resolveRange(searchParams, tz);
    const branchWhere = branchId !== null ? " AND branch_id=? " : "";
    const oBranch = branchId !== null ? " AND o.branch_id=? " : "";
    const rangeParams = branchId !== null ? [rid, range.startTs, range.endTs, branchId] : [rid, range.startTs, range.endTs];

    const ordRows = await db.query(
        `SELECT COUNT(*) AS total_orders,
                SUM(CASE WHEN status='completed' THEN 1 ELSE 0 END) AS completed_orders,
                SUM(CASE WHEN status='cancelled' THEN 1 ELSE 0 END) AS cancelled_orders,
                COALESCE(SUM(CASE WHEN status<>'cancelled' THEN total_amount ELSE 0 END), 0) AS revenue,
                COALESCE(SUM(CASE WHEN status<>'cancelled' THEN tax_amount ELSE 0 END), 0) AS tax_total,
                COALESCE(SUM(CASE WHEN status<>'cancelled' THEN discount_amount ELSE 0 END), 0) AS discount_total
         FROM orders
         WHERE restaurant_id=? AND created_at>=? AND created_at<?${branchWhere}`,
        rangeParams
    );
    const ord = ordRows[0] || {};
    const totalOrders = Number(ord.total_orders ?? 0);
    const completedOrders = Number(ord.completed_orders ?? 0);
    const cancelledOrders = Number(ord.cancelled_orders ?? 0);
    const orderRevenue = money(ord.revenue ?? 0);
    const taxCollected = money(ord.tax_total ?? 0);
    const discountsGiven = money(ord.discount_total ?? 0);

    const [
        totalSales,
        payBreakRows,
        expRows,
        purchaseSpend,
        estimatedCogs,
        wastageCost,
        trendRows,
        catRows,
        topRows
    ] = await Promise.all([
        scalarSum(
            `SELECT COALESCE(SUM(amount),0) FROM payments WHERE restaurant_id=? AND status='recorded' AND paid_at>=? AND paid_at<?${branchWhere}`,
            rid,
            range.startTs,
            range.endTs,
            branchId
        ),
        db.query(
            `SELECT payment_method, COUNT(*) AS cnt, COALESCE(SUM(amount),0) AS amt
             FROM payments WHERE restaurant_id=? AND status='recorded' AND paid_at>=? AND paid_at<?${branchWhere}
             GROUP BY payment_method ORDER BY amt DESC`,
            rangeParams
        ),
        db.query(
            `SELECT COALESCE(SUM(amount),0) AS amt FROM expenses WHERE restaurant_id=? AND status='active' AND expense_date>=? AND expense_date<=?${branchWhere}`,
            branchId !== null ? [rid, db.sqlDate(range.from), db.sqlDate(range.to), branchId] : [rid, db.sqlDate(range.from), db.sqlDate(range.to)]
        ),
        scalarSum(
            `SELECT COALESCE(SUM(total_amount),0) FROM purchase_orders WHERE restaurant_id=? AND status IN ('partially_received','received') AND received_at>=? AND received_at<?${branchWhere}`,
            rid,
            range.startTs,
            range.endTs,
            branchId
        ),
        scalarSum(
            `SELECT COALESCE(SUM(ABS(quantity_change) * COALESCE(unit_cost,0)),0) FROM stock_movements WHERE restaurant_id=? AND movement_type='consumption' AND created_at>=? AND created_at<?${branchWhere}`,
            rid,
            range.startTs,
            range.endTs,
            branchId
        ),
        scalarSum(
            `SELECT COALESCE(SUM(w.quantity * i.unit_cost),0) FROM wastage_records w JOIN ingredients i ON i.id=w.ingredient_id WHERE w.restaurant_id=? AND w.recorded_at>=? AND w.recorded_at<?${branchId !== null ? " AND w.branch_id=?" : ""}`,
            rid,
            range.startTs,
            range.endTs,
            branchId
        ),
        db.query(
            `SELECT created_at, status, total_amount FROM orders WHERE restaurant_id=? AND created_at>=? AND created_at<?${branchWhere} ORDER BY created_at ASC`,
            rangeParams
        ),
        db.query(
            `SELECT c.name AS category_name, COALESCE(SUM(oi.quantity),0) AS qty, COALESCE(SUM(oi.line_total),0) AS rev
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             JOIN menu_items m ON m.id = oi.menu_item_id
             JOIN categories c ON c.id = m.category_id
             WHERE o.restaurant_id=? AND o.status<>'cancelled' AND o.created_at>=? AND o.created_at<?${oBranch}
             GROUP BY c.id, c.name ORDER BY rev DESC`,
            rangeParams
        ),
        db.query(
            `SELECT oi.item_name_snapshot AS name, COALESCE(SUM(oi.quantity),0) AS qty, COALESCE(SUM(oi.line_total),0) AS rev
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             WHERE o.restaurant_id=? AND o.status<>'cancelled' AND o.created_at>=? AND o.created_at<?${oBranch}
             GROUP BY oi.item_name_snapshot ORDER BY qty DESC, rev DESC LIMIT 10`,
            rangeParams
        )
    ]);

    const totalExpenses = money(expRows[0]?.amt ?? 0);
    const nonCancelled = Math.max(0, totalOrders - cancelledOrders);
    const averageOrderValue = nonCancelled > 0 ? money(orderRevenue / nonCancelled) : 0;
    const estimatedGrossProfit = money(orderRevenue - estimatedCogs - totalExpenses - wastageCost);

    const salesByDay = new Map();
    const ordersByDay = new Map();
    for (let d = range.from; d <= range.to; d = shiftDate(d, 1)) {
        salesByDay.set(d, 0);
        ordersByDay.set(d, 0);
    }
    const dayFmt = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    });
    for (const r of trendRows) {
        if (!r.created_at) continue;
        const dt = new Date(String(r.created_at).replace(" ", "T") + (String(r.created_at).includes("T") ? "" : "Z"));
        if (Number.isNaN(dt.getTime())) continue;
        const key = dayFmt.format(dt);
        if (salesByDay.has(key)) {
            ordersByDay.set(key, ordersByDay.get(key) + 1);
            if (r.status !== "cancelled") {
                salesByDay.set(key, money(salesByDay.get(key) + Number(r.total_amount)));
            }
        }
    }

    const dailyTrend = [...salesByDay.keys()].map((date) => ({
        date,
        sales: salesByDay.get(date),
        orders: ordersByDay.get(date)
    }));

    return {
        summary: {
            currency,
            timezone: tz,
            from: range.from,
            to: range.to,
            totalSales,
            orderRevenue,
            totalOrders,
            completedOrders,
            cancelledOrders,
            averageOrderValue,
            taxCollected,
            discountsGiven,
            totalExpenses,
            purchaseSpend,
            estimatedCogs,
            wastageCost,
            estimatedGrossProfit
        },
        dailyTrend,
        paymentBreakdown: payBreakRows.map((r) => ({
            method: r.payment_method,
            count: Number(r.cnt),
            amount: money(r.amt)
        })),
        categorySales: catRows.map((r) => ({
            categoryName: r.category_name,
            quantity: Number(r.qty),
            revenue: money(r.rev)
        })),
        topItems: topRows.map((r) => ({
            name: r.name,
            quantity: Number(r.qty),
            revenue: money(r.rev)
        }))
    };
}

function exportSalesCsv(report) {
    const s = report.summary;
    const lines = [
        `DiningOS Sales Report,${s.from} to ${s.to}`,
        `Currency,${s.currency}`,
        `Total Collected Sales,${s.totalSales}`,
        `Order Revenue,${s.orderRevenue}`,
        `Total Orders,${s.totalOrders}`,
        `Completed Orders,${s.completedOrders}`,
        `Cancelled Orders,${s.cancelledOrders}`,
        `Tax Collected,${s.taxCollected}`,
        `Total Expenses,${s.totalExpenses}`,
        `Estimated COGS,${s.estimatedCogs}`,
        `Wastage Cost,${s.wastageCost}`,
        `Estimated Profit,${s.estimatedGrossProfit}`,
        "",
        "Date,Orders,Order Revenue",
        ...report.dailyTrend.map((d) => `${d.date},${d.orders},${d.sales}`)
    ];
    return `${lines.join("\n")}\n`;
}

export async function handleReports(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, OPTIONS")) return;
    const method = req.method.toUpperCase();
    try {
        if (method !== "GET") {
            sendError(req, res, 405, "METHOD_NOT_ALLOWED", "Method not allowed.");
            return;
        }
        const user = await requireAccess(req, new Set(["restaurant_admin"]), "reports.view", true);
        if (req.pathname === "/api/reports/sales") {
            sendOk(req, res, 200, { success: true, data: await salesReport(user, req.searchParams) });
            return;
        }
        if (req.pathname === "/api/reports/export") {
            const report = await salesReport(user, req.searchParams);
            sendCsv(req, res, "diningos-sales-report.csv", exportSalesCsv(report));
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Report endpoint not found.");
    } catch (err) {
        handleException(req, res, "reports.request.failed", err);
    }
}
