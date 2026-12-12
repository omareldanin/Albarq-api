-- A client's phone change waits for an inquiry employee / manager approval.
ALTER TABLE "Order" ADD COLUMN "pendingPhone" TEXT,
ADD COLUMN "pendingPhoneAt" TIMESTAMP(3);

-- Notifications that need an action (e.g. PHONE_CHANGE_REQUEST) look different in the apps.
ALTER TABLE "Notification" ADD COLUMN "kind" TEXT;
