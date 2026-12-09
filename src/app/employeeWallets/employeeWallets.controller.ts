import {catchAsync} from "../../lib/catchAsync";
import type {loggedInUserType} from "../../types/user";
import {
  EmployeeWalletCreateSchema,
  EmployeeWalletListSchema,
  EmployeeWalletParamsSchema,
  EmployeeWalletResetSchema,
  EmployeeWalletTopUpSchema,
  EmployeeWalletTargetsSchema,
  EmployeeWalletTransactionCreateSchema,
  EmployeeWalletTransactionsExportSchema,
  EmployeeWalletTransactionsSchema,
  EmployeeWalletUpdateSchema,
  BranchLoanParamsSchema,
  BranchLoansTreasuryListSchema,
  WalletBranchLoanCreateSchema,
  WalletBranchLoanParamsSchema,
  WalletBranchLoansListSchema,
  WalletBranchParamsSchema,
  WalletClientLoanCreateSchema,
  WalletClientLoanParamsSchema,
  WalletClientLoansListSchema,
  WalletClientParamsSchema,
  WalletClientSearchSchema,
  WalletReportParamsSchema,
  WalletReportsListSchema,
} from "./employeeWallets.dto";
import {WalletBranchLoansRepository} from "./walletBranchLoans";
import {WalletClientLoansRepository} from "./walletClientLoans";
import {listSelectableWallets, walletReportReceiptPDF} from "./walletReports";
import type {Response} from "express";
import {EmployeeWalletsRepository} from "./employeeWallets.repository";

import {generateWalletTransactionsPDF} from "./employeeWallets.pdf";

const repository = new EmployeeWalletsRepository();
const clientLoans = new WalletClientLoansRepository();
const branchLoans = new WalletBranchLoansRepository();

const sendReceipt = (
  res: Response,
  pdf: Buffer | Uint8Array,
  reportId: number,
) => {
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `inline; filename="report-${reportId}-receipt.pdf"`,
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
};

export class EmployeeWalletsController {
  // ---- Treasury page: all wallets' payouts to / receipts from branches ----
  getTreasuryBranchLoans = catchAsync(async (req, res) => {
    const filters = BranchLoansTreasuryListSchema.parse(req.query);
    const result = await branchLoans.listForTreasury(
      res.locals.user as loggedInUserType,
      filters,
    );
    res.status(200).json({status: "success", ...result});
  });

  getTreasuryLoanBranches = catchAsync(async (req, res) => {
    const {search} = WalletClientSearchSchema.parse(req.query);
    const data = await branchLoans.treasuryBranches(
      res.locals.user as loggedInUserType,
      search,
    );
    res.status(200).json({status: "success", data});
  });

  createTreasuryBranchLoan = catchAsync(async (req, res) => {
    const data = WalletBranchLoanCreateSchema.parse(req.body);
    const entry = await branchLoans.createForTreasury(
      res.locals.user as loggedInUserType,
      data,
    );
    res.status(201).json({status: "success", data: entry});
  });

  cancelTreasuryBranchLoan = catchAsync(async (req, res) => {
    const {entryID} = BranchLoanParamsSchema.parse(req.params);
    await branchLoans.cancelForTreasury(
      res.locals.user as loggedInUserType,
      entryID,
    );
    res.status(200).json({status: "success"});
  });

  getTreasuryBranchLoanReceipt = catchAsync(async (req, res) => {
    const {entryID} = BranchLoanParamsSchema.parse(req.params);
    const pdf = await branchLoans.receiptForTreasury(
      res.locals.user as loggedInUserType,
      entryID,
    );
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="branch-entry-${entryID}-receipt.pdf"`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
  });

  // ---- Payouts to / receipts from branches through a wallet ----
  searchOwnWalletBranches = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const filters = WalletClientSearchSchema.parse(req.query);
    const result = await branchLoans.searchBranches(
      res.locals.user as loggedInUserType,
      walletID,
      filters,
    );
    res.status(200).json({status: "success", ...result});
  });

  getOwnWalletBranchBalance = catchAsync(async (req, res) => {
    const {walletID, branchID} = WalletBranchParamsSchema.parse(req.params);
    const data = await branchLoans.branchBalance(
      res.locals.user as loggedInUserType,
      walletID,
      branchID,
    );
    res.status(200).json({status: "success", data});
  });

  createOwnBranchLoan = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const data = WalletBranchLoanCreateSchema.parse(req.body);
    const result = await branchLoans.create(
      res.locals.user as loggedInUserType,
      walletID,
      data,
    );
    res.status(201).json({status: "success", data: result});
  });

  cancelOwnBranchLoan = catchAsync(async (req, res) => {
    const {walletID, entryID} = WalletBranchLoanParamsSchema.parse(req.params);
    const result = await branchLoans.cancel(
      res.locals.user as loggedInUserType,
      walletID,
      entryID,
    );
    res.status(200).json({status: "success", data: result});
  });

  private listBranchLoans = (personal: boolean) =>
    catchAsync(async (req, res) => {
      const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
      const filters = WalletBranchLoansListSchema.parse(req.query);
      const result = await branchLoans.list(
        res.locals.user as loggedInUserType,
        walletID,
        filters,
        personal,
      );
      res.status(200).json({status: "success", ...result});
    });
  getOwnBranchLoans = this.listBranchLoans(true);
  getBranchLoans = this.listBranchLoans(false);

  private branchLoanReceipt = (personal: boolean) =>
    catchAsync(async (req, res) => {
      const {walletID, entryID} = WalletBranchLoanParamsSchema.parse(
        req.params,
      );
      const pdf = await branchLoans.receiptPDF(
        res.locals.user as loggedInUserType,
        walletID,
        entryID,
        personal,
      );
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="branch-entry-${entryID}-receipt.pdf"`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    });
  getOwnBranchLoanReceipt = this.branchLoanReceipt(true);
  getBranchLoanReceipt = this.branchLoanReceipt(false);

  // ---- Client loans / amounts received through a wallet ----
  searchOwnWalletClients = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const filters = WalletClientSearchSchema.parse(req.query);
    const result = await clientLoans.searchClients(
      res.locals.user as loggedInUserType,
      walletID,
      filters,
    );
    res.status(200).json({status: "success", ...result});
  });

  getOwnWalletClientBalance = catchAsync(async (req, res) => {
    const {walletID, clientID} = WalletClientParamsSchema.parse(req.params);
    const data = await clientLoans.clientBalance(
      res.locals.user as loggedInUserType,
      walletID,
      clientID,
    );
    res.status(200).json({status: "success", data});
  });

  createOwnClientLoan = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const data = WalletClientLoanCreateSchema.parse(req.body);
    const result = await clientLoans.create(
      res.locals.user as loggedInUserType,
      walletID,
      data,
    );
    res.status(201).json({status: "success", data: result});
  });

  cancelOwnClientLoan = catchAsync(async (req, res) => {
    const {walletID, loanID} = WalletClientLoanParamsSchema.parse(req.params);
    const result = await clientLoans.cancel(
      res.locals.user as loggedInUserType,
      walletID,
      loanID,
    );
    res.status(200).json({status: "success", data: result});
  });

  private listClientLoans = (personal: boolean) =>
    catchAsync(async (req, res) => {
      const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
      const filters = WalletClientLoansListSchema.parse(req.query);
      const result = await clientLoans.list(
        res.locals.user as loggedInUserType,
        walletID,
        filters,
        personal,
      );
      res.status(200).json({status: "success", ...result});
    });
  getOwnClientLoans = this.listClientLoans(true);
  getClientLoans = this.listClientLoans(false);

  private clientLoanReceipt = (personal: boolean) =>
    catchAsync(async (req, res) => {
      const {walletID, loanID} = WalletClientLoanParamsSchema.parse(req.params);
      const pdf = await clientLoans.receiptPDF(
        res.locals.user as loggedInUserType,
        walletID,
        loanID,
        personal,
      );
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `inline; filename="client-loan-${loanID}-receipt.pdf"`,
      );
      res.setHeader("Cache-Control", "private, no-store");
      res.send(Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf));
    });
  getOwnClientLoanReceipt = this.clientLoanReceipt(true);
  getClientLoanReceipt = this.clientLoanReceipt(false);

  // ---- Reports transferred to wallets ----
  getSelectableWallets = catchAsync(async (_req, res) => {
    const data = await listSelectableWallets(
      res.locals.user as loggedInUserType,
    );
    res.status(200).json({status: "success", data});
  });

  private listReports = (personal: boolean) =>
    catchAsync(async (req, res) => {
      const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
      const filters = WalletReportsListSchema.parse(req.query);
      const result = await repository.listReportMovements(
        res.locals.user as loggedInUserType,
        walletID,
        filters,
        personal,
      );
      res.status(200).json({status: "success", ...result});
    });
  getOwnReports = this.listReports(true);
  getReports = this.listReports(false);

  cancelOwnTransaction = catchAsync(async (req, res) => {
    const {walletID, transactionID} = WalletReportParamsSchema.parse(req.params);
    const data = await repository.cancelOwnTransaction(
      res.locals.user as loggedInUserType,
      walletID,
      transactionID,
    );
    res.status(200).json({status: "success", data});
  });

  settleOwnReport = catchAsync(async (req, res) => {
    const {walletID, transactionID} = WalletReportParamsSchema.parse(
      req.params,
    );
    const data = await repository.settleReportMovement(
      res.locals.user as loggedInUserType,
      walletID,
      transactionID,
    );
    res.status(200).json({status: "success", data});
  });

  private reportReceipt = (personal: boolean) =>
    catchAsync(async (req, res) => {
      const {walletID, transactionID} = WalletReportParamsSchema.parse(
        req.params,
      );
      const {reportId, settlement} = await repository.getReportMovement(
        res.locals.user as loggedInUserType,
        walletID,
        transactionID,
        personal,
      );
      sendReceipt(
        res,
        await walletReportReceiptPDF(reportId, settlement),
        reportId,
      );
    });
  getOwnReportReceipt = this.reportReceipt(true);
  getReportReceipt = this.reportReceipt(false);

  topUpWallet = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const data = EmployeeWalletTopUpSchema.parse(req.body);
    const result = await repository.topUpWallet(
      res.locals.user as loggedInUserType,
      walletID,
      data,
    );
    res.status(200).json({status: "success", data: result});
  });

  resetWallet = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const data = EmployeeWalletResetSchema.parse(req.body ?? {});
    const result = await repository.resetWallet(
      res.locals.user as loggedInUserType,
      walletID,
      data,
    );
    res.status(200).json({status: "success", data: result});
  });

  getOwnWallets = catchAsync(async (_req, res) => {
    const wallets = await repository.getOwnWallets(
      res.locals.user as loggedInUserType,
    );
    res.status(200).json({status: "success", data: wallets});
  });

  getOwnWalletFilters = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const data = await repository.getOwnWalletFilters(
      res.locals.user as loggedInUserType,
      walletID,
    );
    res.status(200).json({status: "success", data});
  });

  getOwnWalletTargets = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const filters = EmployeeWalletTargetsSchema.parse(req.query);
    const result = await repository.getOwnWalletTargets(
      res.locals.user as loggedInUserType,
      walletID,
      filters,
    );
    res.status(200).json({status: "success", ...result});
  });

  createOwnTransaction = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const data = EmployeeWalletTransactionCreateSchema.parse(req.body);
    // «إلى عميل» is a loan (سلفة) and «من عميل» an amount received from the client:
    // they change the balance and count in the client's next delivered report.
    // «إلى فرع» / «من فرع» likewise: a payout to / receipt from the branch.
    if (
      (data.type === "TO_BRANCH" || data.type === "FROM_BRANCH") &&
      data.targetBranchId
    ) {
      const result = await branchLoans.create(
        res.locals.user as loggedInUserType,
        walletID,
        {
          kind: data.type,
          branchID: data.targetBranchId,
          amount: data.paidAmount,
          note: data.for,
        },
      );
      res.status(201).json({status: "success", data: result});
      return;
    }
    if (
      (data.type === "TO_CLIENT" || data.type === "FROM_CLIENT") &&
      data.targetClientId
    ) {
      const result = await clientLoans.create(
        res.locals.user as loggedInUserType,
        walletID,
        {
          kind: data.type === "TO_CLIENT" ? "LOAN" : "CREDIT",
          clientID: data.targetClientId,
          amount: data.paidAmount,
          note: data.for,
        },
      );
      res.status(201).json({status: "success", data: result});
      return;
    }
    const transaction = await repository.createOwnTransaction(
      res.locals.user as loggedInUserType,
      walletID,
      data,
    );
    res.status(201).json({status: "success", data: transaction});
  });

  getOwnTransactions = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const filters = EmployeeWalletTransactionsSchema.parse(req.query);
    const result = await repository.getTransactions(
      res.locals.user as loggedInUserType,
      walletID,
      filters,
      true,
    );
    res.status(200).json({status: "success", ...result});
  });

  exportOwnTransactionsPDF = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const filters = EmployeeWalletTransactionsExportSchema.parse(req.query);
    const report = await repository.getTransactionsExport(
      res.locals.user as loggedInUserType,
      walletID,
      filters,
      true,
    );
    const pdf = await generateWalletTransactionsPDF(report, filters);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="wallet-${walletID}-transactions.pdf"`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.status(200).send(Buffer.from(pdf));
  });

  createWallet = catchAsync(async (req, res) => {
    const data = EmployeeWalletCreateSchema.parse(req.body);
    const wallet = await repository.createWallet(
      res.locals.user as loggedInUserType,
      data,
    );
    res.status(201).json({status: "success", data: wallet});
  });

  getWallets = catchAsync(async (req, res) => {
    const filters = EmployeeWalletListSchema.parse(req.query);
    const result = await repository.getWallets(
      res.locals.user as loggedInUserType,
      filters,
    );
    res.status(200).json({status: "success", ...result});
  });

  getWallet = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const wallet = await repository.getWallet(
      res.locals.user as loggedInUserType,
      walletID,
    );
    res.status(200).json({status: "success", data: wallet});
  });

  updateWallet = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const data = EmployeeWalletUpdateSchema.parse(req.body);
    const wallet = await repository.updateWallet(
      res.locals.user as loggedInUserType,
      walletID,
      data,
    );
    res.status(200).json({status: "success", data: wallet});
  });

  deleteWallet = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    await repository.deleteWallet(
      res.locals.user as loggedInUserType,
      walletID,
    );
    res.status(204).send();
  });

  exportTransactionsPDF = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const filters = EmployeeWalletTransactionsExportSchema.parse(req.query);
    const report = await repository.getTransactionsExport(
      res.locals.user as loggedInUserType,
      walletID,
      filters,
    );
    const pdf = await generateWalletTransactionsPDF(report, filters);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="wallet-${walletID}-transactions.pdf"`,
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.status(200).send(Buffer.from(pdf));
  });

  getTransactions = catchAsync(async (req, res) => {
    const {walletID} = EmployeeWalletParamsSchema.parse(req.params);
    const filters = EmployeeWalletTransactionsSchema.parse(req.query);
    const result = await repository.getTransactions(
      res.locals.user as loggedInUserType,
      walletID,
      filters,
    );
    res.status(200).json({status: "success", ...result});
  });
}
