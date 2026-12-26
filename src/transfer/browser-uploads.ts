import type { Id } from '../domain/types'
import type { Planned } from './plan'
import type { Picked, Uploads, UploadsOptions, UploadsView } from './uploads'

import { pageChannel } from '../library/browser'
import { lockName } from './browser'
import { needsServicePage } from './policy'
import { createUploads } from './uploads'

type Files = [Id, File][]
type Offer = { from: string, files: Files, primary: string, ticket?: string, parents?: Id[] }
type Command = 'resume' | 'clear' | { cancel: Id } | { retry: Id } | { provide: File[] }
type Message =
  | { watching: string }
  | { owner: string, view: UploadsView }
  | Offer
  | { forTab?: string, copies: Files }
  | { received: string, by: string }
  | { forget: Id[] }
  | { to: string, command: Command | 'recover' }

const empty: UploadsView = { jobs: [], pause: null }
const WAIT_MS = 3_000

/** Only the journal gives a page a job. Files passed between pages stay in memory and can never start an upload by themselves. */
export const browserUploads = (options: UploadsOptions, background: boolean): Uploads => {
  if (!navigator.locks || !('BroadcastChannel' in globalThis)) return createUploads(options)
  const { library, tabId, journal } = options
  const listeners = new Set<() => void>()
  const files = new Map<Id, File>()
  const watching = new Set<string>()
  const receipts = new Map<string, (by: string | null) => void>()
  const controller = new AbortController()
  const { signal } = controller
  let channel: ReturnType<typeof pageChannel<Message>> | undefined
  let disconnect: (() => void) | undefined
  let owner: string | null = null
  let remote = empty
  let current = empty
  let pending = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const canUpload = () => !needsServicePage(library.view())
  const post = (message: Message) => {
    if (!signal.aborted) channel?.post(message)
  }
  const send = (command: Command | 'recover') => {
    if (owner) post({ to: owner, command })
  }
  const report = () => {
    clearTimeout(timer)
    timer = undefined
    const { jobs, pause } = local.view()
    post({ owner: tabId, view: { jobs: jobs.map(job => ({ ...job, stored: null })), pause } })
  }
  const publish = () => {
    const here = local.view()
    current = remote.jobs.length ? {
      jobs: [...here.jobs, ...remote.jobs].sort((a, b) => a.addedAt - b.addedAt),
      pause: here.pause ?? remote.pause,
    } : here
    const ended: Id[] = []
    for (const job of current.jobs) {
      if ((job.phase === 'done' || job.phase === 'cancelled') && files.delete(job.id)) ended.push(job.id)
    }
    if (ended.length && !background && owner) post({ forget: ended })
    if (background && watching.size) timer ??= setTimeout(report, 100)
    if (background && !watching.size && here.jobs.some(job => job.phase === 'done' || job.phase === 'cancelled')) local.clearFinished()
    for (const listener of listeners) listener()
  }

  // Two pages can notice the same closed tab. Keep the lock from the journal read through saving the new owner.
  const alone = (run: () => Promise<void>) => navigator.locks.request(`drive:recover:${library.libraryId()}`, { signal }, run)
  const recover = () => alone(async () => {
    if (!signal.aborted && (!background || canUpload())) await local.recover(files)
  }).catch(() => {})

  const watch = (id: string) => {
    if (watching.has(id)) return
    watching.add(id)
    void navigator.locks.request(lockName(id), { mode: 'shared', signal }, () => {}).then(async () => {
      watching.delete(id)
      if (signal.aborted || (!background && owner !== id)) return
      if (!background) {
        owner = null
        remote = empty
        publish()
      } else if (!watching.size) local.clearFinished()
      await recover()
    }).catch(() => {})
  }

  const offer = (selection: Files, ticket?: string, parents?: Id[]) => {
    post({ from: tabId, files: selection, primary: library.view().storage.primary, ticket, parents })
  }
  const receiveFiles = ({ from, files: sent, ticket, parents, primary }: Offer) => {
    if (!canUpload() || primary !== library.view().storage.primary) return
    watch(from)
    for (const [id, file] of sent) files.set(id, file)
    if (!ticket) return
    // A folder made by the picker arrives separately with the library edits. Until then a file would land at the root.
    const accept = () => {
      if (parents?.some(id => !library.view().nodes.has(id))) return false
      if (canUpload() && primary === library.view().storage.primary) post({ received: ticket, by: tabId })
      return true
    }
    if (accept()) return
    const stop = library.subscribe(() => {
      if (accept()) {
        clearTimeout(timeout)
        stop()
      }
    })
    const timeout = setTimeout(stop, WAIT_MS)
  }
  const handOff = async (planned: readonly Planned[]) => {
    const selection: Files = planned.map(({ job, file }) => [job.id, file])
    for (const [id, file] of selection) files.set(id, file)
    if (!owner || !canUpload() || signal.aborted) return false
    const ticket = crypto.randomUUID()
    const { promise, resolve } = Promise.withResolvers<string | null>()
    receipts.set(ticket, resolve)
    const timeout = setTimeout(() => resolve(null), WAIT_MS)
    try {
      offer(selection, ticket, [...new Set(planned.flatMap(({ job }) => job.parentId ?? []))])
      const by = await promise
      if (!by) return false
      let given = false
      await alone(async () => {
        if (by === owner && !signal.aborted && canUpload()) given = await journal.assign(planned, by)
      })
      if (given) send('recover')
      return given
    } catch {
      return false
    } finally {
      clearTimeout(timeout)
      receipts.delete(ticket)
    }
  }

  const local = createUploads({
    ...options,
    handOff: background ? undefined : handOff,
    onRecoveredFile: (id, file) => {
      if (files.has(id)) return
      files.set(id, file)
      if (background) post({ copies: [[id, file]] })
      else if (owner && canUpload()) offer([[id, file]])
    },
  })
  local.subscribe(publish)
  const receive = (message: Message) => {
    if (signal.aborted) return
    if ('owner' in message) {
      if (background) return
      if (owner !== message.owner) {
        owner = message.owner
        watch(owner)
        post({ watching: tabId })
        if (files.size && canUpload()) offer([...files])
      }
      const done = (view: UploadsView) => view.jobs.filter(job => job.phase === 'done').length
      if (done(message.view) > done(remote)) void options.refreshQuota().catch(() => {})
      remote = message.view
      publish()
    } else if ('copies' in message) {
      if (!message.forTab || message.forTab === tabId) for (const [id, file] of message.copies) files.set(id, file)
    } else if ('received' in message) {
      receipts.get(message.received)?.(message.by)
    } else if ('forget' in message) {
      for (const id of message.forget) files.delete(id)
    } else if (!background && 'files' in message && owner) {
      for (const [id, file] of message.files) files.set(id, file)
    } else if (background) {
      if ('watching' in message) {
        if (watching.has(message.watching)) return
        watch(message.watching)
        if (files.size) post({ forTab: message.watching, copies: [...files] })
        report()
      } else if ('files' in message) {
        receiveFiles(message)
      } else if (message.to === tabId) {
        const action = message.command
        if (action === 'recover') void recover()
        else if (action === 'clear') local.clearFinished()
        else if (action === 'resume') void options.refreshQuota().catch(() => {}).then(local.resume)
        else if ('cancel' in action) local.cancel(action.cancel)
        else if ('retry' in action) local.retry(action.retry)
        else local.provide(action.provide.map(file => ({ file, path: [] })))
      }
    }
  }

  const isRemote = (id: Id) => remote.jobs.some(job => job.id === id)
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    view: () => current,
    recover: async () => {
      if (signal.aborted) return
      if (!channel) {
        channel = pageChannel(`drive:uploads:${library.libraryId()}`)
        disconnect = channel.listen(receive)
        if (background) report()
        else post({ watching: tabId })
      }
      await recover()
    },
    add: async (picked, parentId) => {
      pending++
      try {
        await local.add(picked, parentId)
      } finally {
        pending--
      }
    },
    busy: () => pending > 0 || local.busy(),
    cancel: id => isRemote(id) ? send({ cancel: id }) : local.cancel(id),
    retry: id => isRemote(id) ? send({ retry: id }) : local.retry(id),
    provide: (picked: readonly Picked[]) => {
      local.provide(picked)
      if (remote.jobs.some(job => job.phase === 'needs-file')) send({ provide: picked.map(pick => pick.file) })
    },
    resume: () => {
      local.resume()
      if (remote.pause) send('resume')
    },
    clearFinished: () => {
      local.clearFinished()
      send('clear')
    },
    close: () => {
      controller.abort()
      clearTimeout(timer)
      for (const resolve of receipts.values()) resolve(null)
      disconnect?.()
      files.clear()
      local.close()
      listeners.clear()
    },
  }
}
