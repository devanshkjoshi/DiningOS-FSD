import { currentConfig } from "./config.js";
import {
    AuthorizationError,
    BadRequestError,
    ConflictError,
    NotFoundError,
    PaymentRequiredError,
    RequestTooLargeError,
    SecurityError,
    SemanticValidationError,
    ServiceUnavailableError,
    UnsupportedMediaTypeError
} from "./errors.js";
import { logError } from "./logger.js";

const DEFAULT_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_JSON_BYTES = 262_144;

export function headerFirst(req, name) {
    const val = req.headers?.[name.toLowerCase()];
    if (Array.isArray(val)) return val[0] ?? null;
    return typeof val === "string" ? val : null;
}

export function allowedOrigin(req) {
    const origin = headerFirst(req, "origin");
    return origin && currentConfig().allowedOrigins.has(origin) ? origin : null;
}

function commonHeaders(req) {
    const headers = {
        "X-Content-Type-Options": "nosniff",
        "Access-Control-Allow-Methods": DEFAULT_METHODS,
        "Access-Control-Allow-Headers": "Content-Type"
    };
    const origin = allowedOrigin(req);
    if (origin) {
        headers["Access-Control-Allow-Origin"] = origin;
        headers["Access-Control-Allow-Credentials"] = "true";
        headers.Vary = "Origin";
    }
    return headers;
}

export function sendJson(req, res, status, payload, extraHeaders = {}) {
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    res.writeHead(status, {
        ...commonHeaders(req),
        "Content-Type": "application/json; charset=UTF-8",
        "Cache-Control": "no-store",
        ...extraHeaders
    });
    res.end(body);
}

export function sendCsv(req, res, filename, csvContent) {
    res.writeHead(200, {
        ...commonHeaders(req),
        "Content-Type": "text/csv; charset=UTF-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store"
    });
    res.end(csvContent);
}

export function sendBytes(req, res, status, contentType, bytes) {
    res.writeHead(status, {
        ...commonHeaders(req),
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=3600"
    });
    res.end(bytes);
}

export function sendOptions(req, res, methods = DEFAULT_METHODS) {
    const origin = allowedOrigin(req);
    if (!origin) {
        sendJson(req, res, 403, { success: false, message: "Request origin is not allowed" });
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
    const method = req.method?.toUpperCase();
    if (!method || !MUTATION_METHODS.has(method)) return false;
    const origin = headerFirst(req, "origin");
    if (origin !== null) {
        if (currentConfig().allowedOrigins.has(origin)) return false;
        sendJson(req, res, 403, { success: false, message: "Request origin is not allowed" });
        return true;
    }
    const fetchSite = headerFirst(req, "sec-fetch-site");
    if (fetchSite && fetchSite.toLowerCase() === "cross-site") {
        sendJson(req, res, 403, { success: false, message: "Request origin is not allowed" });
        return true;
    }
    return false;
}

export function preflightOrRejectOrigin(req, res, allowedMethods) {
    const method = req.method?.toUpperCase();
    if (method === "OPTIONS") {
        sendOptions(req, res, allowedMethods);
        return false;
    }
    const supported = allowedMethods
        .split(",")
        .map((m) => m.trim().toUpperCase())
        .includes(method);
    if (!supported) {
        sendMethodNotAllowed(req, res, allowedMethods, {
            success: false,
            code: "METHOD_NOT_ALLOWED",
            message: "Method not allowed"
        });
        return false;
    }
    return !rejectUnsafeMutationOrigin(req, res);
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

export async function readJsonObject(req) {
    const contentType = headerFirst(req, "content-type");
    if (!contentType || !contentType.toLowerCase().startsWith("application/json")) {
        throw new UnsupportedMediaTypeError();
    }
    const raw = await readBody(req, MAX_JSON_BYTES);
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new BadRequestError("Malformed JSON request body.");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new BadRequestError("JSON object expected.");
    }
    return parsed;
}

export function parseId(segment) {
    if (!/^\d+$/.test(String(segment))) {
        throw new BadRequestError("Resource ID must be a positive integer.");
    }
    const id = Number.parseInt(segment, 10);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new BadRequestError("Resource ID must be a positive integer.");
    }
    return id;
}

export function clientIp(req) {
    return req.socket?.remoteAddress || "unknown";
}

export function sendOk(req, res, status, payload) {
    sendJson(req, res, status, payload);
}

export function sendData(req, res, status, data) {
    sendJson(req, res, status, { success: true, data });
}

export function sendMessage(req, res, status, message, data = null) {
    const body = { success: true, message };
    if (data !== null && data !== undefined) body.data = data;
    sendJson(req, res, status, body);
}

export function sendError(req, res, status, code, message) {
    sendJson(req, res, status, { success: false, code, message });
}

export function handleException(req, res, logEvent, err) {
    if (err instanceof AuthorizationError) {
        sendError(req, res, err.status, err.code, err.message);
    } else if (err instanceof RequestTooLargeError) {
        sendError(req, res, 413, "REQUEST_TOO_LARGE", err.message);
    } else if (err instanceof UnsupportedMediaTypeError) {
        sendError(req, res, 415, "UNSUPPORTED_MEDIA_TYPE", err.message);
    } else if (err instanceof NotFoundError) {
        sendError(req, res, 404, "NOT_FOUND", err.message);
    } else if (err instanceof ConflictError) {
        sendError(req, res, 409, "CONFLICT", err.message);
    } else if (err instanceof ServiceUnavailableError) {
        sendError(req, res, 503, err.code, err.message);
    } else if (err instanceof PaymentRequiredError) {
        sendError(req, res, err.status, "PAYMENT_REQUIRED", err.message);
    } else if (err instanceof SemanticValidationError) {
        sendError(req, res, 422, "SEMANTIC_VALIDATION", err.message);
    } else if (err instanceof BadRequestError) {
        sendError(req, res, 400, "INVALID_REQUEST", err.message);
    } else if (err instanceof SecurityError) {
        sendError(req, res, 403, "FORBIDDEN", err.message);
    } else if (err?.sqlState === "23000") {
        sendError(
            req,
            res,
            409,
            "DUPLICATE_OR_CONSTRAINT",
            "Record conflicts with existing data or constraint."
        );
    } else {
        logError(req, logEvent, err);
        sendError(req, res, 500, "INTERNAL_ERROR", "Unable to process request.");
    }
}
