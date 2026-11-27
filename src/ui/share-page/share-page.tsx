import type { Platform } from '../../platform/port'

import { useEffect, useState } from 'react'

import { createMediaWorker } from '../../app/media'
import { parseShare } from '../../domain/share-codec'
import FileShare from './file-share'
import LinkShare from './link-share'

/** What a share link opens: one file, or the list of a folder or an album. Its media worker starts only when a file needs it. */
const SharePage = ({ objects }: { objects: Platform['objects'] }) => {
  const [link] = useState(() => parseShare(location.pathname, location.hash))
  const [media] = useState(createMediaWorker)
  useEffect(() => () => media.close(), [media])
  return link && link.kind !== 'file'
    ? <LinkShare objects={objects} link={link} media={media} />
    : <FileShare objects={objects} link={link} media={media} />
}

export default SharePage
