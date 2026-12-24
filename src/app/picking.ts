import type { LibraryView, PackSlice } from '../domain/types'
import type { Channel, Library, Locks } from '../library/library'
import type { AccountInfo, Platform } from '../platform/port'
import type { Progress } from '../transfer/collection-share'
import type { Item } from './attaching'

import { createFknBackend } from '../backends/fkn'
import { FKN_BACKEND } from '../domain/types'
import { createLibrary } from '../library/library'
import { createShare } from '../transfer/collection-share'
import { createPackReader } from '../transfer/packs'
import { shareFile } from '../transfer/reshare'
import { keyOf, linkOf, linkTo, refusalOf } from './attaching'

/** What a page that only picks and links needs of an account: FKN storage and no other, and nothing that runs on its own. */
export type Picking = {
  account: AccountInfo
  library: Library
  thumb: (slice: PackSlice, signal?: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>
  /**
   * Makes the links that are missing, one after another until `signal` stops it, and answers what went wrong, by `keyOf`.
   * `onProgress` counts the links, or the files of the only one.
   */
  makeLinks: (items: readonly Item[], options: { places: boolean, signal: AbortSignal, onProgress: Progress }) => Promise<ReadonlyMap<string, unknown>>
  close: () => void
}

export const createPicking = (options: {
  platform: Pick<Platform, 'files' | 'objects'>
  account: AccountInfo
  channel?: (libraryId: string) => Channel
  locks?: Locks
  /** Milliseconds an edit waits to be stored together with others. */
  flushDelay?: number
}): Picking => {
  const { platform, account, ...libraryOptions } = options
  const library = createLibrary({ files: platform.files, ...libraryOptions })
  const backends = new Map([[FKN_BACKEND, createFknBackend(platform.objects)]])
  const parts = { library, backends: () => backends, now: Date.now }
  return {
    account,
    library,
    thumb: createPackReader({ parts }).read,
    makeLinks: async (items, { places, signal, onProgress }) => {
      const failed = new Map<string, unknown>()
      const shown = library.view()
      await library.sync()
      // Nothing tells this page what Drive's own page or another device does, and the person agreed to what they saw here.
      const seen = (view: LibraryView, item: Item) => refusalOf(view, item) ?? linkTo(view, item)?.url
      for (const item of items) if (seen(library.view(), item) !== seen(shown, item)) failed.set(keyOf(item), new Error('This has changed, so look at it again.'))
      if (failed.size > 0) return failed
      const missing = items.filter(item => linkOf(library.view(), item) === null)
      const isOne = missing.length === 1
      for (const [index, item] of missing.entries()) {
        if (signal.aborted) break
        if (!isOne) onProgress(index, missing.length)
        const { kind, target } = item
        const making = kind === 'file'
          ? shareFile(parts, target, { places })
          : createShare(parts, { kind, target, places }, (done, total, paused) => (isOne ? onProgress(done, total, paused) : onProgress(index, missing.length, paused)))
        await making.catch((error: unknown) => failed.set(keyOf(item), error))
      }
      return failed
    },
    close: library.close,
  }
}
