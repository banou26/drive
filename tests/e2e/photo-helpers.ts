import type { Page } from '@playwright/test'
import type { SeedPhotos } from '../fake/browser'

import { asciiTag, rationalTag, tiff } from '../media/bytes'
import { diskFile, expect, fake, shell, upload, uploadRow, within } from './fixture'
import { png } from './make-media'

export const photos = (page: Page) => page.getByRole('grid', { name: 'Photos' })

export const tile = (page: Page, name: string) => page.getByRole('gridcell', { name, exact: true })

export const dayHeader = (page: Page, label: string) => page.getByRole('rowheader').filter({ hasText: label })

/** Seeds the library, then loads `path` over it. */
export const seeded = async (page: Page, count: number, options: SeedPhotos, path = '/photos') => {
  await shell(page, path)
  await fake(page, 'seedPhotos', count, options)
  await shell(page, path)
}

/** `count` days back from `newest`, newest first. */
export const daysFrom = (newest: string, count: number): string[] =>
  Array.from({ length: count }, (_, index) => new Date(Date.parse(`${newest}T00:00:00Z`) - index * 86_400_000).toISOString().slice(0, 10))

/** The heights of the loaded thumbnails in the grid, and the sources of every one drawn. */
export const thumbnails = (page: Page) =>
  within(page.locator('[role="gridcell"] img').evaluateAll(images =>
    (images as HTMLImageElement[]).map(image => ({ src: image.getAttribute('src') ?? '', width: image.naturalWidth }))), 'thumbnails')

/** The day headers and tiles in the order drawn. */
export const drawn = (page: Page) =>
  within(page.locator('[role="rowheader"], [role="gridcell"]').evaluateAll(elements =>
    elements.map(element => element.getAttribute('aria-label') ?? element.textContent ?? '')), 'drawn order')

/** What a phone writes in a photo's EXIF: its make and model, the local time and offset it was taken at, and where (N, E). */
export type Exif = { camera: [string, string], taken: string, offset: string, place?: [number, number] }

const dms = (value: number): Array<[number, number]> => {
  const degrees = Math.floor(value)
  const minutes = Math.floor((value - degrees) * 60)
  return [[degrees, 1], [minutes, 1], [Math.round(((value - degrees) * 60 - minutes) * 6_000), 100]]
}

/** `jpeg` with an APP1 EXIF block right after its start marker, as a phone writes it. */
export const withExif = (jpeg: Buffer, { camera, taken, offset, place }: Exif) => {
  const block = tiff(false, {
    root: [asciiTag(0x010f, camera[0]), asciiTag(0x0110, camera[1])],
    exif: [asciiTag(0x9003, taken), asciiTag(0x9011, offset)],
    ...(place ? { gps: [asciiTag(1, 'N'), rationalTag(2, dms(place[0]), false), asciiTag(3, 'E'), rationalTag(4, dms(place[1]), false)] } : {}),
  })
  const length = block.length + 8
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, length >> 8, length & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0, ...block]), jpeg.subarray(2)])
}

/** A real JPEG drawn by the page, with EXIF saying it was taken on 2021-07-14 at 10:30 in +09:00 with a Pixel 8. */
export const exifJpeg = async (page: Page): Promise<Buffer> => {
  const bytes = await within(page.evaluate(async () => {
    const canvas = new OffscreenCanvas(64, 48)
    const context = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D
    context.fillStyle = 'rgb(240 180 20)'
    context.fillRect(0, 0, 64, 48)
    return Array.from(new Uint8Array(await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer()))
  }), 'draw a jpeg')
  return withExif(Buffer.from(bytes), { camera: ['Google', 'Pixel 8'], taken: '2021:07:14 10:30:00', offset: '+09:00', place: [35.681211, 139.767125] })
}

export const RED = { name: 'red.png', width: 40, when: new Date('2025-03-10T12:00:00Z'), day: 'Mar 10, 2025' }
export const GREEN = { name: 'green.png', width: 50, when: new Date('2024-08-01T12:00:00Z'), day: 'Aug 1, 2024' }
export const BLUE = { name: 'blue.png', width: 60, when: new Date('2023-02-20T12:00:00Z'), day: 'Feb 20, 2023' }

/** Uploads red, green and blue pictures of different widths, each modified on a day of its own, and waits for their tiles. */
export const uploadColours = async (page: Page, extra: Array<[string, Buffer, Date]> = []) => {
  const files: Array<[string, Buffer, Date]> = [
    [RED.name, png(RED.width, 30, [200, 0, 0]), RED.when],
    [GREEN.name, png(GREEN.width, 30, [0, 160, 0]), GREEN.when],
    [BLUE.name, png(BLUE.width, 30, [0, 0, 200]), BLUE.when],
    ...extra,
  ]
  await upload(page, files.map(([name, bytes, when]) => diskFile(name, bytes, when)))
  for (const [name] of files) await expect(uploadRow(page, name)).toContainText('Done', { timeout: 20_000 })
  await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()
  for (const [name] of files) await expect(tile(page, name)).toBeVisible()
}

/** Waits until the tile shows its thumbnail, and answers the thumbnail's width. */
export const thumbWidth = async (page: Page, name: string) => {
  const image = tile(page, name).locator('img')
  await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth).catch(() => 0), { timeout: 20_000 }).toBeGreaterThan(0)
  return image.evaluate((element: HTMLImageElement) => element.naturalWidth)
}

/** Waits until every change made here is stored. */
export const stored = (page: Page) =>
  expect.poll(() => within(page.evaluate(() => {
    type App = { state: () => { session: { library: { pending: () => boolean } } | null } }
    return (globalThis as unknown as { __driveApp: App }).__driveApp.state().session?.library.pending() ?? true
  }), 'pending'), { timeout: 15_000 }).toBe(false)
