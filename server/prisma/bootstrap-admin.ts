import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { config as loadDotenv } from 'dotenv'

async function main(): Promise<void> {
  process.env.DOTENV_CONFIG_QUIET ??= 'true'
  const serverRoot = typeof __dirname === 'string' ? path.resolve(__dirname, '..') : process.cwd()
  loadDotenv({ path: path.join(serverRoot, '.env'), quiet: true })

  // Import after dotenv so a missing cwd .env does not hide server/.env.
  const { env } = await import('../src/common/env')
  const { ensureAdmin } = await import('./admin')
  const prisma = new PrismaClient()

  try {
    const result = await ensureAdmin(prisma, env)
    console.info(`Admin bootstrap complete: ${result}`)
  } finally {
    await prisma.$disconnect()
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  console.error(`Admin bootstrap failed: ${message}`)
  process.exitCode = 1
})
