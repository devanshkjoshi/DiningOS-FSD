package diningos;

import java.util.Arrays;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;

final class AppConfig {
    private static volatile AppConfig current;

    private final String environment;
    private final String jdbcUrl;
    private final String databaseName;
    private final String databaseUser;
    private final String databasePassword;
    private final String apiHost;
    private final int apiPort;
    private final Set<String> allowedOrigins;
    private final boolean secureCookie;
    private final String sameSite;
    private final int loginMaxFailures;
    private final int loginWindowMinutes;
    private final int loginLockMinutes;
    private final int loginMaxLockMinutes;
    private final int dbPoolSize;
    private final int httpThreads;
    private final String uploadDir;
    private final int resetTokenMinutes;
    private final String publicAppUrl;
    private final String publicBaseUrl;
    private final String detectedLanIp;
    private final int qrOrderRateLimit;
    private final int qrOrderRateWindowMinutes;
    private final String emailWebhookUrl;
    private final String emailWebhookToken;
    private final String emailFrom;
    private final String smsWebhookUrl;
    private final String smsWebhookToken;
    private final boolean devResetTokenEcho;
    private final boolean devOtpEcho;

    private AppConfig(
        String environment,
        String jdbcUrl,
        String databaseName,
        String databaseUser,
        String databasePassword,
        String apiHost,
        int apiPort,
        Set<String> allowedOrigins,
        boolean secureCookie,
        String sameSite,
        int loginMaxFailures,
        int loginWindowMinutes,
        int loginLockMinutes,
        int loginMaxLockMinutes,
        int dbPoolSize,
        int httpThreads,
        String uploadDir,
        int resetTokenMinutes,
        String publicAppUrl,
        String publicBaseUrl,
        String detectedLanIp,
        int qrOrderRateLimit,
        int qrOrderRateWindowMinutes,
        String emailWebhookUrl,
        String emailWebhookToken,
        String emailFrom,
        String smsWebhookUrl,
        String smsWebhookToken,
        boolean devResetTokenEcho,
        boolean devOtpEcho
    ) {
        this.environment = environment;
        this.jdbcUrl = jdbcUrl;
        this.databaseName = databaseName;
        this.databaseUser = databaseUser;
        this.databasePassword = databasePassword;
        this.apiHost = apiHost;
        this.apiPort = apiPort;
        this.allowedOrigins = Set.copyOf(allowedOrigins);
        this.secureCookie = secureCookie;
        this.sameSite = sameSite;
        this.loginMaxFailures = loginMaxFailures;
        this.loginWindowMinutes = loginWindowMinutes;
        this.loginLockMinutes = loginLockMinutes;
        this.loginMaxLockMinutes = loginMaxLockMinutes;
        this.dbPoolSize = dbPoolSize;
        this.httpThreads = httpThreads;
        this.uploadDir = uploadDir;
        this.resetTokenMinutes = resetTokenMinutes;
        this.publicAppUrl = publicAppUrl;
        this.publicBaseUrl = publicBaseUrl;
        this.detectedLanIp = detectedLanIp;
        this.qrOrderRateLimit = qrOrderRateLimit;
        this.qrOrderRateWindowMinutes = qrOrderRateWindowMinutes;
        this.emailWebhookUrl = emailWebhookUrl;
        this.emailWebhookToken = emailWebhookToken;
        this.emailFrom = emailFrom;
        this.smsWebhookUrl = smsWebhookUrl;
        this.smsWebhookToken = smsWebhookToken;
        this.devResetTokenEcho = devResetTokenEcho;
        this.devOtpEcho = devOtpEcho;
    }

    static AppConfig current() {
        AppConfig result = current;
        if (result == null) {
            synchronized (AppConfig.class) {
                result = current;
                if (result == null) {
                    result = fromEnvironment(System.getenv());
                    current = result;
                }
            }
        }
        return result;
    }

    static AppConfig fromEnvironment(java.util.Map<String, String> env) {
        String environment = env.getOrDefault("DININGOS_ENV", "development")
            .trim().toLowerCase(Locale.ROOT);
        if (!Set.of("development", "production", "test").contains(environment)) {
            throw new IllegalStateException(
                "DININGOS_ENV must be development, test, or production."
            );
        }

        boolean hasUrl = env.containsKey("DININGOS_DB_URL")
            && !env.get("DININGOS_DB_URL").isBlank();
        String defaultUrl = "jdbc:mariadb://127.0.0.1:3307/diningos_dev?sslMode=disable";
        String jdbcUrl = hasUrl ? env.get("DININGOS_DB_URL").trim() : defaultUrl;
        String databaseName = databaseName(jdbcUrl);

        String databaseUser = env.getOrDefault("DININGOS_DB_USER", "root");
        String databasePassword = env.getOrDefault("DININGOS_DB_PASSWORD", "");
        if ("production".equals(environment)) {
            if (!hasUrl || !env.containsKey("DININGOS_DB_USER")
                    || env.get("DININGOS_DB_USER").isBlank()
                    || !env.containsKey("DININGOS_DB_PASSWORD")
                    || env.get("DININGOS_DB_PASSWORD").isBlank()) {
                throw new IllegalStateException(
                    "Production requires explicit DININGOS_DB_URL, DININGOS_DB_USER, and DININGOS_DB_PASSWORD."
                );
            }
            if (!"diningos".equals(databaseName)) {
                throw new IllegalStateException(
                    "Production database configuration must target diningos."
                );
            }
            requireSecureDatabaseUrl(jdbcUrl);
        } else if ("development".equals(environment)) {
            if (!Set.of("diningos_dev", "diningos_fresh").contains(databaseName)) {
                throw new IllegalStateException(
                    "Development database configuration must target diningos_dev or diningos_fresh."
                );
            }
        } else {
            if (!hasUrl || Set.of("diningos", "diningos_dev", "diningos_fresh").contains(databaseName)) {
                throw new IllegalStateException(
                    "Test environment requires an explicit isolated database URL, not diningos, diningos_dev, or diningos_fresh."
                );
            }
        }

        String configuredApiHost = env.getOrDefault("DININGOS_API_HOST", "").trim();
        String apiHost = configuredApiHost.isEmpty()
            ? ("development".equals(environment) ? "0.0.0.0" : "127.0.0.1")
            : configuredApiHost;
        int port = integerSetting(env, "DININGOS_API_PORT", 8080, 1, 65535);
        int maxFailures = integerSetting(env, "DININGOS_LOGIN_MAX_FAILURES", 5, 3, 20);
        int windowMinutes = integerSetting(env, "DININGOS_LOGIN_WINDOW_MINUTES", 15, 1, 120);
        int lockMinutes = integerSetting(env, "DININGOS_LOGIN_LOCK_MINUTES", 1, 1, 15);
        int maxLockMinutes = integerSetting(env, "DININGOS_LOGIN_MAX_LOCK_MINUTES", 15, 1, 60);
        if (maxLockMinutes < lockMinutes) {
            throw new IllegalStateException(
                "DININGOS_LOGIN_MAX_LOCK_MINUTES cannot be less than DININGOS_LOGIN_LOCK_MINUTES."
            );
        }

        String sameSite = env.getOrDefault("DININGOS_COOKIE_SAME_SITE", "Lax").trim();
        if (!Set.of("Lax", "Strict").contains(sameSite)) {
            throw new IllegalStateException(
                "DININGOS_COOKIE_SAME_SITE must be Lax or Strict."
            );
        }
        boolean secureCookie = "production".equals(environment)
            || Boolean.parseBoolean(env.getOrDefault("DININGOS_COOKIE_SECURE", "false"));

        Set<String> origins = new LinkedHashSet<>();
        String configuredOrigins = env.get("DININGOS_ALLOWED_ORIGINS");
        if (configuredOrigins == null || configuredOrigins.isBlank()) {
            if ("production".equals(environment)) {
                throw new IllegalStateException(
                    "Production requires explicit DININGOS_ALLOWED_ORIGINS."
                );
            }
            origins.addAll(Arrays.asList(
                "http://localhost",
                "http://127.0.0.1",
                "http://localhost:8081",
                "http://localhost:8765",
                "http://127.0.0.1:8765"
            ));
        } else {
            for (String origin : configuredOrigins.split(",")) {
                String trimmed = origin.trim();
                if (trimmed.isEmpty()) continue;
                if (trimmed.contains("*")) {
                    throw new IllegalStateException(
                        "Wildcard CORS origins are not allowed with credentialed requests."
                    );
                }
                if ("production".equals(environment)
                        && !isSecureProductionOrigin(trimmed)) {
                    throw new IllegalStateException(
                        "Production CORS origins must be explicit HTTPS origins without localhost or loopback hosts."
                    );
                }
                origins.add(trimmed);
            }
        }
        if (origins.isEmpty()) {
            throw new IllegalStateException("At least one CORS origin must be configured.");
        }

        int dbPoolSize = integerSetting(env, "DININGOS_DB_POOL_SIZE", 16, 2, 128);
        int httpThreads = integerSetting(env, "DININGOS_HTTP_THREADS", 32, 4, 256);
        String uploadDir = env.getOrDefault("DININGOS_UPLOAD_DIR", "../uploads").trim();
        int resetTokenMinutes = integerSetting(env, "DININGOS_RESET_TOKEN_MINUTES", 30, 5, 1440);
        String publicAppUrl = stripTrailingSlashes(env.getOrDefault("DININGOS_PUBLIC_APP_URL", "").trim());
        String rawPublicBaseUrl = env.getOrDefault("DININGOS_PUBLIC_BASE_URL", "").trim();
        String publicBaseUrl = stripTrailingSlashes(
            rawPublicBaseUrl.isEmpty() ? publicAppUrl : rawPublicBaseUrl
        );
        if (!publicBaseUrl.isEmpty()) {
            validatePublicBaseUrl(publicBaseUrl, environment);
            String publicOrigin = extractOrigin(publicBaseUrl);
            if (publicOrigin != null && (!"production".equals(environment) || isSecureProductionOrigin(publicOrigin))) {
                origins.add(publicOrigin);
            }
        }
        String detectedLanIp = "development".equals(environment) ? detectLanIpv4() : "";
        if ("development".equals(environment)
                && (configuredOrigins == null || configuredOrigins.isBlank())
                && !detectedLanIp.isEmpty()) {
            origins.add("http://" + detectedLanIp);
            origins.add("http://" + detectedLanIp + ":8081");
        }
        int qrOrderRateLimit = integerSetting(env, "DININGOS_QR_ORDER_RATE_LIMIT", 12, 2, 120);
        int qrOrderRateWindowMinutes = integerSetting(env, "DININGOS_QR_ORDER_WINDOW_MINUTES", 15, 1, 60);
        String emailWebhookUrl = env.getOrDefault("DININGOS_EMAIL_WEBHOOK_URL", "").trim();
        String emailWebhookToken = env.getOrDefault("DININGOS_EMAIL_WEBHOOK_TOKEN", "").trim();
        String emailFrom = env.getOrDefault("DININGOS_EMAIL_FROM", "").trim();
        String smsWebhookUrl = env.getOrDefault("DININGOS_SMS_WEBHOOK_URL", "").trim();
        String smsWebhookToken = env.getOrDefault("DININGOS_SMS_WEBHOOK_TOKEN", "").trim();
        boolean devResetTokenEcho = !"production".equals(environment)
            && "true".equalsIgnoreCase(env.getOrDefault("DININGOS_DEV_RESET_TOKEN_ECHO", "false").trim());
        boolean devOtpEcho = !"production".equals(environment)
            && "true".equalsIgnoreCase(env.getOrDefault("DININGOS_DEV_OTP_ECHO", "false").trim());

        return new AppConfig(
            environment,
            jdbcUrl,
            databaseName,
            databaseUser,
            databasePassword,
            apiHost,
            port,
            origins,
            secureCookie,
            sameSite,
            maxFailures,
            windowMinutes,
            lockMinutes,
            maxLockMinutes,
            dbPoolSize,
            httpThreads,
            uploadDir.isEmpty() ? "../uploads" : uploadDir,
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
        );
    }

    private static String databaseName(String jdbcUrl) {
        String prefix = "jdbc:mariadb://";
        if (!jdbcUrl.startsWith(prefix)) {
            throw new IllegalStateException("DININGOS_DB_URL must be a MariaDB JDBC URL.");
        }
        int slash = jdbcUrl.indexOf('/', prefix.length());
        if (slash < 0 || slash == jdbcUrl.length() - 1) {
            throw new IllegalStateException("DININGOS_DB_URL must name a database.");
        }
        int end = jdbcUrl.indexOf('?', slash + 1);
        if (end < 0) end = jdbcUrl.length();
        String name = jdbcUrl.substring(slash + 1, end);
        if (!name.matches("[A-Za-z0-9_]+")) {
            throw new IllegalStateException("DININGOS_DB_URL contains an invalid database name.");
        }
        return name;
    }

    private static void requireSecureDatabaseUrl(String jdbcUrl) {
        int queryStart = jdbcUrl.indexOf('?');
        if (queryStart < 0 || queryStart == jdbcUrl.length() - 1) {
            throw new IllegalStateException(
                "Production DININGOS_DB_URL must configure sslMode=verify-ca or verify-full."
            );
        }

        String sslMode = null;
        for (String parameter : jdbcUrl.substring(queryStart + 1).split("&")) {
            String[] pair = parameter.split("=", 2);
            String key = URLDecoder.decode(pair[0], StandardCharsets.UTF_8);
            if (!"sslmode".equalsIgnoreCase(key)) continue;
            if (sslMode != null) {
                throw new IllegalStateException(
                    "Production DININGOS_DB_URL must specify sslMode only once."
                );
            }
            sslMode = pair.length == 2
                ? URLDecoder.decode(pair[1], StandardCharsets.UTF_8)
                    .trim().toLowerCase(Locale.ROOT)
                : "";
        }
        if (!Set.of("verify-ca", "verify-full").contains(sslMode)) {
            throw new IllegalStateException(
                "Production DININGOS_DB_URL must configure sslMode=verify-ca or verify-full."
            );
        }
    }

    private static boolean isSecureProductionOrigin(String origin) {
        try {
            URI uri = URI.create(origin);
            String host = uri.getHost();
            if (!"https".equalsIgnoreCase(uri.getScheme())
                    || host == null
                    || uri.getRawUserInfo() != null
                    || (uri.getRawPath() != null && !uri.getRawPath().isEmpty())
                    || uri.getRawQuery() != null
                    || uri.getRawFragment() != null) {
                return false;
            }
            String normalizedHost = host.toLowerCase(Locale.ROOT);
            while (normalizedHost.endsWith(".")) {
                normalizedHost = normalizedHost.substring(
                    0, normalizedHost.length() - 1
                );
            }
            if (normalizedHost.equals("localhost")
                    || normalizedHost.endsWith(".localhost")
                    || normalizedHost.equals("localhost.localdomain")) {
                return false;
            }
            return !isLoopbackAddress(normalizedHost);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private static boolean isLoopbackAddress(String host) {
        if (!host.matches("[0-9.]+") && !host.contains(":")) return false;
        try {
            InetAddress address = InetAddress.getByName(host);
            return address.isLoopbackAddress() || address.isAnyLocalAddress();
        } catch (UnknownHostException e) {
            return true;
        }
    }

    private static int integerSetting(
        java.util.Map<String, String> env,
        String key,
        int defaultValue,
        int minimum,
        int maximum
    ) {
        String value = env.get(key);
        if (value == null || value.isBlank()) return defaultValue;
        try {
            int parsed = Integer.parseInt(value);
            if (parsed < minimum || parsed > maximum) throw new NumberFormatException();
            return parsed;
        } catch (NumberFormatException e) {
            throw new IllegalStateException(
                key + " must be between " + minimum + " and " + maximum + "."
            );
        }
    }

    private static String stripTrailingSlashes(String value) {
        String s = value;
        while (s.endsWith("/")) {
            s = s.substring(0, s.length() - 1);
        }
        return s;
    }

    static boolean isLocalOrLoopbackHost(String host) {
        if (host == null || host.isBlank()) return true;
        String normalizedHost = host.toLowerCase(Locale.ROOT);
        while (normalizedHost.endsWith(".")) {
            normalizedHost = normalizedHost.substring(0, normalizedHost.length() - 1);
        }
        if (normalizedHost.equals("localhost")
                || normalizedHost.endsWith(".localhost")
                || normalizedHost.equals("localhost.localdomain")
                || normalizedHost.equals("0.0.0.0")) {
            return true;
        }
        return isLoopbackAddress(normalizedHost);
    }

    private static void validatePublicBaseUrl(String baseUrl, String environment) {
        URI uri;
        try {
            uri = URI.create(baseUrl);
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("DININGOS_PUBLIC_BASE_URL must be a valid URL.");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost();
        if (!Set.of("http", "https").contains(scheme)
                || host == null || host.isBlank()
                || uri.getRawUserInfo() != null
                || uri.getRawQuery() != null
                || uri.getRawFragment() != null) {
            throw new IllegalStateException(
                "DININGOS_PUBLIC_BASE_URL must use http or https with a valid host and no query parameters."
            );
        }
        if (isLocalOrLoopbackHost(host)) {
            throw new IllegalStateException(
                "DININGOS_PUBLIC_BASE_URL must never use localhost or 127.0.0.1; use your Mac LAN IP or production domain."
            );
        }
        if ("production".equals(environment) && !"https".equals(scheme)) {
            throw new IllegalStateException(
                "Production DININGOS_PUBLIC_BASE_URL must use HTTPS."
            );
        }
    }

    private static String extractOrigin(String url) {
        try {
            URI uri = URI.create(url);
            if (uri.getScheme() == null || uri.getHost() == null) return null;
            int port = uri.getPort();
            return uri.getScheme().toLowerCase(Locale.ROOT) + "://" + uri.getHost()
                + (port > 0 ? ":" + port : "");
        } catch (Exception e) {
            return null;
        }
    }

    private static String detectLanIpv4() {
        try {
            String fallback = "";
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nif = interfaces.nextElement();
                if (!nif.isUp() || nif.isLoopback() || nif.isVirtual()) continue;
                Enumeration<InetAddress> addrs = nif.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address ipv4 && !ipv4.isLoopbackAddress() && !ipv4.isAnyLocalAddress()) {
                        String ip = ipv4.getHostAddress();
                        if (ipv4.isSiteLocalAddress()) {
                            return ip;
                        }
                        if (fallback.isEmpty()) fallback = ip;
                    }
                }
            }
            return fallback;
        } catch (Exception e) {
            return "";
        }
    }

    String environment() { return environment; }
    String jdbcUrl() { return jdbcUrl; }
    String databaseName() { return databaseName; }
    String databaseUser() { return databaseUser; }
    String databasePassword() { return databasePassword; }
    String apiHost() { return apiHost; }
    int apiPort() { return apiPort; }
    Set<String> allowedOrigins() { return allowedOrigins; }
    boolean secureCookie() { return secureCookie; }
    String sameSite() { return sameSite; }
    int loginMaxFailures() { return loginMaxFailures; }
    int loginWindowMinutes() { return loginWindowMinutes; }
    int loginLockMinutes() { return loginLockMinutes; }
    int loginMaxLockMinutes() { return loginMaxLockMinutes; }
    int dbPoolSize() { return dbPoolSize; }
    int httpThreads() { return httpThreads; }
    String uploadDir() { return uploadDir; }
    int resetTokenMinutes() { return resetTokenMinutes; }
    String publicAppUrl() { return publicAppUrl; }
    String publicBaseUrl() { return publicBaseUrl; }
    String detectedLanIp() { return detectedLanIp; }
    int qrOrderRateLimit() { return qrOrderRateLimit; }
    int qrOrderRateWindowMinutes() { return qrOrderRateWindowMinutes; }
    String emailWebhookUrl() { return emailWebhookUrl; }
    String emailWebhookToken() { return emailWebhookToken; }
    String emailFrom() { return emailFrom; }
    String smsWebhookUrl() { return smsWebhookUrl; }
    String smsWebhookToken() { return smsWebhookToken; }
    boolean devResetTokenEcho() { return devResetTokenEcho; }
    boolean devOtpEcho() { return devOtpEcho; }
}
