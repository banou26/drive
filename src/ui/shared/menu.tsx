import type { KeyboardEvent, ReactNode } from 'react'

import { css } from '@emotion/react'
import { createContext, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { useLatest } from './use-latest'

export type Anchor = HTMLElement | { x: number, y: number }

/** Closes the menu it is read inside, returning focus to the opener. */
export const MenuClose = createContext<() => void>(() => {})

const style = css`
  position: fixed;
  z-index: 20;
  min-width: min(208px, calc(100vw - 16px));
  max-width: calc(100vw - 16px);
  max-height: calc(100dvh - 16px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--elevated);
  box-shadow: var(--shadow);

  hr {
    border: 0;
    border-top: 1px solid var(--border);
    margin: 5px 6px;
  }
`

const GAP = 4
const EDGE = 8

const place = (anchor: Anchor, width: number, height: number) => {
  const element = anchor instanceof HTMLElement
  const box = element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y }
  const gap = element ? GAP : 0
  const left = box.left + width > innerWidth - EDGE ? box.right - width : box.left
  const top = box.bottom + gap + height > innerHeight - EDGE ? box.top - gap - height : box.bottom + gap
  return {
    left: Math.max(EDGE, Math.min(left, innerWidth - width - EDGE)),
    top: Math.max(EDGE, Math.min(top, innerHeight - height - EDGE)),
  }
}

const itemsOf = (menu: HTMLElement | null) => [...(menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? [])]
  .filter(item => item.closest('[role="menu"]') === menu)

type Props = { anchor: Anchor, label: string, onClose: () => void, children: ReactNode }

/** A `role="menu"` popup: arrow keys move, Escape or a click outside closes it, and focus returns to the opener. */
const Menu = ({ anchor, label, onClose, children }: Props) => {
  const ref = useRef<HTMLDivElement>(null)
  const opener = useRef(anchor instanceof HTMLButtonElement
    ? anchor
    : document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const [position, setPosition] = useState<{ left: number, top: number } | null>(null)

  const close = () => {
    const menu = ref.current
    const focus = document.activeElement
    onClose()
    if (!focus || focus === document.body || menu?.contains(focus)) opener.current?.focus()
  }
  const latest = useLatest(close)

  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    const width = innerWidth
    const positionMenu = () => {
      // Focusing an item can dismiss the on-screen keyboard and resize the window.
      if (innerWidth !== width) return latest.current()
      setPosition(place(anchor, menu.offsetWidth, menu.offsetHeight))
    }
    positionMenu()
    window.addEventListener('resize', positionMenu)
    return () => window.removeEventListener('resize', positionMenu)
  }, [anchor, latest])

  const placed = position !== null
  useLayoutEffect(() => {
    if (placed) itemsOf(ref.current)[0]?.focus()
  }, [placed])

  // A menu can open a dialog in the same click. Stop listening before the dialog can receive Escape.
  useLayoutEffect(() => {
    const trigger = anchor instanceof HTMLElement && anchor.matches('[aria-haspopup="menu"]') ? anchor : null
    const toggle = (event: Event) => {
      event.preventDefault()
      event.stopPropagation()
      latest.current()
    }
    const outside = (event: PointerEvent) => {
      const target = event.target as Node
      if (trigger?.contains(target)) return
      if (!ref.current?.contains(target)) latest.current()
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      latest.current()
    }
    trigger?.addEventListener('click', toggle, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      trigger?.removeEventListener('click', toggle, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [anchor, latest])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = itemsOf(ref.current)
    const at = items.indexOf(document.activeElement as HTMLElement)
    const go = (index: number) => items[(index + items.length) % items.length]?.focus()
    if (event.key === 'ArrowDown') go(at + 1)
    else if (event.key === 'ArrowUp') go(at < 0 ? -1 : at - 1)
    else if (event.key === 'Home') go(0)
    else if (event.key === 'End') go(-1)
    else if (event.key === 'Escape' || event.key === 'Tab') close()
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  return createPortal(
    <MenuClose.Provider value={close}>
      <div
        ref={ref}
        role="menu"
        aria-label={label}
        css={style}
        style={position ?? { visibility: 'hidden', left: 0, top: 0 }}
        onKeyDown={onKeyDown}
        onContextMenu={event => event.preventDefault()}
      >
        {children}
      </div>
    </MenuClose.Provider>,
    document.body,
  )
}

export default Menu
