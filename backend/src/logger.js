/**
 * Structured logger that omits request bodies, passwords, session tokens,
 * and raw SQL exception messages.
 */
export function logInfo(event, details = "") {
    const suffix = details ? ` ${details}` : "";
    console.info(`INFO event=${event}${suffix}`);
}

export function logError(req, event, err) {
    const requestId = req?.requestId ?? "unavailable";
    const method = req?.method ?? "unavailable";
    const pathname = req?.pathname ?? "unavailable";
    const errorType = err?.errorType || err?.name || "UnknownError";
    const sqlState = err?.sqlState ?? "not-applicable";
    const vendorCode = err?.vendorCode ?? 0;
    console.warn(
        `WARN event=${event} requestId=${requestId} method=${method} path=${pathname} errorType=${errorType} sqlState=${sqlState} vendorCode=${vendorCode}`
    );
}

export function logStartupError(event, err) {
    const errorType = err?.errorType || err?.name || "UnknownError";
    const sqlState = err?.sqlState ?? "not-applicable";
    const vendorCode = err?.vendorCode ?? 0;
    console.error(
        `SEVERE event=${event} errorType=${errorType} sqlState=${sqlState} vendorCode=${vendorCode}`
    );
}
