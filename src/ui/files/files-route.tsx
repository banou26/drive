import { Redirect, useParams, useSearch } from 'wouter'

import { normalizeCrawlPath } from '../../domain/crawl'
import { folderAt } from '../../domain/tree'
import { useLibrary } from '../context'
import FilesPage from './files-page'
import { isLiveFolder } from './listing'

/**
 * `/files`, `/files/:folderId` and `/files?path=...` for a folder of added storage. An id that is not a live folder goes
 * back to `/files`, and a path that Drive has a folder at goes to that one, which lists what is on the storage too.
 */
const FilesRoute = () => {
  const { folderId = null } = useParams<{ folderId?: string }>()
  const { view } = useLibrary()
  const params = new URLSearchParams(useSearch())
  if (folderId !== null && !isLiveFolder(view, folderId)) return <Redirect to="/files" replace />
  const path = folderId === null ? normalizeCrawlPath(params.get('path') ?? '') : null
  const own = path === null ? null : folderAt(view, path)
  if (own) {
    params.delete('path')
    return <Redirect to={`/files/${own}${params.size > 0 ? `?${params}` : ''}`} replace state={history.state} />
  }
  return <FilesPage folderId={folderId} />
}

export default FilesRoute
