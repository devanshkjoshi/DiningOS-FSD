package diningos;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.math.BigDecimal;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.sql.Types;
import java.util.Base64;
import java.util.Locale;
import java.util.Set;

/**
 * Minimal MariaDB JDBC bridge controlled by the Node.js backend over stdin/stdout.
 * Enforces environment-specific database isolation and TLS checks on the Java side.
 */
public final class JdbcConnector {
    private static final Base64.Decoder B64 = Base64.getDecoder();
    private static String env;
    private static String jdbcUrl;
    private static String dbName;
    private static String dbUser;
    private static String dbPassword;

    public static void main(String[] args) throws Exception {
        Class.forName("org.mariadb.jdbc.Driver");
        loadEnvConfig();

        Connection activeConn = null;
        boolean inTx = false;
        BufferedReader in = new BufferedReader(
            new InputStreamReader(System.in, StandardCharsets.UTF_8)
        );
        String line;
        while ((line = in.readLine()) != null) {
            if (line.isBlank()) continue;
            String[] parts = line.split("\t", -1);
            String cmd = parts[0];
            if ("QUIT".equals(cmd)) break;
            try {
                switch (cmd) {
                    case "PING" -> {
                        try (Connection c = openConnection()) {
                            try (PreparedStatement ps = c.prepareStatement("SELECT 1");
                                 ResultSet rs = ps.executeQuery()) {
                                if (!rs.next() || rs.getInt(1) != 1) {
                                    throw new SQLException("Database readiness query failed.");
                                }
                            }
                        }
                        respondOk("{\"ok\":true}");
                    }
                    case "BEGIN" -> {
                        if (inTx && activeConn != null) {
                            throw new SQLException("Transaction already active.");
                        }
                        activeConn = openConnection();
                        activeConn.setAutoCommit(false);
                        inTx = true;
                        respondOk("{\"ok\":true}");
                    }
                    case "COMMIT" -> {
                        if (!inTx || activeConn == null) {
                            throw new SQLException("No active transaction.");
                        }
                        try {
                            activeConn.commit();
                        } finally {
                            closeTx(activeConn);
                            activeConn = null;
                            inTx = false;
                        }
                        respondOk("{\"ok\":true}");
                    }
                    case "ROLLBACK" -> {
                        if (inTx && activeConn != null) {
                            try {
                                activeConn.rollback();
                            } finally {
                                closeTx(activeConn);
                                activeConn = null;
                                inTx = false;
                            }
                        }
                        respondOk("{\"ok\":true}");
                    }
                    case "QUERY" -> {
                        String sql = decodeB64(parts[1]);
                        Connection c = inTx ? activeConn : openConnection();
                        try (PreparedStatement ps = c.prepareStatement(sql)) {
                            bindArgs(ps, parts, 2);
                            try (ResultSet rs = ps.executeQuery()) {
                                respondOk(resultSetJson(rs));
                            }
                        } finally {
                            if (!inTx) c.close();
                        }
                    }
                    case "EXEC" -> {
                        String sql = decodeB64(parts[1]);
                        Connection c = inTx ? activeConn : openConnection();
                        try (PreparedStatement ps = c.prepareStatement(
                                sql, Statement.RETURN_GENERATED_KEYS)) {
                            bindArgs(ps, parts, 2);
                            int affected = ps.executeUpdate();
                            Long insertId = null;
                            try (ResultSet keys = ps.getGeneratedKeys()) {
                                if (keys.next()) {
                                    Object keyVal = keys.getObject(1);
                                    if (keyVal instanceof Number n) {
                                        insertId = n.longValue();
                                    }
                                }
                            } catch (SQLException ignored) {}
                            respondOk("{\"ok\":true,\"affectedRows\":" + affected
                                + ",\"insertId\":" + (insertId == null ? "null" : insertId) + "}");
                        } finally {
                            if (!inTx) c.close();
                        }
                    }
                    case "RAW" -> {
                        String sql = decodeB64(parts[1]);
                        Connection c = inTx ? activeConn : openConnection();
                        try (Statement st = c.createStatement()) {
                            st.execute(sql);
                        } finally {
                            if (!inTx) c.close();
                        }
                        respondOk("{\"ok\":true}");
                    }
                    default -> respondError("UnsupportedCommand", "Unknown command: " + cmd, null, 0);
                }
            } catch (SQLException e) {
                respondError(e.getClass().getSimpleName(), "SQL execution error", e.getSQLState(), e.getErrorCode());
            } catch (Exception e) {
                respondError(e.getClass().getSimpleName(), e.getMessage(), null, 0);
            }
        }
        if (activeConn != null) closeTx(activeConn);
    }

    private static void closeTx(Connection c) {
        try { c.setAutoCommit(true); } catch (SQLException ignored) {}
        try { c.close(); } catch (SQLException ignored) {}
    }

    private static Connection openConnection() throws SQLException {
        Connection c = DriverManager.getConnection(jdbcUrl, dbUser, dbPassword);
        try {
            try (PreparedStatement ps = c.prepareStatement("SELECT DATABASE()");
                 ResultSet rs = ps.executeQuery()) {
                if (!rs.next() || !dbName.equals(rs.getString(1))) {
                    throw new SQLException("Connected to an unexpected database.");
                }
            }
            if ("production".equals(env)) {
                try (Statement st = c.createStatement();
                     ResultSet rs = st.executeQuery("SHOW SESSION STATUS LIKE 'Ssl_cipher'")) {
                    if (!rs.next() || rs.getString(2) == null || rs.getString(2).isBlank()) {
                        throw new SQLException("Secure MariaDB transport is unavailable.");
                    }
                }
            }
            return c;
        } catch (SQLException e) {
            try { c.close(); } catch (SQLException ignored) {}
            throw e;
        }
    }

    private static void loadEnvConfig() {
        env = envOrDefault("DININGOS_ENV", "development").trim().toLowerCase(Locale.ROOT);
        if (!Set.of("development", "production", "test").contains(env)) {
            throw new IllegalStateException("DININGOS_ENV must be development, test, or production.");
        }
        String rawUrl = System.getenv("DININGOS_DB_URL");
        boolean hasUrl = rawUrl != null && !rawUrl.isBlank();
        jdbcUrl = hasUrl ? rawUrl.trim() : "jdbc:mariadb://127.0.0.1:3307/diningos_dev?sslMode=disable";
        dbName = extractDbName(jdbcUrl);
        dbUser = envOrDefault("DININGOS_DB_USER", "root");
        dbPassword = envOrDefault("DININGOS_DB_PASSWORD", "");
        if ("production".equals(env)) {
            if (!hasUrl || dbUser.isBlank() || dbPassword.isBlank()) {
                throw new IllegalStateException("Production requires explicit DB credentials.");
            }
            if (!"diningos".equals(dbName)) {
                throw new IllegalStateException("Production must target diningos.");
            }
            requireSsl(jdbcUrl);
        } else if ("development".equals(env)) {
            if (!"diningos_dev".equals(dbName)) {
                throw new IllegalStateException("Development must target diningos_dev.");
            }
        } else if (!hasUrl || "diningos".equals(dbName) || "diningos_dev".equals(dbName)) {
            throw new IllegalStateException("Test environment requires an isolated database URL.");
        }
    }

    private static String envOrDefault(String k, String d) {
        String v = System.getenv(k);
        return v == null ? d : v;
    }

    private static String extractDbName(String url) {
        String prefix = "jdbc:mariadb://";
        if (!url.startsWith(prefix)) throw new IllegalStateException("Invalid MariaDB URL.");
        int slash = url.indexOf('/', prefix.length());
        if (slash < 0 || slash == url.length() - 1) throw new IllegalStateException("Missing database name.");
        int q = url.indexOf('?', slash + 1);
        String name = url.substring(slash + 1, q < 0 ? url.length() : q);
        if (!name.matches("[A-Za-z0-9_]+")) throw new IllegalStateException("Invalid database name.");
        return name;
    }

    private static void requireSsl(String url) {
        int q = url.indexOf('?');
        if (q < 0) throw new IllegalStateException("Production requires sslMode=verify-ca or verify-full.");
        String mode = null;
        for (String p : url.substring(q + 1).split("&")) {
            String[] kv = p.split("=", 2);
            if (!"sslmode".equalsIgnoreCase(URLDecoder.decode(kv[0], StandardCharsets.UTF_8))) continue;
            if (mode != null) throw new IllegalStateException("Duplicate sslMode.");
            mode = kv.length == 2 ? URLDecoder.decode(kv[1], StandardCharsets.UTF_8).trim().toLowerCase(Locale.ROOT) : "";
        }
        if (!Set.of("verify-ca", "verify-full").contains(mode)) {
            throw new IllegalStateException("Production requires sslMode=verify-ca or verify-full.");
        }
    }

    private static void bindArgs(PreparedStatement ps, String[] parts, int offset) throws SQLException {
        for (int i = offset; i < parts.length; i++) {
            int idx = i - offset + 1;
            String tok = parts[i];
            int colon = tok.indexOf(':');
            String type = colon < 0 ? tok : tok.substring(0, colon);
            String val = colon < 0 ? "" : tok.substring(colon + 1);
            switch (type) {
                case "null" -> ps.setNull(idx, Types.VARCHAR);
                case "str" -> ps.setString(idx, decodeB64(val));
                case "int" -> ps.setLong(idx, Long.parseLong(val));
                case "dec" -> ps.setBigDecimal(idx, new BigDecimal(val));
                case "bool" -> ps.setBoolean(idx, "1".equals(val) || "true".equalsIgnoreCase(val));
                case "ts" -> ps.setTimestamp(idx, new Timestamp(Long.parseLong(val)));
                default -> throw new SQLException("Unsupported parameter type: " + type);
            }
        }
    }

    private static String decodeB64(String s) {
        return new String(B64.decode(s), StandardCharsets.UTF_8);
    }

    private static String resultSetJson(ResultSet rs) throws SQLException {
        ResultSetMetaData meta = rs.getMetaData();
        int cols = meta.getColumnCount();
        StringBuilder out = new StringBuilder("{\"ok\":true,\"rows\":[");
        boolean firstRow = true;
        while (rs.next()) {
            if (!firstRow) out.append(',');
            firstRow = false;
            out.append('{');
            for (int c = 1; c <= cols; c++) {
                if (c > 1) out.append(',');
                String label = meta.getColumnLabel(c);
                out.append('"').append(escape(label)).append("\":");
                Object val = rs.getObject(c);
                if (val == null) {
                    out.append("null");
                } else if (val instanceof Boolean b) {
                    out.append(b);
                } else if (val instanceof BigDecimal d) {
                    out.append(d.toPlainString());
                } else if (val instanceof Number n) {
                    out.append(n);
                } else if (val instanceof Timestamp ts) {
                    out.append('"').append(escape(ts.toString())).append('"');
                } else {
                    out.append('"').append(escape(String.valueOf(val))).append('"');
                }
            }
            out.append('}');
        }
        out.append("]}");
        return out.toString();
    }

    private static void respondOk(String json) {
        System.out.println(json);
        System.out.flush();
    }

    private static void respondError(String type, String message, String sqlState, int vendorCode) {
        System.out.println("{\"ok\":false,\"errorType\":\"" + escape(type)
            + "\",\"message\":\"" + escape(message)
            + "\",\"sqlState\":" + (sqlState == null ? "null" : "\"" + escape(sqlState) + "\"")
            + ",\"vendorCode\":" + vendorCode + "}");
        System.out.flush();
    }

    private static String escape(String s) {
        if (s == null) return "";
        StringBuilder out = new StringBuilder(s.length() + 8);
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            switch (ch) {
                case '"' -> out.append("\\\"");
                case '\\' -> out.append("\\\\");
                case '\b' -> out.append("\\b");
                case '\f' -> out.append("\\f");
                case '\n' -> out.append("\\n");
                case '\r' -> out.append("\\r");
                case '\t' -> out.append("\\t");
                default -> {
                    if (ch < 0x20) out.append(String.format("\\u%04x", (int) ch));
                    else out.append(ch);
                }
            }
        }
        return out.toString();
    }
}
