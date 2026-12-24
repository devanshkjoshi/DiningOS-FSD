import net from "node:net";

let cachedConfig = null;

/**
 * Loads and validates runtime environment configuration, enforcing strict
 * database isolation and production transport/CORS rules.
 */
export function fromEnvironment(env = process.env) {
    const environment = (env.DININGOS_ENV ?? "development").trim().toLowerCase();
    if (!["development", "production", "test"].includes(environment)) {
        throw new Error("DININGOS_ENV must be development, test, or production.");
    }

    const rawUrl = env.DININGOS_DB_URL;
    const hasUrl = typeof rawUrl === "string" && rawUrl.trim().length > 0;
    const defaultUrl = "jdbc:mariadb://127.0.0.1:3307/diningos_dev?sslMode=disable";
    const jdbcUrl = hasUrl ? rawUrl.trim() : defaultUrl;
    const dbName = extractDatabaseName(jdbcUrl);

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
        if (dbName !== "diningos") {
            throw new Error("Production database configuration must target diningos.");
        }
        requireSecureDatabaseUrl(jdbcUrl);
    } else if (environment === "development") {
        if (dbName !== "diningos_dev") {
            throw new Error("Development database configuration must target diningos_dev.");
        }
    } else {
        if (!hasUrl || dbName === "diningos" || dbName === "diningos_dev") {
            throw new Error(
                "Test environment requires an explicit isolated database URL, not diningos or diningos_dev."
            );
        }
    }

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

    return Object.freeze({
        environment,
        jdbcUrl,
        databaseName: dbName,
        databaseUser,
        databasePassword,
        apiPort,
        allowedOrigins,
        secureCookie,
        sameSite,
        loginMaxFailures,
        loginWindowMinutes,
        loginLockMinutes,
        loginMaxLockMinutes
    });
}

export function currentConfig() {
    if (!cachedConfig) {
        cachedConfig = fromEnvironment(process.env);
    }
    return cachedConfig;
}

export function resetConfigCache() {
    cachedConfig = null;
}

function extractDatabaseName(jdbcUrl) {
    const prefix = "jdbc:mariadb://";
    if (!jdbcUrl.startsWith(prefix)) {
        throw new Error("DININGOS_DB_URL must be a MariaDB JDBC URL.");
    }
    const slash = jdbcUrl.indexOf("/", prefix.length);
    if (slash < 0 || slash === jdbcUrl.length - 1) {
        throw new Error("DININGOS_DB_URL must name a database.");
    }
    const queryIdx = jdbcUrl.indexOf("?", slash + 1);
    const end = queryIdx < 0 ? jdbcUrl.length : queryIdx;
    const name = jdbcUrl.slice(slash + 1, end);
    if (!/^[A-Za-z0-9_]+$/.test(name)) {
        throw new Error("DININGOS_DB_URL contains an invalid database name.");
    }
    return name;
}

function requireSecureDatabaseUrl(jdbcUrl) {
    const queryIdx = jdbcUrl.indexOf("?");
    if (queryIdx < 0 || queryIdx === jdbcUrl.length - 1) {
        throw new Error(
            "Production DININGOS_DB_URL must configure sslMode=verify-ca or verify-full."
        );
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
        if (sslMode !== null) {
            throw new Error("Production DININGOS_DB_URL must specify sslMode only once.");
        }
        sslMode = val;
    }
    if (!["verify-ca", "verify-full"].includes(sslMode)) {
        throw new Error(
            "Production DININGOS_DB_URL must configure sslMode=verify-ca or verify-full."
        );
    }
}

function isSecureProductionOrigin(origin) {
    try {
        // Reject userinfo, path (other than empty), query, or fragment
        if (/[@?#]/.test(origin)) return false;
        const url = new URL(origin);
        if (url.protocol !== "https:") return false;
        if (url.username || url.password || url.search || url.hash) return false;
        // URL normalizes origin path to "/" when empty; ensure no trailing path was passed
        const afterScheme = origin.slice("https://".length);
        if (afterScheme.includes("/")) return false;

        let host = url.hostname.toLowerCase();
        while (host.endsWith(".")) {
            host = host.slice(0, -1);
        }
        if (!host) return false;
        if (
            host === "localhost" ||
            host.endsWith(".localhost") ||
            host === "localhost.localdomain"
        ) {
            return false;
        }
        return !isLoopbackHost(host);
    } catch {
        return false;
    }
}

function isLoopbackHost(host) {
    const bare = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
    const ipVersion = net.isIP(bare);
    if (!ipVersion) return false;
    if (ipVersion === 4) {
        return bare.startsWith("127.") || bare === "0.0.0.0";
    }
    const lower = bare.toLowerCase();
    return lower === "::1" || lower === "::" || lower === "::ffff:127.0.0.1" || lower.startsWith("::ffff:127.");
}

function integerSetting(env, key, defaultValue, minimum, maximum) {
    const raw = env[key];
    if (raw === undefined || raw === null || String(raw).trim() === "") {
        return defaultValue;
    }
    const str = String(raw).trim();
    if (!/^-?\d+$/.test(str)) {
        throw new Error(`${key} must be between ${minimum} and ${maximum}.`);
    }
    const parsed = Number.parseInt(str, 10);
    if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
        throw new Error(`${key} must be between ${minimum} and ${maximum}.`);
    }
    return parsed;
}
