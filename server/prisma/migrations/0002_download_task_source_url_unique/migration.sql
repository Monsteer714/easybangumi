-- Preserve the oldest task for each source URL. Duplicate RSS tasks keep their
-- rows but become untracked so the unique index can be created without deleting
-- download history.
UPDATE "DownloadTask" AS duplicate
SET "sourceUrl" = NULL
WHERE duplicate."sourceUrl" IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM "DownloadTask" AS original
    WHERE original."sourceUrl" = duplicate."sourceUrl"
      AND (
        original."createdAt" < duplicate."createdAt"
        OR (
          original."createdAt" = duplicate."createdAt"
          AND original."id" < duplicate."id"
        )
      )
  );

-- CreateIndex
CREATE UNIQUE INDEX "DownloadTask_sourceUrl_key" ON "DownloadTask"("sourceUrl");
