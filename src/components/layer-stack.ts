type LayerEntry = {
  id: number
  onEscape: () => void
}

const stack: LayerEntry[] = []
let nextId = 1
let listening = false

const handleKeyDown = (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || event.isComposing || stack.length === 0) return
  const top = stack[stack.length - 1]
  if (!top) return
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  top.onEscape()
}

const syncListener = () => {
  if (typeof window === 'undefined') return
  if (stack.length > 0 && !listening) {
    window.addEventListener('keydown', handleKeyDown, true)
    listening = true
  } else if (stack.length === 0 && listening) {
    window.removeEventListener('keydown', handleKeyDown, true)
    listening = false
  }
}

export const pushLayer = (onEscape: () => void) => {
  const entry: LayerEntry = { id: nextId++, onEscape }
  stack.push(entry)
  syncListener()

  return {
    id: entry.id,
    isTop: () => stack[stack.length - 1]?.id === entry.id,
    remove: () => {
      const idx = stack.findIndex((item) => item.id === entry.id)
      if (idx !== -1) stack.splice(idx, 1)
      syncListener()
    },
  }
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

export const getFocusableElements = (container: HTMLElement | null): HTMLElement[] => {
  if (!container) return []
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
  )
}

export const trapFocusInContainer = (container: HTMLElement | null, event: KeyboardEvent): void => {
  if (event.key !== 'Tab' || !container) return
  const focusables = getFocusableElements(container)
  if (focusables.length === 0) {
    event.preventDefault()
    container.focus()
    return
  }
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  if (!first || !last) return
  const active = document.activeElement as HTMLElement | null

  if (event.shiftKey) {
    if (!active || active === first || !container.contains(active)) {
      event.preventDefault()
      last.focus()
    }
    return
  }
  if (!active || active === last || !container.contains(active)) {
    event.preventDefault()
    first.focus()
  }
}
