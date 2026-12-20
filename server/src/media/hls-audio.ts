import { isAbsolute, join, relative, sep } from 'node:path'

export const HLS_AUDIO_SAMPLE_RATE = 48_000
export const HLS_AUDIO_CHANNELS = 2
export const HLS_AUDIO_BITRATE = '128k'
export const HLS_AUDIO_FILTER = 'aresample=48000,asetpts=N/SR/TB'
export const HLS_AUDIO_PTS_TOLERANCE_TICKS = 2

export interface HlsAudioAnalysisInput {
  sampleRate: number | null
  channels: number | null
  packetPts: number[]
}

export interface HlsAudioAnalysisResult {
  needsRepair: boolean
  reasons: string[]
}

export interface HlsRepairOptions {
  dryRun: boolean
  limit?: number
  episodeId?: string
}

export function parseHlsRepairArgs(args: string[]): HlsRepairOptions {
  const dryRun = args.includes('--dry-run')
  let limit: number | undefined
  let episodeId: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--limit') {
      const value = args[index + 1]
      if (value === undefined || value.startsWith('--')) {
        throw new Error('--limit requires a value')
      }
      limit = Number(value)
      index += 1
    } else if (arg?.startsWith('--limit=')) {
      limit = Number(arg.slice('--limit='.length))
    } else if (arg === '--episode') {
      const value = args[index + 1]
      if (value === undefined || value.startsWith('--') || value.length === 0) {
        throw new Error('--episode requires a value')
      }
      episodeId = value
      index += 1
    } else if (arg?.startsWith('--episode=')) {
      const value = arg.slice('--episode='.length)
      if (value.length === 0) throw new Error('--episode requires a value')
      episodeId = value
    }
  }
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new Error('--limit must be a positive integer')
  }
  return { dryRun, limit, episodeId }
}

export function isPathInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Detects HLS audio that can drift in native players: non-48k stereo tracks or
 * irregular MPEG-TS audio PTS (e.g. jitter inherited from the source stts).
 */
export function analyzeHlsAudio(input: HlsAudioAnalysisInput): HlsAudioAnalysisResult {
  const reasons: string[] = []
  if (input.sampleRate === null && input.channels === null && input.packetPts.length === 0) {
    return { needsRepair: false, reasons }
  }
  if (input.sampleRate !== HLS_AUDIO_SAMPLE_RATE) {
    reasons.push(`sample rate ${input.sampleRate ?? 'unknown'}Hz`)
  }
  if (input.channels !== HLS_AUDIO_CHANNELS) {
    reasons.push(`${input.channels ?? 'unknown'} channel(s)`)
  }

  if (input.packetPts.length > 1) {
    const sampleRate = input.sampleRate ?? HLS_AUDIO_SAMPLE_RATE
    const idealStep = (1024 * 90_000) / sampleRate
    let irregular = 0
    for (let index = 1; index < input.packetPts.length; index += 1) {
      const step = input.packetPts[index] - input.packetPts[index - 1]
      if (Math.abs(step - idealStep) > HLS_AUDIO_PTS_TOLERANCE_TICKS) {
        irregular += 1
      }
    }
    if (irregular > 0) {
      reasons.push(`${irregular} irregular audio PTS step(s)`)
    }
  }

  return { needsRepair: reasons.length > 0, reasons }
}

export function buildHlsAudioRepairArgs(
  sourcePath: string,
  outputDir: string,
  masterPath: string,
): string[] {
  return [
    '-y',
    '-i',
    sourcePath,
    '-c:v',
    'copy',
    '-af',
    HLS_AUDIO_FILTER,
    '-c:a',
    'aac',
    '-ar',
    String(HLS_AUDIO_SAMPLE_RATE),
    '-ac',
    String(HLS_AUDIO_CHANNELS),
    '-b:a',
    HLS_AUDIO_BITRATE,
    '-hls_time',
    '2',
    '-hls_playlist_type',
    'vod',
    '-hls_segment_filename',
    join(outputDir, 'segment_%05d.ts'),
    '-f',
    'hls',
    masterPath,
  ]
}
