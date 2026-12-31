import { z } from 'zod'

export const startBangumiSchema = z
  .object({
    returnTo: z.string().optional(),
  })
  .default({})

export type BangumiStartInput = z.infer<typeof startBangumiSchema>

export function isSafeBangumiReturnTo(value: string): boolean {
  if (value.length === 0 || value.length > 2048) return false
  if (!value.startsWith('/') || value.startsWith('//')) return false
  // eslint-disable-next-line no-control-regex -- intentionally reject backslashes and ASCII control characters
  if (/[\\\u0000-\u001f]/.test(value)) return false
  try {
    const url = new URL(value, 'http://easybangumi.invalid')
    // Dot segments such as '/.//evil.example' normalize to a protocol-relative
    // pathname; reject any normalized path that would redirect off-origin.
    return url.origin === 'http://easybangumi.invalid' && !url.pathname.startsWith('//')
  } catch {
    return false
  }
}
