package diningos;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.concurrent.LinkedBlockingDeque;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

final class ConnectionPool {
    private static final long ACQUIRE_TIMEOUT_MS = 5_000L;
    private static final int VALIDATION_TIMEOUT_SEC = 2;

    private final AppConfig config;
    private final LinkedBlockingDeque<Connection> idle = new LinkedBlockingDeque<>();
    private final AtomicInteger totalCreated = new AtomicInteger(0);
    private volatile boolean closed = false;

    ConnectionPool(AppConfig config) {
        this.config = config;
        try {
            Class.forName("org.mariadb.jdbc.Driver");
        } catch (ClassNotFoundException e) {
            throw new IllegalStateException("MariaDB JDBC driver is unavailable.", e);
        }
    }

    boolean matches(AppConfig candidate) {
        return config.jdbcUrl().equals(candidate.jdbcUrl())
            && config.databaseUser().equals(candidate.databaseUser())
            && config.databasePassword().equals(candidate.databasePassword())
            && config.environment().equals(candidate.environment())
            && config.dbPoolSize() == candidate.dbPoolSize();
    }

    Connection borrow() throws SQLException {
        if (closed) {
            throw new SQLException("Database connection pool is closed.");
        }
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(ACQUIRE_TIMEOUT_MS);
        while (true) {
            Connection pooled = idle.pollFirst();
            if (pooled != null) {
                if (isHealthy(pooled)) {
                    return wrap(pooled);
                }
                destroyQuietly(pooled);
                continue;
            }
            int current = totalCreated.get();
            if (current < config.dbPoolSize()) {
                if (totalCreated.compareAndSet(current, current + 1)) {
                    try {
                        Connection physical = createPhysicalConnection();
                        return wrap(physical);
                    } catch (SQLException e) {
                        totalCreated.decrementAndGet();
                        throw e;
                    }
                }
                continue;
            }
            long remainingMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime());
            if (remainingMs <= 0) {
                throw new SQLException("Timed out waiting for a database connection from pool.");
            }
            try {
                pooled = idle.pollFirst(Math.min(remainingMs, 500L), TimeUnit.MILLISECONDS);
                if (pooled != null) {
                    if (isHealthy(pooled)) {
                        return wrap(pooled);
                    }
                    destroyQuietly(pooled);
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new SQLException("Interrupted while waiting for database connection.", e);
            }
        }
    }

    private Connection createPhysicalConnection() throws SQLException {
        DriverManager.setLoginTimeout(5);
        Connection connection = DriverManager.getConnection(
            config.jdbcUrl(),
            config.databaseUser(),
            config.databasePassword()
        );
        try {
            try (PreparedStatement statement =
                    connection.prepareStatement("SELECT DATABASE()");
                 ResultSet result = statement.executeQuery()) {
                if (!result.next()
                        || !config.databaseName().equals(result.getString(1))) {
                    throw new SQLException("Connected to an unexpected database.");
                }
            }
            if ("production".equals(config.environment())) {
                verifySecureTransport(connection);
            }
            connection.setAutoCommit(true);
            return connection;
        } catch (SQLException e) {
            try {
                connection.close();
            } catch (SQLException suppressed) {
                e.addSuppressed(suppressed);
            }
            throw e;
        }
    }

    private static void verifySecureTransport(Connection connection) throws SQLException {
        try (Statement statement = connection.createStatement();
             ResultSet result = statement.executeQuery("SHOW SESSION STATUS LIKE 'Ssl_cipher'")) {
            if (!result.next() || result.getString(2) == null
                    || result.getString(2).isBlank()) {
                throw new SQLException("Secure MariaDB transport is unavailable.");
            }
        }
    }

    private boolean isHealthy(Connection connection) {
        try {
            return !connection.isClosed() && connection.isValid(VALIDATION_TIMEOUT_SEC);
        } catch (SQLException e) {
            return false;
        }
    }

    private void release(Connection physical) {
        if (closed) {
            destroyQuietly(physical);
            return;
        }
        try {
            if (!physical.getAutoCommit()) {
                try {
                    physical.rollback();
                } catch (SQLException ignored) {}
                physical.setAutoCommit(true);
            }
            if (physical.isClosed() || !idle.offerFirst(physical)) {
                destroyQuietly(physical);
            }
        } catch (SQLException e) {
            destroyQuietly(physical);
        }
    }

    private void destroyQuietly(Connection physical) {
        totalCreated.decrementAndGet();
        try {
            physical.close();
        } catch (SQLException ignored) {}
    }

    private Connection wrap(Connection physical) {
        final boolean[] returned = {false};
        return (Connection) Proxy.newProxyInstance(
            Connection.class.getClassLoader(),
            new Class<?>[]{Connection.class},
            (proxy, method, args) -> {
                String name = method.getName();
                if ("close".equals(name)) {
                    if (!returned[0]) {
                        returned[0] = true;
                        release(physical);
                    }
                    return null;
                }
                if ("isClosed".equals(name)) {
                    return returned[0] || physical.isClosed();
                }
                if (returned[0]) {
                    throw new SQLException("Connection handle already closed.");
                }
                try {
                    return method.invoke(physical, args);
                } catch (InvocationTargetException e) {
                    throw e.getCause();
                }
            }
        );
    }

    void closeAll() {
        closed = true;
        Connection c;
        while ((c = idle.poll()) != null) {
            destroyQuietly(c);
        }
    }
}
