import { describe, expect, it } from 'vitest'
import {
  analyzeHlsAudio,
  buildHlsAudioRepairArgs,
  isPathInside,
  parseHlsRepairArgs,
} from './hls-audio'

describe('HLS audio normalization', () => {
  it('accepts uniform 48kHz stereo audio', () => {
    expect(
      analyzeHlsAudio({
        sampleRate: 48_000,
        channels: 2,
        packetPts: [0, 1920, 3840, 5760],
      }),
    ).toEqual({ needsRepair: false, reasons: [] })
  })

  it('flags 44.1kHz audio even when timestamps are uniform', () => {
    const result = analyzeHlsAudio({
      sampleRate: 44_100,
      channels: 2,
      packetPts: [0, 2089, 4179, 6268],
    })
    expect(result.needsRepair).toBe(true)
    expect(result.reasons).toEqual(['sample rate 44100Hz'])
  })

  it('flags irregular audio PTS steps even at 48kHz stereo', () => {
    const result = analyzeHlsAudio({
      sampleRate: 48_000,
      channels: 2,
      packetPts: [0, 1920, 3840, 5763],
    })
    expect(result.needsRepair).toBe(true)
    expect(result.reasons).toEqual(['1 irregular audio PTS step(s)'])
  })

  it('flags non-stereo audio', () => {
    const result = analyzeHlsAudio({
      sampleRate: 48_000,
      channels: 1,
      packetPts: [0, 1920],
    })
    expect(result.needsRepair).toBe(true)
    expect(result.reasons).toEqual(['1 channel(s)'])
  })

  it('skips video-only HLS without audio', () => {
    expect(analyzeHlsAudio({ sampleRate: null, channels: null, packetPts: [] })).toEqual({
      needsRepair: false,
      reasons: [],
    })
  })

  it('parses repair script options and rejects missing values', () => {
    expect(parseHlsRepairArgs(['--dry-run', '--limit', '2', '--episode', 'ep-1'])).toEqual({
      dryRun: true,
      limit: 2,
      episodeId: 'ep-1',
    })
    expect(parseHlsRepairArgs(['--limit=3', '--episode=ep-2'])).toEqual({
      dryRun: false,
      limit: 3,
      episodeId: 'ep-2',
    })
    expect(() => parseHlsRepairArgs(['--episode'])).toThrow('--episode requires a value')
    expect(() => parseHlsRepairArgs(['--episode', '--dry-run'])).toThrow(
      '--episode requires a value',
    )
    expect(() => parseHlsRepairArgs(['--episode='])).toThrow('--episode requires a value')
    expect(() => parseHlsRepairArgs(['--limit'])).toThrow('--limit requires a value')
    expect(() => parseHlsRepairArgs(['--limit=0'])).toThrow('--limit must be a positive integer')
  })

  it('checks path containment against the media root', () => {
    expect(isPathInside('/media', '/media/hls/a/master.m3u8')).toBe(true)
    expect(isPathInside('/media', '/media-other/a')).toBe(false)
    expect(isPathInside('/media', '/media/../secret')).toBe(false)
    expect(isPathInside('/media', '/media')).toBe(false)
  })

  it('builds a repair command that copies video and normalizes audio', () => {
    const args = buildHlsAudioRepairArgs(
      '/tmp/source/master.m3u8',
      '/tmp/out',
      '/tmp/out/master.m3u8',
    )
    expect(args[args.indexOf('-i') + 1]).toBe('/tmp/source/master.m3u8')
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy')
    expect(args[args.indexOf('-af') + 1]).toBe('aresample=48000,asetpts=N/SR/TB')
    expect(args[args.indexOf('-ar') + 1]).toBe('48000')
    expect(args[args.indexOf('-ac') + 1]).toBe('2')
    expect(args[args.indexOf('-hls_playlist_type') + 1]).toBe('vod')
  })
})
