import type { Id } from '../../domain/types'

import { Link2 } from 'lucide-react'
import { useState } from 'react'

import { parseCrawledFileId } from '../../domain/crawl'
import { includesPlaces } from '../../domain/share-manifest'
import { isFile } from '../../domain/types'
import { useLibrary, useSession } from '../context'
import { fileNode } from '../files/unified'
import Button from '../shared/button'
import Checkbox from '../shared/checkbox'
import { PLACES_INCLUDED } from '../shared/format'
import { makeFailure, offersPlaces } from './links'
import { linkOf } from './share-link'
import SharePanel from './share-panel'
import { once, stopFailure, stopSharing, useRunning } from './stopping'

/** A file that Drive only lists becomes one of Drive once it gets a link. */
const ShareDialog = ({ id: opened, onClose, social }: { id: Id, onClose: () => void, social?: boolean }) => {
  const session = useSession()
  const [id, setId] = useState(opened)
  const listed = parseCrawledFileId(id)
  const { view } = useLibrary()
  const running = useRunning()
  const stopping = running.has(id)
  const creating = running.has(`share:${opened}`)
  const link = linkOf(view, id)
  const node = listed ? fileNode(id, listed.path.slice(listed.path.lastIndexOf('/') + 1), 0) : view.nodes.get(id)
  const file = node && isFile(node) ? node : null
  const [places, setPlaces] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const create = () => {
    setError(null)
    once(`share:${opened}`, async () => {
      const [taken = id] = listed ? await session.listed.take([{ ...listed, folder: false }]) : []
      setId(taken)
      await session.share(taken, { places })
    }).catch((failure: unknown) => setError(makeFailure(failure)))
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
      summary={file && link && includesPlaces(view, file) ? PLACES_INCLUDED : undefined}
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
