import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { listActivityLogs } from "./audit.js";
import {
    handleAuthChangePassword,
    handleAuthForgotPassword,
    handleAuthLogin,
    handleAuthLogout,
    handleAuthLogoutAll,
    handleAuthMe,
    handleAuthResetPassword,
    requireAccess
} from "./auth.js";
import { handleBranches } from "./branches.js";
import { currentConfig } from "./config.js";
import { handleCustomers } from "./customers.js";
import { handleDashboard } from "./dashboard.js";
import * as db from "./db.js";
import { handleExpenseCategories, handleExpenses } from "./expenses.js";
import {
    handleException,
    parseId,
    preflightOrRejectOrigin,
    sendError,
    sendJson,
    sendMessage,
    sendMethodNotAllowed,
    sendOk,
    sendOptions
} from "./http-utils.js";
import { handleInventory, handleWastage } from "./inventory.js";
import { handleKitchen } from "./kitchen.js";
import { logError, logInfo, logStartupError } from "./logger.js";
import { handleCategories, handleMenuItems } from "./menu.js";
import {
    listNotificationsForUser,
    markAllNotificationsRead,
    markNotificationRead
} from "./notifications.js";
import { handlePos } from "./pos-service.js";
import { handlePurchaseOrders, handleSuppliers } from "./purchasing.js";
import { handleQrAdmin, handleQrPublic } from "./qr.js";
import { handleRecipes } from "./recipes.js";
import { handleReports } from "./reports.js";
import { handleReservations } from "./reservations.js";
import { handleRestaurants } from "./restaurants.js";
import { handleSettings } from "./settings.js";
import { handleStaff } from "./staff.js";
import { handlePublicApplications, handleSuperAdmin } from "./super-admin.js";
import { handleTables } from "./tables.js";
import { handleUploads } from "./uploads.js";

async function handleHealth(req, res) {
    if (req.pathname !== "/api/health") {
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
        await db.verifyConnection();
        sendJson(req, res, 200, {
            success: true,
            api: "running",
            database: "connected"
        });
    } catch (err) {
        logError(req, "health.readiness.failed", err);
        sendJson(req, res, 503, {
            success: false,
            api: "running",
            database: "disconnected"
        });
    }
}

async function handleNotifications(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, POST, PATCH, OPTIONS")) return;
    const pathname = req.pathname;
    const method = req.method.toUpperCase();
    try {
        const user = await requireAccess(
            req,
            ["super_admin", "restaurant_admin", "cashier", "kitchen_staff", "waiter"],
            null,
            false
        );
        if (pathname === "/api/notifications" && method === "GET") {
            const result = await listNotificationsForUser(user, req.searchParams);
            sendOk(req, res, 200, { ...result, success: true });
            return;
        }
        if (pathname === "/api/notifications/read-all" && method === "POST") {
            await markAllNotificationsRead(user);
            sendMessage(req, res, 200, "All notifications marked as read.");
            return;
        }
        const segs = pathname.split("/");
        if (segs.length === 5 && segs[4] === "read" && (method === "POST" || method === "PATCH")) {
            const id = parseId(segs[3]);
            await markNotificationRead(user, id);
            sendMessage(req, res, 200, "Notification marked as read.");
            return;
        }
        sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Notification endpoint not found.");
    } catch (err) {
        handleException(req, res, "notifications.request.failed", err);
    }
}

async function handleActivityLogs(req, res) {
    if (!preflightOrRejectOrigin(req, res, "GET, OPTIONS")) return;
    const method = req.method.toUpperCase();
    try {
        if (req.pathname !== "/api/activity-logs" || method !== "GET") {
            sendError(req, res, 404, "ENDPOINT_NOT_FOUND", "Activity log endpoint not found.");
            return;
        }
        const user = await requireAccess(req, ["restaurant_admin"], "reports.view", true);
        const result = await listActivityLogs(user.restaurantId, req.searchParams);
        sendOk(req, res, 200, { ...result, success: true });
    } catch (err) {
        handleException(req, res, "activity_logs.request.failed", err);
    }
}

function matchesPrefix(pathname, prefix) {
    return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

// Specific prefixes must precede shorter prefixes (/api/public/plans before /api/public)
const ROUTES = [
    ["/api/health", handleHealth],
    ["/api/auth/login", handleAuthLogin],
    ["/api/auth/me", handleAuthMe],
    ["/api/auth/change-password", handleAuthChangePassword],
    ["/api/auth/logout-all", handleAuthLogoutAll],
    ["/api/auth/logout", handleAuthLogout],
    ["/api/auth/forgot-password", handleAuthForgotPassword],
    ["/api/auth/reset-password", handleAuthResetPassword],
    ["/api/restaurants", handleRestaurants],
    ["/api/dashboard", handleDashboard],
    ["/api/pos", handlePos],
    ["/api/branches", handleBranches],
    ["/api/staff", handleStaff],
    ["/api/categories", handleCategories],
    ["/api/menu-items", handleMenuItems],
    ["/api/tables", handleTables],
    ["/api/settings", handleSettings],
    ["/api/kitchen", handleKitchen],
    ["/api/qr-codes", handleQrAdmin],
    ["/api/public/applications", handlePublicApplications],
    ["/api/public/plans", handlePublicApplications],
    ["/api/public", handleQrPublic],
    ["/api/customers", handleCustomers],
    ["/api/reservations", handleReservations],
    ["/api/inventory", handleInventory],
    ["/api/wastage", handleWastage],
    ["/api/recipes", handleRecipes],
    ["/api/suppliers", handleSuppliers],
    ["/api/purchase-orders", handlePurchaseOrders],
    ["/api/expense-categories", handleExpenseCategories],
    ["/api/expenses", handleExpenses],
    ["/api/reports", handleReports],
    ["/api/notifications", handleNotifications],
    ["/api/activity-logs", handleActivityLogs],
    ["/api/super", handleSuperAdmin],
    ["/api/uploads", handleUploads]
];

export function createServer() {
    return http.createServer(async (req, res) => {
        const requestId = crypto.randomUUID();
        req.requestId = requestId;
        res.setHeader("X-Request-ID", requestId);

        let url;
        try {
            url = new URL(req.url || "/", "http://127.0.0.1");
        } catch {
            req.pathname = "/";
            req.searchParams = new URLSearchParams();
            sendJson(req, res, 400, { success: false, message: "Invalid request URI." });
            return;
        }
        req.pathname = url.pathname;
        req.searchParams = url.searchParams;

        try {
            for (const [prefix, handler] of ROUTES) {
                if (matchesPrefix(req.pathname, prefix)) {
                    await handler(req, res);
                    return;
                }
            }
            sendJson(req, res, 404, { success: false, message: "Endpoint not found" });
        } catch (err) {
            logError(req, "request.unhandled", err);
            if (!res.headersSent) {
                sendJson(req, res, 500, { success: false, message: "Internal server error" });
            } else {
                res.end();
            }
        }
    });
}

async function main() {
    let config;
    try {
        config = currentConfig();
    } catch (err) {
        console.error(`Startup configuration error: ${err.message}`);
        process.exit(2);
    }

    let removedSessions = 0;
    try {
        await db.verifyConnection();
        await db.verifySchemaReadiness();
        removedSessions = await db.cleanupExpiredSessions();
    } catch (err) {
        logStartupError("startup.database.failed", err);
        console.error(`Startup failed: database readiness could not be verified (${err.message}).`);
        await db.closeDb();
        process.exit(1);
    }

    if (removedSessions > 0) {
        logInfo("session_cleanup", `expiredRowsRemoved=${removedSessions}`);
    }

    const server = createServer();
    const shutdown = async () => {
        server.close(async () => {
            await db.closeDb();
            process.exit(0);
        });
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    server.listen(config.apiPort, config.apiHost, () => {
        logInfo(
            "server_started",
            `environment=${config.environment} database=${config.databaseName} address=http://${config.apiHost}:${config.apiPort}`
        );
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
