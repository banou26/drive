// @vitest-environment happy-dom
// The person's yes is a press on Drive's own button in a frame that another app shows and hides, so nothing but that press
// may count as one.
import { beforeEach, expect, test, vi } from 'vite-plus/test'

import { askPerson } from '../../src/package/page'

/** The frame's visibility, as FKN tells it: at once, then on every change. */
const frame = (visible = false) => {
  const listeners = new Set<(visible: boolean) => void>()
  return {
    watch: (listener: (visible: boolean) => void) => {
      listeners.add(listener)
      listener(visible)
      return { unsubscribe: () => void listeners.delete(listener) }
    },
    show: (now: boolean) => {
      visible = now
      for (const listener of listeners) listener(now)
    },
    listeners,
  }
}

const button = (name: string) => [...document.querySelectorAll('button')].find(each => each.textContent === name)!

beforeEach(() => {
  document.body.replaceChildren()
})

test('it says who wants what, in a dialog named by the question', () => {
  void askPerson('Ripple', frame().watch)
  const dialog = document.querySelector('[role=dialog]')!
  expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Let Ripple save files to your Drive?')
  expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent)
    .toBe('It can add files to its own folder. It can\'t see, change or delete your other files.')
  expect([...dialog.querySelectorAll('button')].map(each => each.textContent)).toEqual(['Not now', 'Allow'])
})

test.for([['Allow', true], ['Not now', false]] as const)('%s answers %s and takes the question away', async ([name, yes]) => {
  const shown = frame(true)
  const answer = askPerson('Ripple', shown.watch)
  button(name).click()
  expect(await answer).toBe(yes)
  expect(document.body.childElementCount).toBe(0)
  expect(shown.listeners.size).toBe(0)
})

test('Escape is a no, and no other key is an answer', async () => {
  const answered = vi.fn()
  const answer = askPerson('Ripple', frame(true).watch)
  void answer.then(answered)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
  await Promise.resolve()
  expect(answered).not.toHaveBeenCalled()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(await answer).toBe(false)
})

test('hiding the frame is a no, but only once it was shown', async () => {
  const answered = vi.fn()
  const shown = frame()
  const answer = askPerson('Ripple', shown.watch)
  void answer.then(answered)
  shown.show(false)
  await Promise.resolve()
  expect(answered).not.toHaveBeenCalled()
  shown.show(true)
  expect(document.activeElement).toBe(document.querySelector('[role=dialog]'))
  shown.show(false)
  expect(await answer).toBe(false)
})
