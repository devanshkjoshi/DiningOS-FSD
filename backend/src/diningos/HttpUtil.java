package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.math.BigDecimal;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

final class HttpUtil {
    private static final int MAX_JSON_BYTES = 262_144; // 256 KB (supports base64 image uploads)

    private HttpUtil() {}

    static boolean preflightOrRejectOrigin(HttpExchange x, String allowedMethods) throws IOException {
        if ("OPTIONS".equalsIgnoreCase(x.getRequestMethod())) {
            ApiResponse.options(x, allowedMethods);
            return false;
        }
        String method = x.getRequestMethod().toUpperCase(Locale.ROOT);
        boolean supported = false;
        for (String m : allowedMethods.split(",")) {
            if (m.trim().equalsIgnoreCase(method)) {
                supported = true;
                break;
            }
        }
        if (!supported) {
            ApiResponse.methodNotAllowed(x, allowedMethods, errorJson("METHOD_NOT_ALLOWED", "Method not allowed"));
            return false;
        }
        return !ApiResponse.rejectUnsafeMutationOrigin(x);
    }

    static Map<String, Object> readJsonObject(HttpExchange x) throws IOException {
        String contentType = x.getRequestHeaders().getFirst("Content-Type");
        if (contentType == null || !contentType.toLowerCase(Locale.ROOT).startsWith("application/json")) {
            throw new UnsupportedMediaTypeException();
        }
        byte[] bytes = x.getRequestBody().readNBytes(MAX_JSON_BYTES + 1);
        if (bytes.length > MAX_JSON_BYTES) {
            throw new RequestTooLargeException();
        }
        String body = new String(bytes, StandardCharsets.UTF_8);
        try {
            return POSJson.parseObject(body);
        } catch (IllegalArgumentException e) {
            throw new POSException.BadRequest("Malformed JSON request body.");
        }
    }

    static Map<String, String> queryParams(HttpExchange x) {
        Map<String, String> values = new LinkedHashMap<>();
        String raw = x.getRequestURI().getRawQuery();
        if (raw == null || raw.isBlank()) return values;
        for (String pair : raw.split("&")) {
            String[] parts = pair.split("=", 2);
            if (parts.length >= 1 && !parts[0].isBlank()) {
                values.put(
                    URLDecoder.decode(parts[0], StandardCharsets.UTF_8),
                    parts.length == 2 ? URLDecoder.decode(parts[1], StandardCharsets.UTF_8) : ""
                );
            }
        }
        return values;
    }

    static long parseId(String segment) {
        try {
            long id = Long.parseLong(segment);
            if (id <= 0) throw new NumberFormatException();
            return id;
        } catch (NumberFormatException e) {
            throw new POSException.BadRequest("Resource ID must be a positive integer.");
        }
    }

    static String clientIp(HttpExchange x) {
        if (x.getRemoteAddress() == null || x.getRemoteAddress().getAddress() == null) {
            return "unknown";
        }
        return x.getRemoteAddress().getAddress().getHostAddress();
    }

    static void sendOk(HttpExchange x, int status, Map<String, Object> payload) throws IOException {
        ApiResponse.send(x, status, POSJson.stringify(payload));
    }

    static void sendData(HttpExchange x, int status, Object data) throws IOException {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", true);
        body.put("data", data);
        ApiResponse.send(x, status, POSJson.stringify(body));
    }

    static void sendMessage(HttpExchange x, int status, String message, Object data) throws IOException {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", true);
        body.put("message", message);
        if (data != null) body.put("data", data);
        ApiResponse.send(x, status, POSJson.stringify(body));
    }

    static void sendError(HttpExchange x, int status, String code, String message) throws IOException {
        ApiResponse.send(x, status, errorJson(code, message));
    }

    static String errorJson(String code, String message) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", false);
        body.put("code", code);
        body.put("message", message);
        return POSJson.stringify(body);
    }

    static void handleException(HttpExchange x, String logEvent, Exception e) throws IOException {
        if (e instanceof Authorization.AuthorizationException auth) {
            sendError(x, auth.status(), auth.code(), auth.getMessage());
        } else if (e instanceof RequestTooLargeException) {
            sendError(x, 413, "REQUEST_TOO_LARGE", e.getMessage());
        } else if (e instanceof UnsupportedMediaTypeException) {
            sendError(x, 415, "UNSUPPORTED_MEDIA_TYPE", e.getMessage());
        } else if (e instanceof POSException.NotFound) {
            sendError(x, 404, "NOT_FOUND", e.getMessage());
        } else if (e instanceof POSException.Conflict) {
            sendError(x, 409, "CONFLICT", e.getMessage());
        } else if (e instanceof POSException.ServiceUnavailable su) {
            sendError(x, 503, su.code, su.getMessage());
        } else if (e instanceof POSException.PaymentRequired pr) {
            sendError(x, pr.status, "PAYMENT_REQUIRED", pr.getMessage());
        } else if (e instanceof POSException.SemanticValidation) {
            sendError(x, 422, "SEMANTIC_VALIDATION", e.getMessage());
        } else if (e instanceof IllegalArgumentException) {
            sendError(x, 400, "INVALID_REQUEST", e.getMessage());
        } else if (e instanceof SecurityException) {
            sendError(x, 403, "FORBIDDEN", e.getMessage());
        } else if (e instanceof SQLException sql && "23000".equals(sql.getSQLState())) {
            sendError(x, 409, "DUPLICATE_OR_CONSTRAINT", "Record conflicts with existing data or constraint.");
        } else {
            AppLog.error(x, logEvent, e);
            sendError(x, 500, "INTERNAL_ERROR", "Unable to process request.");
        }
    }

    static Boolean optionalBoolean(Map<String, Object> map, String key) {
        Object val = map.get(key);
        if (val == null) return null;
        if (val instanceof Boolean b) return b;
        throw new POSException.BadRequest(key + " must be a boolean.");
    }

    static boolean booleanOrDefault(Map<String, Object> map, String key, boolean def) {
        Boolean b = optionalBoolean(map, key);
        return b == null ? def : b;
    }

    static Long optionalPositiveId(Map<String, Object> map, String key) {
        Object value = map.get(key);
        if (value == null) return null;
        if (value instanceof String s && s.isBlank()) return null;
        if (value instanceof BigDecimal number) {
            if (number.stripTrailingZeros().scale() > 0 || number.signum() <= 0) {
                throw new POSException.BadRequest(key + " must be a positive integer.");
            }
            return number.longValueExact();
        }
        throw new POSException.BadRequest(key + " must be a positive integer.");
    }

    static BigDecimal optionalDecimal(Map<String, Object> map, String key, int maxScale) {
        Object value = map.get(key);
        if (value == null) return null;
        if (!(value instanceof BigDecimal number)) {
            throw new POSException.BadRequest(key + " must be a number.");
        }
        if (number.scale() > maxScale) {
            throw new POSException.BadRequest(key + " supports at most " + maxScale + " decimal places.");
        }
        return number;
    }

    static BigDecimal requiredDecimal(Map<String, Object> map, String key, int maxScale) {
        BigDecimal number = optionalDecimal(map, key, maxScale);
        if (number == null) throw new POSException.BadRequest(key + " is required.");
        return number;
    }

    static Integer optionalInt(Map<String, Object> map, String key) {
        Object value = map.get(key);
        if (value == null) return null;
        if (!(value instanceof BigDecimal number) || number.stripTrailingZeros().scale() > 0) {
            throw new POSException.BadRequest(key + " must be an integer.");
        }
        return number.intValueExact();
    }

    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> optionalObjectList(Map<String, Object> map, String key) {
        Object raw = map.get(key);
        if (raw == null) return null;
        if (!(raw instanceof List<?> list)) {
            throw new POSException.BadRequest(key + " must be an array.");
        }
        for (Object item : list) {
            if (!(item instanceof Map<?, ?>)) {
                throw new POSException.BadRequest("Each entry in " + key + " must be an object.");
            }
        }
        return (List<Map<String, Object>>) (List<?>) list;
    }

    static final class RequestTooLargeException extends IllegalArgumentException {
        RequestTooLargeException() { super("Request body too large."); }
    }

    static final class UnsupportedMediaTypeException extends IllegalArgumentException {
        UnsupportedMediaTypeException() { super("Content-Type must be application/json."); }
    }
}
