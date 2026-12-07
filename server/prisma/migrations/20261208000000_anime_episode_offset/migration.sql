-- Add the per-anime release episode offset.

ALTER TABLE "Anime" ADD COLUMN "episodeOffset" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- Absolute continuation mappings only subtract earlier seasons. A positive
-- offset would be ambiguous with already-relative releases.
ALTER TABLE "Anime" ADD CONSTRAINT "Anime_episodeOffset_nonpositive"
  CHECK ("episodeOffset" <= 0);
