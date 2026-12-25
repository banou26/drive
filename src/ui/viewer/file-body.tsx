import type { ByteSource } from '../../backends/port'
import type { Id, Thumbs } from '../../domain/types'

import { useEffect, useMemo, useState } from 'react'

import { useSession } from '../context'
import { useLatest } from '../shared/use-latest'
import Fallback from './fallback'
import Preview from './preview'

type Props = {
  id: Id
  name: string
  size: number
  seek?: Thumbs['seek']
  load?: () => Promise<ByteSource>
  onDownload: () => void
}

/** The preview of one file, once its content opens. */
const FileBody = ({ id, name, size, seek, load, onDownload }: Props) => {
  const session = useSession()
  const [source, setSource] = useState<ByteSource | 'failed' | null>(null)
  const frames = useMemo(() => seek && { ...seek, read: session.thumb }, [seek, session])
  const customLoad = useLatest(load)

  useEffect(() => {
    let live = true
    const open = customLoad.current ? customLoad.current() : session.open(id)
    open.then(opened => live && setSource(opened), () => live && setSource('failed'))
    return () => {
      live = false
    }
  }, [session, id, customLoad])

  if (source === null) return <Fallback line="Loading" delayed />
  if (source === 'failed') return <Fallback line="This file cannot be opened." onDownload={onDownload} />
  return <Preview name={name} size={size} source={source} media={session.media} seek={frames} onDownload={onDownload} />
}

export default FileBody
