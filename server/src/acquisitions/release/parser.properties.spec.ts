import { describe, expect, it } from 'vitest'
import { parseRelease } from './parser'
import {
  MEDIA_TYPES,
  RELEASE_KINDS,
  type ParsedRelease,
} from './types'

const SEED = 0x1a2b3c4d

function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)]
}

function shuffle<T>(random: () => number, values: readonly T[]): T[] {
  const result = [...values]
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1))
    const value = result[index]
    result[index] = result[swap]
    result[swap] = value
  }
  return result
}

interface CoreIdentity {
  titleEn: string | null
  titleZh: string | null
  titleJa: string | null
  group: string | null
  season: number | null
  episode: number | null
  episodeEnd: number | null
  mediaType: ParsedRelease['mediaType']
  releaseKind: ParsedRelease['releaseKind']
}

function coreIdentity(parsed: ParsedRelease): CoreIdentity {
  return {
    titleEn: parsed.titleEn,
    titleZh: parsed.titleZh,
    titleJa: parsed.titleJa,
    group: parsed.group,
    season: parsed.season,
    episode: parsed.episode,
    episodeEnd: parsed.episodeEnd,
    mediaType: parsed.mediaType,
    releaseKind: parsed.releaseKind,
  }
}

function requireParsed(raw: string): ParsedRelease {
  const parsed = parseRelease(raw)
  if (!parsed) throw new Error(`Expected a parsed release for: ${raw}`)
  return parsed
}

function assertInvariants(parsed: ParsedRelease, raw: string): void {
  expect(parsed.raw).toBe(raw)
  expect(MEDIA_TYPES).toContain(parsed.mediaType)
  expect(RELEASE_KINDS).toContain(parsed.releaseKind)
  expect(parsed.titleEn || parsed.titleZh || parsed.titleJa).toBeTruthy()

  if (parsed.episodeEnd != null) {
    expect(parsed.episode).not.toBeNull()
    expect(parsed.episodeEnd).toBeGreaterThan(parsed.episode ?? Number.NEGATIVE_INFINITY)
  }

  for (const value of [
    parsed.season,
    parsed.episode,
    parsed.episodeEnd,
    parsed.version,
    parsed.year,
  ]) {
    if (value == null) continue
    expect(Number.isFinite(value)).toBe(true)
    expect(value).toBeGreaterThanOrEqual(0)
  }

  if (parsed.version != null) {
    expect(Number.isInteger(parsed.version)).toBe(true)
    expect(parsed.version).toBeGreaterThan(0)
  }

  for (const value of [parsed.titleEn, parsed.titleZh, parsed.titleJa, parsed.group]) {
    if (value == null) continue
    expect(typeof value).toBe('string')
    expect(value.length).toBeGreaterThan(0)
  }

  for (const values of [parsed.codecs, parsed.audio, parsed.tags]) {
    expect(Array.isArray(values)).toBe(true)
    for (const value of values) expect(typeof value).toBe('string')
  }
}

const BASE_RELEASES = [
  '[SubsPlease] Sousou no Frieren - 05',
  '[Group] 葬送的芙莉莲 第03话',
  '[Group] Fate/Zero - 07',
  '六四位元字幕组★与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru★09★1920x1080★AVC AAC MP4★繁体中文',
] as const

const TECHNICAL_TAGS = [
  '[1080p]',
  '[CHS]',
  '[HEVC]',
  '[AAC]',
  '[MKV]',
  '[v2]',
  '[2023]',
  '[ABCD1234]',
  '[1.5GB]',
  '[2023-10-01]',
] as const

describe('release parser properties', () => {
  it('keeps core identity when technical tags are added, removed or reordered', () => {
    const random = createRandom(SEED)

    for (const base of BASE_RELEASES) {
      const baseline = coreIdentity(requireParsed(base))

      for (let iteration = 0; iteration < 12; iteration += 1) {
        const count = Math.floor(random() * (TECHNICAL_TAGS.length + 1))
        const subset = shuffle(random, TECHNICAL_TAGS).slice(0, count)
        const raw =
          subset.length === 0
            ? base
            : iteration % 2 === 0
              ? `${base} ${subset.join(' ')}`
              : `${subset.join(' ')} ${base}`
        expect(coreIdentity(requireParsed(raw)), raw).toStrictEqual(baseline)
      }

      const reordered = shuffle(random, TECHNICAL_TAGS)
      const tagged = requireParsed(`${base} ${reordered.join(' ')}`)
      expect(coreIdentity(tagged), `${base} with all tags`).toStrictEqual(baseline)
      expect(
        coreIdentity(requireParsed(`${reordered.join(' ')} ${base}`)),
        `${base} with leading tags`,
      ).toStrictEqual(baseline)
      expect(coreIdentity(requireParsed(base)), `${base} without tags`).toStrictEqual(
        baseline,
      )
    }
  })

  it('preserves core identity across equivalent bracket styles', () => {
    const random = createRandom(SEED + 1)
    const styles = ['square', 'corner', 'paren'] as const
    const atoms = [
      { key: 'group', value: 'SubsPlease' },
      { key: 'title', value: 'Sousou no Frieren' },
      { key: 'episode', value: '05' },
      { key: 'resolution', value: '1080p' },
      { key: 'subtitle', value: 'CHS' },
    ] as const

    const wrap = (value: string, style: (typeof styles)[number]): string => {
      if (style === 'corner') return `【${value}】`
      if (style === 'paren') return `(${value})`
      return `[${value}]`
    }

    const fixed = [
      styles.map((style) => atoms.map((atom) => wrap(atom.value, style)).join('')),
      styles.map((style) => atoms.map((atom) => wrap(atom.value, style)).join(' ')),
    ].flat()
    const [firstFixed] = fixed
    if (!firstFixed) throw new Error('Expected at least one bracket-style variant')
    const expected = coreIdentity(requireParsed(firstFixed))
    expect(expected).toMatchObject({
      group: 'SubsPlease',
      titleEn: 'Sousou no Frieren',
      episode: 5,
      mediaType: 'episode',
      releaseKind: 'single',
    })

    const cases = [...fixed]
    for (let iteration = 0; iteration < 25; iteration += 1) {
      cases.push(
        atoms
          .map((atom) => wrap(atom.value, pick(random, styles)))
          .join(random() > 0.5 ? '' : ' '),
      )
    }

    for (const raw of cases) {
      expect(coreIdentity(requireParsed(raw)), raw).toStrictEqual(expected)
    }
  })

  it('is deterministic and never throws for arbitrary strings', () => {
    const random = createRandom(SEED + 2)
    const alphabet = [
      ...'ABCabc0123456789',
      ...' []()【】★-_.:/|',
      ...'中文葬送芙莉莲第话集季',
      ...'×—–～',
      '\u200b',
      '\n',
    ]

    for (let iteration = 0; iteration < 220; iteration += 1) {
      const length = Math.floor(random() * 121)
      let raw = ''
      for (let index = 0; index < length; index += 1) {
        raw += pick(random, alphabet)
      }

      const first = parseRelease(raw)
      const second = parseRelease(raw)
      expect(second, raw).toStrictEqual(first)
      if (first) assertInvariants(first, raw)
    }
  })

  it('keeps invariants on structured generated releases', () => {
    const random = createRandom(SEED + 3)
    const titles = [
      'Sousou no Frieren',
      '葬送的芙莉莲',
      'Fate/Zero',
      'Ranma 1/2',
      '86',
      '22/7',
      '29 岁单身中坚冒险家',
      '中文标题 / English Title',
    ] as const
    const groups = ['SubsPlease', 'Group', 'Movie-Fan', '六四位元字幕组'] as const
    const episodes = [
      '01',
      '12',
      '05v2',
      '12.5',
      'EP03',
      '第04话',
      'S02E05',
      '01-12',
      '全12话',
      'OVA01',
      'PV2',
      '',
    ] as const

    for (let iteration = 0; iteration < 80; iteration += 1) {
      const group = pick(random, groups)
      const title = pick(random, titles)
      const episode = pick(random, episodes)
      const tags = shuffle(random, TECHNICAL_TAGS).slice(
        0,
        Math.floor(random() * 4),
      )
      const raw = [
        group === '六四位元字幕组' ? `${group}★${title}` : `[${group}] ${title}`,
        episode,
        ...tags,
      ]
        .filter(Boolean)
        .join(' ')

      const first = parseRelease(raw)
      const second = parseRelease(raw)
      expect(second, raw).toStrictEqual(first)
      if (first) assertInvariants(first, raw)
    }
  })
})
