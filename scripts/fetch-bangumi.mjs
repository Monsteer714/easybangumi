/**
 * 从 Bangumi 拉取演示用番剧数据 + 封面。
 * 用法：NODE_USE_ENV_PROXY=1 node scripts/fetch-bangumi.mjs
 *
 * 说明：这是前端原型的种子数据脚本，不是生产刮削器。
 * 生产环境的刮削流程见 docs/ARCHITECTURE.md。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WEB = path.join(ROOT, 'web')
const COVERS = path.join(WEB, 'public', 'covers')
const OUT = path.join(WEB, 'src', 'data', 'bangumi.seed.json')
const UA = 'fanyu-dev/0.1 (https://github.com/example/fanyu)'

const PICKS = [
  {
    id: 568244,
    slug: 'kusuriya-s3',
    studio: 'OLM',
    accent: ['#d8a24a', '#7a2f45'],
    genres: ['悬疑', '宫廷', '推理'],
    note: '本季新番',
  },
  {
    id: 548156,
    slug: 'ao-no-hako-s2',
    studio: 'Telecom Animation Film',
    accent: ['#6cb8f6', '#f28fb1'],
    genres: ['运动', '恋爱', '校园'],
    note: '周更中',
  },
  {
    id: 513878,
    slug: 'edgerunners-2',
    studio: 'TRIGGER',
    accent: ['#f5d90a', '#00c8d7'],
    genres: ['科幻', '赛博朋克', '动作'],
    note: '全 10 话',
  },
  {
    id: 537738,
    slug: 'shikkoku',
    studio: 'J.C.Staff',
    accent: ['#b48cff', '#1b2350'],
    genres: ['超能力', '战斗', '外传'],
    note: '周更中',
  },
  {
    id: 551304,
    slug: 'watashi-shiawase',
    studio: 'Kinema Citrus',
    accent: ['#e8a0b4', '#6d4a63'],
    genres: ['恋爱', '奇幻', '和风'],
    note: '特别篇',
  },
  {
    id: 393010,
    slug: 'tantei-s2',
    studio: 'ENGI',
    accent: ['#4fd1c5', '#1f3b5c'],
    genres: ['悬疑', '推理', '轻改'],
    note: '周更中',
  },
  {
    id: 418229,
    slug: 'mahou-shoujo-restart',
    studio: 'Studio Kai',
    accent: ['#ff8ab3', '#6d3bd6'],
    genres: ['奇幻', '战斗', '群像'],
    note: '周更中',
  },
  {
    id: 400602,
    slug: 'frieren',
    studio: 'MADHOUSE',
    accent: ['#7fd7b5', '#274a3b'],
    genres: ['奇幻', '治愈', '公路片'],
    note: '全 28 话',
  },
  {
    id: 328609,
    slug: 'bocchi-the-rock',
    studio: 'CloverWorks',
    accent: ['#ff9ec7', '#4a3aff'],
    genres: ['音乐', '校园', '喜剧'],
    note: '全 12 话',
  },
  {
    id: 395378,
    slug: 'dungeon-meshi',
    studio: 'TRIGGER',
    accent: ['#f0b35f', '#3e6b3f'],
    genres: ['奇幻', '冒险', '美食'],
    note: '全 24 话',
  },
  {
    id: 386809,
    slug: 'oshi-no-ko',
    studio: '动画工房',
    accent: ['#ff5f7e', '#5b2a6e'],
    genres: ['偶像', '悬疑', '演艺'],
    note: '全 11 话',
  },
  {
    id: 443676,
    slug: 'natsume-s7',
    studio: '朱夏',
    accent: ['#f2c879', '#4d7a6a'],
    genres: ['治愈', '妖怪', '日常'],
    note: '全 12 话',
  },
  {
    id: 183878,
    slug: 'violet-evergarden',
    studio: '京都动画',
    accent: ['#b7a5ff', '#2b4b8f'],
    genres: ['治愈', '成长', '书信'],
    note: '全 13 话',
  },
  {
    id: 331752,
    slug: 'aot-final-s2',
    studio: 'MAPPA',
    accent: ['#e05545', '#2a1c1c'],
    genres: ['奇幻', '战争', '史诗'],
    note: '全 12 话',
  },
  {
    id: 321885,
    slug: 'chainsaw-man',
    studio: 'MAPPA',
    accent: ['#ff8a3d', '#8f1d22'],
    genres: ['动作', '黑暗', '恶魔'],
    note: '全 12 话',
  },
]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`${res.status} ${url}`)
      return await res.json()
    } catch (error) {
      if (i === tries - 1) throw error
      await sleep(1500 * (i + 1))
    }
  }
}

async function download(url, dest) {
  if (existsSync(dest)) return
  const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://bgm.tv/' } })
  if (!res.ok) throw new Error(`cover ${res.status} ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  await writeFile(dest, buf)
}

function seasonOf(date) {
  const m = Number(date?.slice(5, 7))
  if (!m) return ''
  if (m <= 3) return '冬'
  if (m <= 6) return '春'
  if (m <= 9) return '夏'
  return '秋'
}

function weekdayOf(subject) {
  const raw = subject.infobox?.find((x) => x.key === '放送星期')?.value
  const table = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7 }
  const hit = Object.entries(table).find(([k]) => String(raw ?? '').includes(k))
  return hit ? hit[1] : null
}

function sourceOf(subject) {
  const tags = (subject.tags ?? []).map((t) => t.name)
  if (tags.some((t) => t.includes('轻小说改'))) return '轻小说改'
  if (tags.some((t) => t.includes('漫画改') || t === '漫改')) return '漫画改'
  if (tags.some((t) => t.includes('游戏改'))) return '游戏改'
  if (tags.some((t) => t === '原创')) return '原创'
  return '其他'
}

function normalizeEpisode(ep) {
  return {
    number: Number(ep.ep) || Number(ep.sort),
    title: ep.name_cn || ep.name || `第 ${ep.ep ?? ep.sort} 话`,
    titleJa: ep.name || '',
    airDate: ep.airdate || null,
    duration: ep.duration_seconds || 1440,
  }
}

await mkdir(COVERS, { recursive: true })
const items = []

for (const pick of PICKS) {
  process.stdout.write(`· ${pick.slug} … `)
  const [subject, epJson] = await Promise.all([
    getJson(`https://api.bgm.tv/v0/subjects/${pick.id}`),
    getJson(`https://api.bgm.tv/v0/episodes?subject_id=${pick.id}&type=0&limit=100`),
  ])

  const eps = (epJson.data ?? [])
    .filter((e) => e.type === 0 && (Number(e.ep) > 0 || Number(e.sort) > 0))
    .map(normalizeEpisode)
    .sort((a, b) => a.number - b.number)

  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  const date = subject.date || ''
  const ageDays = date
    ? (Date.now() - new Date(`${date}T00:00:00+08:00`).getTime()) / 86_400_000
    : Number.POSITIVE_INFINITY
  const future = eps.filter((e) => e.airDate && e.airDate > today)
  const past = eps.filter((e) => e.airDate && e.airDate <= today)
  const aired = past.length || (future.length === 0 ? eps.length : 0)
  const declared = Number(subject.total_episodes) || 0
  const airing = future.length > 0 || (ageDays <= 150 && declared > eps.length)
  const total = airing ? Math.max(declared, eps.length) : eps.length || declared || 12
  const status = airing ? 'airing' : 'finished'

  // 若总集数比已抓到的多，用占位集补齐，详情页依然完整。
  const list = [...eps]
  for (let n = eps.length + 1; n <= total; n += 1) {
    list.push({ number: n, title: `第 ${n} 话`, titleJa: '', airDate: null, duration: 1440 })
  }
  const coverName = `${pick.slug}.jpg`
  if (subject.images?.large) {
    await download(subject.images.large, path.join(COVERS, coverName))
  }

  items.push({
    id: pick.id,
    slug: pick.slug,
    title: subject.name_cn || subject.name,
    titleJa: subject.name || '',
    titleRomaji:
      (subject.infobox?.find((x) => x.key === '别名')?.value ?? [])
        .map((v) => (typeof v === 'string' ? v : v.v))
        .find((v) => /^[A-Za-z]/.test(v)) || '',
    cover: `/covers/${coverName}`,
    synopsis: String(subject.summary ?? '')
      .replace(/\r\n/g, '\n')
      .trim(),
    date,
    year: Number(date.slice(0, 4)) || null,
    season: seasonOf(date),
    status,
    totalEpisodes: total,
    airedEpisodes: Math.min(aired, total),
    rating: subject.rating?.score || 0,
    rank: subject.rating?.rank || null,
    votes: subject.rating?.total || 0,
    popularity: (subject.collection?.doing || 0) + (subject.collection?.collect || 0),
    weekday: weekdayOf(subject),
    studio: pick.studio,
    source: sourceOf(subject),
    genres: pick.genres,
    note: pick.note,
    accent: pick.accent,
    duration: 24,
    episodes: list,
  })
  console.log(`${status === 'airing' ? '连载' : '完结'} ${aired}/${total}`)
  await sleep(900)
}

items.sort((a, b) => {
  const order = [
    'kusuriya-s3',
    'edgerunners-2',
    'frieren',
    'bocchi-the-rock',
    'ao-no-hako-s2',
    'dungeon-meshi',
  ]
  const ai = order.indexOf(a.slug)
  const bi = order.indexOf(b.slug)
  return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi)
})

await writeFile(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), items }, null, 2))
console.log(`\n✓ wrote ${items.length} titles → ${path.relative(ROOT, OUT)}`)
