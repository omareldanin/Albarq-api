"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.renderWalletTransactionsReport = renderWalletTransactionsReport;
exports.generateWalletTransactionsPDF = generateWalletTransactionsPDF;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const handlebars_1 = __importDefault(require("handlebars"));
const generatePDF_1 = require("../../lib/generatePDF");
const transactionTypes = {
    DEPOSIT: "إيداع",
    WITHDRAW: "سحب",
    FROM_BRANCH: "من فرع",
    TO_BRANCH: "إلى فرع",
    FROM_WALLET: "من قاصة",
    TO_WALLET: "إلى قاصة",
    FROM_EMPLOYEE: "من موظف",
    TO_EMPLOYEE: "إلى موظف",
    FROM_CLIENT: "من عميل",
    TO_CLIENT: "إلى عميل",
    FROM_COMPANY: "من شركة",
    TO_COMPANY: "إلى شركة",
};
const dates = new Intl.DateTimeFormat("ar-IQ", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Baghdad",
});
const amount = (value) => value.toLocaleString("en-GB");
async function renderWalletTransactionsReport(report, filters) {
    const staticDir = node_path_1.default.resolve(__dirname, "../../static");
    const [template, font] = await Promise.all([
        promises_1.default.readFile(node_path_1.default.join(staticDir, "templates/walletTransactions.hbs"), "utf8"),
        promises_1.default.readFile(node_path_1.default.join(staticDir, "fonts/Amiri-Regular.ttf")),
    ]);
    const { wallet, transactions } = report;
    const branchName = transactions.find((row) => row.targetBranch)?.targetBranch
        ?.name;
    const clientName = transactions.find((row) => row.targetClient)?.targetClient
        ?.user.name;
    // Handlebars escapes all user-provided text, including names and transaction descriptions.
    return handlebars_1.default.compile(template, { strict: true })({
        font: font.toString("base64"),
        walletID: wallet.id,
        company: wallet.company.name,
        branch: wallet.branch?.name || "-",
        employee: wallet.employee?.user.name || "بدون موظف",
        total: amount(wallet.total),
        paid: amount(wallet.paid),
        pending: amount(wallet.pending),
        exportedAt: dates.format(new Date()),
        startDate: filters.start_date || "من البداية",
        endDate: filters.end_date || "حتى الآن",
        targetBranch: filters.target_branch_id
            ? `${branchName || "فرع"} (#${filters.target_branch_id})`
            : "كل الفروع",
        targetClient: filters.target_client_id
            ? `${clientName || "عميل"} (#${filters.target_client_id})`
            : "كل العملاء",
        type: filters.type ? transactionTypes[filters.type] : "كل الأنواع",
        approval: filters.approved === undefined
            ? "الكل"
            : filters.approved
                ? "معتمدة"
                : "بانتظار الاعتماد",
        count: transactions.length,
        rows: transactions.map((row) => ({
            id: row.id,
            date: dates.format(row.createdAt),
            // Manager top-up / reset entries also moved money in the treasury.
            type: row.forWallets === false && row.type === "WITHDRAW"
                ? "شحن المحفظة"
                : row.forWallets === false && row.type === "DEPOSIT"
                    ? "تصفير (إلى الخزنة)"
                    : row.reportId
                        ? `${row.type === "WITHDRAW" ? "صرف" : "استلام"} كشف #${row.reportId}${row.approved ? "" : " (قيد التجهيز)"}`
                        : row.clientLoan
                            ? row.clientLoan.kind === "LOAN"
                                ? `إلى عميل · سلفة #${row.clientLoan.id}`
                                : `من عميل · استلام #${row.clientLoan.id}`
                            : row.branchLoan
                                ? row.branchLoan.kind === "TO_BRANCH"
                                    ? `إلى فرع · صرف #${row.branchLoan.id}`
                                    : `من فرع · استلام #${row.branchLoan.id}`
                                : row.companyLoan
                                    ? row.companyLoan.kind === "TO_COMPANY"
                                        ? `إلى شركة ${row.companyLoan.partnerCompany.name} · سلفة #${row.companyLoan.id}`
                                        : `من شركة ${row.companyLoan.partnerCompany.name} · استلام #${row.companyLoan.id}`
                                    : transactionTypes[row.type],
            description: row.for,
            // A report paid out / received for another amount: what actually moved.
            amount: row.reportBalance
                ? `${amount(row.paidAmount - row.reportBalance.amount)} (من ${amount(row.paidAmount)})`
                : amount(row.paidAmount),
            targetBranch: row.targetBranch?.name || "-",
            targetClient: row.targetClient?.user.name || "-",
            createdBy: row.createdBy?.name || "-",
        })),
    });
}
async function generateWalletTransactionsPDF(report, filters) {
    const html = await renderWalletTransactionsReport(report, filters);
    return (0, generatePDF_1.generatePDF)(html);
}
//# sourceMappingURL=employeeWallets.pdf.js.map