package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.sql.SQLException;
import java.util.logging.Level;
import java.util.logging.Logger;

final class AppLog {
    private static final Logger LOGGER = Logger.getLogger("diningos");

    private AppLog() {}

    static void info(String event, String details) {
        LOGGER.log(Level.INFO, "event={0} {1}", new Object[]{event, details});
    }

    static void error(HttpExchange exchange, String event, Throwable error) {
        String requestId = exchange == null
            ? "unavailable"
            : String.valueOf(exchange.getAttribute("requestId"));
        String method = exchange == null
            ? "unavailable"
            : exchange.getRequestMethod();
        String path = exchange == null
            ? "unavailable"
            : exchange.getRequestURI().getPath();
        String sqlState = error instanceof SQLException sql
            ? String.valueOf(sql.getSQLState())
            : "not-applicable";
        int vendorCode = error instanceof SQLException sql
            ? sql.getErrorCode()
            : 0;
        LOGGER.log(Level.WARNING,
            "event={0} requestId={1} method={2} path={3} errorType={4} sqlState={5} vendorCode={6}",
            new Object[]{
                event,
                requestId,
                method,
                path,
                error == null ? "unknown" : error.getClass().getSimpleName(),
                sqlState,
                vendorCode
            });
    }

    static void startupError(String event, Throwable error) {
        String sqlState = error instanceof SQLException sql
            ? String.valueOf(sql.getSQLState())
            : "not-applicable";
        int vendorCode = error instanceof SQLException sql
            ? sql.getErrorCode()
            : 0;
        LOGGER.log(Level.SEVERE,
            "event={0} errorType={1} sqlState={2} vendorCode={3}",
            new Object[]{
                event,
                error == null ? "unknown" : error.getClass().getSimpleName(),
                sqlState,
                vendorCode
            });
    }
}
