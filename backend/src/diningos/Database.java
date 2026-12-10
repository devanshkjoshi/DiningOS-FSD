package diningos;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

public final class Database {
    private static final List<String> REQUIRED_TABLES = List.of(
        "roles", "permissions", "role_permissions",
        "restaurants", "restaurant_settings", "branches",
        "users", "user_sessions",
        "dining_tables", "dining_sessions", "reservations", "customers",
        "categories", "menu_items", "menu_item_modifiers",
        "qr_codes", "qr_otp_challenges", "qr_customer_sessions",
        "orders", "order_items", "order_item_modifiers", "order_status_history",
        "invoices", "invoice_orders", "invoice_items", "payments"
    );
    private static volatile ConnectionPool pool;

    @FunctionalInterface
    interface SqlWork<T> {
        T execute(Connection connection) throws Exception;
    }

    private Database() {}

    private static ConnectionPool pool() {
        AppConfig config = AppConfig.current();
        ConnectionPool current = pool;
        if (current != null && current.matches(config)) {
            return current;
        }
        synchronized (Database.class) {
            current = pool;
            if (current == null || !current.matches(config)) {
                if (current != null) current.closeAll();
                current = new ConnectionPool(config);
                pool = current;
            }
            return current;
        }
    }

    public static Connection getConnection() throws SQLException {
        return pool().borrow();
    }

    static <T> T inTransaction(SqlWork<T> work) throws Exception {
        try (Connection c = getConnection()) {
            c.setAutoCommit(false);
            try {
                T result = work.execute(c);
                c.commit();
                return result;
            } catch (Exception e) {
                try {
                    c.rollback();
                } catch (SQLException rollbackError) {
                    e.addSuppressed(rollbackError);
                }
                throw e;
            } finally {
                try {
                    c.setAutoCommit(true);
                } catch (SQLException ignored) {}
            }
        }
    }

    public static void main(String[] args) throws Exception {
        if (args.length == 1 && "--check-readiness".equals(args[0])) {
            try {
                verifyConnection();
                verifySchemaReadiness();
                System.out.println("Database connectivity and schema readiness verified.");
            } catch (Exception e) {
                System.err.println("Database check failed: " + e.getMessage());
                System.exit(1);
            }
            return;
        }
        System.err.println("Usage: java diningos.Database --check-readiness");
        System.exit(2);
    }

    static void verifyConnection() throws SQLException {
        try (Connection connection = getConnection();
             PreparedStatement statement = connection.prepareStatement("SELECT 1");
             ResultSet result = statement.executeQuery()) {
            if (!result.next() || result.getInt(1) != 1) {
                throw new SQLException("Database readiness query failed.");
            }
        }
    }

    static void verifySchemaReadiness() throws SQLException {
        try (Connection connection = getConnection()) {
            Set<String> present = new HashSet<>();
            try (PreparedStatement statement = connection.prepareStatement(
                    "SELECT TABLE_NAME FROM information_schema.TABLES "
                        + "WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE'");
                 ResultSet result = statement.executeQuery()) {
                while (result.next()) {
                    present.add(result.getString(1).toLowerCase(java.util.Locale.ROOT));
                }
            }
            for (String required : REQUIRED_TABLES) {
                if (!present.contains(required)) {
                    throw new SQLException(
                        "Required table '" + required + "' is missing. Import database/DiningOS.sql first."
                    );
                }
            }
            if (scalarCount(connection, "SELECT COUNT(*) FROM roles") < 4
                    || scalarCount(connection, "SELECT COUNT(*) FROM permissions") < 18) {
                throw new SQLException(
                    "Required RBAC role/permission seeds are missing. Import database/DiningOS.sql first."
                );
            }
        }
    }

    private static long scalarCount(Connection c, String sql) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(sql);
             ResultSet rs = ps.executeQuery()) {
            return rs.next() ? rs.getLong(1) : 0L;
        }
    }

    static int cleanupExpiredSessions() throws SQLException {
        try (Connection connection = getConnection()) {
            int removed = 0;
            try (PreparedStatement statement = connection.prepareStatement(
                    "DELETE FROM user_sessions WHERE expires_at < NOW()")) {
                removed += statement.executeUpdate();
            }
            try (PreparedStatement qrCleanup = connection.prepareStatement(
                    "DELETE FROM qr_customer_sessions WHERE expires_at < NOW()")) {
                qrCleanup.executeUpdate();
            }
            return removed;
        }
    }

    static void shutdownPool() {
        ConnectionPool current = pool;
        if (current != null) {
            current.closeAll();
            pool = null;
        }
    }
}
