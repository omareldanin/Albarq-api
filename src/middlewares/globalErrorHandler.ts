import { Prisma } from "@prisma/client";
import type { NextFunction, Request, Response } from "express";
import type { ZodError } from "zod";
import { env } from "../config";
import { AppError, SESSION_ENDED } from "../lib/AppError";
import { Logger } from "../lib/logger";

const handlePrismaError = (err: Prisma.PrismaClientKnownRequestError) => {
    Logger.error(err.meta);

    const errMeta = err.meta;
    const errTarget = errMeta?.target;
    // const errCause = errMeta?.cause;

    switch (err.code) {
        case "P2024": {
            // No free database connection in time (pool exhausted): temporary, retry later.
            return new AppError("الخادم مشغول حالياً، حاول مرة أخرى بعد قليل", 503);
        }
        case "P2002": {
            // handling duplicate key errors

            if (errTarget && Array.isArray(errTarget)) {
                if (errTarget.includes("phone")) {
                    return new AppError("رقم الهاتف موجود مسبقاً", 400);
                }
                if (errTarget.includes("username")) {
                    return new AppError("رقم الهاتف موجود مسبقاً", 400);
                }
                const errTargetString = errTarget.join(", ");
                return new AppError(`القيمة في حقول (${errTargetString}) موجودة مسبقاً`, 400);
            }

            if (errTarget && typeof errTarget === "string") {
                if (errTarget === "phone") {
                    return new AppError("رقم الهاتف موجود مسبقاً", 400);
                }
                if (errTarget === "username") {
                    return new AppError("رقم الهاتف موجود مسبقاً", 400);
                }
                return new AppError(`القيمة في حقل (${errTarget}) موجودة مسبقاً`, 400);
            }

            return new AppError("تم إدخال قيمة موجودة مسبقاً", 400);
        }
        // case "P2025": {
        //     // handling foreign key constraint errors

        //     if (errCause && Array.isArray(errCause)) {
        //         const errCauseString = errCause.join(", ");
        //         return new AppError(`${errCauseString})`, 400);
        //     }

        //     if (errCause && typeof errCause === "string") {
        //         return new AppError(`${errCause})`, 400);
        //     }

        //     return new AppError(`حدث خطأ ما بقاعدة البيانات [رمز الخطأ: ${err.code}]`, 500);
        // }
        // case "P2014": {
        //     // handling invalid id errors

        //     if (errTarget && Array.isArray(errTarget)) {
        //         const errTargetString = errTarget.join(", ");
        //         return new AppError(`الرجاء التأكد من صحة القيمة المدخلة في حقول (${errTargetString})`, 400);
        //     }

        //     if (errTarget && typeof errTarget === "string") {
        //         return new AppError(`الرجاء التأكد من صحة القيمة المدخلة في حقل (${errTarget})`, 400);
        //     }

        //     return new AppError("الرجاء التأكد من صحة القيمة المدخلة", 400);
        // }
        // case "P2003": {
        //     // handling invalid data errors

        //     if (errTarget && Array.isArray(errTarget)) {
        //         const errTargetString = errTarget.join(", ");
        //         return new AppError(
        //             `الرجاء التأكد من صحة البيانات المدخلة في حقول (${errTargetString})`,
        //             400
        //         );
        //     }

        //     if (errTarget && typeof errTarget === "string") {
        //         return new AppError(`الرجاء التأكد من صحة البيانات المدخلة في حقل (${errTarget})`, 400);
        //     }

        //     return new AppError("الرجاء التأكد من صحة البيانات المدخلة", 400);
        // }
        default: {
            // handling all other errors

            return new AppError(`حدث خطأ ما بقاعدة البيانات [رمز الخطأ: ${err.code || "غير معروف"}]`, 500);
        }
    }
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const handleJWTError = (_err: Error) => {
    // const message = err.message;
    const message = "الرجاء تسجيل الدخول مرة أخرى";
    return new AppError(message, 401, SESSION_ENDED);
};

const handleZODError = (err: ZodError) => {
    // const message = `${err.issues[0].path[0]}: ${err.issues[0].message}`;
    const message = `الرجاء التأكد من صحة البيانات المدخلة في حقل (${err.issues[0].path[0]})`;
    return new AppError(message, 400);
};

const handleMulterError = (err: Error) => {
    if (err.message === "File too large") {
        return new AppError("حجم الملف اكبر من 5 ميجابايت", 400);
    }
    if (err.message === "Unexpected field") {
        return new AppError("حدث خطأ ما", 400);
    }
    if (err.message === "File too small") {
        return new AppError("حجم الملف صغير جداً", 400);
    }
    if (err.message === "Too many files") {
        return new AppError("عدد الملفات كبير جداً", 400);
    }
    if (err.message === "Unexpected file") {
        return new AppError("حدث خطأ ما", 400);
    }
    if (err.message === "Wrong file type") {
        return new AppError("نوع الملف غير مدعوم", 400);
    }

    return new AppError(err.message, 400);
};

const sendErrorDev = (err: AppError & Error, res: Response) => {
    res.status(err.statusCode).json({
        status: err.status,
        error: err,
        message: err.message,
        ...(err.code ? { code: err.code } : {}),
        ...(err.details !== undefined ? { details: err.details } : {}),
        stack: err.stack
    });
};

const sendErrorProd = (err: AppError, res: Response) => {
    // Operational, trusted error: send message to client
    if (err.isOperational) {
        res.status(err.statusCode).json({
            status: err.status,
            message: err.message,
            ...(err.code ? { code: err.code } : {}),
            ...(err.details !== undefined ? { details: err.details } : {})
        });

        // Programming or other unknown error: don't leak error details
    } else {
        // 1) Log error
        // console.error("ERROR 💥", err);

        // 2) Send generic message
        res.status(500).json({
            status: "error",
            message: "حدث خطأ ما!"
        });
    }
};

export default (
    err: AppError,
    req: Request,
    res: Response,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars, no-unused-vars
    _next: NextFunction
) => {
    // console.log(err.stack);
    // console.log(err);

    err.statusCode = err.statusCode || 500;
    err.status = err.status || "error";

    // The error as answered to the client (after mapping Zod, JWT, Prisma and Multer errors).
    let answered: AppError = err;

    if (env.NODE_ENV === "development") {
        sendErrorDev(err, res);
    } else if (env.NODE_ENV === "production") {
        let error = { ...err };
        // console.log(error);

        if (err.name === "JsonWebTokenError") {
            error = handleJWTError(err);
        }

        if (err.name === "ZodError") {
            error = handleZODError(err as unknown as ZodError);
        }

        if (
            err instanceof Prisma.PrismaClientKnownRequestError ||
            err instanceof Prisma.PrismaClientUnknownRequestError ||
            err instanceof Prisma.PrismaClientValidationError ||
            err instanceof Prisma.PrismaClientInitializationError ||
            err instanceof Prisma.PrismaClientRustPanicError
        ) {
            error = handlePrismaError(err);
        }

        if (err.name === "MulterError") {
            error = handleMulterError(err);
        }

        answered = error;
        sendErrorProd(error, res);
    }

    // Expected client errors (4xx: order not found, already added, invalid input, session
    // ended...) are answered with their message and not logged. Logging each one with its
    // stack filled the server disk (logs/error.log reached 23 GB). Server errors are still logged.
    const answeredStatus = answered.isOperational ? answered.statusCode : 500;
    if (answeredStatus < 500) return;

    // Which request failed, and for whom, so errors can be traced to an endpoint.
    const user = res.locals?.user as { id?: number } | undefined;
    Logger.error(`${req.method} ${req.originalUrl}${user?.id ? ` [user ${user.id}]` : ""} — ${err.message}`, {
        stack: err.stack
    });
};
