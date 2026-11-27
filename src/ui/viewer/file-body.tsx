import type { ByteSource } from '../../backends/port'
import type { Id } from '../../domain/types'

import { useEffect, useState } from 'react'

import { useSession } from '../context'
import Fallback from './fallback'
import Preview from './preview'

type Props = { id: Id, name: string, size: number, onDownload: () => void }

/** The preview of one file of the library, once its content opens. */
const FileBody = ({ id, name, size, onDownload }: Props) => {
  const session = useSession()
  const [source, setSource] = useState<ByteSource | 'failed' | null>(null)

  useEffect(() => {
    let live = true
    session.open(id).then(opened => live && setSource(opened), () => live && setSource('failed'))
    return () => {
      live = false
    }
  }, [session, id])

  if (source === null) return <Fallback line="Loading" delayed />
  if (source === 'failed') return <Fallback line="This file cannot be opened." onDownload={onDownload} />
  return <Preview name={name} size={size} source={source} media={session.media} onDownload={onDownload} />
}

export default FileBody
