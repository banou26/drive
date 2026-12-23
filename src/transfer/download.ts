import type { Health } from '../backends/open'
import type { ByteSource } from '../backends/port'
import type { Content, Id, LibraryView, Node } from '../domain/types'
import type { Parts } from './purge'
import type { DownloadSource } from './streams'

import { openContent } from '../backends/open'
import { childrenOf, pathOf } from '../domain/tree'
import { isFile } from '../domain/types'
import { platformError } from '../platform/port'
import { withHeld } from './policy'
import { download } from './streams'
import { zipStream } from './zip'
import { segment, unique } from './zip-paths'

export type Save = (name: string, source: DownloadSource) => Promise<void>

export type DownloadParts = Parts & { save?: Save, health?: Health }

export type ZipPlan = { name: string, entries: Array<{ path: string, modifiedAt: number, content: Content }> }

export const lazy = (open: () => Promise<ReadableStream<Uint8Array>>): ReadableStream<Uint8Array> => {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  return new ReadableStream<Uint8Array>({
    pull: async controller => {
      reader ??= (await open()).getReader()
      const next = await reader.read()
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    cancel: reason => reader?.cancel(reason),
  }, { highWaterMark: 0 })
}

const selected = (view: LibraryView, ids: readonly Id[]): Node[] => {
  const wanted = new Set(ids)
  return [...wanted].flatMap(id => {
    const node = view.nodes.get(id)
    const nested = pathOf(view, id).slice(0, -1).some(ancestor => wanted.has(ancestor.id))
    return node && !nested ? [node] : []
  })
}

/** What a selection downloads as: paths start at the selected nodes, and a folder's own trashed children are left out. */
export const zipPlan = (view: LibraryView, ids: readonly Id[]): ZipPlan => {
  const roots = selected(view, ids)
  const entries: ZipPlan['entries'] = []
  const walk = (nodes: readonly Node[], prefix: string) => {
    const taken = new Set<string>()
    for (const node of nodes) {
      const name = unique(taken, segment(node.name), isFile(node))
      if (!isFile(node)) {
        walk(childrenOf(view, node.id).filter(child => child.trashedAt === null), `${prefix}${name}/`)
        continue
      }
      const content = view.contents.get(node.contentId)
      if (content) entries.push({ path: `${prefix}${name}`, modifiedAt: node.modifiedAt, content: withHeld(view, content) })
    }
  }
  walk(roots, '')
  const only = roots.length === 1 ? roots[0] : undefined
  return { name: only && !isFile(only) ? `${segment(only.name)}.zip` : 'Drive.zip', entries }
}

const missing = () => Promise.reject(platformError('not-found', 'Nothing here can be downloaded.'))

const fileIn = (view: LibraryView, id: Id) => {
  const node = view.nodes.get(id)
  const content = node && isFile(node) ? view.contents.get(node.contentId) : undefined
  return node && content ? { name: node.name, content: withHeld(view, content) } : null
}

export const openFile = async ({ library, backends, health }: DownloadParts, fileId: Id): Promise<ByteSource> => {
  const file = fileIn(library.view(), fileId)
  if (!file) throw platformError('not-found', 'This file is gone.')
  return openContent(backends(), file.content, undefined, health)
}

export const downloadFile = (parts: DownloadParts, fileId: Id): Promise<void> => {
  const file = fileIn(parts.library.view(), fileId)
  if (!file) return missing()
  const { name, content } = file
  return (parts.save ?? download)(name, {
    size: content.size,
    read: signal => lazy(async () => (await openContent(parts.backends(), content, signal, parts.health)).read(0, content.size, signal)),
  })
}

/** One file downloads as itself; anything else as one zip, named after a single selected folder or `Drive.zip`. */
export const downloadSelection = (parts: DownloadParts, ids: readonly Id[]): Promise<void> => {
  const view = parts.library.view()
  const roots = selected(view, ids)
  const only = roots.length === 1 ? roots[0] : undefined
  if (only && isFile(only)) return downloadFile(parts, only.id)
  if (roots.length === 0) return missing()
  const plan = zipPlan(view, ids)
  return (parts.save ?? download)(plan.name, {
    size: null,
    read: signal => zipStream(plan.entries.map(entry => ({
      path: entry.path,
      modifiedAt: entry.modifiedAt,
      open: () => openContent(parts.backends(), entry.content, signal, parts.health),
    })), signal),
  })
}
