package diningos;

import com.sun.net.httpserver.HttpExchange;
import java.util.Objects;
import java.util.Set;

final class Authorization {
    private Authorization() {}

    static AuthService.UserSession requireSession(HttpExchange exchange) throws Exception {
        AuthService.UserSession user =
            AuthService.authenticate(AuthService.cookieToken(exchange));
        if (user == null) {
            throw new AuthorizationException(
                401,
                "AUTHENTICATION_REQUIRED",
                "Authentication required"
            );
        }
        return user;
    }

    static AuthService.UserSession requireBusinessAccess(
        HttpExchange exchange,
        String requiredRole,
        String requiredPermission,
        boolean requireRestaurant
    ) throws Exception {
        return requireAccess(
            exchange,
            requiredRole == null ? null : Set.of(requiredRole),
            requiredPermission,
            requireRestaurant
        );
    }

    static AuthService.UserSession requireAccess(
        HttpExchange exchange,
        Set<String> allowedRoles,
        String requiredPermission,
        boolean requireRestaurant
    ) throws Exception {
        AuthService.UserSession user = requireSession(exchange);
        if (user.mustChangePassword()) {
            throw new AuthorizationException(
                403,
                "PASSWORD_CHANGE_REQUIRED",
                "Password change required"
            );
        }
        if (allowedRoles != null && !allowedRoles.contains(user.role())) {
            throw new AuthorizationException(
                403,
                "ROLE_REQUIRED",
                "Required role access is not available"
            );
        }
        if (requireRestaurant && user.restaurantId() == null) {
            throw new AuthorizationException(
                403,
                "RESTAURANT_REQUIRED",
                "Restaurant access required"
            );
        }
        if (requiredPermission != null
                && !AuthService.hasPermission(user.id(), requiredPermission)) {
            throw new AuthorizationException(
                403,
                "PERMISSION_REQUIRED",
                "Required permission is not available"
            );
        }
        return user;
    }

    static long restaurantId(AuthService.UserSession user) {
        if (user.restaurantId() == null) {
            throw new AuthorizationException(
                403,
                "RESTAURANT_REQUIRED",
                "Restaurant access required"
            );
        }
        return user.restaurantId();
    }

    static long activeBranchId(AuthService.UserSession user) {
        Long branchId = scopedBranchId(user);
        if (branchId == null) {
            throw new AuthorizationException(
                403,
                "BRANCH_REQUIRED",
                "Active restaurant branch is required"
            );
        }
        return branchId;
    }

    static Long scopedBranchId(AuthService.UserSession user) {
        if (user.assignedBranchId() != null) {
            return user.assignedBranchId();
        }
        return user.activeBranchId();
    }

    static void ensureBranchAccess(AuthService.UserSession user, Long recordBranchId) {
        long allowed = activeBranchId(user);
        if (!Objects.equals(allowed, recordBranchId)) {
            throw new AuthorizationException(
                403,
                "BRANCH_FORBIDDEN",
                "Access to another branch's records is forbidden"
            );
        }
    }

    static boolean isAdmin(AuthService.UserSession user) {
        return Objects.equals("restaurant_admin", user.role())
            || Objects.equals("super_admin", user.role());
    }

    static final class AuthorizationException extends SecurityException {
        private static final long serialVersionUID = 1L;
        private final int status;
        private final String code;

        AuthorizationException(int status, String code, String message) {
            super(message);
            this.status = status;
            this.code = code;
        }

        int status() { return status; }
        String code() { return code; }
    }
}
