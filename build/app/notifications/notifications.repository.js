"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.NotificationsRepository = void 0;
const db_1 = require("../../database/db");
const pagination_1 = require("../../lib/pagination");
const notifications_responses_1 = require("./notifications.responses");
class NotificationsRepository {
    async createNotification(data) {
        const createdNotification = await db_1.prisma.notification.create({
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
            select: notifications_responses_1.notificationSelect,
        });
        return (0, notifications_responses_1.notificationReform)(createdNotification);
    }
    async getAllNotificationsPaginated(userID, page, size, seen) {
        const where = { userId: userID, seen: seen ? undefined : false };
        // All at once. When only unseen notifications are listed, their count is the unseen
        // count, so it is counted once instead of twice (this endpoint is called very often).
        const [notifications, allCount, unSeenCount] = await Promise.all([
            db_1.prisma.notification.findMany({
                where,
                orderBy: { id: "desc" },
                select: notifications_responses_1.notificationSelect,
                skip: (0, pagination_1.calculateSkip)(page, size),
                take: size,
            }),
            seen ? db_1.prisma.notification.count({ where }) : Promise.resolve(null),
            db_1.prisma.notification.count({ where: { seen: false, userId: userID } }),
        ]);
        return {
            notifications: notifications.map(notifications_responses_1.notificationReform),
            pagesCount: (0, pagination_1.calculatePagesCount)(allCount ?? unSeenCount, size),
            unSeenCount: unSeenCount,
        };
    }
    async updateNotification(data) {
        const notification = await db_1.prisma.notification.update({
            where: {
                id: data.notificationID,
            },
            data: {
                seen: data.notificationData.seen,
            },
            select: notifications_responses_1.notificationSelect,
        });
        return (0, notifications_responses_1.notificationReform)(notification);
    }
    async updateNotifications(data) {
        return db_1.prisma.notification.updateMany({
            where: {
                userId: data.userID, // ← direct column, no user subquery
                seen: !data.notificationData.seen, // ← see Problem 2
            },
            data: { seen: data.notificationData.seen },
        });
    }
}
exports.NotificationsRepository = NotificationsRepository;
//# sourceMappingURL=notifications.repository.js.map