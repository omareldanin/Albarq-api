import {Router} from "express";

import {ClientRole, EmployeeRole} from "@prisma/client";
import {isAutherized} from "../../middlewares/isAutherized";
import {isLoggedIn} from "../../middlewares/isLoggedIn";
import {isApiClient} from "../../middlewares/isApiClient";
import {ClientApiChatsController} from "./clientApiChats";
import {MessagesController} from "./messages.controller";
import {chatImageUpload} from "../../lib/chatSecurity";

const router = Router();

const messageController = new MessagesController();

router
  .route("/send-message")
  .post(
    isLoggedIn,
    isAutherized([
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.BRANCH_MANAGER,
      EmployeeRole.ACCOUNT_MANAGER,
      EmployeeRole.DATA_ENTRY,
      EmployeeRole.INQUIRY_EMPLOYEE,
      EmployeeRole.DELIVERY_AGENT,
      EmployeeRole.CLIENT_ASSISTANT,
      EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
      ClientRole.CLIENT,
    ]),
    chatImageUpload,
    messageController.sendMessage
  );

router
  .route("/chats")
  .get(
    isLoggedIn,
    isAutherized([
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.BRANCH_MANAGER,
      EmployeeRole.ACCOUNT_MANAGER,
      EmployeeRole.DATA_ENTRY,
      EmployeeRole.INQUIRY_EMPLOYEE,
      EmployeeRole.REPOSITORIY_EMPLOYEE,
      EmployeeRole.DELIVERY_AGENT,
      EmployeeRole.CLIENT_ASSISTANT,
      EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
      ClientRole.CLIENT,
    ]),
    messageController.getUserChatStatics
  );

router
  .route("/chats/messages")
  .get(
    isLoggedIn,
    isAutherized([
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.BRANCH_MANAGER,
      EmployeeRole.ACCOUNT_MANAGER,
      EmployeeRole.DATA_ENTRY,
      EmployeeRole.INQUIRY_EMPLOYEE,
      EmployeeRole.DELIVERY_AGENT,
      EmployeeRole.CLIENT_ASSISTANT,
      EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
      ClientRole.CLIENT,
    ]),
    messageController.getUserChatMessages
  );

router
  .route("/chats/markAllSeen")
  .patch(
    isLoggedIn,
    isAutherized([
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.BRANCH_MANAGER,
      EmployeeRole.ACCOUNT_MANAGER,
      EmployeeRole.DATA_ENTRY,
      EmployeeRole.INQUIRY_EMPLOYEE,
      EmployeeRole.DELIVERY_AGENT,
      EmployeeRole.CLIENT_ASSISTANT,
      EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
      ClientRole.CLIENT,
    ]),
    messageController.markAllSeen
  );

router
  .route("/chats/deleteAll")
  .post(
    isLoggedIn,
    isAutherized([
      EmployeeRole.COMPANY_MANAGER,
      EmployeeRole.BRANCH_MANAGER,
      EmployeeRole.ACCOUNT_MANAGER,
      EmployeeRole.DATA_ENTRY,
      EmployeeRole.INQUIRY_EMPLOYEE,
      EmployeeRole.DELIVERY_AGENT,
      EmployeeRole.CLIENT_ASSISTANT,
      EmployeeRole.EMPLOYEE_CLIENT_ASSISTANT,
      ClientRole.CLIENT,
    ]),
    messageController.deleteMessages
  );
/* ------------------------------------------------------------------------------------ */
// Client developer API (x-api-key): chats of the client's orders. New messages also arrive
// live on the socket.io namespace /client-api.

const clientApiChats = new ClientApiChatsController();

router.get(
  "/client/chats",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  clientApiChats.getChats,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'Chats of the API key client orders, latest activity first, with the unread count (messages from others in the last 30 days not yet read) and the last message. Query: page (1), size (20, max 100), unread (true), receipt_number.'
  */
);

router.get(
  "/client/chats/:orderID/messages",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  clientApiChats.getMessages,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'Messages of the order chat, newest first. Query: page (1), size (50, max 200), mark_seen (true; false to read without marking them read).'
  */
);

router.post(
  "/client/chats/:orderID/messages",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  chatImageUpload,
  clientApiChats.sendMessage,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'Sends a message on the order chat: JSON {content}, or multipart/form-data with content and/or image (a real JPG/PNG, up to 5 MB). Text is cleaned (control/direction characters and HTML tags removed, max 2000 characters); the image is checked by its content, re-encoded without metadata (max 2048 px) and stored under a server-chosen name. Up to 30 messages a minute; the same text twice on the same order within 10 seconds is refused (429). Not allowed while the order is being prepared, or returned and no longer with the courier.'
  */
);

router.patch(
  "/client/chats/:orderID/seen",
  isApiClient,
  isAutherized([ClientRole.CLIENT]),
  clientApiChats.markSeen,
  /*
        #swagger.tags = ['Client API']
        #swagger.description = 'Marks the order chat messages as read.'
  */
);

export default router;
