export class AppError extends Error {
    statusCode: number;
    status: string;
    isOperational: boolean;
    code!: string;
    override message: string;

    constructor(message: string, statusCode: number, code?: string) {
        super();

        this.statusCode = statusCode;
        this.status = `${statusCode}`.startsWith("4") ? "fail" : "error";
        this.isOperational = true;
        this.message = message;
        if (code) this.code = code;

        Error.captureStackTrace(this, this.constructor);
    }
}

/** Sent with 401 when the login is missing, invalid, expired or ended. */
export const SESSION_ENDED = "SESSION_ENDED";
