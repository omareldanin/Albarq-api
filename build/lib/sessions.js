"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.markUserGone = exports.revokeUserSessions = exports.getSessionVersion = void 0;
const db_1 = require("../database/db");
const redis_1 = require("./redis");
/**
 * Login tokens live long (ACCESS_TOKEN_EXPIRES_IN) and are not stored, so a
 * user is signed out everywhere by raising User.sessionVersion: every token
 * carries the version it was issued with (`sv`) and stops working once it no
 * longer matches. The current version is cached in Redis so the check on each
 * request costs one Redis read.
 */
const key = (userID) => `auth:session-version:${userID}`;
const TTL_SECONDS = 60 * 60 * 24;
/** Cached value for a user that no longer exists. */
const GONE = "gone";
/** Never let a slow Redis hold up every request: fall back to the database. */
const REDIS_TIMEOUT_MS = 300;
const withTimeout = (promise) => {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("redis timeout")), REDIS_TIMEOUT_MS);
        }),
    ]).finally(() => clearTimeout(timer));
};
/** Writes the cached value; if that fails, drops it so the database is read. */
const writeCache = (userID, value) => withTimeout(redis_1.redis.set(key(userID), value, "EX", TTL_SECONDS)).catch(() => withTimeout(redis_1.redis.del(key(userID))).catch(() => { }));
/** The user's current session version, or null if the user no longer exists. */
const getSessionVersion = async (userID) => {
    try {
        const cached = await withTimeout(redis_1.redis.get(key(userID)));
        if (cached !== null)
            return cached === GONE ? null : Number(cached);
    }
    catch {
        // Redis unavailable: read the database
    }
    const user = await db_1.prisma.user.findUnique({
        where: { id: userID },
        select: { sessionVersion: true },
    });
    const version = user ? user.sessionVersion : null;
    // NX: never overwrite a value written by revokeUserSessions meanwhile
    withTimeout(redis_1.redis.set(key(userID), version === null ? GONE : String(version), "EX", TTL_SECONDS, "NX")).catch(() => { });
    return version;
};
exports.getSessionVersion = getSessionVersion;
/**
 * Signs the user out on every device: their login tokens are refused from the
 * next request, refresh tokens are dropped, and the device stops receiving
 * their notifications. They can sign in again (unless deactivated).
 */
const revokeUserSessions = async (userID) => {
    const user = await db_1.prisma.user.update({
        where: { id: userID },
        data: {
            sessionVersion: { increment: 1 },
            refreshTokens: { set: [] },
            fcm: "",
        },
        select: { sessionVersion: true },
    });
    await writeCache(userID, String(user.sessionVersion));
};
exports.revokeUserSessions = revokeUserSessions;
/** For a user whose row was deleted: refuse their tokens right away. */
const markUserGone = async (userID) => {
    await writeCache(userID, GONE);
};
exports.markUserGone = markUserGone;
//# sourceMappingURL=sessions.js.map