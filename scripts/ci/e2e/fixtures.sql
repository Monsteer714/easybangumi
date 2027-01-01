INSERT INTO "Anime" (
  "id",
  "slug",
  "titleCn",
  "titleJa",
  "titleRomaji",
  "synopsis",
  "year",
  "season",
  "status",
  "weekday",
  "totalEpisodes",
  "airedEpisodes",
  "studio",
  "source",
  "genres",
  "createdAt",
  "updatedAt"
)
VALUES (
  'e2e-fixture-anime',
  'e2e-fixture-anime',
  'E2E Fixture Anime',
  'E2E Fixture Anime',
  'E2E Fixture Anime',
  'Hermetic fixture catalog entry for the mocked ingestion-to-playback E2E.',
  2026,
  'WINTER',
  'AIRING',
  1,
  12,
  1,
  'E2E Studio',
  'ORIGINAL',
  ARRAY['E2E'],
  NOW(),
  NOW()
)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "Episode" (
  "id",
  "animeId",
  "number",
  "sort",
  "title",
  "titleJa",
  "airDate",
  "durationSec",
  "createdAt",
  "updatedAt"
)
VALUES (
  'e2e-fixture-episode-1',
  'e2e-fixture-anime',
  1,
  1,
  'Fixture Episode 1',
  'Fixture Episode 1',
  NOW(),
  4,
  NOW(),
  NOW()
)
ON CONFLICT ("id") DO NOTHING;
