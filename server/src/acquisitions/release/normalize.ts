// eslint-disable-next-line no-control-regex -- Sanitizes C0/C1 control characters from untrusted release names.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g
const ZERO_WIDTH_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g

/**
 * Produces the scanning form of a release name. The original input is kept by
 * the parser in `raw`; titles must be rebuilt from this normalized text.
 */
export function normalizeReleaseText(input: string): string {
  if (typeof input !== 'string') return ''

  const withoutControls = input.replace(CONTROL_CHARS, (char) =>
    char === '\n' || char === '\r' || char === '\t' ? ' ' : '',
  )
  const withoutZeroWidth = withoutControls.replace(ZERO_WIDTH_CHARS, '')
  const normalized = withoutZeroWidth.normalize('NFKC')

  return normalized
    .replace(/[【〔〖]/g, '[')
    .replace(/[】〕〗]/g, ']')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[～]/g, '~')
    .replace(/\s+/g, ' ')
    .trim()
}
