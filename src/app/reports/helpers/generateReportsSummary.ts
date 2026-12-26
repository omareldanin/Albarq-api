import fs from "node:fs/promises";
import path from "node:path";
import {AppError} from "../../../lib/AppError";
import {generateHTML} from "../../../lib/generateHTML";
import {generatePDF} from "../../../lib/generatePDF";
import {Logger} from "../../../lib/logger";
import type {reportReform} from "../reports.responses";

type Report = NonNullable<ReturnType<typeof reportReform>>;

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
const dateTime = (date: Date) => `${day.format(date)} ${clock.format(date)}`;
const money = (value: number) => Math.round(value).toLocaleString("en-US");

/** How each kind of report shows in the summary. The amount is the report's due. */
const kinds = {
  // What the agent hands over: the company's net plus any balance carried from earlier reports.
  DELIVERY_AGENT: {
    type: "محاسبة المندوبين",
    partyLabel: "المندوب",
    party: (report: Report) => report.deliveryAgentReport?.deliveryAgent?.name ?? "-",
    amount: (report: Report) => report.agentDue ?? report.companyNet,
  },
  // What the client gets: net, loans deducted, amounts received and carried balance included.
  CLIENT: {
    type: "محاسبة العملاء",
    partyLabel: "العميل / المتجر",
    party: (report: Report) =>
      [report.clientReport?.client?.name, report.clientReport?.store?.name]
        .filter(Boolean)
        .join(" - ") || "-",
    amount: (report: Report) => report.clientDue ?? report.clientNet,
  },
} as const;

export type SummaryReportType = keyof typeof kinds;
export const isSummaryReportType = (type: string): type is SummaryReportType => type in kinds;

/**
 * One page for reports settled together (e.g. made in one bulk run): each report (number, party,
 * amount, time) and the total.
 */
export const generateReportsSummary = async (args: {
  type: SummaryReportType;
  reports: Report[];
  createdBy?: string;
}) => {
  const kind = kinds[args.type];
  try {
    const reports = [...args.reports].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    const times = reports.map((report) => new Date(report.createdAt).getTime());
    const amountOf = kind.amount;

    const templatePath = path.join(
      __dirname,
      "../../../static/templates/reportsSummary.hbs",
    );
    const template = await fs.readFile(templatePath, "utf8");
    const html = await generateHTML(template, {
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
    return await generatePDF(html, "", {landscape: false});
  } catch (error) {
    Logger.error(error);
    throw new AppError("حدث خطأ أثناء انشاء ملف ال pdf", 500);
  }
};
