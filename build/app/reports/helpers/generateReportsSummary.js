"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateReportsSummary = exports.isSummaryReportType = void 0;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const AppError_1 = require("../../../lib/AppError");
const generateHTML_1 = require("../../../lib/generateHTML");
const generatePDF_1 = require("../../../lib/generatePDF");
const logger_1 = require("../../../lib/logger");
const day = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "Asia/Baghdad",
});
const clock = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "Asia/Baghdad",
});
const dateTime = (date) => `${day.format(date)} ${clock.format(date)}`;
const money = (value) => Math.round(value).toLocaleString("en-US");
/** How each kind of report shows in the summary. The amount is the report's due. */
const kinds = {
    // What the agent hands over: the company's net plus any balance carried from earlier reports.
    DELIVERY_AGENT: {
        type: "محاسبة المندوبين",
        partyLabel: "المندوب",
        party: (report) => report.deliveryAgentReport?.deliveryAgent?.name ?? "-",
        amount: (report) => report.agentDue ?? report.companyNet,
    },
    // What the client gets: net, loans deducted, amounts received and carried balance included.
    CLIENT: {
        type: "محاسبة العملاء",
        partyLabel: "العميل / المتجر",
        party: (report) => [report.clientReport?.client?.name, report.clientReport?.store?.name]
            .filter(Boolean)
            .join(" - ") || "-",
        amount: (report) => report.clientDue ?? report.clientNet,
    },
};
const isSummaryReportType = (type) => type in kinds;
exports.isSummaryReportType = isSummaryReportType;
/**
 * One page for reports settled together (e.g. made in one bulk run): each report (number, party,
 * amount, time) and the total.
 */
const generateReportsSummary = async (args) => {
    const kind = kinds[args.type];
    try {
        const reports = [...args.reports].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        const times = reports.map((report) => new Date(report.createdAt).getTime());
        const amountOf = kind.amount;
        const templatePath = node_path_1.default.join(__dirname, "../../../static/templates/reportsSummary.hbs");
        const template = await promises_1.default.readFile(templatePath, "utf8");
        const html = await (0, generateHTML_1.generateHTML)(template, {
            companyName: reports[0]?.company?.name ?? "",
            logo: reports[0]?.company?.logo ?? "",
            partyLabel: kind.partyLabel,
            periodFrom: day.format(new Date(Math.min(...times))),
            periodTo: day.format(new Date(Math.max(...times))),
            rows: reports.map((report, index) => ({
                index: index + 1,
                id: report.id,
                type: kind.type,
                name: kind.party(report),
                amount: money(amountOf(report)),
                date: dateTime(new Date(report.createdAt)),
            })),
            count: reports.length,
            total: money(reports.reduce((sum, report) => sum + amountOf(report), 0)),
            createdAt: dateTime(new Date()),
            createdBy: args.createdBy ?? "",
        });
        return await (0, generatePDF_1.generatePDF)(html, "", { landscape: false });
    }
    catch (error) {
        logger_1.Logger.error(error);
        throw new AppError_1.AppError("حدث خطأ أثناء انشاء ملف ال pdf", 500);
    }
};
exports.generateReportsSummary = generateReportsSummary;
//# sourceMappingURL=generateReportsSummary.js.map