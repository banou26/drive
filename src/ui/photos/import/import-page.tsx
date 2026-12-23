import { memo, useState } from 'react'
import { Redirect, useSearch } from 'wouter'

import { useSession } from '../../context'
import AlbumsView from './albums-view'
import PhotosView from './photos-view'

/** The person's Google Photos to import from: the library, `?view=albums`, or the album `?album=` names. */
const ImportPage = () => {
  // Made here and not on a click, so the frame code is loaded by the time Sign in has to open its window.
  const source = useSession().googlePhotos()
  const params = new URLSearchParams(useSearch())
  // Another account starts with nothing listed. Listing again, as after a failure, keeps what was.
  const [visit, setVisit] = useState(0)
  const album = params.get('album') || undefined
  if (!source) return <Redirect to="/photos" replace />
  const props = { source, onSwitch: () => setVisit(visit + 1) }
  return album === undefined && params.get('view') === 'albums'
    ? <AlbumsView key={visit} {...props} />
    : <PhotosView key={`${visit} ${album ?? ''}`} album={album} {...props} />
}

// The shell draws everything under it again on every step of an upload.
export default memo(ImportPage)
