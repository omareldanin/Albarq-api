import type {Prisma} from "@prisma/client";
import {prisma} from "../../../database/db";

/**
 * Faster order filters with the same results.
 *
 * Filters such as `client: {branchId: 5}` or `branch: {parentBranchId: 5}` make Postgres join
 * Client / Branch / Employee and read every order of the company before filtering. This
 * rewrites them into the order's own indexed columns, with the ids looked up first:
 *
 * - `branch: {id: X}`                          → `branchId: X`
 * - `branch: {parentBranchId: X}`              → `branchId: {in: <child branches of X>}`
 * - `client: {branchId: X}`                    → `clientId: {in: <clients of branch X>}`
 * - `client: {branch: {parentBranchId: X}}`    → `clientId: {in: <clients of X's child branches>}`
 * - `deliveryAgent: {branchId: X}`             → `deliveryAgentId: {in: <employees of branch X>}`
 *
 * X is a number or `{in: number[]}`. Anything else (undefined, `not`, more keys) is kept as is.
 * Only AND / OR are followed: under NOT a null column and a missing relation differ, so nothing
 * below a NOT (or inside another relation) is touched.
 */

type Where = Prisma.OrderWhereInput;

/** The id lookups (injectable for tests). */
export type OrderWhereLookups = {
  childBranches: (branchIds: number[]) => Promise<number[]>;
  branchClients: (branchIds: number[]) => Promise<number[]>;
  branchEmployees: (branchIds: number[]) => Promise<number[]>;
};

const dbLookups: OrderWhereLookups = {
  childBranches: async (ids) =>
    (
      await prisma.branch.findMany({where: {parentBranchId: {in: ids}}, select: {id: true}})
    ).map((row) => row.id),
  branchClients: async (ids) =>
    (await prisma.client.findMany({where: {branchId: {in: ids}}, select: {id: true}})).map(
      (row) => row.id,
    ),
  branchEmployees: async (ids) =>
    (await prisma.employee.findMany({where: {branchId: {in: ids}}, select: {id: true}})).map(
      (row) => row.id,
    ),
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** Keys whose value is not undefined (Prisma ignores undefined). */
const definedKeys = (value: Record<string, unknown>) =>
  Object.keys(value).filter((key) => value[key] !== undefined);

/** `5` or `{in: [1, 2]}` → the ids; anything else → null (left as is). */
const idList = (value: unknown): number[] | null => {
  if (typeof value === "number") return [value];
  if (isPlainObject(value)) {
    const keys = definedKeys(value);
    const list = value.in;
    if (
      keys.length === 1 &&
      keys[0] === "in" &&
      Array.isArray(list) &&
      list.every((id) => typeof id === "number")
    ) {
      return list as number[];
    }
  }
  return null;
};

/** `{key: <only field>}` → that field's value; otherwise undefined. */
const single = (value: unknown, field: string): unknown => {
  if (!isPlainObject(value)) return undefined;
  const keys = definedKeys(value);
  return keys.length === 1 && keys[0] === field ? value[field] : undefined;
};

/**
 * Returns a rewriter that keeps its id lookups for the request, so several filters of the
 * same request don't look the same ids up twice.
 */
export const createOrderWhereRewriter = (lookups: OrderWhereLookups = dbLookups) => {
  const memo = new Map<string, Promise<number[]>>();
  const cached = (kind: keyof OrderWhereLookups, ids: number[]) => {
    const key = `${kind}:${[...ids].sort((a, b) => a - b).join(",")}`;
    let found = memo.get(key);
    if (!found) {
      found = ids.length ? lookups[kind](ids) : Promise.resolve([]);
      memo.set(key, found);
    }
    return found;
  };

  /** One relation filter → the column filter, or null when it can't be rewritten. */
  const replacement = async (key: string, value: unknown): Promise<Where | null> => {
    if (key === "branch") {
      const ids = idList(single(value, "id"));
      if (ids) return {branchId: {in: ids}};
      const parents = idList(single(value, "parentBranchId"));
      if (parents) return {branchId: {in: await cached("childBranches", parents)}};
      return null;
    }
    if (key === "client") {
      const branches = idList(single(value, "branchId"));
      if (branches) return {clientId: {in: await cached("branchClients", branches)}};
      const parents = idList(single(single(value, "branch"), "parentBranchId"));
      if (parents) {
        const children = await cached("childBranches", parents);
        return {clientId: {in: await cached("branchClients", children)}};
      }
      return null;
    }
    if (key === "deliveryAgent") {
      const branches = idList(single(value, "branchId"));
      if (branches) return {deliveryAgentId: {in: await cached("branchEmployees", branches)}};
      return null;
    }
    return null;
  };

  const rewriteList = async (value: unknown) =>
    Array.isArray(value)
      ? Promise.all(value.map((item) => rewrite(item as Where)))
      : isPlainObject(value)
        ? rewrite(value as Where)
        : value;

  const rewrite = async (where: Where): Promise<Where> => {
    if (!isPlainObject(where)) return where;
    const result: Record<string, unknown> = {};
    const added: Where[] = [];
    for (const key of Object.keys(where)) {
      const value = (where as Record<string, unknown>)[key];
      if (key === "AND" || key === "OR") {
        result[key] = await rewriteList(value);
        continue;
      }
      const replaced = value === undefined ? null : await replacement(key, value);
      if (replaced) added.push(replaced);
      else result[key] = value;
    }
    if (added.length) {
      // In an AND so a column already filtered at this level is not overwritten.
      const existing = result.AND;
      result.AND = [
        ...(Array.isArray(existing) ? existing : existing ? [existing] : []),
        ...added,
      ];
    }
    return result as Where;
  };

  return rewrite;
};

/** Rewrites one filter (see the file comment). */
export const fastOrderWhere = (where: Where) => createOrderWhereRewriter()(where);

/** `{OR: [{companyId: X}, {forwardedFromId: Y}]}` → [X, Y]; anything else → null. */
const companyOrPair = (item: unknown): [number, number] | null => {
  if (!isPlainObject(item) || definedKeys(item).join() !== "OR") return null;
  const or = item.OR;
  if (!Array.isArray(or) || or.length !== 2) return null;
  const [mine, forwarded] = or;
  if (!isPlainObject(mine) || !isPlainObject(forwarded)) return null;
  if (definedKeys(mine).join() !== "companyId" || definedKeys(forwarded).join() !== "forwardedFromId") {
    return null;
  }
  if (typeof mine.companyId !== "number" || typeof forwarded.forwardedFromId !== "number") return null;
  return [mine.companyId, forwarded.forwardedFromId];
};

/**
 * "The company's orders OR orders forwarded from it" can't use an index, so Postgres reads
 * every order of the company (millions) to sort or sum them. This splits such a filter in two
 * parts with no order in both:
 *   A: the rest AND companyId = X
 *   B: the rest AND forwardedFromId = Y AND companyId <> X
 * Each part uses its own index; A ∪ B is exactly the original filter. Only a condition reached
 * through AND from the top is split (so it applies to the whole filter). Null when there is none.
 */
export const splitCompanyOr = (where: Where): [Where, Where] | null => {
  const visit = (node: unknown): [Where, Where] | null => {
    if (!isPlainObject(node) || node.AND === undefined) return null;
    const list: unknown[] = Array.isArray(node.AND) ? node.AND : [node.AND];
    for (let index = 0; index < list.length; index++) {
      const replace = (part: unknown) =>
        ({...node, AND: list.map((item, at) => (at === index ? part : item))}) as Where;
      const pair = companyOrPair(list[index]);
      if (pair) {
        const [companyId, forwardedFromId] = pair;
        return [replace({companyId}), replace({forwardedFromId, companyId: {not: companyId}})];
      }
      const inner = visit(list[index]);
      if (inner) return [replace(inner[0]), replace(inner[1])];
    }
    return null;
  };
  return visit(where);
};
