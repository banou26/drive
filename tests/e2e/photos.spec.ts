// Every upload is hashed, described and pictured in a module worker, which the built policy has to let run.
import type { App } from '../../src/app/app'

import { createHash } from 'node:crypto'

import { sniffInline } from '../../src/domain/sniff'
import { diskFile, expect, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'

test('an uploaded photo gets its hash, its media and a picture made by the worker', async ({ browserName, page }) => {
  await shell(page)
  const bytes = png(40, 30, [200, 0, 0])
  await upload(page, [diskFile('red.png', bytes)])
  await expect(uploadRow(page, 'red.png')).toContainText('Done')
  const read = () => page.evaluate(async () => {
    const session = (window as unknown as { __driveApp: App }).__driveApp.state().session!
    const content = [...session.library.view().contents.values()].find(each => each.mime === 'image/png')
    if (!content?.thumbs) return null
    const picture = await session.thumb(content.thumbs.grid)
    return { sha256: content.sha256, media: content.media, tint: content.thumbs.tint, head: Array.from(picture.subarray(0, 12)) }
  })
  await expect.poll(read, { timeout: 20_000 }).not.toBe(null)
  const found = await read()
  expect(found?.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
  expect(found?.media).toMatchObject({ kind: 'image', width: 40, height: 30 })
  expect(found?.tint).toMatch(/^#[0-9a-f]{6}$/)
  // WebKit on a Mac writes no WebP, and Playwright's on Linux does.
  const safari = browserName === 'webkit' && process.platform === 'darwin'
  expect(sniffInline(new Uint8Array(found!.head))).toBe(safari ? 'image/jpeg' : 'image/webp')
})

test('a small picture keeps the transparency of the uploaded photo', async ({ page }) => {
  await shell(page)
  await upload(page, [diskFile('transparent.png', png(40, 30, [255, 0, 0, 128]))])
  const alpha = () => page.evaluate(async () => {
    const session = (window as unknown as { __driveApp: App }).__driveApp.state().session!
    const thumb = [...session.library.view().contents.values()].find(each => each.thumbs)?.thumbs
    if (!thumb) return null
    const picture = await createImageBitmap(new Blob([(await session.thumb(thumb.grid)).slice()]))
    const pen = new OffscreenCanvas(1, 1).getContext('2d')!
    pen.drawImage(picture, 0, 0)
    picture.close()
    return pen.getImageData(0, 0, 1, 1).data[3]
  })
  await expect.poll(alpha, { timeout: 20_000 }).toBeCloseTo(128, -1)
})
