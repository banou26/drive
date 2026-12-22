import type { Registers } from './merge'
import type { Entity, Op } from './ops'
import type { Album, AllowedApp, BackendEntry, Content, Id, LibraryView, Node, Share, StorageSettings } from './types'

import { registersOf } from './merge'
import { entityKey, registerKey, SETTINGS_ID } from './ops'
import { DEFAULT_STORAGE, FKN_BACKEND } from './types'

type ValueOf<E extends Entity, G extends Op['g']> = Extract<Op, { g: G }> extends infer O
  ? O extends { e: infer Of, v: infer V } ? E extends Of ? V : never : never
  : never

export const emptyView = (): LibraryView =>
  ({ rev: 0, nodes: new Map(), contents: new Map(), backends: new Map(), albums: new Map(), shares: new Map(), apps: new Map(), storage: DEFAULT_STORAGE })

const read = <E extends Entity, G extends Op['g']>(registers: Registers, e: E, id: Id, g: G): ValueOf<E, G> | undefined =>
  registers.live.get(registerKey({ e, id, g }))?.v as ValueOf<E, G> | undefined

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
  const share = read(registers, e, id, 'share') ?? null
  const shared = share === null || typeof share === 'number'
    ? { sharedAt: share }
    : { sharedAt: share.at, ...(share.copy ? { linkCopy: share.copy } : {}), ...(share.places ? { sharedPlaces: share.places } : {}) }
  return { ...folder, ...shared, contentId: body.contentId, modifiedAt: body.modifiedAt }
}

const compareBackendId = (a: string, b: string) => {
  if (a === FKN_BACKEND) return -1
  if (b === FKN_BACKEND) return 1
  return a < b ? -1 : a > b ? 1 : 0
}

const contentOf = (registers: Registers, id: Id): Content | undefined => {
  const blob = read(registers, 'content', id, 'blob')
  if (!blob) return undefined
  const regs = registersOf(registers, entityKey({ e: 'content', id }))
  const replicas = regs
    .flatMap(op => (op.g === 'replica' && op.v ? [{ backendId: op.k, ...op.v }] : []))
    .sort((a, b) => compareBackendId(a.backendId, b.backendId))
  const omitted = regs
    .flatMap(op => (op.g === 'omit' && op.v ? [op.k] : []))
    .sort(compareBackendId)
  const { size, mime, key, sha256 } = blob
  const media = read(registers, 'content', id, 'media')
  const thumbs = read(registers, 'content', id, 'thumbs')
  return {
    id,
    size,
    mime,
    key,
    ...(sha256 === undefined ? {} : { sha256 }),
    replicas,
    ...(omitted.length > 0 ? { omitted } : {}),
    ...(media ? { media } : {}),
    ...(thumbs ? { thumbs } : {}),
  }
}

const albumOf = (registers: Registers, id: Id): Album | undefined => {
  const info = read(registers, 'album', id, 'info')
  if (!info) return undefined
  const items = new Map(registersOf(registers, entityKey({ e: 'album', id }))
    .flatMap(op => (op.g === 'item' && op.v !== null ? [[op.k, op.v] as const] : []))
    .sort(([a], [b]) => (a < b ? -1 : 1)))
  return { id, name: info.name, createdAt: info.createdAt, cover: read(registers, 'album', id, 'cover') ?? null, items }
}

const shareOf = (registers: Registers, id: Id): Share | undefined => {
  const info = read(registers, 'share', id, 'info')
  return info && { id, ...info, ending: read(registers, 'share', id, 'ending') ?? false }
}

const appOf = (registers: Registers, id: Id): AllowedApp | undefined => {
  const allowedAt = read(registers, 'app', id, 'allow') ?? null
  return allowedAt === null ? undefined : { id, allowedAt, folder: read(registers, 'app', id, 'folder') ?? null }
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
  let albums: Map<Id, Album> | null = null
  let shares: Map<Id, Share> | null = null
  let apps: Map<Id, AllowedApp> | null = null
  let settings = false
  for (const key of touched) {
    const [e, id = ''] = key.split('\0')
    if (e === 'content') contents = update(previous.contents, contents, id, contentOf(registers, id))
    else if (e === 'backend') backends = update(previous.backends, backends, id, backendOf(registers, id))
    else if (e === 'album') albums = update(previous.albums, albums, id, albumOf(registers, id))
    else if (e === 'share') shares = update(previous.shares, shares, id, shareOf(registers, id))
    else if (e === 'app') apps = update(previous.apps, apps, id, appOf(registers, id))
    else if (e === 'settings') settings = true
    // A folder and a file sharing one id read as the folder, so every device draws the same node.
    else nodes = update(previous.nodes, nodes, id, nodeOf(registers, 'folder', id) ?? nodeOf(registers, 'file', id))
  }
  const storage = backends || settings ? storageOf(registers, backends ?? previous.backends) : previous.storage
  const storageChanged = !sameStorage(storage, previous.storage)
  if (!nodes && !contents && !backends && !albums && !shares && !apps && !storageChanged) return previous
  return {
    rev: previous.rev + 1,
    nodes: nodes ?? previous.nodes,
    contents: contents ?? previous.contents,
    backends: backends ?? previous.backends,
    albums: albums ?? previous.albums,
    shares: shares ?? previous.shares,
    apps: apps ?? previous.apps,
    storage: storageChanged ? storage : previous.storage,
  }
}
