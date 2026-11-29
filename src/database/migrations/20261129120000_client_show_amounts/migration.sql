-- AlterTable
-- «إظهار المبالغ»: false = the client's app home summary shows order counts only.
-- Defaults to true so every client keeps seeing amounts until it is turned off.
ALTER TABLE "Client" ADD COLUMN     "showAmounts" BOOLEAN NOT NULL DEFAULT true;
