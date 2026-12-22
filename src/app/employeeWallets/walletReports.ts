import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import type {loggedInUserType} from "../../types/user";
import type {TransactionCreateType} from "../transactions/transactions.dto";
import {TransactionsRepository} from "../transactions/transaction.repository";
import {AllreportReform, AllreportSelect} from "../reports/reports.responses";
import {
  type WalletSettlement,
  generateReportReceiptPDF,
} from "../reports/helpers/generateReportReceipt";

/**
 * Reports paid out from / received into an employee's wallet (القاصة).
 *
 * Creating a report records one money movement linked to it. Without a wallet that movement
 * goes to the treasury, as before. With a wallet it goes to the wallet instead, "pending"
 * (قيد التجهيز), until the wallet's owner pays it out or receives it. It never goes to both,
 * so the money isn't counted twice (the wallet itself was funded from the treasury).
 *
 * Direction comes from the movement: WITHDRAW = صرف (client, incoming branch, company,
 * employee commission), DEPOSIT = استلام (delivery agent, outgoing branch).
 */

const transactionsRepository = new TransactionsRepository();

/**
 * Only wallets of the branch of the employee creating the report. A company manager's reports go
 * through the main treasury, so they choose among the main branch's wallets (their own branch
 * when the company has no main repository). Company managers often have no branch of their own,
 * which used to leave them with no wallet to choose.
 */
const walletChoiceScope = async (user: loggedInUserType) => {
  if (
    !user.companyID ||
    ["ADMIN", "ADMIN_ASSISTANT", "CLIENT", "CLIENT_ASSISTANT"].includes(
      user.role,
    )
  ) {
    throw new AppError("ليس مصرح لك باختيار قاصة", 403);
  }
  let branchId = user.branchId ?? null;
  if (user.role === "COMPANY_MANAGER") {
    const mainRepository = await prisma.repository.findFirst({
      where: {companyId: user.companyID, mainRepository: true},
      select: {branchId: true},
    });
    branchId = mainRepository?.branchId ?? branchId;
  }
  if (!branchId) throw new AppError("ليس مصرح لك باختيار قاصة", 403);
  return {
    companyId: user.companyID,
    branchId,
    // Only wallets with an owner can be paid out from.
    employee: {is: {deleted: false}},
  };
};

/** Wallets the user may choose when creating a report (no balances: those stay private). */
export const listSelectableWallets = async (user: loggedInUserType) => {
  console.log(await walletChoiceScope(user));

  const wallets = await prisma.employeeWallet.findMany({
    where: await walletChoiceScope(user),
    orderBy: {id: "desc"},
    select: {
      id: true,
      employee: {select: {user: {select: {name: true}}}},
    },
  });
  return wallets.map((wallet) => ({
    id: wallet.id,
    employeeName: wallet.employee?.user.name ?? "",
  }));
};

/** Checks the (optional) wallet chosen for a new report, before the report is created. */
export const resolveReportWallet = async (
  user: loggedInUserType,
  walletID?: number | null,
) => {
  if (!walletID) return null;
  const wallet = await prisma.employeeWallet.findFirst({
    where: {id: walletID, ...(await walletChoiceScope(user))},
    select: {id: true, companyId: true, branchId: true, employeeId: true},
  });
  if (!wallet)
    throw new AppError("القاصة المختارة غير موجودة أو غير متاحة لك", 400);
  return wallet;
};

export type ReportWallet = NonNullable<
  Awaited<ReturnType<typeof resolveReportWallet>>
>;

/**
 * Records a new report's money movement: in the treasury (no wallet), or pending in the
 * chosen wallet, raising its "قيد التجهيز" balance.
 */
export const recordReportMovement = async (
  wallet: ReportWallet | null,
  args: {companyID: number; createdByID: number; data: TransactionCreateType},
) => {
  if (!wallet) return transactionsRepository.createTransaction(args);

  const {
    employeeID: _employee,
    reportID,
    branchID: _branch,
    approved: _approved,
    ...amounts
  } = args.data;
  return prisma.$transaction(async (tx) => {
    const movement = await tx.transaction.create({
      data: {
        ...amounts,
        companyId: args.companyID,
        createdById: args.createdByID,
        reportId: reportID,
        // The money moves through this wallet's cash box.
        branchId: wallet.branchId,
        employeeId: wallet.employeeId,
        employeeWalletId: wallet.id,
        forWallets: true,
        approved: false,
        approvedforMain: false,
      },
      select: {id: true},
    });
    await tx.employeeWallet.update({
      where: {id: wallet.id},
      data: {pending: {increment: amounts.paidAmount ?? 0}},
    });
    return movement;
  });
};

/** Receipt of a report transferred to a wallet, with the wallet's settlement on it. */
export const walletReportReceiptPDF = async (
  reportId: number,
  settlement: WalletSettlement,
) => {
  const report = await prisma.report.findFirst({
    where: {id: reportId, deleted: false},
    select: AllreportSelect,
  });
  if (!report) throw new AppError("الكشف المطلوب غير موجود", 404);
  return generateReportReceiptPDF(AllreportReform(report)!, settlement);
};
