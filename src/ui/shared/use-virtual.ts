import { useLayoutEffect, useRef, useState } from 'react'

export type Window = { start: number, end: number }

/** The rows to render, `end` exclusive: those in view plus `overscan` on each side, clamped to the list. */
export const windowOf = (scrollTop: number, viewportHeight: number, rowHeight: number, count: number, overscan: number): Window => {
  if (count <= 0 || rowHeight <= 0) return { start: 0, end: 0 }
  const top = Math.max(0, scrollTop)
  const first = Math.min(Math.floor(top / rowHeight), count - 1)
  const last = Math.ceil((top + Math.max(0, viewportHeight)) / rowHeight)
  return { start: Math.max(0, first - overscan), end: Math.min(count, Math.max(last, first + 1) + overscan) }
}

/** The visible rectangle of a vertically scrolling list or grid. */
export const useViewport = () => {
  const ref = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState({ top: 0, height: 0, width: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const update = () => setFrame({ top: element.scrollTop, height: element.clientHeight, width: element.clientWidth })
    update()
    element.addEventListener('scroll', update, { passive: true })
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => {
      element.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [])
  return { ref, frame }
}

/** Follows a scroller whose rows start `offset` pixels below its top. */
export const useVirtual = (count: number, rowHeight: number, offset: number, overscan = 8) => {
  const { ref, frame } = useViewport()
  const window = windowOf(frame.top - offset, frame.height - offset, rowHeight, count, overscan)
  return { ref, ...window, viewport: Math.max(1, Math.floor((frame.height - offset) / rowHeight)) }
}
