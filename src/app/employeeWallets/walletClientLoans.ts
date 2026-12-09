import fs from "node:fs/promises";
import path from "node:path";
import {Prisma} from "@prisma/client";
import Handlebars from "handlebars";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {generatePDF} from "../../lib/generatePDF";
import type {loggedInUserType} from "../../types/user";
import {ClientLoansRepository} from "../clientLoans/clientLoans.repository";
import type {
  WalletClientLoanCreateType,
  WalletClientLoansListType,
  WalletClientSearchType,
} from "./employeeWallets.dto";
import {EmployeeWalletsRepository} from "./employeeWallets.repository";
import {employeeWalletSelect} from "./employeeWallets.responses";

/**
 * Client loans and received amounts through an employee wallet (القاصة).
 *
 * LOAN (صرف سلفة): cash leaves the wallet to the client. Deducted from the client's next
 * delivered report, like treasury loans.
 * CREDIT (استلام مبلغ): cash from the client enters the wallet. Added to the client's next
 * delivered report (the company owes it back).
 *
 * Both happen at once (the owner is handing over or taking the cash), so the wallet balance
 * changes immediately. Only the wallet's owner records them, or cancels one that no report
 * counted yet; managers can see them and print the receipt.
 */

const walletsRepository = new EmployeeWalletsRepository();
const clientLoansRepository = new ClientLoansRepository();

const formatAmount = (value: number) =>
  new Intl.NumberFormat("en-US").format(value);
const dates = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Asia/Baghdad",
});

const walletLoanSelect = {
  id: true,
  kind: true,
  amount: true,
  note: true,
  createdAt: true,
  settledAt: true,
  reportId: true,
  client: {select: {id: true, user: {select: {name: true, phone: true}}}},
  createdBy: {select: {id: true, name: true}},
  transaction: {select: {id: true}},
} satisfies Prisma.ClientLoanSelect;

type WalletLoanRow = Prisma.ClientLoanGetPayload<{
  select: typeof walletLoanSelect;
}>;

const reformWalletLoan = (entry: WalletLoanRow) => ({
  id: entry.id,
  kind: entry.kind,
  amount: entry.amount,
  note: entry.note,
  createdAt: entry.createdAt,
  /** The delivered client report that counted it (deducted a loan / added a credit). */
  reportId: entry.reportId,
  settledAt: entry.settledAt,
  status: entry.reportId ? ("settled" as const) : ("open" as const),
  client: {
    id: entry.client.id,
    name: entry.client.user.name,
    phone: entry.client.user.phone,
  },
  createdBy: entry.createdBy,
  transactionId: entry.transaction.id,
});

/** The wallet's client loans/credits that were not cancelled. */
const walletLoanWhere = (walletID: number) =>
  ({
    deleted: false,
    transaction: {employeeWalletId: walletID, deleted: false},
  }) satisfies Prisma.ClientLoanWhereInput;

const rethrowConflict = (error: unknown): never => {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  ) {
    throw new AppError(
      "تم تغيير بيانات المحفظة، يرجى التحديث والمحاولة مرة أخرى",
      409,
    );
  }
  throw error;
};

export class WalletClientLoansRepository {
  /** Clients of the wallet's branch, searched by name or phone. */
  searchClients = async (
    user: loggedInUserType,
    walletID: number,
    filters: WalletClientSearchType,
  ) => {
    const wallet = await walletsRepository.getOwnWallet(user, walletID);
    const {search, page, size} = filters;
    const where: Prisma.ClientWhereInput = {
      companyId: wallet.companyId,
      branchId: wallet.branchId,
      deleted: false,
      ...(search && {
        user: {
          OR: [
            {name: {contains: search, mode: "insensitive"}},
            {phone: {contains: search}},
          ],
        },
      }),
    };
    const [clients, count] = await Promise.all([
      prisma.client.findMany({
        where,
        select: {id: true, user: {select: {name: true, phone: true}}},
        orderBy: {id: "asc"},
        skip: (page - 1) * size,
        take: size,
      }),
      prisma.client.count({where}),
    ]);
    return {
      data: clients.map((client) => ({
        id: client.id,
        name: client.user.name,
        phone: client.user.phone,
      })),
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
    };
  };

  /** The client's open loans and received amounts (what its next delivered report will count). */
  clientBalance = async (
    user: loggedInUserType,
    walletID: number,
    clientID: number,
  ) => {
    const wallet = await walletsRepository.getOwnWallet(user, walletID);
    const client = await prisma.client.findFirst({
      where: {
        id: clientID,
        companyId: wallet.companyId,
        branchId: wallet.branchId,
        deleted: false,
      },
      select: {id: true},
    });
    if (!client) throw new AppError("العميل غير موجود في فرع هذه القاصة", 404);
    const open = await clientLoansRepository.getOpenLoans(client.id);
    return {loansTotal: open.loansTotal, creditsTotal: open.creditsTotal};
  };

  /** صرف سلفة / استلام مبلغ: the movement, the client entry and the wallet balance, together. */
  create = async (
    user: loggedInUserType,
    walletID: number,
    data: WalletClientLoanCreateType,
  ) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await walletsRepository.getOwnWallet(
            user,
            walletID,
            async (where) =>
              tx.employeeWallet.findFirst({where, select: employeeWalletSelect}),
          );
          const client = await tx.client.findFirst({
            where: {
              id: data.clientID,
              companyId: wallet.companyId,
              branchId: wallet.branchId,
              deleted: false,
            },
            select: {id: true, user: {select: {name: true}}},
          });
          if (!client)
            throw new AppError("العميل غير موجود في فرع هذه القاصة", 404);

          const isLoan = data.kind === "LOAN";
          if (isLoan && wallet.total < data.amount) {
            throw new AppError(
              `الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي لصرف السلفة (${formatAmount(data.amount)}). اطلب شحن المحفظة أولاً`,
              400,
            );
          }
          const note = data.note ?? "";
          const movement = await tx.transaction.create({
            data: {
              type: isLoan ? "TO_CLIENT" : "FROM_CLIENT",
              for: `${isLoan ? "صرف سلفة للعميل" : "استلام مبلغ من العميل"} ${client.user.name}${note ? ` - ${note}` : ""}`,
              paidAmount: data.amount,
              totalPaidAmount: data.amount,
              targetClientId: client.id,
              employeeWalletId: wallet.id,
              companyId: wallet.companyId,
              branchId: wallet.branchId,
              employeeId: wallet.employeeId,
              createdById: user.id,
              // Done now: the cash changed hands. It stays out of the treasury (the wallet
              // itself was funded from it).
              forWallets: true,
              approved: true,
              approvedforMain: false,
            },
            select: {id: true},
          });
          const entry = await tx.clientLoan.create({
            data: {
              companyId: wallet.companyId,
              clientId: client.id,
              kind: data.kind,
              amount: data.amount,
              note,
              transactionId: movement.id,
              createdById: user.id,
            },
            select: walletLoanSelect,
          });
          const updated = await tx.employeeWallet.update({
            where: {id: wallet.id},
            data: isLoan
              ? {
                  total: {decrement: data.amount},
                  paid: {increment: data.amount},
                }
              : {total: {increment: data.amount}},
            select: employeeWalletSelect,
          });
          return {entry: reformWalletLoan(entry), wallet: updated};
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      return rethrowConflict(error);
    }
  };

  /**
   * Cancels an entry no report counted yet, reversing the wallet balance: a loan's amount
   * comes back to the wallet, a received amount goes back to the client.
   */
  cancel = async (user: loggedInUserType, walletID: number, loanID: number) => {
    try {
      return await prisma.$transaction(
        async (tx) => {
          const wallet = await walletsRepository.getOwnWallet(
            user,
            walletID,
            async (where) =>
              tx.employeeWallet.findFirst({where, select: employeeWalletSelect}),
          );
          const entry = await tx.clientLoan.findFirst({
            where: {id: loanID, ...walletLoanWhere(wallet.id)},
            select: {
              id: true,
              kind: true,
              amount: true,
              reportId: true,
              transactionId: true,
            },
          });
          if (!entry) throw new AppError("العملية غير موجودة في هذه القاصة", 404);
          const isLoan = entry.kind === "LOAN";
          if (entry.reportId) {
            throw new AppError(
              `لا يمكن الإلغاء: ${isLoan ? "السلفة خُصمت من" : "المبلغ أُضيف إلى"} كشف رقم ${entry.reportId}، احذف الكشف أولاً`,
              400,
            );
          }
          if (!isLoan && wallet.total < entry.amount) {
            throw new AppError(
              `الرصيد المتاح (${formatAmount(wallet.total)}) لا يكفي لإرجاع المبلغ (${formatAmount(entry.amount)}) للعميل`,
              400,
            );
          }

          // Only while still open: a report made meanwhile keeps it.
          const cancelled = await tx.clientLoan.updateMany({
            where: {id: entry.id, reportId: null, deleted: false},
            data: {deleted: true, deletedAt: new Date(), deletedById: user.id},
          });
          if (cancelled.count !== 1)
            throw new AppError("تم تغيير العملية، يرجى التحديث", 409);
          await tx.transaction.update({
            where: {id: entry.transactionId},
            data: {deleted: true},
          });
          const updated = await tx.employeeWallet.update({
            where: {id: wallet.id},
            data: isLoan
              ? {
                  total: {increment: entry.amount},
                  // A reset since then already zeroed the spent balance.
                  paid: Math.max(0, wallet.paid - entry.amount),
                }
              : {total: {decrement: entry.amount}},
            select: employeeWalletSelect,
          });
          return {wallet: updated};
        },
        {isolationLevel: Prisma.TransactionIsolationLevel.Serializable},
      );
    } catch (error) {
      return rethrowConflict(error);
    }
  };

  list = async (
    user: loggedInUserType,
    walletID: number,
    filters: WalletClientLoansListType,
    personal: boolean,
  ) => {
    const wallet = await walletsRepository.walletFor(user, walletID, personal);
    const {page, size, status, kind} = filters;
    const base = walletLoanWhere(wallet.id);
    const where: Prisma.ClientLoanWhereInput = {
      ...base,
      kind,
      ...(status === "open" && {reportId: null}),
      ...(status === "settled" && {reportId: {not: null}}),
    };
    const [rows, count, open] = await Promise.all([
      prisma.clientLoan.findMany({
        where,
        orderBy: {id: "desc"},
        skip: (page - 1) * size,
        take: size,
        select: walletLoanSelect,
      }),
      prisma.clientLoan.count({where}),
      prisma.clientLoan.groupBy({
        by: ["kind"],
        where: {...base, reportId: null},
        _sum: {amount: true},
        _count: {id: true},
      }),
    ]);
    const openOf = (value: "LOAN" | "CREDIT") =>
      open.find((row) => row.kind === value);
    return {
      data: rows.map(reformWalletLoan),
      count,
      page,
      pagesCount: Math.max(1, Math.ceil(count / size)),
      open: {
        loans: openOf("LOAN")?._sum.amount ?? 0,
        loansCount: openOf("LOAN")?._count.id ?? 0,
        credits: openOf("CREDIT")?._sum.amount ?? 0,
        creditsCount: openOf("CREDIT")?._count.id ?? 0,
      },
    };
  };

  /** Receipt of a loan paid out / an amount received through the wallet. */
  receiptPDF = async (
    user: loggedInUserType,
    walletID: number,
    loanID: number,
    personal: boolean,
  ) => {
    const wallet = await walletsRepository.walletFor(user, walletID, personal);
    const entry = await prisma.clientLoan.findFirst({
      where: {id: loanID, ...walletLoanWhere(wallet.id)},
      select: {...walletLoanSelect, company: {select: {name: true, logo: true}}},
    });
    if (!entry) throw new AppError("العملية غير موجودة في هذه القاصة", 404);

    const isLoan = entry.kind === "LOAN";
    const staticDir = path.resolve(__dirname, "../../static");
    const [template, font] = await Promise.all([
      fs.readFile(path.join(staticDir, "templates/clientLoanReceipt.hbs"), "utf8"),
      fs.readFile(path.join(staticDir, "fonts/Cairo-VariableFont_slntwght.ttf")),
    ]);
    const html = Handlebars.compile(template, {strict: true})({
      font: font.toString("base64"),
      company: entry.company.name,
      companyLogo: entry.company.logo?.trim() || "",
      title: isLoan ? "إيصال صرف سلفة" : "إيصال استلام مبلغ",
      receiptID: entry.id,
      date: dates.format(entry.createdAt),
      partyLabel: "العميل",
      partyName: entry.client.user.name,
      partyPhone: entry.client.user.phone || "",
      walletID: wallet.id,
      walletEmployee: wallet.employee?.user.name ?? "-",
      source: "القاصة",
      branch: wallet.branch?.name ?? "-",
      createdBy: entry.createdBy?.name ?? "-",
      note: entry.note,
      status: entry.reportId
        ? `${isLoan ? "خُصمت من" : "أُضيف إلى"} كشف العميل رقم ${entry.reportId}`
        : isLoan
          ? "تُخصم من كشف العميل الواصل القادم"
          : "يُضاف إلى كشف العميل الواصل القادم",
      amountLabel: isLoan ? "مبلغ السلفة" : "المبلغ المستلم",
      amount: entry.amount.toLocaleString("en-GB"),
      partySignature: isLoan ? "توقيع العميل (المستلم)" : "توقيع العميل (المسلِّم)",
      employeeSignature: isLoan ? "توقيع الموظف (الصارف)" : "توقيع الموظف (المستلم)",
    });
    return generatePDF(html, undefined, {
      landscape: false,
      format: "A5",
      waitUntil: "load",
    });
  };
}
