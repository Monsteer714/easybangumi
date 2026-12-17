#!/usr/bin/env node
import { pathToFileURL } from 'node:url'

/**
 * Validates the live API contract the homepage hero depends on: every catalog
 * summary must carry the `bannerCoverPath` key, and a non-empty catalog must
 * have at least one populated native banner derivative. This catches stale API
 * builds (missing the field entirely) and catalogs that still need the banner
 * backfill, both of which silently downgrade the homepage banner to the
 * 565x800 standard cover.
 */
export function checkCatalogResponse(payload) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.items)) {
    throw new Error('unexpected /api/anime payload: missing items array')
  }
  const items = payload.items
  if (items.length === 0) {
    return {
      itemCount: 0,
      bannerCount: 0,
      message: 'catalog is empty; skipped bannerCoverPath check',
    }
  }

  const missingKey = items.filter(
    (item) => !item || typeof item !== 'object' || !Object.hasOwn(item, 'bannerCoverPath'),
  )
  if (missingKey.length > 0) {
    throw new Error(
      `running API is stale: ${missingKey.length}/${items.length} catalog items omit bannerCoverPath; rebuild and restart the API`,
    )
  }

  const invalidType = items.filter(
    (item) => item.bannerCoverPath !== null && typeof item.bannerCoverPath !== 'string',
  )
  if (invalidType.length > 0) {
    throw new Error(
      `running API returned ${invalidType.length} catalog items with a non-string bannerCoverPath`,
    )
  }

  const bannerCount = items.filter(
    (item) => typeof item.bannerCoverPath === 'string' && item.bannerCoverPath.length > 0,
  ).length
  if (bannerCount === 0) {
    throw new Error(
      `API returned ${items.length} catalog items but none have bannerCoverPath; run "npm run covers:backfill-banner" in server/`,
    )
  }

  return {
    itemCount: items.length,
    bannerCount,
    message: `${bannerCount}/${items.length} catalog items expose bannerCoverPath`,
  }
}

async function main() {
  const urlArg = process.argv.find((arg) => arg.startsWith('--url='))
  const baseUrl =
    (urlArg ? urlArg.slice('--url='.length) : process.env.API_URL) || 'http://127.0.0.1:3000'
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/api/anime?pageSize=48`
  try {
    const response = await fetch(endpoint, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) {
      throw new Error(`GET ${endpoint} returned HTTP ${response.status}`)
    }
    const result = checkCatalogResponse(await response.json())
    console.log(`check-banner-api: ${result.message}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`check-banner-api: ${message}`)
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}
