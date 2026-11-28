import type { BackendEntry, Content, LibraryView } from './types'

import { FKN_BACKEND } from './types'

/** Short display metadata for a configured storage provider. */
export type ProviderInfo = { id: string, tag: string, name: string }

const SITE_TAGS: Readonly<Record<string, string>> = {
  'google-drive': 'gdrive',
  onedrive: 'onedrive',
  mega: 'mega',
  dropbox: 'dropbox',
}

/** Short badge label for a storage entry, or `'fkn'` for `null` (FKN Storage). */
export const providerTagOf = (entry: BackendEntry | null): string => {
  if (!entry) return FKN_BACKEND
  return entry.kind === 'site' ? (SITE_TAGS[entry.provider] ?? entry.provider) : entry.kind
}

const byProviderName = (a: BackendEntry, b: BackendEntry) =>
  a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/** Resolves `id` (`FKN_BACKEND` or a configured backend id) to its display info, or `null` when missing. */
export const providerInfoOf = (view: LibraryView, id: string): ProviderInfo | null => {
  if (id === FKN_BACKEND) return { id: FKN_BACKEND, tag: FKN_BACKEND, name: 'FKN Storage' }
  const entry = view.backends.get(id)
  return entry ? { id, tag: providerTagOf(entry), name: entry.name } : null
}

/** Every existing storage provider in UI order: FKN Storage first, then added storages by name. */
export const allProviders = (view: LibraryView): ProviderInfo[] => [
  { id: FKN_BACKEND, tag: FKN_BACKEND, name: 'FKN Storage' },
  ...[...view.backends.values()].sort(byProviderName).map(entry => ({
    id: entry.id,
    tag: providerTagOf(entry),
    name: entry.name,
  })),
]

/** Existing providers holding a replica of `content`, in UI provider order. */
export const contentProviders = (view: LibraryView, content: Content | undefined): ProviderInfo[] => {
  if (!content || content.replicas.length === 0) return []
  const hosted = new Set(content.replicas.map(replica => replica.backendId))
  return allProviders(view).filter(provider => hosted.has(provider.id))
}
