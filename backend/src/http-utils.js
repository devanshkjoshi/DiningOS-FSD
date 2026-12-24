import { currentConfig } from "./config.js";

/**
 * Shared HTTP response, CORS, and CSRF origin helpers.
 */
export function sendJson(req, res, status, payload, extraHeaders = {}) {
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    const headers = {
        "Content-Type": "application/json; charset=UTF-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        ...extraHeaders
    };
    const origin = allowedOrigin(req);
    if (origin) {
        headers["Access-Control-Allow-Origin"] = origin;
        headers["Access-Control-Allow-Credentials"] = "true";
        headers["Vary"] = "Origin";
    }
    res.writeHead(status, headers);
    res.end(body);
}

export function sendOptions(req, res, methods = "GET, POST, OPTIONS") {
    const origin = allowedOrigin(req);
    if (!origin) {
        sendJson(req, res, 403, {
            success: false,
            message: "Request origin is not allowed"
        });
        return;
    }
    res.writeHead(204, {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Credentials": "true",
        "Access-Control-Allow-Methods": methods,
        "Access-Control-Allow-Headers": "Content-Type",
        Vary: "Origin",
        "X-Content-Type-Options": "nosniff"
    });
    res.end();
}

export function sendMethodNotAllowed(req, res, allowedMethods, payload) {
    sendJson(req, res, 405, payload, { Allow: allowedMethods });
}

export function rejectUnsafeMutationOrigin(req, res) {
    if (req.method.toUpperCase() !== "POST") return false;
    const origin = headerFirst(req, "origin");
    if (origin !== null) {
        if (isAllowedOrigin(origin)) return false;
        sendJson(req, res, 403, {
            success: false,
            message: "Request origin is not allowed"
        });
        return true;
    }
    const fetchSite = headerFirst(req, "sec-fetch-site");
    if (fetchSite && fetchSite.toLowerCase() === "cross-site") {
        sendJson(req, res, 403, {
            success: false,
            message: "Request origin is not allowed"
        });
        return true;
    }
    return false;
}

export function allowedOrigin(req) {
    const origin = headerFirst(req, "origin");
    return origin && isAllowedOrigin(origin) ? origin : null;
}

export function isAllowedOrigin(origin) {
    return currentConfig().allowedOrigins.has(origin);
}

export function headerFirst(req, name) {
    const val = req.headers?.[name.toLowerCase()];
    if (Array.isArray(val)) return val[0] ?? null;
    return typeof val === "string" ? val : null;
}

export class RequestTooLargeError extends Error {
    constructor(message = "Request body too large.") {
        super(message);
        this.name = "RequestTooLargeError";
    }
}

export function readBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        let settled = false;

        req.on("data", (chunk) => {
            if (settled) return;
            total += chunk.length;
            if (total > maxBytes) {
                settled = true;
                req.destroy();
                reject(new RequestTooLargeError());
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            if (!settled) {
                settled = true;
                resolve(Buffer.concat(chunks).toString("utf8"));
            }
        });
        req.on("error", (err) => {
            if (!settled) {
                settled = true;
                reject(err);
            }
        });
    });
}
