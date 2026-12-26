// Nothing tells a page what other devices store, so it has to look again by itself, and a tab left open somewhere behind
// must not go on asking for ever.
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'

import { keepSynced } from '../../src/library/browser'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const open = (visibilityState: string, isBusy?: () => boolean) => {
  const [document, window] = [Object.assign(new EventTarget(), { visibilityState }), new EventTarget()]
  vi.stubGlobal('document', document)
  vi.stubGlobal('window', window)
  const sync = vi.fn(async () => {})
  keepSynced(sync, isBusy)
  return { document, window, sync }
}

test.for([
  ['a seen page looks again and again', 'visible', undefined, 2],
  ['a hidden one does not', 'hidden', undefined, 0],
  ['a hidden one that is busy does', 'hidden', () => true, 2],
] as const)('%s', ([, state, isBusy, times]) => {
  const { sync } = open(state, isBusy)
  vi.advanceTimersByTime(60_000)
  expect(sync).toHaveBeenCalledTimes(times)
})

test('a page looks at once when it is seen again and when it is back online, and not when it is hidden', () => {
  const { document, window, sync } = open('visible')
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(sync).toHaveBeenCalledTimes(0)
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  expect(sync).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new Event('online'))
  expect(sync).toHaveBeenCalledTimes(2)
})
