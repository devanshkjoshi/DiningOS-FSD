package diningos;

final class POSException {
    private POSException() {}

    static final class BadRequest extends IllegalArgumentException {
        BadRequest(String message) {
            super(message);
        }
    }

    static final class SemanticValidation extends IllegalArgumentException {
        SemanticValidation(String message) {
            super(message);
        }
    }

    static final class NotFound extends RuntimeException {
        NotFound(String message) {
            super(message);
        }
    }

    static final class Conflict extends RuntimeException {
        Conflict(String message) {
            super(message);
        }
    }

    static final class PaymentRequired extends RuntimeException {
        final int status;

        PaymentRequired(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    static final class ServiceUnavailable extends RuntimeException {
        final String code;

        ServiceUnavailable(String code, String message) {
            super(message);
            this.code = code;
        }
    }
}
