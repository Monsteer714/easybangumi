export type SegmentEnclosure = '[' | '('

export interface ReleaseSegment {
  /** Original slice, including enclosure characters when enclosed. */
  raw: string
  /** Inner text for enclosed segments; the full slice for free text. */
  text: string
  /** Inclusive start offset in the normalized text. */
  start: number
  /** Exclusive end offset in the normalized text. */
  end: number
  enclosed: boolean
  enclosure: SegmentEnclosure | null
  /** Inner span, equal to the outer span for free text. */
  innerStart: number
  innerEnd: number
}

function findClosing(text: string, openIndex: number): number {
  const open = text[openIndex]
  const close = open === '[' ? ']' : ')'
  let depth = 0

  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index]
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return index
    }
  }

  return -1
}

/**
 * Splits normalized text into bracket-enclosed and free-text segments while
 * preserving offsets. Unmatched opening brackets stay inside free text.
 */
export function scanReleaseSegments(text: string): ReleaseSegment[] {
  const segments: ReleaseSegment[] = []
  let freeStart = 0
  let index = 0

  const pushFree = (start: number, end: number): void => {
    if (end <= start) return
    segments.push({
      raw: text.slice(start, end),
      text: text.slice(start, end),
      start,
      end,
      enclosed: false,
      enclosure: null,
      innerStart: start,
      innerEnd: end,
    })
  }

  while (index < text.length) {
    const char = text[index]
    if (char !== '[' && char !== '(') {
      index += 1
      continue
    }

    const closeIndex = findClosing(text, index)
    if (closeIndex === -1) {
      index += 1
      continue
    }

    pushFree(freeStart, index)
    segments.push({
      raw: text.slice(index, closeIndex + 1),
      text: text.slice(index + 1, closeIndex),
      start: index,
      end: closeIndex + 1,
      enclosed: true,
      enclosure: char,
      innerStart: index + 1,
      innerEnd: closeIndex,
    })

    index = closeIndex + 1
    freeStart = index
  }

  pushFree(freeStart, text.length)
  return segments
}
