import type { Library } from '../library/library'
import type { AccountInfo, FileEntry, Platform } from '../platform/port'

type Held = { account: AccountInfo, library: Library, close: () => void }

export type AppState<S> = { phase: 'loading' | 'signed-out' | 'ready', session: S | null }

export type App<S> = {
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes. */
  state: () => AppState<S>
  signIn: () => Promise<void>
  signOut: () => Promise<void>
  sync: () => Promise<void>
  close: () => void
}

/** Follows the signed-in account, with one session per account that `open` makes: a change of name closes it and opens a new one. */
export const followAccount = <S extends Held>(platform: Pick<Platform, 'account' | 'files'>, open: (account: AccountInfo) => S): App<S> => {
  const listeners = new Set<() => void>()
  let state: AppState<S> = { phase: 'loading', session: null }
  let asked = 0
  let closed = false
  let unsubscribe: (() => void) | null = null

  const set = (next: AppState<S>) => {
    state = next
    for (const listener of listeners) listener()
  }

  const apply = (account: AccountInfo | null, initialList?: () => Promise<FileEntry[] | null>) => {
    if (closed) return
    const current = state.session
    if (current && account?.name === current.account.name) return
    if (!current && !account && state.phase === 'signed-out') return
    current?.close()
    const session = account ? open(account) : null
    set({ phase: session ? 'ready' : 'signed-out', session })
    void session?.library.sync(initialList)
  }

  const read = async (): Promise<void> => {
    const turn = ++asked
    const prefetched = turn === 1 && state.phase === 'loading' && !state.session
      ? platform.files.list().catch(() => null)
      : null
    const account = await platform.account.info().catch(() => null)
    if (turn !== asked) return latest
    apply(account, account && prefetched ? () => prefetched : undefined)
  }

  let latest: Promise<void> = Promise.resolve()
  /** Resolves once the account of now is applied, by a later call when there is one. */
  const refresh = () => (latest = read())

  void refresh()
  void platform.account.onChange(() => void refresh()).then(stop => {
    if (closed) stop()
    else unsubscribe = stop
  }, () => {})

  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    state: () => state,
    signIn: async () => {
      await platform.account.login()
      await refresh()
    },
    signOut: async () => {
      await platform.account.logout()
      await refresh()
    },
    sync: async () => {
      await latest
      await state.session?.library.sync()
    },
    close: () => {
      closed = true
      unsubscribe?.()
      state.session?.close()
      listeners.clear()
    },
  }
}
