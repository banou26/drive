import type { GooglePhotos } from '../../../app/google-photos'
import type { ThumbSource } from '../use-thumb'

import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

/** `ended` is every page in. The last two stopped on the way there, with what came before still listed. */
export type ListingState = 'loading' | 'ended' | 'signed-out' | 'failed'

export type Page<T> = { items: readonly T[], next: string | null }

/**
 * What is listed once the pages in `found` answered. A sign-in forgets every page, so what was `listed` stays while only
 * a part of it is found again. Pages without any of it are another account's, and take its place at once.
 */
export const relisted = <T extends { key: string }>(listed: readonly T[], found: ReadonlyMap<string, T>, ended: boolean): readonly T[] => {
  const again = listed.filter(({ key }) => found.has(key)).length
  const partial = again < listed.length && (again > 0 || found.size === 0)
  return partial && !ended ? listed : [...found.values()]
}

/**
 * Every item of the pages `load` answers, each once, as they arrive. It starts over once the source is signed out or in
 * again, and on `again`, see `relisted`. `load` must stay the same function for one list. `picture` is another function
 * from then on, so what failed to load is asked for again.
 */
export const usePages = <T extends { key: string }>(source: GooglePhotos, load: (cursor: string | null) => Promise<Page<T>>) => {
  const signedOut = useSyncExternalStore(source.subscribe, source.status) === 'signed-out'
  const [turn, setTurn] = useState(0)
  const round = useMemo(() => {
    const picture: ThumbSource = (address, signal) => source.picture(address, signal)
    return { load, picture, signedOut, turn }
  }, [source, load, signedOut, turn])
  const [listing, setListing] = useState<{ items: readonly T[], state: ListingState, round: object | null }>({ items: [], state: 'loading', round: null })

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let live = true
    const found = new Map<string, T>()
    const show = (state: ListingState) => {
      clearTimeout(timer)
      timer = undefined
      if (live) setListing(({ items }) => ({ items: relisted(items, found, state === 'ended'), state, round }))
    }
    const run = async () => {
      for (let cursor: string | null = null, first = true; live && (first || cursor !== null); first = false) {
        const page: Page<T> = await round.load(cursor)
        for (const item of page.items) if (!found.has(item.key)) found.set(item.key, item)
        cursor = page.next
        // Pages the source remembers answer at once, and are drawn together.
        timer ??= setTimeout(show, 0, 'loading')
      }
      show('ended')
    }
    run().catch(() => show('failed'))
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [round])

  const state: ListingState = listing.round !== round ? 'loading' : signedOut ? 'signed-out' : listing.state
  return { items: listing.items, state, picture: round.picture, again: () => setTurn(turn + 1) }
}
