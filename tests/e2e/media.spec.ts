// The media route serves bytes inline in the app's own origin, so only this page's media elements and fetches get
// them, ranges reach far into large files, and a worker the browser stopped picks the token up again.
import type { Page } from '@playwright/test'

import { boot, diskFile, expect, fake, row, shell, test, upload, uploadRow, within } from './fixture'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
const WAV_HEAD = Buffer.from('RIFF\x00\x00\x00\x00WAVEfmt ', 'latin1')
const SIZE = 3 * 2 ** 30

type Answer = { status: number, headers: Record<string, string>, bytes: number[] }

/** Fetches `url` from the page, keeping at most 1 MiB of the body. */
const get = (page: Page, url: string, range?: string) =>
  within(page.evaluate(async ([target, asked]) => {
    const response = await fetch(target, asked ? { headers: { Range: asked } } : {})
    const reader = response.body?.getReader()
    const bytes: number[] = []
    for (let step = 0; reader && step < 10_000; step++) {
      const { done, value } = await reader.read()
      if (done) break
      for (const byte of value) bytes.push(byte)
      if (bytes.length > 1_048_576) {
        await reader.cancel()
        break
      }
    }
    return { status: response.status, headers: Object.fromEntries(response.headers), bytes }
  }, [url, range] as const), `fetch ${url}`) as Promise<Answer>

const synthetic = (offset: number) => (offset < WAV_HEAD.length ? WAV_HEAD[offset]! : offset % 251)

const COMMON = {
  'accept-ranges': 'bytes',
  'cache-control': 'no-store',
  'content-security-policy': 'default-src \'none\'; sandbox',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
}

test('an uploaded PNG is served inline to this page with its exact bytes and headers', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('dot.png', PNG)])
  await expect(uploadRow(page, 'dot.png')).toContainText('Done')
  const url = await fake(page, 'openMedia', 'dot.png')
  const answer = await get(page, url)
  expect(answer.status).toBe(200)
  expect(answer.headers).toEqual({ ...COMMON, 'content-type': 'image/png', 'content-length': String(PNG.length) })
  expect(Buffer.from(answer.bytes).equals(PNG)).toBe(true)
  const width = await within(page.evaluate(target => new Promise<number>((resolve, reject) => {
    const image = document.createElement('img')
    image.onload = () => resolve(image.naturalWidth)
    image.onerror = () => reject(new Error('The image did not load.'))
    image.src = target
    document.body.append(image)
  }), url), 'image load')
  expect(width).toBeGreaterThan(0)
})

test('a range far into a 3 GiB file is exact, also after the browser stopped the worker', async ({ browserName, page }) => {
  await shell(page)
  await fake(page, 'seedSynthetic', 'long.wav', SIZE, WAV_HEAD.toString('hex'), false)
  await shell(page)
  await expect(row(page, 'long.wav')).toBeVisible()
  const url = await fake(page, 'openMedia', 'long.wav')
  const check = async () => {
    const answer = await get(page, url, 'bytes=3000000000-3000000099')
    expect(answer.status).toBe(206)
    expect(answer.headers).toEqual({
      ...COMMON,
      'content-type': 'audio/wav',
      'content-length': '100',
      'content-range': `bytes 3000000000-3000000099/${SIZE}`,
    })
    expect(answer.bytes.findIndex((byte, index) => byte !== synthetic(3_000_000_000 + index))).toBe(-1)
    expect(answer.bytes).toHaveLength(100)
  }
  await check()
  test.skip(browserName !== 'chromium', 'only Chromium stops a worker on demand')

  await page.evaluate(() => {
    const counted = globalThis as unknown as { lostCount: number }
    counted.lostCount = 0
    navigator.serviceWorker.addEventListener('message', event => {
      if ((event.data as { type?: string } | null)?.type === 'lost') counted.lostCount++
    })
  })
  const cdp = await page.context().newCDPSession(page)
  const stopped = new Promise<void>(resolve => {
    cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => {
      if (versions.some(version => version.runningStatus === 'stopped')) resolve()
    })
  })
  await cdp.send('ServiceWorker.enable')
  await cdp.send('ServiceWorker.stopAllWorkers')
  await within(stopped, 'the worker stopping')
  await check()
  expect(await page.evaluate(() => (globalThis as unknown as { lostCount: number }).lostCount)).toBe(1)
})

test('the url answers 403 to a navigation and 404 to another page', async ({ page, problems }) => {
  await shell(page)
  await fake(page, 'seedSynthetic', 'tiny.png', 1_000, PNG.subarray(0, 16).toString('hex'))
  await shell(page)
  await expect(row(page, 'tiny.png')).toBeVisible()
  const url = await fake(page, 'openMedia', 'tiny.png')
  expect((await get(page, url)).status).toBe(200)

  const other = await page.context().newPage()
  await boot(other)
  const elsewhere = await get(other, url)
  expect(elsewhere.status).toBe(404)
  expect(elsewhere.bytes).toEqual([])
  await other.close()

  const navigation = page.waitForResponse(response => response.request().isNavigationRequest() && response.url().endsWith(url), { timeout: 15_000 })
  await page.goto(url, { timeout: 15_000 }).catch(() => null)
  expect((await navigation).status()).toBe(403)
  const expected = (line: string) => /^console: Failed to load resource: the server responded with a status of 40[34]/.test(line)
  problems.splice(0, problems.length, ...problems.filter(line => !expected(line)))
})

test('a reload with an installed worker still opens encrypted image bytes', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('preview.png', PNG)])
  await expect(uploadRow(page, 'preview.png')).toContainText('Done')
  await page.reload()
  await row(page, 'preview.png').dblclick()
  const viewer = page.getByRole('dialog', { name: 'preview.png' })
  const image = viewer.getByRole('img', { name: 'preview.png' })
  await expect(image).toBeVisible()
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  expect(await page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe('activated')
})
