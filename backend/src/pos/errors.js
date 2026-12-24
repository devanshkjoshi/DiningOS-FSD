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

export class UnsupportedMediaTypeError extends Error {
    constructor() {
        super("Content-Type must be application/json.");
        this.name = "UnsupportedMediaType";
        this.status = 415;
        this.code = "UNSUPPORTED_MEDIA_TYPE";
    }
}
