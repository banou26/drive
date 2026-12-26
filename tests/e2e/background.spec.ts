import type { BrowserContext, Page } from '@playwright/test'
import type { App } from '../../src/app/app'
import type { Platform } from '../../src/platform/port'

import { go } from '../e2e-storage/rig'
import { enableBackground, openBackground } from './background-helpers'
import { boot, diskFile, expect, fake, row, shell, test, upload, uploadRow } from './fixture'
import { connected, serviceState } from './site-helpers'
import { CLIP, seekFrames } from './video-helpers'

type Fake = { __background?: Platform['background'] }
type Running = {
  __driveApp: App
  __driveFake: { hold: (member: string) => () => void, held: (member: string) => number }
  release: () => void
}
const label = 'Keep uploading when this tab closes'

test('only the extension can frame the background page, and opening it does not open Drive', async ({ page, request }) => {
  const { fkn, keywords } = await (await request.get('/package.json')).json()
  expect(fkn.backgroundRun).toEqual({ page: '/background' })
  expect(keywords).toContain('fkn-type:app')
  const headers = (await request.get('/storage')).headers()
  expect(headers['x-frame-options']).toBe('DENY')
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
  const response = await page.goto('/background')
  expect(response?.headers()['x-frame-options']).toBeUndefined()
  expect(response?.headers()['content-security-policy']).toBe(headers['content-security-policy']?.replace(
    "frame-ancestors 'none'", 'frame-ancestors chrome-extension://ffeddppgmgpnjagcklkfefpdnaoefckf'))
  expect(await page.evaluate(() => '__driveApp' in window || '__driveFake' in window)).toBe(false)
  await boot(page, '/storage')
  await expect(page.getByRole('heading', { name: 'Storage', exact: true })).toBeVisible()
  await expect(page.getByRole('switch')).toHaveCount(0)
})

test('the Storage switch follows the extension, including a refusal, the extra approval and Stop', async ({ page }) => {
  await page.addInitScript(() => {
    let presses = 0
    const fake = window as Fake
    fake.__background = {
      supported: () => true,
      running: async () => localStorage.running === 'yes',
      start: async () => {
        if (!navigator.userActivation.isActive) return 'gesture-required'
        if (++presses === 1) return 'denied'
        if (presses > 2) localStorage.running = 'yes'
        return 'granted'
      },
      stop: async () => { localStorage.removeItem('running') },
    }
  })
  await boot(page, '/storage')
  const toggle = page.getByRole('switch', { name: label })
  await expect(toggle).toBeVisible()
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(page.getByRole('status').filter({ hasText: 'Background uploads were declined.' })).toBeVisible()
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(page.getByText('Allow hidden tabs in Firefox.')).toBeVisible()
  await expect(toggle).not.toBeChecked()
  await page.evaluate(() => {
    localStorage.running = 'yes'
    window.dispatchEvent(new Event('focus'))
  })
  await expect(toggle).toBeChecked()
  await expect(page.getByText('Allow hidden tabs in Firefox.')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  expect(await page.evaluate(() => localStorage.getItem('running'))).toBeNull()
  await toggle.click()
  await expect(toggle).toBeChecked()
  await page.evaluate(() => {
    localStorage.removeItem('running')
    window.dispatchEvent(new Event('focus'))
  })
  await expect(toggle).not.toBeChecked()
})

const start = async (context: BrowserContext, page: Page) => {
  await enableBackground(context)
  await shell(page)
  return openBackground(context)
}

const hold = (page: Page) => page.evaluate(() => {
  const test = window as unknown as Running
  test.release = test.__driveFake.hold('objects.put')
})
const held = (page: Page) => page.evaluate(() => (window as unknown as Running).__driveFake.held('objects.put'))
const release = (page: Page) => page.evaluate(() => (window as unknown as Running).release())
const busy = (page: Page) => page.evaluate(() => (window as unknown as Running).__driveApp.state().session?.busy())

test('closing the picker tab leaves the same upload running, and the saved file opens once', async ({ context, page }) => {
  const hidden = await start(context, page)
  await hold(hidden)
  await hold(page)
  await upload(page, [diskFile('plan.txt', 'Remember the train')])
  await expect.poll(() => held(hidden)).toBe(1)
  await expect(uploadRow(page, 'plan.txt')).toContainText('0%')
  expect(await held(page)).toBe(0)
  expect(await busy(page)).toBe(false)
  await page.close()
  await release(hidden)
  await expect.poll(() => busy(hidden)).toBe(false)
  expect(await fake(hidden, 'objectUrls')).toHaveLength(1)
  const again = await context.newPage()
  await shell(again)
  await expect(row(again, 'plan.txt')).toHaveCount(1)
  await row(again, 'plan.txt').dblclick()
  await expect(again.getByText('Remember the train')).toBeVisible()
})

test('a returning tab sees and cancels a background upload', async ({ context, page }) => {
  const hidden = await start(context, page)
  await hold(hidden)
  await upload(page, [diskFile('cancel.txt', 'early')])
  await expect.poll(() => held(hidden)).toBe(1)
  await page.close()
  const again = await context.newPage()
  await shell(again)
  await uploadRow(again, 'cancel.txt').getByRole('button', { name: 'Cancel cancel.txt' }).click()
  await expect(uploadRow(again, 'cancel.txt')).toContainText('Cancelled')
  await release(hidden)
  await expect.poll(() => held(hidden)).toBe(0)
  await expect.poll(() => fake(hidden, 'objectUrls')).toEqual([])
  expect(await busy(hidden)).toBe(false)
})

test('Stop during a transfer gives the selected file back to the open tab', async ({ context, page }) => {
  const hidden = await start(context, page)
  await hold(hidden)
  await upload(page, [diskFile('back.txt', 'send it here')])
  await expect.poll(() => held(hidden)).toBe(1)
  await hidden.close()
  await expect(uploadRow(page, 'back.txt')).toContainText('Done')
  await expect(row(page, 'back.txt')).toHaveCount(1)
  expect(await fake(page, 'objectUrls')).toHaveLength(1)
})

test('a tab opened later can finish the file after Stop without asking for it again', async ({ context, page }) => {
  const hidden = await start(context, page)
  await hold(hidden)
  await upload(page, [diskFile('return.txt', 'for later')])
  await expect.poll(() => held(hidden)).toBe(1)
  await page.close()
  const again = await context.newPage()
  await shell(again)
  await expect(uploadRow(again, 'return.txt')).toContainText('0%')
  await hidden.close()
  await expect(uploadRow(again, 'return.txt')).toContainText('Done')
  expect(await fake(again, 'objectUrls')).toHaveLength(1)
})

test('the background page takes over an earlier selection only when its tab closes', async ({ context, page }) => {
  await enableBackground(context)
  await shell(page)
  await hold(page)
  await upload(page, [diskFile('earlier.txt', 'selected before permission')])
  await expect.poll(() => held(page)).toBe(1)
  const hidden = await openBackground(context)
  await hold(hidden)
  await expect.poll(() => hidden.evaluate(async () => (await navigator.locks.query()).pending?.filter(lock => lock.name?.startsWith('drive:tab:')).length)).toBe(2)
  expect(await held(hidden)).toBe(0)
  await page.close()
  await expect.poll(() => held(hidden)).toBe(1)
  await release(hidden)
  await expect.poll(() => busy(hidden)).toBe(false)
  expect(await fake(hidden, 'objectUrls')).toHaveLength(1)
})

test('a file chosen again for an interrupted upload also survives closing the tab', async ({ context, page }) => {
  await enableBackground(context)
  await shell(page)
  const path = diskFile('restored.txt', 'chosen again')
  await hold(page)
  await upload(page, [path])
  await expect.poll(() => held(page)).toBe(1)
  await page.reload()
  const entry = uploadRow(page, 'restored.txt')
  await expect(entry).toContainText('Needs file')
  await hold(page)
  const hidden = await openBackground(context)
  await hold(hidden)
  const chooser = page.waitForEvent('filechooser')
  await entry.getByRole('button', { name: 'Choose file' }).click()
  await (await chooser).setFiles(path)
  await expect.poll(() => held(page)).toBe(1)
  await page.close()
  await expect.poll(() => held(hidden)).toBe(1)
  await release(hidden)
  await expect.poll(() => busy(hidden)).toBe(false)
  expect(await fake(hidden, 'objectUrls')).toHaveLength(1)
})

test('a queued background upload waits for storage and resumes after its tab has closed', async ({ context, page }) => {
  const hidden = await start(context, page)
  await fake(hidden, 'failNext', 'objects.put', 'unavailable')
  await fake(hidden, 'failNext', 'files.quota', 'unavailable')
  await upload(page, [diskFile('waiting.txt', 'network is back')])
  await expect(uploadRow(page, 'waiting.txt')).toContainText('Waiting')
  await expect(page.getByText(/Storage cannot be reached/)).toBeVisible()
  await page.close()
  await hidden.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => busy(hidden), { timeout: 20_000 }).toBe(false)
  expect(await fake(hidden, 'objectUrls')).toHaveLength(1)
  const again = await context.newPage()
  await shell(again)
  await expect(row(again, 'waiting.txt')).toHaveCount(1)
})

test('another account cannot see the background uploads or take them over', async ({ context, page }) => {
  const hidden = await start(context, page)
  await hold(hidden)
  await upload(page, [diskFile('mine.txt', 'only here')])
  await expect(uploadRow(page, 'mine.txt')).toContainText('0%')
  await fake(page, 'switchAccount', 'someone-else')
  await page.waitForFunction(() => (window as unknown as Running).__driveApp.state().session?.account.name === 'someone-else')
  await expect(page.getByRole('grid')).toBeVisible()
  await expect(uploadRow(page, 'mine.txt')).toHaveCount(0)
  await upload(page, [diskFile('new.txt', 'other library')])
  await expect(uploadRow(page, 'new.txt')).toContainText('Done')
  await expect(row(page, 'mine.txt')).toHaveCount(0)
  expect(await held(hidden)).toBe(1)
})

test('a selection that creates its own folder is stored in that folder', async ({ context, page }) => {
  const hidden = await start(context, page)
  await page.evaluate(async () => {
    const session = (window as unknown as Running).__driveApp.state().session!
    await session.uploads.add([{ file: new File(['first'], 'note.txt'), path: ['Travel', 'December'] }], null)
  })
  await expect(uploadRow(page, 'note.txt')).toContainText('Done')
  await expect(row(page, 'Travel')).toHaveCount(1)
  await expect(row(page, 'note.txt')).toHaveCount(0)
  await row(page, 'Travel').dblclick()
  await row(page, 'December').dblclick()
  await expect(row(page, 'note.txt')).toHaveCount(1)
  expect(await fake(hidden, 'objectUrls')).toHaveLength(1)
})

test('a storage reached through a sign-in page stays in the tab that can reach it', async ({ context, page }) => {
  const hidden = await start(context, page)
  await connected(page)
  await go(page, 'Files')
  await upload(page, [diskFile('service.txt', 'stored at the service')])
  await expect(uploadRow(page, 'service.txt')).toContainText('Done')
  expect((await serviceState(page)).files).toHaveLength(1)
  expect(await fake(hidden, 'objectUrls')).toEqual([])
  expect(hidden.frames()).toHaveLength(1)
})

test('a video picked before closing the tab still gets its preview pictures', async ({ context, page }) => {
  const hidden = await start(context, page)
  await hold(hidden)
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect.poll(() => held(hidden)).toBe(1)
  await page.close()
  await release(hidden)
  await expect.poll(() => seekFrames(hidden, 'clip.mkv'), { timeout: 20_000 }).toBeGreaterThan(0)
})

test('only one of two open tabs takes the upload back after Stop', async ({ context, page }) => {
  const hidden = await start(context, page)
  const other = await context.newPage()
  await shell(other)
  await Promise.all([hold(page), hold(hidden), hold(other)])
  await upload(page, [diskFile('one.txt', 'only once')])
  await expect.poll(() => held(hidden)).toBe(1)
  await expect(uploadRow(other, 'one.txt')).toContainText('0%')
  await hidden.close()
  const count = async () => [await held(page), await held(other)]
  await expect.poll(count).toContain(1)
  const [first, second] = await count()
  expect(first! + second!).toBe(1)
  await Promise.all([release(page), release(other)])
  await expect(row(page, 'one.txt')).toHaveCount(1)
  await expect(row(other, 'one.txt')).toHaveCount(1)
  const saved = (await fake(page, 'objectUrls')).length + (await fake(other, 'objectUrls')).length
  expect(saved).toBe(1)
})
