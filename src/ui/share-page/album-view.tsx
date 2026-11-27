import type { ShareManifest } from '../../domain/types'
import type { GridItem } from '../photos/tile'
import type { ThumbSource } from '../photos/use-thumb'
import type { Objects } from './objects'

import { useMemo, useState } from 'react'

import { dayAt, dayLabel } from '../photos/labels'
import { aspectOf } from '../photos/layout'
import PhotoGrid from '../photos/photo-grid'
import { readSealed } from './objects'

type Props = { objects: Objects, manifest: ShareManifest, days: readonly { day: string, files: number[] }[], zone: number, onOpen: (item: number) => void }

/** The pictures of the link's own pack, read once, each named by `offset length`. */
const packThumbs = (objects: Objects, manifest: ShareManifest): ThumbSource => {
  const pack = manifest.pack ? readSealed(objects, manifest.pack) : Promise.reject(new Error('This link has no pictures.'))
  pack.catch(() => {})
  return async key => {
    const [offset = 0, length = 0] = key.split(' ').map(Number)
    return (await pack).subarray(offset, offset + length)
  }
}

/** An album link's files by day, as the Photos grid draws them, with nothing to select. */
const AlbumView = ({ objects, manifest, days, zone, onOpen }: Props) => {
  const [now] = useState(Date.now)
  const thumbs = useMemo(() => packThumbs(objects, manifest), [objects, manifest])
  const order = useMemo(() => days.flatMap(day => day.files), [days])
  const items = useMemo(() => order.flatMap((index): GridItem[] => {
    const file = manifest.files[index]
    return file ? [{ id: String(index), name: file.name, starred: false, media: file.media, tint: file.thumb?.tint, thumb: file.thumb && `${file.thumb.offset} ${file.thumb.length}` }] : []
  }), [manifest, order])
  const groups = useMemo(() => {
    const today = dayAt(now, zone)
    return days.map(day => ({ day: day.day, label: dayLabel(day.day, today), aspects: day.files.map(index => aspectOf(manifest.files[index]?.media)) }))
  }, [days, manifest, now, zone])

  return (
    <PhotoGrid
      label={manifest.name}
      items={items}
      groups={groups}
      thumbs={thumbs}
      scrubber
      onOpen={at => {
        const index = order[at]
        if (index !== undefined) onOpen(index)
      }}
      empty="This album is empty"
    />
  )
}

export default AlbumView
