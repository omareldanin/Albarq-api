import crypto from "crypto";
import type {Prisma} from "@prisma/client";
import {prisma} from "../database/db";

/**
 * Client API keys → client, cached in memory so API calls don't each need a database
 * connection just to check the key (they did, and under load the pool ran out).
 * Simultaneous calls with the same key share one lookup. A changed or revoked key is
 * forgotten at once in this process (forgetClientApiKeys); entries expire after a minute.
 */

const FOUND_TTL_MS = 60_000;
// Unknown keys are remembered briefly too, so a flood of wrong keys doesn't reach the database.
const MISSING_TTL_MS = 15_000;
const MAX_ENTRIES = 10_000;

const clientSelect = {
  id: true,
  companyId: true,
  role: true,
  branchId: true,
  deleted: true,
  company: {select: {name: true}},
  user: {select: {id: true, name: true, username: true}},
} satisfies Prisma.ClientSelect;

export type ApiKeyClient = Prisma.ClientGetPayload<{select: typeof clientSelect}>;

const cache = new Map<string, {client: ApiKeyClient | null; expires: number}>();
const inflight = new Map<string, Promise<ApiKeyClient | null>>();

export const hashApiKey = (rawKey: string) =>
  crypto.createHash("sha256").update(rawKey).digest("hex");

const remember = (hash: string, client: ApiKeyClient | null) => {
  const now = Date.now();
  if (cache.size >= MAX_ENTRIES) {
    for (const [key, entry] of cache) {
      if (entry.expires <= now) cache.delete(key);
    }
    // Still full: drop the oldest entries (Map keeps insertion order).
    for (const key of cache.keys()) {
      if (cache.size < MAX_ENTRIES * 0.9) break;
      cache.delete(key);
    }
  }
  cache.set(hash, {client, expires: now + (client ? FOUND_TTL_MS : MISSING_TTL_MS)});
};

/** The client of this raw API key, or null. */
export const lookupClientApiKey = (rawKey: string): Promise<ApiKeyClient | null> => {
  const hash = hashApiKey(rawKey);
  const hit = cache.get(hash);
  if (hit && hit.expires > Date.now()) return Promise.resolve(hit.client);

  const pending = inflight.get(hash);
  if (pending) return pending;

  const lookup = prisma.client
    .findFirst({where: {apiKeyHash: hash}, select: clientSelect})
    .then((client) => {
      remember(hash, client);
      return client;
    })
    .finally(() => inflight.delete(hash));
  inflight.set(hash, lookup);
  return lookup;
};

/** After a client's key is created again or revoked. */
export const forgetClientApiKeys = (clientId: number) => {
  for (const [hash, entry] of cache) {
    if (entry.client?.id === clientId) cache.delete(hash);
  }
};
