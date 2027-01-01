# Demo data and cover maintenance

Source-checkout utilities for demo catalog data, legacy cover normalization, and homepage banner troubleshooting. Demo covers and data are repository development assets, not production metadata imports.

## Refresh Bangumi demo data

From the repository root:

```sh
NODE_USE_ENV_PROXY=1 node scripts/fetch-bangumi.mjs
```

- Fetches subjects, episode titles, ratings, and covers for 15 anime by default; remove `NODE_USE_ENV_PROXY=1` when the machine has no proxy.
- Covers are downloaded to `web/public/covers/` at Bangumi's original size. They are repository demo assets and do not use the `565×800` normalization applied to production imports.

## Backfill legacy covers

Production catalog imports automatically scale, pad, and center-crop covers into `565×800` JPEG on download. Covers already on disk before that behavior existed can be backfilled from the repository root:

```sh
# Defaults to server/storage/covers
node scripts/normalize-covers.mjs

# Or explicitly specify another accessible cover directory
node scripts/normalize-covers.mjs /path/to/covers
```

- Do not run this on `web/public/covers`: demo covers intentionally keep Bangumi's original size and participate in demo-data diffs.
- When re-running `npm run prisma:seed`, seed covers are copied from `web/public/covers` at original size; run this script again if uniform dimensions are needed.
- Docker Compose covers live at `/srv/media/covers` inside the `media` named volume and are not visible on the host by default; run the backfill script in a container or environment that mounts that volume.
- Only `.jpg` / `.jpeg` files are processed; files already at `565×800` are skipped.
- Each file is first written into a hidden `.tmp` subdirectory of the cover directory and atomically replaced after success; failures never leave a half-written image.
- A corrupt file or failed conversion is logged and the script continues with the remaining files, exiting non-zero at the end.
- Requires `ffmpeg` / `ffprobe` in `PATH`, or `FFMPEG_PATH` / `FFPROBE_PATH` to be set.
- `565` is not divisible by JPEG's default 4:2:0 chroma subsampling, so ffmpeg would output `564×800`; the script and import path explicitly use `-pix_fmt yuvj444p`, which must not be removed.

## Homepage banner troubleshooting

The homepage banner uses `bannerCoverPath` returned by the API (native resolution), falling back to the standard cover when it is absent or fails to load. If the banner suddenly looks blurry, the API on port 3000 is usually still running an old backend build: rebuild the server with `npm run build` in `server/` and restart the API, then run `npm run check:banner-api` from the repository root to verify `/api/anime` includes `bannerCoverPath`. If the demo seed catalog is missing covers or banner derivatives, run `npm run covers:backfill-banner` in `server/`. See [server/README.md](../../server/README.md#cover-output-and-banner-backfill) for the full banner backfill contract.
