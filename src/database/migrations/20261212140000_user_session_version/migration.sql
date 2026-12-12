-- Raised to end every login of a user (deleted, password / phone / username changed).
ALTER TABLE "User" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 0;
