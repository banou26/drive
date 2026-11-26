import type { Content, FileNode, FolderNode, LibraryView, Node } from '../../src/domain/types'

import { emptyView } from '../../src/domain/view'

export const folder = (id: string, name: string, parentId: string | null = null, extra: Partial<FolderNode> = {}): FolderNode =>
  ({ id, parentId, name, createdAt: 0, starred: false, trashedAt: null, sharedAt: null, ...extra })

export const file = (id: string, name: string, parentId: string | null = null, extra: Partial<FileNode> = {}): FileNode =>
  ({ ...folder(id, name, parentId), contentId: `c-${id}`, modifiedAt: 0, ...extra })

export const viewOf = (nodes: Node[]): LibraryView => {
  const contents = new Map<string, Content>()
  for (const node of nodes) {
    if ('contentId' in node) contents.set(node.contentId, { id: node.contentId, size: 1, mime: 'text/plain', key: 'k', replicas: [] })
  }
  return { ...emptyView(), rev: 1, nodes: new Map(nodes.map(node => [node.id, node])), contents }
}
