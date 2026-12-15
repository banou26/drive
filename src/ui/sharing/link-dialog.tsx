import type { Id, Share } from '../../domain/types'
import type { Ending } from './links'

import { Link2 } from 'lucide-react'
import { useState } from 'react'

import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import { linkSummary } from '../shared/format'
import { endFailure, endingOf, endLink, linkState, makeFailure, makeKey, makeLink, stoppingText } from './links'
import SharePanel from './share-panel'
import { useRunning } from './stopping'

const EndButton = ({ ending, onClick }: { ending: Ending, onClick: () => void }) =>
  ending !== null && ending !== 'retry'
    ? <Button disabled>{stoppingText(ending.busy)}</Button>
    : <Button onClick={onClick}>{ending === 'retry' ? 'Try again' : 'Stop sharing'}</Button>

type Props = { kind: Share['kind'], target: Id, onClose: () => void, social?: boolean }

/** The link of a folder or an album: made, copied and stopped here. */
const LinkDialog = ({ kind, target, onClose, social }: Props) => {
  const session = useSession()
  const { view } = useLibrary()
  const running = useRunning()
  const state = linkState(view, kind, target)
  const share = state && ('live' in state ? state.live : state.ending)
  const making = running.get(makeKey(kind, target))
  const [error, setError] = useState<string | null>(null)

  const create = () => {
    setError(null)
    makeLink(session, kind, target).catch((failure: unknown) => setError(makeFailure(failure)))
  }

  const stop = (id: Id) => {
    setError(null)
    endLink(session, id).catch((failure: unknown) => setError(endFailure(failure)))
  }

  return (
    <SharePanel
      key={share?.id ?? 'new'}
      kind={kind}
      name={share?.name ?? (kind === 'album' ? view.albums : view.nodes).get(target)?.name ?? ''}
      link={state && 'live' in state ? session.shares.url(state.live) : null}
      summary={share ? linkSummary(share.count, share.madeAt) : undefined}
      social={social}
      error={error}
      onClose={onClose}
    >
      {share === null ? (
        <Button kind="primary" disabled={making !== undefined} onClick={create}>
          <Link2 size={17} aria-hidden />
          {making === undefined ? 'Create link' : making ? `Preparing ${making.done} of ${making.total}` : 'Preparing'}
        </Button>
      ) : <EndButton ending={endingOf(share, running)} onClick={() => stop(share.id)} />}
    </SharePanel>
  )
}

export default LinkDialog
