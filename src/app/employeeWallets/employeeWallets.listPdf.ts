import fs from "node:fs/promises";
import path from "node:path";
import Handlebars from "handlebars";
import {generatePDF} from "../../lib/generatePDF";
import type {loggedInUserType} from "../../types/user";
import {EmployeeWalletsRepository} from "./employeeWallets.repository";
import {WalletBranchLoansRepository} from "./walletBranchLoans";
import {WalletClientLoansRepository} from "./walletClientLoans";
import {WalletCompanyLoansRepository} from "./walletCompanyLoans";

/**
 * PDF of the wallet page's other tabs (الكشوفات المحوّلة، سلف ومبالغ العملاء، صرف واستلام
 * الفروع، سلف واستلام الشركات), with the same status filter as the tab. Same look as the transactions PDF.
 */

const repository = new EmployeeWalletsRepository();
const clientLoans = new WalletClientLoansRepository();
const branchLoans = new WalletBranchLoansRepository();
const companyLoans = new WalletCompanyLoansRepository();

/** Most rows in one file (the lists are paged on screen). */
const MAX_ROWS = 5000;

const dates = new Intl.DateTimeFormat("ar-IQ", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Baghdad",
});
const amount = (value: number) => value.toLocaleString("en-GB");

type Column = {label: string; width: number; number?: boolean};
type Wallet = Awaited<ReturnType<EmployeeWalletsRepository["walletFor"]>>;

const render = async (args: {
  wallet: Wallet;
  title: string;
  summary: {label: string; value: string}[];
  filters: {label: string; value: string}[];
  countLabel: string;
  count: number;
  emptyText: string;
  columns: Column[];
  rows: string[][];
}) => {
  const staticDir = path.resolve(__dirname, "../../static");
  const [template, font] = await Promise.all([
    fs.readFile(path.join(staticDir, "templates/walletList.hbs"), "utf8"),
    fs.readFile(path.join(staticDir, "fonts/Amiri-Regular.ttf")),
  ]);
  const {wallet} = args;
  // Handlebars escapes every value (names, notes).
  const html = Handlebars.compile(template, {strict: true})({
    font: font.toString("base64"),
    title: args.title,
    walletID: wallet.id,
    company: wallet.company.name,
    branch: wallet.branch?.name || "-",
    employee: wallet.employee?.user.name || "بدون موظف",
    exportedAt: dates.format(new Date()),
    summary: args.summary,
    filters: args.filters,
    countLabel: args.countLabel,
    count: args.count,
    emptyText: args.emptyText,
    columns: args.columns,
    rows: args.rows.map((cells) =>
      cells.map((text, index) => ({
        text,
        className: args.columns[index]?.number ? "number" : "",
      })),
    ),
    truncated:
      args.count > args.rows.length
        ? `يعرض الملف أحدث ${args.rows.length} من ${args.count}. ضيّق الفلتر لتصدير الباقي.`
        : "",
  });
  return generatePDF(html);
};

const balances = (wallet: Wallet) => [
  {label: "الرصيد المتاح", value: amount(wallet.total)},
  {label: "الرصيد المنفق", value: amount(wallet.paid)},
  {label: "قيد التجهيز", value: amount(wallet.pending)},
];

/** الكشوفات المحوّلة */
export const walletReportsPDF = async (
  user: loggedInUserType,
  walletID: number,
  status: "pending" | "settled" | "all",
  personal: boolean,
) => {
  const wallet = await repository.walletFor(user, walletID, personal);
  const list = await repository.listReportMovements(
    user,
    walletID,
    {page: 1, size: MAX_ROWS, status},
    personal,
  );
  return render({
    wallet,
    title: "الكشوفات المحوّلة",
    summary: [
      ...balances(wallet),
      {label: "بانتظار الصرف", value: amount(list.pending.toPayOut)},
      {label: "بانتظار الاستلام", value: amount(list.pending.toReceive)},
    ],
    filters: [
      {
        label: "الحالة",
        value: {pending: "قيد التجهيز", settled: "تم", all: "الكل"}[status],
      },
    ],
    countLabel: "الكشوفات",
    count: list.count,
    emptyText: "لا توجد كشوفات بهذه الحالة.",
    columns: [
      {label: "رقم الكشف", width: 9, number: true},
      {label: "النوع", width: 13},
      {label: "الجهة", width: 20},
      {label: "صرف / استلام", width: 10},
      {label: "المبلغ", width: 12, number: true},
      {label: "الحالة", width: 9},
      {label: "التاريخ", width: 15},
      {label: "بواسطة", width: 12},
    ],
    rows: list.data.map((row) => [
      row.reportId ? `#${row.reportId}` : "-",
      row.reportLabel,
      row.store ? `${row.entityName} · ${row.store}` : row.entityName,
      row.direction === "PAY_OUT" ? "صرف" : "استلام",
      amount(row.amount),
      row.settled
        ? row.carried
          ? `تم ${amount(row.settledAmount ?? 0)} · ${row.carried > 0 ? "متبقي" : "زيادة"} ${amount(Math.abs(row.carried))}`
          : "تم"
        : "قيد التجهيز",
      dates.format(row.createdAt),
      row.createdBy?.name || "-",
    ]),
  });
};

/** سلف ومبالغ العملاء */
export const walletClientLoansPDF = async (
  user: loggedInUserType,
  walletID: number,
  filters: {status: "open" | "settled" | "all"; kind?: "LOAN" | "CREDIT"},
  personal: boolean,
) => {
  const wallet = await repository.walletFor(user, walletID, personal);
  const list = await clientLoans.list(
    user,
    walletID,
    {page: 1, size: MAX_ROWS, ...filters},
    personal,
  );
  return render({
    wallet,
    title: "سلف ومبالغ العملاء",
    summary: [
      ...balances(wallet),
      {label: "سلف مفتوحة", value: amount(list.open.loans)},
      {label: "مبالغ مستلمة مفتوحة", value: amount(list.open.credits)},
    ],
    filters: [
      {
        label: "الحالة",
        value: {open: "مفتوحة", settled: "حُسبت في كشف", all: "الكل"}[filters.status],
      },
      {
        label: "النوع",
        value: filters.kind === "LOAN" ? "سلف" : filters.kind === "CREDIT" ? "استلام" : "الكل",
      },
    ],
    countLabel: "الحركات",
    count: list.count,
    emptyText: "لا توجد سلف أو مبالغ بهذه الحالة.",
    columns: [
      {label: "الرقم", width: 7, number: true},
      {label: "النوع", width: 14},
      {label: "العميل", width: 18},
      {label: "المبلغ", width: 11, number: true},
      {label: "الملاحظة", width: 16},
      {label: "الحالة", width: 11},
      {label: "التاريخ", width: 13},
      {label: "بواسطة", width: 10},
    ],
    rows: list.data.map((row) => [
      String(row.id),
      row.kind === "LOAN" ? "إلى عميل (سلفة)" : "من عميل (استلام)",
      row.client.name,
      amount(row.amount),
      row.note || "-",
      row.reportId ? `حُسبت في كشف #${row.reportId}` : "مفتوحة",
      dates.format(row.createdAt),
      row.createdBy?.name || "-",
    ]),
  });
};

/** صرف واستلام الفروع */
export const walletBranchLoansPDF = async (
  user: loggedInUserType,
  walletID: number,
  filters: {status: "open" | "settled" | "all"; kind?: "TO_BRANCH" | "FROM_BRANCH"},
  personal: boolean,
) => {
  const wallet = await repository.walletFor(user, walletID, personal);
  const list = await branchLoans.list(
    user,
    walletID,
    {page: 1, size: MAX_ROWS, ...filters},
    personal,
  );
  return render({
    wallet,
    title: "صرف واستلام الفروع",
    summary: [
      ...balances(wallet),
      {label: "صرف مفتوح", value: amount(list.open.paid)},
      {label: "استلام مفتوح", value: amount(list.open.received)},
    ],
    filters: [
      {
        label: "الحالة",
        value: list.deductible
          ? {open: "مفتوحة", settled: "خُصمت في كشف", all: "الكل"}[filters.status]
          : "الكل (لا تُخصم من الكشوفات)",
      },
      {
        label: "النوع",
        value:
          filters.kind === "TO_BRANCH" ? "صرف" : filters.kind === "FROM_BRANCH" ? "استلام" : "الكل",
      },
    ],
    countLabel: "الحركات",
    count: list.count,
    emptyText: "لا توجد حركات بهذه الحالة.",
    columns: [
      {label: "الرقم", width: 7, number: true},
      {label: "النوع", width: 14},
      {label: "الفرع", width: 17},
      {label: "المبلغ", width: 11, number: true},
      {label: "الملاحظة", width: 16},
      {label: "الحالة", width: 12},
      {label: "التاريخ", width: 13},
      {label: "بواسطة", width: 10},
    ],
    rows: list.data.map((row) => [
      String(row.id),
      row.kind === "TO_BRANCH" ? "إلى فرع (صرف)" : "من فرع (استلام)",
      row.branch?.name || "-",
      amount(row.amount),
      row.note || "-",
      row.reportId
        ? `خُصمت في كشف #${row.reportId}`
        : row.deductible
          ? "مفتوحة"
          : "لا تُخصم",
      dates.format(row.createdAt),
      row.createdBy?.name || "-",
    ]),
  });
};

/** سلف واستلام الشركات */
export const walletCompanyLoansPDF = async (
  user: loggedInUserType,
  walletID: number,
  filters: {status: "open" | "settled" | "all"; kind?: "TO_COMPANY" | "FROM_COMPANY"},
  personal: boolean,
) => {
  const wallet = await repository.walletFor(user, walletID, personal);
  const list = await companyLoans.list(
    user,
    walletID,
    {page: 1, size: MAX_ROWS, ...filters},
    personal,
  );
  return render({
    wallet,
    title: "سلف واستلام الشركات",
    summary: [
      ...balances(wallet),
      {label: "سلف مفتوحة (تُخصم)", value: amount(list.open.paid)},
      {label: "استلام مفتوح (يُضاف)", value: amount(list.open.received)},
    ],
    filters: [
      {
        label: "الحالة",
        value: {open: "مفتوحة", settled: "حُسبت في كشف", all: "الكل"}[filters.status],
      },
      {
        label: "النوع",
        value:
          filters.kind === "TO_COMPANY" ? "سلف" : filters.kind === "FROM_COMPANY" ? "استلام" : "الكل",
      },
    ],
    countLabel: "الحركات",
    count: list.count,
    emptyText: "لا توجد حركات بهذه الحالة.",
    columns: [
      {label: "الرقم", width: 7, number: true},
      {label: "النوع", width: 14},
      {label: "الشركة", width: 17},
      {label: "المبلغ", width: 11, number: true},
      {label: "الملاحظة", width: 16},
      {label: "الحالة", width: 12},
      {label: "التاريخ", width: 13},
      {label: "بواسطة", width: 10},
    ],
    rows: list.data.map((row) => [
      String(row.id),
      row.kind === "TO_COMPANY" ? "سلفة للشركة" : "استلام من الشركة",
      row.company.name,
      amount(row.amount),
      row.note || "-",
      row.reportId ? `حُسبت في كشف #${row.reportId}` : "مفتوحة",
      dates.format(row.createdAt),
      row.createdBy?.name || "-",
    ]),
  });
};

