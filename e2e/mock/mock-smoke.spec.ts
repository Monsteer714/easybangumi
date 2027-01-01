import { expect, test } from '@playwright/test'
import {
  ADMIN_USER,
  FIXTURE_ANIME_TITLE,
  FIXTURE_REVIEW_TITLE,
  FIXTURE_WISH_TITLE,
  GUEST_USER,
  installMockApi,
} from './mock-api'

test.describe('mock API browser smoke', () => {
  test('logs in through local mode admin/admin', async ({ page }) => {
    await installMockApi(page, { user: null })
    await page.goto('/login?from=%2Findex')
    await expect(page.getByPlaceholder('本地模式默认 admin')).toBeVisible()
    await page.getByLabel('用户名').fill('admin')
    await page.getByLabel('密码').fill('admin')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await page.waitForURL('**/index')
    await expect(page.getByRole('button', { name: /账号菜单：Admin/ })).toBeVisible()
  })

  test('catalog renders fixture anime and links into watch', async ({ page }) => {
    await installMockApi(page, { user: null })
    await page.goto('/index')
    const animeLink = page.getByRole('link', { name: `播放《${FIXTURE_ANIME_TITLE}》` })
    await expect(animeLink).toBeVisible()
    await expect(animeLink).toHaveAttribute('href', '/watch/frieren/1')
    await expect(page.getByRole('link', { name: `播放《${FIXTURE_WISH_TITLE}》` })).toBeVisible()
  })

  test('library renders server entries and switches tabs', async ({ page }) => {
    await installMockApi(page, { user: ADMIN_USER })
    await page.goto('/library')
    await expect(page.getByRole('heading', { name: '我的追番' })).toBeVisible()
    const list = page.locator('.library-list')
    await expect(list.getByText(FIXTURE_ANIME_TITLE)).toBeVisible()
    await expect(list.getByText(FIXTURE_WISH_TITLE)).toHaveCount(0)
    await page.getByRole('button', { name: /想看/ }).click()
    await expect(list.getByText(FIXTURE_WISH_TITLE)).toBeVisible()
    await expect(list.getByText(FIXTURE_ANIME_TITLE)).toHaveCount(0)
  })

  test('watch page mounts detail, episode list, and processing gate', async ({ page }) => {
    await installMockApi(page, { user: ADMIN_USER })
    await page.goto('/watch/frieren/1')
    await expect(page.getByRole('heading', { name: '冒险的结束' })).toBeVisible()
    await expect(page.getByText('这一集正在处理')).toBeVisible()
    await expect(page.getByText(/Worker 还在下载、识别或转码/)).toBeVisible()
    await expect(page.locator('.watch-eps').getByText('第二话')).toBeVisible()
  })

  test('rooms render host vs guest controls without socket sync', async ({ browser }) => {
    const hostContext = await browser.newContext()
    const guestContext = await browser.newContext()
    try {
      const hostPage = await hostContext.newPage()
      await installMockApi(hostPage, { user: ADMIN_USER })
      await hostPage.goto('/rooms/room-1')
      await expect(hostPage.getByRole('heading', { name: '冒险的结束' })).toBeVisible()
      await expect(hostPage.getByText('E2E 放映室 · 房主 Admin')).toBeVisible()
      await expect(
        hostPage.locator('.sync-metrics').getByText('基准', { exact: true }),
      ).toBeVisible()
      await expect(
        hostPage.locator('.room-member-list').getByText('房主', { exact: true }),
      ).toBeVisible()

      const guestPage = await guestContext.newPage()
      await installMockApi(guestPage, { user: GUEST_USER })
      await guestPage.goto('/rooms/room-1')
      await expect(guestPage.getByRole('heading', { name: '冒险的结束' })).toBeVisible()
      await expect(guestPage.getByText('E2E 放映室 · 房主 Admin')).toBeVisible()
      await expect(
        guestPage.locator('.sync-metrics').getByText('0 ms', { exact: true }),
      ).toBeVisible()
      const secondEpisode = guestPage.locator('button.watch-ep').filter({ hasText: '第二话' })
      await expect(secondEpisode).toBeVisible()
      await secondEpisode.click()
      await expect(guestPage.getByText('只有房主或联合主持可以切换集数')).toBeVisible()
    } finally {
      await hostContext.close()
      await guestContext.close()
    }
  })

  test('manage review binding posts the selected anime and episode', async ({ page }) => {
    await installMockApi(page, { user: ADMIN_USER })
    await page.goto('/manage')
    await expect(page.getByText('待审核 RSS 条目')).toBeVisible()
    await expect(page.getByText(FIXTURE_REVIEW_TITLE)).toBeVisible()
    await page
      .getByRole('combobox', { name: `为 ${FIXTURE_REVIEW_TITLE} 选择番剧` })
      .selectOption('anime-frieren')
    await page.getByRole('spinbutton', { name: `为 ${FIXTURE_REVIEW_TITLE} 填写集数` }).fill('3')
    const requestPromise = page.waitForRequest(
      (request) =>
        request.url().endsWith('/api/admin/rss/items/review-1/bind') && request.method() === 'POST',
    )
    await page.locator('.rss-review__item').getByRole('button', { name: '绑定' }).click()
    const request = await requestPromise
    expect(request.postDataJSON()).toEqual({
      animeId: 'anime-frieren',
      episodeNumber: 3,
      rememberOffset: false,
    })
    await expect(page.getByText('已绑定并加入下载队列')).toBeVisible()
    await expect(page.locator('.rss-review')).toHaveCount(0)
  })
})
