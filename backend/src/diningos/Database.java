package diningos;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;

public final class Database {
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

    static void verifyConnection() throws SQLException {
        try (Connection connection = getConnection();
             PreparedStatement statement = connection.prepareStatement("SELECT 1");
             ResultSet result = statement.executeQuery()) {
            if (!result.next() || result.getInt(1) != 1) {
                throw new SQLException("Database readiness query failed.");
            }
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
            } catch (SQLException ignored) {
                // V2 table may not exist prior to migration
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
