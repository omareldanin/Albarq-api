import {prisma} from "../../database/db";
import {calculatePagesCount, calculateSkip} from "../../lib/pagination";
import type {
  NotificationCreateType,
  NotificationUpdateType,
} from "./notifications.dto";
import {
  notificationReform,
  notificationSelect,
} from "./notifications.responses";

export class NotificationsRepository {
  async createNotification(data: NotificationCreateType) {
    const createdNotification = await prisma.notification.create({
      data: {
        title: data.title,
        content: data.content,
        receiptNumber: data.orderId ? data.orderId : undefined,
        type: data.type,
        kind: data.kind,
        user: {
          connect: {
            id: data.userID,
          },
        },
        // company: {
        //     connect: {
        //         id: companyID
        //     }
        // }
      },
      select: notificationSelect,
    });

    return notificationReform(createdNotification);
  }

  async getAllNotificationsPaginated(
    userID: number,
    page: number,
    size: number,
    seen: boolean,
  ) {
    const where = {userId: userID, seen: seen ? undefined : false};
    // All at once. When only unseen notifications are listed, their count is the unseen
    // count, so it is counted once instead of twice (this endpoint is called very often).
    const [notifications, allCount, unSeenCount] = await Promise.all([
      prisma.notification.findMany({
        where,
        orderBy: {id: "desc"},
        select: notificationSelect,
        skip: calculateSkip(page, size),
        take: size,
      }),
      seen ? prisma.notification.count({where}) : Promise.resolve(null),
      prisma.notification.count({where: {seen: false, userId: userID}}),
    ]);

    return {
      notifications: notifications.map(notificationReform),
      pagesCount: calculatePagesCount(allCount ?? unSeenCount, size),
      unSeenCount: unSeenCount,
    };
  }

  async updateNotification(data: {
    notificationID: number;
    notificationData: NotificationUpdateType;
  }) {
    const notification = await prisma.notification.update({
      where: {
        id: data.notificationID,
      },
      data: {
        seen: data.notificationData.seen,
      },
      select: notificationSelect,
    });
    return notificationReform(notification);
  }

  async updateNotifications(data: {
    userID: number;
    notificationData: NotificationUpdateType;
  }) {
    return prisma.notification.updateMany({
      where: {
        userId: data.userID, // ← direct column, no user subquery
        seen: !data.notificationData.seen, // ← see Problem 2
      },
      data: {seen: data.notificationData.seen},
    });
  }
}
