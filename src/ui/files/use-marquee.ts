import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react'
import type { Id } from '../../domain/types'
import type { MarqueeMode, Rect } from './marquee'
import type { Selection, SelectionAction } from './selection'

import { useEffect, useRef, useState } from 'react'

import { DRAG_THRESHOLD, edgeVelocity, marqueeEndpoints, mergeMarquee, rectOf } from './marquee'

const INTERACTIVE = '[draggable="true"], button, a, input, textarea, select, [role="columnheader"], [role="menu"], [role="menuitem"], [role="menuitemcheckbox"]'

const sameIds = (a: readonly Id[] | null, b: readonly Id[]): boolean => {
  if (a === null || a.length !== b.length) return false
  for (let index = 0; index < b.length; index++) {
    if (a[index] !== b[index]) return false
  }
  return true
}

type Options = {
  containerRef: RefObject<HTMLDivElement | null>
  ids: readonly Id[]
  selection: Selection
  dispatch: (action: SelectionAction) => void
  headerHeight?: number
  hitTest: (rect: Rect) => Id[]
}

/** Pointer drag box selection with scroll-content coordinates, modifier modes, and edge auto-scroll. */
export const useMarquee = ({ containerRef, ids, selection, dispatch, headerHeight = 0, hitTest }: Options) => {
  const [rect, setRect] = useState<Rect | null>(null)
  const latestRef = useRef({ ids, dispatch, headerHeight, hitTest })
  const suppressClickRef = useRef(false)
  const touch = useRef(false)
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearReleaseRef = useRef<(() => void) | null>(null)
  const stopDragRef = useRef<(() => void) | null>(null)

  const clearPendingSuppression = () => {
    clearReleaseRef.current?.()
    clearReleaseRef.current = null
    if (clickTimerRef.current === null) return
    clearTimeout(clickTimerRef.current)
    clickTimerRef.current = null
  }

  const scheduleClearSuppression = () => {
    clearPendingSuppression()
    clickTimerRef.current = setTimeout(() => {
      suppressClickRef.current = false
      clickTimerRef.current = null
    }, 0)
  }

  const waitForReleaseToClearSuppression = () => {
    clearPendingSuppression()
    const finish = () => {
      clearPendingSuppression()
      scheduleClearSuppression()
    }
    window.addEventListener('pointerup', finish, true)
    window.addEventListener('pointercancel', finish, true)
    window.addEventListener('blur', finish)
    clearReleaseRef.current = () => {
      window.removeEventListener('pointerup', finish, true)
      window.removeEventListener('pointercancel', finish, true)
      window.removeEventListener('blur', finish)
    }
  }

  useEffect(() => {
    latestRef.current = { ids, dispatch, headerHeight, hitTest }
  })

  useEffect(() => () => {
    stopDragRef.current?.()
    clearPendingSuppression()
  }, [])

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    touch.current = event.pointerType === 'touch'
    if (event.button !== 0 || touch.current) return
    const container = containerRef.current
    if (!container || ids.length === 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest(INTERACTIVE)) return

    const initialBox = container.getBoundingClientRect()
    if (event.clientX >= initialBox.left + container.clientWidth || event.clientY >= initialBox.top + container.clientHeight) return
    if (event.clientY < initialBox.top + headerHeight) return

    stopDragRef.current?.()
    clearPendingSuppression()
    suppressClickRef.current = false

    const mode: MarqueeMode = event.shiftKey ? 'add' : event.ctrlKey || event.metaKey ? 'toggle' : 'replace'
    const baseSelected = new Set(selection.selected)
    const baseIds = ids.filter(id => selection.selected.has(id))
    const baseAnchor = selection.anchor
    const baseActive = selection.active
    const startClient = { x: event.clientX, y: event.clientY }
    const startContent = {
      x: event.clientX - initialBox.left + container.scrollLeft,
      y: event.clientY - initialBox.top + container.scrollTop,
    }
    let currentClient = startClient
    let lastContent = startContent
    let lastScrollTop = container.scrollTop
    let lastScrollLeft = container.scrollLeft
    let started = false
    let rafId = 0
    let lastIds: Id[] | null = null
    let lastHits: Id[] = []

    const update = () => {
      const { ids: currentIds, dispatch: currentDispatch, headerHeight: currentHeader, hitTest: currentHitTest } = latestRef.current
      const box = container.getBoundingClientRect()
      const currentContent = {
        x: currentClient.x - box.left + container.scrollLeft,
        y: Math.max(container.scrollTop + currentHeader, currentClient.y - box.top + container.scrollTop),
      }
      lastContent = currentContent
      lastScrollTop = container.scrollTop
      lastScrollLeft = container.scrollLeft
      const nextRect = rectOf(startContent, currentContent, {
        width: Math.max(container.clientWidth, container.scrollWidth),
        height: Math.max(container.clientHeight, container.scrollHeight),
        minTop: currentHeader,
      })
      setRect(nextRect)
      const hits = currentHitTest(nextRect)
      const merged = mergeMarquee(baseSelected, hits, mode, currentIds)
      lastHits = hits
      if (!sameIds(lastIds, merged)) {
        lastIds = merged
        const endpoints = marqueeEndpoints(hits, startContent, currentContent)
        currentDispatch({
          type: 'replace',
          ids: merged,
          anchor: endpoints.anchor ?? baseAnchor ?? merged[0] ?? null,
          active: baseActive,
        })
      }
    }

    const tick = () => {
      rafId = 0
      if (!started) return
      const box = container.getBoundingClientRect()
      const vel = edgeVelocity(currentClient.y, box.top + latestRef.current.headerHeight, box.top + container.clientHeight)
      if (vel !== 0) {
        const prev = container.scrollTop
        container.scrollTop += vel
        if (container.scrollTop !== prev) update()
      }
      rafId = requestAnimationFrame(tick)
    }

    const activate = () => {
      started = true
      suppressClickRef.current = true
      container.focus({ preventScroll: true })
      globalThis.getSelection()?.removeAllRanges()
      update()
      rafId = requestAnimationFrame(tick)
    }

    const onMove = (moveEvent: PointerEvent) => {
      currentClient = { x: moveEvent.clientX, y: moveEvent.clientY }
      if (!started) {
        if (Math.hypot(currentClient.x - startClient.x, currentClient.y - startClient.y) < DRAG_THRESHOLD) return
        activate()
      } else {
        update()
      }
    }

    const onScroll = () => {
      if (!started || (container.scrollTop === lastScrollTop && container.scrollLeft === lastScrollLeft)) return
      update()
    }

    const cleanup = (outcome: 'commit' | 'cancel' | 'escape' | 'unmount') => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      window.removeEventListener('blur', onCancel)
      window.removeEventListener('keydown', onKeyDown, true)
      container.removeEventListener('scroll', onScroll)
      stopDragRef.current = null

      if (!started || outcome === 'unmount') return

      if (outcome === 'commit' && lastIds !== null) {
        const endpoints = marqueeEndpoints(lastHits, startContent, lastContent)
        const anchor = endpoints.anchor !== null
          ? endpoints.anchor
          : mode === 'replace' ? null : (baseAnchor ?? lastIds[0] ?? null)
        const active = endpoints.active !== null
          ? endpoints.active
          : mode === 'replace'
            ? baseActive
            : (baseActive !== null && lastIds.includes(baseActive) ? baseActive : (lastIds.at(-1) ?? null))
        latestRef.current.dispatch({
          type: 'replace',
          ids: lastIds,
          anchor,
          active,
        })
      } else if (outcome === 'cancel' || outcome === 'escape') {
        latestRef.current.dispatch({
          type: 'replace',
          ids: baseIds,
          anchor: baseAnchor,
          active: baseActive,
        })
      }
      setRect(null)
      if (outcome === 'escape') waitForReleaseToClearSuppression()
      else scheduleClearSuppression()
    }

    const onKeyDown = (keyEvent: KeyboardEvent) => {
      if (!started || keyEvent.key !== 'Escape') return
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      cleanup('escape')
    }

    const onUp = () => cleanup('commit')
    const onCancel = () => cleanup('cancel')

    stopDragRef.current = () => cleanup('unmount')
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('blur', onCancel)
    window.addEventListener('keydown', onKeyDown, true)
    container.addEventListener('scroll', onScroll, { passive: true })
  }

  const onClickCapture = (event: ReactMouseEvent<HTMLElement>) => {
    if (!suppressClickRef.current) return
    suppressClickRef.current = false
    clearPendingSuppression()
    event.preventDefault()
    event.stopPropagation()
  }

  return { rect, dragging: rect !== null, onPointerDown, onClickCapture, touch }
}
