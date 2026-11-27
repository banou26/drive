import type { Platform } from '../../platform/port'

import { useState } from 'react'

import { parseShare } from '../../domain/share-codec'
import FileShare from './file-share'
import LinkShare from './link-share'

/** What a share link opens: one file, or the list of a folder or an album. */
const SharePage = ({ objects }: { objects: Platform['objects'] }) => {
  const [link] = useState(() => parseShare(location.pathname, location.hash))
  return link && link.kind !== 'file' ? <LinkShare objects={objects} link={link} /> : <FileShare objects={objects} link={link} />
}

export default SharePage
