export class BadRequestError extends Error {
    constructor(message) {
        super(message);
        this.name = "BadRequest";
        this.status = 400;
        this.code = "INVALID_REQUEST";
    }
}

export class SemanticValidationError extends Error {
    constructor(message) {
        super(message);
        this.name = "SemanticValidation";
        this.status = 422;
        this.code = "SEMANTIC_VALIDATION";
    }
}

export class NotFoundError extends Error {
    constructor(message) {
        super(message);
        this.name = "NotFound";
        this.status = 404;
        this.code = "NOT_FOUND";
    }
}

export class ConflictError extends Error {
    constructor(message) {
        super(message);
        this.name = "Conflict";
        this.status = 409;
        this.code = "CONFLICT";
    }
}

export class PaymentRequiredError extends Error {
    constructor(status, message) {
        super(message);
        this.name = "PaymentRequired";
        this.status = status;
        this.code = "PAYMENT_REQUIRED";
    }
}

export class ServiceUnavailableError extends Error {
    constructor(code, message) {
        super(message);
        this.name = "ServiceUnavailable";
        this.status = 503;
        this.code = code;
    }
}

export class SecurityError extends Error {
    constructor(message) {
        super(message);
        this.name = "SecurityException";
        this.status = 403;
        this.code = "FORBIDDEN";
    }
}

export class AuthorizationError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = "AuthorizationException";
        this.status = status;
        this.code = code;
    }
}

export class RequestTooLargeError extends Error {
    constructor(message = "Request body too large.") {
        super(message);
        this.name = "RequestTooLarge";
        this.status = 413;
        this.code = "REQUEST_TOO_LARGE";
    }
}

export class UnsupportedMediaTypeError extends Error {
    constructor() {
        super("Content-Type must be application/json.");
        this.name = "UnsupportedMediaType";
        this.status = 415;
        this.code = "UNSUPPORTED_MEDIA_TYPE";
    }
}
