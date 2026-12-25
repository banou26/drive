import type { MediaTools } from '../../app/media'
import type { ShareManifest } from '../../domain/types'
import type { Objects } from './objects'

import { Download } from 'lucide-react'

import { withoutPlace } from '../../domain/share-manifest'
import { download } from '../../transfer/streams'
import IconButton from '../shared/icon-button'
import { factRows } from '../viewer/info'
import ViewerFrame from '../viewer/viewer-frame'
import LinkFile from './link-file'
import { openFile } from './objects'

type Props = {
  objects: Objects
  media: MediaTools
  manifest: ShareManifest
  /** The files it steps through, by index, in the order the list or grid shows them. */
  order: readonly number[]
  item: number
  /** An album's dark lightbox, with its Info panel. */
  album: boolean
  onShow: (item: number) => void
  onClose: () => void
}

/** One file of a link, read only, over the list it was opened from. */
const LinkViewer = ({ objects, media, manifest, order, item, album, onShow, onClose }: Props) => {
  const file = manifest.files[item]
  if (!file) return null

  const save = () =>
    void openFile(objects, file).then(source => download(file.name, { size: source.size, read: signal => source.read(0, source.size, signal) })).catch(() => {})

  return (
    <ViewerFrame
      name={file.name}
      keys={order}
      shown={item}
      isDark={album}
      info={album ? () => factRows(manifest.places || !file.media ? file : { ...file, media: withoutPlace(file.media) }) : undefined}
      actions={<IconButton icon={Download} label="Download" onClick={save} />}
      onShow={onShow}
      onClose={onClose}
    >
      <LinkFile key={item} objects={objects} media={media} file={file} onDownload={save} />
    </ViewerFrame>
  )
}

export default LinkViewer
