import {OrderStatus} from "@prisma/client";
import {prisma} from "../../../database/db";
import {localizeOrderStatus} from "../../../lib/localize";
import {Logger} from "../../../lib/logger";
import {sendNotification} from "../../notifications/helpers/sendNotification";
import {OrdersRepository} from "../../orders/orders.repository";
// import { OrderTimelineType } from "../../orders/orders.dto";

const ordersRepository = new OrdersRepository();

export const automaticUpdatesTask = async () => {
  try {
    const currentDate = new Date();

    const companies = await prisma.company.findMany({
      select: {
        id: true,
      },
    });

    for (const company of companies) {
      const automaticUpdates = await prisma.automaticUpdate.findMany({
        where: {
          companyId: company.id,
          enabled: true,
        },
        select: {
          id: true,
          orderStatus: true,
          // newStatus: true,
          notes: true,
          branch: {
            select: {
              id: true,
            },
          },
          checkAfter: true,
          updateAt: true,
          returnCondition: true,
          newOrderStatus: true,
        },
      });

      for (const automaticUpdate of automaticUpdates) {
        // Performance: the update-hour check below is the same for every order of this rule,
        // so when it fails, skip the rule without loading its orders (this task runs every
        // 10 minutes). Same result as checking it per order.
        {
          const updateHour =
            automaticUpdate.updateAt === 24 ? 0 : automaticUpdate.updateAt!!;
          const currentHour = currentDate.getHours();
          const currentMinutes = currentDate.getMinutes();
          const hourNotReached =
            automaticUpdate.updateAt === 24
              ? !(currentHour === 23 && currentMinutes >= 50)
              : currentHour < updateHour;
          if (hourNotReached) continue;
        }

        const orders = await prisma.order.findMany({
          where: {
            companyId: company.id,
            status: automaticUpdate.orderStatus,
            notes:
              automaticUpdate.notes && automaticUpdate.notes !== ""
                ? automaticUpdate.notes
                : undefined,
            branchId: automaticUpdate.branch.id,
            // Performance: only orders old enough for checkAfter (the same check is kept
            // per order below), instead of loading them all.
            updatedAt: automaticUpdate.checkAfter
              ? {
                  lte: new Date(
                    currentDate.getTime() - automaticUpdate.checkAfter * 3600 * 1000,
                  ),
                }
              : undefined,
          },
          select: {
            id: true,
            status: true,
            updatedAt: true,
            paidAmount: true,
            deliveryCost: true,
            totalCost: true,
            createdAt: true,
            client: {
              select: {
                id: true,
              },
            },
            deliveryAgent: {
              select: {
                id: true,
              },
            },
          },
        });

        if (!orders) {
          return;
        }

        for (const order of orders) {
          const lastUpdate = new Date(order.updatedAt);
          const difference = currentDate.getTime() - lastUpdate.getTime();
          const hoursDifference = difference / (1000 * 3600);
          let paidAmount: number | undefined = undefined;
          let clientNet: number | undefined = undefined;
          const updateHour =
            automaticUpdate.updateAt === 24 ? 0 : automaticUpdate.updateAt!!; // handle midnight
          const currentHour = currentDate.getHours();
          const currentMinutes = currentDate.getMinutes();

          if (
            automaticUpdate.checkAfter &&
            hoursDifference < automaticUpdate.checkAfter
          )
            continue;

          if (automaticUpdate.updateAt === 24) {
            if (!(currentHour === 23 && currentMinutes >= 50)) continue;
          } else {
            if (currentHour < updateHour) continue;
          }

          if (
            order?.status !== automaticUpdate.newOrderStatus &&
            (automaticUpdate.newOrderStatus === OrderStatus.DELIVERED ||
              automaticUpdate.newOrderStatus ===
                OrderStatus.PARTIALLY_RETURNED ||
              automaticUpdate.newOrderStatus === OrderStatus.REPLACED) &&
            order.paidAmount === 0
          ) {
            paidAmount = order?.totalCost;
            clientNet = order?.paidAmount - order.deliveryCost;
          }

          const newOrder = await prisma.order.update({
            where: {
              id: order.id,
            },
            data: {
              status: automaticUpdate.newOrderStatus,
              secondaryStatus: automaticUpdate.returnCondition,
              paidAmount: paidAmount,
              clientNet: clientNet,
              automaticUpdate: {
                connect: {
                  id: automaticUpdate.id,
                },
              },
            },
          });

          await ordersRepository.updateOrderTimeline({
            orderID: order.id,
            data: {
              type: "STATUS_CHANGE",
              date: newOrder.updatedAt,
              old: {
                value: order.status,
              },
              new: {
                value: automaticUpdate.newOrderStatus,
              },
              by: {
                id: 0,
                name: "التحديث التلقائي",
              },
              message: `تم تغيير حالة الطلب من ${localizeOrderStatus(
                order.status,
              )} إلى ${localizeOrderStatus(automaticUpdate.newOrderStatus)}`,
            },
          });

          order.client &&
            (await sendNotification({
              userID: order.client.id,
              title: `تم تغيير حالة الطلب رقم ${
                order.id
              } إلى ${localizeOrderStatus(automaticUpdate.newOrderStatus)}`,
              content: `تم تغيير حالة الطلب رقم ${
                order.id
              } إلى ${localizeOrderStatus(automaticUpdate.newOrderStatus)}`,
            }));

          order.deliveryAgent &&
            (await sendNotification({
              userID: order.deliveryAgent.id,
              title: `تم تغيير حالة الطلب رقم ${
                order.id
              } إلى ${localizeOrderStatus(automaticUpdate.newOrderStatus)}`,
              content: `تم تغيير حالة الطلب رقم ${
                order.id
              } إلى ${localizeOrderStatus(automaticUpdate.newOrderStatus)}`,
            }));

          Logger.info(
            `Automatic update for order with ID: ${order.id} has been completed.`,
          );
        }
      }
    }

    Logger.info("Automatic updates task has been completed.");
  } catch (error) {
    Logger.error("Error in automatic updates task", error);
  }
};
