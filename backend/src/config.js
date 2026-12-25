import net from "node:net";
import os from "node:os";

let cachedConfig = null;

export function fromEnvironment(env = process.env) {
    const environment = (env.DININGOS_ENV ?? "development").trim().toLowerCase();
    if (!["development", "production", "test"].includes(environment)) {
        throw new Error("DININGOS_ENV must be development, test, or production.");
    }

    const rawUrl = env.DININGOS_DB_URL;
    const hasUrl = typeof rawUrl === "string" && rawUrl.trim().length > 0;
    const defaultUrl = "jdbc:mariadb://127.0.0.1:3307/diningos_dev?sslMode=disable";
    const jdbcUrl = hasUrl ? rawUrl.trim() : defaultUrl;
    const databaseName = extractDatabaseName(jdbcUrl);

    const databaseUser = env.DININGOS_DB_USER ?? "root";
    const databasePassword = env.DININGOS_DB_PASSWORD ?? "";

    if (environment === "production") {
        if (
            !hasUrl ||
            !env.DININGOS_DB_USER ||
            !env.DININGOS_DB_USER.trim() ||
            !env.DININGOS_DB_PASSWORD ||
            !env.DININGOS_DB_PASSWORD.trim()
        ) {
            throw new Error(
                "Production requires explicit DININGOS_DB_URL, DININGOS_DB_USER, and DININGOS_DB_PASSWORD."
            );
        }
        if (databaseName !== "diningos") {
            throw new Error("Production database configuration must target diningos.");
        }
        requireSecureDatabaseUrl(jdbcUrl);
    } else if (environment === "development") {
        if (!["diningos_dev", "diningos_fresh"].includes(databaseName)) {
            throw new Error(
                "Development database configuration must target diningos_dev or diningos_fresh."
            );
        }
    } else if (!hasUrl || ["diningos", "diningos_dev", "diningos_fresh"].includes(databaseName)) {
        throw new Error(
            "Test environment requires an explicit isolated database URL, not diningos, diningos_dev, or diningos_fresh."
        );
    }

    const configuredApiHost = (env.DININGOS_API_HOST ?? "").trim();
    const apiHost = configuredApiHost || (environment === "development" ? "0.0.0.0" : "127.0.0.1");
    const apiPort = integerSetting(env, "DININGOS_API_PORT", 8080, 1, 65535);
    const loginMaxFailures = integerSetting(env, "DININGOS_LOGIN_MAX_FAILURES", 5, 3, 20);
    const loginWindowMinutes = integerSetting(env, "DININGOS_LOGIN_WINDOW_MINUTES", 15, 1, 120);
    const loginLockMinutes = integerSetting(env, "DININGOS_LOGIN_LOCK_MINUTES", 1, 1, 15);
    const loginMaxLockMinutes = integerSetting(env, "DININGOS_LOGIN_MAX_LOCK_MINUTES", 15, 1, 60);
    if (loginMaxLockMinutes < loginLockMinutes) {
        throw new Error(
            "DININGOS_LOGIN_MAX_LOCK_MINUTES cannot be less than DININGOS_LOGIN_LOCK_MINUTES."
        );
    }

    const sameSite = (env.DININGOS_COOKIE_SAME_SITE ?? "Lax").trim();
    if (!["Lax", "Strict"].includes(sameSite)) {
        throw new Error("DININGOS_COOKIE_SAME_SITE must be Lax or Strict.");
    }
    const secureCookie =
        environment === "production" ||
        String(env.DININGOS_COOKIE_SECURE ?? "false").toLowerCase() === "true";

    const allowedOrigins = new Set();
    const configuredOrigins = env.DININGOS_ALLOWED_ORIGINS;
    if (!configuredOrigins || !configuredOrigins.trim()) {
        if (environment === "production") {
            throw new Error("Production requires explicit DININGOS_ALLOWED_ORIGINS.");
        }
        for (const origin of [
            "http://localhost",
            "http://127.0.0.1",
            "http://localhost:8081",
            "http://localhost:8765",
            "http://127.0.0.1:8765"
        ]) {
            allowedOrigins.add(origin);
        }
    } else {
        for (const rawOrigin of configuredOrigins.split(",")) {
            const trimmed = rawOrigin.trim();
            if (!trimmed) continue;
            if (trimmed.includes("*")) {
                throw new Error(
                    "Wildcard CORS origins are not allowed with credentialed requests."
                );
            }
            if (environment === "production" && !isSecureProductionOrigin(trimmed)) {
                throw new Error(
                    "Production CORS origins must be explicit HTTPS origins without localhost or loopback hosts."
                );
            }
            allowedOrigins.add(trimmed);
        }
    }
    if (allowedOrigins.size === 0) {
        throw new Error("At least one CORS origin must be configured.");
    }

    const dbPoolSize = integerSetting(env, "DININGOS_DB_POOL_SIZE", 16, 2, 128);
    const httpThreads = integerSetting(env, "DININGOS_HTTP_THREADS", 32, 4, 256);
    const uploadDir = (env.DININGOS_UPLOAD_DIR ?? "../uploads").trim() || "../uploads";
    const resetTokenMinutes = integerSetting(env, "DININGOS_RESET_TOKEN_MINUTES", 30, 5, 1440);
    const publicAppUrl = stripTrailingSlashes((env.DININGOS_PUBLIC_APP_URL ?? "").trim());
    const rawPublicBaseUrl = (env.DININGOS_PUBLIC_BASE_URL ?? "").trim();
    const publicBaseUrl = stripTrailingSlashes(rawPublicBaseUrl || publicAppUrl);
    if (publicBaseUrl) {
        validatePublicBaseUrl(publicBaseUrl, environment);
        const publicOrigin = extractOrigin(publicBaseUrl);
        if (publicOrigin && (environment !== "production" || isSecureProductionOrigin(publicOrigin))) {
            allowedOrigins.add(publicOrigin);
        }
    }

    const detectedLanIp = environment === "development" ? detectLanIpv4() : "";
    if (environment === "development" && (!configuredOrigins || !configuredOrigins.trim()) && detectedLanIp) {
        allowedOrigins.add(`http://${detectedLanIp}`);
        allowedOrigins.add(`http://${detectedLanIp}:8081`);
    }

    const qrOrderRateLimit = integerSetting(env, "DININGOS_QR_ORDER_RATE_LIMIT", 12, 2, 120);
    const qrOrderRateWindowMinutes = integerSetting(env, "DININGOS_QR_ORDER_WINDOW_MINUTES", 15, 1, 60);
    const emailWebhookUrl = (env.DININGOS_EMAIL_WEBHOOK_URL ?? "").trim();
    const emailWebhookToken = (env.DININGOS_EMAIL_WEBHOOK_TOKEN ?? "").trim();
    const emailFrom = (env.DININGOS_EMAIL_FROM ?? "").trim();
    const smsWebhookUrl = (env.DININGOS_SMS_WEBHOOK_URL ?? "").trim();
    const smsWebhookToken = (env.DININGOS_SMS_WEBHOOK_TOKEN ?? "").trim();
    const devResetTokenEcho =
        environment !== "production" &&
        String(env.DININGOS_DEV_RESET_TOKEN_ECHO ?? "false").trim().toLowerCase() === "true";
    const devOtpEcho =
        environment !== "production" &&
        String(env.DININGOS_DEV_OTP_ECHO ?? "false").trim().toLowerCase() === "true";

    return Object.freeze({
        environment,
        jdbcUrl,
        databaseName,
        databaseUser,
        databasePassword,
        apiHost,
        apiPort,
        allowedOrigins,
        secureCookie,
        sameSite,
        loginMaxFailures,
        loginWindowMinutes,
        loginLockMinutes,
        loginMaxLockMinutes,
        dbPoolSize,
        httpThreads,
        uploadDir,
        resetTokenMinutes,
        publicAppUrl,
        publicBaseUrl,
        detectedLanIp,
        qrOrderRateLimit,
        qrOrderRateWindowMinutes,
        emailWebhookUrl,
        emailWebhookToken,
        emailFrom,
        smsWebhookUrl,
        smsWebhookToken,
        devResetTokenEcho,
        devOtpEcho
    });
}

export function currentConfig() {
    if (!cachedConfig) cachedConfig = fromEnvironment(process.env);
    return cachedConfig;
}

export function resetConfigCache() {
    cachedConfig = null;
}

export function isLocalOrLoopbackHost(host) {
    if (!host || !String(host).trim()) return true;
    let normalized = String(host).trim().toLowerCase();
    while (normalized.endsWith(".")) normalized = normalized.slice(0, -1);
    if (
        normalized === "localhost" ||
        normalized.endsWith(".localhost") ||
        normalized === "localhost.localdomain" ||
        normalized === "0.0.0.0"
    ) {
        return true;
    }
    return isLoopbackHost(normalized);
}

function extractDatabaseName(jdbcUrl) {
    const prefix = "jdbc:mariadb://";
    if (!jdbcUrl.startsWith(prefix)) throw new Error("DININGOS_DB_URL must be a MariaDB JDBC URL.");
    const slash = jdbcUrl.indexOf("/", prefix.length);
    if (slash < 0 || slash === jdbcUrl.length - 1) throw new Error("DININGOS_DB_URL must name a database.");
    const queryIdx = jdbcUrl.indexOf("?", slash + 1);
    const name = jdbcUrl.slice(slash + 1, queryIdx < 0 ? jdbcUrl.length : queryIdx);
    if (!/^[A-Za-z0-9_]+$/.test(name)) {
        throw new Error("DININGOS_DB_URL contains an invalid database name.");
    }
    return name;
}

function requireSecureDatabaseUrl(jdbcUrl) {
    const queryIdx = jdbcUrl.indexOf("?");
    if (queryIdx < 0 || queryIdx === jdbcUrl.length - 1) {
        throw new Error("Production DININGOS_DB_URL must configure sslMode=verify-ca or verify-full.");
    }
    let sslMode = null;
    for (const param of jdbcUrl.slice(queryIdx + 1).split("&")) {
        const eqIdx = param.indexOf("=");
        const rawKey = eqIdx < 0 ? param : param.slice(0, eqIdx);
        const rawVal = eqIdx < 0 ? "" : param.slice(eqIdx + 1);
        let key;
        let val;
        try {
            key = decodeURIComponent(rawKey.replace(/\+/g, " "));
            val = decodeURIComponent(rawVal.replace(/\+/g, " ")).trim().toLowerCase();
        } catch {
            throw new Error("DININGOS_DB_URL contains invalid URL encoding.");
        }
        if (key.toLowerCase() !== "sslmode") continue;
        if (sslMode !== null) throw new Error("Production DININGOS_DB_URL must specify sslMode only once.");
        sslMode = val;
    }
    if (!["verify-ca", "verify-full"].includes(sslMode)) {
        throw new Error("Production DININGOS_DB_URL must configure sslMode=verify-ca or verify-full.");
    }
}

function isSecureProductionOrigin(origin) {
    try {
        if (/[@?#]/.test(origin)) return false;
        const url = new URL(origin);
        if (url.protocol !== "https:") return false;
        if (url.username || url.password || url.search || url.hash) return false;
        if (origin.slice("https://".length).includes("/")) return false;
        return !isLocalOrLoopbackHost(url.hostname);
    } catch {
        return false;
    }
}

function isLoopbackHost(host) {
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    const ipVersion = net.isIP(bare);
    if (!ipVersion) return false;
    if (ipVersion === 4) return bare.startsWith("127.") || bare === "0.0.0.0";
    const lower = bare.toLowerCase();
    return lower === "::1" || lower === "::" || lower.startsWith("::ffff:127.");
}

function integerSetting(env, key, defaultValue, minimum, maximum) {
    const raw = env[key];
    if (raw === undefined || raw === null || String(raw).trim() === "") return defaultValue;
    const str = String(raw).trim();
    if (!/^-?\d+$/.test(str)) throw new Error(`${key} must be between ${minimum} and ${maximum}.`);
    const parsed = Number.parseInt(str, 10);
    if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
        throw new Error(`${key} must be between ${minimum} and ${maximum}.`);
    }
    return parsed;
}

function stripTrailingSlashes(value) {
    let s = value;
    while (s.endsWith("/")) s = s.slice(0, -1);
    return s;
}

function validatePublicBaseUrl(baseUrl, environment) {
    let url;
    try {
        url = new URL(baseUrl);
    } catch {
        throw new Error("DININGOS_PUBLIC_BASE_URL must be a valid URL.");
    }
    const scheme = url.protocol.replace(":", "").toLowerCase();
    if (!["http", "https"].includes(scheme) || !url.hostname || url.username || url.password || url.search || url.hash) {
        throw new Error(
            "DININGOS_PUBLIC_BASE_URL must use http or https with a valid host and no query parameters."
        );
    }
    if (isLocalOrLoopbackHost(url.hostname)) {
        throw new Error(
            "DININGOS_PUBLIC_BASE_URL must never use localhost or 127.0.0.1; use your Mac LAN IP or production domain."
        );
    }
    if (environment === "production" && scheme !== "https") {
        throw new Error("Production DININGOS_PUBLIC_BASE_URL must use HTTPS.");
    }
}

function extractOrigin(rawUrl) {
    try {
        const u = new URL(rawUrl);
        return `${u.protocol}//${u.host}`;
    } catch {
        return null;
    }
}

const VIRTUAL_IFACE_RE = /^(bridge|utun|awdl|llw|vmnet|docker|veth|tun|tap|gif|stf|anpi)/i;

function isPrivateLanIpv4(ip) {
    return ip.startsWith("10.") || ip.startsWith("192.168.") || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

function detectLanIpv4() {
    try {
        const nets = os.networkInterfaces();
        const entries = Object.entries(nets);
        // Prefer active physical/Wi-Fi interfaces (e.g. en0, wlan0) over virtual bridges like bridge0
        const ordered = [
            ...entries.filter(([name]) => /^(en|eth|wlan|wl)/i.test(name)),
            ...entries.filter(([name]) => !/^(en|eth|wlan|wl)/i.test(name) && !VIRTUAL_IFACE_RE.test(name)),
            ...entries.filter(([name]) => VIRTUAL_IFACE_RE.test(name))
        ];
        let fallback = "";
        for (const [, addrs] of ordered) {
            if (!addrs) continue;
            for (const addr of addrs) {
                if (addr.family === "IPv4" && !addr.internal && addr.address !== "0.0.0.0") {
                    if (isPrivateLanIpv4(addr.address)) return addr.address;
                    if (!fallback) fallback = addr.address;
                }
            }
        }
        return fallback;
    } catch {
        return "";
    }
}
