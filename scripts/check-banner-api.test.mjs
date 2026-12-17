import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkCatalogResponse } from './check-banner-api.mjs'

test('accepts a catalog carrying native banner cover paths', () => {
  const result = checkCatalogResponse({
    items: [
      { slug: 'a', bannerCoverPath: '/media/covers/a-banner.jpg' },
      { slug: 'b', bannerCoverPath: null },
    ],
  })

  assert.equal(result.itemCount, 2)
  assert.equal(result.bannerCount, 1)
})

test('rejects stale API responses that omit bannerCoverPath', () => {
  assert.throws(
    () =>
      checkCatalogResponse({
        items: [{ slug: 'a', coverPath: '/media/covers/a.jpg' }],
      }),
    /stale: 1\/1 catalog items omit bannerCoverPath/,
  )
})

test('rejects a non-empty catalog where every bannerCoverPath is null', () => {
  assert.throws(
    () => checkCatalogResponse({ items: [{ slug: 'a', bannerCoverPath: null }] }),
    /covers:backfill-banner/,
  )
})

test('rejects invalid wire shapes', () => {
  assert.throws(() => checkCatalogResponse({ items: 'nope' }), /missing items array/)
  assert.throws(
    () => checkCatalogResponse({ items: [{ slug: 'a', bannerCoverPath: 42 }] }),
    /non-string bannerCoverPath/,
  )
})

test('allows an empty catalog because there are no items to inspect', () => {
  assert.deepEqual(checkCatalogResponse({ items: [] }), {
    itemCount: 0,
    bannerCount: 0,
    message: 'catalog is empty; skipped bannerCoverPath check',
  })
})
