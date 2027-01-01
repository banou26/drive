// Files handed to the installed app through window.launchQueue wait until the library is ready, then upload as picked files.
import type { Page } from '@playwright/test'

import { readFileSync } from 'node:fs'

import { boot, expect, fake, grid, row, shell, test, uploadRow } from './fixture'
import { png } from './make-media'
import { drawn, exifJpeg, tile } from './photo-helpers'

type SharedSpec = {
  name: string
  type: string
  bytes: number[]
  lastModified?: number
  fail?: string
}

type QueueHandle = {
  deliver: (items: SharedSpec[]) => void
  consumerCalls: () => number
}

const MP4 = readFileSync(new URL('./media/clip.mp4', import.meta.url))

const spec = (name: string, type: string, data: Uint8Array, lastModified?: number): SharedSpec => ({
  name,
  type,
  bytes: [...data],
  ...(lastModified !== undefined ? { lastModified } : {}),
})

const installQueue = (page: Page, initial: SharedSpec[][] = []) =>
  page.addInitScript(queued => {
    const makeHandle = (item: SharedSpec): FileSystemHandle => ({
      kind: 'file',
      name: item.name,
      async isSameEntry() {
        return false
      },
      async getFile() {
        if (item.fail) throw new Error(item.fail)
        return new File([new Uint8Array(item.bytes)], item.name, {
          type: item.type,
          lastModified: item.lastModified ?? 0,
        })
      },
    }) as unknown as FileSystemFileHandle

    let consumer: ((params: LaunchParams) => void) | null = null
    let calls = 0
    const pending: LaunchParams[] = queued.map(batch => ({ files: batch.map(makeHandle) }))

    const launchQueue: LaunchQueue = {
      setConsumer(next) {
        calls++
        consumer = next
        for (const item of pending.splice(0)) next(item)
      },
    }

    const control: QueueHandle = {
      deliver(items) {
        const params: LaunchParams = { files: items.map(makeHandle) }
        if (consumer) consumer(params)
        else pending.push(params)
      },
      consumerCalls: () => calls,
    }

    Object.defineProperty(window, 'launchQueue', { value: launchQueue, configurable: true })
    Object.assign(globalThis, { __testLaunch: control })
  }, initial)

const calls = (page: Page) => page.evaluate(() => (globalThis as unknown as { __testLaunch: QueueHandle }).__testLaunch.consumerCalls())

const deliver = (page: Page, items: SharedSpec[]) =>
  page.evaluate(batch => (globalThis as unknown as { __testLaunch: QueueHandle }).__testLaunch.deliver(batch), items)

const rail = (page: Page, label: string) =>
  page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).click()

test('sharing photos and video into Photos from /albums or /storage uploads them flat into Photos', async ({ page }) => {
  await installQueue(page)
  await shell(page, '/?site=photos')
  const jpeg = await exifJpeg(page)

  await rail(page, 'Albums')
  await expect(page).toHaveURL(/\/albums$/)
  await deliver(page, [
    spec('camera.jpg', 'image/jpeg', jpeg, Date.UTC(2026, 0, 2, 3, 4, 5)),
    spec('clip.mp4', 'video/mp4', MP4, Date.UTC(2026, 1, 3, 4, 5, 6)),
  ])
  await expect(page).toHaveURL(/\/photos$/)
  await expect(uploadRow(page, 'camera.jpg')).toContainText('Done', { timeout: 20_000 })
  await expect(uploadRow(page, 'clip.mp4')).toContainText('Done', { timeout: 20_000 })

  await rail(page, 'Storage')
  await expect(page).toHaveURL(/\/storage$/)
  await deliver(page, [spec('from-storage.png', 'image/png', png(32, 24, [40, 140, 220]), Date.UTC(2025, 4, 15, 12))])
  await expect(page).toHaveURL(/\/photos$/)
  await expect(uploadRow(page, 'from-storage.png')).toContainText('Done', { timeout: 20_000 })

  await expect(tile(page, 'camera.jpg')).toBeVisible()
  await expect(tile(page, 'clip.mp4')).toBeVisible()
  await expect(tile(page, 'from-storage.png')).toBeVisible()
  expect(await drawn(page)).toEqual([
    'Feb 3, 2026', 'clip.mp4',
    'May 15, 2025', 'from-storage.png',
    'Jul 14, 2021', 'camera.jpg',
  ])

  await rail(page, 'Files')
  await row(page, 'Photos').dblclick()
  for (const name of ['camera.jpg', 'clip.mp4', 'from-storage.png']) await expect(row(page, name)).toBeVisible()
  await expect(page.getByRole('row')).toHaveCount(4)
})

test('a cold start signed out holds launchQueue until sign-in finishes', async ({ page }) => {
  await shell(page, '/?site=photos')
  await fake(page, 'signOut')
  await installQueue(page, [[spec('after-signin.png', 'image/png', png(24, 24, [200, 40, 40]), Date.UTC(2026, 2, 10, 12))]])
  await boot(page, '/?site=photos')
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  expect(await calls(page)).toBe(0)

  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(uploadRow(page, 'after-signin.png')).toContainText('Done', { timeout: 20_000 })
  expect(await calls(page)).toBe(1)
  await expect(tile(page, 'after-signin.png')).toBeVisible()
})

test('a cold start with locked storage holds launchQueue until unlock finishes', async ({ page }) => {
  await shell(page, '/?site=photos')
  await fake(page, 'setLocked', true)
  await installQueue(page, [[spec('after-unlock.png', 'image/png', png(24, 24, [40, 200, 40]), Date.UTC(2026, 3, 12, 12))]])
  await boot(page, '/?site=photos')
  await expect(page.getByText('Your storage is locked.')).toBeVisible()
  expect(await calls(page)).toBe(0)

  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(uploadRow(page, 'after-unlock.png')).toContainText('Done', { timeout: 20_000 })
  expect(await calls(page)).toBe(1)
  await expect(tile(page, 'after-unlock.png')).toBeVisible()
})

test('an empty launch starts no upload and opens no transfers panel', async ({ page }) => {
  await installQueue(page, [[]])
  await shell(page, '/?site=photos')
  await expect.poll(() => calls(page)).toBe(1)
  await expect(page.getByRole('region', { name: 'Uploads' })).toHaveCount(0)
  await expect(page.getByText('No photos yet')).toBeVisible()
})

test('a live share uploads, and one unreadable handle does not drop the rest of the batch', async ({ page }) => {
  await installQueue(page)
  await shell(page, '/?site=photos')
  await deliver(page, [spec('live.png', 'image/png', png(24, 24, [120, 60, 200]), Date.UTC(2026, 4, 20, 12))])
  await expect(uploadRow(page, 'live.png')).toContainText('Done', { timeout: 20_000 })
  await expect(tile(page, 'live.png')).toBeVisible()

  await deliver(page, [
    spec('good-1.png', 'image/png', png(20, 20, [10, 120, 200]), Date.UTC(2026, 4, 21, 12)),
    { name: 'broken.png', type: 'image/png', bytes: [], fail: 'Could not read shared photo' },
    spec('good-2.png', 'image/png', png(20, 20, [200, 120, 10]), Date.UTC(2026, 4, 22, 12)),
  ])
  await expect(page.getByRole('alert')).toContainText('1 shared file could not be read.')
  await expect(uploadRow(page, 'good-1.png')).toContainText('Done', { timeout: 20_000 })
  await expect(uploadRow(page, 'good-2.png')).toContainText('Done', { timeout: 20_000 })
  await expect(tile(page, 'good-1.png')).toBeVisible()
  await expect(tile(page, 'good-2.png')).toBeVisible()
  await expect(grid(page)).toBeVisible()
})

test('a share link with an empty launch stays on the share page, and a real launch opens Photos in the same document', async ({ page }) => {
  const link = `/s/${crypto.randomUUID()}?site=photos#${'A'.repeat(43)}.${Buffer.from('gone.txt').toString('base64url')}`
  await installQueue(page, [[]])
  await page.goto(link, { timeout: 15_000 })
  await expect(page.getByText('This file is no longer available.')).toBeVisible()
  expect(page.url()).toContain('/s/')
  expect(await fake(page, 'filePaths')).toEqual([])

  await deliver(page, [spec('from-share.png', 'image/png', png(24, 24, [80, 160, 240]), Date.UTC(2026, 5, 1, 12))])
  await expect(page).toHaveURL(/\/photos$/, { timeout: 20_000 })
  await expect(uploadRow(page, 'from-share.png')).toContainText('Done', { timeout: 20_000 })
  await expect(tile(page, 'from-share.png')).toBeVisible()
})

test('sharing while on /privacy leaves /privacy and uploads the file', async ({ page }) => {
  await installQueue(page)
  await shell(page, '/?site=photos')
  await page.evaluate(() => {
    history.pushState(null, '', '/privacy')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await expect(page.getByRole('heading', { name: 'Privacy', level: 1 })).toBeVisible()
  await deliver(page, [spec('from-privacy.png', 'image/png', png(24, 24, [180, 90, 40]), Date.UTC(2026, 5, 2, 12))])
  await expect(page).toHaveURL(/\/photos$/)
  await expect(uploadRow(page, 'from-privacy.png')).toContainText('Done', { timeout: 20_000 })
  await expect(tile(page, 'from-privacy.png')).toBeVisible()
})

test('background run is asked at most once after a share arrives, and skipped when already running', async ({ page }) => {
  await page.addInitScript(() => {
    const startCalls: string[] = []
    Object.assign(window, {
      __bgCalls: startCalls,
      __background: {
        supported: () => true,
        running: async () => sessionStorage.getItem('__bgActive') === '1',
        start: async (reason: string) => {
          startCalls.push(reason)
          return 'denied'
        },
        stop: async () => {},
      },
    })
  })
  await installQueue(page)
  await shell(page, '/?site=photos')

  const expectedLabel = await page.evaluate(() =>
    typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
      && typeof FileSystemFileHandle === 'function'
      && 'move' in FileSystemFileHandle.prototype
      ? 'Sync and upload with this tab closed'
      : 'Keep uploading when this tab closes')

  await deliver(page, [spec('first.png', 'image/png', png(16, 16, [10, 20, 30]), Date.UTC(2026, 5, 3, 12))])
  await expect(uploadRow(page, 'first.png')).toContainText('Done', { timeout: 20_000 })
  await expect.poll(() => page.evaluate(() => (window as unknown as { __bgCalls: string[] }).__bgCalls)).toEqual([expectedLabel])

  await deliver(page, [spec('second.png', 'image/png', png(16, 16, [40, 50, 60]), Date.UTC(2026, 5, 4, 12))])
  await expect(uploadRow(page, 'second.png')).toContainText('Done', { timeout: 20_000 })
  expect(await page.evaluate(() => (window as unknown as { __bgCalls: string[] }).__bgCalls)).toEqual([expectedLabel])

  await page.evaluate(() => { sessionStorage.setItem('__bgActive', '1') })
  await boot(page, '/?site=photos')
  await deliver(page, [spec('third.png', 'image/png', png(16, 16, [70, 80, 90]), Date.UTC(2026, 5, 5, 12))])
  await expect(uploadRow(page, 'third.png')).toContainText('Done', { timeout: 20_000 })
  expect(await page.evaluate(() => (window as unknown as { __bgCalls: string[] }).__bgCalls)).toEqual([])
})

test('a PDF shared while Drive is on /photos lands in Drive root and opens /files', async ({ page }) => {
  await installQueue(page)
  await shell(page, '/?site=drive')
  await rail(page, 'Photos')
  await expect(page).toHaveURL(/\/photos$/)

  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n')
  await deliver(page, [spec('report.pdf', 'application/pdf', pdf, Date.UTC(2026, 5, 6, 12))])
  await expect(page).toHaveURL(/\/files$/)
  await expect(uploadRow(page, 'report.pdf')).toContainText('Done', { timeout: 20_000 })
  await expect(row(page, 'report.pdf')).toBeVisible()
  await expect(row(page, 'Photos')).toHaveCount(0)
})

test('sharing while a photo is open full screen closes the viewer and reveals the transfers panel', async ({ page }) => {
  await installQueue(page)
  await shell(page, '/?site=photos')
  await deliver(page, [spec('existing.png', 'image/png', png(24, 24, [90, 140, 210]), Date.UTC(2026, 5, 7, 12))])
  await expect(uploadRow(page, 'existing.png')).toContainText('Done', { timeout: 20_000 })
  await tile(page, 'existing.png').click()
  await expect(page).toHaveURL(/[?&]item=/)
  await expect(page.getByRole('dialog', { name: 'existing.png' })).toBeVisible()

  await deliver(page, [spec('arrived.png', 'image/png', png(24, 24, [210, 90, 140]), Date.UTC(2026, 5, 8, 12))])
  await expect(page).toHaveURL(/\/photos$/)
  await expect(page.getByRole('dialog', { name: 'existing.png' })).toHaveCount(0)
  await expect(uploadRow(page, 'arrived.png')).toContainText('Done', { timeout: 20_000 })
  await expect(uploadRow(page, 'arrived.png')).toBeVisible()
  await expect(tile(page, 'arrived.png')).toBeVisible()
})

test('raw, SVG, and PSD files shared into Photos show tiles in the timeline', async ({ page }) => {
  await installQueue(page)
  await shell(page, '/?site=photos')
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#4a90d9"/></svg>')
  const dng = new Uint8Array([0x49, 0x49, 0x2a, 0x00, 1, 2, 3, 4])
  const psd = new Uint8Array([0x38, 0x42, 0x50, 0x53, 0x00, 0x01])
  await deliver(page, [
    spec('raw.dng', 'image/x-adobe-dng', dng, Date.UTC(2026, 5, 9, 12)),
    spec('vector.svg', 'image/svg+xml', svg, Date.UTC(2026, 5, 10, 12)),
    spec('layered.psd', 'image/vnd.adobe.photoshop', psd, Date.UTC(2026, 5, 11, 12)),
  ])
  for (const name of ['raw.dng', 'vector.svg', 'layered.psd']) {
    await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
    await expect(tile(page, name)).toBeVisible()
  }
  await expect(tile(page, 'raw.dng').locator('svg.lucide-image')).toBeVisible()
  await expect(tile(page, 'raw.dng')).toContainText('DNG')
  await expect(tile(page, 'layered.psd').locator('svg.lucide-image')).toBeVisible()
  await expect(tile(page, 'layered.psd')).toContainText('PSD')
})
