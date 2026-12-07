import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseRelease } from './parser'
import {
  MEDIA_TYPES,
  RELEASE_KINDS,
  type ParsedRelease,
} from './types'

type ExpectedRelease = Omit<ParsedRelease, 'raw' | 'evidence'>

interface GoldenCase {
  id: string
  category: string
  raw: string
  expected: ExpectedRelease | null
}

const EXPECTED_KEYS = [
  'titleEn',
  'titleZh',
  'titleJa',
  'group',
  'season',
  'seasonRaw',
  'episode',
  'episodeEnd',
  'episodeTitle',
  'mediaType',
  'releaseKind',
  'resolution',
  'source',
  'subtitle',
  'codecs',
  'audio',
  'container',
  'version',
  'year',
  'tags',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isFiniteNumberOrNull(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isExpectedRelease(value: unknown): value is ExpectedRelease {
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== EXPECTED_KEYS.length) return false
  if (!EXPECTED_KEYS.every((key) => key in value)) return false
  if (
    !isStringOrNull(value.titleEn) ||
    !isStringOrNull(value.titleZh) ||
    !isStringOrNull(value.titleJa) ||
    !isStringOrNull(value.group) ||
    !isStringOrNull(value.seasonRaw) ||
    !isStringOrNull(value.episodeTitle) ||
    !isStringOrNull(value.resolution) ||
    !isStringOrNull(value.source) ||
    !isStringOrNull(value.subtitle) ||
    !isStringOrNull(value.container)
  ) {
    return false
  }
  if (
    !isFiniteNumberOrNull(value.season) ||
    !isFiniteNumberOrNull(value.episode) ||
    !isFiniteNumberOrNull(value.episodeEnd) ||
    !isFiniteNumberOrNull(value.version) ||
    !isFiniteNumberOrNull(value.year)
  ) {
    return false
  }
  if (
    typeof value.mediaType !== 'string' ||
    !MEDIA_TYPES.some((type) => type === value.mediaType)
  ) {
    return false
  }
  if (
    typeof value.releaseKind !== 'string' ||
    !RELEASE_KINDS.some((kind) => kind === value.releaseKind)
  ) {
    return false
  }
  return (
    isStringArray(value.codecs) &&
    isStringArray(value.audio) &&
    isStringArray(value.tags)
  )
}

function loadGolden(): GoldenCase[] {
  const candidates = [
    path.join(process.cwd(), 'src/acquisitions/release/__fixtures__/release-title-golden.json'),
    path.join(
      process.cwd(),
      'server/src/acquisitions/release/__fixtures__/release-title-golden.json',
    ),
  ]
  const fixturePath = candidates.find((candidate) => existsSync(candidate))
  if (!fixturePath) {
    throw new Error(`Golden corpus not found in: ${candidates.join(', ')}`)
  }

  const parsed: unknown = JSON.parse(readFileSync(fixturePath, 'utf8'))
  if (!Array.isArray(parsed)) throw new Error('Golden corpus must be an array')

  return parsed.map((entry, index) => {
    if (!isRecord(entry)) throw new Error(`Golden case ${index} is not an object`)
    const { id, category, raw, expected } = entry
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error(`Golden case ${index} has an invalid id`)
    }
    if (typeof category !== 'string' || category.length === 0) {
      throw new Error(`Golden case ${id} has an invalid category`)
    }
    if (typeof raw !== 'string' || raw.length === 0) {
      throw new Error(`Golden case ${id} has an invalid raw`)
    }
    if (expected !== null && !isExpectedRelease(expected)) {
      throw new Error(`Golden case ${id} has an invalid expected object`)
    }
    return { id, category, raw, expected }
  })
}

function publicFields(parsed: ParsedRelease): ExpectedRelease {
  return {
    titleEn: parsed.titleEn,
    titleZh: parsed.titleZh,
    titleJa: parsed.titleJa,
    group: parsed.group,
    season: parsed.season,
    seasonRaw: parsed.seasonRaw,
    episode: parsed.episode,
    episodeEnd: parsed.episodeEnd,
    episodeTitle: parsed.episodeTitle,
    mediaType: parsed.mediaType,
    releaseKind: parsed.releaseKind,
    resolution: parsed.resolution,
    source: parsed.source,
    subtitle: parsed.subtitle,
    codecs: [...parsed.codecs],
    audio: [...parsed.audio],
    container: parsed.container,
    version: parsed.version,
    year: parsed.year,
    tags: [...parsed.tags],
  }
}

const golden = loadGolden()

describe('release title golden corpus', () => {
  it('uses unique ids and raws and contains enough cases', () => {
    expect(golden.length).toBeGreaterThanOrEqual(20)
    expect(new Set(golden.map((item) => item.id)).size).toBe(golden.length)
    expect(new Set(golden.map((item) => item.raw)).size).toBe(golden.length)
    for (const item of golden) expect(item.category.trim().length).toBeGreaterThan(0)
  })

  it('snapshots every public field for each case', () => {
    for (const item of golden) {
      const parsed = parseRelease(item.raw)
      if (item.expected === null) {
        expect(parsed, item.id).toBeNull()
        continue
      }

      expect(parsed, item.id).not.toBeNull()
      if (!parsed) continue
      expect(publicFields(parsed), item.id).toStrictEqual(item.expected)
    }
  })

  it('keeps the expected object shape stable', () => {
    for (const item of golden) {
      if (item.expected === null) continue
      expect(Object.keys(item.expected).sort(), item.id).toStrictEqual(
        [...EXPECTED_KEYS].sort(),
      )
    }
  })
})
