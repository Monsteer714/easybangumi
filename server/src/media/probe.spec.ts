import { EventEmitter } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseProbeJson, probeMedia } from './probe'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

const spawnMock = vi.mocked(spawn)

interface FakeChildOptions {
  stdout?: string
  stderr?: string
  code?: number | null
  error?: Error
  autoClose?: boolean
}

type FakeChild = EventEmitter & {
  stdout: EventEmitter & { setEncoding: (encoding: string) => void }
  stderr: EventEmitter & { setEncoding: (encoding: string) => void }
  kill: ReturnType<typeof vi.fn>
}

function createFakeChild(options: FakeChildOptions = {}): FakeChild {
  const child = new EventEmitter() as unknown as FakeChild
  child.stdout = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  child.stderr = Object.assign(new EventEmitter(), { setEncoding: vi.fn() })
  child.kill = vi.fn(() => true)
  if (options.autoClose !== false) {
    process.nextTick(() => {
      if (options.error) {
        child.emit('error', options.error)
        return
      }
      if (options.stdout) child.stdout.emit('data', options.stdout)
      if (options.stderr) child.stderr.emit('data', options.stderr)
      child.emit('close', options.code ?? 0)
    })
  }
  return child
}

const probeJson = JSON.stringify({
  format: {
    format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
    duration: '1440.5',
    bit_rate: '8000000',
    size: '123456',
  },
  streams: [
    {
      index: 0,
      codec_name: 'h264',
      codec_type: 'video',
      profile: 'High',
      pix_fmt: 'yuv420p',
      width: 1920,
      height: 1080,
      bit_rate: '7800000',
      disposition: { attached_pic: 0 },
    },
    {
      index: 1,
      codec_name: 'aac',
      codec_type: 'audio',
      bit_rate: '128000',
    },
  ],
})

describe('probeMedia', () => {
  beforeEach(() => {
    spawnMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('parses ffprobe JSON output without invoking the real binary', async () => {
    spawnMock.mockReturnValue(createFakeChild({ stdout: probeJson }) as unknown as ChildProcess)

    const probe = await probeMedia('/media/episode.mp4', { ffprobePath: 'ffprobe-test' })

    expect(spawnMock).toHaveBeenCalledWith(
      'ffprobe-test',
      expect.arrayContaining(['-print_format', 'json', '/media/episode.mp4']),
      expect.anything(),
    )
    expect(probe.formatName).toBe('mov,mp4,m4a,3gp,3g2,mj2')
    expect(probe.durationSec).toBe(1440.5)
    expect(probe.bitrateKbps).toBe(8_000)
    expect(probe.sizeBytes).toBe(123_456n)
    expect(probe.streams).toHaveLength(2)
    expect(probe.streams[0]).toMatchObject({
      type: 'video',
      codec: 'h264',
      pixelFormat: 'yuv420p',
      width: 1920,
      height: 1080,
      attachedPic: false,
    })
    expect(probe.streams[1]).toMatchObject({ type: 'audio', codec: 'aac' })
  })

  it('surfaces ffprobe failures with stderr detail', async () => {
    spawnMock.mockReturnValue(
      createFakeChild({
        code: 1,
        stderr: 'Invalid data found when processing input',
      }) as unknown as ChildProcess,
    )

    await expect(probeMedia('/media/bad.mp4')).rejects.toThrow(
      /ffprobe exited with code 1: Invalid data found/,
    )
  })

  it('kills ffprobe and rejects when it times out', async () => {
    const child = createFakeChild({ autoClose: false })
    spawnMock.mockReturnValue(child as unknown as ChildProcess)
    vi.useFakeTimers()

    const expectation = expect(probeMedia('/media/slow.mp4', { timeoutMs: 1_000 })).rejects.toThrow(
      /ffprobe timed out after 1s/,
    )
    await vi.advanceTimersByTimeAsync(1_000)
    await expectation

    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })
})

describe('parseProbeJson', () => {
  it('rejects invalid output', () => {
    expect(() => parseProbeJson('not json')).toThrow('ffprobe returned invalid JSON')
    expect(() => parseProbeJson('[]')).toThrow('ffprobe returned unexpected JSON')
  })

  it('requests packet counts and reads nb_read_packets when countPackets is enabled', async () => {
    spawnMock.mockReturnValue(
      createFakeChild({
        stdout: JSON.stringify({
          format: { format_name: 'sup' },
          streams: [
            {
              index: 0,
              codec_type: 'subtitle',
              codec_name: 'hdmv_pgs_subtitle',
              nb_read_packets: '1416',
            },
          ],
        }),
      }) as unknown as ChildProcess,
    )

    const probe = await probeMedia('/media/episode.sup', {
      ffprobePath: 'ffprobe-test',
      countPackets: true,
    })

    expect(spawnMock).toHaveBeenCalledWith(
      'ffprobe-test',
      expect.arrayContaining(['-count_packets', '/media/episode.sup']),
      expect.anything(),
    )
    expect(probe.streams[0]).toMatchObject({
      type: 'subtitle',
      codec: 'hdmv_pgs_subtitle',
      packetCount: 1416,
    })
  })

  it('tolerates missing format and stream fields', () => {
    const probe = parseProbeJson('{}')
    expect(probe.formatName).toBe('')
    expect(probe.durationSec).toBeNull()
    expect(probe.bitrateKbps).toBeNull()
    expect(probe.sizeBytes).toBeNull()
    expect(probe.streams).toEqual([])
  })

  it('reads subtitle language, title, and dispositions', () => {
    const probe = parseProbeJson(
      JSON.stringify({
        format: { format_name: 'matroska,webm' },
        streams: [
          {
            index: 2,
            codec_type: 'subtitle',
            codec_name: 'ass',
            tags: { language: 'zh-Hans', title: '简体' },
            disposition: { default: 1, forced: 0 },
          },
        ],
      }),
    )

    expect(probe.streams[0]).toMatchObject({
      type: 'subtitle',
      codec: 'ass',
      language: 'zh-hans',
      title: '简体',
      default: true,
      forced: false,
    })
  })
})
