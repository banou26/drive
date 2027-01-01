// A video gets a poster and seek previews of its own, stored as pictures, so the hosted player never decodes them
// itself: they draw under the built policy with no blob: image, and libav loads only once a video needs them.
import { readFileSync } from 'node:fs'

import { diskFile, expect, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'
import { thumbWidth, tile } from './photo-helpers'
import { allowPlayer, CLIP, dropThumbs, hostedWorkers, hoverSeekBar, imageSources, libavWorkers, play, PLAYER, previewPainted, seekFrames, seekOf } from './video-helpers'

const uploadClip = async (page: Parameters<typeof shell>[0]) => {
  await upload(page, [diskFile('clip.mkv', CLIP)])
  await expect(uploadRow(page, 'clip.mkv')).toContainText('Done', { timeout: 20_000 })
  await expect.poll(() => seekFrames(page, 'clip.mkv'), { timeout: 30_000 }).toBeGreaterThan(0)
}

test('an uploaded video gets a poster and stored previews, drawn on a canvas, and the player starts no generator', async ({ page, context }) => {
  await allowPlayer(context)
  const workers = libavWorkers(page)
  const widgetWorkers = hostedWorkers(page)
  await shell(page, '/photos')
  await uploadClip(page)
  expect(workers.count()).toBeGreaterThan(0)
  await expect.poll(workers.open, { timeout: 5_000 }).toBe(0)
  const clip = tile(page, 'clip.mkv')
  expect(await thumbWidth(page, 'clip.mkv')).toBeGreaterThan(0)
  await expect(clip.locator('svg.lucide-film')).toHaveCount(0)
  await expect(clip).toContainText('0:02')
  expect(await seekOf(page, 'clip.mkv')).toEqual({ every: 2_000, count: 1 })
  expect((await imageSources(page)).filter(src => /^(blob|data):/.test(src))).toEqual([])

  const beforeDrive = workers.count()
  const beforeWidget = widgetWorkers.count()
  const player = await play(page, clip, 'clip.mkv')
  await hoverSeekBar(page, player)
  await expect.poll(() => previewPainted(player), { timeout: 10_000 }).toBe(true)
  expect(await page.locator('img[src^="blob:"]').count()).toBe(0)
  expect(workers.count() - beforeDrive).toBe(0)
  expect(widgetWorkers.count() - beforeWidget).toBe(1)

  await shell(page, '/photos')
  expect(await thumbWidth(page, 'clip.mkv')).toBeGreaterThan(0)
  const again = await play(page, tile(page, 'clip.mkv'), 'clip.mkv')
  await hoverSeekBar(page, again)
  await expect.poll(() => previewPainted(again), { timeout: 10_000 }).toBe(true)
})

test('a recording without a keyframe index gets a poster, duration and timed previews', async ({ page, context }) => {
  await allowPlayer(context)
  // Five seconds of H.264 in MPEG-TS. Red for two seconds, green for two, blue for one.
  const recording = readFileSync(new URL('./media/recording.mpegts', import.meta.url))
  await shell(page, '/photos')
  await upload(page, [diskFile('recording.ts', recording)])
  await expect(uploadRow(page, 'recording.ts')).toContainText('Done')
  await expect.poll(() => seekOf(page, 'recording.ts'), { timeout: 30_000 }).toEqual({ every: 2_000, count: 3 })
  const clip = tile(page, 'recording.ts')
  await expect(clip).toContainText('0:05')
  expect(await thumbWidth(page, 'recording.ts')).toBeGreaterThan(0)
  const player = await play(page, clip, 'recording.ts')
  await hoverSeekBar(page, player)
  // The pointer stops at 70% (3.5 s). Reusing the first picture here would show red.
  const preview = player.locator('.progress-bar .thumbnail canvas')
  await expect.poll(() => preview.evaluate((canvas: HTMLCanvasElement) => {
    const pixel = canvas.getContext('2d')?.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
    return pixel?.[1] ?? 0
  }, null, { timeout: 2_000 }).catch(() => 0), { timeout: 10_000 }).toBeGreaterThan(100)
})

test('a video stored without pictures plays with previews off, then gets them from storage after a reload', async ({ page, context }) => {
  await allowPlayer(context)
  const workers = libavWorkers(page)
  const widgetWorkers = hostedWorkers(page)
  await shell(page, '/photos')
  await uploadClip(page)
  await dropThumbs(page, 'clip.mkv')
  await expect(tile(page, 'clip.mkv').locator('svg.lucide-film')).toBeVisible()

  const beforeDrive = workers.count()
  const beforeWidget = widgetWorkers.count()
  const player = await play(page, tile(page, 'clip.mkv'), 'clip.mkv')
  await hoverSeekBar(page, player)
  await expect(player.locator('.progress-bar .cursor-time')).toBeVisible()
  await expect(player.locator('.progress-bar .thumbnail').locator('canvas, img')).toHaveCount(0)
  expect(workers.count() - beforeDrive).toBe(0)
  expect(widgetWorkers.count() - beforeWidget).toBe(1)

  await shell(page, '/photos')
  await expect.poll(() => seekFrames(page, 'clip.mkv'), { timeout: 30_000 }).toBeGreaterThan(0)
  expect(await thumbWidth(page, 'clip.mkv')).toBeGreaterThan(0)
  const again = await play(page, tile(page, 'clip.mkv'), 'clip.mkv')
  await hoverSeekBar(page, again)
  await expect.poll(() => previewPainted(again), { timeout: 10_000 }).toBe(true)
})

test('opening Photos and uploading a picture loads nothing of the player or libav', async ({ page }) => {
  const requested: string[] = []
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (PLAYER.test(pathname)) requested.push(pathname)
  })
  await shell(page, '/photos')
  await upload(page, [diskFile('red.png', png(40, 30, [200, 0, 0]))])
  expect(await thumbWidth(page, 'red.png')).toBe(40)
  expect(requested).toEqual([])
})
