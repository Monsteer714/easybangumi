import { access, copyFile, mkdir, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { Algorithm, hash, verify } from '@node-rs/argon2'
import { AnimeStatus, PrismaClient, Role, type Prisma } from '@prisma/client'
import { config as loadDotenv } from 'dotenv'
import { z } from 'zod'
import type { AppEnv } from '../src/common/env'

const SEED_FILE = path.join('web', 'src', 'data', 'bangumi.seed.json')

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const

// Keep in sync with the login policy in src/auth/dto.ts. A seeded account with
// a shorter password could never sign in.
const SeedPasswordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')

const SeedUsernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(32, 'Username must be at most 32 characters')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Username may only contain letters, numbers, underscores, and hyphens')
  .transform((value) => value.toLowerCase())

const SeedEpisodeSchema = z.object({
  number: z.number().finite().positive(),
  title: z.string().optional().default(''),
  titleJa: z.string().optional().default(''),
  airDate: z.string().nullable().optional(),
  duration: z.number().finite().positive().nullable().optional(),
})

const SeedAnimeSchema = z.object({
  id: z.number().int().positive(),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9][a-z0-9-]*$/, 'slug may contain only lowercase letters, digits, and hyphens'),
  title: z.string().min(1),
  titleJa: z.string().optional().default(''),
  titleRomaji: z.string().nullable().optional(),
  cover: z.string().nullable().optional(),
  synopsis: z.string().nullable().optional(),
  year: z.number().int().min(1900).max(3000).nullable().optional(),
  season: z.string().nullable().optional(),
  status: z.enum(['airing', 'finished', 'upcoming']),
  totalEpisodes: z.number().int().nonnegative().nullable().optional(),
  airedEpisodes: z.number().int().nonnegative().optional().default(0),
  rating: z.number().nullable().optional(),
  rank: z.number().int().nullable().optional(),
  votes: z.number().int().nonnegative().nullable().optional(),
  weekday: z.number().int().min(1).max(7).nullable().optional(),
  studio: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  genres: z.array(z.string()).optional().default([]),
  note: z.string().nullable().optional(),
  popularity: z.number().nullable().optional(),
  accent: z.array(z.string()).optional().default([]),
  duration: z.number().finite().positive().nullable().optional(),
  episodes: z.array(SeedEpisodeSchema).optional().default([]),
})

const SeedFileSchema = z.object({
  items: z.array(SeedAnimeSchema).min(1),
})

type SeedAnime = z.infer<typeof SeedAnimeSchema>
type SeedEpisode = z.infer<typeof SeedEpisodeSchema>

interface AnimeData {
  bangumiId: number
  slug: string
  titleCn: string
  titleJa: string
  titleRomaji: string | null
  synopsis: string | null
  coverPath: string | null
  year: number | null
  season: string | null
  status: AnimeStatus
  weekday: number | null
  totalEpisodes: number | null
  airedEpisodes: number
  studio: string | null
  source: string | null
  rating: number | null
  rank: number | null
  votes: number | null
  tags: Prisma.InputJsonValue
  genres: string[]
}

interface EpisodeData {
  number: number
  sort: number
  title: string | null
  titleJa: string | null
  airDate: Date | null
  durationSec: number | null
}

interface CatalogSummary {
  animeCreated: number
  animeUpdated: number
  episodesUpserted: number
  coversCopied: number
  coversExisting: number
  coversMissing: number
}

type UserResult = 'created' | 'updated' | 'unchanged' | 'skipped' | 'disabled'
type CoverState = 'copied' | 'existing' | 'missing'

interface CoverResult {
  path: string | null
  state: CoverState
}

const STATUS_MAP: Record<SeedAnime['status'], AnimeStatus> = {
  airing: AnimeStatus.AIRING,
  finished: AnimeStatus.FINISHED,
  upcoming: AnimeStatus.UPCOMING,
}

const SEASON_ALIASES: Record<string, string> = {
  winter: '冬',
  spring: '春',
  summer: '夏',
  autumn: '秋',
  fall: '秋',
}

function resolveSeedFile(): string {
  const moduleDir = typeof __dirname === 'string' ? __dirname : process.cwd()
  const candidates = [
    path.resolve(moduleDir, '..', '..', SEED_FILE),
    path.resolve(process.cwd(), SEED_FILE),
    path.resolve(process.cwd(), '..', SEED_FILE),
  ]

  const found = [...new Set(candidates)].find((candidate) => existsSync(candidate))
  if (!found) {
    throw new Error(
      `Bangumi seed data not found. Looked in:\n${candidates.map((candidate) => `  - ${candidate}`).join('\n')}\n` +
        'Run the seed from the repository server/ directory (or build the workspace layout intact).',
    )
  }

  return found
}

async function loadSeedItems(seedFile: string): Promise<SeedAnime[]> {
  const raw = await readFile(seedFile, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Cannot parse Bangumi seed data at ${seedFile}: ${message}`, {
      cause: error,
    })
  }

  const result = SeedFileSchema.safeParse(parsed)
  if (!result.success) {
    const details = result.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ')
    throw new Error(`Invalid Bangumi seed data at ${seedFile}: ${details}`)
  }

  return result.data.items
}

function text(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function mapSeason(value: string | null | undefined): string | null {
  const normalized = text(value)
  if (!normalized) return null
  return SEASON_ALIASES[normalized.toLowerCase()] ?? normalized
}

function parseAirDate(value: string | null | undefined, context: string): Date | null {
  const raw = text(value)
  if (!raw) return null

  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw)
  const date = new Date(dateOnly ? `${raw}T00:00:00.000Z` : raw)
  if (Number.isNaN(date.getTime())) {
    console.warn(`  ! ignoring invalid airDate "${raw}" for ${context}`)
    return null
  }

  return date
}

function buildAnimeData(anime: SeedAnime, coverPath: string | null): AnimeData {
  return {
    bangumiId: anime.id,
    slug: anime.slug,
    titleCn: anime.title,
    titleJa: text(anime.titleJa) ?? anime.title,
    titleRomaji: text(anime.titleRomaji),
    synopsis: text(anime.synopsis),
    coverPath,
    year: anime.year ?? null,
    season: mapSeason(anime.season),
    status: STATUS_MAP[anime.status],
    weekday: anime.weekday ?? null,
    totalEpisodes:
      anime.totalEpisodes ?? (anime.episodes.length > 0 ? anime.episodes.length : null),
    airedEpisodes: anime.airedEpisodes,
    studio: text(anime.studio),
    source: text(anime.source),
    rating: anime.rating ?? null,
    rank: anime.rank ?? null,
    votes: anime.votes ?? null,
    tags: anime.genres.map((name) => ({ name, count: 0 })),
    genres: anime.genres,
  }
}

function buildEpisodeData(anime: SeedAnime, episode: SeedEpisode, index: number): EpisodeData {
  const fallbackDuration =
    typeof anime.duration === 'number' && anime.duration > 0
      ? Math.round(anime.duration * 60)
      : null

  return {
    number: episode.number,
    sort: index + 1,
    title: text(episode.title),
    titleJa: text(episode.titleJa),
    airDate: parseAirDate(episode.airDate, `${anime.slug} episode ${episode.number}`),
    durationSec: episode.duration ?? fallbackDuration,
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function prepareCoverDirectory(mediaRoot: string): Promise<string | null> {
  const coverDirectory = path.join(mediaRoot, 'covers')
  try {
    await mkdir(coverDirectory, { recursive: true })
    return coverDirectory
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`  ! cannot create ${coverDirectory}: ${message}`)
    return null
  }
}

async function ensureCover(
  slug: string,
  cover: string | null | undefined,
  sourceDirectory: string,
  destinationDirectory: string | null,
): Promise<CoverResult> {
  if (!destinationDirectory) return { path: null, state: 'missing' }

  const fileName = `${slug}.jpg`
  const destination = path.join(destinationDirectory, fileName)
  if (await pathExists(destination)) {
    return { path: `/media/covers/${fileName}`, state: 'existing' }
  }

  const coverName = text(cover)
  const sourceName = coverName ? path.basename(coverName) : fileName
  const source = path.join(sourceDirectory, sourceName)
  if (!(await pathExists(source))) {
    console.warn(`  ! cover missing for ${slug}: ${source}`)
    return { path: null, state: 'missing' }
  }

  try {
    await copyFile(source, destination)
    return { path: `/media/covers/${fileName}`, state: 'copied' }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`  ! cannot copy cover for ${slug}: ${message}`)
    return { path: null, state: 'missing' }
  }
}

async function passwordMatches(existingHash: string, password: string): Promise<boolean> {
  try {
    return await verify(existingHash, password)
  } catch {
    return false
  }
}

async function ensureAdmin(prisma: PrismaClient, env: AppEnv): Promise<UserResult> {
  const rawPassword = env.ADMIN_PASSWORD
  if (!rawPassword || rawPassword.trim().length === 0) {
    if (env.NODE_ENV === 'test') {
      console.warn('  ! ADMIN_PASSWORD is not set; skipping admin user in test mode')
      return 'skipped'
    }
    throw new Error(
      'ADMIN_PASSWORD is required to create the admin user. Set ADMIN_PASSWORD in server/.env before running the seed.',
    )
  }

  const passwordResult = SeedPasswordSchema.safeParse(rawPassword)
  if (!passwordResult.success) {
    throw new Error(
      `ADMIN_PASSWORD is invalid: ${passwordResult.error.issues[0]?.message ?? 'must be 8-128 characters'}`,
    )
  }
  const password = passwordResult.data

  const usernameResult = SeedUsernameSchema.safeParse(env.ADMIN_USERNAME)
  if (!usernameResult.success) {
    throw new Error(
      `ADMIN_USERNAME is invalid: ${usernameResult.error.issues[0]?.message ?? 'must be a valid username'}`,
    )
  }
  const username = usernameResult.data
  const name = env.ADMIN_NAME.trim() || username

  const existing = await prisma.user.findUnique({
    where: { username },
    select: { id: true, name: true, passwordHash: true, role: true },
  })

  if (!existing) {
    const passwordHash = await hash(password, ARGON2_OPTIONS)
    await prisma.user.create({
      data: { username, name, passwordHash, role: Role.ADMIN },
    })
    return 'created'
  }

  const data: Prisma.UserUpdateInput = { name, role: Role.ADMIN }
  if (!(await passwordMatches(existing.passwordHash, password))) {
    data.passwordHash = await hash(password, ARGON2_OPTIONS)
  }

  if (data.passwordHash || existing.name !== name || existing.role !== Role.ADMIN) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: existing.id }, data })
      if (data.passwordHash) {
        await tx.session.deleteMany({ where: { userId: existing.id } })
      }
    })
    return 'updated'
  }

  return 'unchanged'
}

async function ensureDemoMember(prisma: PrismaClient, env: AppEnv): Promise<UserResult> {
  if (process.env.SEED_DEMO_MEMBER !== 'true') return 'disabled'
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'SEED_DEMO_MEMBER is a development-only option and cannot be used with NODE_ENV=production.',
    )
  }

  const configuredPassword = process.env.SEED_DEMO_PASSWORD?.trim()
    ? process.env.SEED_DEMO_PASSWORD
    : 'guest123'
  const passwordResult = SeedPasswordSchema.safeParse(configuredPassword)
  if (!passwordResult.success) {
    throw new Error(
      `SEED_DEMO_PASSWORD is invalid: ${passwordResult.error.issues[0]?.message ?? 'must be 8-128 characters'}`,
    )
  }
  const password = passwordResult.data
  const username = 'guest'
  const name = 'Guest'

  const existing = await prisma.user.findUnique({
    where: { username },
    select: { id: true, name: true, passwordHash: true, role: true },
  })

  if (!existing) {
    const passwordHash = await hash(password, ARGON2_OPTIONS)
    await prisma.user.create({
      data: { username, name, passwordHash, role: Role.MEMBER },
    })
    return 'created'
  }

  if (existing.role === Role.ADMIN) {
    throw new Error('Refusing to convert the existing admin account "guest" into a demo member.')
  }

  const data: Prisma.UserUpdateInput = { name, role: Role.MEMBER }
  if (!(await passwordMatches(existing.passwordHash, password))) {
    data.passwordHash = await hash(password, ARGON2_OPTIONS)
  }

  if (data.passwordHash || existing.name !== name || existing.role !== Role.MEMBER) {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: existing.id }, data })
      if (data.passwordHash) {
        await tx.session.deleteMany({ where: { userId: existing.id } })
      }
    })
    return 'updated'
  }

  return 'unchanged'
}

async function seedCatalog(
  prisma: PrismaClient,
  env: AppEnv,
  items: SeedAnime[],
  seedFile: string,
): Promise<CatalogSummary> {
  const webRoot = path.resolve(path.dirname(seedFile), '..', '..')
  const coverSourceDirectory = path.join(webRoot, 'public', 'covers')
  const mediaRoot = path.resolve(env.MEDIA_ROOT)
  const coverDestinationDirectory = await prepareCoverDirectory(mediaRoot)

  const summary: CatalogSummary = {
    animeCreated: 0,
    animeUpdated: 0,
    episodesUpserted: 0,
    coversCopied: 0,
    coversExisting: 0,
    coversMissing: 0,
  }

  if (!existsSync(coverSourceDirectory)) {
    console.warn(`  ! cover source directory not found: ${coverSourceDirectory}`)
  }

  for (const anime of items) {
    let cover: CoverResult = { path: null, state: 'missing' }
    if (existsSync(coverSourceDirectory)) {
      cover = await ensureCover(
        anime.slug,
        anime.cover,
        coverSourceDirectory,
        coverDestinationDirectory,
      )
    } else {
      console.warn(`  ! cover missing for ${anime.slug}: ${coverSourceDirectory}`)
    }

    if (cover.state === 'copied') summary.coversCopied += 1
    else if (cover.state === 'existing') summary.coversExisting += 1
    else summary.coversMissing += 1

    const animeData = buildAnimeData(anime, cover.path)

    const itemSummary = await prisma.$transaction(
      async (tx) => {
        const matches = await tx.anime.findMany({
          where: {
            OR: [{ slug: anime.slug }, { bangumiId: anime.id }],
          },
          select: { id: true, slug: true, bangumiId: true },
        })

        if (matches.length > 1) {
          const details = matches
            .map((match) => `${match.slug} (bangumiId=${match.bangumiId ?? 'null'})`)
            .join(', ')
          throw new Error(
            `Refusing to merge slug "${anime.slug}" with bangumiId ${anime.id}: ` +
              `they match different existing anime rows: ${details}. Resolve the duplicate manually.`,
          )
        }

        const existing = matches[0]
        let animeId: string
        let created = false

        if (existing) {
          const updated = await tx.anime.update({
            where: { id: existing.id },
            data: animeData,
          })
          animeId = updated.id
        } else {
          const createdAnime = await tx.anime.create({ data: animeData })
          animeId = createdAnime.id
          created = true
        }

        for (const [index, episode] of anime.episodes.entries()) {
          const episodeData = buildEpisodeData(anime, episode, index)
          await tx.episode.upsert({
            where: {
              animeId_number: {
                animeId,
                number: episode.number,
              },
            },
            create: {
              animeId,
              ...episodeData,
            },
            update: episodeData,
          })
        }

        return {
          animeCreated: created ? 1 : 0,
          animeUpdated: created ? 0 : 1,
          episodesUpserted: anime.episodes.length,
        }
      },
      { maxWait: 10_000, timeout: 30_000 },
    )

    summary.animeCreated += itemSummary.animeCreated
    summary.animeUpdated += itemSummary.animeUpdated
    summary.episodesUpserted += itemSummary.episodesUpserted
  }

  return summary
}

async function main(): Promise<void> {
  process.env.DOTENV_CONFIG_QUIET ??= 'true'
  const serverRoot = typeof __dirname === 'string' ? path.resolve(__dirname, '..') : process.cwd()
  loadDotenv({ path: path.join(serverRoot, '.env'), quiet: true })

  // Import after dotenv so a missing cwd .env does not hide server/.env.
  const { env } = await import('../src/common/env')
  if (process.env.SEED_DEMO_MEMBER === 'true' && env.NODE_ENV === 'production') {
    throw new Error(
      'SEED_DEMO_MEMBER is a development-only option and cannot be used with NODE_ENV=production.',
    )
  }

  const seedFile = resolveSeedFile()
  const items = await loadSeedItems(seedFile)
  const prisma = new PrismaClient()

  try {
    const adminResult = await ensureAdmin(prisma, env)
    const demoMemberResult = await ensureDemoMember(prisma, env)
    const catalog = await seedCatalog(prisma, env, items, seedFile)

    console.info('Seed complete.')
    console.info(`  admin: ${adminResult}`)
    console.info(`  demo member: ${demoMemberResult}`)
    console.info(
      `  catalog: ${catalog.animeCreated} created, ${catalog.animeUpdated} updated, ` +
        `${catalog.episodesUpserted} episodes upserted`,
    )
    console.info(
      `  covers: ${catalog.coversCopied} copied, ${catalog.coversExisting} already present, ` +
        `${catalog.coversMissing} missing`,
    )
    console.info(`  media root: ${path.resolve(env.MEDIA_ROOT)}`)
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Seed failed: ${message}`)
  process.exitCode = 1
})
