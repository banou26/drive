import type { FileNode, Id } from '../../domain/types'

import { css } from '@emotion/react'
import { useState } from 'react'

import AddToAlbumDialog from '../albums/add-to-album-dialog'
import { useSession } from '../context'
import SelectionBar from '../files/selection-bar'
import Button from '../shared/button'
import ShareDialog from '../sharing/share-dialog'

export const BAR_HEIGHT = 44

export const barStyle = css`
  height: ${BAR_HEIGHT}px;
  padding: 0 8px 0 16px;
`

type Props = {
  chosen: readonly FileNode[]
  onClear: () => void
  run: (work: Promise<unknown>) => void
  /** The album the selection is shown in, which swaps adding for removing and choosing the cover. */
  album?: Id
}

/** What can be done with the selected photos. */
const PhotoBar = ({ chosen, onClear, run, album }: Props) => {
  const session = useSession()
  const [open, setOpen] = useState<'album' | 'share' | null>(null)
  const ids = chosen.map(node => node.id)
  const favorite = chosen.length > 0 && chosen.every(node => node.starred)
  const single = chosen.length === 1 ? chosen[0] : undefined
  const thenClear = (work: Promise<unknown>) => {
    onClear()
    run(work)
  }

  return (
    <>
      <SelectionBar count={chosen.length} extra={barStyle} onClear={onClear}>
        {album === undefined ? <Button kind="quiet" onClick={() => setOpen('album')}>Add to album</Button> : (
          <>
            <Button kind="quiet" onClick={() => thenClear(session.albums.take(album, ids))}>Remove from album</Button>
            {single ? <Button kind="quiet" onClick={() => thenClear(session.albums.setCover(album, single.id))}>Set as cover</Button> : null}
          </>
        )}
        <Button kind="quiet" onClick={() => run(session.actions.star(ids, !favorite))}>{favorite ? 'Unfavorite' : 'Favorite'}</Button>
        <Button kind="quiet" onClick={() => run(session.download.selection(ids))}>Download</Button>
        {album === undefined && single ? <Button kind="quiet" onClick={() => setOpen('share')}>Share</Button> : null}
        <Button kind="quiet" onClick={() => thenClear(session.actions.trash(ids))}>Move to trash</Button>
      </SelectionBar>
      {open === 'album' ? <AddToAlbumDialog ids={ids} onClose={() => setOpen(null)} onAdded={onClear} /> : null}
      {open === 'share' && single ? <ShareDialog id={single.id} onClose={() => setOpen(null)} /> : null}
    </>
  )
}

export default PhotoBar
