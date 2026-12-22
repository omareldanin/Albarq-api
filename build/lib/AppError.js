"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SESSION_ENDED = exports.AppError = void 0;
class AppError extends Error {
    statusCode;
    status;
    isOperational;
    code;
    /** Extra data the client needs to handle this error (sent with the message). */
    details;
    message;
    constructor(message, statusCode, code, details) {
        super();
        this.statusCode = statusCode;
        this.status = `${statusCode}`.startsWith("4") ? "fail" : "error";
        this.isOperational = true;
        this.message = message;
        if (code)
            this.code = code;
        if (details !== undefined)
            this.details = details;
        Error.captureStackTrace(this, this.constructor);
    }
}
exports.AppError = AppError;
/** Sent with 401 when the login is missing, invalid, expired or ended. */
exports.SESSION_ENDED = "SESSION_ENDED";
//# sourceMappingURL=AppError.js.map