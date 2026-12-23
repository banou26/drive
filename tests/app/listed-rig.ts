import type { CrawlDeps } from '../../src/app/crawl'
import type { Id } from '../../src/domain/types'
import type { storageWorld } from '../transfer/storage-rig'

import { afterEach } from 'vite-plus/test'

import { createCrawl } from '../../src/app/crawl'
import { createListed } from '../../src/app/listed'
import { createProviders } from '../../src/app/providers'

type World = ReturnType<typeof storageWorld>

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

/**
 * What an open Drive on the device `d` does with files on added storage. `copyTo` is a click on one more storage for a file
 * it only lists. `status` stands in for a folder that was chosen on this device.
 */
export const listedOn = ({ server }: World, d: Awaited<ReturnType<World['device']>>, status: CrawlDeps['status'] = d.storage.status) => {
  const crawl = createCrawl({ ...d.parts, files: d.platform.files, status, now: server.time })
  const providers = createProviders({ ...d.parts, health: d.health })
  const listed = createListed({ ...d.parts, now: server.time, crawl, track: providers.track })
  closers.push(crawl.close, providers.close)
  const copyTo = async (backendId: Id, path: string, target: string): Promise<Id> => {
    const [id] = await listed.take([{ backendId, path, folder: false }])
    await providers.set(id!, target, true)
    return id!
  }
  return { crawl, providers, listed, copyTo }
}
