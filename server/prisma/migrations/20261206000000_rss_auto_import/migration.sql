-- CreateEnum
CREATE TYPE "TaskMatchSource" AS ENUM ('RSS_BOUND', 'HEURISTIC', 'MANUAL');

-- CreateEnum
CREATE TYPE "RssFeedKind" AS ENUM ('SINGLE', 'AGGREGATE');

-- CreateEnum
CREATE TYPE "RssItemState" AS ENUM ('PENDING', 'MATCHED', 'NEEDS_REVIEW', 'TASK_CREATED', 'FAILED');

-- AlterTable
ALTER TABLE "DownloadTask" ADD COLUMN     "matchSource" "TaskMatchSource";

-- AlterTable
ALTER TABLE "Episode" ADD COLUMN     "provisional" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "RssFeed" ADD COLUMN     "animeId" TEXT,
ADD COLUMN     "autoImport" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "episodeOffset" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "kind" "RssFeedKind" NOT NULL DEFAULT 'AGGREGATE';

-- CreateTable
CREATE TABLE "AnimeAlias" (
    "id" TEXT NOT NULL,
    "animeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "normalizedTitle" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'BANGUMI',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnimeAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RssItem" (
    "id" TEXT NOT NULL,
    "feedId" TEXT NOT NULL,
    "guid" TEXT,
    "enclosureUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "pubDate" TIMESTAMP(3),
    "parsedTitle" TEXT,
    "season" INTEGER,
    "episode" DOUBLE PRECISION,
    "group" TEXT,
    "resolution" TEXT,
    "subtitle" TEXT,
    "animeId" TEXT,
    "episodeId" TEXT,
    "taskId" TEXT,
    "state" "RssItemState" NOT NULL DEFAULT 'PENDING',
    "matchConfidence" DOUBLE PRECISION,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RssItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AnimeAlias_normalizedTitle_idx" ON "AnimeAlias"("normalizedTitle");

-- CreateIndex
CREATE UNIQUE INDEX "AnimeAlias_animeId_normalizedTitle_key" ON "AnimeAlias"("animeId", "normalizedTitle");

-- CreateIndex
CREATE UNIQUE INDEX "RssItem_enclosureUrl_key" ON "RssItem"("enclosureUrl");

-- CreateIndex
CREATE UNIQUE INDEX "RssItem_taskId_key" ON "RssItem"("taskId");

-- CreateIndex
CREATE INDEX "RssItem_state_createdAt_idx" ON "RssItem"("state", "createdAt");

-- CreateIndex
CREATE INDEX "RssItem_animeId_idx" ON "RssItem"("animeId");

-- CreateIndex
CREATE UNIQUE INDEX "RssItem_feedId_guid_key" ON "RssItem"("feedId", "guid");

-- CreateIndex
CREATE INDEX "RssFeed_animeId_idx" ON "RssFeed"("animeId");

-- AddForeignKey
ALTER TABLE "AnimeAlias" ADD CONSTRAINT "AnimeAlias_animeId_fkey" FOREIGN KEY ("animeId") REFERENCES "Anime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RssFeed" ADD CONSTRAINT "RssFeed_animeId_fkey" FOREIGN KEY ("animeId") REFERENCES "Anime"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RssItem" ADD CONSTRAINT "RssItem_feedId_fkey" FOREIGN KEY ("feedId") REFERENCES "RssFeed"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RssItem" ADD CONSTRAINT "RssItem_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "DownloadTask"("id") ON DELETE SET NULL ON UPDATE CASCADE;
