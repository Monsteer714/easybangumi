import { Injectable, NotFoundException } from '@nestjs/common'
import type { AnimeStatus } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { BangumiClient, type BangumiSubject, type BangumiSubjectSearchResult } from './bangumi.client'
import { BangumiService } from './bangumi.service'
import { normalizeTitle, titleSimilarity } from '../acquisitions/title-similarity'
import { applyEpisodeOffset, episodeFitsAnime, animeSeason, shouldApplyEpisodeOffset } from '../acquisitions/release/episode'

const AUTO_IMPORT_THRESHOLD = 0.8
const AUTO_IMPORT_FIRST_RESULT_THRESHOLD = 0.7
const AMBIGUITY_MARGIN = 0.02
const MAX_LOCAL_CANDIDATES = 30

export interface CatalogSearchResult {
  bangumiId: number
  name: string
  nameCn: string | null
  year: number | null
  episodes: number | null
  image: string | null
  rating: number | null
  imported: boolean
  animeId: string | null
  slug: string | null
}

export interface ImportedAnimeSummary {
  id: string
  slug: string
  titleCn: string
  titleJa: string
  year: number | null
  status: AnimeStatus
  totalEpisodes: number | null
  coverPath: string | null
}

export interface CatalogImportResult {
  created: boolean
  anime: ImportedAnimeSummary
  episodeCount: number
  coverDownloaded: boolean
}

export interface ResolvedAnime {
  animeId: string
  slug: string
  titleCn: string
  confidence: number
  imported: boolean
  source: 'alias' | 'local' | 'bangumi'
  episodeOffset?: number
  totalEpisodes?: number | null
  episodeMismatch?: boolean
}

export interface EnsureEpisodeResult {
  id: string
  number: number
  provisional: boolean
}

interface ResolveOptions {
  allowImport: boolean
  year?: number | null
  season?: number | null
  episode?: number | null
  episodeOffset?: number
}

interface ScoredAnime {
  animeId: string
  slug: string
  titleCn: string
  confidence: number
  source: 'alias' | 'local'
  season: number
  episodeOffset: number
  totalEpisodes: number | null
  episodeMismatch?: boolean
}

function searchResultImage(result: BangumiSubjectSearchResult): string | null {
  return (
    result.images?.large ??
    result.images?.common ??
    result.images?.medium ??
    result.images?.small ??
    null
  )
}

function searchResultYear(result: BangumiSubjectSearchResult): number | null {
  const year = Number(result.date?.slice(0, 4))
  return Number.isInteger(year) && year > 1900 ? year : null
}

function candidateSeason(titles: Array<string | null | undefined>): number {
  return animeSeason(titles)
}

function seasonMatches(
  parsedSeason: number | null | undefined,
  titles: Array<string | null | undefined>,
): boolean {
  return parsedSeason == null || candidateSeason(titles) === parsedSeason
}

interface EpisodeMappedCandidate {
  season: number
  episodeOffset: number
  totalEpisodes: number | null
}

/**
 * Prefers the earliest season when the release does not name one, so selection
 * does not depend on alias creation order or confidence noise. Candidates keep
 * their incoming order within a season. A later season is still selected when
 * it is the only one whose range fits, e.g. an absolute episode mapped by its
 * episode offset.
 */
function preferEarliestSeason<T extends EpisodeMappedCandidate>(
  candidates: T[],
  parsedSeason: number | null | undefined,
): T[] {
  if (parsedSeason != null) return candidates
  // A stable sort keeps the existing confidence and catalog order within a season.
  return [...candidates].sort((left, right) => left.season - right.season)
}

/**
 * Prefers a catalog entry whose offset makes the release episode fit its
 * season. Unmarked releases prefer the earliest fitting season. When no entry
 * fits, the first candidate is returned with a mismatch flag so the caller can
 * route the release to review without importing a duplicate subject or
 * creating an out-of-range provisional episode.
 */
function pickByEpisode<T extends EpisodeMappedCandidate>(
  candidates: T[],
  episode: number | null | undefined,
  parsedSeason: number | null | undefined,
  feedOffset = 0,
): { candidate: T; mismatch: boolean } | null {
  if (candidates.length === 0) return null
  if (episode == null) return { candidate: candidates[0], mismatch: false }
  const fittingCandidates = preferEarliestSeason(
    candidates.filter((candidate) => {
      const offset =
        feedOffset !== 0
          ? feedOffset
          : shouldApplyEpisodeOffset(
              parsedSeason,
              candidate.season,
              episode,
              candidate.totalEpisodes,
              candidate.episodeOffset,
            )
            ? candidate.episodeOffset
            : 0
      return episodeFitsAnime(
        applyEpisodeOffset(episode, offset),
        candidate.totalEpisodes,
      )
    }),
    parsedSeason,
  )
  const fitting = fittingCandidates[0]
  if (fitting) {
    const hasUnknownTotal = fittingCandidates.some(
      (candidate) => candidate.totalEpisodes == null,
    )
    const hasKnownTotal = fittingCandidates.some(
      (candidate) => candidate.totalEpisodes != null,
    )
    if (hasUnknownTotal && hasKnownTotal) {
      return { candidate: fitting, mismatch: true }
    }
    return { candidate: fitting, mismatch: false }
  }
  return { candidate: candidates[0], mismatch: true }
}

function scoreTitles(
  normalized: string,
  titles: Array<string | null | undefined>,
  year: number | null,
  candidateYear: number | null,
): number {
  let best = 0
  for (const title of titles) {
    if (!title?.trim()) continue
    best = Math.max(best, titleSimilarity(normalized, normalizeTitle(title)))
  }
  if (best === 0) return 0
  if (year != null && candidateYear != null) {
    if (year === candidateYear) best = Math.min(1, best + 0.04)
    else if (Math.abs(year - candidateYear) > 1) best = Math.max(0, best - 0.2)
  }
  return best
}

interface ScoredSearchResult {
  result: BangumiSubjectSearchResult
  confidence: number
}

/** Infobox aliases are often the only romaji/English title Bangumi exposes. */
function subjectAliases(subject: BangumiSubject): string[] {
  const keys = new Set(['别名', '別名', '英文名', '罗马音', 'ローマ字'])
  const aliases: string[] = []
  for (const entry of subject.infobox ?? []) {
    if (!keys.has(entry.key)) continue
    const value = entry.value
    if (typeof value === 'string') {
      aliases.push(value)
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') {
          aliases.push(item)
        } else if (typeof item === 'object' && item !== null) {
          const alias = (item as { v?: unknown }).v
          if (typeof alias === 'string') aliases.push(alias)
        }
      }
    }
  }
  return aliases.map((alias) => alias.trim()).filter((alias) => alias.length > 0)
}

function pickSearchResult(scored: ScoredSearchResult[]): ScoredSearchResult | null {
  if (scored.length === 0) return null
  const ranked = [...scored].sort((left, right) => right.confidence - left.confidence)
  const best = ranked[0]
  const first = scored[0]
  const runnerUp = ranked[1]
  const bestAccepted =
    best.confidence >= AUTO_IMPORT_THRESHOLD &&
    (!runnerUp || best.confidence - runnerUp.confidence >= AMBIGUITY_MARGIN)
  const firstAccepted =
    !bestAccepted &&
    first.confidence >= AUTO_IMPORT_FIRST_RESULT_THRESHOLD &&
    (!runnerUp || first.confidence - runnerUp.confidence >= AMBIGUITY_MARGIN)
  return bestAccepted ? best : firstAccepted ? first : null
}

@Injectable()
export class CatalogImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bangumi: BangumiService,
    private readonly client: BangumiClient,
  ) {}

  async search(keyword: string, limit = 10): Promise<CatalogSearchResult[]> {
    const results = await this.client.searchSubjects(keyword, limit)
    const imported = await this.prisma.anime.findMany({
      where: { bangumiId: { in: results.map((result) => result.id) } },
      select: { id: true, slug: true, bangumiId: true },
    })
    const byBangumiId = new Map(
      imported
        .filter((anime) => anime.bangumiId != null)
        .map((anime) => [anime.bangumiId as number, anime]),
    )

    return results.map((result) => {
      const local = byBangumiId.get(result.id)
      return {
        bangumiId: result.id,
        name: result.name,
        nameCn: result.name_cn ?? null,
        year: searchResultYear(result),
        episodes: result.eps ?? null,
        image: searchResultImage(result),
        rating:
          typeof result.rating?.score === 'number' && result.rating.score > 0
            ? result.rating.score
            : null,
        imported: Boolean(local),
        animeId: local?.id ?? null,
        slug: local?.slug ?? null,
      }
    })
  }

  async importByBangumiId(bangumiId: number): Promise<CatalogImportResult> {
    const existing = await this.prisma.anime.findUnique({
      where: { bangumiId },
      select: { id: true },
    })
    const result = await this.bangumi.syncSubject(bangumiId)
    const anime = await this.prisma.anime.findUnique({
      where: { id: result.animeId },
      select: {
        id: true,
        slug: true,
        titleCn: true,
        titleJa: true,
        titleRomaji: true,
        year: true,
        status: true,
        totalEpisodes: true,
        coverPath: true,
      },
    })
    if (!anime) throw new NotFoundException('Imported anime was not found')

    await this.addAliases(anime.id, [anime.titleCn, anime.titleJa, anime.titleRomaji])

    return {
      created: !existing,
      anime: {
        id: anime.id,
        slug: anime.slug,
        titleCn: anime.titleCn,
        titleJa: anime.titleJa,
        year: anime.year,
        status: anime.status,
        totalEpisodes: anime.totalEpisodes,
        coverPath: anime.coverPath,
      },
      episodeCount: result.episodeCount,
      coverDownloaded: result.coverDownloaded,
    }
  }

  /**
   * Resolves a parsed release title to a catalog entry. Local aliases are
   * checked first, then title matches in the catalog, and finally Bangumi
   * search. A candidate is accepted only when the score is high and clearly
   * ahead of the runner-up; otherwise the caller routes the item to review.
   */
  async resolveByTitle(title: string, options: ResolveOptions): Promise<ResolvedAnime | null> {
    const normalized = normalizeTitle(title)
    if (!normalized) return null

    const aliases = await this.prisma.animeAlias.findMany({
      where: { normalizedTitle: normalized },
      select: {
        animeId: true,
        anime: {
          select: {
            id: true,
            slug: true,
            titleCn: true,
            titleJa: true,
            titleRomaji: true,
            episodeOffset: true,
            totalEpisodes: true,
          },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: 10,
    })
    const aliasCandidates = aliases
      .filter((entry) =>
        seasonMatches(options.season, [
          entry.anime.titleCn,
          entry.anime.titleJa,
          entry.anime.titleRomaji,
        ]),
      )
      .map((entry) => ({
        animeId: entry.anime.id,
        slug: entry.anime.slug,
        titleCn: entry.anime.titleCn,
        season: animeSeason([
          entry.anime.titleCn,
          entry.anime.titleJa,
          entry.anime.titleRomaji,
        ]),
        episodeOffset: entry.anime.episodeOffset,
        totalEpisodes: entry.anime.totalEpisodes,
      }))
    const pickedAlias = pickByEpisode(
      aliasCandidates,
      options.episode,
      options.season,
      options.episodeOffset ?? 0,
    )
    if (pickedAlias) {
      const { candidate, mismatch } = pickedAlias
      return {
        animeId: candidate.animeId,
        slug: candidate.slug,
        titleCn: candidate.titleCn,
        confidence: 1,
        imported: false,
        source: 'alias',
        episodeOffset: candidate.episodeOffset,
        totalEpisodes: candidate.totalEpisodes,
        ...(mismatch ? { episodeMismatch: true } : {}),
      }
    }

    const local = await this.findLocalCandidates(
      title,
      options.year ?? null,
      options.season ?? null,
    )
    const localBest = this.pickBest(
      local,
      options.episode,
      options.season,
      options.episodeOffset ?? 0,
    )
    if (localBest) {
      await this.addAliases(localBest.animeId, [title], 'RSS')
      return { ...localBest, imported: false }
    }

    if (!options.allowImport) return null

    const results = await this.client.searchSubjects(title, 10)
    const scored: ScoredSearchResult[] = results
      .filter((result) => seasonMatches(options.season, [result.name_cn, result.name]))
      .map((result) => ({
        result,
        confidence: scoreTitles(
          normalized,
          [result.name_cn, result.name],
          options.year ?? null,
          searchResultYear(result),
        ),
      }))

    if (scored.length === 0) return null

    let selected = pickSearchResult(scored)
    if (!selected && Math.max(...scored.map((entry) => entry.confidence)) < AUTO_IMPORT_THRESHOLD) {
      // Search result names are usually Chinese/Japanese, so English-only
      // release names can score zero even when Bangumi matched the subject.
      // Resolve the top candidates and retry against their infobox aliases.
      const details = await Promise.all(
        scored.slice(0, 3).map(async (entry) => {
          try {
            return await this.client.getSubject(entry.result.id)
          } catch {
            return null
          }
        }),
      )
      const byId = new Map(
        details
          .filter((subject): subject is BangumiSubject => subject !== null)
          .map((subject) => [subject.id, subject]),
      )
      const withAliases = scored.map((entry) => {
        const subject = byId.get(entry.result.id)
        if (!subject) return entry
        return {
          ...entry,
          confidence: scoreTitles(
            normalized,
            [subject.name, subject.name_cn, ...subjectAliases(subject)],
            options.year ?? null,
            searchResultYear(entry.result),
          ),
        }
      })
      selected = pickSearchResult(withAliases)
    }
    if (!selected) return null

    const imported = await this.importByBangumiId(selected.result.id)
    await this.addAliases(imported.anime.id, [title], 'RSS')
    return {
      animeId: imported.anime.id,
      slug: imported.anime.slug,
      titleCn: imported.anime.titleCn,
      confidence: selected.confidence,
      imported: true,
      source: 'bangumi',
    }
  }

  async ensureEpisode(
    animeId: string,
    number: number,
    options: { title?: string | null; airDate?: Date | null } = {},
  ): Promise<EnsureEpisodeResult> {
    if (!Number.isFinite(number) || number <= 0) {
      throw new Error('Episode number must be a positive number')
    }

    const anime = await this.prisma.anime.findUnique({
      where: { id: animeId },
      select: { airedEpisodes: true, status: true, totalEpisodes: true },
    })
    if (!anime) throw new NotFoundException('Anime not found')

    const outOfRange = anime.totalEpisodes != null && number > anime.totalEpisodes
    const nextAired = outOfRange
      ? anime.airedEpisodes
      : Math.max(anime.airedEpisodes, Math.ceil(number))

    const existing = await this.prisma.episode.findUnique({
      where: { animeId_number: { animeId, number } },
      select: { id: true, number: true, provisional: true },
    })
    if (existing) {
      if (nextAired !== anime.airedEpisodes) {
        await this.prisma.anime.update({
          where: { id: animeId },
          data: { airedEpisodes: nextAired },
        })
      }
      return { id: existing.id, number: existing.number, provisional: existing.provisional }
    }

    const nextStatus =
      anime.status === 'FINISHED' &&
      (anime.totalEpisodes == null || number <= anime.totalEpisodes)
        ? 'AIRING'
        : anime.status

    const airDate = options.airDate ?? null
    const fallbackTitle =
      options.title?.trim() || `第 ${Number.isInteger(number) ? number : number.toFixed(1)} 话`

    const episode = await this.prisma.$transaction(async (tx) => {
      const created = await tx.episode.create({
        data: {
          animeId,
          number,
          sort: Number.isInteger(number) ? number : Math.floor(number),
          title: fallbackTitle,
          airDate,
          provisional: true,
        },
        select: { id: true, number: true, provisional: true },
      })
      await tx.anime.update({
        where: { id: animeId },
        data: { airedEpisodes: nextAired, status: nextStatus },
      })
      return created
    })

    return episode
  }

  async addAliases(
    animeId: string,
    titles: Array<string | null | undefined>,
    source = 'BANGUMI',
  ): Promise<void> {
    const rows = new Map<string, string>()
    for (const title of titles) {
      if (!title?.trim()) continue
      const normalized = normalizeTitle(title)
      if (!normalized || rows.has(normalized)) continue
      rows.set(normalized, title.trim())
    }
    if (rows.size === 0) return

    await this.prisma.animeAlias.createMany({
      data: [...rows.entries()].map(([normalizedTitle, title]) => ({
        animeId,
        normalizedTitle,
        title,
        source,
      })),
      skipDuplicates: true,
    })
  }

  private async findLocalCandidates(
    title: string,
    year: number | null,
    season: number | null,
  ): Promise<ScoredAnime[]> {
    const term = title.trim().slice(0, 100)
    if (!term) return []

    const rows = await this.prisma.anime.findMany({
      where: {
        OR: [
          { titleCn: { contains: term, mode: 'insensitive' } },
          { titleJa: { contains: term, mode: 'insensitive' } },
          { titleRomaji: { contains: term, mode: 'insensitive' } },
        ],
      },
      take: MAX_LOCAL_CANDIDATES,
      select: {
        id: true,
        slug: true,
        titleCn: true,
        titleJa: true,
        titleRomaji: true,
        year: true,
        episodeOffset: true,
        totalEpisodes: true,
      },
    })

    const normalized = normalizeTitle(title)
    return rows
      .filter((anime) =>
        seasonMatches(season, [anime.titleCn, anime.titleJa, anime.titleRomaji]),
      )
      .map((anime) => ({
        animeId: anime.id,
        slug: anime.slug,
        titleCn: anime.titleCn,
        confidence: scoreTitles(
          normalized,
          [anime.titleCn, anime.titleJa, anime.titleRomaji],
          year,
          anime.year,
        ),
        source: 'local' as const,
        season: animeSeason([anime.titleCn, anime.titleJa, anime.titleRomaji]),
        episodeOffset: anime.episodeOffset,
        totalEpisodes: anime.totalEpisodes,
      }))
      .filter((entry) => entry.confidence >= AUTO_IMPORT_THRESHOLD)
      .sort((left, right) => right.confidence - left.confidence)
  }

  private pickBest(
    candidates: ScoredAnime[],
    episode?: number | null,
    parsedSeason?: number | null,
    feedOffset = 0,
  ): ScoredAnime | null {
    if (candidates.length === 0) return null
    if (episode != null) {
      const fitting = preferEarliestSeason(
        candidates.filter((candidate) => {
          const offset =
            feedOffset !== 0
              ? feedOffset
              : shouldApplyEpisodeOffset(
                  parsedSeason,
                  candidate.season,
                  episode,
                  candidate.totalEpisodes,
                  candidate.episodeOffset,
                )
                ? candidate.episodeOffset
                : 0
          return episodeFitsAnime(
            applyEpisodeOffset(episode, offset),
            candidate.totalEpisodes,
          )
        }),
        parsedSeason,
      )
      if (fitting.length > 0) {
        const hasUnknownTotal = fitting.some((candidate) => candidate.totalEpisodes == null)
        const hasKnownTotal = fitting.some((candidate) => candidate.totalEpisodes != null)
        if (hasUnknownTotal && hasKnownTotal) {
          return { ...fitting[0], episodeMismatch: true }
        }
        const best = fitting[0]
        // Season preference already chose the season, so ambiguity only
        // matters between entries of that same season.
        const sameSeason = fitting.filter(
          (candidate) => candidate.season === best.season,
        )
        if (
          sameSeason.length > 1 &&
          best.confidence - sameSeason[1].confidence < AMBIGUITY_MARGIN
        ) {
          // Ambiguous local matches must be reviewed, not allowed to fall
          // through to a Bangumi import that could create a duplicate.
          return { ...best, episodeMismatch: true }
        }
        return best
      }
      // No season range contains this number. Return the best title match so
      // the caller can review it instead of importing a duplicate subject.
      return { ...candidates[0], episodeMismatch: true }
    }
    const best = candidates[0]
    if (
      candidates.length > 1 &&
      best.confidence - candidates[1].confidence < AMBIGUITY_MARGIN
    ) {
      return null
    }
    return best
  }
}
