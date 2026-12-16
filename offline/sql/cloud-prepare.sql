-- =====================================================================================
-- Run on the CLOUD database (as doadmin). Safe to run again (after each deploy).
-- Publishes every app table to the offline device (publication "albarq_offline").
--
-- A published table must be able to identify its rows, or UPDATE/DELETE on it would fail
-- in production. Tables with a primary key already can. For the others (Prisma's many-to-
-- many tables such as "_ClientReportToOrder"), set the replica identity first: their unique
-- index when its columns are NOT NULL, otherwise the full row. Only then add them.
-- New tables are never published automatically, so a later migration can't break writes.
-- =====================================================================================
DO $$
DECLARE
  r record;
  idx text;
BEGIN
  FOR r IN
    SELECT c.oid, c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
      AND c.relreplident = 'd'
      AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisprimary)
  LOOP
    SELECT ic.relname INTO idx
    FROM pg_index i
    JOIN pg_class ic ON ic.oid = i.indexrelid
    WHERE i.indrelid = r.oid AND i.indisunique AND i.indimmediate
      AND i.indpred IS NULL AND i.indexprs IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM unnest(i.indkey::int2[]) k
        JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum = k
        WHERE NOT a.attnotnull)
    ORDER BY i.indnatts
    LIMIT 1;

    IF idx IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY USING INDEX %I', r.relname, idx);
    ELSE
      EXECUTE format('ALTER TABLE public.%I REPLICA IDENTITY FULL', r.relname);
    END IF;
    RAISE NOTICE 'replica identity set for %', r.relname;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'albarq_offline') THEN
    CREATE PUBLICATION albarq_offline;
  END IF;

  FOR r IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
      AND NOT EXISTS (
        SELECT 1 FROM pg_publication_tables p
        WHERE p.pubname = 'albarq_offline' AND p.schemaname = 'public' AND p.tablename = c.relname)
  LOOP
    EXECUTE format('ALTER PUBLICATION albarq_offline ADD TABLE public.%I', r.relname);
    RAISE NOTICE 'published %', r.relname;
  END LOOP;
END $$;

SELECT count(*) AS published_tables FROM pg_publication_tables WHERE pubname = 'albarq_offline';
