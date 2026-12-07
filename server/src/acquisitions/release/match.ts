import type { ParsedRelease } from './types'

export interface ReleaseTitleCandidate {
  title: string
  source: 'zh' | 'en' | 'ja'
}

export interface ReleaseMatchOptions {
  allowImport: boolean
  year: number | null
  season: number | null
  episode?: number | null
  episodeOffset?: number
}

export interface ReleaseMatchResult {
  animeId: string
  slug: string
  titleCn: string
  confidence: number
  imported: boolean
  source: string
  episodeOffset?: number
  totalEpisodes?: number | null
  episodeMismatch?: boolean
}

export type ReleaseResolver = (
  title: string,
  options: ReleaseMatchOptions,
) => Promise<ReleaseMatchResult | null>

/**
 * Returns title candidates in catalog-preference order. The parser has already
 * split mixed Chinese/Latin titles into language slots, so this never splits a
 * bare slash such as Fate/Zero into fragments.
 */
export function releaseTitleCandidates(
  parsed: ParsedRelease,
): ReleaseTitleCandidate[] {
  const candidates: ReleaseTitleCandidate[] = []
  const seen = new Set<string>()
  const add = (title: string | null, source: ReleaseTitleCandidate['source']): void => {
    const cleaned = title?.trim() ?? ''
    if (cleaned.length < 2) return
    const key = cleaned.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    candidates.push({ title: cleaned, source })
  }

  add(parsed.titleZh, 'zh')
  add(parsed.titleEn, 'en')
  add(parsed.titleJa, 'ja')
  return candidates
}

export function releaseDisplayTitle(parsed: ParsedRelease): string {
  return (
    parsed.titleZh?.trim() ||
    parsed.titleEn?.trim() ||
    parsed.titleJa?.trim() ||
    'unknown release'
  )
}

/**
 * Tries each parsed title candidate until the catalog resolves one. Keeping
 * this as a thin loop lets RSS and manual acquisition share exactly the same
 * ordering and season/year options.
 */
export async function matchRelease(
  parsed: ParsedRelease,
  resolve: ReleaseResolver,
  options: ReleaseMatchOptions,
): Promise<ReleaseMatchResult | null> {
  let mismatch: ReleaseMatchResult | null = null
  for (const candidate of releaseTitleCandidates(parsed)) {
    const matched = await resolve(candidate.title, options)
    if (matched && !matched.episodeMismatch) return matched
    if (matched?.episodeMismatch && !mismatch) mismatch = matched
  }
  return mismatch
}

/**
 * Tries aliases and local catalog matches for every title slot before allowing
 * a Bangumi search/import. This avoids importing a new subject from a less
 * exact localized title when an exact English alias is available.
 */
export async function matchReleaseWithFallback(
  parsed: ParsedRelease,
  resolve: ReleaseResolver,
  options: ReleaseMatchOptions,
): Promise<ReleaseMatchResult | null> {
  const local = await matchRelease(parsed, resolve, {
    ...options,
    allowImport: false,
  })
  if (local || !options.allowImport) return local
  return matchRelease(parsed, resolve, { ...options, allowImport: true })
}
