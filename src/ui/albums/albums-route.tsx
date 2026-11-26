import { Redirect, useParams } from 'wouter'

import { useLibrary } from '../context'
import AlbumPage from './album-page'
import AlbumsPage from './albums-page'

/** `/albums` and `/albums/:albumId`; an id that names no album goes back to `/albums`. */
const AlbumsRoute = () => {
  const { albumId = null } = useParams<{ albumId?: string }>()
  const { view } = useLibrary()
  if (albumId === null) return <AlbumsPage />
  const album = view.albums.get(albumId)
  return album ? <AlbumPage key={album.id} album={album} /> : <Redirect to="/albums" replace />
}

export default AlbumsRoute
