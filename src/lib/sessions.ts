import {prisma} from "../database/db";
import {redis} from "./redis";

/**
 * Login tokens live long (ACCESS_TOKEN_EXPIRES_IN) and are not stored, so a
 * user is signed out everywhere by raising User.sessionVersion: every token
 * carries the version it was issued with (`sv`) and stops working once it no
 * longer matches. The current version is cached in Redis so the check on each
 * request costs one Redis read.
 */

const key = (userID: number) => `auth:session-version:${userID}`;
const TTL_SECONDS = 60 * 60 * 24;
/** Cached value for a user that no longer exists. */
const GONE = "gone";
/** Never let a slow Redis hold up every request: fall back to the database. */
const REDIS_TIMEOUT_MS = 300;

const withTimeout = <T>(promise: Promise<T>) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("redis timeout")),
        REDIS_TIMEOUT_MS,
      );
    }),
  ]).finally(() => clearTimeout(timer));
};

/** Writes the cached value; if that fails, drops it so the database is read. */
const writeCache = (userID: number, value: string) =>
  withTimeout(redis.set(key(userID), value, "EX", TTL_SECONDS)).catch(() =>
    withTimeout(redis.del(key(userID))).catch(() => {}),
  );

/** The user's current session version, or null if the user no longer exists. */
export const getSessionVersion = async (
  userID: number,
): Promise<number | null> => {
  try {
    const cached = await withTimeout(redis.get(key(userID)));
    if (cached !== null) return cached === GONE ? null : Number(cached);
  } catch {
    // Redis unavailable: read the database
  }

  const user = await prisma.user.findUnique({
    where: {id: userID},
    select: {sessionVersion: true},
  });
  const version = user ? user.sessionVersion : null;
  // NX: never overwrite a value written by revokeUserSessions meanwhile
  withTimeout(
    redis.set(
      key(userID),
      version === null ? GONE : String(version),
      "EX",
      TTL_SECONDS,
      "NX",
    ),
  ).catch(() => {});
  return version;
};

/**
 * Signs the user out on every device: their login tokens are refused from the
 * next request, refresh tokens are dropped, and the device stops receiving
 * their notifications. They can sign in again (unless deactivated).
 */
export const revokeUserSessions = async (userID: number) => {
  const user = await prisma.user.update({
    where: {id: userID},
    data: {
      sessionVersion: {increment: 1},
      refreshTokens: {set: []},
      fcm: "",
    },
    select: {sessionVersion: true},
  });
  await writeCache(userID, String(user.sessionVersion));
};

/** For a user whose row was deleted: refuse their tokens right away. */
export const markUserGone = async (userID: number) => {
  await writeCache(userID, GONE);
};
