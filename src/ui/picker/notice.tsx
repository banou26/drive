import type { Library, LibraryStatus } from '../../library/library'
import type { PlatformErrorCode } from '../../platform/port'

import { useLayoutEffect } from 'react'

import Button from '../shared/button'

/** What is in the way of the person's files, and what they can do about it, if anything. */
export type Notice = { line: string, action?: [label: string, run: () => Promise<unknown>] }

export const noticeOf = (library: Library, status: LibraryStatus, problem: PlatformErrorCode | null): Notice | null => {
  switch (status) {
    case 'ready':
      return problem === 'quota' ? { line: 'Storage is full.' } : null
    case 'loading':
      return null
    case 'locked':
      return { line: 'Your storage is locked.', action: ['Unlock', library.unlock] }
    case 'signed-out':
      return { line: 'You are signed out.' }
    case 'retired':
      return { line: 'These files were encrypted with a key that has been reset and can no longer be opened.' }
    case 'unsupported':
      return { line: 'This version is out of date.' }
    case 'unreachable':
      return { line: 'Storage cannot be reached.', action: ['Try again', () => library.sync()] }
  }
}

export const NoticeAction = ({ notice: { action }, onPress }: { notice: Notice, onPress?: () => void }) => {
  if (!action) return null
  const [label, run] = action
  const press = () => {
    onPress?.()
    void run().catch(() => {})
  }
  return <Button kind="primary" onClick={press}>{label}</Button>
}

/** Runs `leave` at Escape, which the app that shows this page does not hear, unless something here took the key. */
export const useEscape = (leave: () => unknown) => useLayoutEffect(() => {
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
    event.preventDefault()
    leave()
  }
  document.addEventListener('keydown', onKey)
  return () => document.removeEventListener('keydown', onKey)
}, [leave])
