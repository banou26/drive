import type { FileNode, Id } from '../../domain/types'

import { css } from '@emotion/react'
import { useState } from 'react'

import AddToAlbumDialog from '../albums/add-to-album-dialog'
import { useSession } from '../context'
import SelectionBar from '../files/selection-bar'
import { useTrash } from '../files/use-trash'
import ShareDialog from '../sharing/share-dialog'

export const BAR_HEIGHT = 54

export const barStyle = css`
  height: ${BAR_HEIGHT}px;
  padding: 0 16px;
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
  const trash = useTrash()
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
      <SelectionBar
        count={chosen.length}
        extra={barStyle}
        onClear={onClear}
        actions={[
          ...(album === undefined ? [{ label: 'Add to album', run: () => setOpen('album') }] : [
            { label: 'Remove from album', run: () => thenClear(session.albums.take(album, ids)) },
            ...(single ? [{ label: 'Set as cover', run: () => thenClear(session.albums.setCover(album, single.id)) }] : []),
          ]),
          { label: favorite ? 'Unfavorite' : 'Favorite', run: () => run(session.actions.star(ids, !favorite)) },
          { label: 'Download', run: () => run(session.download.selection(ids)) },
          ...(album === undefined && single ? [{ label: 'Share', run: () => setOpen('share') }] : []),
          { label: 'Move to trash', run: () => thenClear(trash(ids)) },
        ]}
      />
      {open === 'album' ? <AddToAlbumDialog ids={ids} onClose={() => setOpen(null)} onAdded={onClear} /> : null}
      {open === 'share' && single ? <ShareDialog id={single.id} onClose={() => setOpen(null)} /> : null}
    </>
  )
}

export default PhotoBar
