import { expect, test, type Page } from '@playwright/test'

const FIXTURE_SLUG = 'e2e-fixture-anime'

interface AdminTaskSummary {
  id: string
  title: string
  state: string
  animeId?: string | null
  error?: string | null
}

async function waitForReadyTask(page: Page, runId: string): Promise<AdminTaskSummary> {
  const marker = `E2E-${runId}`
  let lastStatus = 'not-created'
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await page.request.get('/api/admin/tasks?pageSize=100')
    if (!response.ok()) {
      lastStatus = `HTTP ${response.status()}`
      await page.waitForTimeout(1_000)
      continue
    }
    const payload = (await response.json()) as { items?: AdminTaskSummary[] }
    const task = payload.items?.find((item) => item.title.includes(marker))
    if (!task) {
      lastStatus = 'waiting-task'
      await page.waitForTimeout(1_000)
      continue
    }
    if (task.state === 'READY') return task
    if (task.state === 'FAILED' || task.state === 'NEEDS_REVIEW') {
      throw new Error(
        `Fixture task reached ${task.state}: ${task.error ?? 'no error message recorded'}`,
      )
    }
    lastStatus = `${task.state}${task.error ? ` (${task.error})` : ''}`
    await page.waitForTimeout(1_000)
  }
  throw new Error(`Fixture task did not become READY (last status: ${lastStatus})`)
}

test('admin RSS sync ingests a mocked release and plays the transcoded HLS episode', async ({
  page,
}, testInfo) => {
  const runId = `r${testInfo.retry + 1}-${Date.now()}`
  const rssUrl = `http://rss-fixture.test/feed.xml?run=${runId}`
  const feedName = `E2E Fixture Feed ${runId}`
  const mediaResponses: Array<{ url: string; status: number }> = []
  page.on('response', (response) => {
    if (response.url().includes('/media/hls/')) {
      mediaResponses.push({ url: response.url(), status: response.status() })
    }
  })

  await page.goto('/login?from=%2Fmanage')
  await expect(page.getByPlaceholder('本地模式默认 admin')).toBeVisible({ timeout: 15_000 })
  await page.getByLabel('用户名').fill('admin')
  await page.getByLabel('密码').fill('admin')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.waitForURL('**/manage')

  const addFeedButton = page.getByRole('button', { name: /添加订阅/ })
  await page.getByLabel('订阅名称').fill(feedName)
  await page.getByLabel('RSS 地址').fill(rssUrl)
  await expect(addFeedButton).toBeEnabled({ timeout: 30_000 })

  const createFeedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/admin/feeds') && response.request().method() === 'POST',
  )
  await addFeedButton.click()
  expect((await createFeedResponse).status()).toBe(201)
  await expect(page.getByText(feedName)).toBeVisible()

  const syncResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/admin/feeds/sync') && response.request().method() === 'POST',
  )
  await page.getByRole('button', { name: /从 RSS 同步/ }).click()
  expect((await syncResponsePromise).status()).toBe(202)

  const task = await waitForReadyTask(page, runId)
  expect(task.state).toBe('READY')

  const playbackResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes(`/api/playback/anime/${FIXTURE_SLUG}/episodes/1`) &&
      response.request().method() === 'GET',
  )
  await page.goto(`/watch/${FIXTURE_SLUG}/1`)
  const playbackResponse = await playbackResponsePromise
  expect(playbackResponse.status()).toBe(200)
  const playback = (await playbackResponse.json()) as {
    ready?: boolean
    hlsUrl?: string | null
  }
  expect(playback.ready).toBe(true)
  expect(playback.hlsUrl).toContain('/media/hls/')

  await expect(page.getByRole('heading', { name: 'Fixture Episode 1' })).toBeVisible({
    timeout: 30_000,
  })

  const video = page.locator('video.player__video')
  await expect(video).toBeVisible()
  let lastPlaybackState = 'not-started'
  const readVideoState = () =>
    video.evaluate((element) => {
      const media = element as HTMLVideoElement
      return {
        duration: media.duration,
        currentTime: media.currentTime,
        readyState: media.readyState,
        paused: media.paused,
        ended: media.ended,
        error: media.error ? `code ${media.error.code}: ${media.error.message}` : null,
      }
    })
  const waitForPlaybackAdvance = async (timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const state = await readVideoState()
      lastPlaybackState = JSON.stringify(state)
      if (state.error) throw new Error(`Video playback failed: ${state.error}`)
      if (state.duration > 0 && state.currentTime > 0.5) return true
      await page.waitForTimeout(200)
    }
    return false
  }

  // The watch page autoplays when policy allows. If the browser blocks
  // autoplay, click the video to start playback and require progress again.
  let advanced = await waitForPlaybackAdvance(15_000)
  if (!advanced) {
    const state = await readVideoState()
    if (state.paused && !state.ended) await video.click()
    advanced = await waitForPlaybackAdvance(30_000)
  }
  expect(advanced, `Playback did not advance: ${lastPlaybackState}`).toBe(true)
  const isSuccessfulMediaResponse = (status: number) => status === 200 || status === 206
  expect(
    mediaResponses.some(
      (entry) => entry.url.endsWith('.m3u8') && isSuccessfulMediaResponse(entry.status),
    ),
  ).toBe(true)
  expect(
    mediaResponses.some(
      (entry) => entry.url.endsWith('.ts') && isSuccessfulMediaResponse(entry.status),
    ),
  ).toBe(true)
})
