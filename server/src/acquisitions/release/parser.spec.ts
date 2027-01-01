import { describe, expect, it } from 'vitest'
import { parseRelease } from './parser'
import type { ParsedRelease } from './types'

function parse(raw: string, fallbackTitle?: string): ParsedRelease {
  const parsed = parseRelease(raw, fallbackTitle)
  if (!parsed) throw new Error(`Expected a parsed release for: ${raw}`)
  return parsed
}

describe('parseRelease', () => {
  it('parses the star-delimited Chinese/Latin fansub format', () => {
    const parsed = parse(
      '六四位元字幕组★与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru★09★1920x1080★AVC AAC MP4★繁体中文',
    )

    expect(parsed).toMatchObject({
      titleZh: '与暗黑召唤师秘密恋爱中',
      titleEn: 'Dark Summoner to Dekiteiru',
      titleJa: null,
      group: '六四位元字幕组',
      season: null,
      seasonRaw: null,
      episode: 9,
      episodeEnd: null,
      mediaType: 'episode',
      releaseKind: 'single',
      resolution: '1080p',
      subtitle: 'CHT',
      codecs: ['AVC'],
      audio: ['AAC'],
      container: 'MP4',
      year: null,
    })
  })

  it('parses SxxExx season and episode markers', () => {
    const parsed = parse('Sousou no Frieren S01E12 1080p.mkv')

    expect(parsed).toMatchObject({
      titleEn: 'Sousou no Frieren',
      season: 1,
      seasonRaw: 'S01',
      episode: 12,
      resolution: '1080p',
      container: 'MKV',
      mediaType: 'episode',
    })
  })

  it('parses Season N Episode M and Season N - episode forms', () => {
    expect(parse('Sousou no Frieren Season 2 Episode 5 [1080p]')).toMatchObject({
      titleEn: 'Sousou no Frieren',
      season: 2,
      seasonRaw: 'Season 2',
      episode: 5,
    })
    expect(parse('Sousou no Frieren Season 2 - 01 [1080p]')).toMatchObject({
      titleEn: 'Sousou no Frieren',
      season: 2,
      episode: 1,
    })
  })

  it('parses Chinese episode markers', () => {
    expect(parse('葬送的芙莉莲 第01话 1080p.mkv')).toMatchObject({
      titleZh: '葬送的芙莉莲',
      episode: 1,
      mediaType: 'episode',
    })
    expect(parse('[Group] Title 第03話 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 3,
    })
  })

  it('parses EP tokens', () => {
    expect(parse('[Group] Title EP05 720p')).toMatchObject({
      titleEn: 'Title',
      episode: 5,
      resolution: '720p',
    })
    expect(parse('[Group] Title Episode 7 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 7,
    })
    expect(parse('[Group] Title - 06.mkv')).toMatchObject({
      titleEn: 'Title',
      episode: 6,
      container: 'MKV',
    })
  })

  it('keeps decimal episodes as a single number', () => {
    const parsed = parse('[Group] Title - 12.5 [1080p]')

    expect(parsed).toMatchObject({
      titleEn: 'Title',
      episode: 12.5,
      episodeEnd: null,
      releaseKind: 'single',
    })
  })

  it('parses ranges and marks them before trailing-number rules', () => {
    expect(parse('[Group] Title 01-12 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 1,
      episodeEnd: 12,
      releaseKind: 'range',
      mediaType: 'episode',
    })
    expect(parse('[Group] Title EP01~EP02 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 1,
      episodeEnd: 2,
      releaseKind: 'range',
    })
  })

  it('parses a full-episode marker as a range', () => {
    expect(parse('[Group] Title 全12话 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 1,
      episodeEnd: 12,
      releaseKind: 'range',
      mediaType: 'episode',
    })
  })

  it('marks Complete/Batch releases without inventing an episode', () => {
    const parsed = parse('[Group] Title Complete Batch [1080p]')

    expect(parsed).toMatchObject({
      titleEn: 'Title',
      episode: null,
      episodeEnd: null,
      releaseKind: 'batch',
      mediaType: 'unknown',
    })
    expect(parse('[Group] Title 01-12 Complete Batch [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 1,
      episodeEnd: 12,
      releaseKind: 'batch',
    })
  })

  it('parses movie markers without treating title words as markers', () => {
    expect(parse('[Group] 剧场版 咒术迴战 0 [1080p]')).toMatchObject({
      titleZh: '咒术迴战 0',
      group: 'Group',
      episode: null,
      mediaType: 'movie',
      releaseKind: 'single',
    })
    expect(parse('[Group] The Movie Star Next Door - 03 [1080p]')).toMatchObject({
      titleEn: 'The Movie Star Next Door',
      episode: 3,
      mediaType: 'episode',
    })
  })

  it('parses OVA, OAD and SP releases', () => {
    expect(parse('[Group] Title OVA01 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 1,
      mediaType: 'ova',
    })
    expect(parse('[Group] Title OAD02 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 2,
      mediaType: 'oad',
    })
    expect(parse('[Group] Title SP03 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 3,
      mediaType: 'special',
    })
    expect(parse('[Group] Title 特别篇 2 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 2,
      mediaType: 'special',
    })
  })

  it('parses PV, NCOP and NCED markers', () => {
    expect(parse('[Group] Title PV2 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: null,
      mediaType: 'pv',
    })
    expect(parse('[Group] Title NCOP [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: null,
      mediaType: 'opening',
    })
    expect(parse('[Group] Title NCED [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: null,
      mediaType: 'ending',
    })
  })

  it('normalizes resolution dimensions and never consumes them as a year', () => {
    for (const raw of [
      '[Group] Title 1920x1080',
      '[Group] Title 1920 x 1080',
      '[Group] Title 1920×1080',
      '[Group] Title 1920 X 1080p',
    ]) {
      expect(parse(raw)).toMatchObject({
        titleEn: 'Title',
        resolution: '1080p',
        year: null,
      })
    }
  })

  it('parses Chinese season markers and keeps seasonRaw', () => {
    const parsed = parse('Title 第2季 第03话 1080p')

    expect(parsed).toMatchObject({
      titleEn: 'Title',
      season: 2,
      seasonRaw: '第2季',
      episode: 3,
      mediaType: 'episode',
    })
  })

  it('parses Chinese numeral seasons and season-cour notes', () => {
    expect(parse('Title 第三季 第03话 1080p')).toMatchObject({
      titleEn: 'Title',
      season: 3,
      seasonRaw: '第三季',
      episode: 3,
      mediaType: 'episode',
    })
    expect(parse('Title 第十二季 第03话 1080p')).toMatchObject({
      titleEn: 'Title',
      season: 12,
      seasonRaw: '第十二季',
      episode: 3,
    })
    expect(parse('Title 第二十季 第03话 1080p')).toMatchObject({
      titleEn: 'Title',
      season: 20,
      seasonRaw: '第二十季',
      episode: 3,
    })
    expect(parse('[Group] Title （第三季后半2027年4月） [1080p]')).toMatchObject({
      titleEn: 'Title',
      season: 3,
      seasonRaw: '第三季',
      year: null,
      tags: ['2027年4月'],
    })
    expect(parse('[2027年4月][Group] Title [1080p]')).toMatchObject({
      group: 'Group',
      titleEn: 'Title',
      year: null,
      tags: ['2027年4月'],
    })
  })

  it('parses dash episodes before trailing tags and alias braces', () => {
    const tv11 = parse(
      "[TV版&完全无修版] 与暗黑召唤师秘密恋爱中 - 11 [简／繁] (1080p H.264 AAC SRTx2) {ダークサモナーとデキている | I'm Dating a Dark Summoner | 黑暗召唤师在地下恋爱中}",
    )
    expect(tv11).toMatchObject({
      titleEn: "I'm Dating a Dark Summoner",
      titleZh: '与暗黑召唤师秘密恋爱中 黑暗召唤师在地下恋爱中',
      titleJa: 'ダークサモナーとデキている',
      group: null,
      episode: 11,
      episodeEnd: null,
      mediaType: 'episode',
      releaseKind: 'single',
      resolution: '1080p',
      subtitle: '简繁',
    })

    const complete12 = parse(
      "[完全无修版] 与暗黑召唤师秘密恋爱中 - 12 END [简／繁] (1080p H.264 AAC2.0+DDP2.0 PGSx2) {ダークサモナーとデキている | I'm Dating a Dark Summoner | 黑暗召唤师在地下恋爱中}",
    )
    expect(complete12).toMatchObject({
      titleEn: "I'm Dating a Dark Summoner",
      titleZh: '与暗黑召唤师秘密恋爱中 黑暗召唤师在地下恋爱中',
      titleJa: 'ダークサモナーとデキている',
      group: null,
      episode: 12,
      episodeEnd: null,
      mediaType: 'episode',
      releaseKind: 'single',
      resolution: '1080p',
      subtitle: '简繁',
      audio: ['AAC', 'DDP2.0'],
    })

    expect(
      parse(
        "[TV版&完全无修版] 与暗黑召唤师秘密恋爱中 - 12 END [简／繁] (1080p H.264 AAC SRTx2) {ダークサモナーとデキている | I'm Dating a Dark Summoner | 黑暗召唤师在地下恋爱中}",
      ),
    ).toMatchObject({
      episode: 12,
      mediaType: 'episode',
      subtitle: '简繁',
    })
  })

  it('parses a dash episode before a trailing episode title and protects years', () => {
    expect(parse('[Group] Title - 01 - Episode Name [1080p]')).toMatchObject({
      episode: 1,
      episodeEnd: null,
      mediaType: 'episode',
      resolution: '1080p',
    })
    expect(parse('[Group] Title - 2023 [1080p]')).toMatchObject({
      episode: null,
      mediaType: 'unknown',
      year: 2023,
    })
    expect(parse('[Group] 86 - 01 [简／繁] [1080p]')).toMatchObject({
      titleEn: '86',
      episode: 1,
      subtitle: '简繁',
    })
  })

  it('does not let dash episodes mask media markers or technical tags', () => {
    expect(parse('[Group] Title OVA - 01 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 1,
      mediaType: 'ova',
    })
    expect(parse('[Group] Title SP - 01 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 1,
      mediaType: 'special',
    })
    expect(parse('[Group] Title NCOP - 01 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: null,
      mediaType: 'opening',
    })
    expect(parse('[Group] Title 特别篇 - 2 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 2,
      mediaType: 'special',
    })
    expect(parse('[Group] Title - 8 bit [1080p]')).toMatchObject({ episode: null })
    expect(parse('[Group] Title [简/繁字幕] [1080p]')).toMatchObject({
      titleEn: 'Title',
      subtitle: '简繁',
    })
  })

  it('parses compound episode brackets such as [12(60)]', () => {
    expect(parse('[Group] Title [02(57)] [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 2,
      episodeEnd: null,
      releaseKind: 'single',
      mediaType: 'episode',
    })
    expect(parse('[12(60)] Title [1080p]')).toMatchObject({
      group: null,
      titleEn: 'Title',
      episode: 12,
      episodeEnd: null,
      mediaType: 'episode',
    })
  })

  it('splits a mixed-script bare slash without a following space', () => {
    expect(parse('[Group] 中文/Kusuriya no Hitorigoto - 05 [1080p]')).toMatchObject({
      titleZh: '中文',
      titleEn: 'Kusuriya no Hitorigoto',
      titleJa: null,
      episode: 5,
    })
    expect(parse('[Group] 86/English Title - 05 [1080p]')).toMatchObject({
      titleEn: '86/English Title',
      titleZh: null,
      episode: 5,
    })
  })

  it('does not split same-script slashes because of CJK elsewhere in the title', () => {
    expect(parse('[Group] Fate/Zero 中文标题 - 05 [1080p]')).toMatchObject({
      titleEn: 'Fate/Zero',
      titleZh: '中文标题',
      episode: 5,
    })
    expect(parse('[Group] Fate/Zero命运之夜 - 05 [1080p]')).toMatchObject({
      titleZh: 'Fate/Zero命运之夜',
      titleEn: null,
      episode: 5,
    })
    expect(parse('[Group] 中文/English/薬屋のひとりごと - 05 [1080p]')).toMatchObject({
      titleZh: '中文',
      titleEn: 'English',
      titleJa: '薬屋のひとりごと',
      episode: 5,
    })
  })

  it('parses a mixed-script bare-slash alias title with a season note', () => {
    const parsed = parse(
      '【豌豆字幕组】[药屋少女的呢喃（药师少女的独语）/ Kusuriya no Hitorigoto S3][12(60)][简体][1080P][MP4] （第三季后半2027年4月）',
    )

    expect(parsed).toMatchObject({
      titleEn: 'Kusuriya no Hitorigoto',
      titleZh: '药屋少女的呢喃 药师少女的独语',
      titleJa: null,
      group: '豌豆字幕组',
      season: 3,
      episode: 12,
      episodeEnd: null,
      episodeTitle: null,
      mediaType: 'episode',
      releaseKind: 'single',
      resolution: '1080p',
      subtitle: '简体',
      container: 'MP4',
      year: null,
      tags: ['2027年4月'],
    })
  })

  it('keeps bare-slash titles intact', () => {
    expect(parse('[Group] Fate/Zero - 01 [1080p]')).toMatchObject({
      titleEn: 'Fate/Zero',
      episode: 1,
    })
    expect(parse('[Group] Ranma 1/2 - 05 [1080p]')).toMatchObject({
      titleEn: 'Ranma 1/2',
      episode: 5,
      episodeEnd: null,
      releaseKind: 'single',
    })
  })

  it('keeps numeric titles as titles instead of episodes', () => {
    expect(parse('86')).toMatchObject({
      titleEn: '86',
      episode: null,
      mediaType: 'unknown',
      releaseKind: 'single',
    })
    expect(parse('22/7')).toMatchObject({
      titleEn: '22/7',
      episode: null,
      mediaType: 'unknown',
    })
  })

  it('does not treat Movie-Fan as a movie marker', () => {
    const parsed = parse('[Movie-Fan] Anime - 01 [1080p]')

    expect(parsed).toMatchObject({
      group: 'Movie-Fan',
      titleEn: 'Anime',
      episode: 1,
      mediaType: 'episode',
      releaseKind: 'single',
    })
  })

  it('does not treat metadata segments as groups', () => {
    expect(parse('[1080p] Title')).toMatchObject({ group: null, titleEn: 'Title' })
    expect(parse('[S02E05] Title')).toMatchObject({ group: null, titleEn: 'Title' })
    expect(parse('[2023] Title')).toMatchObject({ group: null, titleEn: 'Title' })
    expect(parse('[01-12] Title')).toMatchObject({ group: null, titleEn: 'Title' })
    expect(parse('[Movie] Title')).toMatchObject({
      group: null,
      titleEn: 'Title',
      mediaType: 'movie',
    })
  })

  it('returns a title-only release with unknown media type', () => {
    const parsed = parse('Sousou no Frieren')

    expect(parsed).toMatchObject({
      titleEn: 'Sousou no Frieren',
      episode: null,
      mediaType: 'unknown',
      releaseKind: 'single',
      resolution: null,
      year: null,
    })
  })

  it('returns null for releases that contain only technical tags', () => {
    expect(parseRelease('[1080p][ABCD1234].mkv')).toBeNull()
    expect(parseRelease('1080p')).toBeNull()
    expect(parseRelease('   ')).toBeNull()
    expect(parseRelease('')).toBeNull()
  })

  it('uses fallbackTitle only when no title can be rebuilt', () => {
    const parsed = parse('[1080p][ABCD1234].mkv', 'Fallback Title')

    expect(parsed).toMatchObject({
      titleEn: 'Fallback Title',
      episode: null,
      mediaType: 'unknown',
    })
  })

  it('splits explicit mixed-language separators', () => {
    const parsed = parse('[Group] 中文标题 / English Title - 05 [1080p]')

    expect(parsed).toMatchObject({
      titleZh: '中文标题',
      titleEn: 'English Title',
      episode: 5,
    })
  })

  it('keeps numeric prefixes inside the title', () => {
    expect(parse('29 岁单身中坚冒险家 - 07 [1080p]')).toMatchObject({
      titleZh: '29 岁单身中坚冒险家',
      episode: 7,
    })
  })

  it('splits a mixed-script title on an explicit underscore fragment', () => {
    const parsed = parse('【悠哈璃羽字幕社】[青之芦苇_Ao Ashi][1][x264 1080p][CHS]')

    expect(parsed).toMatchObject({
      titleZh: '青之芦苇',
      titleEn: 'Ao Ashi',
      titleJa: null,
      group: '悠哈璃羽字幕社',
      episode: 1,
      resolution: '1080p',
      subtitle: 'CHS',
      codecs: ['x264'],
    })
  })

  it('extracts CJK subtitle-only bracket chunks', () => {
    for (const subtitle of ['繁日双语', '简日双语']) {
      const parsed = parse(
        `[SweetSub][冰之城墙][Koori no Jouheki][24][WebRip][1080P][AVC 8bit][${subtitle}]`,
      )

      expect(parsed, subtitle).toMatchObject({
        titleZh: '冰之城墙',
        titleEn: 'Koori no Jouheki',
        titleJa: null,
        group: 'SweetSub',
        episode: 24,
        resolution: '1080p',
        source: 'WEBRip',
        subtitle,
        codecs: ['AVC', '8bit'],
      })
    }
  })

  it('does not treat a first-bracket CJK subtitle as the group', () => {
    const parsed = parse('[繁日双语][SweetSub][冰之城墙][24][WebRip][1080P][AVC 8bit]')

    expect(parsed).toMatchObject({
      titleZh: '冰之城墙',
      group: 'SweetSub',
      episode: 24,
      subtitle: '繁日双语',
    })
  })

  it('does not treat edition labels as fansub groups', () => {
    expect(parse('[TV版&完全无修版] Title - 01 [1080p]')).toMatchObject({
      group: null,
      titleEn: 'Title',
      episode: 1,
    })
    expect(parse('[完全无修版] Title - 01 [1080p]')).toMatchObject({
      group: null,
      titleEn: 'Title',
      episode: 1,
    })
    expect(parse('[TV版] Title - 01 [1080p]')).toMatchObject({
      group: null,
      titleEn: 'Title',
      episode: 1,
    })
    expect(parse('[TV版&完全无修版][SubGroup] Title - 01 [1080p]')).toMatchObject({
      group: 'SubGroup',
      titleEn: 'Title',
      episode: 1,
    })
  })

  it('strips seasonal anime prefixes and preview edition labels from titles', () => {
    const simple = parse('【动漫国字幕组】★07月新番[来自深渊][01][720P][简体][MP4]')
    expect(simple).toMatchObject({
      titleZh: '来自深渊',
      titleEn: null,
      titleJa: null,
      group: '动漫国字幕组',
      episode: 1,
      mediaType: 'episode',
      resolution: '720p',
      subtitle: '简体',
      container: 'MP4',
      tags: ['07月新番'],
    })

    const preview = parse('【动漫国字幕组】★07月新番[来自深渊][01][先行版][720P][繁体][MP4]')
    expect(preview).toMatchObject({
      titleZh: '来自深渊',
      group: '动漫国字幕组',
      episode: 1,
      subtitle: '繁体',
      tags: ['07月新番'],
    })

    expect(parse('[Group] ★04月新番★ [Title] - 02 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 2,
      tags: ['04月新番'],
    })
    expect(parse('[07月新番][Group] Title - 03 [1080p]')).toMatchObject({
      group: 'Group',
      titleEn: 'Title',
      episode: 3,
      tags: ['07月新番'],
    })
    expect(parse('[Group] 新番 Title - 04 [1080p]')).toMatchObject({
      titleEn: 'Title',
      episode: 4,
      tags: ['新番'],
    })
    expect(parse('[Group] 新番组 - 05 [1080p]')).toMatchObject({
      titleZh: '新番组',
      episode: 5,
      tags: [],
    })
  })

  it('keeps underscored Latin names as one title fragment', () => {
    const parsed = parse('[Group][冰之城墙 Koori_no_Jouheki][24][1080p]')

    expect(parsed).toMatchObject({
      titleZh: '冰之城墙',
      titleEn: 'Koori no Jouheki',
      episode: 24,
    })
  })

  it('extracts an episode title from an episode bracket', () => {
    expect(parse('[组][标题][04_集标题][1080p][CHS]')).toMatchObject({
      group: '组',
      titleZh: '标题',
      episode: 4,
      episodeTitle: '集标题',
      resolution: '1080p',
      subtitle: 'CHS',
    })
  })

  it('accepts four-digit episode numbers for long-running series', () => {
    expect(parse('[Group] One Piece - 1001 [1080p]')).toMatchObject({
      titleEn: 'One Piece',
      episode: 1001,
      mediaType: 'episode',
      releaseKind: 'single',
    })
  })

  it('is deterministic for the same input', () => {
    const raw =
      '六四位元字幕组★与暗黑召唤师秘密恋爱中 Dark Summoner to Dekiteiru★09★1920x1080★AVC AAC MP4★繁体中文'

    expect(parseRelease(raw)).toStrictEqual(parseRelease(raw))
  })
})
