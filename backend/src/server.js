import crypto from "node:crypto";
import http from "node:http";
import { pathToFileURL } from "node:url";
import { handleChangePassword, handleLogin, handleLogout, handleMe } from "./auth.js";
import { currentConfig } from "./config.js";
import { handleDashboard } from "./dashboard.js";
import * as db from "./db.js";
import { sendJson, sendMethodNotAllowed, sendOptions } from "./http-utils.js";
import { logError, logInfo, logStartupError } from "./logger.js";
import { handlePos } from "./pos/router.js";
import { handleRestaurants } from "./restaurants.js";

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

export function createServer() {
    return http.createServer(async (req, res) => {
        const requestId = crypto.randomUUID();
        req.requestId = requestId;
        res.setHeader("X-Request-ID", requestId);

        try {
            const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
            req.pathname = parsedUrl.pathname;
            req.searchParams = parsedUrl.searchParams;

            if (req.pathname === "/api/health" || req.pathname.startsWith("/api/health/")) {
                await handleHealth(req, res);
            } else if (
                req.pathname === "/api/auth/login" ||
                req.pathname.startsWith("/api/auth/login/")
            ) {
                await handleLogin(req, res);
            } else if (
                req.pathname === "/api/auth/me" ||
                req.pathname.startsWith("/api/auth/me/")
            ) {
                await handleMe(req, res);
            } else if (
                req.pathname === "/api/auth/change-password" ||
                req.pathname.startsWith("/api/auth/change-password/")
            ) {
                await handleChangePassword(req, res);
            } else if (
                req.pathname === "/api/auth/logout" ||
                req.pathname.startsWith("/api/auth/logout/")
            ) {
                await handleLogout(req, res);
            } else if (
                req.pathname === "/api/restaurants" ||
                req.pathname.startsWith("/api/restaurants/")
            ) {
                await handleRestaurants(req, res);
            } else if (
                req.pathname === "/api/dashboard" ||
                req.pathname.startsWith("/api/dashboard/")
            ) {
                await handleDashboard(req, res);
            } else if (req.pathname === "/api/pos" || req.pathname.startsWith("/api/pos/")) {
                await handlePos(req, res);
            } else {
                sendJson(req, res, 404, { success: false, message: "Endpoint not found" });
            }
        } catch (err) {
            logError(req, "request.unhandled", err);
            if (!res.headersSent) {
                sendJson(req, res, 500, {
                    success: false,
                    message: "Internal server error"
                });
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
        removedSessions = await db.cleanupExpiredSessions();
    } catch (err) {
        logStartupError("startup.database.failed", err);
        console.error("Startup failed: database readiness could not be verified.");
        process.exit(1);
    }
    if (removedSessions > 0) {
        logInfo("session_cleanup", `expiredRowsRemoved=${removedSessions}`);
    }

    const server = createServer();
    server.listen(config.apiPort, "127.0.0.1", () => {
        logInfo(
            "server_started",
            `environment=${config.environment} database=${config.databaseName} address=http://127.0.0.1:${config.apiPort}`
        );
    });

    const shutdown = async () => {
        server.close();
        await db.closeDb();
        process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
