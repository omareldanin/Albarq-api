import {ClientRole, EmployeeRole, Permission} from "@prisma/client";
import {type NextFunction, type Request, type Response, Router} from "express";
import {AppError} from "../../lib/AppError";
import {isAutherized} from "../../middlewares/isAutherized";
import {isLoggedIn} from "../../middlewares/isLoggedIn";
import type {loggedInUserType} from "../../types/user";
import {ClientReceiptController} from "./clientReceipts.controller";

const router = Router();
const clientReceiptController = new ClientReceiptController();

/** Albarq: its employees need the CREATE_RECEIPTS permission (the company manager always can). */
export const RECEIPTS_PERMISSION_COMPANY_ID = 16;

const canCreateReceiptsByRole = isAutherized([
  EmployeeRole.COMPANY_MANAGER,
  EmployeeRole.BRANCH_MANAGER,
  EmployeeRole.DATA_ENTRY,
  EmployeeRole.ACCOUNTANT,
  ClientRole.CLIENT,
  EmployeeRole.CLIENT_ASSISTANT,
]);

const canCreateReceipts = (req: Request, res: Response, next: NextFunction) => {
  const user = res.locals.user as loggedInUserType;
  // Clients and their assistants keep access in every company.
  const isClientSide =
    user.role === ClientRole.CLIENT || user.role === EmployeeRole.CLIENT_ASSISTANT;

  if (!isClientSide && Number(user.companyID) === RECEIPTS_PERMISSION_COMPANY_ID) {
    if (
      user.role === EmployeeRole.COMPANY_MANAGER ||
      user.permissions?.includes(Permission.CREATE_RECEIPTS)
    ) {
      return next();
    }
    return next(new AppError("ليس مصرح لك القيام بهذا الفعل", 403));
  }

  return canCreateReceiptsByRole(req, res, next);
};

router
  .route("/generate-receipts")
  .post(isLoggedIn, canCreateReceipts, clientReceiptController.createReceipts);
export default router;
