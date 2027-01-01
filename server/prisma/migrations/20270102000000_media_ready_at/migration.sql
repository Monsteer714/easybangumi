-- Record when a media source first became playable (READY with a playable path).
ALTER TABLE "MediaSource" ADD COLUMN "readyAt" TIMESTAMP(3);

-- Backfill existing READY rows from their last update timestamp.
UPDATE "MediaSource"
SET "readyAt" = "updatedAt"
WHERE "state" = 'READY';

CREATE INDEX "MediaSource_state_readyAt_idx" ON "MediaSource"("state", "readyAt");
