-- AlterTable
ALTER TABLE "WatchProgress" ADD COLUMN "clientUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill existing rows with their last server write time as the baseline.
UPDATE "WatchProgress" SET "clientUpdatedAt" = "updatedAt";
