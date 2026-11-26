import { Redirect, useParams } from 'wouter'

import { useLibrary } from '../context'
import FilesPage from './files-page'
import { isLiveFolder } from './listing'

/** `/files` and `/files/:folderId`; an id that is not a live folder goes back to `/files`. */
const FilesRoute = () => {
  const { folderId = null } = useParams<{ folderId?: string }>()
  const { view } = useLibrary()
  if (folderId !== null && !isLiveFolder(view, folderId)) return <Redirect to="/files" replace />
  return <FilesPage folderId={folderId} />
}

export default FilesRoute
