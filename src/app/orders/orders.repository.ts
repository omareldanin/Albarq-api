import {
  findActiveStoreBranchCost,
  resolveBranchCost,
  totalBranchCost,
} from "../clientDeliveryCost/branchCostResolver";
import {
  Governorate,
  OrderStatus,
  Prisma,
  ReportType,
  type SecondaryStatus,
} from "@prisma/client";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import type {loggedInUserType} from "../../types/user";
import type {ReportCreateOrdersFiltersType} from "../reports/reports.dto";
import type {
  OrderCreateType,
  OrderTimelineFiltersType,
  OrderTimelinePieceType,
  OrderUpdateType,
  OrdersFiltersType,
  OrdersStatisticsFiltersType,
} from "./orders.dto";
import {
  minifiedOrderReform,
  minifiedOrderSelect,
  // mobileOrderReform,
  orderReform,
  orderReformApiKey,
  orderSelect,
  orderSelectApiKey,
  orderTimelineReform,
  orderTimelineSelect,
  statisticsReformed,
  statisticsReformedV2,
} from "./orders.responses";
import {io} from "../../server";
import {MessagesController} from "../messages/messages.controller";
import crypto from "crypto";
import {redis} from "../../lib/redis";
import {calculatePagesCount, calculateSkip} from "../../lib/pagination";
import {reportsOrderReform, reportsOrderSelect} from "./reportsOrders.response";
import pLimit from "p-limit";
import {createOrderWhereRewriter, splitCompanyOr} from "./helpers/fastOrderWhere";

const messageController = new MessagesController();

let counter = 0;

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
const clean = (v: unknown): string | undefined => {
  if (v === null || v === undefined) return undefined;

  const s = String(v).trim();

  if (!s || ["nan", "undefined", "null"].includes(s.toLowerCase())) {
    return undefined;
  }

  return s;
};

export class OrdersRepository {
  generateRandomId() {
    const now = new Date(
      new Date().toLocaleString("en-US", {timeZone: "Asia/Baghdad"}),
    );

    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    const datePart = `${month}${day}`;

    // Use last 3 digits of timestamp → more space for counter
    const ts = Date.now().toString().slice(-3);

    // 2-digit counter (00–99)
    counter = (counter + 1) % 100;

    const ctr = String(counter).padStart(2, "0");

    // Final ID → same length as before
    return `${datePart}${ts}${ctr}`;
  }

  clientReportFilter = (
    secondaryType: "DELIVERED" | "RETURNED" | undefined,
    hasReport: boolean,
  ): Prisma.OrderWhereInput => {
    // specific type → one flag
    if (secondaryType === "DELIVERED") {
      return {hasDeliveredClientReport: hasReport};
    }
    if (secondaryType === "RETURNED") {
      return {hasReturnedClientReport: hasReport};
    }

    // no type specified → "any type"
    return hasReport
      ? // has ANY non-deleted client report → either flag true
        {
          OR: [
            {hasDeliveredClientReport: true},
            {hasReturnedClientReport: true},
          ],
        }
      : // has NO non-deleted client report → both flags false
        {
          hasDeliveredClientReport: false,
          hasReturnedClientReport: false,
        };
  };

  flagFieldFor = (
    orderType: string | undefined,
    forChilds: boolean | undefined,
  ):
    | "hasMainReceivedReport"
    | "hasMainForwardedReport"
    | "hasChildReceivedReport"
    | "hasChildForwardedReport" => {
    const isChild = !!forChilds;
    const isReceived = orderType === "received";

    if (isChild) {
      return isReceived ? "hasChildReceivedReport" : "hasChildForwardedReport";
    }
    return isReceived ? "hasMainReceivedReport" : "hasMainForwardedReport";
  };

  getBranchReportFilter(value?: string | null): Prisma.OrderWhereInput {
    switch (value) {
      case "1":
      case "true":
        return {
          OR: [
            {hasMainReceivedReport: true},
            {hasMainForwardedReport: true},
            {hasChildReceivedReport: true},
            {hasChildForwardedReport: true},
          ],
        };

      case "0":
      case "false":
        return {
          hasMainReceivedReport: false,
          hasMainForwardedReport: false,
          hasChildReceivedReport: false,
          hasChildForwardedReport: false,
        };

      case "received":
        return {
          OR: [{hasMainReceivedReport: true}, {hasChildReceivedReport: true}],
        };

      case "without_received":
        return {
          hasMainReceivedReport: false,
          hasChildReceivedReport: false,
        };

      case "forwarded":
        return {
          OR: [{hasMainForwardedReport: true}, {hasChildForwardedReport: true}],
        };

      case "without_forwarded":
        return {
          hasMainForwardedReport: false,
          hasChildForwardedReport: false,
        };

      default:
        return {};
    }
  }

  hashFilters(filters: OrdersStatisticsFiltersType) {
    return crypto
      .createHash("sha1")
      .update(JSON.stringify(filters))
      .digest("hex");
  }

  stripEmpty = (conditions: any[]): any[] =>
    conditions.filter((c) => {
      if (!c || typeof c !== "object") return false;
      const keys = Object.keys(c);
      if (keys.length === 0) return false;
      if (keys.length === 1 && (c.AND?.length === 0 || c.OR?.length === 0))
        return false;
      // drop empty relation filters like {timeline: {}}
      if (
        keys.length === 1 &&
        typeof c[keys[0]] === "object" &&
        c[keys[0]] !== null &&
        Object.keys(c[keys[0]]).length === 0
      )
        return false;
      return true;
    });

  async generateUniqueOrderId() {
    while (true) {
      const id = this.generateRandomId();

      const exists = await prisma.order.findUnique({
        where: {id},
      });

      if (!exists) return id;
    }
  }

  async getDeliverCost(
    clientId: number,
    governorate: Governorate,
    branchId: number,
    storeId?: number | null,
  ) {
    let deliveryCost = 0;

    const client = await prisma.client.findUnique({
      where: {
        id: clientId,
      },
      select: {
        governoratesDeliveryCosts: true,
        branchId: true,
        activeProfit: true,
      },
    });

    if (!client) {
      throw new AppError("العميل غير موجود", 400);
    }

    // A store with its own active branch cost overrides the client's settings.
    const storeBranchCost = await findActiveStoreBranchCost(storeId, branchId);
    if (storeBranchCost) {
      return totalBranchCost(storeBranchCost);
    }

    // When profit is active, cost = sum of the branch-cost profits for this branch
    if (client.activeProfit) {
      const branchCost = await prisma.clientBranchCost.findUnique({
        where: {
          clientId_branchId: {clientId: clientId, branchId: branchId},
        },
        select: {
          deliveryAgentProfit: true,
          mainBranchProfit: true,
          forwardedBranchProfit: true,
          receivingBranchProfit: true,
        },
      });

      if (branchCost) {
        deliveryCost =
          branchCost.deliveryAgentProfit +
          branchCost.mainBranchProfit +
          branchCost.forwardedBranchProfit +
          branchCost.receivingBranchProfit;
      }

      return deliveryCost;
    }

    // Otherwise, fall back to governorate-based cost
    const governoratesDeliveryCosts = client.governoratesDeliveryCosts as {
      governorate: Governorate;
      cost: number;
    }[];

    if (governoratesDeliveryCosts) {
      deliveryCost =
        governoratesDeliveryCosts.find(
          (governorateDeliveryCost: {
            governorate: Governorate;
            cost: number;
          }) => {
            return governorateDeliveryCost.governorate === governorate;
          },
        )?.cost || 0;
    }

    return deliveryCost;
  }

  async getProfits(order: ReturnType<typeof orderReform>) {
    let insideProfit = 0,
      forwardedProfit = 0,
      receivingBranchNet = 0,
      deliveryAgentCost = 0;

    deliveryAgentCost = order?.deliveryAgent?.deliveryCost || 0;

    if (order?.branch?.id === order?.client.branchId) {
      insideProfit = (order?.deliveryCost ?? 0) - deliveryAgentCost;
    } else if (
      order?.forwarded &&
      order?.forwardedFromId &&
      order.forwardedFromId !== order.company.id
    ) {
      const company = await prisma.company.findUnique({
        where: {
          id: order?.forwardedFromId,
        },
        select: {
          governoratesDeliveryCosts: true,
        },
      });

      const branchsCost = await prisma.branch.findUnique({
        where: {id: order.branch?.id},
        select: {
          id: true,
          receivingDeliveryCosts: true,
          forwardedDeliveryCosts: true,
        },
      });

      const receivingDeliveryCosts = branchsCost?.forwardedDeliveryCosts as {
        governorate: Governorate;
        cost: number;
      }[];

      const forwardedDeliveryCosts = company?.governoratesDeliveryCosts as {
        governorate: Governorate;
        cost: number;
      }[];

      receivingBranchNet =
        receivingDeliveryCosts?.find(
          (governorateDeliveryCost: {
            governorate: Governorate;
            cost: number;
          }) => {
            return governorateDeliveryCost.governorate === order?.governorate;
          },
        )?.cost ?? 0;

      forwardedProfit =
        forwardedDeliveryCosts?.find(
          (governorateDeliveryCost: {
            governorate: Governorate;
            cost: number;
          }) => {
            return governorateDeliveryCost.governorate === order?.governorate;
          },
        )?.cost ?? 0;
    } else if (order?.branch?.id !== order?.client.branchId) {
      const client = await prisma.client.findUnique({
        where: {
          id: order?.client.id,
        },
        select: {
          activeProfit: true,
          branchCosts: {
            where: {
              branchId: order?.branch?.id,
            },
          },
        },
      });
      const storeBranchCost = await findActiveStoreBranchCost(
        order?.store?.id,
        order?.branch?.id,
      );
      const branchCost =
        storeBranchCost ??
        (client?.activeProfit ? client.branchCosts[0] : undefined);
      if (branchCost) {
        forwardedProfit =
          branchCost.deliveryAgentProfit +
          branchCost.mainBranchProfit +
          branchCost.receivingBranchProfit;

        receivingBranchNet =
          branchCost.deliveryAgentProfit + branchCost.receivingBranchProfit;
      } else {
        const branchIds = [order?.branch?.id, order?.client.branchId].filter(
          (id): id is number => id != null,
        );

        const branchsCost = branchIds.length
          ? await prisma.branch.findMany({
              where: {id: {in: branchIds}},
              select: {
                id: true,
                receivingDeliveryCosts: true,
                forwardedDeliveryCosts: true,
              },
            })
          : [];

        const receivingDeliveryCosts = branchsCost.find(
          (b) => b.id === order?.branch?.id,
        )?.forwardedDeliveryCosts as {
          governorate: Governorate;
          cost: number;
        }[];

        const forwardedDeliveryCosts = branchsCost.find(
          (b) => b.id === order?.client.branchId,
        )?.receivingDeliveryCosts as {
          governorate: Governorate;
          cost: number;
        }[];

        receivingBranchNet =
          receivingDeliveryCosts?.find(
            (governorateDeliveryCost: {
              governorate: Governorate;
              cost: number;
            }) => {
              return governorateDeliveryCost.governorate === order?.governorate;
            },
          )?.cost ?? 0;

        forwardedProfit =
          forwardedDeliveryCosts?.find(
            (governorateDeliveryCost: {
              governorate: Governorate;
              cost: number;
            }) => {
              return governorateDeliveryCost.governorate === order?.governorate;
            },
          )?.cost ?? 0;
      }
    }
    return {
      deliveryAgentCost,
      forwardedProfit,
      receivingBranchNet,
      insideProfit,
    };
  }

  async createOrder(data: {
    companyID: number;
    clientID: number;
    loggedInUser: loggedInUserType;
    orderData: OrderCreateType;
  }) {
    let weight = (data.orderData.weight as number) || 0;
    let status: OrderStatus = "REGISTERED";
    let secondaryStatus: SecondaryStatus = "WITH_CLIENT";
    let receivingBranchId: number | undefined = undefined;
    let forwardedBranchId: number | undefined = undefined;

    const client = await prisma.client.findUnique({
      where: {
        id: data.clientID,
      },
      select: {
        governoratesDeliveryCosts: true,
        branchId: true,
        activeProfit: true,
      },
    });

    const branch = await prisma.branch.findUnique({
      where: {
        id: data.orderData.branchID,
      },
      select: {
        id: true,
        isChild: true,
        parentBranchId: true,
      },
    });

    if (!client) {
      throw new AppError("العميل غير موجود", 400);
    }

    if (
      data.loggedInUser.role !== "CLIENT" &&
      data.loggedInUser.role !== "CLIENT_ASSISTANT"
    ) {
      if (data.loggedInUser.mainRepository) {
        const repository = await prisma.repository.findFirst({
          where: {
            type: "EXPORT",
            branch: {
              id: data.orderData.branchID,
            },
          },
          select: {
            id: true,
          },
        });

        if (!repository) {
          throw new AppError("لا يوجد مخزن فرز مرتبط بالفرع", 404);
        }
        receivingBranchId = data.orderData.branchID;
        forwardedBranchId = client?.branchId || undefined;

        data.orderData.repositoryID = repository.id;
        secondaryStatus = "IN_CAR";
        status = "IN_GOV_REPOSITORY";
      } else {
        if (data.orderData.branchID === client.branchId) {
          const repository = await prisma.repository.findFirst({
            where: {
              type: "EXPORT",
              branch: {
                id: data.orderData.branchID,
              },
            },
            select: {
              id: true,
            },
          });
          data.orderData.repositoryID = repository?.id;
          secondaryStatus = "IN_REPOSITORY";
          status = "IN_GOV_REPOSITORY";
        } else {
          const repository = await prisma.repository.findFirst({
            where: {
              type: "EXPORT",
              mainRepository: true,
              companyId: data.companyID,
            },
            select: {
              id: true,
            },
          });
          receivingBranchId = data.orderData.branchID;
          forwardedBranchId = client?.branchId || undefined;

          data.orderData.repositoryID = repository?.id;
          secondaryStatus = "IN_CAR";
          status = "IN_MAIN_REPOSITORY";
        }
      }
    }

    // Calculate delivery cost
    const costBranchId = branch?.isChild
      ? branch.parentBranchId!!
      : data.orderData.branchID!!;
    // A store with its own active branch cost overrides the client's settings.
    const storeBranchCost = await findActiveStoreBranchCost(
      data.orderData.storeID,
      costBranchId,
    );
    let deliveryCost = storeBranchCost
      ? totalBranchCost(storeBranchCost)
      : await this.getDeliverCost(
          data.clientID,
          data.orderData.governorate,
          costBranchId,
        );

    const governoratesDeliveryCosts = client.governoratesDeliveryCosts as {
      governorate: Governorate;
      cost: number;
    }[];

    if (governoratesDeliveryCosts && !client.activeProfit && !storeBranchCost) {
      deliveryCost =
        governoratesDeliveryCosts.find(
          (governorateDeliveryCost: {
            governorate: Governorate;
            cost: number;
          }) => {
            return (
              governorateDeliveryCost.governorate === data.orderData.governorate
            );
          },
        )?.cost || 0;
    }

    let randomId = await this.generateUniqueOrderId();

    if (data.orderData.forwardedCompanyID) {
      secondaryStatus = "SEND_TO_COMPANY";
      status = "IN_MAIN_REPOSITORY";
    }
    // Create order
    const createdOrder = await prisma.order.create({
      data: {
        id: randomId,
        totalCost: data.orderData.totalCost,
        deliveryCost: deliveryCost,
        quantity: data.orderData.quantity,
        weight: weight,
        recipientName: data.orderData.recipientName,
        recipientPhones: data.orderData.recipientPhones
          ? data.orderData.recipientPhones
          : data.orderData.recipientPhone
            ? [data.orderData.recipientPhone]
            : undefined,
        receiptNumber: clean(data.orderData.receiptNumber) ?? String(randomId),
        recipientAddress: clean(data.orderData.recipientAddress) ?? "",
        clientNotes: data.orderData.notes,
        details: data.orderData.details,
        deliveryType: data.orderData.deliveryType,
        printed: data.orderData.clientOrderReceiptId ? true : false,
        receivedBranchId: receivingBranchId || undefined,
        forwardedBranchId: forwardedBranchId || undefined,
        clientOrderReceipt: data.orderData.clientOrderReceiptId
          ? {
              connect: {
                id: +data.orderData.clientOrderReceiptId,
              },
            }
          : undefined,
        governorate: data.orderData.governorate,
        branch: data.orderData.branchID
          ? {
              connect: {
                id: data.orderData.branchID,
              },
            }
          : undefined,
        repository: data.orderData.repositoryID
          ? {
              connect: {
                id: data.orderData.repositoryID,
              },
            }
          : undefined,
        location: {
          connect: {
            id: data.orderData.locationID,
          },
        },
        store: {
          connect: {
            id: data.orderData.storeID,
          },
        },
        company: {
          connect: {
            id: data.orderData.forwardedCompanyID
              ? data.orderData.forwardedCompanyID
              : data.companyID,
          },
        },
        forwardedFrom: data.orderData.forwardedCompanyID
          ? {
              connect: {
                id: data.companyID,
              },
            }
          : undefined,
        forwarded: data.orderData.forwardedCompanyID ? true : false,
        forwardedBy: data.orderData.forwardedCompanyID
          ? {
              connect: {
                id: data.loggedInUser.id,
              },
            }
          : undefined,
        forwardedAt: data.orderData.forwardedCompanyID ? new Date() : undefined,
        client: {
          connect: {
            id: data.clientID,
          },
        },
        ordersInquiryEmployees: data.orderData.inquiryEmployeesIDs
          ? {
              create: data.orderData.inquiryEmployeesIDs?.map((id) => {
                return {
                  inquiryEmployee: {
                    connect: {
                      id: id,
                    },
                  },
                };
              }),
            }
          : undefined,
        confirmed: data.orderData.confirmed,
        receivedAt: data.orderData.confirmed ? new Date() : undefined,
        status: status,
        secondaryStatus: secondaryStatus,
        deliveryAgent: undefined,
        orderProducts: undefined,
      },
      select: orderSelect,
    });

    await prisma.chat.create({
      data: {
        orderId: createdOrder.id,
        numberOfMessages: 0,
      },
    });

    return orderReform(createdOrder);
  }

  async createPaperOrder(data: {
    companyID: number;
    clientID: number;
    loggedInUser: loggedInUserType;
    orderData: {
      receiptNumber: string;
      governorate?: Governorate;
      branchID?: number;
      locationID: number;
      storeID: number;
    };
  }) {
    let randomId = await this.generateUniqueOrderId();

    const createdOrder = await prisma.order.create({
      data: {
        id: randomId,
        totalCost: 0,
        deliveryCost: 0,
        quantity: 0,
        weight: 0,
        recipientName: "افتراضي",
        recipientPhones: [],
        receiptNumber: data.orderData.receiptNumber,
        recipientAddress: "",
        clientNotes: "",
        details: "",
        deliveryType: "NORMAL",
        printed: true,
        governorate: data.orderData.governorate || "BAGHDAD",
        branch: data.orderData.branchID
          ? {
              connect: {
                id: data.orderData.branchID,
              },
            }
          : undefined,
        location: {
          connect: {
            id: data.orderData.locationID,
          },
        },
        store: {
          connect: {
            id: data.orderData.storeID,
          },
        },
        company: {
          connect: {
            id: data.companyID,
          },
        },
        client: {
          connect: {
            id: data.clientID,
          },
        },
        confirmed: false,
        receivedAt: undefined,
        status: "READY_TO_SEND",
        secondaryStatus: "WITH_CLIENT",
        deliveryAgent: undefined,
        orderProducts: undefined,
      },
      select: orderSelect,
    });

    await prisma.chat.create({
      data: {
        orderId: createdOrder.id,
        numberOfMessages: 0,
      },
    });

    return orderReform(createdOrder);
  }

  async getAllOrdersPaginated(data: {
    filters: OrdersFiltersType | ReportCreateOrdersFiltersType;
    loggedInUser: loggedInUserType | undefined;
    forReport?: boolean;
    additionalWhere?: Prisma.OrderWhereInput;
  }) {
    let startDate = new Date();
    let endDate = new Date();
    let childBranchs: number[] = [];
    if (data.filters.startDate) {
      startDate = new Date(data.filters.startDate);
      startDate.setUTCDate(startDate.getUTCDate() - 1);
      startDate.setHours(21, 0, 0, 0);
    }
    if (data.filters.endDate) {
      endDate = new Date(data.filters.endDate);
      endDate.setHours(21, 0, 0, 0);
    }

    let deliveryStartDate = new Date();
    let deliveryEndDate = new Date();

    if (data.filters.startDeliveryDate) {
      deliveryStartDate = new Date(data.filters.startDeliveryDate);
    }
    if (data.filters.endDeliveryDate) {
      deliveryEndDate = new Date(data.filters.endDeliveryDate);
    }
    if (data.filters.branchID) {
      const branchs = await prisma.branch.findMany({
        where: {
          parentBranchId: data.filters.branchID,
        },
        select: {
          id: true,
        },
      });
      childBranchs = branchs.map((b) => b.id);
    }
    const branchScope = [data.filters.branchID, ...childBranchs].filter(
      (id): id is number => id != null,
    );

    let where: Prisma.OrderWhereInput =
      data.loggedInUser?.role === "INQUIRY_EMPLOYEE"
        ? ({
            AND: [
              // Search by receiptNumber, recipientName, recipientPhone, recipientAddress
              {
                OR: [
                  {
                    receiptNumber: data.filters.search
                      ? data.filters.search
                      : undefined,
                  },
                  {
                    recipientName: {
                      contains: data.filters.search,
                      mode: "insensitive",
                    },
                  },
                  {
                    recipientPhones: data.filters.search
                      ? {
                          has: data.filters.search,
                        }
                      : undefined,
                  },
                  {
                    recipientAddress: {
                      contains: data.filters.search,
                      mode: "insensitive",
                    },
                  },
                ],
              },
              data.filters.inquiryCompaniesIDs
                ? {
                    companyId: data.filters.companyID,
                    forwardedFromId: {in: data.filters.inquiryCompaniesIDs},
                  }
                : {
                    OR: data.filters.notForwared
                      ? [
                          {
                            companyId: data.filters.companyID,
                          },
                        ]
                      : data.filters.forwarededTo
                        ? [
                            {
                              forwardedFromId: data.filters.companyID,
                            },
                          ]
                        : data.filters.forwarded &&
                            data.filters.forwardedFromID !== undefined
                          ? [
                              {
                                forwardedFromId: data.filters.companyID,
                              },
                            ]
                          : [
                              {
                                companyId: data.filters.companyID,
                              },
                              {
                                forwardedFromId:
                                  data.filters.forwarded &&
                                  data.filters.forwardedFromID === undefined
                                    ? undefined
                                    : data.filters.companyID,
                              },
                            ],
                  },

              {
                deleted: data.filters.deleted,
              },
              // Filter by orderID
              {
                id: data.filters.orderID,
              },
              {
                confirmed: data.filters.confirmed,
              },
              {
                processed: data.filters.processed,
              },
              {
                processingStatus: data.filters.processingStatus,
              },
              {
                status: data.filters.statuses
                  ? {in: data.filters.statuses}
                  : undefined,
              },
              {
                status: data.filters.status,
              },
              {
                governorate: data.filters.inquiryGovernorates
                  ? {
                      in: data.filters.inquiryGovernorates,
                    }
                  : data.filters.governorate,
              },
              {
                governorate: data.filters.governorate,
              },
              // Filter by notes
              {
                notes: data.filters.notes,
              },
              {
                branchId: data.filters.orderType
                  ? undefined
                  : data.filters.inquiryBranchesIDs
                    ? {
                        in: data.filters.inquiryBranchesIDs,
                      }
                    : data.loggedInUser.mainRepository
                      ? undefined
                      : data.loggedInUser.branchId,
              },
              {
                branchId: data.filters.orderType
                  ? undefined
                  : data.filters.branchID,
              },
              {
                clientId: data.filters.clientID,
              },
              {
                deliveryAgentId: data.filters.deliveryAgentID,
              },
              {
                storeId: data.filters.inquiryStoresIDs
                  ? {
                      in: data.filters.inquiryStoresIDs,
                    }
                  : undefined,
              },
              {
                storeId: data.filters.storeID,
              },
              {
                locationId: data.filters.locationID,
              },
              // Filter by startDate
              {
                createdAt: data.filters.startDate
                  ? {
                      gt: startDate,
                    }
                  : undefined,
              },
              // Filter by endDate
              {
                createdAt: data.filters.endDate
                  ? {
                      lt: endDate,
                    }
                  : undefined,
              },
              // Filter by status update time (تاريخ تحديث الحالة من / إلى, with the time)
              {
                updatedAt:
                  data.filters.statusUpdatedFrom || data.filters.statusUpdatedTo
                    ? {
                        gte: data.filters.statusUpdatedFrom,
                        lte: data.filters.statusUpdatedTo,
                      }
                    : undefined,
              },
              {
                // gte deliveryDate day start time (00:00:00) and lte deliveryDate day end time (23:59:59)
                updatedAt: data.filters.deliveryDate
                  ? {
                      gte: new Date(
                        new Date(data.filters.deliveryDate).setHours(
                          0,
                          0,
                          0,
                          0,
                        ),
                      ),
                      lte: new Date(
                        new Date(data.filters.deliveryDate).setHours(
                          23,
                          59,
                          59,
                          999,
                        ),
                      ),
                    }
                  : undefined,
              },
              {
                locationId: data.filters.inquiryLocationsIDs
                  ? {
                      in: data.filters.inquiryLocationsIDs,
                    }
                  : undefined,
              },
              {
                deliveryAgentId: data.filters.inquiryDeliveryAgentsIDs
                  ? {
                      in: data.filters.inquiryDeliveryAgentsIDs,
                    }
                  : undefined,
              },
              {
                AND: [
                  data.filters.clientReport === "true"
                    ? this.clientReportFilter(
                        data.filters.delivered &&
                          data.filters.orderType === "forwarded"
                          ? "DELIVERED"
                          : data.filters.reportSecondaryStatus,
                        true,
                      )
                    : {},

                  data.filters.clientReport === "false"
                    ? this.clientReportFilter(
                        data.filters.delivered
                          ? "DELIVERED"
                          : data.filters.reportSecondaryStatus,
                        false,
                      )
                    : {},
                ],
              },
              // Filter by branchReport
              this.getBranchReportFilter(data.filters.branchReport),
              // Filter by deliveryAgentReport
              {
                AND: [
                  {
                    AND:
                      data.filters.deliveryAgentReport === "true"
                        ? [
                            {deliveryAgentReport: {isNot: null}},
                            {
                              deliveryAgentReport: {
                                report: {deleted: false},
                              },
                            },
                          ]
                        : undefined,
                  },
                  {
                    OR:
                      data.filters.deliveryAgentReport === "false"
                        ? [
                            {deliveryAgentReport: {is: null}},
                            {
                              deliveryAgentReport: {
                                report: {deleted: true},
                              },
                            },
                          ]
                        : undefined,
                  },
                ],
              },
              {
                forwardedBranchId:
                  data.filters.orderType === "forwarded"
                    ? data.filters.branchID
                    : undefined,
              },
              {
                receivedBranchId:
                  data.filters.orderType === "received"
                    ? data.filters.branchID
                    : undefined,
              },
              {
                OR: [
                  {
                    branchId: data.filters.inquiryBranchesIDs
                      ? {in: data.filters.inquiryBranchesIDs}
                      : undefined,
                  },
                  {
                    forwardedBranchId:
                      data.filters.orderType === "forwarded" &&
                      data.filters.inquiryBranchesIDs
                        ? {in: data.filters.inquiryBranchesIDs}
                        : data.filters.orderType === "forwarded"
                          ? {not: null}
                          : undefined,
                  },
                  {
                    receivedBranchId:
                      data.filters.orderType === "receiving" &&
                      data.filters.inquiryBranchesIDs
                        ? {in: data.filters.inquiryBranchesIDs}
                        : data.filters.orderType === "receiving"
                          ? {not: null}
                          : undefined,
                  },
                ],
              },
            ],
          } satisfies Prisma.OrderWhereInput)
        : ({
            AND: [
              // Search by receiptNumber, recipientName, recipientPhone, recipientAddress
              {
                OR: [
                  {
                    receiptNumber: data.filters.search
                      ? data.filters.search
                      : undefined,
                  },
                  {
                    recipientName: {
                      contains: data.filters.search,
                      mode: "insensitive",
                    },
                  },
                  {
                    recipientPhones: data.filters.search
                      ? {
                          has: data.filters.search,
                        }
                      : undefined,
                  },
                  {
                    recipientAddress: {
                      contains: data.filters.search,
                      mode: "insensitive",
                    },
                  },
                ],
              },
              {
                OR: data.filters.notForwared
                  ? [
                      {
                        companyId: data.filters.companyID,
                      },
                    ]
                  : data.filters.forwarededTo
                    ? [
                        {
                          forwardedFromId: data.filters.companyID,
                        },
                      ]
                    : data.filters.forwarded &&
                        data.filters.forwardedFromID !== undefined
                      ? [
                          {
                            forwardedFromId: data.filters.companyID,
                          },
                        ]
                      : data.filters.forwardedFromID
                        ? [{forwardedFromId: data.filters.forwardedFromID}]
                        : data.filters.forwarededForReport
                          ? [
                              {
                                companyId: data.loggedInUser?.companyID!!,
                                forwardedFromId: data.filters.companyID,
                                forwarded: true,
                              },
                            ]
                          : [
                              {
                                companyId: data.filters.companyID,
                              },
                              {
                                forwardedFromId: data.filters
                                  .inquiryCompaniesIDs
                                  ? {
                                      in: [
                                        ...data.filters.inquiryCompaniesIDs,
                                        //   data.filters.companyID as number
                                      ],
                                    }
                                  : data.filters.forwarded &&
                                      data.filters.forwardedFromID === undefined
                                    ? undefined
                                    : data.filters.companyID,
                              },
                            ],
              },
              // Filter by companyID
              {
                confirmed: data.filters.confirmed,
              },
              {
                processingStatus: data.filters.processingStatus,
              },
              // Filter by orderID
              {
                id: data.filters.orderID,
              },
              // Filter by status
              {
                status: data.filters.statuses
                  ? {in: data.filters.statuses}
                  : undefined,
              },
              {
                deliveryDate: data.filters.startDeliveryDate
                  ? {
                      gte: deliveryStartDate,
                    }
                  : undefined,
              },
              // Filter by endDate
              {
                deliveryDate: data.filters.endDeliveryDate
                  ? {
                      lt: deliveryEndDate,
                    }
                  : undefined,
              },
              {
                status:
                  data.filters.status === "RETURNED" &&
                  data.loggedInUser?.role === "RECEIVING_AGENT"
                    ? {in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"]}
                    : data.filters.status,
              },
              // Filter by deliveryType
              {
                deliveryType: data.filters.deliveryType,
              },
              {
                totalCost:
                  data.filters.limit === 0
                    ? 0
                    : data.filters.limit === -1
                      ? {lt: 0}
                      : undefined,
              },
              // Filter by deliveryDate
              // Filter by status update time (تاريخ تحديث الحالة من / إلى, with the time)
              {
                updatedAt:
                  data.filters.statusUpdatedFrom || data.filters.statusUpdatedTo
                    ? {
                        gte: data.filters.statusUpdatedFrom,
                        lte: data.filters.statusUpdatedTo,
                      }
                    : undefined,
              },
              {
                // gte deliveryDate day start time (00:00:00) and lte deliveryDate day end time (23:59:59)
                updatedAt: data.filters.deliveryDate
                  ? {
                      gte: new Date(
                        new Date(data.filters.deliveryDate).setHours(
                          0,
                          0,
                          0,
                          0,
                        ),
                      ),
                      lte: new Date(
                        new Date(data.filters.deliveryDate).setHours(
                          23,
                          59,
                          59,
                          999,
                        ),
                      ),
                    }
                  : undefined,
              },
              // Filter by deliveryAgentID
              {
                deliveryAgentId: data.filters.deliveryAgentID,
              },
              // Filter by clientID
              {
                clientId: data.filters.clientID,
              },
              // Filter by storeID
              {
                storeId:
                  data.loggedInUser?.role === "CLIENT_ASSISTANT" ||
                  data.loggedInUser?.role === "EMPLOYEE_CLIENT_ASSISTANT"
                    ? {in: data.filters.inquiryStoresIDs}
                    : data.filters.storeID,
              },
              // Filter by locationID
              {
                locationId: data.filters.locationID,
              },
              {
                receiptNumber: data.filters.receiptNumber,
              },
              {
                printed: data.filters.printed,
              },
              {
                receiptNumber: data.filters.receiptNumbers
                  ? {in: data.filters.receiptNumbers}
                  : undefined,
              },
              // Filter by recipientName
              {
                recipientName: data.filters.recipientName,
              },
              // Filter by recipientPhone
              {
                recipientPhones: data.filters.recipientPhone
                  ? {
                      has: data.filters.recipientPhone,
                    }
                  : undefined,
              },
              // Filter by recipientAddress
              {
                recipientAddress: data.filters.recipientAddress,
              },
              // Filter by notes
              {
                notes: data.filters.notes,
              },
              // Filter by startDate
              {
                createdAt: data.filters.startDate
                  ? {
                      gt: startDate,
                    }
                  : undefined,
              },
              // Filter by endDate
              {
                createdAt: data.filters.endDate
                  ? {
                      lt: endDate,
                    }
                  : undefined,
              },
              // Filter by deleted
              {
                deleted: data.filters.deleted,
              },
              // Filter by clientReport
              {
                AND: [
                  data.filters.clientReport === "true"
                    ? this.clientReportFilter(
                        data.filters.delivered &&
                          data.filters.orderType === "forwarded"
                          ? "DELIVERED"
                          : data.filters.reportSecondaryStatus,
                        true,
                      )
                    : {},

                  data.filters.clientReport === "false"
                    ? this.clientReportFilter(
                        data.filters.delivered
                          ? "DELIVERED"
                          : data.filters.reportSecondaryStatus,
                        false,
                      )
                    : {},
                ],
              },
              // Filter by repositoryReport
              {
                AND: [
                  data.filters.repositoryReport === "1"
                    ? {
                        repositoryReport: {
                          some: {
                            report: {
                              deleted: false,
                            },
                          },
                        },
                      }
                    : {},
                  {
                    OR:
                      data.filters.repositoryReport === "0"
                        ? [
                            {
                              repositoryReport: {
                                none: {
                                  report: {
                                    deleted: false,
                                  },
                                },
                              },
                            },
                          ]
                        : data.filters.repositoryReport === "without_branch"
                          ? [
                              {
                                repositoryReport: {
                                  none: {
                                    repository: {
                                      mainRepository: true,
                                    },
                                    report: {
                                      deleted: false,
                                    },
                                  },
                                },
                              },
                            ]
                          : data.filters.repositoryReport === "without_main"
                            ? [
                                {
                                  repositoryReport: {
                                    none: {
                                      repository: {
                                        mainRepository: false,
                                      },
                                      report: {
                                        deleted: false,
                                      },
                                    },
                                  },
                                },
                              ]
                            : undefined,
                  },
                ],
              },
              {
                AND: [
                  data.filters.branch_report_for_report === "0" ||
                  data.filters.branch_report_for_report === "false"
                    ? {
                        [this.flagFieldFor(
                          data.filters.orderType,
                          data.filters.forChilds,
                        )]: false,
                      }
                    : {},
                ],
              },
              // Filter by branchReport
              this.getBranchReportFilter(data.filters.branchReport),
              // Filter by deliveryAgentReport
              {
                AND: [
                  {
                    AND:
                      data.filters.deliveryAgentReport === "true"
                        ? [
                            {deliveryAgentReport: {isNot: null}},
                            {
                              deliveryAgentReport: {
                                report: {deleted: false},
                              },
                            },
                          ]
                        : undefined,
                  },
                  {
                    OR:
                      data.filters.deliveryAgentReport === "false"
                        ? [
                            {deliveryAgentReport: {is: null}},
                            {
                              deliveryAgentReport: {
                                report: {deleted: true},
                              },
                            },
                          ]
                        : undefined,
                  },
                ],
              },
              // Filter by governorateReport
              {
                AND: [
                  {
                    AND:
                      data.filters.governorateReport === "true"
                        ? [
                            {governorateReport: {isNot: null}},
                            {
                              governorateReport: {report: {deleted: false}},
                            },
                          ]
                        : undefined,
                  },
                  {
                    OR:
                      data.filters.governorateReport === "false"
                        ? [
                            {governorateReport: {is: null}},
                            {
                              governorateReport: {report: {deleted: true}},
                            },
                          ]
                        : undefined,
                  },
                ],
              },
              // Filter by companyReport
              {
                AND: [
                  data.filters.companyReport === "true"
                    ? {
                        companyReport: {
                          some: {
                            report: {
                              deleted: false,
                            },
                          },
                        },
                      }
                    : {},
                  {
                    OR:
                      data.filters.companyReport === "false"
                        ? [
                            {
                              companyReport: {
                                none: {
                                  secondaryType: data.filters.delivered
                                    ? "DELIVERED"
                                    : undefined,
                                  report: {
                                    deleted: false,
                                  },
                                },
                              },
                            },
                          ]
                        : undefined,
                  },
                ],
              },
              // Filter by automaticUpdateID
              {
                automaticUpdate: {
                  id: data.filters.automaticUpdateID,
                },
              },
              {
                forwarded: data.filters.forwarded,
              },
              {
                OR:
                  data.additionalWhere &&
                  data.loggedInUser?.role === "RECEIVING_AGENTS_MANAGER"
                    ? undefined
                    : data.filters.orderType &&
                        data.filters.orderType !== "inside"
                      ? []
                      : data.filters.governorate &&
                          data.filters.governorateReport === "false"
                        ? [
                            {
                              branch: {
                                governorate: data.filters.governorate,
                              },
                            },
                          ]
                        : data.loggedInUser?.role !== "DELIVERY_AGENT"
                          ? [
                              {
                                branch: data.filters.inquiryBranchesIDs
                                  ? {
                                      id: {
                                        in: data.filters.inquiryBranchesIDs,
                                      },
                                    }
                                  : {
                                      id: data.filters.branchID,
                                    },
                              },
                              {
                                branch: data.filters.inquiryBranchesIDs
                                  ? {
                                      parentBranchId: {
                                        in: data.filters.inquiryBranchesIDs,
                                      },
                                    }
                                  : {
                                      parentBranchId: data.filters.branchID,
                                    },
                              },
                              {
                                client:
                                  data.loggedInUser?.role !==
                                    "COMPANY_MANAGER" &&
                                  !data.loggedInUser?.mainRepository
                                    ? {
                                        branchId: data.loggedInUser?.branchId,
                                      }
                                    : undefined,
                              },
                              {
                                client:
                                  data.loggedInUser?.role !==
                                    "COMPANY_MANAGER" &&
                                  !data.loggedInUser?.mainRepository
                                    ? {
                                        branch: {
                                          parentBranchId:
                                            data.loggedInUser?.branchId,
                                        },
                                      }
                                    : undefined,
                              },
                            ]
                          : undefined,
              },
              {
                governorate:
                  data.filters.governorate &&
                  data.filters.governorateReport === "false"
                    ? undefined
                    : data.filters.governorate,
              },
              {
                repositoryId: data.filters.repositoryID,
              },
              {
                secondaryStatus: data.filters.secondaryStatus,
              },
              {
                timeline: {
                  some: data.filters.updateBy
                    ? {
                        by: {
                          path: ["id"],
                          equals: data.filters.updateBy, // number: 295
                        },
                      }
                    : data.filters.createdBy
                      ? {
                          type: "ORDER_CREATION",
                          by: {
                            path: ["id"],
                            equals: data.filters.createdBy, // number: 295
                          },
                        }
                      : undefined,
                },
              },
              {
                OR: [
                  {
                    AND:
                      data.filters.orderType === "forwarded"
                        ? [
                            {
                              client: {
                                branchId: {in: branchScope},
                              },
                            },
                            {
                              branch: {
                                id: {not: data.filters.branchID},
                              },
                            },
                            {
                              branch: {
                                id: {notIn: childBranchs},
                              },
                            },
                          ]
                        : data.filters.orderType === "received"
                          ? [
                              {
                                client: {
                                  OR: [
                                    {branchId: {notIn: branchScope}},
                                    {branchId: null},
                                  ],
                                },
                              },
                              {
                                branchId: {in: branchScope},
                              },
                            ]
                          : [],
                  },
                  data.filters.orderType === "forwarded" ||
                  data.filters.orderType === "received"
                    ? {
                        AND: [
                          {
                            branch: {
                              id: data.filters.branchID,
                              governorate: "BAGHDAD",
                              parentBranchId: {equals: null},
                            },
                          },
                          {
                            client: {
                              branchId: data.filters.branchID,
                            },
                          },
                        ],
                      }
                    : {},
                ],
              },
              {
                AND:
                  data.filters.orderType === "forwardedAll" &&
                  (data.loggedInUser?.role === "COMPANY_MANAGER" ||
                    data.loggedInUser?.mainRepository) &&
                  data.filters.branchID
                    ? [
                        {
                          client: {
                            branchId: data.filters.branchID,
                          },
                        },
                        {
                          branchId: {not: data.filters.branchID},
                        },
                      ]
                    : data.filters.orderType === "forwardedAll" &&
                        (data.loggedInUser?.role === "COMPANY_MANAGER" ||
                          data.loggedInUser?.mainRepository)
                      ? [
                          {
                            client: {
                              branchId: {not: data.loggedInUser.branchId},
                            },
                          },
                        ]
                      : data.filters.orderType === "forwardedAll"
                        ? [
                            {
                              client: {
                                branchId: data.loggedInUser?.branchId,
                              },
                            },
                            {
                              branchId: {not: data.loggedInUser?.branchId},
                            },
                          ]
                        : data.filters.orderType === "receivedAll" &&
                            data.filters.branchID &&
                            data.loggedInUser?.role !== "COMPANY_MANAGER" &&
                            !data.loggedInUser?.mainCompany
                          ? [
                              {
                                client: {
                                  branchId: data.filters.branchID,
                                },
                              },
                              {
                                branchId: {not: data.filters.branchID},
                              },
                            ]
                          : data.filters.orderType === "inside"
                            ? [
                                {
                                  client: {
                                    branchId: data.loggedInUser?.branchId,
                                  },
                                },
                                {
                                  branchId: data.loggedInUser?.branchId,
                                },
                              ]
                            : [],
              },
              {
                AND:
                  data.filters.orderType === "receivedAll" &&
                  (data.loggedInUser?.role === "COMPANY_MANAGER" ||
                    data.loggedInUser?.mainRepository) &&
                  data.filters.branchID
                    ? [
                        {
                          branchId: data.filters.branchID,
                        },
                        {
                          client: {
                            branchId: {not: data.filters.branchID},
                          },
                        },
                      ]
                    : data.filters.orderType === "receivedAll" &&
                        (data.loggedInUser?.role === "COMPANY_MANAGER" ||
                          data.loggedInUser?.mainRepository)
                      ? [
                          {
                            branchId: {not: data.loggedInUser.branchId},
                          },
                        ]
                      : data.filters.orderType === "forwardedAll" &&
                          data.filters.branchID &&
                          data.loggedInUser?.role !== "COMPANY_MANAGER" &&
                          !data.loggedInUser?.mainCompany
                        ? [
                            {
                              branchId: data.filters.branchID,
                            },
                            {
                              client: {
                                branchId: {not: data.filters.branchID},
                              },
                            },
                          ]
                        : data.filters.orderType === "receivedAll"
                          ? [
                              {
                                branchId: data.loggedInUser?.branchId,
                              },
                            ]
                          : [],
              },
            ],
          } satisfies Prisma.OrderWhereInput);

    if (data.additionalWhere) {
      where = {AND: [where, data.additionalWhere]};
    }

    // Same filter through the order's own columns (see fastOrderWhere): much less to read.
    // `where` itself is returned unchanged.
    const fastWhere = await createOrderWhereRewriter()(where);

    if (data.filters.minified === true || data.filters.forMobile === true) {
      const paginatedOrders = await prisma.order.findManyPaginated(
        {
          where:
            data.loggedInUser?.role === "RECEIVING_AGENT" &&
            data.filters.status === "RETURNED"
              ? {
                  AND: [
                    {
                      status: {
                        in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"],
                      },
                    },
                    {
                      clientReport: {
                        some: {
                          receivingAgentId: data.loggedInUser.id,
                          report: {
                            deleted: false,
                          },
                        },
                      },
                    },
                    {
                      client: {
                        id: data.filters.clientID,
                      },
                    },
                  ],
                }
              : {
                  ...fastWhere,
                  OR:
                    (data.loggedInUser?.role === "CLIENT" ||
                      data.loggedInUser?.role === "INQUIRY_EMPLOYEE" ||
                      data.loggedInUser?.role === "EMPLOYEE_CLIENT_ASSISTANT" ||
                      data.loggedInUser?.role === "CLIENT_ASSISTANT") &&
                    !data.filters.receiptNumber &&
                    !data.filters.search
                      ? [
                          {
                            hasDeliveredClientReport: false,
                            status: {
                              not: "RETURNED",
                            },
                          },
                          {
                            hasReturnedClientReport: false,
                            status: {
                              in: [
                                "RETURNED",
                                "REPLACED",
                                "PARTIALLY_RETURNED",
                              ],
                            },
                          },
                        ]
                      : data.loggedInUser?.role === "DELIVERY_AGENT" &&
                          !data.filters.receiptNumber
                        ? [
                            {
                              OR: [
                                {
                                  deliveryAgentReport: {
                                    is: null,
                                  },
                                },
                                {
                                  deliveryAgentReport: {
                                    report: {
                                      deleted: true,
                                    },
                                  },
                                },
                              ],
                              status: {
                                notIn: ["RETURNED"],
                              },
                            },
                            {
                              secondaryStatus: "WITH_AGENT",
                              status: {
                                in: [
                                  "RETURNED",
                                  "REPLACED",
                                  "PARTIALLY_RETURNED",
                                ],
                              },
                            },
                          ]
                        : data.loggedInUser?.role === "REPOSITORIY_EMPLOYEE" ||
                            data.loggedInUser?.role === "BRANCH_MANAGER"
                          ? [
                              {
                                branchId: data.loggedInUser?.branchId,
                                status: {not: "WITH_RECEIVING_AGENT"},
                              },
                              {
                                client: {
                                  branchId: data.loggedInUser?.branchId,
                                },
                                status: {not: "WITH_RECEIVING_AGENT"},
                              },
                              {
                                status: "WITH_RECEIVING_AGENT",
                                deliveryAgent: {
                                  branchId: data.loggedInUser.branchId,
                                },
                              },
                            ]
                          : !(
                                data.loggedInUser?.role ===
                                  "RECEIVING_AGENTS_MANAGER" &&
                                data.additionalWhere
                              ) &&
                              data.loggedInUser?.role !== "COMPANY_MANAGER" &&
                              data.loggedInUser?.role !== "CLIENT" &&
                              data.loggedInUser?.role !== "RECEIVING_AGENT" &&
                              data.loggedInUser?.role !== "CLIENT_ASSISTANT" &&
                              data.loggedInUser?.role !== "INQUIRY_EMPLOYEE" &&
                              data.loggedInUser?.role !==
                                "EMPLOYEE_CLIENT_ASSISTANT" &&
                              data.loggedInUser?.role !== "DELIVERY_AGENT"
                            ? [
                                {
                                  branchId: data.loggedInUser?.branchId,
                                },
                              ]
                            : undefined,
                },
          select: minifiedOrderSelect,
          orderBy: {
            createdAt: "desc",
          },
        },
        {
          page: data.filters.page,
          size: data.filters.size,
          withCount: true,
        },
      );

      const ordersReformed = paginatedOrders.data.map(minifiedOrderReform);

      const ordersMetaDataReformed = {
        count: paginatedOrders.dataCount,
        totalCost: 0,
        paidAmount: 0,
        clientNet: 0,
        deliveryAgentNet: 0,
        companyNet: 0,
        deliveryCost: 0,
        // countByStatus: ordersMetaDataGroupByStatusReformed,
      };

      return {
        orders: ordersReformed,
        ordersMetaData: ordersMetaDataReformed,
        pagesCount: paginatedOrders.pagesCount,
      };
    }

    if (data.forReport === true) {
      const paginatedOrders = await prisma.order.findManyPaginated(
        {
          where: {
            ...fastWhere,
          },
          orderBy: {
            receiptNumber: "asc",
          },
          select: reportsOrderSelect,
        },
        {
          page: data.filters.page,
          size: data.filters.size,
        },
      );
      const ordersReformed = paginatedOrders.data.map(reportsOrderReform);
      return {
        orders: ordersReformed,
        pagesCount: paginatedOrders.pagesCount,
      };
    }

    // Company-wide lists ("the company's orders OR orders forwarded from it"): each part on
    // its own index (see splitCompanyOr), instead of reading and sorting every order.
    const companyParts = splitCompanyOr(fastWhere);
    const listTake =
      calculateSkip(data.filters.page, data.filters.size) + data.filters.size;
    const totalsOf = (totalsWhere: Prisma.OrderWhereInput) =>
      prisma.order.aggregate({
        where: totalsWhere,
        _count: {
          id: true,
        },
        _sum: {
          totalCost: true,
          paidAmount: true,
          clientNet: true,
          deliveryAgentNet: true,
          companyNet: true,
          deliveryCost: true,
        },
      });
    type Totals = Awaited<ReturnType<typeof totalsOf>>;
    const addTotals = (a: Totals, b: Totals): Totals => {
      const add = (x: number | null, y: number | null) =>
        x === null && y === null ? null : (x ?? 0) + (y ?? 0);
      return {
        ...a,
        _count: {id: a._count.id + b._count.id},
        _sum: {
          totalCost: add(a._sum.totalCost, b._sum.totalCost),
          paidAmount: add(a._sum.paidAmount, b._sum.paidAmount),
          clientNet: add(a._sum.clientNet, b._sum.clientNet),
          deliveryAgentNet: add(a._sum.deliveryAgentNet, b._sum.deliveryAgentNet),
          companyNet: add(a._sum.companyNet, b._sum.companyNet),
          deliveryCost: add(a._sum.deliveryCost, b._sum.deliveryCost),
        },
      };
    };
    const pageOf = async () => {
      if (companyParts && listTake <= 1000) {
        // Newest of each part up to this page, merged newest first; a part's newest are
        // always among the newest of both.
        const [mine, forwarded] = await Promise.all(
          companyParts.map((partWhere) =>
            prisma.order.findMany({
              where: partWhere,
              orderBy: {createdAt: "desc"},
              take: listTake,
              select: orderSelect,
            }),
          ),
        );
        const merged = [...mine, ...forwarded].sort(
          (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
        );
        return {data: merged.slice(listTake - data.filters.size, listTake)};
      }
      return prisma.order.findManyPaginated(
        {
          where: {
            ...fastWhere,
          },
          orderBy: {
            createdAt: "desc",
          },
          select: orderSelect,
        },
        {
          page: data.filters.page,
          size: data.filters.size,
        },
      );
    };

    // The totals (count and sums of every matching order) are kept for 1 minute: for a whole
    // company they add up millions of orders. Same filter → same key; the list stays live.
    const totalsKey = `orders:totals:c:${data.loggedInUser?.companyID ?? 0}:${crypto
      .createHash("sha1")
      .update(JSON.stringify(where))
      .digest("hex")}`;
    const totals = async (): Promise<Totals> => {
      // Never wait long on Redis: without it the totals are just computed.
      const cached = await Promise.race([
        redis.get(totalsKey).catch(() => null),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 300)),
      ]);
      if (cached) {
        try {
          return JSON.parse(cached) as Totals;
        } catch {
          // Computed below.
        }
      }
      const computed = companyParts
        ? await Promise.all(companyParts.map(totalsOf)).then(([a, b]) => addTotals(a, b))
        : await totalsOf(fastWhere);
      redis.set(totalsKey, JSON.stringify(computed), "EX", 60).catch(() => {});
      return computed;
    };

    const [paginatedOrders, ordersMetaDataAggregate] = await Promise.all([
      pageOf(),
      totals(),
    ]);

    const ordersReformed = paginatedOrders.data.map(orderReform);

    const ordersMetaDataReformed = {
      count: ordersMetaDataAggregate._count.id,
      totalCost: ordersMetaDataAggregate._sum.totalCost || 0,
      paidAmount: ordersMetaDataAggregate._sum.paidAmount || 0,
      clientNet: ordersMetaDataAggregate._sum.clientNet || 0,
      deliveryAgentNet: ordersMetaDataAggregate._sum.deliveryAgentNet || 0,
      companyNet: ordersMetaDataAggregate._sum.companyNet || 0,
      deliveryCost: ordersMetaDataAggregate._sum.deliveryCost || 0,
    };

    return {
      where,
      orders: ordersReformed,
      ordersMetaData: ordersMetaDataReformed,
      pagesCount: calculatePagesCount(
        ordersMetaDataAggregate._count.id,
        data.filters.size,
      ),
    };
  }

  async getBranchsOrdersCount(data: {
    filters: OrdersFiltersType | ReportCreateOrdersFiltersType;
    loggedInUser: loggedInUserType | undefined;
    forReport?: boolean;
  }) {
    let startDate = new Date();
    let endDate = new Date();

    if (data.filters.startDate) {
      startDate = new Date(data.filters.startDate);
      startDate.setUTCDate(startDate.getUTCDate() - 1);
      startDate.setHours(21, 0, 0, 0);
    }
    if (data.filters.endDate) {
      endDate = new Date(data.filters.endDate);
      endDate.setHours(21, 0, 0, 0);
    }

    const limit = pLimit(6);

    // ── Top-level branches (no main repository, no parent) ──────────
    const allbranchs = await prisma.branch.findMany({
      where: {
        repositories: {
          none: {
            mainRepository: true,
          },
        },
        parentBranchId: {equals: null},
        companyId: data.filters.companyID,
      },
      select: {
        id: true,
        name: true,
      },
    });

    const branchsIds = allbranchs.map((b) => b.id);

    // ── Child branches, fetched once and grouped in memory ──────────
    const allChildBranches = await prisma.branch.findMany({
      where: {parentBranchId: {in: branchsIds}},
      select: {id: true, parentBranchId: true},
    });

    const childMap = new Map<number, number[]>();
    for (const b of allChildBranches) {
      const arr = childMap.get(b.parentBranchId!) ?? [];
      arr.push(b.id);
      childMap.set(b.parentBranchId!, arr);
    }

    // ── Shared date filters (avoids repeating the ternaries) ────────
    const createdAtStartFilter = data.filters.startDate
      ? {createdAt: {gt: startDate}}
      : {};
    const createdAtEndFilter = data.filters.endDate
      ? {createdAt: {lt: endDate}}
      : {};

    // ── Count helpers ───────────────────────────────────────────────
    const countForwarded = (id: number) => {
      const childBranchs = childMap.get(id) ?? [];
      return prisma.order.count({
        where: {
          AND: [
            {confirmed: true},
            {status: {in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"]}},
            createdAtStartFilter,
            createdAtEndFilter,
            {deleted: false},
            {
              clientReport: {
                some: {
                  secondaryType: "DELIVERED",
                  report: {deleted: false},
                },
              },
            },
            {
              branchReport: {
                none: {
                  type: "forwarded",
                  report: {deleted: false},
                },
              },
            },
            {governorate: data.filters.governorate},
            {
              OR: [
                {
                  AND: [
                    {
                      OR: [
                        {client: {branchId: id}},
                        {client: {branch: {parentBranchId: id}}},
                      ],
                    },
                    {branch: {id: {not: id}}},
                    {branch: {id: {notIn: childBranchs}}},
                  ],
                },
                {
                  AND: [
                    {
                      branch: {
                        id: id,
                        governorate: "BAGHDAD",
                        parentBranchId: {equals: null},
                      },
                    },
                    {client: {branchId: id}},
                  ],
                },
              ],
            },
          ],
        },
      });
    };

    const countReceived = (id: number) => {
      const childBranchs = childMap.get(id) ?? [];
      return prisma.order.count({
        where: {
          AND: [
            {confirmed: true},
            {status: {in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"]}},
            createdAtStartFilter,
            createdAtEndFilter,
            {deleted: false},
            {
              branchReport: {
                none: {
                  type: "received",
                  report: {deleted: false},
                },
              },
            },
            {governorate: data.filters.governorate},
            {
              OR: [
                {
                  AND: [
                    {client: {branchId: {not: id}}},
                    {client: {branchId: {notIn: childBranchs}}},
                    {
                      OR: [{branchId: id}, {branchId: {in: childBranchs}}],
                    },
                  ],
                },
                {
                  AND: [
                    {
                      branch: {
                        id: id,
                        governorate: "BAGHDAD",
                        parentBranchId: {equals: null},
                      },
                    },
                    {client: {branchId: id}},
                  ],
                },
              ],
            },
          ],
        },
      });
    };

    // ── Run both phases overlapped, capped at 6 concurrent total ────
    const [forwaredResults, receivedResults] = await Promise.all([
      Promise.all(
        branchsIds.map((id) =>
          limit(async () => ({id, count: await countForwarded(id)})),
        ),
      ),
      Promise.all(
        branchsIds.map((id) =>
          limit(async () => ({id, count: await countReceived(id)})),
        ),
      ),
    ]);

    // ── Merge by branch id and drop branches that are 0 in both ─────
    const forwardedMap = new Map(forwaredResults.map((r) => [r.id, r.count]));
    const receivedMap = new Map(receivedResults.map((r) => [r.id, r.count]));

    const results = allbranchs
      .map((b) => ({
        id: b.id,
        name: b.name,
        forwardedCount: forwardedMap.get(b.id) ?? 0,
        receivedCount: receivedMap.get(b.id) ?? 0,
      }))
      .filter((r) => r.forwardedCount !== 0 || r.receivedCount !== 0);

    return results;
  }

  async getAllOrdersPaginatedApiKey(data: {
    filters: OrdersFiltersType | ReportCreateOrdersFiltersType;
    loggedInUser: loggedInUserType | undefined;
  }) {
    let startDate = new Date();
    let endDate = new Date();
    if (data.filters.startDate) {
      startDate = new Date(data.filters.startDate);
      startDate.setUTCDate(startDate.getUTCDate() - 1);
      startDate.setHours(21, 0, 0, 0);
    }
    if (data.filters.endDate) {
      endDate = new Date(data.filters.endDate);
      endDate.setHours(21, 0, 0, 0);
    }

    const where = {
      AND: [
        {
          OR: [
            {
              receiptNumber: data.filters.search
                ? data.filters.search
                : undefined,
            },
            {
              branchReportId: data.filters.search
                ? Number.isNaN(+data.filters.search)
                  ? undefined
                  : data.filters.search.length > 9
                    ? undefined
                    : +data.filters.search
                : undefined,
            },
            {
              clientReport: data.filters.search
                ? Number.isNaN(+data.filters.search)
                  ? undefined
                  : data.filters.search.length > 9
                    ? undefined
                    : {
                        some: {
                          id: +data.filters.search,
                        },
                      }
                : undefined,
            },
            {
              repositoryReport: data.filters.search
                ? Number.isNaN(+data.filters.search)
                  ? undefined
                  : data.filters.search.length > 9
                    ? undefined
                    : {
                        some: {
                          id: +data.filters.search,
                        },
                      }
                : undefined,
            },
            {
              companyReport: data.filters.search
                ? Number.isNaN(+data.filters.search)
                  ? undefined
                  : data.filters.search.length > 9
                    ? undefined
                    : {
                        some: {
                          id: +data.filters.search,
                        },
                      }
                : undefined,
            },
            {
              deliveryAgentReportId: data.filters.search
                ? Number.isNaN(+data.filters.search)
                  ? undefined
                  : data.filters.search.length > 9
                    ? undefined
                    : +data.filters.search
                : undefined,
            },
            {
              governorateReportId: data.filters.search
                ? Number.isNaN(+data.filters.search)
                  ? undefined
                  : data.filters.search.length > 9
                    ? undefined
                    : +data.filters.search
                : undefined,
            },
            {
              recipientName: {
                contains: data.filters.search,
                mode: "insensitive",
              },
            },
            {
              recipientPhones: data.filters.search
                ? {
                    has: data.filters.search,
                  }
                : undefined,
            },
            {
              recipientAddress: {
                contains: data.filters.search,
                mode: "insensitive",
              },
            },
          ],
        },
        {
          confirmed: data.filters.confirmed,
        },
        // Filter by orderID
        {
          id: data.filters.orderID,
        },
        // Filter by status
        {
          status: data.filters.statuses
            ? {in: data.filters.statuses}
            : undefined,
        },

        {
          status: data.filters.status,
        },
        // Filter by deliveryType
        {
          deliveryType: data.filters.deliveryType,
        },
        // Filter by deliveryDate
        // Filter by status update time (تاريخ تحديث الحالة من / إلى, with the time)
        {
          updatedAt:
            data.filters.statusUpdatedFrom || data.filters.statusUpdatedTo
              ? {
                  gte: data.filters.statusUpdatedFrom,
                  lte: data.filters.statusUpdatedTo,
                }
              : undefined,
        },
        {
          // gte deliveryDate day start time (00:00:00) and lte deliveryDate day end time (23:59:59)
          updatedAt: data.filters.deliveryDate
            ? {
                gte: new Date(
                  new Date(data.filters.deliveryDate).setHours(0, 0, 0, 0),
                ),
                lte: new Date(
                  new Date(data.filters.deliveryDate).setHours(23, 59, 59, 999),
                ),
              }
            : undefined,
        },
        // Filter by clientID
        {
          client: {
            id: data.filters.clientID,
          },
        },
        // Filter by storeID
        {
          store: {
            id: data.filters.storeID,
          },
        },
        // Filter by locationID
        {
          location: {
            id: data.filters.locationID,
          },
        },
        {
          receiptNumber: data.filters.receiptNumber,
        },
        {
          printed: data.filters.printed,
        },
        {
          receiptNumber: data.filters.receiptNumbers
            ? {in: data.filters.receiptNumbers}
            : undefined,
        },
        // Filter by recipientName
        {
          recipientName: data.filters.recipientName,
        },
        // Filter by recipientPhone
        {
          recipientPhones: data.filters.recipientPhone
            ? {
                has: data.filters.recipientPhone,
              }
            : undefined,
        },
        // Filter by recipientAddress
        {
          recipientAddress: data.filters.recipientAddress,
        },
        // Filter by notes
        {
          notes: data.filters.notes,
        },
        // Filter by startDate
        {
          createdAt: data.filters.startDate
            ? {
                gt: startDate,
              }
            : undefined,
        },
        // Filter by endDate
        {
          createdAt: data.filters.endDate
            ? {
                lt: endDate,
              }
            : undefined,
        },
        // Filter by deleted
        {
          deleted: data.filters.deleted,
        },
        // Filter by clientReport
        {
          AND: [
            data.filters.clientReport === "true"
              ? {
                  clientReport: {
                    some: {
                      secondaryType:
                        data.filters.delivered &&
                        data.filters.orderType === "forwarded"
                          ? "DELIVERED"
                          : undefined,
                      report: {
                        deleted: false,
                      },
                    },
                  },
                }
              : {},
            {
              OR:
                data.filters.clientReport === "false"
                  ? [
                      {
                        clientReport: {
                          none: {
                            secondaryType: data.filters.delivered
                              ? "DELIVERED"
                              : undefined,
                          },
                        },
                      },
                      {
                        clientReport: {
                          some: {
                            report: {
                              deleted: true,
                            },
                          },
                        },
                      },
                    ]
                  : undefined,
            },
          ],
        },

        {
          governorate: data.filters.governorate,
        },

        {
          secondaryStatus: data.filters.secondaryStatus,
        },
      ],
    } satisfies Prisma.OrderWhereInput;

    const paginatedOrders = await prisma.order.findManyPaginated(
      {
        where: {
          ...where,
        },
        orderBy: {
          createdAt: "desc",
        },
        select: orderSelectApiKey,
      },
      {
        page: data.filters.page,
        size: data.filters.size,
        withCount: false,
      },
    );

    const ordersReformed = paginatedOrders.data.map(orderReformApiKey);

    const ordersMetaDataAggregate = await prisma.order.aggregate({
      where: where,
      _count: {
        id: true,
      },
      _sum: {
        totalCost: true,
        paidAmount: true,
        clientNet: true,
        deliveryAgentNet: true,
        companyNet: true,
        deliveryCost: true,
      },
    });

    const ordersMetaDataReformed = {
      count: ordersMetaDataAggregate._count.id,
      totalCost: ordersMetaDataAggregate._sum.totalCost || 0,
      paidAmount: ordersMetaDataAggregate._sum.paidAmount || 0,
      clientNet: ordersMetaDataAggregate._sum.clientNet || 0,
    };

    return {
      orders: ordersReformed,
      ordersMetaData: ordersMetaDataReformed,
      pagesCount: calculatePagesCount(
        ordersMetaDataAggregate._count.id,
        data.filters.size,
      ),
    };
  }

  async getOrdersByIDs(data: {ordersIDs: string[]}) {
    const orders = await prisma.order.findMany({
      where: {
        id: {
          in: data.ordersIDs,
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      select: {...orderSelect},
    });
    return orders.map(orderReform);
  }

  async getOrder(data: {orderID: string}) {
    const order = await prisma.order.findFirst({
      where: {
        receiptNumber: data.orderID,
        deleted: false,
      },
      select: orderSelect,
    });
    // const inquiryEmployees =
    //     (
    //         await prisma.employee.findMany({
    //             where: {
    //                 AND: [
    //                     { role: "INQUIRY_EMPLOYEE" },
    //                     {
    //                         OR: [
    //                             {
    //                                 inquiryBranches: order?.branch?.id
    //                                     ? {
    //                                           some: {
    //                                               branchId: order.branch.id
    //                                           }
    //                                       }
    //                                     : undefined
    //                             },
    //                             {
    //                                 inquiryStores: order?.store.id
    //                                     ? {
    //                                           some: {
    //                                               storeId: order.store.id
    //                                           }
    //                                       }
    //                                     : undefined
    //                             },
    //                             {
    //                                 inquiryCompanies: order?.company.id
    //                                     ? {
    //                                           some: {
    //                                               companyId: order.company.id
    //                                           }
    //                                       }
    //                                     : undefined
    //                             },
    //                             {
    //                                 inquiryLocations: order?.location?.id
    //                                     ? {
    //                                           some: {
    //                                               locationId: order.location.id
    //                                           }
    //                                       }
    //                                     : undefined
    //                             }
    //                         ]
    //                     }
    //                 ]
    //             },
    //             select: {
    //                 user: {
    //                     select: {
    //                         id: true,
    //                         name: true,
    //                         phone: true,
    //                         avatar: true
    //                     }
    //                 },
    //                 role: true
    //             }
    //         })
    //     ).map((inquiryEmployee) => {
    //         return {
    //             id: inquiryEmployee.user?.id ?? null,
    //             name: inquiryEmployee.user?.name ?? null,
    //             phone: inquiryEmployee.user?.phone ?? null,
    //             avatar: inquiryEmployee.user?.avatar ?? null,
    //             role: inquiryEmployee.role
    //         };
    //     }) ?? [];
    const reformedOrder = orderReform(order);
    return reformedOrder;
    // return {
    //     ...reformedOrder,
    //     inquiryEmployees: [...(reformedOrder?.inquiryEmployees || []), ...inquiryEmployees]
    // };
  }

  async getOrderById(data: {orderID: string}) {
    const order = await prisma.order.findUnique({
      where: {
        id: data.orderID,
      },
      select: orderSelect,
    });

    const reformedOrder = orderReform(order);

    return reformedOrder;
  }

  async getOrdersByIDForReports(data: {ordersIDs: string[]}) {
    const orders = await prisma.order.findMany({
      where: {
        id: {
          in: data.ordersIDs,
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      select: {...reportsOrderSelect},
    });
    return orders.map(reportsOrderReform);
  }

  async getOrderByIdApiKey(data: {orderID: string; clientId: number}) {
    const order = await prisma.order.findUnique({
      where: {
        id: data.orderID,
        clientId: data.clientId,
        deleted: false,
      },
      select: orderSelectApiKey,
    });

    const reformedOrder = orderReformApiKey(order);
    return reformedOrder;
  }

  async getOrderByReceiptNumber(data: {orderReceiptNumber: string}) {
    const order = await prisma.order.findFirst({
      where: {
        receiptNumber: data.orderReceiptNumber,
        deleted: false,
      },
      orderBy: {
        id: "desc",
      },
      select: orderSelect,
    });
    return orderReform(order);
  }

  async updateOrdersCosts(data: {
    ordersIDs: string[];
    clientId?: number;
    costs: {
      baghdadDeliveryCost?: number;
      governoratesDeliveryCost?: number;
      deliveryAgentDeliveryCost?: number;
      reportType?: ReportType;
    };
  }) {
    if (data.costs.reportType === ReportType.CLIENT) {
      // Get Baghdad orders
      const baghdadOrders = await prisma.order.findMany({
        where: {
          id: {
            in: data.ordersIDs,
          },
          governorate: Governorate.BAGHDAD,
        },
        select: {
          id: true,
          paidAmount: true,
          weight: true,
          deliveryCost: true,
        },
      });

      // Update Baghdad orders costs
      for (const order of baghdadOrders) {
        const deliveryCost =
          data.costs.baghdadDeliveryCost || order.deliveryCost;

        const clientNet = (order.paidAmount || 0) - deliveryCost;

        await prisma.order.update({
          where: {
            id: order.id,
          },
          data: {
            deliveryCost: deliveryCost,
            clientNet: clientNet,
          },
        });
      }
    }

    if (data.costs.reportType === ReportType.CLIENT) {
      // get governorates orders
      const governoratesOrders = await prisma.order.findMany({
        where: {
          id: {
            in: data.ordersIDs,
          },
          governorate: {
            not: Governorate.BAGHDAD,
          },
        },
        select: {
          id: true,
          paidAmount: true,
          deliveryCost: true,
          weight: true,
        },
      });

      // Update governorates orders costs
      for (const order of governoratesOrders) {
        const deliveryCost =
          data.costs.governoratesDeliveryCost || order.deliveryCost;

        const clientNet = (order.paidAmount || 0) - deliveryCost;
        await prisma.order.update({
          where: {
            id: order.id,
          },
          data: {
            deliveryCost: deliveryCost,
            clientNet: clientNet,
          },
        });
      }
    }

    if (
      data.costs.baghdadDeliveryCost &&
      data.costs.reportType === ReportType.BRANCH
    ) {
      // Get Baghdad orders
      const baghdadOrders = await prisma.order.findMany({
        where: {
          id: {
            in: data.ordersIDs,
          },
          governorate: Governorate.BAGHDAD,
        },
        select: {
          id: true,
          paidAmount: true,
          weight: true,
        },
      });

      // Update Baghdad orders costs
      for (const order of baghdadOrders) {
        await prisma.order.update({
          where: {
            id: order.id,
          },
          data: {
            branchNet: order.paidAmount - data.costs.baghdadDeliveryCost,
          },
        });
      }
    }
    if (
      data.costs.governoratesDeliveryCost &&
      data.costs.reportType === ReportType.BRANCH
    ) {
      // get governorates orders
      const governoratesOrders = await prisma.order.findMany({
        where: {
          id: {
            in: data.ordersIDs,
          },
          governorate: {
            not: Governorate.BAGHDAD,
          },
        },
        select: {
          id: true,
          paidAmount: true,
          weight: true,
        },
      });

      // Update governorates orders costs
      for (const order of governoratesOrders) {
        await prisma.order.update({
          where: {
            id: order.id,
          },
          data: {
            branchNet: order.paidAmount - data.costs.governoratesDeliveryCost,
          },
        });
      }
    }

    if (
      !data.costs.baghdadDeliveryCost &&
      !data.costs.governoratesDeliveryCost &&
      data.costs.reportType === ReportType.BRANCH
    ) {
      // Get Baghdad orders
      const orders = await prisma.order.findMany({
        where: {
          id: {
            in: data.ordersIDs,
          },
        },
        select: {
          id: true,
          paidAmount: true,
          governorate: true,
          weight: true,
          client: {
            select: {
              governoratesDeliveryCosts: true,
            },
          },
        },
      });

      // Update Baghdad orders costs
      for (const order of orders) {
        const governoratesDeliveryCosts = order.client
          .governoratesDeliveryCosts as {
          governorate: Governorate;
          cost: number;
        }[];

        let deliveryCost: number | undefined = 0;

        if (governoratesDeliveryCosts) {
          deliveryCost =
            governoratesDeliveryCosts.find(
              (governorateDeliveryCost: {
                governorate: Governorate;
                cost: number;
              }) => {
                return (
                  governorateDeliveryCost.governorate === order.governorate
                );
              },
            )?.cost || 0;
        }

        await prisma.order.update({
          where: {
            id: order.id,
          },
          data: {
            branchNet: order.paidAmount - deliveryCost,
            branchDeliveryCost: deliveryCost,
          },
        });
      }
    }

    // Update delivery agent delivery cost
    if (data.costs.deliveryAgentDeliveryCost) {
      // get orders
      const orders = await prisma.order.findMany({
        where: {
          id: {
            in: data.ordersIDs,
          },
        },
        select: {
          id: true,
          paidAmount: true,
          weight: true,
        },
      });

      // Update orders costs
      for (const order of orders) {
        const weight = order.weight || 0;
        const deliveryAgentNet =
          data.costs.deliveryAgentDeliveryCost + weight * 250;
        const companyNet = (order.paidAmount || 0) - deliveryAgentNet;
        await prisma.order.update({
          where: {
            id: order.id,
          },
          data: {
            deliveryAgentNet: deliveryAgentNet,
            companyNet: companyNet,
          },
        });
      }
    }
  }

  async updateOrdersCosts2(data: {
    ordersIDs: string[];
    orders: ReturnType<typeof reportsOrderReform>[];
    branchReportType?: string;
    clientId?: number;
    costs: {
      baghdadDeliveryCost?: number;
      governoratesDeliveryCost?: number;
      deliveryAgentDeliveryCost?: number;
      reportType?: ReportType;
    };
  }): Promise<UpdatedOrderCosts[]> {
    const updatedOrders: UpdatedOrderCosts[] = [];

    /* ===============================
       CLIENT REPORT
    =============================== */
    if (data.costs.reportType === ReportType.CLIENT) {
      for (const order of data.orders) {
        let deliveryCost =
          order?.governorate === Governorate.BAGHDAD
            ? (data.costs.baghdadDeliveryCost ?? order.deliveryCost)
            : (data.costs.governoratesDeliveryCost ?? order?.deliveryCost);

        // Store costs override the client's when the store's active profit is on.
        const {activeProfit, cost} = resolveBranchCost({
          store: order?.store,
          client: order?.client,
          branchId: order?.branch?.isChild
            ? order.branch?.parentBranchId
            : order?.branch?.id,
        });

        if (activeProfit && cost) {
          deliveryCost =
            cost?.deliveryAgentProfit +
            cost?.forwardedBranchProfit +
            cost?.mainBranchProfit +
            cost?.receivingBranchProfit;
        } else if (
          !data.costs.baghdadDeliveryCost &&
          !data.costs.governoratesDeliveryCost
        ) {
          const governoratesDeliveryCosts = order?.client
            .governoratesDeliveryCosts as {
            governorate: Governorate;
            cost: number;
          }[];

          if (governoratesDeliveryCosts) {
            deliveryCost =
              governoratesDeliveryCosts.find(
                (governorateDeliveryCost: {
                  governorate: Governorate;
                  cost: number;
                }) => {
                  return (
                    governorateDeliveryCost.governorate === order?.governorate
                  );
                },
              )?.cost || 0;
          }
        }

        const clientNet = (order?.paidAmount || 0) - deliveryCost!!;

        let insideCost = 0;

        if (order && order.client.branchId === order.branch?.id) {
          insideCost = (deliveryCost ?? 0) - (order.deliveryAgentNet ?? 0);
        }

        updatedOrders.push({
          id: order?.id!!,
          deliveryCost,
          clientNet,
          insideBranchNet: insideCost,
        });
      }

      if (updatedOrders.length) {
        const CHUNK_SIZE = 5000;

        for (let i = 0; i < updatedOrders.length; i += CHUNK_SIZE) {
          const chunk = updatedOrders.slice(i, i + CHUNK_SIZE);
          if (chunk.length === 0) continue;

          await prisma.$executeRaw`
              UPDATE "Order" o
              SET
                "deliveryCost" = v."deliveryCost",
                "insideBranchNet" = v."insideBranchNet",
                "clientNet" = v."clientNet"
              FROM (
                VALUES ${Prisma.join(
                  chunk.map(
                    (u) =>
                      Prisma.sql`(${u.id}::text, ${u.deliveryCost}::double precision, ${u.insideBranchNet}::double precision, ${u.clientNet}::double precision)`,
                  ),
                )}
              ) AS v("id", "deliveryCost", "insideBranchNet","clientNet")
              WHERE o."id" = v."id";
            `;
        }
      }
    }
    /* ===============================
       BRANCH REPORT
    =============================== */

    if (data.costs.reportType === ReportType.BRANCH) {
      for (const order of data.orders) {
        let forwardedBranchNet = order?.forwardedBranchNet;
        let receivingBranchNet = order?.receivingBranchNet;

        let cost =
          order?.governorate === Governorate.BAGHDAD
            ? (data.costs.baghdadDeliveryCost ?? 0)
            : (data.costs.governoratesDeliveryCost ?? 0);

        // Store costs override the client's when the store's active profit is on.
        const {activeProfit: profitActive, cost: branchProfit} =
          resolveBranchCost({
            store: order?.store,
            client: order?.client,
            branchId: order?.branch?.isChild
              ? order.branch?.parentBranchId
              : order?.branch?.id,
          });

        if (
          profitActive &&
          data.branchReportType === "received" &&
          branchProfit
        ) {
          cost =
            branchProfit.receivingBranchProfit +
            branchProfit.deliveryAgentProfit!!;
        } else if (
          profitActive &&
          data.branchReportType === "forwarded" &&
          branchProfit
        ) {
          cost =
            branchProfit.receivingBranchProfit!! +
            branchProfit.deliveryAgentProfit!! +
            branchProfit.mainBranchProfit!!;
        }

        if (cost === 0) {
          const branchIds = [order?.branch?.id, order?.client.branchId].filter(
            (id): id is number => id != null,
          );

          const branchsCost = branchIds.length
            ? await prisma.branch.findMany({
                where: {id: {in: branchIds}},
                select: {
                  id: true,
                  receivingDeliveryCosts: true,
                  forwardedDeliveryCosts: true,
                },
              })
            : [];

          const receivingDeliveryCosts = branchsCost.find(
            (b) => b.id === order?.branch?.id,
          )?.forwardedDeliveryCosts as {
            governorate: Governorate;
            cost: number;
          }[];

          const forwardedDeliveryCosts = branchsCost.find(
            (b) => b.id === order?.client.branchId,
          )?.receivingDeliveryCosts as {
            governorate: Governorate;
            cost: number;
          }[];

          if (data.branchReportType === "forwarded") {
            cost =
              forwardedDeliveryCosts?.find(
                (governorateDeliveryCost: {
                  governorate: Governorate;
                  cost: number;
                }) => {
                  return (
                    governorateDeliveryCost.governorate === order?.governorate
                  );
                },
              )?.cost ?? 0;
          } else if (data.branchReportType === "received") {
            cost =
              receivingDeliveryCosts?.find(
                (governorateDeliveryCost: {
                  governorate: Governorate;
                  cost: number;
                }) => {
                  return (
                    governorateDeliveryCost.governorate === order?.governorate
                  );
                },
              )?.cost ?? 0;
          }
        }

        if (data.branchReportType === "forwarded") {
          forwardedBranchNet = cost;
        } else if (data.branchReportType === "received") {
          receivingBranchNet = cost;
        }

        updatedOrders.push({
          id: order?.id!!,
          branchNet: order?.paidAmount!! - cost,
          forwardedBranchNet,
          receivingBranchNet,
        });
      }

      // single DB update driven by the per-order computed values
      if (updatedOrders.length) {
        const CHUNK_SIZE = 5000;

        for (let i = 0; i < updatedOrders.length; i += CHUNK_SIZE) {
          const chunk = updatedOrders.slice(i, i + CHUNK_SIZE);
          if (chunk.length === 0) continue;

          await prisma.$executeRaw`
                  UPDATE "Order" o
                  SET
                    "branchNet"          = v."branchNet",
                    "forwardedBranchNet" = v."forwardedBranchNet",
                    "receivingBranchNet" = v."receivingBranchNet"
                  FROM (
                    VALUES ${Prisma.join(
                      chunk.map(
                        (u) =>
                          Prisma.sql`(
                            ${u.id}::text,
                            ${u.branchNet}::double precision,
                            ${u.forwardedBranchNet ?? 0}::double precision,
                            ${u.receivingBranchNet ?? 0}::double precision
                          )`,
                      ),
                    )}
                  ) AS v("id", "branchNet", "forwardedBranchNet", "receivingBranchNet")
                  WHERE o."id" = v."id";
                `;
        }
      }
    }

    /* ===============================
       DELIVERY AGENT REPORT
    =============================== */
    if (data.costs.reportType === ReportType.DELIVERY_AGENT) {
      // build response
      for (const order of data.orders) {
        let deliveryAgentNet = data.costs.deliveryAgentDeliveryCost ?? 0;
        if (deliveryAgentNet === 0) {
          deliveryAgentNet = order?.deliveryAgent?.deliveryCost ?? 0;
        }
        if (order?.forwardedFrom.activeProfit) {
          const cost = order.forwardedFrom.branchCosts?.find(
            (c) => c.branchId === order.branch?.id,
          );
          if (cost) {
            deliveryAgentNet =
              deliveryAgentNet > cost.receivingBranchProfit
                ? cost.receivingBranchProfit - 250
                : deliveryAgentNet - 250;
          }
        } else {
          // Store costs override the client's when the store's active profit is on.
          const {activeProfit, cost} = resolveBranchCost({
            store: order?.store,
            client: order?.client,
            branchId: order?.branch?.id,
          });
          if (activeProfit && cost) {
            deliveryAgentNet =
              deliveryAgentNet > cost.receivingBranchProfit
                ? cost.receivingBranchProfit - 250
                : deliveryAgentNet - 250;
          }
        }

        const companyNet = (order?.paidAmount || 0) - deliveryAgentNet;

        updatedOrders.push({
          id: order?.id!!,
          deliveryAgentNet,
          companyNet,
        });
      }

      // single DB update
      await prisma.$executeRaw`
            UPDATE "Order" o
            SET
              "deliveryAgentNet" = v."deliveryAgentNet",
              "companyNet" = v."companyNet"
            FROM (
              VALUES ${Prisma.join(
                updatedOrders.map(
                  (u) =>
                    Prisma.sql`(${u.id}::text, ${u.deliveryAgentNet}::double precision, ${u.companyNet}::double precision)`,
                ),
              )}
            ) AS v("id", "deliveryAgentNet", "companyNet")
            WHERE o."id" = v."id";
          `;
    }
    /* ===============================
       COMPANY REPORT
    =============================== */
    if (
      data.costs.reportType === ReportType.COMPANY &&
      (data.costs.baghdadDeliveryCost || data.costs.governoratesDeliveryCost)
    ) {
      for (const order of data.orders) {
        const cost =
          order?.governorate === Governorate.BAGHDAD
            ? data.costs.baghdadDeliveryCost
            : data.costs.governoratesDeliveryCost;

        if (!cost) continue;

        updatedOrders.push({
          id: order?.id!!,
          companyNet: order?.paidAmount!! - cost,
        });
      }

      // single DB update
      await prisma.$executeRaw`
    UPDATE "Order"
    SET
      "companyNet" =
        "paidAmount" -
        CASE
          WHEN "governorate" = 'BAGHDAD'
            THEN ${data.costs.baghdadDeliveryCost}
          ELSE ${data.costs.governoratesDeliveryCost}
        END
    WHERE id = ANY(${data.ordersIDs});
  `;
    }
    return updatedOrders;
  }

  async updateOrder(
    data: {
      orderID: string;
      orderData: OrderUpdateType;
      loggedInUser: loggedInUserType;
    },
    orderData: any,
  ) {
    // Calculate order costs
    let profits:
      | {
          deliveryAgentCost: number;
          forwardedProfit: number;
          receivingBranchNet: number;
          insideProfit: number;
        }
      | undefined = undefined;

    let companyNet = orderData?.companyNet;
    let clientNet = orderData?.clientNet;
    let newDeliveryCost = orderData?.deliveryCost
      ? orderData?.deliveryCost
      : orderData?.oldDeliveryCost;
    let oldDeliveryCost = orderData?.deliveryCost
      ? orderData?.deliveryCost
      : orderData?.oldDeliveryCost;
    let weight = (data.orderData.weight as number) || orderData?.weight || 0;

    if (
      data.orderData.branchID ||
      data.orderData.governorate ||
      data.orderData.status === "DELIVERED" ||
      data.orderData.status === "REPLACED" ||
      data.orderData.status === "PARTIALLY_RETURNED"
    ) {
      newDeliveryCost = await this.getDeliverCost(
        orderData?.client.id!!,
        data.orderData.governorate || orderData.governorate,
        data.orderData.branchID ? data.orderData.branchID : orderData.branch.id,
        data.orderData.storeID ?? orderData?.store?.id,
      );
      profits = await this.getProfits(orderData);
    }

    if (data.orderData.paidAmount) {
      // calculate client net
      const deliveryCost = newDeliveryCost
        ? newDeliveryCost
        : ((orderData?.deliveryCost || 0) as number);
      clientNet = data.orderData.paidAmount - deliveryCost;
    } else {
      const deliveryCost = newDeliveryCost
        ? newDeliveryCost
        : ((orderData?.deliveryCost || 0) as number);
      clientNet = orderData
        ? +orderData?.paidAmount - deliveryCost
        : -deliveryCost;
    }

    if (data.orderData.status === "RETURNED") {
      newDeliveryCost = 0;
      clientNet = 0;
    }

    const order = await prisma.order.update({
      where: {
        id: data.orderID,
      },
      data: {
        quantity: data.orderData.quantity,
        totalCost: data.orderData.totalCost,
        paidAmount: data.orderData.paidAmount,
        receiptNumber: data.orderData.receiptNumber,
        processingStatus: data.orderData.processingStatus,
        governorate: data.orderData.governorate
          ? data.orderData.governorate
          : undefined,
        location: data.orderData.locationID
          ? {
              connect: {
                id: data.orderData.locationID,
              },
            }
          : undefined,
        clientNet: clientNet,
        deliveriedAt:
          data.orderData.status === "DELIVERED" ||
          data.orderData.status === "REPLACED" ||
          data.orderData.status === "PARTIALLY_RETURNED"
            ? new Date()
            : undefined,
        deliveryCost: newDeliveryCost,
        oldDeliveryCost: oldDeliveryCost,
        deliveryAgentNet: profits?.deliveryAgentCost,
        insideBranchNet: profits?.insideProfit,
        forwardedBranchNet: profits?.forwardedProfit,
        receivingBranchNet: profits?.receivingBranchNet,
        weight: weight,
        companyNet: companyNet,
        discount: data.orderData.discount,
        recipientName: data.orderData.recipientName,
        recipientPhones: data.orderData.recipientPhones
          ? data.orderData.recipientPhones
          : data.orderData.recipientPhone
            ? [data.orderData.recipientPhone]
            : undefined,
        recipientAddress: data.orderData.recipientAddress,
        notes: data.orderData.notes,
        currentLocation: data.orderData.currentLocation,
        status: data.orderData.status,
        secondaryStatus: data.orderData.secondaryStatus,
        confirmed: data.orderData.forwardedCompanyID
          ? false
          : data.orderData.confirmed,
        details: data.orderData.details,
        clientNotes: data.orderData.clientNotes,
        deliveryType: data.orderData.deliveryType,
        receivedAt: data.orderData.received ? new Date() : undefined,
        deliveryDate: data.orderData.deliveryAgentID
          ? new Date()
          : data.orderData.deliveryDate,
        forwardedToMainRepo:
          data.orderData.status === "IN_MAIN_REPOSITORY"
            ? false
            : data.orderData.forwardedToMainRepo,
        forwardedToGov: data.orderData.forwardedToGov,
        forwardedBranchId:
          data.orderData.forwardedBranchId === -1
            ? null
            : data.orderData.forwardedBranchId,
        receivedBranchId:
          data.orderData.receivedBranchId === -1
            ? null
            : data.orderData.receivedBranchId,
        forwardedRepo:
          data.orderData.secondaryStatus === "IN_REPOSITORY"
            ? null
            : data.orderData.forwardedRepo,
        company: data.orderData.forwardedCompanyID
          ? {
              connect: {
                id: data.orderData.forwardedCompanyID,
              },
            }
          : undefined,
        forwarded: data.orderData.forwardedCompanyID ? true : undefined,
        forwardedBy: data.orderData.forwardedCompanyID
          ? {
              connect: {
                id: data.loggedInUser.id,
              },
            }
          : undefined,
        forwardedAt: data.orderData.forwardedCompanyID ? new Date() : undefined,
        forwardedFrom: data.orderData.forwardedCompanyID
          ? {
              connect: {
                id: data.loggedInUser.companyID as number,
              },
            }
          : undefined,
        processed: data.orderData.processed,
        processedBy: data.orderData.processed
          ? {connect: {id: data.loggedInUser.id}}
          : undefined,
        deliveryAgent:
          // unlink delivery agent if null
          data.orderData.deliveryAgentID === null
            ? {
                disconnect: true,
              }
            : data.orderData.deliveryAgentID !== undefined
              ? {
                  connect: {
                    id: data.orderData.deliveryAgentID,
                  },
                }
              : undefined,
        // Delivery agents' daily limit: when the current agent was assigned
        // (a new delivery assignment, not a pickup from the client).
        deliveryAgentAssignedAt:
          data.orderData.deliveryAgentID === null
            ? null
            : data.orderData.deliveryAgentID !== undefined &&
                data.orderData.deliveryAgentID !==
                  orderData?.deliveryAgent?.id &&
                data.orderData.status !== "WITH_RECEIVING_AGENT"
              ? new Date()
              : undefined,

        repository: data.orderData.repositoryID
          ? {
              connect: {
                id: data.orderData.repositoryID,
              },
            }
          : undefined,
        branch: data.orderData.branchID
          ? {
              connect: {
                id: data.orderData.branchID,
              },
            }
          : undefined,
        client: data.orderData.clientID
          ? {
              connect: {
                id: data.orderData.clientID,
              },
            }
          : undefined,
        store: data.orderData.storeID
          ? {
              connect: {
                id: data.orderData.storeID,
              },
            }
          : undefined,
      },
      select: orderSelect,
    });

    let chatMembers = await messageController.getOrderChatMembers(order.id);

    // const initialMessages=await this.getChatMessages(orderId,userId)

    chatMembers.forEach((member) => {
      io.to(`${member}`).emit("newUpdate", {id: order.id});
    });

    const RECEIVING_AGENT = await prisma.employee.findMany({
      where: {
        role: "RECEIVING_AGENT",
        inquiryClients: {
          some: {
            clientId: order.client.user.id,
          },
        },
      },
      select: {
        id: true,
      },
    });

    RECEIVING_AGENT.map((e) => {
      io.to(`${e.id}`).emit("newUpdate", {id: order.id});
    });

    return orderReform(order);
  }

  async updateOrderForClient(
    data: {
      orderID: string;
      orderData: OrderUpdateType;
      loggedInUser: loggedInUserType;
    },
    orderData: any,
  ) {
    // Calculate order costs
    let profits:
      | {
          deliveryAgentCost: number;
          forwardedProfit: number;
          receivingBranchNet: number;
          insideProfit: number;
        }
      | undefined = undefined;

    let companyNet = orderData?.companyNet;
    let clientNet = orderData?.clientNet;
    let newDeliveryCost = orderData?.deliveryCost
      ? orderData?.deliveryCost
      : orderData?.oldDeliveryCost;
    let oldDeliveryCost = orderData?.deliveryCost
      ? orderData?.deliveryCost
      : orderData?.oldDeliveryCost;

    if (data.orderData.governorate) {
      newDeliveryCost = await this.getDeliverCost(
        orderData?.client.id!!,
        data.orderData.governorate || orderData.governorate,
        data.orderData.branchID ? data.orderData.branchID : orderData.branch.id,
        data.orderData.storeID ?? orderData?.store?.id,
      );
      profits = await this.getProfits(orderData);
    }

    const deliveryCost = newDeliveryCost
      ? newDeliveryCost
      : ((orderData?.deliveryCost || 0) as number);
    clientNet = orderData
      ? +orderData?.paidAmount - deliveryCost
      : -deliveryCost;

    const order = await prisma.order.update({
      where: {
        id: data.orderID,
      },
      data: {
        quantity: data.orderData.quantity,
        totalCost: data.orderData.totalCost,
        receiptNumber: data.orderData.receiptNumber,
        governorate: data.orderData.governorate
          ? data.orderData.governorate
          : undefined,
        location: data.orderData.locationID
          ? {
              connect: {
                id: data.orderData.locationID,
              },
            }
          : undefined,
        clientNet: clientNet,
        deliveryCost: newDeliveryCost,
        oldDeliveryCost: oldDeliveryCost,
        deliveryAgentNet: profits?.deliveryAgentCost,
        insideBranchNet: profits?.insideProfit,
        forwardedBranchNet: profits?.forwardedProfit,
        receivingBranchNet: profits?.receivingBranchNet,
        companyNet: companyNet,
        recipientName: data.orderData.recipientName,
        recipientPhones: data.orderData.recipientPhones
          ? data.orderData.recipientPhones
          : data.orderData.recipientPhone
            ? [data.orderData.recipientPhone]
            : undefined,
        recipientAddress: data.orderData.recipientAddress,
        notes: data.orderData.notes,
        details: data.orderData.details,
        branch: data.orderData.branchID
          ? {
              connect: {
                id: data.orderData.branchID,
              },
            }
          : undefined,
        store: data.orderData.storeID
          ? {
              connect: {
                id: data.orderData.storeID,
              },
            }
          : undefined,
      },
      select: orderSelect,
    });

    return orderReform(order);
  }

  async deleteOrder(data: {orderID: string}) {
    const deletedOrder = await prisma.order.delete({
      where: {
        id: data.orderID,
      },
    });
    return deletedOrder;
  }

  async deactivateOrder(data: {orderID: string; deletedByID: number}) {
    const deletedOrder = await prisma.order.update({
      where: {
        id: data.orderID,
      },
      data: {
        deleted: true,
        deletedAt: new Date(),
        deletedBy: {
          connect: {
            id: data.deletedByID,
          },
        },
      },
    });
    return deletedOrder;
  }

  async reactivateOrder(data: {orderID: string}) {
    const deletedOrder = await prisma.order.update({
      where: {
        id: data.orderID,
      },
      data: {
        deleted: false,
      },
    });
    return deletedOrder;
  }

  async getOrdersStatistics(data: {
    filters: OrdersStatisticsFiltersType;
    loggedInUser: loggedInUserType;
  }) {
    const {filters, loggedInUser} = data;

    const isManagerOrMainRepo =
      loggedInUser?.role === "COMPANY_MANAGER" || loggedInUser?.mainRepository;

    let branchConstraintsA: Prisma.OrderWhereInput[] = [];
    let branchConstraintsB: Prisma.OrderWhereInput[] = [];

    if (
      filters.orderType === "forwardedAll" &&
      isManagerOrMainRepo &&
      filters.branchID
    ) {
      branchConstraintsA = [
        {client: {branchId: filters.branchID}},
        {branchId: {not: filters.branchID}},
      ];
    } else if (filters.orderType === "forwardedAll" && isManagerOrMainRepo) {
      branchConstraintsA = [{client: {branchId: {not: loggedInUser.branchId}}}];
    } else if (filters.orderType === "forwardedAll") {
      branchConstraintsA = [
        {client: {branchId: loggedInUser?.branchId}},
        {branchId: {not: loggedInUser?.branchId}},
      ];
    } else if (
      filters.orderType === "receivedAll" &&
      filters.branchID &&
      loggedInUser?.role !== "COMPANY_MANAGER" &&
      !loggedInUser?.mainCompany
    ) {
      branchConstraintsA = [
        {client: {branchId: filters.branchID}},
        {branchId: {not: filters.branchID}},
      ];
    } else if (filters.orderType === "inside") {
      branchConstraintsA = [
        {client: {branchId: loggedInUser?.branchId}},
        {branchId: loggedInUser?.branchId},
      ];
    }

    if (
      filters.orderType === "receivedAll" &&
      isManagerOrMainRepo &&
      filters.branchID
    ) {
      branchConstraintsB = [
        {branchId: filters.branchID},
        {client: {branchId: {not: filters.branchID}}},
      ];
    } else if (filters.orderType === "receivedAll" && isManagerOrMainRepo) {
      branchConstraintsB = [{branchId: {not: loggedInUser.branchId}}];
    } else if (
      filters.orderType === "forwardedAll" &&
      filters.branchID &&
      loggedInUser?.role !== "COMPANY_MANAGER" &&
      !loggedInUser?.mainCompany
    ) {
      branchConstraintsB = [
        {branchId: filters.branchID},
        {client: {branchId: {not: filters.branchID}}},
      ];
    } else if (filters.orderType === "receivedAll") {
      branchConstraintsB = [{branchId: loggedInUser?.branchId}];
    }

    const isClientLike =
      loggedInUser.role === "CLIENT" ||
      loggedInUser.role === "INQUIRY_EMPLOYEE" ||
      loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT" ||
      loggedInUser.role === "CLIENT_ASSISTANT";

    const isBranchScoped =
      loggedInUser.role === "REPOSITORIY_EMPLOYEE" ||
      loggedInUser.role === "BRANCH_MANAGER";

    let statusReportOR: Prisma.OrderWhereInput[] | undefined;

    if (isClientLike) {
      statusReportOR = [
        {
          hasDeliveredClientReport: false,
          status: {not: "RETURNED"},
        },
        {
          hasReturnedClientReport: false,
          status: {in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"]},
        },
      ];
    } else if (loggedInUser.role === "DELIVERY_AGENT") {
      statusReportOR = [
        {
          OR: [
            {deliveryAgentReport: {is: null}},
            {deliveryAgentReport: {report: {deleted: true}}},
          ],
          status: {notIn: ["RETURNED"]},
        },
        {
          secondaryStatus: "WITH_AGENT",
          status: {in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"]},
        },
      ];
    } else if (isBranchScoped) {
      statusReportOR = [
        {
          branchId: loggedInUser.branchId,
          status: {not: "WITH_RECEIVING_AGENT"},
        },
        {
          client: {branchId: loggedInUser?.branchId},
          status: {not: "WITH_RECEIVING_AGENT"},
        },
        {
          status: "WITH_RECEIVING_AGENT",
          deliveryAgent: {branchId: loggedInUser.branchId},
        },
      ];
    } else if (
      loggedInUser?.role !== "COMPANY_MANAGER" &&
      loggedInUser?.role !== "RECEIVING_AGENT"
    ) {
      statusReportOR = [{branchId: loggedInUser?.branchId}];
    } else {
      statusReportOR = undefined;
    }

    const isClientAssistant =
      loggedInUser.role === "CLIENT_ASSISTANT" ||
      loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT";

    const cacheKey = `orders:stats:u:${data.loggedInUser.id}:r:${data.loggedInUser.role}:f:${this.hashFilters(data.filters)}`;

    const cached = await redis.get(cacheKey);

    if (cached) {
      return JSON.parse(cached) as {
        ordersStatisticsByStatus: {
          status:
            | "REGISTERED"
            | "READY_TO_SEND"
            | "WITH_DELIVERY_AGENT"
            | "DELIVERED"
            | "REPLACED"
            | "PARTIALLY_RETURNED"
            | "RETURNED"
            | "POSTPONED"
            | "CHANGE_ADDRESS"
            | "RESEND"
            | "WITH_RECEIVING_AGENT"
            | "PROCESSING"
            | "IN_MAIN_REPOSITORY"
            | "IN_GOV_REPOSITORY";
          totalCost: number;
          count: number;
          name: string;
          icon: string;
          inside: boolean;
        }[];
        ordersStatisticsByGovernorate: {
          governorate:
            | "AL_ANBAR"
            | "BABIL"
            | "BABIL_COMPANIES"
            | "BAGHDAD"
            | "BASRA"
            | "DHI_QAR"
            | "AL_QADISIYYAH"
            | "DIYALA"
            | "DUHOK"
            | "ERBIL"
            | "KARBALA"
            | "KIRKUK"
            | "MAYSAN"
            | "MUTHANNA"
            | "NAJAF"
            | "NINAWA"
            | "SALAH_AL_DIN"
            | "SULAYMANIYAH"
            | "WASIT";
          totalCost: number;
          count: number;
        }[];
        allOrdersStatistics: {
          totalCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutClientReport: {
          totalCost: number;
          deliveryCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutDeliveryReport: {
          totalCost: number;
          deliveryCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutBranchReport: {
          totalCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutCompanyReport: {
          totalCost: number;
          count: number;
        };
        todayOrdersStatistics: {
          totalCost: number;
          count: number;
        };
      };
    }

    const now = new Date();

    const start = new Date(now);
    start.setHours(23, 0, 0, 0);

    // if current time is before 11 PM, today's business day started yesterday 11 PM
    if (now < start) {
      start.setDate(start.getDate() - 1);
    }

    const end = new Date(start);
    end.setDate(end.getDate() + 1);

    const filtersReformed =
      data.loggedInUser.role === "INQUIRY_EMPLOYEE"
        ? {
            AND: [
              data.filters.inquiryCompaniesIDs
                ? {
                    companyId: data.filters.companyID,
                    forwardedFromId: {in: data.filters.inquiryCompaniesIDs},
                  }
                : {
                    OR: [
                      {
                        companyId: data.filters.companyID,
                      },
                      {
                        forwardedFromId: data.filters.companyID,
                      },
                    ],
                  },
              {
                status: data.filters.inquiryStatuses
                  ? {
                      in: data.filters.inquiryStatuses,
                    }
                  : undefined,
              },
              {
                deleted: false,
              },
              {
                branchId: data.filters.orderType
                  ? undefined
                  : data.filters.inquiryBranchesIDs
                    ? {
                        in: data.filters.inquiryBranchesIDs,
                      }
                    : data.loggedInUser.mainRepository
                      ? undefined
                      : data.loggedInUser.branchId,
              },
              {
                deliveryAgentId: data.filters.inquiryDeliveryAgentsIDs
                  ? {
                      in: data.filters.inquiryDeliveryAgentsIDs,
                    }
                  : undefined,
              },
              {
                storeId: data.filters.inquiryStoresIDs
                  ? {
                      in: data.filters.inquiryStoresIDs,
                    }
                  : undefined,
              },
              {
                OR: [
                  {
                    branchId: data.filters.inquiryBranchesIDs
                      ? {in: data.filters.inquiryBranchesIDs}
                      : undefined,
                  },
                  {
                    forwardedBranchId:
                      data.filters.orderType === "forwarded" &&
                      data.filters.inquiryBranchesIDs
                        ? {in: data.filters.inquiryBranchesIDs}
                        : data.filters.orderType === "forwarded"
                          ? {not: null}
                          : undefined,
                  },
                  {
                    receivedBranchId:
                      data.filters.orderType === "receiving" &&
                      data.filters.inquiryBranchesIDs
                        ? {in: data.filters.inquiryBranchesIDs}
                        : data.filters.orderType === "receiving"
                          ? {not: null}
                          : undefined,
                  },
                ],
              },
            ],
          }
        : ({
            AND: [
              {
                OR: [
                  {companyId: filters.companyID},
                  {
                    forwardedFromId: filters.inquiryCompaniesIDs
                      ? {in: [...filters.inquiryCompaniesIDs]}
                      : filters.companyID,
                  },
                ],
              },
              {
                branchId: filters.inquiryBranchesIDs
                  ? {in: filters.inquiryBranchesIDs}
                  : undefined,
              },
              {
                storeId: isClientAssistant
                  ? {in: filters.inquiryStoresIDs}
                  : filters.storeID,
              },
              {
                clientId: filters.inquiryClientsIDs
                  ? {in: [...filters.inquiryClientsIDs]}
                  : filters.clientID,
              },
              {deliveryAgentId: filters.deliveryAgentID},
              {deleted: false},
              ...(branchConstraintsA.length ? [{AND: branchConstraintsA}] : []),
              ...(branchConstraintsB.length ? [{AND: branchConstraintsB}] : []),
            ],
          } satisfies Prisma.OrderWhereInput);

    const {role, permissions} = data.loggedInUser;

    const needsClientReportStat =
      role === "CLIENT" ||
      (role === "CLIENT_ASSISTANT" && permissions?.includes("MANAGE_REPORTS"));

    const needsDeliveryReportStat = role === "DELIVERY_AGENT";

    // zero default for skipped aggregates — matches the aggregate result shape
    const emptyAggregate = {
      _sum: {paidAmount: null, deliveryCost: null, deliveryAgentNet: null},
      _count: {id: 0},
    };

    // Same filters through the order's own columns (see fastOrderWhere): much less to read.
    const rewriteWhere = createOrderWhereRewriter();
    const [fastFilters, fastStatusOR] = await Promise.all([
      rewriteWhere(filtersReformed as Prisma.OrderWhereInput),
      statusReportOR
        ? Promise.all(statusReportOR.map(rewriteWhere))
        : Promise.resolve(undefined),
    ]);

    const [
      ordersStatisticsByStatus,
      ordersStatisticsByGovernorate,
      allOrdersStatisticsWithoutClientReport,
      allOrdersStatisticsWithoutDeliveryReport,
      todayOrdersStatistics,
    ] = await Promise.all([
      prisma.order.groupBy({
        by: ["status"],
        _sum: {totalCost: true},
        _count: {id: true},
        where: {...fastFilters, OR: fastStatusOR},
      }),

      prisma.order.groupBy({
        by: ["governorate"],
        _sum: {totalCost: true},
        _count: {id: true},
        where: {...fastFilters},
      }),

      // only run for CLIENT / CLIENT_ASSISTANT-with-permission
      needsClientReportStat
        ? prisma.order.aggregate({
            _sum: {paidAmount: true, deliveryCost: true},
            _count: {id: true},
            where: {
              ...fastFilters,
              status: {in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"]},
              hasDeliveredClientReport: false,
            },
          })
        : Promise.resolve(emptyAggregate),

      // only run for DELIVERY_AGENT
      needsDeliveryReportStat
        ? prisma.order.aggregate({
            _sum: {paidAmount: true, deliveryAgentNet: true},
            _count: {id: true},
            where: {
              ...fastFilters,
              OR: [
                {deliveryAgentReport: {is: null}},
                {deliveryAgentReport: {report: {deleted: true}}},
              ],
              status: {in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"]},
            },
          })
        : Promise.resolve(emptyAggregate),

      prisma.order.aggregate({
        _sum: {totalCost: true},
        _count: {id: true},
        where: {
          ...fastFilters,
          deliveryDate:
            role === "DELIVERY_AGENT"
              ? {gte: new Date(Date.now() - 22 * 60 * 60 * 1000)}
              : undefined,
          receivedAt:
            role !== "DELIVERY_AGENT" ? {gte: start, lt: end} : undefined,
        },
      }),
    ]);

    const result = statisticsReformed({
      ordersStatisticsByStatus,
      ordersStatisticsByGovernorate,
      todayOrdersStatistics:
        data.filters.orderType !== "forwardedAll" &&
        data.filters.orderType !== "receivedAll" &&
        data.loggedInUser.role === "BRANCH_MANAGER"
          ? {
              _count: {
                id: 0,
              },
              _sum: {
                totalCost: 0,
              },
            }
          : todayOrdersStatistics,
      allOrdersStatisticsWithoutDeliveryReport,
      allOrdersStatisticsWithoutClientReport,
    });

    await redis.set(cacheKey, JSON.stringify(result), "EX", 60);

    return {
      ...result,
    };
  }

  async getOrdersStatisticsV2(data: {
    filters: OrdersStatisticsFiltersType;
    loggedInUser: loggedInUserType;
  }) {
    const {filters, loggedInUser} = data;

    const isManagerOrMainRepo =
      loggedInUser?.role === "COMPANY_MANAGER" || loggedInUser?.mainRepository;

    let branchConstraintsA: Prisma.OrderWhereInput[] = [];
    let branchConstraintsB: Prisma.OrderWhereInput[] = [];

    if (
      filters.orderType === "forwardedAll" &&
      isManagerOrMainRepo &&
      filters.branchID
    ) {
      branchConstraintsA = [
        {client: {branchId: filters.branchID}},
        {branchId: {not: filters.branchID}},
      ];
    } else if (filters.orderType === "forwardedAll" && isManagerOrMainRepo) {
      branchConstraintsA = [{client: {branchId: {not: loggedInUser.branchId}}}];
    } else if (filters.orderType === "forwardedAll") {
      branchConstraintsA = [
        {client: {branchId: loggedInUser?.branchId}},
        {branchId: {not: loggedInUser?.branchId}},
      ];
    } else if (
      filters.orderType === "receivedAll" &&
      filters.branchID &&
      loggedInUser?.role !== "COMPANY_MANAGER" &&
      !loggedInUser?.mainCompany
    ) {
      branchConstraintsA = [
        {client: {branchId: filters.branchID}},
        {branchId: {not: filters.branchID}},
      ];
    } else if (filters.orderType === "inside") {
      branchConstraintsA = [
        {client: {branchId: loggedInUser?.branchId}},
        {branchId: loggedInUser?.branchId},
      ];
    }

    if (
      filters.orderType === "receivedAll" &&
      isManagerOrMainRepo &&
      filters.branchID
    ) {
      branchConstraintsB = [
        {branchId: filters.branchID},
        {client: {branchId: {not: filters.branchID}}},
      ];
    } else if (filters.orderType === "receivedAll" && isManagerOrMainRepo) {
      branchConstraintsB = [{branchId: {not: loggedInUser.branchId}}];
    } else if (
      filters.orderType === "forwardedAll" &&
      filters.branchID &&
      loggedInUser?.role !== "COMPANY_MANAGER" &&
      !loggedInUser?.mainCompany
    ) {
      branchConstraintsB = [
        {branchId: filters.branchID},
        {client: {branchId: {not: filters.branchID}}},
      ];
    } else if (filters.orderType === "receivedAll") {
      branchConstraintsB = [{branchId: loggedInUser?.branchId}];
    }

    const isClientLike =
      loggedInUser.role === "CLIENT" ||
      loggedInUser.role === "INQUIRY_EMPLOYEE" ||
      loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT" ||
      loggedInUser.role === "CLIENT_ASSISTANT";

    const isBranchScoped =
      loggedInUser.role === "REPOSITORIY_EMPLOYEE" ||
      loggedInUser.role === "BRANCH_MANAGER";

    let statusReportOR: Prisma.OrderWhereInput[] | undefined;

    if (isClientLike) {
      statusReportOR = [
        {
          hasDeliveredClientReport: false,
          status: {not: "RETURNED"},
        },
        {
          hasReturnedClientReport: false,
          status: {in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"]},
        },
      ];
    } else if (loggedInUser.role === "DELIVERY_AGENT") {
      statusReportOR = [
        {
          OR: [
            {deliveryAgentReport: {is: null}},
            {deliveryAgentReport: {report: {deleted: true}}},
          ],
          status: {notIn: ["RETURNED"]},
        },
        {
          secondaryStatus: "WITH_AGENT",
          status: {in: ["RETURNED", "REPLACED", "PARTIALLY_RETURNED"]},
        },
      ];
    } else if (isBranchScoped) {
      statusReportOR = [
        {
          branch: {id: loggedInUser.branchId},
          status: {not: "WITH_RECEIVING_AGENT"},
        },
        {
          client: {branchId: loggedInUser?.branchId},
          status: {not: "WITH_RECEIVING_AGENT"},
        },
        {
          status: "WITH_RECEIVING_AGENT",
          deliveryAgent: {branchId: loggedInUser.branchId},
        },
      ];
    } else if (
      loggedInUser?.role !== "COMPANY_MANAGER" &&
      loggedInUser?.role !== "RECEIVING_AGENT"
    ) {
      statusReportOR = [{branch: {id: loggedInUser?.branchId}}];
    } else {
      statusReportOR = undefined;
    }

    const isClientAssistant =
      loggedInUser.role === "CLIENT_ASSISTANT" ||
      loggedInUser.role === "EMPLOYEE_CLIENT_ASSISTANT";

    const cacheKey = `orders:stats:u:${data.loggedInUser.id}:r:${data.loggedInUser.role}:f:${this.hashFilters(data.filters)}`;

    const cached = await redis.get(cacheKey);

    if (cached) {
      return JSON.parse(cached) as {
        ordersStatisticsByStatus: {
          status:
            | "REGISTERED"
            | "READY_TO_SEND"
            | "WITH_DELIVERY_AGENT"
            | "DELIVERED"
            | "REPLACED"
            | "PARTIALLY_RETURNED"
            | "RETURNED"
            | "POSTPONED"
            | "CHANGE_ADDRESS"
            | "RESEND"
            | "WITH_RECEIVING_AGENT"
            | "PROCESSING"
            | "IN_MAIN_REPOSITORY"
            | "IN_GOV_REPOSITORY";
          totalCost: number;
          count: number;
          name: string;
          icon: string;
          inside: boolean;
        }[];
        ordersStatisticsByGovernorate: {
          governorate:
            | "AL_ANBAR"
            | "BABIL"
            | "BABIL_COMPANIES"
            | "BAGHDAD"
            | "BASRA"
            | "DHI_QAR"
            | "AL_QADISIYYAH"
            | "DIYALA"
            | "DUHOK"
            | "ERBIL"
            | "KARBALA"
            | "KIRKUK"
            | "MAYSAN"
            | "MUTHANNA"
            | "NAJAF"
            | "NINAWA"
            | "SALAH_AL_DIN"
            | "SULAYMANIYAH"
            | "WASIT";
          totalCost: number;
          count: number;
        }[];
        allOrdersStatistics: {
          totalCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutClientReport: {
          totalCost: number;
          deliveryCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutDeliveryReport: {
          totalCost: number;
          deliveryCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutBranchReport: {
          totalCost: number;
          count: number;
        };
        allOrdersStatisticsWithoutCompanyReport: {
          totalCost: number;
          count: number;
        };
        todayOrdersStatistics: {
          totalCost: number;
          count: number;
        };
      };
    }

    const now = new Date();

    const start = new Date(now);
    start.setHours(23, 0, 0, 0);

    // if current time is before 11 PM, today's business day started yesterday 11 PM
    if (now < start) {
      start.setDate(start.getDate() - 1);
    }

    const end = new Date(start);
    end.setDate(end.getDate() + 1);

    const filtersReformed =
      data.loggedInUser.role === "INQUIRY_EMPLOYEE"
        ? {
            AND: [
              {
                status: data.filters.inquiryStatuses
                  ? {
                      in: data.filters.inquiryStatuses,
                    }
                  : undefined,
              },
              {
                deleted: false,
              },
              {
                governorate: data.filters.inquiryGovernorates
                  ? {
                      in: data.filters.inquiryGovernorates,
                    }
                  : undefined,
              },
              {
                deliveryAgentId: data.filters.inquiryDeliveryAgentsIDs
                  ? {
                      in: data.filters.inquiryDeliveryAgentsIDs,
                    }
                  : undefined,
              },
              {
                storeId: data.filters.inquiryStoresIDs
                  ? {
                      in: data.filters.inquiryStoresIDs,
                    }
                  : undefined,
              },
              data.filters.inquiryCompaniesIDs
                ? {
                    companyId: data.filters.companyID,
                    forwardedFromId: {in: data.filters.inquiryCompaniesIDs},
                  }
                : {
                    OR: [
                      {
                        companyId: data.filters.companyID,
                      },
                      {
                        forwardedFromId: data.filters.companyID,
                      },
                    ],
                  },
              {
                locationId: data.filters.inquiryLocationsIDs
                  ? {
                      in: data.filters.inquiryLocationsIDs,
                    }
                  : undefined,
              },
              {
                OR:
                  !data.filters.orderType &&
                  data.loggedInUser.mainRepository &&
                  data.filters.inquiryBranchesIDs?.length
                    ? [
                        {
                          branchId: {in: data.filters.inquiryBranchesIDs},
                        },
                        {
                          client: {
                            branchId: {in: data.filters.inquiryBranchesIDs},
                          },
                        },
                      ]
                    : data.filters.orderType === "receiving" &&
                        data.loggedInUser.mainRepository &&
                        data.filters.inquiryBranchesIDs?.length
                      ? [
                          {
                            branchId: {in: data.filters.inquiryBranchesIDs},
                          },
                        ]
                      : data.filters.orderType === "forwarded" &&
                          data.loggedInUser.mainRepository &&
                          data.filters.inquiryBranchesIDs?.length
                        ? [
                            {
                              client: {
                                branchId: {
                                  in: data.filters.inquiryBranchesIDs,
                                },
                              },
                            },
                          ]
                        : data.filters.inquiryCompaniesIDs
                          ? []
                          : [
                              {
                                branchId: data.loggedInUser.branchId,
                              },
                              {
                                client: {
                                  branchId: data.loggedInUser.branchId,
                                },
                              },
                            ],
              },
            ],
          }
        : ({
            AND: [
              {
                OR: [
                  {companyId: filters.companyID},
                  {
                    forwardedFromId: filters.inquiryCompaniesIDs
                      ? {in: [...filters.inquiryCompaniesIDs]}
                      : filters.companyID,
                  },
                ],
              },
              {
                branchId: filters.inquiryBranchesIDs
                  ? {in: filters.inquiryBranchesIDs}
                  : undefined,
              },
              {
                storeId: isClientAssistant
                  ? {in: filters.inquiryStoresIDs}
                  : filters.storeID,
              },
              {
                clientId:
                  loggedInUser.role === "RECEIVING_AGENT"
                    ? {in: filters.inquiryClientsIDs || []}
                    : filters.inquiryClientsIDs
                      ? {in: [...filters.inquiryClientsIDs]}
                      : filters.clientID,
              },
              {deliveryAgentId: filters.deliveryAgentID},
              {deleted: false},
              ...(branchConstraintsA.length ? [{AND: branchConstraintsA}] : []),
              ...(branchConstraintsB.length ? [{AND: branchConstraintsB}] : []),
            ],
          } satisfies Prisma.OrderWhereInput);

    const {role, permissions} = data.loggedInUser;

    const needsClientReportStat =
      role === "CLIENT" ||
      (role === "CLIENT_ASSISTANT" && permissions?.includes("MANAGE_REPORTS"));

    const needsDeliveryReportStat = role === "DELIVERY_AGENT";

    // zero default for skipped aggregates — matches the aggregate result shape
    const emptyAggregate = {
      _sum: {paidAmount: null, deliveryCost: null, deliveryAgentNet: null},
      _count: {id: 0},
    };

    // Same filters through the order's own columns (see fastOrderWhere): much less to read.
    const rewriteWhere = createOrderWhereRewriter();
    const [fastFilters, fastStatusOR] = await Promise.all([
      rewriteWhere(filtersReformed as Prisma.OrderWhereInput),
      statusReportOR
        ? Promise.all(statusReportOR.map(rewriteWhere))
        : Promise.resolve(undefined),
    ]);

    const [
      ordersStatisticsByStatus,
      ordersStatisticsByGovernorate,
      allOrdersStatisticsWithoutClientReport,
      allOrdersStatisticsWithoutDeliveryReport,
      todayOrdersStatistics,
    ] = await Promise.all([
      prisma.order.groupBy({
        by: ["status"],
        _sum: {totalCost: true},
        _count: {id: true},
        where: {...fastFilters, OR: fastStatusOR},
      }),

      prisma.order.groupBy({
        by: ["governorate"],
        _sum: {totalCost: true},
        _count: {id: true},
        where: {...fastFilters},
      }),

      // only run for CLIENT / CLIENT_ASSISTANT-with-permission
      needsClientReportStat
        ? prisma.order.aggregate({
            _sum: {paidAmount: true, deliveryCost: true},
            _count: {id: true},
            where: {
              ...fastFilters,
              status: {in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"]},
              hasDeliveredClientReport: false,
            },
          })
        : Promise.resolve(emptyAggregate),

      // only run for DELIVERY_AGENT
      needsDeliveryReportStat
        ? prisma.order.aggregate({
            _sum: {paidAmount: true, deliveryAgentNet: true},
            _count: {id: true},
            where: {
              ...fastFilters,
              OR: [
                {deliveryAgentReport: {is: null}},
                {deliveryAgentReport: {report: {deleted: true}}},
              ],
              status: {in: ["DELIVERED", "PARTIALLY_RETURNED", "REPLACED"]},
            },
          })
        : Promise.resolve(emptyAggregate),

      prisma.order.aggregate({
        _sum: {totalCost: true},
        _count: {id: true},
        where: {
          ...fastFilters,
          deleted: false,
          deliveryDate:
            role === "DELIVERY_AGENT"
              ? {gte: new Date(Date.now() - 22 * 60 * 60 * 1000)}
              : undefined,
          receivedAt:
            role !== "DELIVERY_AGENT" ? {gte: start, lt: end} : undefined,
        },
      }),
    ]);

    const result = statisticsReformedV2(data.loggedInUser.companyID!!, {
      ordersStatisticsByStatus,
      ordersStatisticsByGovernorate,
      allOrdersStatisticsWithoutClientReport,
      allOrdersStatisticsWithoutDeliveryReport,
      todayOrdersStatistics:
        data.filters.orderType !== "forwardedAll" &&
        data.filters.orderType !== "receivedAll" &&
        data.loggedInUser.role === "BRANCH_MANAGER"
          ? {
              _count: {
                id: 0,
              },
              _sum: {
                totalCost: 0,
              },
            }
          : todayOrdersStatistics,
    });

    await redis.set(cacheKey, JSON.stringify(result), "EX", 60);

    return {
      ...result,
      todayOrdersStatistics: result.todayOrdersStatistics,
    };
  }

  async getOrderTimeline(data: {
    params: {orderID: string | undefined};
    filters: OrderTimelineFiltersType;
    loggedInUser: loggedInUserType;
  }) {
    const orderTimeline = await prisma.orderTimeline.findMany({
      where: {
        order: {
          id: data.params.orderID,
        },
        type:
          data.loggedInUser.role === "CLIENT" ||
          data.loggedInUser.role === "CLIENT_ASSISTANT"
            ? {notIn: ["COMPANY_CHANGE"]}
            : data.filters.types
              ? {in: data.filters.types}
              : data.filters.type,
      },
      select: orderTimelineSelect,
      orderBy: {
        createdAt: "asc",
      },
    });
    return orderTimeline.map(orderTimelineReform);
  }

  async updateManyOrderTimeline(data: {
    orderIDs: string[];
    data: OrderTimelinePieceType;
  }) {
    await prisma.orderTimeline.createMany({
      data: data.orderIDs.map((orderID) => ({
        orderId: orderID,
        type: data.data.type,
        by: data.data.by,
        old: JSON.stringify(data.data.old),
        new: JSON.stringify(data.data.new),
        message: data.data.message,
        createdAt: data.data.date,
      })),
    });
  }

  async getOrderTimelineApiKey(data: {
    params: {orderID: string | undefined};
    clientId: number;
  }) {
    const orderTimeline = await prisma.orderTimeline.findMany({
      where: {
        order: {
          id: data.params.orderID,
          // API keys can only read their own client's orders.
          clientId: data.clientId,
        },
      },
      select: orderTimelineSelect,
      orderBy: {
        createdAt: "asc",
      },
    });

    return orderTimeline.map(orderTimelineReform);
  }

  /**
   * Same rows as calling updateOrderTimeline for each entry, written with one query per
   * 1000 entries instead of one per order (a report with thousands of orders used to send
   * thousands of inserts at once and take every database connection).
   */
  async createOrderTimelines(
    entries: {orderID: string; data: OrderTimelinePieceType}[],
  ) {
    for (let i = 0; i < entries.length; i += 1000) {
      await prisma.orderTimeline.createMany({
        data: entries.slice(i, i + 1000).map((entry) => ({
          orderId: entry.orderID,
          type: entry.data.type,
          by: entry.data.by,
          old: JSON.stringify(entry.data.old),
          new: JSON.stringify(entry.data.new),
          message: entry.data.message,
          createdAt: entry.data.date,
        })),
      });
    }
  }

  async updateOrderTimeline(data: {
    orderID: string;
    data: OrderTimelinePieceType;
  }) {
    await prisma.orderTimeline.create({
      data: {
        order: {
          connect: {
            id: data.orderID,
          },
        },
        type: data.data.type,
        by: data.data.by,
        old: JSON.stringify(data.data.old),
        new: JSON.stringify(data.data.new),
        message: data.data.message,
        createdAt: data.data.date,
      },
    });
  }

  async getOrderChatMembers(data: {orderID: string}) {
    const order = await prisma.order.findUnique({
      where: {
        id: data.orderID,
      },
      select: {
        id: true,
        status: true,
        governorate: true,
        branchId: true,
        storeId: true,
        companyId: true,
        locationId: true,
        client: {
          select: {
            role: true,
            user: {
              select: {
                id: true,
                name: true,
                phone: true,
                avatar: true,
              },
            },
          },
        },
        deliveryAgent: {
          select: {
            role: true,
            user: {
              select: {
                id: true,
                name: true,
                phone: true,
                avatar: true,
              },
            },
          },
        },
        ordersInquiryEmployees: {
          select: {
            inquiryEmployee: {
              select: {
                user: {
                  select: {
                    id: true,
                    name: true,
                    phone: true,
                    avatar: true,
                  },
                },
                role: true,
              },
            },
          },
        },
      },
    });

    const inquiryEmployees = await this.getOrderInquiryEmployees({
      orderID: order?.id,
    });

    // array of chat members with no nulls

    if (!order) {
      throw new AppError("الطلب غير موجود", 404);
    }

    const chatMembers = [
      order?.client && {
        id: order?.client?.user?.id,
        name: order?.client?.user?.name,
        phone: order?.client?.user?.phone,
        avatar: order?.client?.user?.avatar,
        role: order?.client?.role,
      },
      order?.deliveryAgent && {
        id: order?.deliveryAgent?.user?.id,
        name: order?.deliveryAgent?.user?.name,
        phone: order?.deliveryAgent?.user?.phone,
        avatar: order?.deliveryAgent?.user?.avatar,
        role: order?.deliveryAgent?.role,
      },
      ...(order?.ordersInquiryEmployees?.map((orderInquiryEmployee) => {
        return {
          id: orderInquiryEmployee.inquiryEmployee.user?.id ?? null,
          name: orderInquiryEmployee.inquiryEmployee.user?.name ?? null,
          phone: orderInquiryEmployee.inquiryEmployee?.user?.phone ?? null,
          avatar: orderInquiryEmployee.inquiryEmployee.user?.avatar ?? null,
          role: orderInquiryEmployee.inquiryEmployee.role,
        };
      }) ?? []),
      ...(inquiryEmployees ?? []),
    ].filter((chatMember) => {
      return chatMember !== null;
    });

    return chatMembers;
  }

  async getOrderInquiryEmployees(data: {
    orderID: string | undefined;
    loggedInUser?: loggedInUserType;
  }) {
    let company_id: number | undefined = undefined;

    const order = await prisma.order.findUnique({
      where: {
        id: data.orderID,
      },
      select: {
        branchId: true,
        storeId: true,
        companyId: true,
        locationId: true,
        status: true,
        governorate: true,
        forwarded: true,
        forwardedFrom: {
          select: {
            id: true,
            showSupportNumbers: true,
          },
        },
        client: {
          select: {
            branchId: true,
            companyId: true,
          },
        },
        deliveryAgent: {
          select: {
            id: true,
          },
        },
        location: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!order) {
      throw new AppError("الطلب غير موجود", 404);
    }

    const orderInquiryEmployees: {
      id: number;
      name: string;
      phone: string;
      avatar: string;
      role: string;
    }[] = [];

    if (
      data.loggedInUser?.role === "CLIENT" &&
      data.loggedInUser?.companyID !== order.companyId &&
      !order.forwardedFrom?.showSupportNumbers
    ) {
      company_id = data.loggedInUser?.companyID || undefined;
    }

    (
      await prisma.employee.findMany({
        where: {
          AND: [
            {deleted: false},
            {
              companyId: company_id
                ? company_id
                : order.forwardedFrom
                  ? {in: [order.companyId, order.forwardedFrom.id]}
                  : order.companyId,
            },
            {role: "INQUIRY_EMPLOYEE"},
            {
              OR: [
                {
                  branch: {
                    repositories: {
                      some: {
                        mainRepository: true,
                      },
                    },
                  },
                  orderType: null,
                  inquiryBranches: {
                    some: {
                      branchId: {
                        in: [order.branchId!!],
                      },
                    },
                  },
                },
                order.client.branchId
                  ? {
                      branch: {
                        repositories: {
                          some: {
                            mainRepository: true,
                          },
                        },
                      },
                      orderType: null,
                      inquiryBranches: {
                        some: {
                          branchId: order.client.branchId,
                        },
                      },
                    }
                  : {},
                {
                  branch: {
                    repositories: {
                      some: {
                        mainRepository: true,
                      },
                    },
                  },
                  orderType: "receiving",
                  inquiryBranches: {
                    some: {
                      branchId: {
                        in: [order.branchId!!],
                      },
                    },
                  },
                },
                order.client.branchId
                  ? {
                      branch: {
                        repositories: {
                          some: {
                            mainRepository: true,
                          },
                        },
                      },
                      orderType: "forwarded",
                      inquiryBranches: {
                        some: {
                          branchId: order.client.branchId!!,
                        },
                      },
                    }
                  : {},
                {
                  branch: {
                    repositories: {
                      some: {
                        mainRepository: true,
                      },
                    },
                  },
                  orderType: null,
                  inquiryBranches: {
                    none: {},
                  },
                },
              ],
            },
            {
              mainEmergency: false,
            },
          ],
        },
        select: {
          user: {
            select: {
              id: true,
              name: true,
              phone: true,
              avatar: true,
            },
          },
          inquiryStatuses: true,
          inquiryGovernorates: true,
          inquiryLocations: true,
          inquiryStores: true,
          inquiryDeliveryAgents: true,
          inquiryCompanies: true,
          role: true,
        },
      })
    ).forEach((inquiryEmployee) => {
      const inquiryLocation = inquiryEmployee.inquiryLocations.find(
        (e) => e.locationId === order.locationId,
      );
      const inquiryStore = inquiryEmployee.inquiryStores.find(
        (e) => e.storeId === order.storeId,
      );

      const inquiryCompany = inquiryEmployee.inquiryCompanies.find(
        (e) => e.companyId === order.forwardedFrom?.id,
      );

      const inquiryDelivery = inquiryEmployee.inquiryDeliveryAgents.find(
        (e) => e.deliveryAgentId === order.deliveryAgent?.id,
      );

      if (
        inquiryEmployee.inquiryStatuses.length > 0 &&
        !inquiryEmployee.inquiryStatuses.includes(order?.status)
      ) {
        return;
      }
      if (inquiryEmployee.inquiryCompanies.length > 0 && !inquiryCompany) {
        return;
      }
      if (
        inquiryEmployee.inquiryGovernorates.length > 0 &&
        !inquiryEmployee.inquiryGovernorates.includes(order?.governorate)
      ) {
        return;
      }
      if (inquiryEmployee.inquiryStores.length > 0 && !inquiryStore) {
        return;
      }
      if (inquiryEmployee.inquiryLocations.length > 0 && !inquiryLocation) {
        return;
      }
      if (
        inquiryEmployee.inquiryDeliveryAgents.length > 0 &&
        order.deliveryAgent &&
        !inquiryDelivery
      ) {
        return;
      }
      orderInquiryEmployees.push({
        id: inquiryEmployee.user?.id ?? null,
        name: inquiryEmployee.user?.name ?? null,
        phone: inquiryEmployee.user?.phone ?? null,
        avatar: inquiryEmployee.user?.avatar ?? null,
        role: inquiryEmployee.role,
      });
    }) ?? [];

    return orderInquiryEmployees;
  }

  async getOrderInquiryEmployeesForNotifications(data: {
    orderID: string | undefined;
  }) {
    const order = await prisma.order.findUnique({
      where: {
        id: data.orderID,
      },
      select: {
        branchId: true,
        storeId: true,
        companyId: true,
        locationId: true,
        status: true,
        governorate: true,
        forwardedFrom: {
          select: {
            id: true,
          },
        },
        client: {
          select: {
            branchId: true,
          },
        },
        deliveryAgent: {
          select: {
            id: true,
          },
        },
        location: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!order) {
      throw new AppError("الطلب غير موجود", 404);
    }

    const orderInquiryEmployees: {
      id: number;
      name: string;
      phone: string;
      avatar: string;
      role: string;
    }[] = [];

    (
      await prisma.employee.findMany({
        where: {
          AND: [
            {deleted: false},
            {role: "INQUIRY_EMPLOYEE"},
            {
              OR: [
                {
                  branch: {
                    repositories: {
                      some: {
                        mainRepository: true,
                      },
                    },
                  },
                  orderType: null,
                  inquiryBranches: {
                    some: {
                      branchId: {
                        in: [order.branchId!!],
                      },
                    },
                  },
                },
                order.client.branchId
                  ? {
                      branch: {
                        repositories: {
                          some: {
                            mainRepository: true,
                          },
                        },
                      },
                      orderType: null,
                      inquiryBranches: {
                        some: {
                          branchId: order.client.branchId,
                        },
                      },
                    }
                  : {},
                {
                  branch: {
                    repositories: {
                      some: {
                        mainRepository: true,
                      },
                    },
                  },
                  orderType: "receiving",
                  inquiryBranches: {
                    some: {
                      branchId: {
                        in: [order.branchId!!],
                      },
                    },
                  },
                },
                order.client.branchId
                  ? {
                      branch: {
                        repositories: {
                          some: {
                            mainRepository: true,
                          },
                        },
                      },
                      orderType: "forwarded",
                      inquiryBranches: {
                        some: {
                          branchId: order.client.branchId!!,
                        },
                      },
                    }
                  : {},
                {
                  branch: {
                    repositories: {
                      some: {
                        mainRepository: true,
                      },
                    },
                  },
                  orderType: null,
                  inquiryBranches: {
                    none: {},
                  },
                },
              ],
            },
          ],
        },
        select: {
          user: {
            select: {
              id: true,
              name: true,
              phone: true,
              avatar: true,
            },
          },
          inquiryStatuses: true,
          inquiryGovernorates: true,
          inquiryLocations: true,
          inquiryStores: true,
          inquiryDeliveryAgents: true,
          inquiryCompanies: true,
          role: true,
        },
      })
    ).forEach((inquiryEmployee) => {
      const inquiryLocation = inquiryEmployee.inquiryLocations.find(
        (e) => e.locationId === order.locationId,
      );
      const inquiryStore = inquiryEmployee.inquiryStores.find(
        (e) => e.storeId === order.storeId,
      );
      const inquiryDelivery = inquiryEmployee.inquiryDeliveryAgents.find(
        (e) => e.deliveryAgentId === order.deliveryAgent?.id,
      );
      const inquiryCompany = inquiryEmployee.inquiryCompanies.find(
        (e) => e.companyId === order.forwardedFrom?.id,
      );
      if (inquiryEmployee.inquiryCompanies.length > 0 && !inquiryCompany) {
        return;
      }
      if (
        inquiryEmployee.inquiryStatuses.length > 0 &&
        !inquiryEmployee.inquiryStatuses.includes(order?.status)
      ) {
        return;
      }
      if (
        inquiryEmployee.inquiryGovernorates.length > 0 &&
        !inquiryEmployee.inquiryGovernorates.includes(order?.governorate)
      ) {
        return;
      }
      if (inquiryEmployee.inquiryStores.length > 0 && !inquiryStore) {
        return;
      }
      if (inquiryEmployee.inquiryLocations.length > 0 && !inquiryLocation) {
        return;
      }
      if (
        inquiryEmployee.inquiryDeliveryAgents.length > 0 &&
        order.deliveryAgent &&
        !inquiryDelivery
      ) {
        return;
      }
      orderInquiryEmployees.push({
        id: inquiryEmployee.user?.id ?? null,
        name: inquiryEmployee.user?.name ?? null,
        phone: inquiryEmployee.user?.phone ?? null,
        avatar: inquiryEmployee.user?.avatar ?? null,
        role: inquiryEmployee.role,
      });
      // return {
      //   id: inquiryEmployee.user?.id ?? null,
      //   name: inquiryEmployee.user?.name ?? null,
      //   phone: inquiryEmployee.user?.phone ?? null,
      //   avatar: inquiryEmployee.user?.avatar ?? null,
      //   role: inquiryEmployee.role,
      // };
    }) ?? [];

    return orderInquiryEmployees;
  }

  async getOrderStatus(data: {orderID: string}) {
    const order = await prisma.order.findUnique({
      where: {
        id: data.orderID,
      },
      select: {
        status: true,
      },
    });
    return order;
  }

  async updateOrdersSecondaryStatus(data: {
    ordersIDs: string[];
    secondaryStatus: SecondaryStatus;
  }) {
    const updatedOrders = await prisma.order.updateMany({
      where: {
        id: {
          in: data.ordersIDs,
        },
      },
      data: {
        secondaryStatus: data.secondaryStatus,
      },
    });
    return updatedOrders;
  }

  async removeOrderFromRepositoryReport(data: {
    orderID: string;
    repositoryReportID: number;
    orderData: {
      totalCost: number;
      paidAmount: number;
      deliveryCost: number;
      clientNet: number;
      deliveryAgentNet: number;
      companyNet: number;
      governorate: Governorate;
    };
  }) {
    await prisma.$transaction([
      prisma.order.update({
        where: {
          id: data.orderID,
        },
        data: {
          repositoryReport: data.repositoryReportID
            ? {
                disconnect: {
                  id: data.repositoryReportID,
                },
              }
            : undefined,
        },
      }),
      prisma.report.update({
        where: {
          id: data.repositoryReportID,
        },
        data: {
          baghdadOrdersCount: {
            decrement:
              data.orderData.governorate === Governorate.BAGHDAD ? 1 : 0,
          },
          governoratesOrdersCount: {
            decrement:
              data.orderData.governorate !== Governorate.BAGHDAD ? 1 : 0,
          },
          totalCost: {
            decrement: data.orderData.totalCost,
          },
          paidAmount: {
            decrement: data.orderData.paidAmount,
          },
          deliveryCost: {
            decrement: data.orderData.deliveryCost,
          },
          clientNet: {
            decrement: data.orderData.clientNet,
          },
          deliveryAgentNet: {
            decrement: data.orderData.deliveryAgentNet,
          },
          companyNet: {
            decrement: data.orderData.companyNet,
          },
        },
      }),
    ]);
  }
}
