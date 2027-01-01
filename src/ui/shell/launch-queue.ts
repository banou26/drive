type Receive = (files: readonly FileSystemHandle[]) => void

type Slot = {
  receive: Receive | null
  onPending: (() => void) | null
  pending: FileSystemHandle[][]
}

const slots = new WeakMap<LaunchQueue, Slot>()

const ensureSlot = (queue: LaunchQueue, initial: Omit<Slot, 'pending'>): Slot | null => {
  const existing = slots.get(queue)
  if (existing) return existing
  const slot: Slot = { ...initial, pending: [] }
  slots.set(queue, slot)
  try {
    queue.setConsumer(params => {
      const files = params?.files
      if (!files || files.length === 0) return
      if (slot.receive) slot.receive(files)
      else {
        slot.pending.push([...files])
        slot.onPending?.()
      }
    })
  } catch {
    slots.delete(queue)
    return null
  }
  return slot
}

/**
 * Registers the app's single `launchQueue` consumer once the library can accept files.
 * Detaching keeps any files delivered before the next ready session attaches again.
 */
export const attachLaunchQueue = (queue: LaunchQueue, receive: Receive): (() => void) => {
  const slot = ensureSlot(queue, { receive, onPending: null })
  if (!slot) return () => {}
  slot.receive = receive
  slot.onPending = null
  for (const batch of slot.pending.splice(0)) receive(batch)
  return () => {
    if (slot.receive === receive) slot.receive = null
  }
}

/**
 * Buffers launched files while a page cannot upload yet and notifies `onPending` once non-empty files arrive.
 */
export const watchPendingLaunch = (queue: LaunchQueue, onPending: () => void): (() => void) => {
  const hadSlot = slots.has(queue)
  const slot = ensureSlot(queue, { receive: null, onPending })
  if (!slot || slot.receive) return () => {}
  slot.onPending = onPending
  if (hadSlot && slot.pending.length > 0) onPending()
  return () => {
    if (slot.onPending === onPending) slot.onPending = null
  }
}
