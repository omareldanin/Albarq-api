import type {NextFunction, Request, Response} from "express";
import {AppError} from "../lib/AppError";
import {lookupClientApiKey} from "../lib/clientApiKeyCache";
import type {loggedInUserType} from "../types/user";

export const isApiClient = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  // Express 4 doesn't catch errors of async middlewares: without this, a database error here
  // became an unhandled rejection and the process shut down (server.ts).
  try {
    const apiKey = req.header("x-api-key");
    const authToken = req.headers.authorization?.replace("Api-Key ", "");

    if (apiKey && authToken && apiKey !== authToken) {
      return next(new AppError("Conflicting credentials", 401));
    }

    const secret = apiKey ?? authToken;

    if (!secret) {
      return res.status(401).json({
        success: false,
        message: "Invalid authentication token",
      });
    }

    const client = await lookupClientApiKey(secret);

    // Wrong or revoked key: same answer as before (isAutherized refused it with 403).
    if (!client) {
      return next(new AppError("ليس مصرح لك القيام بهذا الفعل", 403));
    }

    res.locals.user = {
      id: client.user.id,
      name: client.user.name,
      username: client.user.username,
      role: client.role,
      permissions: [],
      companyID: client.companyId,
      companyName: client.company.name,
      mainCompany: true,
      clientId: client.user.id,
      branchId: client.branchId,
      parentBranchId: 0,
      mainRepository: true,
      showTreatury: false,
      repositoryId: 0,
    } as loggedInUserType;

    // GRANT ACCESS
    next();
  } catch (error) {
    next(error);
  }
};
