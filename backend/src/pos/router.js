import { AuthorizationError, requireBusinessAccess, requireRestaurantId } from "../auth.js";
import {
    RequestTooLargeError,
    headerFirst,
    readBody,
    rejectUnsafeMutationOrigin,
    sendJson,
    sendMethodNotAllowed,
    sendOptions
} from "../http-utils.js";
import { logError } from "../logger.js";
import {
    BadRequestError,
    ConflictError,
    NotFoundError,
    SemanticValidationError,
    UnsupportedMediaTypeError
} from "./errors.js";
import {
    createInvoice,
    createOrder,
    getBootstrap,
    getInvoiceDetail,
    getOrderDetail,
    listOrders,
    recordPayment,
    updateOrderStatus
} from "./service.js";

function parseResourceId(value) {
    if (!/^\d+$/.test(value)) {
        throw new BadRequestError("Resource ID must be a positive integer.");
    }
    const id = Number.parseInt(value, 10);
    if (!Number.isSafeInteger(id) || id <= 0) {
        throw new BadRequestError("Resource ID must be a positive integer.");
    }
    return id;
}

function classifyRoute(pathname) {
    if (pathname === "/api/pos/bootstrap") {
        return { permission: "orders.manage", methods: ["GET"] };
    }
    if (pathname === "/api/pos/orders") {
        return { permission: "orders.manage", methods: ["POST", "GET"] };
    }
    const segments = pathname.split("/");
    if (
        segments.length === 6 &&
        segments[1] === "api" &&
        segments[2] === "pos" &&
        segments[3] === "orders"
    ) {
        parseResourceId(segments[4]);
        if (segments[5] === "status") return { permission: "orders.manage", methods: ["POST"] };
        if (segments[5] === "invoice") return { permission: "billing.manage", methods: ["POST"] };
        return null;
    }
    if (
        segments.length === 5 &&
        segments[1] === "api" &&
        segments[2] === "pos" &&
        segments[3] === "orders"
    ) {
        parseResourceId(segments[4]);
        return { permission: "orders.manage", methods: ["GET"] };
    }
    if (
        segments.length === 6 &&
        segments[1] === "api" &&
        segments[2] === "pos" &&
        segments[3] === "invoices"
    ) {
        parseResourceId(segments[4]);
        if (segments[5] === "payments") {
            return { permission: "billing.manage", methods: ["POST"] };
        }
        return null;
    }
    if (
        segments.length === 5 &&
        segments[1] === "api" &&
        segments[2] === "pos" &&
        segments[3] === "invoices"
    ) {
        parseResourceId(segments[4]);
        return { permission: "billing.manage", methods: ["GET"] };
    }
    return null;
}

async function readJsonObjectRequest(req) {
    const contentType = headerFirst(req, "content-type");
    if (!contentType || !contentType.toLowerCase().startsWith("application/json")) {
        throw new UnsupportedMediaTypeError();
    }
    const raw = await readBody(req, 16384);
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

function sendPosError(req, res, status, code, message) {
    sendJson(req, res, status, { success: false, code, message });
}

export async function handlePos(req, res) {
    const pathname = req.pathname;
    let route;
    try {
        route = classifyRoute(pathname);
    } catch (err) {
        sendPosError(req, res, 400, "INVALID_REQUEST", err.message);
        return;
    }
    if (!route) {
        sendPosError(req, res, 404, "ENDPOINT_NOT_FOUND", "POS endpoint not found");
        return;
    }

    const allowedMethods = `${route.methods.join(", ")}, OPTIONS`;
    const method = req.method.toUpperCase();
    if (method === "OPTIONS") {
        sendOptions(req, res, allowedMethods);
        return;
    }
    if (!route.methods.includes(method)) {
        sendMethodNotAllowed(req, res, allowedMethods, {
            success: false,
            code: "METHOD_NOT_ALLOWED",
            message: "Method not allowed"
        });
        return;
    }
    if (rejectUnsafeMutationOrigin(req, res)) return;

    try {
        const user = await requireBusinessAccess(req, "restaurant_admin", route.permission, true);
        const restaurantId = requireRestaurantId(user);

        if (pathname === "/api/pos/bootstrap") {
            sendJson(req, res, 200, await getBootstrap(restaurantId));
            return;
        }

        const body = method === "POST" ? await readJsonObjectRequest(req) : null;

        if (pathname === "/api/pos/orders" && method === "POST") {
            sendJson(req, res, 201, await createOrder(restaurantId, user.id, body));
            return;
        }
        if (pathname === "/api/pos/orders" && method === "GET") {
            sendJson(req, res, 200, await listOrders(restaurantId, req.searchParams));
            return;
        }

        const segments = pathname.split("/");
        if (segments.length === 5 && segments[3] === "orders" && method === "GET") {
            sendJson(
                req,
                res,
                200,
                await getOrderDetail(restaurantId, parseResourceId(segments[4]))
            );
            return;
        }
        if (
            segments.length === 6 &&
            segments[3] === "orders" &&
            segments[5] === "status" &&
            method === "POST"
        ) {
            sendJson(
                req,
                res,
                200,
                await updateOrderStatus(restaurantId, user.id, parseResourceId(segments[4]), body)
            );
            return;
        }
        if (
            segments.length === 6 &&
            segments[3] === "orders" &&
            segments[5] === "invoice" &&
            method === "POST"
        ) {
            sendJson(
                req,
                res,
                201,
                await createInvoice(restaurantId, parseResourceId(segments[4]))
            );
            return;
        }
        if (segments.length === 5 && segments[3] === "invoices" && method === "GET") {
            sendJson(
                req,
                res,
                200,
                await getInvoiceDetail(restaurantId, parseResourceId(segments[4]))
            );
            return;
        }
        if (
            segments.length === 6 &&
            segments[3] === "invoices" &&
            segments[5] === "payments" &&
            method === "POST"
        ) {
            sendJson(
                req,
                res,
                201,
                await recordPayment(restaurantId, user.id, parseResourceId(segments[4]), body)
            );
            return;
        }

        sendPosError(req, res, 404, "ENDPOINT_NOT_FOUND", "POS endpoint not found");
    } catch (err) {
        if (err instanceof AuthorizationError) {
            sendPosError(req, res, err.status, err.code, err.message);
        } else if (err instanceof RequestTooLargeError) {
            sendPosError(req, res, 413, "REQUEST_TOO_LARGE", err.message);
        } else if (err instanceof UnsupportedMediaTypeError) {
            sendPosError(req, res, 415, "UNSUPPORTED_MEDIA_TYPE", err.message);
        } else if (err instanceof NotFoundError) {
            sendPosError(req, res, 404, "NOT_FOUND", err.message);
        } else if (err instanceof ConflictError) {
            sendPosError(req, res, 409, "CONFLICT", err.message);
        } else if (err instanceof SemanticValidationError) {
            sendPosError(req, res, 422, "SEMANTIC_VALIDATION", err.message);
        } else if (err instanceof BadRequestError) {
            sendPosError(req, res, 400, "INVALID_REQUEST", err.message);
        } else if (err.isSecurity) {
            sendPosError(req, res, 403, "RESTAURANT_ACCESS_DENIED", "Restaurant access denied");
        } else {
            logError(req, "pos.request.failed", err);
            sendPosError(req, res, 500, "POS_REQUEST_FAILED", "Unable to process POS request");
        }
    }
}
