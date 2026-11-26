import type { Registers } from './merge'
import type { Entity, Op } from './ops'
import type { BackendEntry, Content, Id, LibraryView, Node, Replica, StorageSettings } from './types'

import { registersOf } from './merge'
import { entityKey, registerKey, SETTINGS_ID } from './ops'
import { DEFAULT_STORAGE, FKN_BACKEND } from './types'

type ValueOf<G extends Op['g']> = Extract<Op, { g: G }>['v']

export const emptyView = (): LibraryView =>
  ({ rev: 0, nodes: new Map(), contents: new Map(), backends: new Map(), storage: DEFAULT_STORAGE })

const read = <G extends Op['g']>(registers: Registers, e: Entity, id: Id, g: G): ValueOf<G> | undefined =>
  registers.live.get(registerKey({ e, id, g }))?.v as ValueOf<G> | undefined

const nodeOf = (registers: Registers, e: 'folder' | 'file', id: Id): Node | undefined => {
  const born = read(registers, e, id, 'born')
  const name = read(registers, e, id, 'name')
  const parentId = read(registers, e, id, 'parent')
  if (born === undefined || name === undefined || parentId === undefined) return undefined
  const folder = {
    id,
    parentId,
    name,
    createdAt: born,
    starred: read(registers, e, id, 'star') ?? false,
    trashedAt: read(registers, e, id, 'trash') ?? null,
    sharedAt: null,
  }
  if (e === 'folder') return folder
  const body = read(registers, e, id, 'body')
  if (!body) return undefined
  return { ...folder, sharedAt: read(registers, e, id, 'share') ?? null, contentId: body.contentId, modifiedAt: body.modifiedAt }
}

const byBackend = (a: Replica, b: Replica) => {
  if (a.backendId === FKN_BACKEND) return -1
  if (b.backendId === FKN_BACKEND) return 1
  return a.backendId < b.backendId ? -1 : 1
}

const contentOf = (registers: Registers, id: Id): Content | undefined => {
  const blob = read(registers, 'content', id, 'blob')
  if (!blob) return undefined
  const replicas = registersOf(registers, entityKey({ e: 'content', id }))
    .flatMap(op => (op.g === 'replica' && op.v ? [{ backendId: op.k, ...op.v }] : []))
    .sort(byBackend)
  const { size, mime, key, sha256 } = blob
  return { id, size, mime, key, ...(sha256 === undefined ? {} : { sha256 }), replicas }
}

const backendOf = (registers: Registers, id: Id): BackendEntry | undefined => {
  const config = read(registers, 'backend', id, 'config')
  return config && { ...config, id }
}

const storageOf = (registers: Registers, backends: ReadonlyMap<Id, BackendEntry>): StorageSettings => {
  const settings = read(registers, 'settings', SETTINGS_ID, 'storage') ?? DEFAULT_STORAGE
  return settings.primary === FKN_BACKEND || backends.has(settings.primary) ? settings : { ...settings, primary: FKN_BACKEND }
}

const sameStorage = (a: StorageSettings, b: StorageSettings) => a.primary === b.primary && a.fknMirror === b.fknMirror

const update = <T>(previous: ReadonlyMap<Id, T>, current: Map<Id, T> | null, id: Id, next: T | undefined) => {
  if (!next && !previous.has(id)) return current
  const changed = current ?? new Map(previous)
  if (next) changed.set(id, next)
  else changed.delete(id)
  return changed
}

/** Rebuilds the touched entities into a new view, or answers `previous` itself when nothing visible changed. */
export const project = (previous: LibraryView, registers: Registers, touched: Iterable<string>): LibraryView => {
  let nodes: Map<Id, Node> | null = null
  let contents: Map<Id, Content> | null = null
  let backends: Map<Id, BackendEntry> | null = null
  let settings = false
  for (const key of touched) {
    const [e, id = ''] = key.split('\0')
    if (e === 'content') contents = update(previous.contents, contents, id, contentOf(registers, id))
    else if (e === 'backend') backends = update(previous.backends, backends, id, backendOf(registers, id))
    else if (e === 'settings') settings = true
    // A folder and a file sharing one id read as the folder, so every device draws the same node.
    else nodes = update(previous.nodes, nodes, id, nodeOf(registers, 'folder', id) ?? nodeOf(registers, 'file', id))
  }
  const storage = backends || settings ? storageOf(registers, backends ?? previous.backends) : previous.storage
  const storageChanged = !sameStorage(storage, previous.storage)
  if (!nodes && !contents && !backends && !storageChanged) return previous
  return {
    rev: previous.rev + 1,
    nodes: nodes ?? previous.nodes,
    contents: contents ?? previous.contents,
    backends: backends ?? previous.backends,
    storage: storageChanged ? storage : previous.storage,
  }
}
