import crypto from "crypto";
import type {Namespace, Server} from "socket.io";
import {prisma} from "../database/db";
import {Logger} from "./logger";

/**
 * Live chat for the client developer API: a socket.io namespace authenticated with the
 * client's API key. Each connection joins its client's room and receives the messages of
 * its orders' chats as they are sent («message» event).
 */

export const CLIENT_API_NAMESPACE = "/client-api";

let namespace: Namespace | null = null;

const clientRoom = (clientId: number) => `client_${clientId}`;

const readKey = (value: unknown) => {
  const key = Array.isArray(value) ? value[0] : value;
  return typeof key === "string" && key.trim() ? key.trim() : undefined;
};

export const setupClientApiSocket = (io: Server) => {
  namespace = io.of(CLIENT_API_NAMESPACE);

  namespace.use(async (socket, next) => {
    try {
      const key =
        readKey(socket.handshake.auth?.apiKey) ??
        readKey(socket.handshake.headers["x-api-key"]);
      if (!key) return next(new Error("Invalid authentication token"));

      const apiKeyHash = crypto.createHash("sha256").update(key).digest("hex");
      const client = await prisma.client.findFirst({
        where: {apiKeyHash, deleted: false},
        select: {id: true},
      });
      if (!client) return next(new Error("Invalid authentication token"));

      socket.data.clientId = client.id;
      next();
    } catch (error) {
      Logger.error(`client-api socket auth: ${(error as Error)?.message}`);
      next(new Error("Authentication failed"));
    }
  });

  namespace.on("connection", (socket) => {
    const clientId = socket.data.clientId as number;
    socket.join(clientRoom(clientId));
    socket.emit("ready", {clientId});
  });
};

/** Sends an event to every live connection of this client. */
export const emitToClientApi = (clientId: number, event: string, payload: unknown) => {
  namespace?.to(clientRoom(clientId)).emit(event, payload);
};

/** After the API key changes or is revoked: open connections must reconnect with the new key. */
export const disconnectClientApiSockets = (clientId: number) => {
  namespace?.in(clientRoom(clientId)).disconnectSockets(true);
};
