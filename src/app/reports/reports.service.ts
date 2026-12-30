import {
  getReceivingManagerReports,
  receivingManagerReportWhere,
} from "../orders/receivingAgentManager";
import {isOfflineMode} from "../../config";
import {
  recordReportMovement,
  resolveReportWallet,
} from "../employeeWallets/walletReports";
import {
  assertBranchDeductionCovered,
  getOpenBranchDeductions,
  settleBranchDeductions,
} from "../employeeWallets/walletBranchLoans";
import {
  assertNoDeletedBefore,
  deletedBeforeScope,
  findDeletedBefore,
  markDeletedBefore,
} from "./deletedReportCheck";
import {
  type BalanceParty,
  assertCarryCovered,
  carriedText,
  getOpenBalances,
  takeBalances,
} from "../employeeWallets/reportBalances";
import {
  assertCompanyLoansCovered,
  getOpenCompanyLoans,
  settleCompanyLoans,
} from "../employeeWallets/walletCompanyLoans";
import {
  AdminRole,
  ClientRole,
  EmployeeRole,
  type Order,
  OrderTimeline,
  Prisma,
  ReportType,
} from "@prisma/client";
import {AppError} from "../../lib/AppError";
// import { OrderTimelineType } from "../orders/orders.dto";
import {localizeReportType} from "../../lib/localize";
import type {loggedInUserType} from "../../types/user";
// import {ClientsRepository} from "../clients/clients.repository";
import {EmployeesRepository} from "../employees/employees.repository";
import {sendNotification} from "../notifications/helpers/sendNotification";
import {OrdersRepository} from "../orders/orders.repository";
import {generateReport} from "./helpers/generateReport";
import {generateReportReceiptPDF} from "./helpers/generateReportReceipt";
import {generateReportsReport} from "./helpers/generateReportsReport";
import {
  generateReportsSummary,
  isSummaryReportType,
} from "./helpers/generateReportsSummary";
import type {
  ReportCreateOrdersFiltersType,
  ReportCreateType,
  ReportUpdateType,
  ReportsFiltersType,
  ReportsReportPDFCreateType,
} from "./reports.dto";
import {ReportsRepository} from "./reports.repository";
import {type reportReform} from "./reports.responses";
import {prisma} from "../../database/db";
import axios from "axios";
import {generateBranchClientsReport} from "./helpers/generateBranchClientsReport";
import {reportsOrderReform} from "../orders/reportsOrders.response";
import {ClientLoansRepository} from "../clientLoans/clientLoans.repository";
import {reportReceiptScope} from "./helpers/reportReceiptScope";

const reportsRepository = new ReportsRepository();
const ordersRepository = new OrdersRepository();
const employeesRepository = new EmployeesRepository();
const clientLoansRepository = new ClientLoansRepository();

const receiptCollator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

// const clientsRepository = new ClientsRepository();
type UpdatedOrderCosts = {
  id: string;
  deliveryCost?: number;
  clientNet?: number;
  branchNet?: number;
  branchDeliveryCost?: number;
  deliveryAgentNet?: number;
  companyNet?: number;
  forwardedBranchNet?: number;
  receivingBranchNet?: number;
  insideBranchNet?: number;
};

export class ReportsService {
  applyOrderCostUpdates(
    orders: ReturnType<typeof reportsOrderReform>[],
    updates: UpdatedOrderCosts[],
  ) {
    const map = new Map<string, UpdatedOrderCosts>(
      updates.map((u) => [u.id, u]),
    );

    for (const order of orders) {
      const u = map.get(order!!.id);
      if (!u) continue;

      if (u.deliveryCost !== undefined) {
        (order as any).deliveryCost = u.deliveryCost;
      }
      if (u.clientNet !== undefined) {
        (order as any).clientNet = u.clientNet;
      }
      if (u.branchNet !== undefined) {
        (order as any).branchNet = u.branchNet;
      }
      if (u.branchDeliveryCost !== undefined) {
        (order as any).branchDeliveryCost = u.branchDeliveryCost;
      }
      if (u.deliveryAgentNet !== undefined) {
        (order as any).deliveryAgentNet = u.deliveryAgentNet;
      }
      if (u.companyNet !== undefined) {
        (order as any).companyNet = u.companyNet;
      }
      if (u.insideBranchNet !== undefined) {
        (order as any).insideBranchNet = u.insideBranchNet;
      }
      if (u.receivingBranchNet !== undefined) {
        (order as any).receivingBranchNet = u.receivingBranchNet;
      }
      if (u.forwardedBranchNet !== undefined) {
        (order as any).forwardedBranchNet = u.forwardedBranchNet;
      }
    }

    return orders; // optional, mutated in place
  }

  private extractOrders(report: any) {
    switch (report.type) {
      case ReportType.CLIENT:
        return report.clientReport?.clientReportOrders ?? [];

      case ReportType.REPOSITORY:
        return report.repositoryReport?.repositoryReportOrders ?? [];

      case ReportType.BRANCH:
        return report.branchReport?.branchReportOrders ?? [];

      case ReportType.GOVERNORATE:
        return report.governorateReport?.governorateReportOrders ?? [];

      case ReportType.DELIVERY_AGENT:
        return report.deliveryAgentReport?.deliveryAgentReportOrders ?? [];

      case ReportType.COMPANY:
        return report.companyReport?.companyReportOrders ?? [];

      default:
        return [];
    }
  }

  private async handleNotifications(report: any) {
    switch (report.type) {
      case ReportType.CLIENT:
        await sendNotification({
          title:
            report.clientReport?.secondaryType === "RETURNED"
              ? "تم حذف كشف راجع"
              : "تم حذف كشف واصل",
          content: `تم حذف الكشف برقم ${report.id}`,
          userID: report.clientReport?.client.id,
        });
        break;

      case ReportType.DELIVERY_AGENT:
        await sendNotification({
          title: "تم حذف كشف",
          content: `تم حذف الكشف برقم ${report.id}`,
          userID: report.deliveryAgentReport?.deliveryAgent.id,
        });
        break;
    }
  }

  async createReport(data: {
    loggedInUser: loggedInUserType;
    reportData: ReportCreateType;
    ordersFilters: ReportCreateOrdersFiltersType;
  }) {
    let orders: ReturnType<typeof reportsOrderReform>[];
    let ordersIDs: string[] = [];

    // Optional wallet: checked before anything is created. Only reports that move money can use one.
    const movesMoney =
      data.reportData.type === ReportType.DELIVERY_AGENT ||
      data.reportData.type === ReportType.BRANCH ||
      data.reportData.type === ReportType.COMPANY ||
      (data.reportData.type === ReportType.CLIENT &&
        data.reportData.secondaryType === "DELIVERED");
    if (data.reportData.walletID && !movesMoney) {
      throw new AppError("لا يمكن تحويل هذا النوع من الكشوفات إلى قاصة", 400);
    }
    const reportWallet = await resolveReportWallet(
      data.loggedInUser,
      data.reportData.walletID,
    );

    if (data.reportData.ordersIDs === "*") {
      orders = (
        await ordersRepository.getAllOrdersPaginated({
          filters: {
            ...data.ordersFilters,
            size: 10000,
          },
          loggedInUser: data.loggedInUser,
          forReport: true,
        })
      ).orders as ReturnType<typeof reportsOrderReform>[];

      ordersIDs = orders.map((o) => o!!.id);
    } else {
      orders = await ordersRepository.getOrdersByIDForReports({
        ordersIDs: data.reportData.ordersIDs,
      });
      ordersIDs = data.reportData.ordersIDs;
    }

    if (!orders || orders.length === 0) {
      throw new AppError("لا يوجد طلبات لعمل الكشف", 400);
    }

    // Reports of this type deleted since the last one was made (client and delivery-agent
    // reports: in the same branch): warn the user first (before any order is changed) when the
    // dashboard asks for it, and mark the new report with them.
    const deletedBefore = await findDeletedBefore({
      companyId: data.loggedInUser.companyID,
      type: data.reportData.type,
      scope: await deletedBeforeScope({
        type: data.reportData.type,
        clientID:
          data.reportData.type === ReportType.CLIENT
            ? orders[0]?.client.id
            : undefined,
        deliveryAgentID:
          data.reportData.type === ReportType.DELIVERY_AGENT
            ? data.reportData.deliveryAgentID
            : undefined,
      }),
    });
    assertNoDeletedBefore({
      warn: data.reportData.warnDeletedReport,
      type: data.reportData.type,
      deleted: deletedBefore,
    });

    // Check if orders are not in another report
    if (data.reportData.type === ReportType.CLIENT) {
      for (const order of orders) {
        const returnedReport = order?.clientReport.find(
          (r) => r.secondaryType === "RETURNED",
        );
        const deliveredReport = order?.clientReport.find(
          (r) => r.secondaryType === "DELIVERED",
        );

        if (deliveredReport && data.reportData.secondaryType === "DELIVERED") {
          throw new AppError(
            `الطلب ${order?.receiptNumber} يوجد في كشف عملاء واصل اخر رقمه ${deliveredReport.id}`,
            400,
          );
        }
        if (returnedReport && data.reportData.secondaryType === "RETURNED") {
          throw new AppError(
            `الطلب ${order?.receiptNumber} يوجد في كشف عملاء راجع اخر رقمه ${returnedReport.id}`,
            400,
          );
        }
      }
    } else if (data.reportData.type === ReportType.REPOSITORY) {
      for (const order of orders) {
        const returnedReport = order?.repositoryReport.find(
          (r) => r.secondaryType === "RETURNED",
        );
        const deliveredReport = order?.clientReport.find(
          (r) => r.secondaryType === "DELIVERED",
        );

        if (deliveredReport && data.reportData.secondaryType === "DELIVERED") {
          throw new AppError(
            `الطلب ${order?.receiptNumber} يوجد في كشف مخازن واصل اخر رقمه ${deliveredReport.id}`,
            400,
          );
        }
        if (returnedReport && data.reportData.secondaryType === "RETURNED") {
          throw new AppError(
            `الطلب ${order?.receiptNumber} يوجد في كشف مخازن راجع اخر رقمه ${returnedReport.id}`,
            400,
          );
        }
      }
    } else if (data.reportData.type === ReportType.GOVERNORATE) {
      for (const order of orders) {
        if (order?.governorateReport) {
          throw new AppError(
            `الطلب ${order.receiptNumber} يوجد في كشف محافظة اخر رقمه ${order.governorateReport.id}`,
            400,
          );
        }
      }
    } else if (data.reportData.type === ReportType.DELIVERY_AGENT) {
      for (const order of orders) {
        if (order?.deliveryAgentReport) {
          throw new AppError(
            `الطلب ${order.receiptNumber} يوجد في كشف مندوبين اخر رقمه ${order.deliveryAgentReport.id}`,
            400,
          );
        }
      }
    } else if (data.reportData.type === ReportType.COMPANY) {
      for (const order of orders) {
        const returnedReport = order?.companyReport.find(
          (r) => r.secondaryType === "RETURNED",
        );
        const deliveredReport = order?.companyReport.find(
          (r) => r.secondaryType === "DELIVERED",
        );

        if (deliveredReport && data.reportData.secondaryType === "DELIVERED") {
          throw new AppError(
            `الطلب ${order?.receiptNumber} يوجد في كشف شركة واصل اخر رقمه ${deliveredReport.id}`,
            400,
          );
        }
        if (returnedReport && data.reportData.secondaryType === "RETURNED") {
          throw new AppError(
            `الطلب ${order?.receiptNumber} يوجد في كشف شركة راجع اخر رقمه ${returnedReport.id}`,
            400,
          );
        }
      }
    }

    // Change orders costs reportData contains new costs
    if (
      data.reportData.type === ReportType.CLIENT ||
      data.reportData.type === ReportType.BRANCH ||
      data.reportData.type === ReportType.COMPANY ||
      data.reportData.type === ReportType.GOVERNORATE
    ) {
      const updatedOrders = await ordersRepository.updateOrdersCosts2({
        ordersIDs,
        orders,
        branchReportType: data.ordersFilters.orderType,
        costs: {
          baghdadDeliveryCost: data.reportData.baghdadDeliveryCost,
          governoratesDeliveryCost: data.reportData.governoratesDeliveryCost,
          reportType: data.reportData.type,
        },
      });

      orders = this.applyOrderCostUpdates(orders, updatedOrders);
    }

    if (data.reportData.type === ReportType.DELIVERY_AGENT) {
      await ordersRepository.updateOrdersCosts2({
        ordersIDs,
        orders,
        costs: {
          deliveryAgentDeliveryCost: data.reportData.deliveryAgentDeliveryCost,
          reportType: data.reportData.type,
        },
      });

      orders = await ordersRepository.getOrdersByIDForReports({ordersIDs});
    }

    const reportMetaData = {
      baghdadOrdersCount: 0,
      governoratesOrdersCount: 0,
      totalCost: 0,
      paidAmount: 0,
      deliveryCost: 0,
      clientNet: 0,
      deliveryAgentNet: 0,
      companyNet: 0,
      branchNet: 0,
      forwardedBranchNet: 0,
      receivingBranchNet: 0,
      insideBranchNet: 0,
    };
    let insideOrdersCount = 0;
    let total = 0;
    let baghdadTotal = 0;
    let otherTotal = 0;
    let insideTotal = 0;

    for (const order of orders) {
      // @ts-expect-error Fix later
      reportMetaData.totalCost += +order.totalCost;
      // @ts-expect-error Fix later
      reportMetaData.paidAmount += +order.paidAmount;
      // @ts-expect-error Fix later
      reportMetaData.deliveryCost += +order.deliveryCost;
      // @ts-expect-error Fix later
      reportMetaData.clientNet += +order.clientNet;
      // @ts-expect-error Fix later
      reportMetaData.branchNet += +order.branchNet;
      // @ts-expect-error Fix later
      reportMetaData.deliveryAgentNet += order.deliveryAgentNet;
      // @ts-expect-error Fix later
      reportMetaData.companyNet += +order.companyNet;
      // @ts-expect-error Fix later
      reportMetaData.insideBranchNet += +order.insideBranchNet;
      // @ts-expect-error Fix later
      reportMetaData.receivingBranchNet += +order.receivingBranchNet;
      // @ts-expect-error Fix later
      reportMetaData.forwardedBranchNet += +order.forwardedBranchNet;
      // @ts-expect-error Fix later
      if (order.governorate === "BAGHDAD") {
        reportMetaData.baghdadOrdersCount++;
      } else {
        reportMetaData.governoratesOrdersCount++;
      }
    }

    // Get client id from store id if report type is client
    let clientID: number | undefined;

    if (data.reportData.type === ReportType.CLIENT) {
      clientID = orders[0]?.client.id;
    }

    // A delivered client report deducts all of the client's open loans (سلف) and adds
    // the amounts received from it into wallets; it cannot be made while the loans are
    // more than its net plus those amounts.
    const isDeliveredClientReport =
      data.reportData.type === ReportType.CLIENT &&
      data.reportData.secondaryType === "DELIVERED";
    const openLoans =
      isDeliveredClientReport && clientID
        ? await clientLoansRepository.getOpenLoans(clientID)
        : {ids: [] as number[], loansTotal: 0, creditsTotal: 0};
    clientLoansRepository.assertLoansCovered(
      openLoans,
      reportMetaData.clientNet,
    );

    // A branch report drawn by the main branch deducts the main-branch wallets' receipts from
    // the branch (صادر) or payouts to it (وارد) made since its last report.
    const openBranchDeductions =
      data.reportData.type === ReportType.BRANCH
        ? await getOpenBranchDeductions({
            creatorBranchId: data.loggedInUser.branchId,
            branchId: data.reportData.branchID,
            orderType: data.ordersFilters.orderType,
          })
        : {ids: [] as number[], total: 0, kind: "TO_BRANCH" as const};
    assertBranchDeductionCovered(
      openBranchDeductions,
      reportMetaData.branchNet,
    );

    // A delivered company report deducts our open payouts (سلف) to the partner company and adds
    // the amounts received from it, through wallets or the treasury, made since its last report.
    const openCompanyLoans =
      data.reportData.type === ReportType.COMPANY &&
      data.reportData.secondaryType === "DELIVERED"
        ? await getOpenCompanyLoans({
            companyId: data.loggedInUser.companyID,
            partnerCompanyId: data.reportData.companyID,
          })
        : {ids: [] as number[], loansTotal: 0, creditsTotal: 0};
    assertCompanyLoansCovered(openCompanyLoans, reportMetaData.companyNet);

    // What was left unpaid / unreceived (or paid / received over) when the party's earlier
    // reports were settled in a wallet: added to this report's due.
    const carryParty: BalanceParty | null =
      data.reportData.type === ReportType.CLIENT &&
      data.reportData.secondaryType === "DELIVERED" &&
      clientID
        ? {type: ReportType.CLIENT, clientId: clientID}
        : data.reportData.type === ReportType.BRANCH
          ? {
              type: ReportType.BRANCH,
              branchId: data.reportData.branchID,
              branchReportType: data.ordersFilters.orderType || "forwarded",
              forChildBranches: data.reportData.forChilds ?? false,
            }
          : data.reportData.type === ReportType.COMPANY &&
              data.reportData.secondaryType === "DELIVERED"
            ? {type: ReportType.COMPANY, partnerCompanyId: data.reportData.companyID}
            : data.reportData.type === ReportType.DELIVERY_AGENT
              ? {
                  type: ReportType.DELIVERY_AGENT,
                  deliveryAgentId: data.reportData.deliveryAgentID,
                }
              : null;
    const openCarry = await getOpenBalances(
      data.loggedInUser.companyID,
      carryParty,
    );
    assertCarryCovered({
      carried: openCarry.total,
      baseDue:
        data.reportData.type === ReportType.CLIENT
          ? reportMetaData.clientNet - openLoans.loansTotal + openLoans.creditsTotal
          : data.reportData.type === ReportType.BRANCH
            ? reportMetaData.branchNet - openBranchDeductions.total
            : data.reportData.type === ReportType.COMPANY
              ? reportMetaData.companyNet -
                openCompanyLoans.loansTotal +
                openCompanyLoans.creditsTotal
              : reportMetaData.companyNet,
    });

    const report = await reportsRepository.createReport({
      loggedInUser: data.loggedInUser,
      reportData:
        data.reportData.type === ReportType.CLIENT
          ? {...data.reportData, ordersIDs, clientID}
          : {...data.reportData, ordersIDs},
      type: data.ordersFilters.orderType || undefined,
      reportMetaData: reportMetaData,
    });

    if (!report) {
      throw new AppError("حدث خطأ اثناء عمل الكشف", 500);
    }
    await markDeletedBefore(report.id, deletedBefore.ids);

    const {loans: loansDeduction, credits: clientCredits} =
      await clientLoansRepository.settleLoans(openLoans.ids, report.id);
    const branchDeduction = await settleBranchDeductions(
      openBranchDeductions.ids,
      report.id,
    );
    const {loans: companyLoansDeduction, credits: companyCredits} =
      await settleCompanyLoans(openCompanyLoans.ids, report.id);
    const companyAdjustmentsText = [
      companyLoansDeduction ? `خصم سلف ${companyLoansDeduction}` : "",
      companyCredits ? `إضافة مبالغ مستلمة ${companyCredits}` : "",
    ]
      .filter(Boolean)
      .join(" و");
    const adjustmentsText = [
      loansDeduction ? `خصم سلف ${loansDeduction}` : "",
      clientCredits ? `إضافة مبالغ مستلمة ${clientCredits}` : "",
    ]
      .filter(Boolean)
      .join(" و");

    const carried = await takeBalances(openCarry.ids, report.id);

    const reportData = await reportsRepository.getReport({
      reportID: report.id,
    });
    // What the client actually gets for a delivered client report.
    const clientDue =
      (reportData?.clientNet || 0) - loansDeduction + clientCredits + carried;

    if (
      data.reportData.type === ReportType.CLIENT &&
      data.reportData.secondaryType === "DELIVERED"
    ) {
      await recordReportMovement(reportWallet, {
        companyID: reportData?.company.id!!,
        createdByID: reportData?.createdBy.id!!,
        data: {
          type: "WITHDRAW",
          for: `${
            adjustmentsText
              ? `سحب كشف عميل رقم ${report.id} (بعد ${adjustmentsText})`
              : `سحب كشف عميل رقم ${report.id}`
          }${carriedText(carried)}`,
          reportID: report.id,
          branchID: reportData?.clientReport?.branch?.id,
          // Loans were already paid out (treasury or wallet) when they were given, and
          // received amounts are owed back to the client.
          paidAmount: clientDue,
          deliveryAgentNet: 0,
          forwardedBranchNet: 0,
          receivingBranchNet: 0,
          insideBranchNet: reportMetaData.insideBranchNet,
          branchNet: 0,
          totalPaidAmount: clientDue,
          approved: false,
          clientNet: reportData?.clientNet || 0,
        },
      });
    } else if (data.reportData.type === ReportType.DELIVERY_AGENT) {
      await recordReportMovement(reportWallet, {
        companyID: reportData?.company.id!!,
        createdByID: reportData?.createdBy.id!!,
        data: {
          type: "DEPOSIT",
          for: `سحب كشف مندوب رقم ${report.id}${carriedText(carried)}`,
          reportID: report.id,
          branchID: data.loggedInUser.branchId,
          // What the agent hands over, with what was left from his earlier reports.
          paidAmount: (reportMetaData?.companyNet || 0) + carried,
          deliveryAgentNet: reportData?.deliveryAgentNet || 0,
          forwardedBranchNet: 0,
          receivingBranchNet: 0,
          insideBranchNet: 0,
          branchNet: reportMetaData?.companyNet,
          totalPaidAmount: (reportMetaData?.companyNet || 0) + carried,
          approved: false,
          clientNet: 0,
        },
      });
    } else if (data.reportData.type === ReportType.BRANCH) {
      // صادر («received»): the branch remits the collected money to the main branch.
      const branchRemits = data.ordersFilters.orderType === "received";
      const branchDue =
        (reportMetaData?.branchNet || 0) - branchDeduction + carried;
      await recordReportMovement(reportWallet, {
        companyID: reportData?.company.id!!,
        createdByID: reportData?.createdBy.id!!,
        data: {
          // The treasury entry is booked in the other branch's treasury (it pays on صادر and
          // receives on وارد); a wallet is on the main branch's side, so it is the opposite.
          type: reportWallet
            ? branchRemits
              ? "DEPOSIT"
              : "WITHDRAW"
            : branchRemits
              ? "WITHDRAW"
              : "DEPOSIT",
          for: `سحب كشف ${branchRemits ? `بريد صادر إلي  ${reportData?.branchReport?.branch.name}` : `بريد وارد من  ${reportData?.branchReport?.branch.name}`} رقم ${report.id}${
            branchDeduction
              ? ` (بعد خصم ${branchRemits ? "مبالغ مستلمة من الفرع" : "مبالغ مصروفة للفرع"} ${branchDeduction})`
              : ""
          }${carriedText(carried)}`,
          reportID: report.id,
          branchID: reportData?.branchReport?.branch.id,
          paidAmount: branchDue,
          deliveryAgentNet: 0,
          forwardedBranchNet: reportMetaData.forwardedBranchNet,
          receivingBranchNet: reportMetaData.receivingBranchNet,
          insideBranchNet: 0,
          branchNet: 0,
          totalPaidAmount: branchDue,
          approved: false,
          clientNet: 0,
        },
      });
    } else if (data.reportData.type === ReportType.COMPANY) {
      // What the partner company actually gets: its payouts deducted, its receipts added.
      const companyDue =
        (reportData?.companyNet || 0) -
        companyLoansDeduction +
        companyCredits +
        carried;
      await recordReportMovement(reportWallet, {
        companyID: reportData?.company.id!!,
        createdByID: reportData?.createdBy.id!!,
        data: {
          type: "WITHDRAW",
          for: `${
            companyAdjustmentsText
              ? `سحب كشف شركة رقم ${report.id} (بعد ${companyAdjustmentsText})`
              : `سحب كشف شركة رقم ${report.id}`
          }${carriedText(carried)}`,
          reportID: report.id,
          branchID: data.loggedInUser.branchId,
          paidAmount: companyDue,
          deliveryAgentNet: 0,
          forwardedBranchNet: 0,
          receivingBranchNet: 0,
          insideBranchNet: 0,
          branchNet: 0,
          totalPaidAmount: companyDue,
          approved: false,
          clientNet: 0,
        },
      });
    }

    if (!reportData) {
      throw new AppError("حدث خطأ اثناء عمل الكشف", 500);
    }

    // Send notification to client if report type is client report
    if (data.reportData.type === ReportType.CLIENT) {
      await sendNotification({
        title:
          data.reportData.secondaryType === "RETURNED"
            ? "تم انشاء كشف راجع جديد"
            : "تم انشاء كشف واصل جديد",
        content:
          data.reportData.secondaryType === "RETURNED"
            ? `تم انشاء كشف راجع جديد برقم ${reportData?.id}`
            : `تم انشاء كشف واصل جديد برقم ${reportData?.id}`,
        userID: reportData?.clientReport?.client.id as number,
      });
    }

    // Send notification to delivery agent if report type is delivery agent report
    if (data.reportData.type === ReportType.DELIVERY_AGENT) {
      await sendNotification({
        title: "تم انشاء كشف مندوب جديد",
        content: `تم انشاء كشف جديد برقم ${reportData?.id}`,
        userID: reportData?.deliveryAgentReport?.deliveryAgent.id as number,
      });
    }

    // update orders timeline
    const timelinePromises: Promise<void>[] = [];

    for (const order of orders) {
      if (!order) continue;

      const isClientReport = reportData?.type === "CLIENT";
      const sameBranch =
        reportData?.clientReport?.branch?.id === order.branch?.id;
      const isBaghdad = order.governorate === "BAGHDAD";
      const clientNet = order.clientNet || 0;

      // ⚠️ keep SAME logic (including double increment)
      if (isClientReport && sameBranch) {
        insideOrdersCount += 1;
      }

      total += clientNet;

      if (isClientReport && sameBranch) {
        insideOrdersCount += 1;
        insideTotal += clientNet;
      }

      if (isClientReport && isBaghdad) {
        baghdadTotal += clientNet;
      }

      if (isClientReport && !isBaghdad) {
        otherTotal += clientNet;
      }

      timelinePromises.push(
        ordersRepository.updateOrderTimeline({
          orderID: order.id,
          data: {
            type: "REPORT_CREATE",
            date: reportData?.createdAt,
            old: null,
            new: {
              id: reportData?.id,
              type: reportData?.type as ReportType,
            },
            by: {
              id: data.loggedInUser.id,
              name: data.loggedInUser.name,
            },
            message: `تم انشاء كشف ${localizeReportType(
              reportData?.type,
            )} برقم ${reportData?.id}`,
          },
        }),
      );
    }

    orders.sort((a, b) => {
      const receiptA = a?.receiptNumber?.trim() ?? "";
      const receiptB = b?.receiptNumber?.trim() ?? "";

      // Put missing or empty receipt numbers last.
      if (!receiptA && !receiptB) return 0;
      if (!receiptA) return 1;
      if (!receiptB) return -1;

      return receiptCollator.compare(receiptA, receiptB);
    });

    await Promise.all(timelinePromises);

    reportData.insideOrdersCount = insideOrdersCount;
    reportData.total = total;
    reportData.insideTotal = insideTotal;
    reportData.baghdadTotal = baghdadTotal;
    reportData.otherTotal = otherTotal;

    const pdf = await generateReport(data.reportData.type, reportData, orders);

    return {pdf, reportID: report.id};
  }

  async getAllReports(data: {
    loggedInUser: loggedInUserType;
    filters: ReportsFiltersType;
  }) {
    if (data.loggedInUser.role === "RECEIVING_AGENTS_MANAGER") {
      return getReceivingManagerReports(data.loggedInUser, data.filters);
    }
    if (data.loggedInUser.role === EmployeeRole.RECEIVING_AGENT) {
      return reportsRepository.getReceivingAgentReportsPaginated({
        loggedInUser: data.loggedInUser,
        filters: {
          page: data.filters.page,
          size: data.filters.size,
          secondaryType: data.filters.secondaryType,
        },
      });
    }

    let company: number | undefined;

    if (Object.keys(AdminRole).includes(data.loggedInUser.role)) {
      company = data.filters.company ? +data.filters.company : undefined;
    } else if (data.loggedInUser.companyID) {
      company = data.loggedInUser.companyID;
    }

    // Only show reports of the same branch as the employee
    let branch: number | undefined;
    let repository: number | undefined;
    if (
      data.loggedInUser.role !== EmployeeRole.COMPANY_MANAGER &&
      data.loggedInUser.role !== AdminRole.ADMIN &&
      data.loggedInUser.role !== AdminRole.ADMIN_ASSISTANT &&
      data.loggedInUser.role !== ClientRole.CLIENT &&
      data.loggedInUser.role !== EmployeeRole.CLIENT_ASSISTANT
    ) {
      const employee = await employeesRepository.getEmployee({
        employeeID: data.loggedInUser.id,
      });
      if (!data.loggedInUser.mainRepository) {
        branch = employee?.branch?.id;
      }
      repository = employee?.repository?.id;
      if (
        data.loggedInUser.role === "REPOSITORIY_EMPLOYEE" &&
        employee?.repository?.type === "RETURN"
      ) {
        data.filters.secondaryType = "RETURNED";
      } else if (
        data.loggedInUser.role === "REPOSITORIY_EMPLOYEE" &&
        employee?.repository?.type === "EXPORT"
      ) {
        data.filters.secondaryType = "DELIVERED";
      }
    } else if (data.filters.branch) {
      branch = +data.filters.branch;
    } else {
      branch = undefined;
    }

    let clientID: number | undefined;
    if (data.loggedInUser.role === "CLIENT") {
      clientID = +data.loggedInUser.id;
    } else if (data.filters.clientID) {
      clientID = +data.filters.clientID;
    } else if (data.loggedInUser.role === "CLIENT_ASSISTANT") {
      clientID = +data.loggedInUser.clientId;
    } else {
      clientID = undefined;
    }

    let deliveryAgentID: number | undefined;
    if (data.loggedInUser.role === EmployeeRole.DELIVERY_AGENT) {
      deliveryAgentID = +data.loggedInUser.id;
    } else if (data.filters.deliveryAgentID) {
      deliveryAgentID = +data.filters.deliveryAgentID;
    } else {
      deliveryAgentID = undefined;
    }

    let size = data.filters.size ? +data.filters.size : 10;
    if (size > 500 && data.filters.minified !== true) {
      size = 10;
    }
    let page = 1;
    if (
      data.filters.page &&
      !Number.isNaN(+data.filters.page) &&
      +data.filters.page > 0
    ) {
      page = +data.filters.page;
    }

    const {reports, reportsMetaData, pagesCount} =
      await reportsRepository.getAllReportsPaginated({
        filters: {
          ...data.filters,
          company,
          branch,
          clientID,
          deliveryAgentID,
          size,
          repositoryID: repository,
        },
      });

    return {page, pagesCount, reports, reportsMetaData};
  }

  async getReport(data: {params: {reportID: number}}) {
    const report = await reportsRepository.getReport({
      reportID: data.params.reportID,
    });

    if (report?.deleted) {
      throw new AppError("الكشف المطلوب موجود بسلة المحذوفات", 404);
    }

    return report;
  }

  async fetchPdfFromUrl(url: string): Promise<Buffer> {
    const response = await axios.get(url, {
      responseType: "arraybuffer",
      timeout: 15000,
    });

    return Buffer.from(response.data);
  }

  async getReportReceiptPDF(data: {
    params: {reportID: number};
    loggedInUser: loggedInUserType;
  }) {
    const report = await reportsRepository.getReportForReceipt({
      reportID: data.params.reportID,
      loggedInUser: data.loggedInUser,
    });
    return generateReportReceiptPDF(report);
  }

  async getReportPDF(data: {
    params: {reportID: number};
    loggedInUser?: loggedInUserType;
  }) {
    const reportData = await reportsRepository.getReport({
      reportID: data.params.reportID,
    });

    if (!reportData) {
      throw new AppError("الكشف المطلوب غير موجود", 404);
    }
    if (reportData?.deleted) {
      throw new AppError("الكشف المطلوب موجود بسلة المحذوفات", 404);
    }

    // ===== Permission check =====
    const user = data.loggedInUser;

    if (user && user.role !== "COMPANY_MANAGER" && !user.mainRepository) {
      const isSameBranch = reportData.createdByBrachId === user.branchId;
      const type = reportData.type;

      if (
        (data.loggedInUser?.role === "CLIENT" &&
          type === "CLIENT" &&
          reportData.clientReport?.client.id !== user.id) ||
        (type === "DELIVERY_AGENT" && !isSameBranch) ||
        // His own branch's reports (made by the main branch) and his child branches' reports.
        (type === "BRANCH" &&
          reportData.branchReport?.branch.id !== user.branchId &&
          reportData.branchReport?.branch.parentBranchId !== user.branchId)
      ) {
        throw new AppError("غير مصرح لك بالاطلاع علي هذا الكشف", 400);
      }
    }

    // Offline device: the stored copy is on the internet, generate it here instead.
    if (reportData.url && reportData.type !== "REPOSITORY" && !isOfflineMode) {
      try {
        return await this.fetchPdfFromUrl(reportData.url);
      } catch (err) {
        console.warn("Failed to fetch PDF, regenerating:", reportData.url);
      }
    }
    // ========= Extract orders ==========
    // TODO: fix this
    // @ts-expect-error Fix later
    const orders: Order[] =
      reportData.repositoryReport?.repositoryReportOrders ??
      reportData.branchReport?.branchReportOrders ??
      reportData.clientReport?.clientReportOrders ??
      reportData.deliveryAgentReport?.deliveryAgentReportOrders ??
      reportData.governorateReport?.governorateReportOrders ??
      reportData.companyReport?.companyReportOrders ??
      [];

    if (orders.length === 0) {
      throw new AppError("لا يوجد طلبات", 404);
    }

    const ordersIDs = orders.map((o) => o.id);

    // ========= Fetch orders data ==========
    let ordersData = await ordersRepository.getOrdersByIDForReports({
      ordersIDs,
    });

    // ========= Fetch all timelines in one query ==========
    const timelines = await prisma.orderTimeline.findMany({
      where: {
        type: "PAID_AMOUNT_CHANGE",
        orderId: {in: ordersIDs},
      },
    });

    // ========= Group timelines by order ==========
    const timelineMap = timelines.reduce<Record<string, OrderTimeline[]>>(
      (acc, t) => {
        const id = Number(t.orderId);
        if (!acc[id]) acc[id] = [];
        acc[id].push(t);
        return acc;
      },
      {},
    );

    // Sort each timeline list descending by date (fastest access)
    Object.values(timelineMap).forEach((list) =>
      list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    );

    // ========= Pre-calculate reusable variables ==========
    const type = reportData.type;
    const createdAt = reportData.createdAt!!;

    const branchId = reportData.clientReport?.branch?.id;

    const baghdadCost =
      (type === "CLIENT" && reportData.clientReport?.baghdadDeliveryCost) ||
      (type === "BRANCH" && reportData.branchReport?.baghdadDeliveryCost) ||
      0;

    const governorateCost =
      (type === "CLIENT" &&
        reportData.clientReport?.governoratesDeliveryCost) ||
      (type === "BRANCH" &&
        reportData.branchReport?.governoratesDeliveryCost) ||
      0;

    const deliveryBaseCost =
      type === "DELIVERY_AGENT"
        ? reportData.deliveryAgentReport?.deliveryAgentDeliveryCost || 0
        : 0;

    // ========= Accumulators ==========
    let insideOrdersCount = 0;
    let total = 0;
    let insideTotal = 0;
    let baghdadTotal = 0;
    let otherTotal = 0;

    // ========= Process all orders FAST ==========
    for (const order of ordersData) {
      if (!order) continue;

      const paidBefore = order.paidAmount || 0;
      let newPaidAmount = paidBefore;

      // ==== Find latest paidAmountChange AFTER report created ====
      const tList = timelineMap[order.id];
      if (tList && tList.length) {
        const latest = tList.find((t) => t.createdAt > createdAt);
        if (latest) {
          const val = JSON.parse(latest.old?.toString() || "{}") as {
            value?: number;
          };
          if (val.value !== undefined) newPaidAmount = Number(val.value);
        }
      }

      // ==== Update net amounts only once ====
      order.paidAmount = newPaidAmount;

      if (type === "CLIENT") {
        if (order.governorate === "BAGHDAD") {
          order.clientNet = newPaidAmount - order.deliveryCost;
          total += newPaidAmount - order.deliveryCost;
          baghdadTotal += newPaidAmount - order.deliveryCost;
          if (branchId === order.branch?.id) {
            insideOrdersCount++;
            insideTotal += newPaidAmount - order.deliveryCost;
          }
        } else {
          order.clientNet = newPaidAmount - order.deliveryCost;
          otherTotal += newPaidAmount - order.deliveryCost;
          total += newPaidAmount - order.deliveryCost;
          if (branchId === order.branch?.id) {
            insideOrdersCount++;
            insideTotal += newPaidAmount - order.deliveryCost;
          }
        }
      }

      if (type === "BRANCH") {
        if (order.governorate === "BAGHDAD")
          order.branchNet = newPaidAmount - baghdadCost;
        else order.branchNet = newPaidAmount - governorateCost;
      }

      if (type === "DELIVERY_AGENT") {
        // const weightCost = (order.weight || 0) * 250;
        const deliveryNet = deliveryBaseCost;
        order.deliveryAgentNet = deliveryNet;
        order.companyNet = newPaidAmount - deliveryNet;
      }
    }

    // ========= Assign totals to reportData ==========
    reportData.insideOrdersCount = insideOrdersCount;
    reportData.total = total;
    reportData.insideTotal = insideTotal;
    reportData.baghdadTotal = baghdadTotal;
    reportData.otherTotal = otherTotal;

    // ========= Generate PDF ==========
    const pdf = await generateReport(reportData.type, reportData, ordersData);

    return pdf;
  }

  async getReportClientsPDF(data: {
    params: {reportID: number};
    loggedInUser?: loggedInUserType;
  }) {
    const reportData = await reportsRepository.getReport({
      reportID: data.params.reportID,
    });

    if (!reportData) {
      throw new AppError("الكشف المطلوب غير موجود", 404);
    }
    if (reportData?.deleted) {
      throw new AppError("الكشف المطلوب موجود بسلة المحذوفات", 404);
    }

    const orders =
      reportData.repositoryReport?.repositoryReportOrders ??
      reportData.branchReport?.branchReportOrders ??
      reportData.clientReport?.clientReportOrders ??
      reportData.deliveryAgentReport?.deliveryAgentReportOrders ??
      reportData.governorateReport?.governorateReportOrders ??
      reportData.companyReport?.companyReportOrders ??
      [];

    if (orders.length === 0) {
      throw new AppError("لا يوجد طلبات", 404);
    }

    const ordersIDs = orders.map((o) => o.id);

    const ordersClients = await prisma.order.groupBy({
      by: ["clientId"],
      _count: {
        id: true,
      },
      _sum: {
        clientNet: true,
      },
      where: {
        id: {in: ordersIDs},
        // branchReport: {
        //   some: {
        //     id: data.params.reportID,
        //   },
        // },
      },
    });

    const clientsIds = ordersClients.map((o) => o.clientId);

    const clients = await prisma.client.findMany({
      where: {
        id: {in: clientsIds},
      },
      select: {
        user: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    const clientsWithTotal = ordersClients.map((o) => {
      const client = clients.find((c) => c.user.id === o.clientId);

      return {
        name: client?.user.name,
        clientNet: o._sum.clientNet,
        count: o._count.id,
      };
    });

    // ========= Generate PDF ==========
    const pdf = await generateBranchClientsReport(reportData, clientsWithTotal);

    return pdf;
  }

  async getReportsReportPDF(data: {
    reportsData: ReportsReportPDFCreateType;
    reportsFilters: ReportsFiltersType;
    loggedInUser: loggedInUserType;
  }) {
    let reports: ReturnType<typeof reportReform>[];
    let reportsIDs: number[] = [];
    if (data.reportsData.reportsIDs === "*") {
      reports = (
        await reportsRepository.getAllReportsPaginated({
          filters: {
            ...data.reportsFilters,
            type: data.reportsData.type,
            company: data.loggedInUser.companyID!!,
            size: 5000,
          },
        })
      ).reports as ReturnType<typeof reportReform>[];

      for (const report of reports) {
        if (report) {
          reportsIDs.push(report.id);
        }
      }
    } else {
      reports = await reportsRepository.getReportsByIDs({
        reportsIDs: data.reportsData.reportsIDs,
      });
      // Only the user's own company's reports (the ids come from the request).
      if (data.loggedInUser.companyID) {
        reports = reports.filter(
          (report) => report?.company?.id === data.loggedInUser.companyID,
        );
      }
      reportsIDs = data.reportsData.reportsIDs;
    }

    if (!reports || reports.length === 0) {
      throw new AppError("لا يوجد كشوفات لعمل التقرير", 400);
    }

    // Reports settled together (bulk runs): one summary page (report, party, amount, time).
    // Delivery-agent reports have no other report of reports, so they always get it.
    const summaryType = data.reportsData.type;
    if (
      (data.reportsData.summary || summaryType === "DELIVERY_AGENT") &&
      isSummaryReportType(summaryType)
    ) {
      const typeReports = reports.filter(
        (report): report is NonNullable<typeof report> =>
          !!report && report.type === summaryType && !report.deleted,
      );
      if (typeReports.length === 0) {
        throw new AppError("لا يوجد كشوفات لعمل التقرير", 400);
      }
      return generateReportsSummary({
        type: summaryType,
        reports: typeReports,
        createdBy: data.loggedInUser.name,
      });
    }

    // if (data.reportsData.type === "CLIENT") {
    const reportsData = {
      company: reports[0]?.company,
      companyNet: reports.reduce((acc, report) => {
        if (report) {
          return acc + report.companyNet;
        }
        return acc;
      }, 0),
      clientNet: reports.reduce((acc, report) => {
        if (report) {
          return acc + report.clientNet;
        }
        return acc;
      }, 0),
      baghdadOrdersCount: reports.reduce((acc, report) => {
        if (report) {
          return acc + (report.baghdadOrdersCount || 0);
        }
        return acc;
      }, 0),
      governoratesOrdersCount: reports.reduce((acc, report) => {
        if (report) {
          return acc + (report.governoratesOrdersCount || 0);
        }
        return acc;
      }, 0),
      date: new Date(),
      count: reports.length,
    };
    const pdf = await generateReportsReport(
      data.reportsData.type,
      reportsData,
      reports,
    );
    return pdf;
    // }

    // throw new AppError("لا يمكن عمل تقرير لهذا النوع من التقارير", 400);
  }

  async deliverReport(data: {
    params: {reportID: number};
    loggedInUser: loggedInUserType;
  }) {
    return reportsRepository.deliverReport({
      reportID: data.params.reportID,
      loggedInUser: data.loggedInUser,
    });
  }

  async updateReport(data: {
    params: {reportID: number};
    loggedInUser: loggedInUserType;
    reportData: ReportUpdateType;
  }) {
    const isClient =
      data.loggedInUser.role === "CLIENT" ||
      data.loggedInUser.role === "CLIENT_ASSISTANT";
    if (data.reportData.confirmed === false && isClient) {
      throw new AppError("لا يمكنك إلغاء تأكيد التقرير", 400);
    }

    if (
      isClient &&
      (data.reportData.confirmed !== true ||
        data.reportData.status !== undefined ||
        data.reportData.repositoryID !== undefined)
    ) {
      throw new AppError("يمكن للعميل تأكيد استلام الكشف فقط", 403);
    }

    // Check ownership with a normal query (same filters as the client's reports list).
    // A relation filter (clientReport.clientId) inside update's unique `where` did not
    // match for clients, so the update itself only keeps the scalar `deleted` check.

    if (isClient) {
      const owned = await prisma.report.findFirst({
        where: {
          id: data.params.reportID,
          deleted: false,
          ...reportReceiptScope(data.loggedInUser),
        },
        select: {id: true},
      });

      if (!owned) {
        throw new AppError("الكشف غير موجود أو لا يخص حسابك", 404);
      }
    }
    // Receiving agents manager: confirms a client report the client did not
    // confirm, only for the unconfirmed client reports of his branch.
    let confirmedForClientID: number | undefined;
    if (data.loggedInUser.role === "RECEIVING_AGENTS_MANAGER") {
      if (
        data.reportData.confirmed !== true ||
        data.reportData.status !== undefined ||
        data.reportData.repositoryID !== undefined
      ) {
        throw new AppError("يمكن لمدير مندوبي الاستلام تأكيد استلام الكشف فقط", 403);
      }
      const report = await prisma.report.findFirst({
        where: {
          id: data.params.reportID,
          ...receivingManagerReportWhere(data.loggedInUser),
        },
        select: {id: true, clientReport: {select: {clientId: true}}},
      });
      if (!report) {
        throw new AppError("الكشف غير موجود أو تم استلامه أو ليس ضمن فرعك", 404);
      }
      confirmedForClientID = report.clientReport?.clientId;
    }

    const scope = isClient ? {deleted: false} : undefined;
    if (confirmedForClientID) {
      let updated;
      try {
        updated = await reportsRepository.updateReport({
          reportID: data.params.reportID,
          reportData: data.reportData,
          // Not if the client confirmed it meanwhile
          scope: {deleted: false, confirmed: false},
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === "P2025"
        ) {
          throw new AppError("تم استلام هذا الكشف مسبقاً", 409);
        }
        throw error;
      }
      // The client sees who received the report for him
      void sendNotification({
        userID: confirmedForClientID,
        title: `تم تأكيد استلام الكشف رقم ${data.params.reportID}`,
        content: `أكده ${data.loggedInUser.name} (مدير مندوبي الاستلام) نيابةً عنك`,
      });
      return updated;
    }
    try {
      return await reportsRepository.updateReport({
        reportID: data.params.reportID,
        reportData: data.reportData,
        scope,
      });
    } catch (error) {
      if (
        isClient &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2025"
      ) {
        throw new AppError("الكشف غير موجود أو لا يخص حسابك", 404);
      }
      throw error;
    }
  }

  async deleteReport(data: {params: {reportID: number}}) {
    await reportsRepository.deleteReport({
      reportID: data.params.reportID,
    });
  }

  async deactivateReport(data: {
    params: {reportID: number};
    loggedInUser: loggedInUserType;
  }) {
    const {reportID} = data.params;
    const {id: userId, name} = data.loggedInUser;

    const report = await prisma.report.findUnique({
      where: {
        id: data.params.reportID,
      },
      select: {
        type: true,
      },
    });

    if (!report) return;

    // if (
    //   !data.loggedInUser.showTreatury &&
    //   (report?.type === "CLIENT" || report?.type === "BRANCH")
    // ) {
    //   throw new AppError("ليس لديك صلاحية", 403);
    // }

    if (data.loggedInUser.role !== "COMPANY_MANAGER") {
      if (
        (report?.type === "CLIENT" &&
          !data.loggedInUser.permissions.includes("DELETE_CLIENT_REPORT")) ||
        (report?.type === "EMPLOYEE" &&
          !data.loggedInUser.permissions.includes("DELETE_EMPLOYEE_REPORT")) ||
        (report?.type === "BRANCH" &&
          !data.loggedInUser.permissions.includes("DELETE_BRANCH_REPORT")) ||
        (report?.type === "COMPANY" &&
          !data.loggedInUser.permissions.includes("DELETE_COMPANY_REPORT")) ||
        (report?.type === "DELIVERY_AGENT" &&
          !data.loggedInUser.permissions.includes(
            "DELETE_DELIVERY_AGENT_REPORT",
          )) ||
        (report?.type === "REPOSITORY" &&
          !data.loggedInUser.permissions.includes("DELETE_REPOSITORY_REPORT"))
      ) {
        throw new AppError("ليس لديك صلاحيه", 400);
      }
    }

    const deletedReport = await reportsRepository.deactivateReport({
      reportID,
      deletedByID: userId,
    });

    if (!deletedReport) return;

    const orders = this.extractOrders(deletedReport);

    // One insert for all the orders (was one query per order, all at once).
    if (orders.length > 0) {
      await ordersRepository.createOrderTimelines(
        orders.map((order: {id: string; receiptNumber: string}) => ({
          orderID: order.id,
          data: {
            type: "REPORT_DELETE",
            date: deletedReport.updatedAt || new Date(),
            old: {
              id: reportID,
              type: deletedReport.type,
            },
            new: null,
            by: {id: userId, name},
            message: `تم حذف كشف ${localizeReportType(
              deletedReport.type,
            )} برقم ${reportID}`,
          },
        })),
      );
    }
    await this.handleNotifications(deletedReport);
  }

  async reactivateReport(data: {params: {reportID: number}}) {
    const report = await reportsRepository.reactivateReport({
      reportID: data.params.reportID,
    });

    // Send notification to client if report type is client report
    if (report?.type === ReportType.CLIENT) {
      await sendNotification({
        title: "تم استعادة كشف",
        content: `تم استعادة الكشف برقم ${report.id}`,
        userID: report.clientReport?.client.id as number,
      });
    }

    // Send notification to delivery agent if report type is delivery agent report
    if (report?.type === ReportType.DELIVERY_AGENT) {
      await sendNotification({
        title: "تم استعادة كشف",
        content: `تم استعادة الكشف برقم ${report.id}`,
        userID: report.deliveryAgentReport?.deliveryAgent.id as number,
      });
    }
  }
}
