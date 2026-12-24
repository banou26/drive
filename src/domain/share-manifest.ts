import type { Fields } from './check'
import type { Content, FileNode, FolderNode, Id, LibraryView, Media, Share, ShareFile, ShareManifest } from './types'

import { FKN_LOCATOR, hasExactly, isCount, isFields, isMedia, isObjectRef, KEY, matches, TINT } from './check'
import { safeName, validName } from './name'
import { albumItems } from './photos'
import { childrenOf, isTrashed, parentOf } from './tree'
import { FKN_BACKEND, isFile, SHARE_MAX_FILES } from './types'

/** What a link names: a folder link's folders, the shared folder first and each after its parent, and the files. */
export type Picked = { folders: FolderNode[], files: FileNode[] }

export type Thumb = NonNullable<ShareFile['thumb']>

/** The folder and every untrashed folder and file under it, nothing when it is missing or in the trash. */
export const filesOfFolder = (view: LibraryView, folderId: Id): Picked => {
  const root = view.nodes.get(folderId)
  if (!root || isFile(root) || isTrashed(view, folderId)) return { folders: [], files: [] }
  const folders: FolderNode[] = [root]
  const files: FileNode[] = []
  for (let index = 0; index < folders.length; index++) {
    for (const child of childrenOf(view, folders[index]?.id ?? null)) {
      if (child.trashedAt !== null) continue
      if (isFile(child)) files.push(child)
      else folders.push(child)
    }
  }
  return { folders, files }
}

export const filesOfAlbum = (view: LibraryView, albumId: Id): Picked => ({ folders: [], files: albumItems(view, albumId) })

const OF_LINK = '_link_'
const OF_CHANGE = '_v_'

/**
 * A new id for a copy of a content that one link alone hands out: a photo or video without where it was taken, or a file
 * that nothing else keeps on FKN. It is a content of its own, with an FKN copy and no file, and its id says whose copy it
 * is. It is needed only as long as a file has the original, or what that was changed to, and the link lives.
 */
export const linkCopyId = (contentId: Id): Id => `${contentId}${OF_LINK}${crypto.randomUUID().slice(0, 8)}`

/** The content that a link's own copy was made of, `null` for any other content. */
export const originalOf = (contentId: Id): Id | null => {
  const at = contentId.indexOf(OF_LINK)
  return at < 0 ? null : contentId.slice(0, at)
}

/** What the ids of all contents begin with that a file has had since it was made, and of the copies for links to them. */
export const firstOf = (contentId: Id): Id => contentId.split(/_(?:link|v)_/)[0] ?? contentId

/**
 * The id for the content of a file whose bytes a person changed. `tag`, of 8 characters, stands for what it was and is now.
 * A link that was made before goes on opening what it did then.
 */
export const changedId = (contentId: Id, tag: string): Id => `${firstOf(contentId)}${OF_CHANGE}${tag}`

/** Whether the content came after the first one of its file. */
export const isChange = (contentId: Id): boolean => contentId.includes(OF_CHANGE)

/** The content the link of a file opens. */
export const linkedOf = (file: FileNode): Id => file.linkCopy ?? file.contentId

/** The FKN copy a link hands out for a content. */
export const fknCopy = (view: LibraryView, contentId: Id): { locator: string, key: string } | null => {
  const content = view.contents.get(contentId)
  const replica = content?.replicas.find(each => each.backendId === FKN_BACKEND)
  return content && replica ? { locator: replica.locator, key: replica.key ?? content.key } : null
}

/** The one a new link can hand out: not that of a content which is switched off on FKN, since it is on its way out. */
export const lastingCopy = (view: LibraryView, contentId: Id): { locator: string, key: string } | null =>
  (view.contents.get(contentId)?.omitted?.includes(FKN_BACKEND) ? null : fknCopy(view, contentId))

/** A photo or video, by what Drive read of it or only by its type, like a camera's raw file. */
export const isPhoto = (content: Content | undefined): boolean =>
  content !== undefined && (content.media !== undefined || /^(?:image|video)\//.test(content.mime))

/**
 * Whether the link of a file, a folder or an album includes places: the person chose so, or it opens a photo that says
 * where it was taken, as far as Drive has read, like a link from before there was a choice.
 */
export const includesPlaces = (view: LibraryView, link: FileNode | Share): boolean => {
  const [isChosen, opened] = 'exposed' in link ? [link.places, link.exposed.map(([id]) => id)] : [link.sharedPlaces, [linkedOf(link)]]
  return isChosen === true || opened.some(id => view.contents.get(id)?.media?.place !== undefined)
}

/** What a photo or video says about itself, but for where it was taken. */
export const withoutPlace = ({ place: _place, ...media }: Media): Media => media

export const linkName = (name: string): string => validName(name) ?? safeName(name)

/**
 * The manifest of `picked`. `copies` holds what the link hands out for a content in place of its FKN copy, which every
 * other one needs. `thumbs` places a content's picture in the link's own pack.
 */
export const buildManifest = (view: LibraryView, options: {
  kind: ShareManifest['kind']
  name: string
  madeAt: number
  picked: Picked
  pack: ShareManifest['pack']
  thumbs: ReadonlyMap<Id, Thumb>
  copies: ReadonlyMap<Id, { locator: string, key: string }>
  places: boolean
}): ShareManifest => {
  const { kind, picked, thumbs, copies, places } = options
  const indexes = new Map(picked.folders.map((folder, index) => [folder.id, index]))
  const folderOf = (id: Id) => indexes.get(parentOf(view, id) ?? '') ?? -1
  const files = picked.files.map((file): ShareFile => {
    const copy = copies.get(file.contentId) ?? fknCopy(view, file.contentId)
    const content = view.contents.get(file.contentId)
    if (!copy || !content) throw new Error(`The file "${file.name}" has no copy a link can reach.`)
    const thumb = thumbs.get(content.id)
    return {
      name: linkName(file.name),
      folder: kind === 'album' ? -1 : folderOf(file.id),
      size: content.size,
      modifiedAt: file.modifiedAt,
      locator: copy.locator,
      key: copy.key,
      ...(content.media ? { media: places ? content.media : withoutPlace(content.media) } : {}),
      ...(thumb ? { thumb } : {}),
    }
  })
  return {
    v: 1,
    kind,
    name: linkName(options.name),
    madeAt: options.madeAt,
    folders: picked.folders.map((folder, index) => ({ name: linkName(folder.name), parent: index === 0 ? -1 : folderOf(folder.id) })),
    files,
    pack: options.pack,
    ...(places ? { places } : {}),
  }
}

export const encodeManifest = (manifest: ShareManifest): Uint8Array<ArrayBuffer> => new TextEncoder().encode(JSON.stringify(manifest))

const isName = (value: unknown) => typeof value === 'string' && validName(value) === value

const isThumb = (value: unknown) =>
  isFields(value) && hasExactly(value, ['offset', 'length', 'tint']) && isCount(value.offset) && isCount(value.length) && matches(TINT)(value.tint)

const isFolders = (value: unknown, kind: unknown) =>
  Array.isArray(value) && (kind === 'album' ? value.length === 0 : value.length > 0) && value.length <= SHARE_MAX_FILES
  && value.every((folder: unknown, index) =>
    isFields(folder) && hasExactly(folder, ['name', 'parent']) && isName(folder.name)
    && (index === 0 ? folder.parent === -1 : isCount(folder.parent) && folder.parent < index))

const isListed = (value: unknown, manifest: Fields, folders: number) =>
  isFields(value) && hasExactly(value, ['name', 'folder', 'size', 'modifiedAt', 'locator', 'key'], ['media', 'thumb'])
  && isName(value.name) && (manifest.kind === 'album' ? value.folder === -1 : isCount(value.folder) && value.folder < folders)
  && isCount(value.size) && Number.isSafeInteger(value.modifiedAt) && matches(FKN_LOCATOR)(value.locator) && matches(KEY)(value.key)
  && (value.media === undefined || isMedia(value.media))
  && (value.thumb === undefined || (manifest.pack !== null && isThumb(value.thumb)))

const isManifest = (value: unknown): value is ShareManifest =>
  isFields(value) && hasExactly(value, ['v', 'kind', 'name', 'madeAt', 'folders', 'files', 'pack'], ['places'])
  && value.v === 1 && (value.kind === 'folder' || value.kind === 'album') && isName(value.name) && isCount(value.madeAt)
  && (value.pack === null || isObjectRef(value.pack)) && (value.places === undefined || value.places === true)
  && isFolders(value.folders, value.kind)
  && Array.isArray(value.files) && value.files.length <= SHARE_MAX_FILES
  && value.files.every((file: unknown) => isListed(file, value, (value.folders as unknown[]).length))

/** The manifest in `bytes`, or `null` unless every field is well formed. The bytes come from a link, so nothing is trusted. */
export const decodeManifest = (bytes: Uint8Array): ShareManifest | null => {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return isManifest(value) ? value : null
  } catch {
    return null
  }
}

const exposures = new WeakMap<LibraryView, ReadonlyMap<Id, ReadonlySet<Id>>>()

/**
 * The contents a live link names, each with the ids of the links naming it: a shared file names the content its link
 * opens, and a folder or album link that is not ending each copy it listed while that is still the content's FKN copy.
 */
export const exposure = (view: LibraryView): ReadonlyMap<Id, ReadonlySet<Id>> => {
  const cached = exposures.get(view)
  if (cached) return cached
  const named = new Map<Id, Set<Id>>()
  const add = (contentId: Id, by: Id) => {
    const set = named.get(contentId) ?? new Set()
    set.add(by)
    named.set(contentId, set)
  }
  for (const node of view.nodes.values()) if (isFile(node) && node.sharedAt !== null) add(linkedOf(node), node.id)
  for (const share of view.shares.values()) {
    if (share.ending) continue
    for (const [contentId, locator] of share.exposed) if (fknCopy(view, contentId)?.locator === locator) add(contentId, share.id)
  }
  exposures.set(view, named)
  return named
}

/** Whether a live link names the content, but for that of the file `except`. */
export const isLinked = (view: LibraryView, contentId: Id, except?: Id): boolean =>
  [...exposure(view).get(contentId) ?? []].some(id => id !== except)
