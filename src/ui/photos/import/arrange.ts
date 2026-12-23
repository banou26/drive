import type { GooglePhoto } from '../../../app/google-photos'
import type { Media } from '../../../domain/types'
import type { Group } from '../layout'
import type { GridItem } from '../tile'

import { dayKey } from '../../../domain/photos'
import { dayLabel } from '../labels'
import { aspectOf } from '../layout'

type Drawn = { photo: GooglePhoto, item: GridItem, day: string, aspect: number }

const known = new WeakMap<GooglePhoto, Drawn>()

// Remembered, as every page that arrives arranges the whole list again and 20,000 days take longer than a frame.
const drawnOf = (photo: GooglePhoto): Drawn => {
  const cached = known.get(photo)
  if (cached) return cached
  const { key, name, picture, durationMs, takenAt, zone, width, height } = photo
  const media: Media = { kind: durationMs === undefined ? 'image' : 'video', takenAt, zone, width, height, durationMs: durationMs || undefined }
  const item: GridItem = { id: key, name, starred: photo.favorite === true, media, thumb: picture }
  const drawn = { photo, item, day: dayKey(media, zone), aspect: aspectOf(media) }
  known.set(photo, drawn)
  return drawn
}

/** `photos[i]` is the photo of `items[i]`. */
export type Arranged = { photos: GooglePhoto[], items: GridItem[], groups: Group[] }

/** What the grid draws of `photos`: day by day, in the order each day first appears, or as they come without `today`. */
export const arrange = (photos: readonly GooglePhoto[], today?: string): Arranged => {
  const days = new Map<string, Drawn[]>()
  for (const photo of photos) {
    const drawn = drawnOf(photo)
    const day = today === undefined ? '' : drawn.day
    const list = days.get(day)
    if (list) list.push(drawn)
    else days.set(day, [drawn])
  }
  const all = [...days.values()].flat()
  return {
    photos: all.map(drawn => drawn.photo),
    items: all.map(drawn => drawn.item),
    groups: [...days].map(([day, list]) =>
      ({ day, label: today === undefined ? null : dayLabel(day, today), aspects: list.map(drawn => drawn.aspect) })),
  }
}
