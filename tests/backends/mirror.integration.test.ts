// A mirror is worth something only if a real server keeps the copy the reconciler made and serves it back once FKN has
// lost its own, and a readable copy on a real server must follow a rename. `npm run test:integration` passes the
// servers in DRIVE_S3 and DRIVE_DAV.
import type { Backend } from '../../src/backends/port'
import type { RawStore } from '../../src/backends/raw'
import type { BackendEntry } from '../../src/domain/types'

import { afterEach, describe, expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../src/backends/external'
import { createFknBackend } from '../../src/backends/fkn'
import { createHealth, openContent } from '../../src/backends/open'
import { createS3Store } from '../../src/backends/raw/s3'
import { createWebDavStore } from '../../src/backends/raw/webdav'
import { FKN_BACKEND, isFile } from '../../src/domain/types'
import { createMemoryJobStore } from '../../src/transfer/journal'
import { createReconciler } from '../../src/transfer/reconcile'
import { createUploads } from '../../src/transfer/uploads'
import { world } from '../library/helpers'
import { file, nobody, phases, picked, until } from '../transfer/helpers'
import { fakeMedia } from '../media/fake'

const required = (name: string) => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set: run npm run test:integration`)
  return JSON.parse(value) as Record<string, string>
}

const run = `mirror-${crypto.randomUUID().slice(0, 8)}`
const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

const s3Mirror = (): { entry: BackendEntry, raw: RawStore } => {
  const server = required('DRIVE_S3')
  const entry: BackendEntry = {
    id: 's3', kind: 's3', name: 'S3', endpoint: server.endpoint!, region: 'us-east-1', bucket: server.bucket!,
    accessKeyId: server.accessKeyId!, secretAccessKey: server.secretAccessKey!, prefix: `${run}/s3`, pathStyle: true,
    encrypted: true, mirror: true,
  }
  return { entry, raw: createS3Store(entry) }
}

const davMirror = async (encrypted: boolean): Promise<{ entry: BackendEntry, raw: RawStore }> => {
  const server = required('DRIVE_DAV')
  const auth = { username: server.username!, password: server.password! }
  const url = `${server.url}${run}-${encrypted ? 'sealed' : 'plain'}/`
  const made = await fetch(url, { method: 'MKCOL', headers: { authorization: `Basic ${btoa(`${auth.username}:${auth.password}`)}` } })
  if (made.status !== 201) throw new Error(`MKCOL ${url} answered ${made.status}`)
  const entry: BackendEntry = { id: 'dav', kind: 'webdav', name: 'DAV', url, auth, encrypted, mirror: true }
  return { entry, raw: createWebDavStore(entry) }
}

const setup = async ({ entry, raw }: { entry: BackendEntry, raw: RawStore }) => {
  const shared = world()
  const platform = shared.device()
  const library = shared.open(platform.files)
  await library.sync()
  const { id, ...config } = entry
  await library.commit([{ e: 'backend', id, g: 'config', v: config }])
  const map = new Map<string, Backend>([[FKN_BACKEND, createFknBackend(platform.objects)], [entry.id, createExternalBackend(entry, raw)]])
  const backends = () => map
  const parts = { library, backends }
  const health = createHealth(shared.server.time)
  const timers: Array<() => void> = []
  const reconciler = createReconciler({ parts, now: shared.server.time, health, schedule: next => {
    timers.push(next)
    return () => {}
  } })
  const uploads = createUploads({
    library, backends, journal: createMemoryJobStore(), tabId: 'tab-a', presence: nobody, quota: () => null, refreshQuota: async () => {},
    media: fakeMedia(),
  })
  closers.push(reconciler.close, uploads.close)
  const pass = async () => {
    reconciler.kick()
    timers.splice(0).forEach(next => next())
    await reconciler.idle()
  }
  const contentOf = (name: string) => {
    const node = [...library.view().nodes.values()].find(each => isFile(each) && each.name === name)
    return node && isFile(node) ? library.view().contents.get(node.contentId) : undefined
  }
  const read = async (name: string) => {
    const content = contentOf(name)!
    return new Response((await openContent(map, content, undefined, health)).read(0, content.size)).text()
  }
  const upload = async (name: string, text: string) => {
    const before = uploads.view().jobs.length
    await uploads.add(picked([file(name, text)]), null)
    await until(uploads, () => phases(uploads)[before] === 'done')
  }
  return { shared, library, entry, raw, pass, contentOf, read, upload }
}

const failover = async (mirror: { entry: BackendEntry, raw: RawStore }) => {
  const rig = await setup(mirror)
  await rig.upload('report.txt', 'kept on two servers')
  await rig.pass()
  const content = rig.contentOf('report.txt')!
  const copy = content.replicas.find(replica => replica.backendId === rig.entry.id)
  expect(copy).toBeDefined()
  expect(await rig.raw.size(copy!.locator)).toBe(copy!.storedSize)
  rig.shared.server.state.objects.delete(content.replicas.find(replica => replica.backendId === FKN_BACKEND)!.locator)
  expect(await rig.read('report.txt')).toBe('kept on two servers')
}

describe('a mirror on a real server', () => {
  test('S3 keeps the copy and serves it once the FKN object is gone', async () => {
    await failover(s3Mirror())
  })

  test('WebDAV keeps the copy and serves it once the FKN object is gone', async () => {
    await failover(await davMirror(true))
  })

  test('a readable WebDAV copy follows a rename', async () => {
    const rig = await setup(await davMirror(false))
    await rig.upload('draft.txt', 'readable words')
    await rig.pass()
    const content = rig.contentOf('draft.txt')!
    expect(content.replicas.find(replica => replica.backendId === 'dav')?.locator).toBe('draft.txt')
    const node = [...rig.library.view().nodes.values()].find(each => isFile(each) && each.name === 'draft.txt')!
    await rig.library.commit([{ e: 'file', id: node.id, g: 'name', v: 'final.txt' }])
    await rig.pass()
    expect(rig.contentOf('final.txt')!.replicas.find(replica => replica.backendId === 'dav')?.locator).toBe('final.txt')
    expect(await rig.raw.size('final.txt')).toBe('readable words'.length)
    expect(await rig.raw.size('draft.txt')).toBe(null)
  })
})
