import type {NextFunction, Request, Response} from "express";
import jwt from "jsonwebtoken";
import {env} from "../config";
import {AppError, SESSION_ENDED} from "../lib/AppError";
import {getSessionVersion} from "../lib/sessions";
import type {loggedInUserType} from "../types/user";
// import {prisma} from "../database/db";

/**
 * What an API-only partner account may call with its login token: signing in/out and
 * its own integration settings. Everything else in the dashboard API is refused.
 */
const API_ONLY_ALLOWED = /^\/api\/v1\/(auth|companies\/me)(\/|$)/;

export const isLoggedIn = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  try {
    let token: string;
    // IS USER LOGGED IN

    if (req.headers.authorization?.startsWith("Bearer")) {
      token = req.headers.authorization.split(" ")[1];
    } else if (req.cookies.jwt) {
      token = req.cookies.jwt;
    } else {
      return next(new AppError("الرجاء تسجيل الدخول", 401, SESSION_ENDED));
    }

    // IS TOKEN VALID
    const {
      id,
      name,
      username,
      role,
      permissions,
      companyID,
      companyName,
      mainCompany,
      clientId,
      branchId,
      mainRepository,
      repositoryId,
      parentBranchId,
      showTreatury,
      apiOnly,
      sv,
    } = jwt.verify(
      token,
      env.ACCESS_TOKEN_SECRET as string,
    ) as loggedInUserType;

    // STILL A VALID LOGIN: the user exists and was not signed out everywhere
    // (deleted, or password / phone / username changed) since the token was
    // issued. Tokens from before session versions carry none: version 0.
    let currentVersion: number | null;
    try {
      currentVersion = await getSessionVersion(id);
    } catch {
      // A database hiccup must not look like a logout (clients sign out on
      // SESSION_ENDED): fail this request only.
      return next(new AppError("حدث خطأ ما، حاول مرة أخرى", 503));
    }
    if (currentVersion === null || (sv ?? 0) !== currentVersion) {
      return next(
        new AppError(
          "انتهت جلستك، الرجاء تسجيل الدخول مرة أخرى",
          401,
          SESSION_ENDED,
        ),
      );
    }

    // TODO: Check if user still exists
    // const user = await prisma.user.findUnique({
    //   where: {
    //     id: id,
    //   },
    //   select: {
    //     employee: {
    //       select: {
    //         deleted: true,
    //       },
    //     },
    //   },
    // });

    // if (!user || user.employee?.deleted) {
    //   return next(new AppError("الرجاء تسجيل الدخول", 401));
    // }
    // TODO: Check if user changed password after the token was issued

    // req.user = { id, email, subdomain, role };
    res.locals.user = {
      id,
      name,
      username,
      role,
      permissions,
      companyID,
      companyName,
      mainCompany,
      clientId,
      branchId,
      mainRepository,
      repositoryId,
      parentBranchId,
      showTreatury,
      apiOnly,
    } as loggedInUserType;

    if (apiOnly && !API_ONLY_ALLOWED.test(req.originalUrl.split("?")[0])) {
      return next(
        new AppError("هذا الحساب مخصص للربط عبر API فقط", 403),
      );
    }

    // GRANT ACCESS
    return next();
  } catch (err) {
    return next(new AppError("الرجاء تسجيل الدخول", 401, SESSION_ENDED));
  }
};
