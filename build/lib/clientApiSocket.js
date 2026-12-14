"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.disconnectClientApiSockets = exports.emitToClientApi = exports.setupClientApiSocket = exports.CLIENT_API_NAMESPACE = void 0;
const crypto_1 = __importDefault(require("crypto"));
const db_1 = require("../database/db");
const logger_1 = require("./logger");
/**
 * Live chat for the client developer API: a socket.io namespace authenticated with the
 * client's API key. Each connection joins its client's room and receives the messages of
 * its orders' chats as they are sent («message» event).
 */
exports.CLIENT_API_NAMESPACE = "/client-api";
let namespace = null;
const clientRoom = (clientId) => `client_${clientId}`;
const readKey = (value) => {
    const key = Array.isArray(value) ? value[0] : value;
    return typeof key === "string" && key.trim() ? key.trim() : undefined;
};
const setupClientApiSocket = (io) => {
    namespace = io.of(exports.CLIENT_API_NAMESPACE);
    namespace.use(async (socket, next) => {
        try {
            const key = readKey(socket.handshake.auth?.apiKey) ??
                readKey(socket.handshake.headers["x-api-key"]);
            if (!key)
                return next(new Error("Invalid authentication token"));
            const apiKeyHash = crypto_1.default.createHash("sha256").update(key).digest("hex");
            const client = await db_1.prisma.client.findFirst({
                where: { apiKeyHash, deleted: false },
                select: { id: true },
            });
            if (!client)
                return next(new Error("Invalid authentication token"));
            socket.data.clientId = client.id;
            next();
        }
        catch (error) {
            logger_1.Logger.error(`client-api socket auth: ${error?.message}`);
            next(new Error("Authentication failed"));
        }
    });
    namespace.on("connection", (socket) => {
        const clientId = socket.data.clientId;
        socket.join(clientRoom(clientId));
        socket.emit("ready", { clientId });
    });
};
exports.setupClientApiSocket = setupClientApiSocket;
/** Sends an event to every live connection of this client. */
const emitToClientApi = (clientId, event, payload) => {
    namespace?.to(clientRoom(clientId)).emit(event, payload);
};
exports.emitToClientApi = emitToClientApi;
/** After the API key changes or is revoked: open connections must reconnect with the new key. */
const disconnectClientApiSockets = (clientId) => {
    namespace?.in(clientRoom(clientId)).disconnectSockets(true);
};
exports.disconnectClientApiSockets = disconnectClientApiSockets;
//# sourceMappingURL=clientApiSocket.js.map