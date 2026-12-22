import type { Id } from '../domain/types'
import type { Library } from '../library/library'

/** Whether an FKN app may add files, by its key (see `domain/apps.ts`). Both resolve once that is stored. */
export type AppCommands = {
  allow: (id: Id) => Promise<void>
  /** Takes the yes back. The files it added stay, and so does its folder for the next time. */
  remove: (id: Id) => Promise<void>
}

export const createApps = (library: Library, { now }: { now: () => number }): AppCommands => ({
  allow: id => library.commit([{ e: 'app', id, g: 'allow', v: now() }]),
  remove: id => library.commit([{ e: 'app', id, g: 'allow', v: null }]),
})
