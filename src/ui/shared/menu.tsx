import type { KeyboardEvent, ReactNode } from 'react'

import { css } from '@emotion/react'
import { createContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export type Anchor = HTMLElement | { x: number, y: number }

/** Closes the menu it is read inside, returning focus to the opener. */
export const MenuClose = createContext<() => void>(() => {})

const style = css`
  position: fixed;
  z-index: 20;
  min-width: 180px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--elevated);
  box-shadow: var(--shadow);
`

const GAP = 4
const EDGE = 8

const place = (anchor: Anchor, width: number, height: number) => {
  const element = anchor instanceof HTMLElement
  const box = element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y }
  const gap = element ? GAP : 0
  const left = box.left + width > innerWidth - EDGE ? box.right - width : box.left
  const top = box.bottom + gap + height > innerHeight - EDGE ? box.top - gap - height : box.bottom + gap
  return { left: Math.max(EDGE, Math.min(left, innerWidth - width - EDGE)), top: Math.max(EDGE, top) }
}

const itemsOf = (menu: HTMLElement | null) => [...(menu?.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"]') ?? [])]

type Props = { anchor: Anchor, label: string, onClose: () => void, children: ReactNode }

/** A `role="menu"` popup: arrow keys move, Escape or a click outside closes it, and focus returns to the opener. */
const Menu = ({ anchor, label, onClose, children }: Props) => {
  const ref = useRef<HTMLDivElement>(null)
  const opener = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null)
  const [position, setPosition] = useState<{ left: number, top: number } | null>(null)

  const close = () => {
    const menu = ref.current
    const focus = document.activeElement
    onClose()
    if (!focus || focus === document.body || menu?.contains(focus)) opener.current?.focus()
  }
  const latest = useRef(close)
  useEffect(() => {
    latest.current = close
  })

  useLayoutEffect(() => {
    const menu = ref.current
    if (!menu) return
    setPosition(place(anchor, menu.offsetWidth, menu.offsetHeight))
  }, [anchor])

  const placed = position !== null
  useLayoutEffect(() => {
    if (placed) itemsOf(ref.current)[0]?.focus()
  }, [placed])

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) latest.current()
    }
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      latest.current()
    }
    const away = () => latest.current()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', away)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', away)
    }
  }, [])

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
