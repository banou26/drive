// A file that is moved into Drive leaves the place it had, also where the settings keep the files on that very storage.
import type { BackendConfig } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { createMemoryStore } from '../fake/raw'
import { folder } from '../library/helpers'
import { dav, storageWorld } from '../transfer/storage-rig'
import { listedOn } from './listed-rig'

const service = (encrypted: boolean): BackendConfig =>
  ({ kind: 'site', name: 'Service', provider: 'google-drive', jar: 'persistent', folder: 'FKN Drive', encrypted, mirror: false })

const setup = async (config: BackendConfig, isOnly: boolean) => {
  const w = storageWorld()
  const d = await w.device()
  const id = await d.storage.add({ ...config, mirror: !isOnly })
  if (isOnly) await d.storage.setPrimary(id)
  await d.library.commit(folder('f', 'Mine'))
  const { store, objects } = createMemoryStore()
  d.wraps.set(id, () => createExternalBackend(d.library.view().backends.get(id)!, store))
  // Google Drive and OneDrive list from their root, and Drive has a folder there.
  const at = config.kind === 'site' ? '/inbox/passport.txt' : 'inbox/passport.txt'
  await store.put(at, new Blob(['the passport']))
  const settled = async () => {
    for (let round = 0; round < 4; round++) {
      await w.server.advance(10 * 60_000)
      await d.pass()
    }
    const readable = [...objects].filter(([, { bytes }]) => new TextDecoder().decode(bytes).includes('the passport')).map(([path]) => path)
    return { isOpened: await d.read('passport.txt').catch(() => null) === 'the passport', copies: objects.size, readable }
  }
  return { listed: listedOn(w, d).listed, item: { backendId: id, path: 'inbox/passport.txt', folder: false }, at, settled }
}

const KINDS: [string, BackendConfig, string[]][] = [
  ['a WebDAV server that is not encrypted', dav('Nas', false), ['Mine/passport.txt']],
  ['a WebDAV server that is encrypted', dav('Nas', true), []],
  ['a service that is not encrypted', service(false), ['Mine/passport.txt']],
  ['a service that is encrypted', service(true), []],
]

for (const [keeps, isOnly] of [['keeps the files', true], ['keeps a copy of them', false]] as const) {
  test.for(KINDS)(`a file that is moved into Drive from the storage that ${keeps} does not stay in its old place: %s`, async ([, config, readable]) => {
    const { listed, item, settled } = await setup(config, isOnly)
    await listed.move([item], { path: 'Mine', id: 'f' })
    expect(await settled()).toEqual({ isOpened: true, copies: 1, readable })
  })
}

test.for(KINDS)('one that only gets a star stays there: %s', async ([, config]) => {
  const { listed, item, at, settled } = await setup(config, true)
  await listed.take([item], { starred: true })
  expect(await settled()).toEqual({ isOpened: true, copies: 1, readable: [at] })
})
