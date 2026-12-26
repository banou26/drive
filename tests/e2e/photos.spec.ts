// Every upload is hashed, described and pictured in a module worker, which the built policy has to let run.
import { createHash } from 'node:crypto'

import { diskFile, expect, shell, test, upload, uploadRow } from './fixture'
import { png } from './make-media'

type Found = { sha256?: string, media?: { kind: string, width: number, height: number }, tint: string, head: number[] } | null

test('an uploaded photo gets its hash, its media and a picture made by the worker', async ({ browserName, page }) => {
  await shell(page)
  const bytes = png(40, 30, [200, 0, 0])
  await upload(page, [diskFile('red.png', bytes)])
  await expect(uploadRow(page, 'red.png')).toContainText('Done')
  const read = () => page.evaluate(async (): Promise<Found> => {
    type Session = {
      library: { view: () => { contents: Map<string, { mime: string, sha256?: string, media?: never, thumbs?: { grid: never, tint: string } }> } }
      thumb: (slice: never) => Promise<Uint8Array>
    }
    const app = (globalThis as unknown as { __driveApp: { state: () => { session: Session } } }).__driveApp
    const { session } = app.state()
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
  test.fixme(browserName === 'webkit' && process.platform === 'darwin', 'Safari writes no WebP, so its pictures are PNGs')
  expect(String.fromCharCode(...found!.head.slice(8, 12))).toBe('WEBP')
})
