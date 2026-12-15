-- Performance review (2026-12): add index for the chats list (latest activity first)
-- CONCURRENTLY so the table stays writable while this runs. It must be the only statement
-- in this migration (it can't run inside a transaction). IF NOT EXISTS makes it safe to re-run.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Chat_updatedAt_idx" ON "Chat" ("updatedAt" DESC);
