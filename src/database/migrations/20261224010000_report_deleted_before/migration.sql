-- Reports of the same type deleted since the last one was created, before this one was made.
-- A constant default: no table rewrite.
ALTER TABLE "Report" ADD COLUMN "deletedBeforeIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
