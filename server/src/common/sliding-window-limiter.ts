export interface RateLimitRule {
  key: string
  limit: number
  windowMs: number
}

export interface RateLimitReservation {
  release(): void
}

export type RateLimitResult =
  | { allowed: true; reservation: RateLimitReservation }
  | { allowed: false; retryAfterSeconds: number }

interface BucketEntry {
  reservationId: number
  at: number
}

interface Bucket {
  windowMs: number
  entries: BucketEntry[]
}

const BUCKET_PRUNE_THRESHOLD = 5_000

/**
 * Sliding-window limiter backed by this process only. Reserve all keys for one
 * attempt synchronously, before any await, so concurrent requests observe each
 * other. It does not coordinate multiple API instances.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, Bucket>()
  private nextReservationId = 1

  reserve(rules: readonly RateLimitRule[], now = Date.now()): RateLimitResult {
    let retryAfterSeconds = 0

    for (const rule of rules) {
      const bucket = this.pruneBucket(rule.key, rule.windowMs, now)
      if (!bucket || bucket.entries.length < rule.limit) continue

      const oldest = bucket.entries[0]
      const remainingMs = oldest.at + rule.windowMs - now
      retryAfterSeconds = Math.max(retryAfterSeconds, Math.max(1, Math.ceil(remainingMs / 1000)))
    }

    if (retryAfterSeconds > 0) {
      return { allowed: false, retryAfterSeconds }
    }

    const reservationId = this.nextReservationId
    this.nextReservationId += 1
    for (const rule of rules) {
      const bucket = this.getOrCreateBucket(rule.key, rule.windowMs)
      bucket.entries.push({ reservationId, at: now })
    }
    this.pruneBuckets(now)

    return {
      allowed: true,
      reservation: {
        release: () => {
          for (const rule of rules) {
            this.removeReservation(rule.key, reservationId)
          }
        },
      },
    }
  }

  clear(key: string): void {
    this.buckets.delete(key)
  }

  private getOrCreateBucket(key: string, windowMs: number): Bucket {
    const existing = this.buckets.get(key)
    if (existing) {
      existing.windowMs = windowMs
      return existing
    }
    const bucket: Bucket = { windowMs, entries: [] }
    this.buckets.set(key, bucket)
    return bucket
  }

  private pruneBucket(key: string, windowMs: number, now: number): Bucket | undefined {
    const bucket = this.buckets.get(key)
    if (!bucket) return undefined

    bucket.windowMs = windowMs
    const cutoff = now - windowMs
    let firstActive = 0
    while (firstActive < bucket.entries.length && bucket.entries[firstActive].at <= cutoff) {
      firstActive += 1
    }

    if (firstActive > 0) {
      bucket.entries.splice(0, firstActive)
      if (bucket.entries.length === 0) {
        this.buckets.delete(key)
        return undefined
      }
    }

    return bucket
  }

  private pruneBuckets(now: number): void {
    if (this.buckets.size <= BUCKET_PRUNE_THRESHOLD) return
    for (const [key, bucket] of this.buckets) {
      this.pruneBucket(key, bucket.windowMs, now)
    }
  }

  private removeReservation(key: string, reservationId: number): void {
    const bucket = this.buckets.get(key)
    if (!bucket) return

    const index = bucket.entries.findIndex((entry) => entry.reservationId === reservationId)
    if (index === -1) return

    bucket.entries.splice(index, 1)
    if (bucket.entries.length === 0) {
      this.buckets.delete(key)
    }
  }
}
