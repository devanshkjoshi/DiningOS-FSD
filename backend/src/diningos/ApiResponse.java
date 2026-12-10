package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Set;

final class ApiResponse {
    private static final String DEFAULT_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";
    private static final Set<String> MUTATION_METHODS = Set.of("POST", "PUT", "PATCH", "DELETE");

    private ApiResponse() {}

    static void send(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        applyCommonHeaders(exchange);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=UTF-8");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.sendResponseHeaders(status, bytes.length);
        try (var output = exchange.getResponseBody()) {
            output.write(bytes);
        }
    }

    static void sendCsv(HttpExchange exchange, String filename, String csvContent) throws IOException {
        byte[] bytes = csvContent.getBytes(StandardCharsets.UTF_8);
        applyCommonHeaders(exchange);
        exchange.getResponseHeaders().set("Content-Type", "text/csv; charset=UTF-8");
        exchange.getResponseHeaders().set("Content-Disposition", "attachment; filename=\"" + filename + "\"");
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.sendResponseHeaders(200, bytes.length);
        try (var output = exchange.getResponseBody()) {
            output.write(bytes);
        }
    }

    static void sendBytes(HttpExchange exchange, int status, String contentType, byte[] bytes) throws IOException {
        applyCommonHeaders(exchange);
        exchange.getResponseHeaders().set("Content-Type", contentType);
        exchange.getResponseHeaders().set("Cache-Control", "public, max-age=3600");
        exchange.sendResponseHeaders(status, bytes.length);
        try (var output = exchange.getResponseBody()) {
            output.write(bytes);
        }
    }

    static void options(HttpExchange exchange) throws IOException {
        options(exchange, DEFAULT_METHODS);
    }

    static void options(HttpExchange exchange, String methods) throws IOException {
        String origin = allowedOrigin(exchange);
        if (origin == null) {
            send(exchange, 403,
                "{\"success\":false,\"message\":\"Request origin is not allowed\"}");
            return;
        }
        var headers = exchange.getResponseHeaders();
        headers.set("Access-Control-Allow-Origin", origin);
        headers.set("Access-Control-Allow-Credentials", "true");
        headers.set("Access-Control-Allow-Methods", methods);
        headers.set("Access-Control-Allow-Headers", "Content-Type");
        headers.set("Vary", "Origin");
        headers.set("X-Content-Type-Options", "nosniff");
        exchange.sendResponseHeaders(204, -1);
        exchange.close();
    }

    static boolean rejectUnsafeMutationOrigin(HttpExchange exchange) throws IOException {
        String method = exchange.getRequestMethod();
        if (method == null || !MUTATION_METHODS.contains(method.toUpperCase(java.util.Locale.ROOT))) {
            return false;
        }
        String origin = exchange.getRequestHeaders().getFirst("Origin");
        if (origin != null) {
            if (isAllowedOrigin(origin)) return false;
            send(exchange, 403,
                "{\"success\":false,\"message\":\"Request origin is not allowed\"}");
            return true;
        }

        String fetchSite = exchange.getRequestHeaders().getFirst("Sec-Fetch-Site");
        if ("cross-site".equalsIgnoreCase(fetchSite)) {
            send(exchange, 403,
                "{\"success\":false,\"message\":\"Request origin is not allowed\"}");
            return true;
        }
        return false;
    }

    static void methodNotAllowed(
        HttpExchange exchange,
        String allowedMethods,
        String responseBody
    ) throws IOException {
        exchange.getResponseHeaders().set("Allow", allowedMethods);
        send(exchange, 405, responseBody);
    }

    private static void applyCommonHeaders(HttpExchange exchange) {
        var headers = exchange.getResponseHeaders();
        headers.set("X-Content-Type-Options", "nosniff");
        String origin = allowedOrigin(exchange);
        if (origin != null) {
            headers.set("Access-Control-Allow-Origin", origin);
            headers.set("Access-Control-Allow-Credentials", "true");
            headers.set("Vary", "Origin");
        }
        headers.set("Access-Control-Allow-Methods", DEFAULT_METHODS);
        headers.set("Access-Control-Allow-Headers", "Content-Type");
    }

    private static String allowedOrigin(HttpExchange exchange) {
        String origin = exchange.getRequestHeaders().getFirst("Origin");
        return origin != null && isAllowedOrigin(origin) ? origin : null;
    }

    private static boolean isAllowedOrigin(String origin) {
        return AppConfig.current().allowedOrigins().contains(origin);
    }

    static String escape(String value) {
        if (value == null) return "";
        StringBuilder escaped = new StringBuilder(value.length() + 16);
        for (int i = 0; i < value.length(); i++) {
            char character = value.charAt(i);
            switch (character) {
                case '"' -> escaped.append("\\\"");
                case '\\' -> escaped.append("\\\\");
                case '\b' -> escaped.append("\\b");
                case '\f' -> escaped.append("\\f");
                case '\n' -> escaped.append("\\n");
                case '\r' -> escaped.append("\\r");
                case '\t' -> escaped.append("\\t");
                default -> {
                    if (character < 0x20) {
                        escaped.append("\\u");
                        String hex = Integer.toHexString(character);
                        escaped.append("0".repeat(4 - hex.length())).append(hex);
                    } else {
                        escaped.append(character);
                    }
                }
            }
        }
        return escaped.toString();
    }
}
