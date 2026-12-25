-- CreateEnum
CREATE TYPE "BangumiAccountStatus" AS ENUM ('ACTIVE', 'NEEDS_REAUTH');

-- CreateEnum
CREATE TYPE "BangumiOutboxKind" AS ENUM ('COLLECTION_STATUS', 'EPISODE_WATCHED');

-- CreateEnum
CREATE TYPE "BangumiOutboxState" AS ENUM ('PENDING', 'PROCESSING', 'DONE', 'FAILED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Episode" ADD COLUMN     "bangumiEpisodeId" INTEGER;

-- CreateTable
CREATE TABLE "BangumiAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "bangumiUserId" INTEGER NOT NULL,
    "username" TEXT NOT NULL,
    "nickname" TEXT,
    "accessTokenCiphertext" TEXT NOT NULL,
    "refreshTokenCiphertext" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "status" "BangumiAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BangumiAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BangumiOAuthState" (
    "stateHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "returnTo" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BangumiOAuthState_pkey" PRIMARY KEY ("stateHash")
);

-- CreateTable
CREATE TABLE "BangumiSyncOutbox" (
    "seq" SERIAL NOT NULL,
    "accountId" TEXT NOT NULL,
    "kind" "BangumiOutboxKind" NOT NULL,
    "animeId" TEXT NOT NULL,
    "episodeId" TEXT,
    "status" "LibraryStatus",
    "state" "BangumiOutboxState" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BangumiSyncOutbox_pkey" PRIMARY KEY ("seq")
);

-- CreateIndex
CREATE UNIQUE INDEX "BangumiAccount_userId_key" ON "BangumiAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BangumiAccount_bangumiUserId_key" ON "BangumiAccount"("bangumiUserId");

-- CreateIndex
CREATE INDEX "BangumiAccount_status_idx" ON "BangumiAccount"("status");

-- CreateIndex
CREATE INDEX "BangumiOAuthState_expiresAt_idx" ON "BangumiOAuthState"("expiresAt");

-- CreateIndex
CREATE INDEX "BangumiSyncOutbox_accountId_state_seq_idx" ON "BangumiSyncOutbox"("accountId", "state", "seq");

-- CreateIndex
CREATE INDEX "BangumiSyncOutbox_state_nextAttemptAt_seq_idx" ON "BangumiSyncOutbox"("state", "nextAttemptAt", "seq");

-- CreateIndex
CREATE INDEX "BangumiSyncOutbox_state_updatedAt_idx" ON "BangumiSyncOutbox"("state", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "BangumiSyncOutbox_accountId_kind_episodeId_key" ON "BangumiSyncOutbox"("accountId", "kind", "episodeId");

-- CreateIndex
CREATE UNIQUE INDEX "Episode_bangumiEpisodeId_key" ON "Episode"("bangumiEpisodeId");

-- AddForeignKey
ALTER TABLE "BangumiAccount" ADD CONSTRAINT "BangumiAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BangumiOAuthState" ADD CONSTRAINT "BangumiOAuthState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BangumiSyncOutbox" ADD CONSTRAINT "BangumiSyncOutbox_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "BangumiAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BangumiSyncOutbox" ADD CONSTRAINT "BangumiSyncOutbox_animeId_fkey" FOREIGN KEY ("animeId") REFERENCES "Anime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BangumiSyncOutbox" ADD CONSTRAINT "BangumiSyncOutbox_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "Episode"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Outbox events always carry a non-negative attempt count and the fields
-- required by their kind, while unrelated optional fields stay null.
ALTER TABLE "BangumiSyncOutbox"
ADD CONSTRAINT "BangumiSyncOutbox_attempts_nonnegative"
  CHECK ("attempts" >= 0);

ALTER TABLE "BangumiSyncOutbox"
ADD CONSTRAINT "BangumiSyncOutbox_kind_shape"
  CHECK (
    ("kind" = 'EPISODE_WATCHED' AND "episodeId" IS NOT NULL AND "status" IS NULL)
    OR
    ("kind" = 'COLLECTION_STATUS' AND "episodeId" IS NULL AND "status" IS NOT NULL)
  );
