import type { Id } from '../../domain/types'

import { Link2 } from 'lucide-react'
import { useState } from 'react'

import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import { messageOf } from '../shared/message'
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
  const [error, setError] = useState<string | null>(null)

  const create = () => {
    setError(null)
    once(`share:${id}`, () => session.share(id)).catch((failure: unknown) => setError(messageOf(failure)))
  }

  const stop = () => {
    setError(null)
    stopSharing(session, id).catch((failure: unknown) => setError(stopFailure(failure)))
  }

  return (
    <SharePanel key={link ?? 'new'} kind="file" name={view.nodes.get(id)?.name ?? ''} link={link} error={error} social={social} onClose={onClose}>
      {link === null
        ? <Button kind="primary" disabled={creating} onClick={create}><Link2 size={17} aria-hidden />{creating ? 'Preparing' : 'Create link'}</Button>
        : <Button disabled={stopping} onClick={stop}>{stopping ? 'Stopping' : 'Stop sharing'}</Button>}
    </SharePanel>
  )
}

export default ShareDialog
