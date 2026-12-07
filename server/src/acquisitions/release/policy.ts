import type { ParsedRelease } from './types'

export type Admission =
  | { action: 'import'; episode: number }
  | { action: 'review'; reason: string }
  | { action: 'ignore'; reason: string }

const SXXE_RANGE_PATTERN =
  /S\d{1,2}\s*E\d{1,4}\s*[-~–—]\s*(?:S\d{1,2}\s*)?E?\d{1,4}/i

function releaseKindLabel(parsed: ParsedRelease): string {
  return parsed.episodeEnd == null
    ? parsed.releaseKind
    : `${parsed.releaseKind} ${parsed.episode ?? '?'}-${parsed.episodeEnd}`
}

/**
 * Decides whether a parsed release may enter the single-episode pipeline.
 * Parsing and matching stay separate: a release can parse perfectly and still
 * require review because the current product cannot consume that shape.
 */
export function admitRelease(parsed: ParsedRelease): Admission {
  if (SXXE_RANGE_PATTERN.test(parsed.raw)) {
    return {
      action: 'review',
      reason: 'SxxE episode range requires manual review',
    }
  }

  if (parsed.episodeEnd != null || parsed.releaseKind !== 'single') {
    return {
      action: 'review',
      reason: `Release requires manual review: ${releaseKindLabel(parsed)}`,
    }
  }

  switch (parsed.mediaType) {
    case 'episode':
      if (
        parsed.episode == null ||
        !Number.isFinite(parsed.episode) ||
        parsed.episode <= 0
      ) {
        return {
          action: 'review',
          reason: 'Could not determine a positive episode number',
        }
      }
      return { action: 'import', episode: parsed.episode }
    case 'movie':
      return { action: 'review', reason: 'Movie releases are not auto-imported' }
    case 'ova':
    case 'oad':
    case 'special':
      return {
        action: 'review',
        reason: `${parsed.mediaType.toUpperCase()} releases require manual review`,
      }
    case 'pv':
    case 'opening':
    case 'ending':
      return {
        action: 'ignore',
        reason: `Ignored ${parsed.mediaType} release`,
      }
    default:
      return {
        action: 'review',
        reason: 'Could not determine the media type or episode number',
      }
  }
}
