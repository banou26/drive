import type { Id, LibraryView, Node } from './types'

import { isFile, TRASH_RETENTION_MS } from './types'

type Tree = { parents: Map<Id, Id | null>, children: Map<Id | null, Node[]> }

const trees = new WeakMap<LibraryView, Tree>()

const rawParent = (view: LibraryView, id: Id): Id | null => {
  const parentId = view.nodes.get(id)?.parentId ?? null
  const parent = parentId === null ? undefined : view.nodes.get(parentId)
  return parent && !isFile(parent) ? parentId : null
}

// Each node has at most one raw parent, so every cycle is found by walking up from its members once.
const effectiveParents = (view: LibraryView): Map<Id, Id | null> => {
  const parents = new Map<Id, Id | null>()
  const walking = new Set<Id>()
  for (const start of view.nodes.keys()) {
    const path: Id[] = []
    let id: Id | null = start
    while (id !== null && !parents.has(id) && !walking.has(id)) {
      walking.add(id)
      path.push(id)
      id = rawParent(view, id)
    }
    if (id !== null && walking.has(id)) {
      const cycle = path.slice(path.indexOf(id))
      parents.set(cycle.reduce((a, b) => (b < a ? b : a)), null)
    }
    for (const member of path) {
      walking.delete(member)
      if (!parents.has(member)) parents.set(member, rawParent(view, member))
    }
  }
  return parents
}

const treeOf = (view: LibraryView): Tree => {
  const cached = trees.get(view)
  if (cached) return cached
  const parents = effectiveParents(view)
  const children = new Map<Id | null, Node[]>()
  for (const id of [...view.nodes.keys()].sort()) {
    const node = view.nodes.get(id)
    const parentId = parents.get(id) ?? null
    const siblings = children.get(parentId)
    if (!node) continue
    if (siblings) siblings.push(node)
    else children.set(parentId, [node])
  }
  const tree = { parents, children }
  trees.set(view, tree)
  return tree
}

/** The parent a node is drawn under: its own when that names an existing folder outside a cycle, else the root. */
export const parentOf = (view: LibraryView, id: Id): Id | null => treeOf(view).parents.get(id) ?? null

/** The nodes drawn under `parentId`, ordered by id. */
export const childrenOf = (view: LibraryView, parentId: Id | null): readonly Node[] =>
  treeOf(view).children.get(parentId) ?? []

/** The node and its ancestors, the topmost first. Empty for a missing id. */
export const pathOf = (view: LibraryView, id: Id): Node[] => {
  const path: Node[] = []
  for (let current: Id | null = id; current !== null; current = parentOf(view, current)) {
    const node = view.nodes.get(current)
    if (!node) break
    path.push(node)
  }
  return path.reverse()
}

/** The folder at `path`, a live one, `null` for the root and `undefined` where there is none. */
export const folderAt = (view: LibraryView, path: string): Id | null | undefined => {
  let at: Id | null = null
  for (const name of path === '' ? [] : path.split('/')) {
    const folder: Node | undefined = childrenOf(view, at).find(node => !isFile(node) && node.name === name && node.trashedAt === null)
    if (!folder) return undefined
    at = folder.id
  }
  return at
}

export const isTrashed = (view: LibraryView, id: Id | null): boolean =>
  id !== null && pathOf(view, id).some(node => node.trashedAt !== null)

/** The existing nodes among `ids` and all their descendants, each once. */
export const subtreeOf = (view: LibraryView, ids: readonly Id[]): Id[] => {
  const seen = new Set<Id>()
  const queue = ids.filter(id => view.nodes.has(id))
  for (let index = 0; index < queue.length; index++) {
    const id = queue[index]
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    for (const child of childrenOf(view, id)) queue.push(child.id)
  }
  return [...seen]
}

export const trashRoots = (view: LibraryView): Node[] =>
  [...view.nodes.values()].filter(node => node.trashedAt !== null && !isTrashed(view, parentOf(view, node.id)))

export const expiredTrash = (view: LibraryView, now: number): Node[] =>
  trashRoots(view).filter(node => node.trashedAt !== null && now - node.trashedAt >= TRASH_RETENTION_MS)
