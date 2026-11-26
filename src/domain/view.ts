import type { Registers } from './merge'
import type { Entity, Op } from './ops'
import type { Content, Id, LibraryView, Node, Replica } from './types'

import { registersOf } from './merge'
import { entityKey, registerKey } from './ops'
import { FKN_BACKEND } from './types'

type ValueOf<G extends Op['g']> = Extract<Op, { g: G }>['v']

export const emptyView = (): LibraryView => ({ rev: 0, nodes: new Map(), contents: new Map() })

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

/** Rebuilds the touched entities into a new view, or answers `previous` itself when nothing visible changed. */
export const project = (previous: LibraryView, registers: Registers, touched: Iterable<string>): LibraryView => {
  let nodes: Map<Id, Node> | null = null
  let contents: Map<Id, Content> | null = null
  for (const key of touched) {
    const [e, id = ''] = key.split('\0')
    if (e === 'content') {
      const next = contentOf(registers, id)
      if (!next && !previous.contents.has(id)) continue
      contents ??= new Map(previous.contents)
      if (next) contents.set(id, next)
      else contents.delete(id)
      continue
    }
    // A folder and a file sharing one id read as the folder, so every device draws the same node.
    const next = nodeOf(registers, 'folder', id) ?? nodeOf(registers, 'file', id)
    if (!next && !previous.nodes.has(id)) continue
    nodes ??= new Map(previous.nodes)
    if (next) nodes.set(id, next)
    else nodes.delete(id)
  }
  if (!nodes && !contents) return previous
  return { rev: previous.rev + 1, nodes: nodes ?? previous.nodes, contents: contents ?? previous.contents }
}
