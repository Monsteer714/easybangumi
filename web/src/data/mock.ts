import type {
  ChatMessage,
  DanmakuItem,
  DownloadTask,
  RoomParticipant,
  ScrapeCandidate,
  WatchRoom,
} from '../types'

export const ME: RoomParticipant = { name: '阿屿', color: '#ff7aa8' }
export const FRIENDS: RoomParticipant[] = [
  { name: '小满', color: '#f0b35f' },
  { name: 'Nagi', color: '#77d8c6' },
  { name: '茶泡饭', color: '#b79cff' },
  { name: '夜航星', color: '#6cb8f6' },
  { name: 'mio', color: '#ff9ec7' },
]

const now = Date.now()

export const initialRooms: WatchRoom[] = [
  {
    id: 'frieren-night',
    name: '芙莉莲 · 深夜补番会',
    animeSlug: 'frieren',
    episode: 12,
    host: FRIENDS[0]!,
    participants: [FRIENDS[0]!, FRIENDS[2]!, FRIENDS[4]!],
    code: 'FRL-2087',
    startedAt: now - 4 * 60_000,
    tag: '一起哭',
  },
  {
    id: 'kusuriya-premiere',
    name: '药屋 S3 · 第 10 话首映',
    animeSlug: 'kusuriya-s3',
    episode: 10,
    host: FRIENDS[3]!,
    participants: [FRIENDS[3]!, FRIENDS[1]!],
    code: 'APC-1210',
    startedAt: now - 2 * 60_000,
    tag: '首播同步',
  },
  {
    id: 'bocchi-party',
    name: '波奇酱的周末 live',
    animeSlug: 'bocchi-the-rock',
    episode: 8,
    host: FRIENDS[1]!,
    participants: [FRIENDS[1]!, FRIENDS[0]!, FRIENDS[2]!, FRIENDS[4]!],
    code: 'BTR-0808',
    startedAt: now - 6 * 60_000,
    tag: '边看边聊',
  },
]

export const initialChat: ChatMessage[] = [
  {
    id: 'c1',
    author: '小满',
    color: '#f0b35f',
    text: '这一集的分镜真的太稳了，准备好纸巾。',
    time: now - 3.5 * 60_000,
  },
  {
    id: 'c2',
    author: '茶泡饭',
    color: '#b79cff',
    text: '我带了热可可，谁要？☕️',
    time: now - 3 * 60_000,
  },
  {
    id: 'c3',
    author: 'Nagi',
    color: '#77d8c6',
    text: '进度对上了！我这边偏差 0.1s 左右',
    time: now - 2 * 60_000,
  },
  {
    id: 'c4',
    author: '夜航星',
    color: '#6cb8f6',
    text: '药屋那边今晚也更新，看完这集要不要换房间？',
    time: now - 90_000,
  },
  {
    id: 'c5',
    author: 'mio',
    color: '#ff9ec7',
    text: '先看完！别剧透，我还没补到最新。',
    time: now - 60_000,
  },
]

const danmakuTexts = [
  '这段作画也太强了吧',
  '前方高能',
  '第一次看，先留个脚印',
  '这个 BGM 一响我就知道要哭了',
  '名场面打卡',
  '救命，好可爱',
  '暂停一下，让我缓缓',
  '这里的分镜绝了',
  '有人注意到背景里的彩蛋吗',
  '每周的精神支柱',
  '已经开始期待下一话了',
  '这作画经费在燃烧',
  '错过直播，来补课了',
  '全员集合！',
  '弹幕护体',
  '这个眼神杀我',
  '呜呜呜我的眼泪',
  '太好看了吧',
  '这一刻值得反复看',
  '把「神作」打在公屏上',
  '同步看的感觉真好',
  '迟到了迟到了，刚下班',
  '谁在和我一起看',
  '这个转场好丝滑',
  '制作组加鸡腿',
  '温馨提示：记得呼吸',
  '这个细节伏笔埋得好深',
  '截图当壁纸了',
  '这段演出太高级了',
  '看完立刻来二刷',
]

export const mockDanmaku: DanmakuItem[] = danmakuTexts.map((text, index) => ({
  id: index + 1,
  time: 6 + index * 17 + (index % 4) * 3,
  text,
  lane: index % 7,
  color: ['#ffffff', '#ffffff', '#ffe3ef', '#d9fff9', '#fff0c9'][index % 5],
}))

export const mockComments = [
  {
    id: 'cm1',
    author: '夜航星',
    color: '#6cb8f6',
    time: '2 小时前',
    text: '整体的节奏控制得非常舒服，每个小事件最后都能落回人物关系上，这种叙事太耐看了。',
    likes: 24,
  },
  {
    id: 'cm2',
    author: 'mio',
    color: '#ff9ec7',
    time: '昨天',
    text: '主角之间的对手戏永远看不腻。这一话的配色也特别好看，截了好几张图当壁纸。',
    likes: 17,
  },
  {
    id: 'cm3',
    author: '茶泡饭',
    color: '#b79cff',
    time: '3 天前',
    text: '本来只是下饭随便看看，结果一口气补到最新。推理部分不糊弄人，人物也都很立体。',
    likes: 9,
  },
]

export const initialTasks: DownloadTask[] = [
  {
    id: 'task-1',
    title: '[ANi] 药屋少女的呢喃 第三季 - 10 [1080p]',
    animeSlug: 'kusuriya-s3',
    kind: 'rss',
    state: 'downloading',
    progress: 68,
    detail: 'Mikan Project · 周五自动订阅',
    size: '1.4 GB',
    speed: '12.4 MB/s',
    eta: '约 2 分钟',
  },
  {
    id: 'task-2',
    title: '[LoliHouse] 青之箱 S2 - 08 [WebRip 1080p]',
    animeSlug: 'ao-no-hako-s2',
    kind: 'magnet',
    state: 'transcoding',
    progress: 74,
    detail: '下载完成 · ffmpeg 正在生成 HLS',
    size: '842 MB',
  },
  {
    id: 'task-3',
    title: '葬送的芙莉莲 / Sousou no Frieren 全 28 话',
    animeSlug: 'frieren',
    kind: 'magnet',
    state: 'seeding',
    progress: 100,
    detail: '刮削完成 · 28 集已入库 · 做种中',
    size: '14.2 GB',
  },
]

export const scrapeCandidates: ScrapeCandidate[] = [
  {
    id: 'sc-1',
    animeSlug: 'mahou-shoujo-restart',
    fileName: '[SubGroup] Mahou Shoujo Ikusei Keikaku restart - 10 [1080p].mkv',
    confidence: 98,
    episode: 10,
    source: 'Bangumi · 标题 + 放送日匹配',
  },
  {
    id: 'sc-2',
    animeSlug: 'tantei-s2',
    fileName: 'Tantei wa Mou Shindeiru S2 - 09v2 [Baha].mp4',
    confidence: 94,
    episode: 9,
    source: 'AniList · 罗马音别名匹配',
  },
  {
    id: 'sc-3',
    animeSlug: 'shikkoku',
    fileName: '[VCB-Studio] Toaru Anbu no Item - 08 [Ma10p_1080p].mkv',
    confidence: 71,
    episode: 8,
    source: 'Bangumi · 需人工确认季度',
  },
]

export const rssFeeds = [
  {
    id: 'rss-1',
    name: 'Mikan Project · 本季追番',
    url: 'https://mikanani.me/RSS/MyBangumi?token=••••••',
    count: 7,
    lastSync: '3 分钟前',
    active: true,
  },
  {
    id: 'rss-2',
    name: 'Nyaa · 1080p 合辑',
    url: 'https://nyaa.si/?page=rss&q=1080p',
    count: 3,
    lastSync: '18 分钟前',
    active: true,
  },
  {
    id: 'rss-3',
    name: '字幕组 · ANi 官网',
    url: 'https://example.com/ani.rss',
    count: 0,
    lastSync: '昨天',
    active: false,
  },
]


