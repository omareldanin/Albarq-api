"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.findOrCreateExternalClient = void 0;
const node_crypto_1 = __importDefault(require("node:crypto"));
const client_1 = require("@prisma/client");
const db_1 = require("../../database/db");
/**
 * Clients that partner companies create through the external orders API.
 *
 * User.username is unique across every user in the system (admins, employees and clients
 * of all companies), and these clients never log in. So their username is generated:
 * "ext<companyId>_<phone digits>_<random>" can't clash with a real login or with each other.
 */
const USERNAME_ATTEMPTS = 5;
const newExternalUsername = (companyId, phone) => {
    const digits = phone.replace(/\D/g, "").slice(-15) || "client";
    return `ext${companyId}_${digits}_${node_crypto_1.default.randomBytes(4).toString("hex")}`;
};
const isUsernameTaken = (error) => error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
    error.code === "P2002" &&
    JSON.stringify(error.meta?.target ?? "").includes("username");
/** Same company + name + phone = same client (unchanged matching rule). */
const findClient = (companyId, name, phone) => db_1.prisma.client.findFirst({
    where: { companyId, user: { name, phone } },
    select: { id: true },
});
const createClient = async (companyId, name, phone) => {
    for (let attempt = 1;; attempt++) {
        try {
            // User and client in one statement: a failure can't leave a user without a client.
            const client = await db_1.prisma.client.create({
                data: {
                    user: {
                        create: {
                            name,
                            username: newExternalUsername(companyId, phone),
                            password: "00000000000",
                            phone,
                            fcm: "",
                            avatar: "",
                        },
                    },
                    company: { connect: { id: companyId } },
                    role: "CLIENT",
                    token: "",
                    showNumbers: false,
                    showDeliveryNumber: false,
                    isExternal: true,
                    governoratesDeliveryCosts: [],
                },
                select: { id: true },
            });
            return client.id;
        }
        catch (error) {
            if (!isUsernameTaken(error) || attempt >= USERNAME_ATTEMPTS)
                throw error;
        }
    }
};
// Requests for the same new client at the same moment share one creation.
const pending = new Map();
const findOrCreateExternalClient = async (data) => {
    const { companyId, name, phone } = data;
    const existing = await findClient(companyId, name, phone);
    if (existing)
        return existing.id;
    const key = `${companyId}\u0000${name}\u0000${phone}`;
    const inFlight = pending.get(key);
    if (inFlight)
        return inFlight;
    const creation = (async () => {
        // Another request may have finished creating it since the first check.
        const again = await findClient(companyId, name, phone);
        return again ? again.id : createClient(companyId, name, phone);
    })().finally(() => pending.delete(key));
    pending.set(key, creation);
    return creation;
};
exports.findOrCreateExternalClient = findOrCreateExternalClient;
//# sourceMappingURL=externalClient.js.map