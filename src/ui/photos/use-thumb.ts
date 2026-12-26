import type { ByteSource } from '../../backends/port'
import type { PackSlice } from '../../domain/types'
import type { Media } from '../../transfer/media'

import { useEffect, useMemo, useState } from 'react'

import { sniffInline } from '../../domain/sniff'
import { openMedia } from '../../transfer/media'
import { useSession } from '../context'

/** The bytes of the small picture `key` names. */
export type ThumbSource = (key: string, signal: AbortSignal) => Promise<Uint8Array>

const sourceOf = (bytes: Uint8Array): ByteSource => ({
  size: bytes.length,
  read: (start, end) => new Blob([bytes.slice(start, end)]).stream(),
})

export const sliceKey = (slice: PackSlice): string => `${slice.pack} ${slice.offset} ${slice.length}`

/** The library's pictures, named by `sliceKey`. */
export const useLibraryThumbs = (): ThumbSource => {
  const session = useSession()
  return useMemo(() => (key: string, signal: AbortSignal) => {
    const [pack = '', offset, length] = key.split(' ')
    return session.thumb({ pack, offset: Number(offset), length: Number(length) }, signal)
  }, [session])
}

/**
 * A url for one small picture, served by the media route while the caller is mounted. Another `source` is asked for a
 * picture that is not here yet, and leaves one that is.
 */
export const useThumb = (key: string | undefined, source: ThumbSource): string | null => {
  const [url, setUrl] = useState<string | null>(null)
  const [asked, setAsked] = useState(() => source)
  if (url === null && asked !== source) setAsked(() => source)

  useEffect(() => {
    if (key === undefined) return
    const abort = new AbortController()
    let media: Media | null = null
    void (async () => {
      const bytes = await asked(key, abort.signal)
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
  }, [asked, key])

  return url
}
