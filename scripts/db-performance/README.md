# Database performance review (2026-12)

No data is changed and no API behaviour changes. Everything here is indexes, one cron task
that skips work it would throw away, and turning off an unused Prisma log event.

## What changed

### Indexes added (migrations `20261215200000` → `20261215208000`)
| Table | Index | Used by |
|---|---|---|
| Order | `(storeId, deleted, createdAt DESC)` | store filter on orders, client report per store, inquiry employees by store, orders by store. Had no index since `sync_drift` dropped the old ones. |
| Order | `(locationId)` | inquiry employees by area, location filters (also dropped by `sync_drift`) |
| Report | `(companyId, type, deleted, id DESC)` | every reports page (filter by company + type, newest first). Before: single-column indexes only. |
| OrderProducts | `(orderId)` | loading products of orders (orders list / details). The primary key starts with `productId`, so this was a full scan. |
| CustomerOutput | `(orderId)`, `(repositoryId)` | duplicate check on every scan, returns lists |
| TicketResponse | `(ticketId)` | ticket details |
| ClientReport | `(receivingAgentId)` | receiving agents' reports |
| ReceivingAgentClients | `(clientId)` | receiving agents of a client |

### Duplicate indexes removed (migrations `20261215209000` → `20261215213000`)
Each one had an exact twin, so reads are unchanged and every insert/update writes one index less.
| Removed | Twin that stays |
|---|---|
| `OrderTimeline_orderId_createdAt_idx` | `idx_order_timeline_order_created_desc` |
| `OrderTimeline_orderId_type_createdAt_idx` | `idx_order_timeline_order_type_created_desc` |
| `Chat_orderId_idx` | unique `Chat_orderId_key` |
| `idx_seenBy_message` | unique `MessageSeen_messageId_userId_key` |
| `order_recipient_phones_gin_idx` (GIN) | `Order_recipientPhones_idx` (same GIN) |

All of them use `CONCURRENTLY` (tables stay readable and writable while they run) and
`IF [NOT] EXISTS` (safe to re-run). Each is alone in its migration because `CONCURRENTLY`
can't run inside a transaction.

### Indexes added after the full API review (migrations `20261215214000` → `20261215219000`)
| Table | Index | Used by |
|---|---|---|
| Order | `(forwardedBranchId, deleted, createdAt DESC)` | branch forwarding pages and branch reports (صادر) |
| Order | `(receivedBranchId, deleted, createdAt DESC)` | branch forwarding pages and branch reports (وارد) |
| Order | `(pdfId)` | orders of a saved PDF (was a scan of the whole Order table) |
| Report | `(companyId, deleted, createdAt)` | treasury / profit totals by date range |
| Chat | `(updatedAt DESC)` | chats list, latest activity first |
| ClientOrderReceipt | `(receiptNumber)` | paper receipt lookup on every order created with a receipt |

### Code (same results, less work)
- `automaticUpdatesTask` (every 10 minutes): rules whose update hour hasn't come yet are
  skipped before loading their orders, and orders newer than `checkAfter` aren't loaded.
  Before, every rule loaded all its orders every 10 minutes and then skipped them one by one.
- `database/db.ts`: Prisma no longer emits a `query` event for every query (nothing listened to it).
- Deleting a report wrote one timeline row per order with all queries started at once
  (thousands for a big report, every connection taken). Now one insert per 1000 orders
  (`createOrderTimelines`); the rows are the same.
- Creating a returns report (`customerOutput`) wrote the timeline one order at a time; same fix.
- `updateOrderCsv` started one update per CSV row all at once; now 10 at a time.
- Changing a repository report's repository: one `updateMany` instead of one unawaited
  update per order (could also crash the process).

## Deploy
```bash
git pull && npm run build && pm2 restart my-app
```
`npm run build` runs `prisma migrate deploy`. Index builds on `Order` can take a few minutes
on a big table; the app keeps working during them. If a `CONCURRENTLY` build is interrupted
it leaves an INVALID index: drop it (`DROP INDEX CONCURRENTLY "name";`) and deploy again.

## Measure on production (read only)
```bash
psql "postgresql://USER:PASSWORD@HOST:25060/defaultdb?sslmode=require" -f scripts/db-performance/diagnostics.sql
```
It shows connections, long queries, cache hit ratio, table sizes, tables read by full scans,
unused and duplicate indexes, dead rows, and (if `pg_stat_statements` is enabled) the
slowest queries. Run it before and a few days after the deploy to compare. Enable
`pg_stat_statements` once from the DigitalOcean panel or with
`CREATE EXTENSION IF NOT EXISTS pg_stat_statements;` to see the slowest queries.

## Full API review — what was checked
All 739 Prisma queries in `src` were scanned (filters, sort, relations, limits, loops), and the
115 queries whose filter is built in a separate function were read one by one. Summary by area:

| Area | Result |
|---|---|
| Orders list / search | Filters (company, branch, client, agent, store, location, status, dates, receipt, phone, name, address) all have a matching index now. Text search uses the trigram / GIN indexes. |
| Branch reports / forwarding | `forwardedBranchId` / `receivedBranchId` had no index → added. |
| Client / delivery agent / repository reports | Covered (store index added; agent, repository and report-link indexes exist). |
| Reports pages | Company + type composite added; date totals index added. |
| Treasury / transactions | Existing composites on Transaction cover the filters; Report date index added for profit totals. |
| Chats / messages / notifications | Chat list sort index added; messages and notifications covered. Two duplicate indexes removed. |
| Client API (x-api-key) | Key lookup cached + indexed; reports and chats endpoints use indexed filters. |
| Order creation / bulk import | Receipt lookup index added. Each order still runs several queries (see 8 below). |
| Crons | Automatic updates no longer loads orders it skips; the others run once a day/week. |

## Found, not changed (each needs a decision)
1. **Connection pool**: `connection_limit=5` in `DATABASE_URL` is too small for the app,
   the crons and report transactions together (P2024 errors). Raise it to what the
   DigitalOcean plan allows (check `SHOW max_connections`, section 1 of the diagnostics).
2. **Order has ~30 indexes**, including `updatedAt`. Every order update changes `updatedAt`,
   so PostgreSQL rewrites all of them on each update. After a few days, section 6 of the
   diagnostics lists the ones never used; those can be dropped the same way as above.
3. **Orders list**: every page also sums all matching orders (`aggregate`) for the totals
   cards, even when only the page number changes. Caching or loading the totals separately
   would cut most of that work (changes how the page loads its totals).
4. **Orders list relations**: each page loads ~20 relations per order (`orderSelect`), one
   query per relation. A lighter list select would need the frontend to match.
5. **Statistics endpoints** (`/orders/statistics`) run several group-bys over all orders on
   every dashboard load. A 30–60 s cache would remove most of them (numbers a few seconds old).
6. **Backups** (`pg_dump`) run at 00:00, **08:00 and 16:00** Baghdad time, during working
   hours. Moving them to the night lowers the daytime load; DigitalOcean also keeps daily backups.
7. **Notifications** are written one query per recipient on each status change / message.
8. **Order creation** (one by one, Excel import, client API) runs several queries per order
   (location, branch, client, timeline). Batching them for imports would help big files.
9. **Client API orders list with `search`**: a numeric search also matches client /
   repository / company report numbers through sub-queries, which stops PostgreSQL from
   using the indexes for the whole search. Resolving the report's orders first would fix it.
10. **Small duplicates left as is**: `DailyProfit` has the same index twice (unique + index on
    `companyId, branchId, day`), `ClientReport` has single-column indexes that are prefixes of
    its composite ones. Small tables; drop them when the diagnostics show them unused.
11. **Tickets** have no index besides the primary key; fine while the table is small.
