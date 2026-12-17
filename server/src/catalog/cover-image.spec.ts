import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { normalizeBannerJpeg, normalizeCoverJpeg } from './cover-image'

let scratch: string | null = null

afterEach(async () => {
  if (scratch) {
    await rm(scratch, { recursive: true, force: true })
    scratch = null
  }
})

async function createFakeFfmpeg(): Promise<{ ffmpegPath: string; argsPath: string }> {
  scratch = await mkdtemp(path.join(tmpdir(), 'easybangumi-cover-test-'))
  const argsPath = path.join(scratch, 'args.json')
  const ffmpegPath = path.join(scratch, 'fake-ffmpeg.mjs')
  await writeFile(
    ffmpegPath,
    `#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify(args))
writeFileSync(args[args.length - 1], 'converted-jpeg')
`,
  )
  await chmod(ffmpegPath, 0o755)
  return { ffmpegPath, argsPath }
}

describe('cover-image', () => {
  it('re-encodes the standard cover at 565x800 with crop', async () => {
    const { ffmpegPath, argsPath } = await createFakeFfmpeg()
    const output = await normalizeCoverJpeg(Buffer.from('source'), { ffmpegPath })

    expect(output.toString()).toBe('converted-jpeg')
    const args = JSON.parse(await readFile(argsPath, 'utf8')) as string[]
    expect(args.join(' ')).toContain('scale=565:800')
    expect(args.join(' ')).toContain('crop=565:800')
  })

  it('re-encodes the banner cover at native resolution without scaling or cropping', async () => {
    const { ffmpegPath, argsPath } = await createFakeFfmpeg()
    const output = await normalizeBannerJpeg(Buffer.from('source'), { ffmpegPath })

    expect(output.toString()).toBe('converted-jpeg')
    const args = JSON.parse(await readFile(argsPath, 'utf8')) as string[]
    expect(args.join(' ')).not.toContain('scale=')
    expect(args.join(' ')).not.toContain('crop=')
    expect(args).toEqual(expect.arrayContaining(['-frames:v', '1', '-q:v', '2']))
  })

  it('rejects empty input before spawning ffmpeg', async () => {
    await expect(normalizeBannerJpeg(Buffer.alloc(0))).rejects.toThrow('cover image is empty')
  })
})
