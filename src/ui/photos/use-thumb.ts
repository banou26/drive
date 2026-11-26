import type { ByteSource } from '../../backends/port'
import type { PackSlice } from '../../domain/types'
import type { Media } from '../../transfer/media'

import { useEffect, useState } from 'react'

import { sniffInline } from '../../domain/sniff'
import { openMedia } from '../../transfer/media'
import { useSession } from '../context'

const sourceOf = (bytes: Uint8Array): ByteSource => ({
  size: bytes.length,
  read: (start, end) => new Blob([bytes.slice(start, end)]).stream(),
})

/** A url for one small picture, served by the media route while the caller is mounted. */
export const useThumb = (slice: PackSlice | undefined): string | null => {
  const session = useSession()
  const [url, setUrl] = useState<string | null>(null)
  const key = slice ? `${slice.pack} ${slice.offset} ${slice.length}` : ''

  useEffect(() => {
    if (key === '') return
    const [pack = '', offset, length] = key.split(' ')
    const slice = { pack, offset: Number(offset), length: Number(length) }
    const abort = new AbortController()
    let media: Media | null = null
    void (async () => {
      const bytes = await session.thumb(slice, abort.signal)
      const mime = sniffInline(bytes.subarray(0, 64))
      if (!mime?.startsWith('image/') || abort.signal.aborted) return
      media = await openMedia(sourceOf(bytes), mime)
      if (abort.signal.aborted) media.close()
      else setUrl(media.url)
    })().catch(() => {})
    return () => {
      abort.abort()
      media?.close()
      setUrl(null)
    }
  }, [session, key])

  return url
}
