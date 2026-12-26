import type { ReactNode } from 'react'

import { css } from '@emotion/react'
import { X } from 'lucide-react'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState } from 'react'

import IconButton from './icon-button'

type Notice = { text: string, undo?: () => void, error?: boolean }
const Context = createContext<(notice: Notice) => void>(() => {})

/** A short result for an action, scoped to the current signed-in session. */
export const useFeedback = () => useContext(Context)

const stackStyle = css`
  position: fixed;
  z-index: 12;
  right: 16px;
  bottom: max(16px, env(safe-area-inset-bottom));
  left: 16px;
  display: flex;
  align-items: flex-end;
  gap: 10px;
  pointer-events: none;

  > * { pointer-events: auto; }

  @media (max-width: 880px) {
    flex-direction: column;
  }
`

const style = css`
  margin-right: auto;
  display: flex;
  align-items: center;
  gap: 12px;
  max-width: min(460px, calc(100vw - 32px));
  padding: 8px 10px 8px 18px;
  border-radius: 12px;
  background: var(--text);
  color: var(--surface);
  box-shadow: var(--shadow);
  font-size: 14px;

  span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  button {
    flex: none;
    color: inherit;
  }

  button:hover:not(:disabled), button:focus-visible {
    background: color-mix(in srgb, currentColor 12%, transparent);
    color: inherit;
  }
`

const undoStyle = css`
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 18px;
  background: transparent;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
`

const Feedback = ({ children, transfers }: { children: ReactNode, transfers?: ReactNode }) => {
  const [notice, setNotice] = useState<Notice | null>(null)
  const [held, setHeld] = useState(false)
  const dismiss = () => {
    setHeld(false)
    setNotice(null)
  }
  const undo = useCallback(() => {
    dismiss()
    notice?.undo?.()
  }, [notice])
  useLayoutEffect(() => {
    if (!notice?.undo) return
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.altKey || event.shiftKey) return
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return
      if (document.querySelector('dialog[open], [role="menu"]')) return
      const target = event.target
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return
      event.preventDefault()
      undo()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [notice, undo])
  useEffect(() => {
    if (!notice || held) return
    const timer = setTimeout(() => setNotice(null), notice.undo || notice.error ? 8_000 : 4_000)
    return () => clearTimeout(timer)
  }, [notice, held])
  return (
    <Context.Provider value={setNotice}>
      {children}
      <div css={stackStyle}>
        {notice ? (
          <div
            css={style}
            role={notice.error ? 'alert' : 'status'}
            onMouseEnter={() => setHeld(true)}
            onMouseLeave={() => setHeld(false)}
            onFocus={() => setHeld(true)}
            onBlur={() => setHeld(false)}
          >
            <span>{notice.text}</span>
            {notice.undo ? (
              <button type="button" css={undoStyle} aria-keyshortcuts="Control+z Meta+z" onClick={undo}>Undo</button>
            ) : null}
            <IconButton icon={X} label="Dismiss" onClick={dismiss} />
          </div>
        ) : null}
        {transfers}
      </div>
    </Context.Provider>
  )
}

export default Feedback
