import type { Id } from '../../domain/types'

import { Link2 } from 'lucide-react'
import { useState } from 'react'

import { linkedOf, tellsPlace } from '../../domain/share-manifest'
import { isFile } from '../../domain/types'
import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import Checkbox from '../shared/checkbox'
import { PLACES_INCLUDED } from '../shared/format'
import { makeFailure, offersPlaces } from './links'
import { linkOf } from './share-link'
import SharePanel from './share-panel'
import { once, stopFailure, stopSharing, useRunning } from './stopping'

const ShareDialog = ({ id, onClose, social }: { id: Id, onClose: () => void, social?: boolean }) => {
  const session = useSession()
  const { view } = useLibrary()
  const running = useRunning()
  const stopping = running.has(id)
  const creating = running.has(`share:${id}`)
  const link = linkOf(view, id)
  const node = view.nodes.get(id)
  const file = node && isFile(node) ? node : null
  const [places, setPlaces] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const create = () => {
    setError(null)
    once(`share:${id}`, () => session.share(id, { places })).catch((failure: unknown) => setError(makeFailure(failure)))
  }

  const stop = () => {
    setError(null)
    setPlaces(false)
    stopSharing(session, id).catch((failure: unknown) => setError(stopFailure(failure)))
  }

  return (
    <SharePanel
      key={link ?? 'new'}
      kind="file"
      name={node?.name ?? ''}
      link={link}
      summary={file && link && tellsPlace(view, [linkedOf(file)]) ? PLACES_INCLUDED : undefined}
      error={error}
      option={file && offersPlaces(view, file) && link === null && !creating ? <Checkbox label="Include places" checked={places} onChange={setPlaces} /> : null}
      social={social}
      onClose={onClose}
    >
      {link === null
        ? <Button kind="primary" disabled={creating} onClick={create}><Link2 size={17} aria-hidden />{creating ? 'Preparing' : 'Create link'}</Button>
        : <Button disabled={stopping} onClick={stop}>{stopping ? 'Stopping' : 'Stop sharing'}</Button>}
    </SharePanel>
  )
}

export default ShareDialog
