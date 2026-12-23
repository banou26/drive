import type { Library } from '../library/library'
import type { AccountInfo, FileEntry, Platform } from '../platform/port'

type Held = { account: AccountInfo, library: Library, close: () => void }

/** `unreachable` before FKN has said even once who is signed in: later than that a lost connection changes nothing here. */
export type AppState<S> = { phase: 'loading' | 'unreachable' | 'signed-out' | 'ready', session: S | null }

export type App<S> = {
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes. */
  state: () => AppState<S>
  signIn: () => Promise<void>
  signOut: () => Promise<void>
  sync: () => Promise<void>
  close: () => void
}

const ASK_AGAIN_MS = 5_000

/** By FKN's id for the account, which is not always known, and else by name. */
const isSame = (a: AccountInfo, b: AccountInfo) => (a.id !== null && b.id !== null ? a.id === b.id : a.name === b.name)

/** Follows the signed-in account, with one session per account that `open` makes: another account closes it and opens a new one. */
export const followAccount = <S extends Held>(platform: Pick<Platform, 'account' | 'files'>, open: (account: AccountInfo) => S): App<S> => {
  const listeners = new Set<() => void>()
  let state: AppState<S> = { phase: 'loading', session: null }
  let asked = 0
  let again: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let unsubscribe: (() => void) | null = null

  const set = (next: AppState<S>) => {
    state = next
    for (const listener of listeners) listener()
  }

  const apply = (account: AccountInfo | null, initialList?: () => Promise<FileEntry[] | null>) => {
    if (closed) return
    const current = state.session
    if (current && account && isSame(account, current.account)) return
    if (!current && !account && state.phase === 'signed-out') return
    current?.close()
    const session = account ? open(account) : null
    set({ phase: session ? 'ready' : 'signed-out', session })
    void session?.library.sync(initialList)
  }

  const read = async (): Promise<void> => {
    const turn = ++asked
    clearTimeout(again)
    const prefetched = turn === 1 && state.phase === 'loading' && !state.session
      ? platform.files.list().catch(() => null)
      : null
    const answer = await platform.account.info().then(account => ({ account }), () => null)
    if (turn !== asked) return latest
    if (answer) return apply(answer.account, answer.account && prefetched ? () => prefetched : undefined)
    // That FKN cannot be reached does not say that nobody is signed in.
    if (closed) return
    if (state.phase === 'loading') set({ phase: 'unreachable', session: null })
    again = setTimeout(() => void refresh(), ASK_AGAIN_MS)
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
      if (state.phase === 'unreachable') void refresh()
      await latest
      await state.session?.library.sync()
    },
    close: () => {
      closed = true
      clearTimeout(again)
      unsubscribe?.()
      state.session?.close()
      listeners.clear()
    },
  }
}
