// The fkn.app store screenshots, taken from the real app on the test build. `npm run store-art` runs it.
import type { Page } from '@playwright/test'
import type { Scene } from './paint-photo'

import { asciiTag, rationalTag, tiff } from '../media/bytes'
import { barAction, diskFile, expect, newFolder, row, rowMenu, shell, test, upload, within } from './fixture'
import { crumb, folderWith, linkDialog } from './link-helpers'
import { paintPhoto } from './paint-photo'
import { stored, tile } from './photo-helpers'

const OUT = process.env.DRIVE_STORE_SHOTS ?? ''

test.skip(OUT === '', 'set DRIVE_STORE_SHOTS to a directory to take the store screenshots')

const shoot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled', timeout: 20_000 })

type Shot = { name: string, scene: Scene, seed: number, size: [number, number], taken: string, camera: [string, string], place?: [number, number] }

const PIXEL: [string, string] = ['Google', 'Pixel 8']
const IPHONE: [string, string] = ['Apple', 'iPhone 15']
const LANDSCAPE: [number, number] = [1600, 1200]
const WIDE: [number, number] = [1600, 900]
const TALL: [number, number] = [1200, 1600]
const SQUARE: [number, number] = [1400, 1400]

const PHOTOS: Shot[] = [
  { name: 'PXL_20261114_163210.jpg', scene: 'alpine', seed: 1, size: WIDE, taken: '2026:11:14 16:32:10', camera: PIXEL, place: [46.0207, 7.7491] },
  { name: 'PXL_20261114_154402.jpg', scene: 'lake', seed: 2, size: LANDSCAPE, taken: '2026:11:14 15:44:02', camera: PIXEL, place: [46.0172, 7.7213] },
  { name: 'PXL_20261114_140927.jpg', scene: 'snow', seed: 4, size: TALL, taken: '2026:11:14 14:09:27', camera: PIXEL },
  { name: 'PXL_20261114_121530.jpg', scene: 'forest', seed: 3, size: LANDSCAPE, taken: '2026:11:14 12:15:30', camera: PIXEL },
  { name: 'PXL_20261114_103318.jpg', scene: 'alpine', seed: 3, size: LANDSCAPE, taken: '2026:11:14 10:33:18', camera: PIXEL },
  { name: 'PXL_20261114_091205.jpg', scene: 'lake', seed: 5, size: WIDE, taken: '2026:11:14 09:12:05', camera: PIXEL },
  { name: 'PXL_20261114_084155.jpg', scene: 'forest', seed: 9, size: TALL, taken: '2026:11:14 08:41:55', camera: PIXEL },
  { name: 'PXL_20261114_080210.jpg', scene: 'snow', seed: 8, size: WIDE, taken: '2026:11:14 08:02:10', camera: PIXEL },
  { name: 'IMG_4821.jpg', scene: 'meadow', seed: 2, size: LANDSCAPE, taken: '2026:11:08 18:02:44', camera: IPHONE },
  { name: 'IMG_4818.jpg', scene: 'flower', seed: 1, size: TALL, taken: '2026:11:08 17:40:12', camera: IPHONE },
  { name: 'IMG_4815.jpg', scene: 'autumn', seed: 2, size: SQUARE, taken: '2026:11:08 16:21:09', camera: IPHONE },
  { name: 'IMG_4812.jpg', scene: 'flower', seed: 6, size: LANDSCAPE, taken: '2026:11:08 15:55:31', camera: IPHONE },
  { name: 'IMG_4809.jpg', scene: 'meadow', seed: 5, size: WIDE, taken: '2026:11:08 15:12:48', camera: IPHONE },
  { name: 'PXL_20261024_190311.jpg', scene: 'pier', seed: 1, size: LANDSCAPE, taken: '2026:10:24 19:03:11', camera: PIXEL, place: [43.6959, 7.2716] },
  { name: 'PXL_20261024_172540.jpg', scene: 'coast', seed: 2, size: WIDE, taken: '2026:10:24 17:25:40', camera: PIXEL },
  { name: 'PXL_20261024_165012.jpg', scene: 'coast', seed: 5, size: TALL, taken: '2026:10:24 16:50:12', camera: PIXEL },
  { name: 'PXL_20261024_143355.jpg', scene: 'facade', seed: 1, size: TALL, taken: '2026:10:24 14:33:55', camera: PIXEL },
  { name: 'PXL_20261024_112047.jpg', scene: 'city', seed: 2, size: LANDSCAPE, taken: '2026:10:24 11:20:47', camera: PIXEL },
  { name: 'PXL_20261023_224518.jpg', scene: 'night', seed: 1, size: LANDSCAPE, taken: '2026:10:23 22:45:18', camera: PIXEL },
  { name: 'PXL_20261023_213002.jpg', scene: 'city', seed: 4, size: WIDE, taken: '2026:10:23 21:30:02', camera: PIXEL },
  { name: 'PXL_20261023_181544.jpg', scene: 'pier', seed: 3, size: TALL, taken: '2026:10:23 18:15:44', camera: PIXEL },
  { name: 'IMG_4702.jpg', scene: 'autumn', seed: 4, size: LANDSCAPE, taken: '2026:10:11 15:41:20', camera: IPHONE },
  { name: 'IMG_4699.jpg', scene: 'forest', seed: 7, size: TALL, taken: '2026:10:11 14:02:36', camera: IPHONE },
  { name: 'IMG_4697.jpg', scene: 'alpine', seed: 6, size: WIDE, taken: '2026:10:11 12:19:03', camera: IPHONE },
  { name: 'IMG_4690.jpg', scene: 'meadow', seed: 8, size: LANDSCAPE, taken: '2026:10:11 10:50:57', camera: IPHONE },
]

const dms = (value: number): Array<[number, number]> => {
  const degrees = Math.floor(value)
  const minutes = Math.floor((value - degrees) * 60)
  return [[degrees, 1], [minutes, 1], [Math.round(((value - degrees) * 60 - minutes) * 6_000), 100]]
}

/** The JPEG with an EXIF block saying when, with what and where it was taken, as a phone writes it. */
const withExif = (jpeg: Buffer, shot: Shot) => {
  const block = tiff(false, {
    root: [asciiTag(0x010f, shot.camera[0]), asciiTag(0x0110, shot.camera[1])],
    exif: [asciiTag(0x9003, shot.taken), asciiTag(0x9011, '+01:00')],
    ...(shot.place ? { gps: [asciiTag(1, 'N'), rationalTag(2, dms(shot.place[0]), false), asciiTag(3, 'E'), rationalTag(4, dms(shot.place[1]), false)] } : {}),
  })
  const length = block.length + 8
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, length >> 8, length & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0, ...block]), jpeg.subarray(2)])
}

let painted: string[] | undefined

/** Every photo painted once, as files on disk. */
const paintAll = async (page: Page) => {
  if (painted) return painted
  const scratch = await page.context().newPage()
  const paths: string[] = []
  for (const shot of PHOTOS) {
    const jpeg = Buffer.from(await within(scratch.evaluate(paintPhoto, [shot.scene, ...shot.size, shot.seed] as [Scene, number, number, number]), shot.name, 30_000), 'base64')
    paths.push(diskFile(shot.name, withExif(jpeg, shot), new Date(`${shot.taken.slice(0, 10).replace(/:/g, '-')}T12:00:00Z`)))
  }
  await scratch.close()
  painted = paths
  return paths
}

/** Uploads `paths`, waits until every one is done, and closes the panel. */
const uploadAll = async (page: Page, paths: string[]) => {
  await upload(page, paths)
  const panel = page.getByRole('region', { name: 'Uploads' })
  await expect(panel).toContainText(`${paths.length} of ${paths.length}`, { timeout: 120_000 })
  await panel.getByRole('button', { name: 'Close' }).click()
}

/** Waits until every thumbnail in view has drawn. */
const thumbnailsDrawn = (page: Page) =>
  expect.poll(() => page.locator('[role="gridcell"] img').evaluateAll(images => {
    const shown = (images as HTMLImageElement[]).filter(image => image.getBoundingClientRect().top < innerHeight)
    return shown.length > 0 && shown.every(image => image.complete && image.naturalWidth > 0)
  }), { timeout: 30_000 }).toBe(true)

const DOCUMENTS: Array<[string, number]> = [
  ['Quarterly report Q3.pdf', 2_431_118],
  ['Lease agreement 2026.pdf', 884_602],
  ['Household budget.xlsx', 48_391],
  ['Kyoto itinerary.docx', 212_044],
  ['Meeting notes.md', 6_120],
  ['Product launch deck.pptx', 7_904_316],
  ['Home insurance policy.pdf', 1_208_733],
  ['Car service invoice.pdf', 143_870],
  ['Reading list.txt', 3_412],
  ['Wedding playlist.m3u', 2_310],
]

const rail = (page: Page, label: string) => page.getByRole('navigation', { name: 'Sections' }).getByRole('link', { name: label, exact: true }).click()

const ALBUM = PHOTOS.filter(shot => /^2026:11:(14|08)/.test(shot.taken))

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: 'dark' })

  test('files, sharing, photos and viewer', async ({ page }) => {
    test.setTimeout(300_000)
    await shell(page)
    for (const name of ['Documents', 'Projects', 'Receipts', 'Taxes 2025']) await newFolder(page, name)
    await folderWith(page, 'Lisbon trip', [
      ['Flights.pdf', Buffer.alloc(184_220, 1)],
      ['Hotel booking.pdf', Buffer.alloc(96_412, 2)],
      ['Packing list.txt', 'passport\nchargers\nrain jacket\n'],
    ])
    await page.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: 'Close' }).click()
    await crumb(page, 'Files').click()
    await uploadAll(page, DOCUMENTS.map(([name, size], index) => diskFile(name, Buffer.alloc(size, index + 3), new Date(Date.UTC(2026, 10, 20 - index * 2, 9 + index, 12)))))
    await rowMenu(page, 'Quarterly report Q3.pdf', 'Star')
    await rowMenu(page, 'Lisbon trip', 'Star')

    await rail(page, 'Photos')
    await uploadAll(page, await paintAll(page))
    await thumbnailsDrawn(page)
    await stored(page)
    for (const [index, shot] of ALBUM.entries()) {
      if (index === 0) await tile(page, shot.name).getByRole('checkbox').click()
      else await tile(page, shot.name).click()
    }
    await barAction(page, 'Add to album')
    const add = page.getByRole('dialog', { name: 'Add to album' })
    await add.getByRole('textbox', { name: 'New album' }).fill('Autumn walks')
    await add.getByRole('button', { name: 'Create' }).click()
    await expect(add).toHaveCount(0)

    await rail(page, 'Files')
    await expect(row(page, 'Photos')).toBeVisible()
    await page.mouse.move(720, 880)
    await shoot(page, 'files')

    await rail(page, 'Albums')
    await page.getByRole('link', { name: /Autumn walks/ }).click()
    await expect(page.getByText(`${ALBUM.length} items`, { exact: true })).toBeVisible()
    await thumbnailsDrawn(page)
    await page.getByRole('button', { name: 'Share', exact: true }).click()
    await expect(linkDialog(page).getByRole('button', { name: 'Create link' })).toBeVisible()
    await page.mouse.move(120, 700)
    await shoot(page, 'sharing')
    await page.keyboard.press('Escape')

    await shell(page, '/photos?site=photos')
    await thumbnailsDrawn(page)
    await page.mouse.move(120, 700)
    await shoot(page, 'photos')

    const first = ALBUM[0]?.name ?? ''
    await tile(page, first).click()
    const lightbox = page.getByRole('dialog', { name: first })
    await expect.poll(() => lightbox.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalWidth), { timeout: 20_000 }).toBe(1600)
    await lightbox.getByRole('button', { name: 'Info' }).click()
    await expect(lightbox.getByRole('complementary', { name: 'Info' })).toContainText('Autumn walks')
    await page.mouse.move(720, 160)
    await shoot(page, 'viewer')
  })
})

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: 'dark' })

  test('photos at phone width', async ({ page }) => {
    test.setTimeout(300_000)
    await shell(page, '/photos?site=photos')
    await uploadAll(page, await paintAll(page))
    await thumbnailsDrawn(page)
    await page.mouse.move(100, 95)
    await shoot(page, 'phone')
  })
})
