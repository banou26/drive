import type { ComponentType } from 'react'

import { useEffect, useState } from 'react'
import { Redirect, useParams } from 'wouter'

import Fallback from '../viewer/fallback'
import PhotosPage from './photos-page'

const ImportSlot = () => {
  const [Page, setPage] = useState<ComponentType | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let live = true
    import('./import/import-page').then(module => live && setPage(() => module.default), () => live && setFailed(true))
    return () => {
      live = false
    }
  }, [])

  if (Page) return <Page />
  return failed ? <Fallback line="That did not work. Try again." /> : <Fallback line="Loading" delayed />
}

/** `/photos`, and `/photos/import` to import from Google Photos. Anything else goes back to `/photos`. */
const PhotosRoute = () => {
  const { source } = useParams<{ source?: string }>()
  if (source === undefined) return <PhotosPage />
  return source === 'import' ? <ImportSlot /> : <Redirect to="/photos" replace />
}

export default PhotosRoute
