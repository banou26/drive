import type { MediaTools } from '../../app/media'
import type { ByteSource } from '../../backends/port'
import type { ShareFile } from '../../domain/types'
import type { Objects } from './objects'

import { useEffect, useState } from 'react'

import { errorCode } from '../../platform/port'
import Fallback from '../viewer/fallback'
import Preview from '../viewer/preview'
import { openFile } from './objects'

type Props = { objects: Objects, media: MediaTools, file: ShareFile, onDownload: () => void }

/** The preview of one file a link lists, decided by its bytes. */
const LinkFile = ({ objects, media, file, onDownload }: Props) => {
  const [source, setSource] = useState<ByteSource | 'gone' | 'failed' | null>(null)

  useEffect(() => {
    let live = true
    openFile(objects, file).then(
      opened => live && setSource(opened),
      (error: unknown) => live && setSource(errorCode(error) === 'not-found' ? 'gone' : 'failed'),
    )
    return () => {
      live = false
    }
  }, [objects, file])

  if (source === null) return <Fallback line="Loading" delayed />
  if (source === 'gone') return <Fallback line="This file is no longer available." />
  if (source === 'failed') return <Fallback line="This file cannot be opened." onDownload={onDownload} />
  return (
    <Preview
      name={file.name}
      size={source.size}
      source={source}
      media={media}
      onDownload={onDownload}
      onError={error => {
        if (errorCode(error) === 'not-found') setSource('gone')
      }}
    />
  )
}

export default LinkFile
