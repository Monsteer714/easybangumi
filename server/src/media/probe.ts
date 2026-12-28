import { spawn } from 'node:child_process'
import { env } from '../common/env'

export type ProbeStreamType = 'video' | 'audio' | 'subtitle' | 'attachment' | 'data' | 'unknown'

export interface ProbeStream {
  index: number
  type: ProbeStreamType
  codec: string | null
  profile: string | null
  pixelFormat: string | null
  width: number | null
  height: number | null
  bitrateKbps: number | null
  attachedPic: boolean
  language?: string | null
  title?: string | null
  default?: boolean
  forced?: boolean
  packetCount?: number | null
}

export interface MediaProbe {
  formatName: string
  durationSec: number | null
  bitrateKbps: number | null
  sizeBytes: bigint | null
  streams: ProbeStream[]
}

export interface ProbeOptions {
  ffprobePath?: string
  timeoutMs?: number
  countPackets?: boolean
}

const DEFAULT_PROBE_TIMEOUT_MS = 30_000
const STDERR_LIMIT = 8_192

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function asKbps(value: unknown): number | null {
  const bitsPerSecond = asNumber(value)
  if (bitsPerSecond === null || bitsPerSecond <= 0) return null
  return Math.round(bitsPerSecond / 1_000)
}

function asBigInt(value: unknown): bigint | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  try {
    return BigInt(value)
  } catch {
    return null
  }
}

function parseStream(value: unknown): ProbeStream | null {
  if (!isRecord(value)) return null
  const codecType = asString(value.codec_type)
  const type: ProbeStreamType =
    codecType === 'video' ||
    codecType === 'audio' ||
    codecType === 'subtitle' ||
    codecType === 'attachment' ||
    codecType === 'data'
      ? codecType
      : 'unknown'
  const disposition = isRecord(value.disposition) ? value.disposition : null
  const tags = isRecord(value.tags) ? value.tags : null
  const attachedPic =
    disposition?.attached_pic === 1 ||
    disposition?.attached_pic === '1' ||
    disposition?.attached_pic === true
  const isDefault =
    disposition?.default === 1 || disposition?.default === '1' || disposition?.default === true
  const isForced =
    disposition?.forced === 1 || disposition?.forced === '1' || disposition?.forced === true
  const packetCount = asNumber(value.nb_read_packets)

  return {
    index: asNumber(value.index) ?? -1,
    type,
    codec: asString(value.codec_name)?.toLowerCase() ?? null,
    profile: asString(value.profile),
    pixelFormat: asString(value.pix_fmt)?.toLowerCase() ?? null,
    width: asNumber(value.width),
    height: asNumber(value.height),
    bitrateKbps: asKbps(value.bit_rate),
    attachedPic,
    language: asString(tags?.language)?.toLowerCase() ?? null,
    title: asString(tags?.title),
    default: isDefault,
    forced: isForced,
    ...(packetCount !== null ? { packetCount } : {}),
  }
}

export function parseProbeJson(raw: string): MediaProbe {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('ffprobe returned invalid JSON')
  }
  if (!isRecord(parsed)) throw new Error('ffprobe returned unexpected JSON')

  const format = isRecord(parsed.format) ? parsed.format : {}
  const rawStreams = Array.isArray(parsed.streams) ? parsed.streams : []
  const streams = rawStreams
    .map(parseStream)
    .filter((stream): stream is ProbeStream => stream !== null)

  return {
    formatName: asString(format.format_name) ?? '',
    durationSec: asNumber(format.duration),
    bitrateKbps: asKbps(format.bit_rate),
    sizeBytes: asBigInt(format.size),
    streams,
  }
}

export function probeMedia(filePath: string, options: ProbeOptions = {}): Promise<MediaProbe> {
  const command = options.ffprobePath ?? env.FFPROBE_PATH
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const args = [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    ...(options.countPackets ? ['-count_packets'] : []),
    filePath,
  ]

  return new Promise<MediaProbe>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (error?: Error, result?: MediaProbe): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else if (result) resolve(result)
    }

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // The process may already have exited.
      }
      finish(new Error(`ffprobe timed out after ${Math.round(timeoutMs / 1_000)}s`))
    }, timeoutMs)

    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_LIMIT)
    })
    child.on('error', (error) => {
      finish(error)
    })
    child.on('close', (code) => {
      if (settled) return
      if (code !== 0) {
        const detail = stderr.trim()
        finish(
          new Error(`ffprobe exited with code ${code ?? 'null'}${detail ? `: ${detail}` : ''}`),
        )
        return
      }
      try {
        finish(undefined, parseProbeJson(stdout))
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
    })
  })
}
