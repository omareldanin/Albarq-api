import type {Prisma} from "@prisma/client";
import {z} from "zod";
import {prisma} from "../../database/db";
import {AppError} from "../../lib/AppError";
import {catchAsync} from "../../lib/catchAsync";
import {calculatePagesCount} from "../../lib/pagination";
import type {loggedInUserType} from "../../types/user";
import {MessagesController} from "./messages.controller";

/**
 * Client developer API (x-api-key): the chats of the client's orders (one chat per order),
 * their messages, sending a message and marking messages as read. New messages also arrive
 * live on the socket.io namespace /client-api (see lib/clientApiSocket).
 */

const messagesController = new MessagesController();

// Same window as the dashboard's unread counts.
const UNREAD_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const booleanQuery = (fallback?: boolean) =>
  z.preprocess((value) => {
    if (value === "true" || value === true) return true;
    if (value === "false" || value === false) return false;
    return value;
  }, fallback === undefined ? z.boolean().optional() : z.boolean().default(fallback));

const ChatsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(100).default(20),
  unread: booleanQuery(),
  receipt_number: z.string().trim().min(1).optional(),
});

const MessagesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce.number().int().min(1).max(200).default(50),
  mark_seen: booleanQuery(true),
});

const OrderParamsSchema = z.object({orderID: z.string().trim().min(1)});

const clientIdOf = (user: loggedInUserType) => user.id;

/** The key's client order (not deleted), or 404. */
const findOwnOrder = async (user: loggedInUserType, orderID: string) => {
  const order = await prisma.order.findFirst({
    where: {id: orderID, clientId: clientIdOf(user), deleted: false},
    select: {id: true, receiptNumber: true, status: true},
  });
  if (!order) throw new AppError("الطلب غير موجود", 404);
  return order;
};

const messageSelect = {
  id: true,
  content: true,
  image: true,
  createdAt: true,
  createdBy: {select: {id: true, name: true}},
} satisfies Prisma.MessageSelect;

type MessageRow = Prisma.MessageGetPayload<{select: typeof messageSelect}>;

const messageReform = (message: MessageRow, clientId: number) => ({
  id: message.id,
  content: message.content,
  image: message.image,
  createdAt: message.createdAt,
  fromMe: message.createdBy?.id === clientId,
  sender: message.createdBy ?? null,
});

/** Messages from others, recent and not yet read by the client. */
const unreadWhere = (clientId: number): Prisma.MessageWhereInput => ({
  createdAt: {gt: new Date(Date.now() - UNREAD_WINDOW_MS)},
  OR: [{createdById: null}, {createdById: {not: clientId}}],
  NOT: {seenBy: {some: {userId: clientId}}},
});

const markChatSeen = async (chatId: number, clientId: number) => {
  const unseen = await prisma.message.findMany({
    where: {
      chatId,
      OR: [{createdById: null}, {createdById: {not: clientId}}],
      NOT: {seenBy: {some: {userId: clientId}}},
    },
    select: {id: true},
  });
  if (unseen.length) {
    await prisma.messageSeen.createMany({
      data: unseen.map((message) => ({messageId: message.id, userId: clientId})),
      skipDuplicates: true,
    });
  }
  return unseen.length;
};

export class ClientApiChatsController {
  /** GET /client/chats — chats of the client's orders, latest activity first. */
  getChats = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const clientId = clientIdOf(user);
    const query = ChatsQuerySchema.parse(req.query);

    const where: Prisma.ChatWhereInput = {
      Order: {
        clientId,
        deleted: false,
        ...(query.receipt_number ? {receiptNumber: query.receipt_number} : {}),
      },
      messages: query.unread ? {some: unreadWhere(clientId)} : {some: {}},
    };

    const [count, chats, totalUnread] = await Promise.all([
      prisma.chat.count({where}),
      prisma.chat.findMany({
        where,
        orderBy: {updatedAt: "desc"},
        skip: (query.page - 1) * query.size,
        take: query.size,
        select: {
          id: true,
          orderId: true,
          numberOfMessages: true,
          updatedAt: true,
          Order: {select: {receiptNumber: true, status: true}},
          messages: {orderBy: {createdAt: "desc"}, take: 1, select: messageSelect},
        },
      }),
      prisma.message.count({
        where: {...unreadWhere(clientId), Chat: {Order: {clientId, deleted: false}}},
      }),
    ]);

    const unreadPerChat = chats.length
      ? await prisma.message.groupBy({
          by: ["chatId"],
          where: {...unreadWhere(clientId), chatId: {in: chats.map((chat) => chat.id)}},
          _count: {id: true},
        })
      : [];

    res.status(200).json({
      status: "success",
      page: query.page,
      pagesCount: calculatePagesCount(count, query.size),
      count,
      totalUnread,
      data: chats.map((chat) => ({
        chatId: chat.id,
        orderId: chat.orderId,
        receiptNumber: chat.Order?.receiptNumber ?? null,
        orderStatus: chat.Order?.status ?? null,
        messagesCount: chat.numberOfMessages,
        unreadMessages:
          unreadPerChat.find((row) => row.chatId === chat.id)?._count.id ?? 0,
        lastMessage: chat.messages[0] ? messageReform(chat.messages[0], clientId) : null,
        updatedAt: chat.updatedAt,
      })),
    });
  });

  /** GET /client/chats/:orderID/messages — newest first; marks them read unless mark_seen=false. */
  getMessages = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const clientId = clientIdOf(user);
    const {orderID} = OrderParamsSchema.parse(req.params);
    const query = MessagesQuerySchema.parse(req.query);
    const order = await findOwnOrder(user, orderID);

    const chat = await prisma.chat.findUnique({
      where: {orderId: order.id},
      select: {id: true},
    });
    if (!chat) {
      res.status(200).json({
        status: "success",
        orderId: order.id,
        receiptNumber: order.receiptNumber,
        chatId: null,
        page: query.page,
        pagesCount: 0,
        count: 0,
        data: [],
      });
      return;
    }

    const [count, messages] = await Promise.all([
      prisma.message.count({where: {chatId: chat.id}}),
      prisma.message.findMany({
        where: {chatId: chat.id},
        orderBy: {createdAt: "desc"},
        skip: (query.page - 1) * query.size,
        take: query.size,
        select: messageSelect,
      }),
    ]);

    if (query.mark_seen) await markChatSeen(chat.id, clientId);

    res.status(200).json({
      status: "success",
      orderId: order.id,
      receiptNumber: order.receiptNumber,
      chatId: chat.id,
      page: query.page,
      pagesCount: calculatePagesCount(count, query.size),
      count,
      data: messages.map((message) => messageReform(message, clientId)),
    });
  });

  /**
   * POST /client/chats/:orderID/messages — JSON {content}, or multipart with content and/or
   * image. Text and image are checked in postOrderMessage (lib/chatSecurity).
   */
  sendMessage = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const clientId = clientIdOf(user);
    const {orderID} = OrderParamsSchema.parse(req.params);
    const order = await findOwnOrder(user, orderID);

    const {chatId, message} = await messagesController.postOrderMessage({
      orderId: order.id,
      content: req.body?.content,
      imageFile: req.file,
      user,
    });

    res.status(201).json({
      status: "success",
      data: {
        chatId,
        orderId: order.id,
        receiptNumber: order.receiptNumber,
        message: messageReform(message, clientId),
      },
    });
  });

  /** PATCH /client/chats/:orderID/seen — marks the chat's messages as read. */
  markSeen = catchAsync(async (req, res) => {
    const user = res.locals.user as loggedInUserType;
    const {orderID} = OrderParamsSchema.parse(req.params);
    const order = await findOwnOrder(user, orderID);

    const chat = await prisma.chat.findUnique({
      where: {orderId: order.id},
      select: {id: true},
    });
    const marked = chat ? await markChatSeen(chat.id, clientIdOf(user)) : 0;

    res.status(200).json({status: "success", data: {orderId: order.id, marked}});
  });
}
