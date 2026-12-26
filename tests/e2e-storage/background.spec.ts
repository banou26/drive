import type { App } from '../../src/app/app'
import type { BackendConfig } from '../../src/domain/types'

import { createHash, randomBytes } from 'node:crypto'

import { enableBackground, openBackground } from '../e2e/background-helpers'
import { diskFile, expect, fake, shell, test, upload, within } from '../e2e/fixture'
import { digest } from '../e2e/site-helpers'
import { BUCKET, bucket, createBucket, dav, davFolder, paths, runTag, seaweed } from './rig'

type Running = { __driveApp: App }

for (const kind of ['s3', 'webdav'] as const) {
  test(`an encrypted ${kind} upload reaches the server once after the last tab closes`, async ({ page, context }) => {
    const prefix = `background-${runTag()}`
    if (kind === 's3') await createBucket()
    else await davFolder().put(`${prefix}/start.txt`, new Blob(['ready']))
    const { url, username, password } = dav()
    const config: BackendConfig = kind === 's3'
      ? { kind, name: 'Bucket', prefix, region: 'us-east-1', bucket: BUCKET, pathStyle: true, encrypted: true, mirror: false, ...seaweed() }
      : { kind, name: 'Dav', url: `${url}${prefix}/`, auth: { username, password }, encrypted: true, mirror: false }
    await enableBackground(context)
    await shell(page)
    await page.evaluate(async entry => {
      const { storage } = (window as unknown as Running).__driveApp.state().session!
      await storage.setPrimary(await storage.add(entry))
    }, config)
    const hidden = await openBackground(context)
    const sending = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let puts = 0
    const origin = new URL(config.kind === 's3' ? config.endpoint : config.url).origin
    await hidden.route(address => address.origin === origin, async route => {
      if (route.request().method() === 'PUT') {
        puts++
        sending.resolve()
        await resume.promise
      }
      await route.continue()
    })
    const bytes = randomBytes(256 * 1024)
    try {
      await upload(page, [diskFile('sent.bin', bytes)])
      await within(sending.promise, 'the background page sending the file')
      await page.close()
    } finally {
      resume.resolve()
    }
    await hidden.waitForFunction(() => {
      const session = (window as unknown as Running).__driveApp.state().session!
      return session.library.view().nodes.size === 1 && !session.busy()
    })
    expect(puts).toBe(1)
    expect(await fake(hidden, 'objectUrls')).toEqual([])
    const store = kind === 's3' ? bucket(prefix) : davFolder(`${prefix}/`)
    expect(await paths(store, 'objects')).toEqual([expect.stringMatching(/^objects\/[0-9a-f-]{36}-[0-9a-f]{32}$/)])
    const again = await context.newPage()
    await shell(again)
    expect(await digest(again, 'sent.bin')).toBe(createHash('sha256').update(bytes).digest('hex'))
  })
}
