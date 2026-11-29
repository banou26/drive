import type { AccountInfo, FileEntry, Platform } from '../platform/port'
import type { Session, SessionOptions } from './session'

import { createSession } from './session'

export type AppEnv = Omit<SessionOptions, 'platform' | 'account'>

export type AppState = { phase: 'loading' | 'signed-out' | 'ready', session: Session | null }

export type App = {
  subscribe: (listener: () => void) => () => void
  /** The same object until something changes. */
  state: () => AppState
  signIn: () => Promise<void>
  signOut: () => Promise<void>
  sync: () => Promise<void>
  close: () => void
}

/** Follows the signed-in account, with one session per account: a change of name closes the session and opens a new one. */
export const createApp = (platform: Platform, env: AppEnv): App => {
  const listeners = new Set<() => void>()
  let state: AppState = { phase: 'loading', session: null }
  let asked = 0
  let closed = false
  let unsubscribe: (() => void) | null = null

  const set = (next: AppState) => {
    state = next
    for (const listener of listeners) listener()
  }

  const apply = (account: AccountInfo | null, initialList?: () => Promise<FileEntry[]>) => {
    if (closed) return
    const current = state.session
    if (current && account?.name === current.account.name) return
    if (!current && !account && state.phase === 'signed-out') return
    current?.close()
    const session = account ? createSession({ ...env, platform, account }) : null
    set({ phase: session ? 'ready' : 'signed-out', session })
    void session?.library.sync(initialList)
  }

  const refresh = async () => {
    const turn = ++asked
    const prefetched = turn === 1 && state.phase === 'loading' && !state.session
      ? platform.files.list().then(
          entries => ({ ok: true as const, entries }),
          (error: unknown) => ({ ok: false as const, error }),
        )
      : null
    const account = await platform.account.info().catch(() => null)
    if (turn === asked) {
      apply(
        account,
        account && prefetched
          ? () => prefetched.then(result => {
              if (result.ok) return result.entries
              throw result.error
            })
          : undefined,
      )
    }
  }

  env.presence.hold(env.tabId)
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
