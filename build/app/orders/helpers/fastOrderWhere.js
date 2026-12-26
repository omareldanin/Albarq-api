"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.splitCompanyOr = exports.fastOrderWhere = exports.createOrderWhereRewriter = void 0;
const db_1 = require("../../../database/db");
const dbLookups = {
    childBranches: async (ids) => (await db_1.prisma.branch.findMany({ where: { parentBranchId: { in: ids } }, select: { id: true } })).map((row) => row.id),
    branchClients: async (ids) => (await db_1.prisma.client.findMany({ where: { branchId: { in: ids } }, select: { id: true } })).map((row) => row.id),
    branchEmployees: async (ids) => (await db_1.prisma.employee.findMany({ where: { branchId: { in: ids } }, select: { id: true } })).map((row) => row.id),
};
const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
/** Keys whose value is not undefined (Prisma ignores undefined). */
const definedKeys = (value) => Object.keys(value).filter((key) => value[key] !== undefined);
/** `5` or `{in: [1, 2]}` → the ids; anything else → null (left as is). */
const idList = (value) => {
    if (typeof value === "number")
        return [value];
    if (isPlainObject(value)) {
        const keys = definedKeys(value);
        const list = value.in;
        if (keys.length === 1 &&
            keys[0] === "in" &&
            Array.isArray(list) &&
            list.every((id) => typeof id === "number")) {
            return list;
        }
    }
    return null;
};
/** `{key: <only field>}` → that field's value; otherwise undefined. */
const single = (value, field) => {
    if (!isPlainObject(value))
        return undefined;
    const keys = definedKeys(value);
    return keys.length === 1 && keys[0] === field ? value[field] : undefined;
};
/**
 * Returns a rewriter that keeps its id lookups for the request, so several filters of the
 * same request don't look the same ids up twice.
 */
const createOrderWhereRewriter = (lookups = dbLookups) => {
    const memo = new Map();
    const cached = (kind, ids) => {
        const key = `${kind}:${[...ids].sort((a, b) => a - b).join(",")}`;
        let found = memo.get(key);
        if (!found) {
            found = ids.length ? lookups[kind](ids) : Promise.resolve([]);
            memo.set(key, found);
        }
        return found;
    };
    /** One relation filter → the column filter, or null when it can't be rewritten. */
    const replacement = async (key, value) => {
        if (key === "branch") {
            const ids = idList(single(value, "id"));
            if (ids)
                return { branchId: { in: ids } };
            const parents = idList(single(value, "parentBranchId"));
            if (parents)
                return { branchId: { in: await cached("childBranches", parents) } };
            return null;
        }
        if (key === "client") {
            const branches = idList(single(value, "branchId"));
            if (branches)
                return { clientId: { in: await cached("branchClients", branches) } };
            const parents = idList(single(single(value, "branch"), "parentBranchId"));
            if (parents) {
                const children = await cached("childBranches", parents);
                return { clientId: { in: await cached("branchClients", children) } };
            }
            return null;
        }
        if (key === "deliveryAgent") {
            const branches = idList(single(value, "branchId"));
            if (branches)
                return { deliveryAgentId: { in: await cached("branchEmployees", branches) } };
            return null;
        }
        return null;
    };
    const rewriteList = async (value) => Array.isArray(value)
        ? Promise.all(value.map((item) => rewrite(item)))
        : isPlainObject(value)
            ? rewrite(value)
            : value;
    const rewrite = async (where) => {
        if (!isPlainObject(where))
            return where;
        const result = {};
        const added = [];
        for (const key of Object.keys(where)) {
            const value = where[key];
            if (key === "AND" || key === "OR") {
                result[key] = await rewriteList(value);
                continue;
            }
            const replaced = value === undefined ? null : await replacement(key, value);
            if (replaced)
                added.push(replaced);
            else
                result[key] = value;
        }
        if (added.length) {
            // In an AND so a column already filtered at this level is not overwritten.
            const existing = result.AND;
            result.AND = [
                ...(Array.isArray(existing) ? existing : existing ? [existing] : []),
                ...added,
            ];
        }
        return result;
    };
    return rewrite;
};
exports.createOrderWhereRewriter = createOrderWhereRewriter;
/** Rewrites one filter (see the file comment). */
const fastOrderWhere = (where) => (0, exports.createOrderWhereRewriter)()(where);
exports.fastOrderWhere = fastOrderWhere;
/** `{OR: [{companyId: X}, {forwardedFromId: Y}]}` → [X, Y]; anything else → null. */
const companyOrPair = (item) => {
    if (!isPlainObject(item) || definedKeys(item).join() !== "OR")
        return null;
    const or = item.OR;
    if (!Array.isArray(or) || or.length !== 2)
        return null;
    const [mine, forwarded] = or;
    if (!isPlainObject(mine) || !isPlainObject(forwarded))
        return null;
    if (definedKeys(mine).join() !== "companyId" || definedKeys(forwarded).join() !== "forwardedFromId") {
        return null;
    }
    if (typeof mine.companyId !== "number" || typeof forwarded.forwardedFromId !== "number")
        return null;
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
const splitCompanyOr = (where) => {
    const visit = (node) => {
        if (!isPlainObject(node) || node.AND === undefined)
            return null;
        const list = Array.isArray(node.AND) ? node.AND : [node.AND];
        for (let index = 0; index < list.length; index++) {
            const replace = (part) => ({ ...node, AND: list.map((item, at) => (at === index ? part : item)) });
            const pair = companyOrPair(list[index]);
            if (pair) {
                const [companyId, forwardedFromId] = pair;
                return [replace({ companyId }), replace({ forwardedFromId, companyId: { not: companyId } })];
            }
            const inner = visit(list[index]);
            if (inner)
                return [replace(inner[0]), replace(inner[1])];
        }
        return null;
    };
    return visit(where);
};
exports.splitCompanyOr = splitCompanyOr;
//# sourceMappingURL=fastOrderWhere.js.map