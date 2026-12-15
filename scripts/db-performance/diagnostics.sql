-- =====================================================================================
-- Albarq — database performance diagnostics (READ ONLY: changes no data, no settings).
-- Run on production with psql:  psql "$DATABASE_URL" -f scripts/db-performance/diagnostics.sql
-- (remove the Prisma-only parameters connection_limit / pool_timeout from the URL first).
-- =====================================================================================
BEGIN READ ONLY;
SET LOCAL statement_timeout = '60s';
\pset pager off

\echo '\n=== 1. Connections now (by state) — compare with max_connections ==='
SHOW max_connections;
SELECT usename, application_name, state, count(*) AS connections,
       max(now() - state_change) AS longest_in_state
FROM pg_stat_activity
WHERE datname = current_database()
GROUP BY 1, 2, 3
ORDER BY connections DESC;

\echo '\n=== 2. Queries running longer than 5 seconds ==='
SELECT pid, now() - query_start AS running_for, state, wait_event_type, wait_event,
       left(regexp_replace(query, '\s+', ' ', 'g'), 200) AS query
FROM pg_stat_activity
WHERE datname = current_database() AND state <> 'idle' AND now() - query_start > interval '5 seconds'
ORDER BY running_for DESC;

\echo '\n=== 3. Cache hit ratio (should be above 0.99) ==='
SELECT sum(heap_blks_hit)::numeric / nullif(sum(heap_blks_hit) + sum(heap_blks_read), 0) AS table_hit_ratio,
       (SELECT sum(idx_blks_hit)::numeric / nullif(sum(idx_blks_hit) + sum(idx_blks_read), 0)
          FROM pg_statio_user_indexes) AS index_hit_ratio
FROM pg_statio_user_tables;

\echo '\n=== 4. Biggest tables (rows, size, indexes size) ==='
SELECT relname AS table, n_live_tup AS rows, n_dead_tup AS dead_rows,
       pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
       pg_size_pretty(pg_indexes_size(relid)) AS indexes_size
FROM pg_stat_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 20;

\echo '\n=== 5. Tables read mostly by full scans (missing index candidates) ==='
SELECT relname AS table, seq_scan, seq_tup_read, idx_scan,
       round(seq_tup_read::numeric / nullif(seq_scan, 0)) AS rows_per_seq_scan, n_live_tup AS rows
FROM pg_stat_user_tables
WHERE seq_scan > 0 AND n_live_tup > 5000
ORDER BY seq_tup_read DESC
LIMIT 20;

\echo '\n=== 6. Indexes never used since stats reset (drop candidates; keep unique/PK) ==='
SELECT s.relname AS table, s.indexrelname AS index, s.idx_scan,
       pg_size_pretty(pg_relation_size(s.indexrelid)) AS size, i.indisunique AS is_unique
FROM pg_stat_user_indexes s
JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE s.idx_scan = 0 AND NOT i.indisprimary
ORDER BY pg_relation_size(s.indexrelid) DESC
LIMIT 30;

\echo '\n=== 7. Duplicate indexes (same table, same columns, same kind) ==='
SELECT indrelid::regclass AS table,
       array_agg(indexrelid::regclass ORDER BY indexrelid::regclass::text) AS same_indexes,
       pg_size_pretty(sum(pg_relation_size(indexrelid))) AS total_size
FROM pg_index
GROUP BY indrelid, indkey::text, indclass::text, coalesce(indexprs::text, ''), coalesce(indpred::text, '')
HAVING count(*) > 1;

\echo '\n=== 8. Index list of the busiest tables ==='
SELECT tablename AS table, indexname AS index, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('Order', 'OrderTimeline', 'Report', 'ClientReport', 'Transaction',
                    'Notification', 'Message', 'MessageSeen', 'Chat', 'OrderProducts', 'CustomerOutput')
ORDER BY tablename, indexname;

\echo '\n=== 9. Tables that need VACUUM / ANALYZE (many dead rows or never analyzed) ==='
SELECT relname AS table, n_live_tup, n_dead_tup,
       round(n_dead_tup::numeric / nullif(n_live_tup, 0), 3) AS dead_ratio,
       last_autovacuum, last_autoanalyze
FROM pg_stat_user_tables
WHERE n_dead_tup > 10000 OR last_autoanalyze IS NULL
ORDER BY n_dead_tup DESC
LIMIT 20;

\echo '\n=== 10. Slowest queries (needs the pg_stat_statements extension; skip if it errors) ==='
SELECT calls, round(total_exec_time::numeric / 1000, 1) AS total_seconds,
       round(mean_exec_time::numeric, 1) AS mean_ms, rows,
       left(regexp_replace(query, '\s+', ' ', 'g'), 250) AS query
FROM pg_stat_statements
WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
ORDER BY total_exec_time DESC
LIMIT 25;

ROLLBACK;
