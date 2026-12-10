package diningos;

import java.math.BigDecimal;
import java.util.*;

final class POSJson {

    private POSJson() {}

    static Object parse(String json) {
        if (json == null) throw new IllegalArgumentException("Request body is required.");

        Parser parser = new Parser(json);
        Object value = parser.parseValue();
        parser.skipWhitespace();

        if (!parser.isEnd()) {
            throw new IllegalArgumentException("Invalid JSON: unexpected trailing content.");
        }

        return value;
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> parseObject(String json) {
        Object value = parse(json);

        if (!(value instanceof Map)) {
            throw new IllegalArgumentException("JSON object expected.");
        }

        return (Map<String, Object>) value;
    }

    static String stringify(Object value) {
        StringBuilder out = new StringBuilder();
        writeValue(out, value);
        return out.toString();
    }

    private static void writeValue(StringBuilder out, Object value) {
        if (value == null) {
            out.append("null");
        } else if (value instanceof String || value instanceof Character) {
            writeString(out, value.toString());
        } else if (value instanceof Boolean || value instanceof Integer
                || value instanceof Long || value instanceof Short
                || value instanceof Byte || value instanceof BigDecimal) {
            out.append(value);
        } else if (value instanceof Float || value instanceof Double) {
            double number = ((Number) value).doubleValue();
            if (!Double.isFinite(number)) {
                throw new IllegalArgumentException("Non-finite JSON number.");
            }
            out.append(value);
        } else if (value instanceof Map<?, ?> map) {
            out.append('{');
            boolean first = true;

            for (Map.Entry<?, ?> entry : map.entrySet()) {
                if (!(entry.getKey() instanceof String key)) {
                    throw new IllegalArgumentException("JSON object keys must be strings.");
                }

                if (!first) out.append(',');
                first = false;

                writeString(out, key);
                out.append(':');
                writeValue(out, entry.getValue());
            }

            out.append('}');
        } else if (value instanceof Iterable<?> items) {
            out.append('[');
            boolean first = true;

            for (Object item : items) {
                if (!first) out.append(',');
                first = false;
                writeValue(out, item);
            }

            out.append(']');
        } else {
            throw new IllegalArgumentException("Unsupported JSON value type.");
        }
    }

    private static void writeString(StringBuilder out, String value) {
        out.append('"');

        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);

            switch (ch) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\b' -> out.append("\\b");
                case '\f' -> out.append("\\f");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (ch < 0x20) {
                        out.append(String.format("\\u%04x", (int) ch));
                    } else {
                        out.append(ch);
                    }
                }
            }
        }

        out.append('"');
    }

    private static final class Parser {
        private final String input;
        private int index;

        Parser(String input) {
            this.input = input;
        }

        boolean isEnd() {
            return index >= input.length();
        }

        void skipWhitespace() {
            while (!isEnd() && Character.isWhitespace(input.charAt(index))) {
                index++;
            }
        }

        Object parseValue() {
            skipWhitespace();

            if (isEnd()) {
                throw error("Unexpected end of JSON.");
            }

            char ch = input.charAt(index);

            return switch (ch) {
                case '{' -> parseObject();
                case '[' -> parseArray();
                case '"' -> parseString();
                case 't' -> parseLiteral("true", Boolean.TRUE);
                case 'f' -> parseLiteral("false", Boolean.FALSE);
                case 'n' -> parseLiteral("null", null);
                default -> {
                    if (ch == '-' || Character.isDigit(ch)) {
                        yield parseNumber();
                    }
                    throw error("Unexpected JSON character.");
                }
            };
        }

        private Map<String, Object> parseObject() {
            index++;
            skipWhitespace();

            Map<String, Object> result = new LinkedHashMap<>();

            if (consume('}')) return result;

            while (true) {
                skipWhitespace();

                if (isEnd() || input.charAt(index) != '"') {
                    throw error("Object key must be a string.");
                }

                String key = parseString();
                skipWhitespace();

                if (!consume(':')) throw error("Expected ':'.");
                Object value = parseValue();

                if (result.containsKey(key)) {
                    throw error("Duplicate JSON object key.");
                }

                result.put(key, value);
                skipWhitespace();

                if (consume('}')) return result;
                if (!consume(',')) throw error("Expected ',' or '}'.");
            }
        }

        private List<Object> parseArray() {
            index++;
            skipWhitespace();

            List<Object> result = new ArrayList<>();

            if (consume(']')) return result;

            while (true) {
                result.add(parseValue());
                skipWhitespace();

                if (consume(']')) return result;
                if (!consume(',')) throw error("Expected ',' or ']'.");
            }
        }

        private String parseString() {
            index++;

            StringBuilder result = new StringBuilder();

            while (!isEnd()) {
                char ch = input.charAt(index++);

                if (ch == '"') return result.toString();

                if (ch == '\\') {
                    if (isEnd()) throw error("Invalid escape sequence.");

                    char escaped = input.charAt(index++);

                    switch (escaped) {
                        case '"' -> result.append('"');
                        case '\\' -> result.append('\\');
                        case '/' -> result.append('/');
                        case 'b' -> result.append('\b');
                        case 'f' -> result.append('\f');
                        case 'n' -> result.append('\n');
                        case 'r' -> result.append('\r');
                        case 't' -> result.append('\t');
                        case 'u' -> result.append(parseUnicode());
                        default -> throw error("Invalid escape sequence.");
                    }
                } else {
                    if (ch < 0x20) throw error("Invalid control character.");
                    result.append(ch);
                }
            }

            throw error("Unterminated JSON string.");
        }

        private char parseUnicode() {
            if (index + 4 > input.length()) throw error("Invalid Unicode escape.");

            try {
                char result = (char) Integer.parseInt(input.substring(index, index + 4), 16);
                index += 4;
                return result;
            } catch (NumberFormatException e) {
                throw error("Invalid Unicode escape.");
            }
        }

        private BigDecimal parseNumber() {
            int start = index;

            consume('-');

            if (consume('0')) {
                if (!isEnd() && Character.isDigit(input.charAt(index))) {
                    throw error("Invalid number.");
                }
            } else {
                consumeDigits(true);
            }

            if (consume('.')) consumeDigits(true);

            if (consume('e') || consume('E')) {
                if (!consume('+')) consume('-');
                consumeDigits(true);
            }

            try {
                return new BigDecimal(input.substring(start, index));
            } catch (NumberFormatException e) {
                throw error("Invalid number.");
            }
        }

        private void consumeDigits(boolean required) {
            int start = index;

            while (!isEnd() && Character.isDigit(input.charAt(index))) {
                index++;
            }

            if (required && start == index) throw error("Expected digit.");
        }

        private Object parseLiteral(String literal, Object value) {
            if (!input.startsWith(literal, index)) {
                throw error("Invalid JSON literal.");
            }

            index += literal.length();
            return value;
        }

        private boolean consume(char expected) {
            if (!isEnd() && input.charAt(index) == expected) {
                index++;
                return true;
            }

            return false;
        }

        private IllegalArgumentException error(String message) {
            return new IllegalArgumentException(message + " Position: " + index);
        }
    }
}
