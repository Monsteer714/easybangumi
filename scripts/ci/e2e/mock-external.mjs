import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

const QB_PORT = Number(process.env.MOCK_QB_PORT ?? 8080)
const PROXY_PORT = Number(process.env.MOCK_PROXY_PORT ?? 9080)
const FIXTURE_FILE_NAME = 'fixture.mp4'
const FIXTURE_SIZE = 100_134

function buildRssXml(requestUrl) {
  let run = 'fixture'
  try {
    const parsed = new URL(requestUrl ?? '/', 'http://mock-external')
    const candidate = parsed.searchParams.get('run') ?? ''
    if (/^[A-Za-z0-9_-]{1,64}$/.test(candidate)) run = candidate
  } catch {
    // Fall back to the stable fixture run id.
  }
  const infohash = createHash('sha1').update(`easybangumi-e2e:${run}`).digest('hex')
  const title = `[E2E-${run}] E2E Fixture Anime - 01 [1080p]`
  const magnet = `magnet:?xt=urn:btih:${infohash}&dn=E2E.Fixture.Anime.01.mp4`
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>EasyBangumi E2E Fixture</title>
    <link>http://rss-fixture.test/</link>
    <description>Hermetic feed for mocked ingestion-to-playback E2E</description>
    <item>
      <title>${title}</title>
      <guid isPermaLink="false">e2e-fixture-${run}</guid>
      <link>http://rss-fixture.test/item/${run}</link>
      <pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>
      <enclosure url="${magnet.replaceAll('&', '&amp;')}" length="${FIXTURE_SIZE}" type="application/x-bittorrent" />
    </item>
  </channel>
</rss>
`
}

const torrents = new Map()

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

function sendText(response, status, body, headers = {}) {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  })
  response.end(body)
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []
    request.on('data', (chunk) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function normalizedHash(value) {
  // Match the complete v2 (64 hex) or v1 (40 hex) infohash; only the magnet
  // source used by the committed RSS fixture is modeled (no multipart uploads).
  const match = /urn:btih:((?:[0-9a-f]{64}|[0-9a-f]{40}))(?![0-9a-f])/i.exec(value ?? '')
  if (match) return match[1].toLowerCase()
  return createHash('sha1')
    .update(String(value ?? ''))
    .digest('hex')
}

function sessionCookie(request) {
  const cookie = request.headers.cookie ?? ''
  return cookie
    .split(';')
    .map((part) => part.trim())
    .includes('SID=e2e-session')
}

function upsertTorrent(input) {
  const hash = normalizedHash(input.url)
  const now = Math.floor(Date.now() / 1000)
  const existing = torrents.get(hash)
  if (existing) return existing
  const torrent = {
    hash,
    name: FIXTURE_FILE_NAME,
    state: 'uploading',
    category: input.category || 'easybangumi',
    save_path: '/downloads',
    content_path: `/downloads/${FIXTURE_FILE_NAME}`,
    progress: 1,
    size: FIXTURE_SIZE,
    downloaded: FIXTURE_SIZE,
    uploaded: 0,
    dlspeed: 0,
    upspeed: 0,
    eta: 0,
    ratio: 0,
    num_seeds: 1,
    num_leechs: 0,
    num_complete: 1,
    num_incomplete: 0,
    added_on: now,
    completion_on: now,
    tags: input.tags || '',
  }
  torrents.set(hash, torrent)
  return torrent
}

const qbServer = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'mock-external'}`)
  const pathname = url.pathname

  if (pathname === '/health') {
    sendJson(response, 200, { status: 'ok' })
    return
  }

  if (pathname === '/api/v2/auth/login' && request.method === 'POST') {
    await readBody(request)
    sendText(response, 200, 'Ok.', { 'set-cookie': 'SID=e2e-session; Path=/; HttpOnly' })
    return
  }

  if (!sessionCookie(request)) {
    sendText(response, 403, 'Forbidden')
    return
  }

  if (pathname === '/api/v2/torrents/add' && request.method === 'POST') {
    const raw = await readBody(request)
    const params = new URLSearchParams(raw)
    const torrentUrl = params.get('urls') ?? ''
    if (!torrentUrl) {
      sendText(response, 400, 'Missing torrent source')
      return
    }
    upsertTorrent({
      url: torrentUrl,
      category: params.get('category') ?? '',
      tags: params.get('tags') ?? '',
    })
    sendText(response, 200, 'Ok.')
    return
  }

  if (pathname === '/api/v2/torrents/info' && request.method === 'GET') {
    const category = url.searchParams.get('category')
    const hashes = url.searchParams.get('hashes')?.split('|').filter(Boolean)
    const list = [...torrents.values()].filter((torrent) => {
      if (category && torrent.category !== category) return false
      if (hashes && !hashes.includes(torrent.hash)) return false
      return true
    })
    sendJson(response, 200, list)
    return
  }

  if (pathname === '/api/v2/torrents/files' && request.method === 'GET') {
    const hash = (url.searchParams.get('hash') ?? '').toLowerCase()
    if (!torrents.has(hash)) {
      sendJson(response, 200, [])
      return
    }
    sendJson(response, 200, [
      {
        name: FIXTURE_FILE_NAME,
        size: FIXTURE_SIZE,
        progress: 1,
        priority: 1,
        is_seed: true,
        piece_range: [0, 1],
        availability: 1,
      },
    ])
    return
  }

  if (
    request.method === 'POST' &&
    [
      '/api/v2/torrents/stop',
      '/api/v2/torrents/start',
      '/api/v2/torrents/pause',
      '/api/v2/torrents/resume',
      '/api/v2/torrents/delete',
    ].includes(pathname)
  ) {
    await readBody(request)
    sendText(response, 200, 'Ok.')
    return
  }

  sendText(response, 404, 'Not found')
})

const proxyServer = createServer((request, response) => {
  if (request.url === '/health' || request.url === 'http://mock-external:9080/health') {
    sendJson(response, 200, { status: 'ok' })
    return
  }
  if ((request.url ?? '').includes('/feed.xml')) {
    const body = buildRssXml(request.url)
    console.log(`mock-external: serving RSS for ${request.url}`)
    sendText(response, 200, body, { 'content-type': 'application/rss+xml; charset=utf-8' })
    return
  }
  console.log(`mock-external: unexpected proxy request ${request.method} ${request.url}`)
  sendText(response, 404, 'Not found')
})

qbServer.listen(QB_PORT, '0.0.0.0', () => {
  console.log(`mock-external: qBittorrent WebAPI on ${QB_PORT}`)
})
proxyServer.listen(PROXY_PORT, '0.0.0.0', () => {
  console.log(`mock-external: RSS HTTP proxy on ${PROXY_PORT}`)
})

function shutdown() {
  qbServer.close()
  proxyServer.close()
  process.exit(0)
}

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
