import type { Id, Share } from '../../domain/types'
import type { Ending } from './links'

import { Link2 } from 'lucide-react'
import { useMemo, useState } from 'react'

import { filesOfAlbum, filesOfFolder, tellsPlace } from '../../domain/share-manifest'
import { useLibrary, useSession } from '../context'
import Button from '../shared/button'
import Checkbox from '../shared/checkbox'
import { linkSummary, PLACES_INCLUDED } from '../shared/format'
import { endFailure, endingOf, endLink, linkState, makeFailure, makeKey, makeLink, offersPlaces, stoppingText } from './links'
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
  const photos = useMemo(
    () => (kind === 'album' ? filesOfAlbum : filesOfFolder)(view, target).files.some(file => offersPlaces(view, file)),
    [view, kind, target],
  )
  const included = useMemo(() => share !== null && tellsPlace(view, share.exposed.map(([id]) => id)), [view, share])
  const [places, setPlaces] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const create = () => {
    setError(null)
    makeLink(session, kind, target, places).catch((failure: unknown) => setError(makeFailure(failure)))
  }

  const stop = (id: Id) => {
    setError(null)
    setPlaces(false)
    endLink(session, id).catch((failure: unknown) => setError(endFailure(failure)))
  }

  return (
    <SharePanel
      key={share?.id ?? 'new'}
      kind={kind}
      name={share?.name ?? (kind === 'album' ? view.albums : view.nodes).get(target)?.name ?? ''}
      link={state && 'live' in state ? session.shares.url(state.live) : null}
      summary={share
        ? `${linkSummary(share.count, share.madeAt)}${included ? ` · ${PLACES_INCLUDED}` : ''}`
        : making?.paused ? 'Upload limit reached for this hour. Keep Drive open to finish the link.' : undefined}
      social={social}
      error={error}
      option={photos && share === null && making === undefined ? <Checkbox label="Include places" checked={places} onChange={setPlaces} /> : null}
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
