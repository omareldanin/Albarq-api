-- =====================================================================================
-- Installed on the LOCAL (offline device) database. Safe to run again.
-- Schema "offline": what is changed on the device during an emergency is recorded in
-- offline.changes and pushed to the cloud when the internet is back (offline.push).
-- =====================================================================================
CREATE SCHEMA IF NOT EXISTS offline;

CREATE TABLE IF NOT EXISTS offline.state (
  key   text PRIMARY KEY,
  value text NOT NULL
);

CREATE TABLE IF NOT EXISTS offline.changes (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  tbl     text NOT NULL,
  op      text NOT NULL,
  old_row jsonb,
  new_row jsonb,
  pushed  boolean NOT NULL DEFAULT false
);

-- App tables (everything in "public" except Prisma's migration history).
CREATE OR REPLACE FUNCTION offline.app_tables() RETURNS SETOF text
LANGUAGE sql STABLE AS $$
  SELECT c.relname::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'
  ORDER BY 1
$$;

-- Records one row change.
CREATE OR REPLACE FUNCTION offline.capture() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO offline.changes (tbl, op, old_row, new_row)
  VALUES (
    TG_TABLE_NAME,
    TG_OP,
    CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END,
    CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END
  );
  RETURN NULL;
END $$;

-- Turns recording on (emergency) or off (normal copy mode) on every app table.
CREATE OR REPLACE FUNCTION offline.set_capture(p_on boolean) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE
  t text;
  n int := 0;
BEGIN
  FOR t IN SELECT * FROM offline.app_tables() LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS offline_capture ON public.%I', t);
    IF p_on THEN
      EXECUTE format(
        'CREATE TRIGGER offline_capture AFTER INSERT OR UPDATE OR DELETE ON public.%I '
        'FOR EACH ROW EXECUTE FUNCTION offline.capture()', t);
      n := n + 1;
    END IF;
  END LOOP;
  RETURN n;
END $$;

-- Id sequences owned by app tables (serial / autoincrement columns).
CREATE OR REPLACE FUNCTION offline.sequences()
RETURNS TABLE (seq text, tbl text, col text)
LANGUAGE sql STABLE AS $$
  SELECT s.oid::regclass::text, t.relname::text, a.attname::text
  FROM pg_class s
  JOIN pg_depend d ON d.objid = s.oid AND d.classid = 'pg_class'::regclass AND d.deptype IN ('a', 'i')
  JOIN pg_class t ON t.oid = d.refobjid
  JOIN pg_namespace n ON n.oid = t.relnamespace
  JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
  WHERE s.relkind = 'S' AND n.nspname = 'public'
$$;

-- Sequences are not copied by replication: move them past the copied ids plus a big gap,
-- so rows created here never take an id the cloud may hand out meanwhile.
CREATE OR REPLACE FUNCTION offline.bump_sequences(p_gap bigint) RETURNS int
LANGUAGE plpgsql AS $$
DECLARE
  r record;
  m bigint;
  n int := 0;
BEGIN
  FOR r IN SELECT * FROM offline.sequences() LOOP
    EXECUTE format('SELECT max(%I)::bigint FROM public.%I', r.col, r.tbl) INTO m;
    PERFORM setval(r.seq, coalesce(m, 0) + p_gap);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Columns that identify a row: the primary key, else the smallest unique index.
CREATE OR REPLACE FUNCTION offline.key_columns(p_table text) RETURNS text[]
LANGUAGE sql STABLE AS $$
  SELECT array_agg(a.attname::text ORDER BY k.ord)
  FROM (
    SELECT i.indkey
    FROM pg_index i
    WHERE i.indrelid = format('public.%I', p_table)::regclass
      AND i.indisunique AND i.indpred IS NULL AND i.indexprs IS NULL
    ORDER BY i.indisprimary DESC, i.indisreplident DESC, i.indnatts
    LIMIT 1
  ) x
  CROSS JOIN LATERAL unnest(x.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_attribute a ON a.attrelid = format('public.%I', p_table)::regclass AND a.attnum = k.attnum
$$;

-- The SQL that applies one recorded change on the cloud (same tables, same columns).
CREATE OR REPLACE FUNCTION offline.change_sql(c offline.changes) RETURNS text
LANGUAGE plpgsql STABLE AS $$
DECLARE
  keys text[] := offline.key_columns(c.tbl);
  cond text;
  setl text;
  sql  text := '';
BEGIN
  IF keys IS NULL THEN
    RAISE EXCEPTION 'table % has no primary key or unique index', c.tbl;
  END IF;
  cond := (SELECT string_agg(format('t.%1$I = r.%1$I', k), ' AND ') FROM unnest(keys) k);

  IF c.op = 'DELETE' THEN
    RETURN format(
      'DELETE FROM public.%1$I t USING jsonb_populate_record(NULL::public.%1$I, %2$L::jsonb) r WHERE %3$s',
      c.tbl, c.old_row, cond);
  END IF;

  -- An update that changed the row's key: remove the row under its old key first.
  IF c.op = 'UPDATE' AND EXISTS (
    SELECT 1 FROM unnest(keys) k WHERE c.old_row -> k IS DISTINCT FROM c.new_row -> k
  ) THEN
    sql := format(
      'DELETE FROM public.%1$I t USING jsonb_populate_record(NULL::public.%1$I, %2$L::jsonb) r WHERE %3$s; ',
      c.tbl, c.old_row, cond);
  END IF;

  SELECT string_agg(format('%1$I = EXCLUDED.%1$I', a.attname), ', ' ORDER BY a.attnum)
  INTO setl
  FROM pg_attribute a
  WHERE a.attrelid = format('public.%I', c.tbl)::regclass
    AND a.attnum > 0 AND NOT a.attisdropped AND a.attname::text <> ALL (keys);

  RETURN sql || format(
    'INSERT INTO public.%1$I SELECT * FROM jsonb_populate_record(NULL::public.%1$I, %2$L::jsonb) '
    'ON CONFLICT (%3$s) DO %4$s',
    c.tbl, c.new_row,
    (SELECT string_agg(format('%I', k), ', ') FROM unnest(keys) k),
    CASE WHEN setl IS NULL THEN 'NOTHING' ELSE 'UPDATE SET ' || setl END);
END $$;

-- For each table changed here that has "updatedAt": a query counting the same rows that
-- were also changed on the cloud since p_since (would be overwritten by the push).
CREATE OR REPLACE FUNCTION offline.conflict_sql(p_since timestamptz)
RETURNS TABLE (tbl text, sql text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  t text;
  keys text[];
  rows_json jsonb;
BEGIN
  FOR t IN
    SELECT DISTINCT c.tbl FROM offline.changes c
    WHERE NOT c.pushed
      AND EXISTS (SELECT 1 FROM pg_attribute a
                  WHERE a.attrelid = format('public.%I', c.tbl)::regclass
                    AND a.attname = 'updatedAt' AND NOT a.attisdropped)
  LOOP
    keys := offline.key_columns(t);
    SELECT jsonb_agg(DISTINCT k.obj) INTO rows_json
    FROM (
      SELECT (SELECT jsonb_object_agg(key, coalesce(c.new_row, c.old_row) -> key)
              FROM unnest(keys) key) AS obj
      FROM offline.changes c
      WHERE c.tbl = t AND NOT c.pushed
    ) k;
    tbl := t;
    sql := format(
      'SELECT count(*)::bigint FROM public.%1$I t '
      'JOIN jsonb_populate_recordset(NULL::public.%1$I, %2$L::jsonb) r ON %3$s '
      'WHERE t."updatedAt" >= %4$L::timestamptz',
      t, rows_json,
      (SELECT string_agg(format('t.%1$I = r.%1$I', k), ' AND ') FROM unnest(keys) k),
      p_since);
    RETURN NEXT;
  END LOOP;
END $$;

-- Statements that move the cloud's id sequences past the ids written here.
CREATE OR REPLACE FUNCTION offline.sequence_fix_sql() RETURNS SETOF text
LANGUAGE sql STABLE AS $$
  SELECT format(
    'DO $f$ BEGIN PERFORM setval(%1$L, GREATEST(coalesce((SELECT max(%2$I)::bigint FROM public.%3$I), 1), '
    '(SELECT last_value FROM %4$s))); END $f$',
    s.seq, s.col, s.tbl, s.seq)
  FROM offline.sequences() s
$$;

-- Pushes every recorded change to the cloud in one transaction, in the order it happened.
-- Refuses (unless p_force) when the cloud changed the same rows meanwhile.
CREATE OR REPLACE FUNCTION offline.push(p_conn text, p_force boolean DEFAULT false)
RETURNS int
LANGUAGE plpgsql AS $$
DECLARE
  since timestamptz;
  ch offline.changes;
  q record;
  cnt bigint;
  conflicts bigint := 0;
  n int := 0;
  s text;
BEGIN
  since := (SELECT value::timestamptz FROM offline.state WHERE key = 'offline_since');
  IF since IS NULL THEN
    RAISE EXCEPTION 'the device is not in offline mode (offline_since is not set)';
  END IF;

  PERFORM dblink_connect('cloud', p_conn);
  BEGIN
    FOR q IN SELECT * FROM offline.conflict_sql(since) LOOP
      SELECT x.c INTO cnt FROM dblink('cloud', q.sql) AS x(c bigint);
      IF cnt > 0 THEN
        RAISE NOTICE 'CONFLICT: % row(s) of "%" changed on the cloud too since %', cnt, q.tbl, since;
        conflicts := conflicts + cnt;
      END IF;
    END LOOP;

    IF conflicts > 0 AND NOT p_force THEN
      RAISE EXCEPTION 'stopped: % row(s) were changed on the cloud too. Check them, then run 4-sync-back.bat force', conflicts;
    END IF;

    PERFORM dblink_exec('cloud', 'BEGIN');
    FOR ch IN SELECT * FROM offline.changes WHERE NOT pushed ORDER BY id LOOP
      PERFORM dblink_exec('cloud', offline.change_sql(ch));
      n := n + 1;
    END LOOP;
    FOR s IN SELECT * FROM offline.sequence_fix_sql() LOOP
      PERFORM dblink_exec('cloud', s);
    END LOOP;
    PERFORM dblink_exec('cloud', 'COMMIT');
  EXCEPTION WHEN others THEN
    BEGIN PERFORM dblink_exec('cloud', 'ROLLBACK'); EXCEPTION WHEN others THEN NULL; END;
    PERFORM dblink_disconnect('cloud');
    RAISE;
  END;
  PERFORM dblink_disconnect('cloud');

  UPDATE offline.changes SET pushed = true WHERE NOT pushed;
  RETURN n;
END $$;
