// @vitest-environment happy-dom
// The person's yes is a press on Drive's own button in a frame that another app shows and hides, so nothing but that press
// may count as one.
import { afterEach, beforeEach, expect, test, vi } from 'vite-plus/test'

import { askPerson, clearPage, drawLauncher } from '../../src/package/page'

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

let now = 0

/** Lets the first moment go by, in which a press counts for nothing. */
const wait = (ms = 500) => {
  now += ms
}

beforeEach(() => {
  document.body.replaceChildren()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
})

afterEach(() => {
  clearPage()
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

const links = () => [...document.querySelectorAll('nav a')].map(link => link.getAttribute('href'))

test.for([
  '/files/11111111-1111-4111-8111-111111111111?item=22222222-2222-4222-8222-222222222222',
  '/files?path=Reports%2FBy+year&q=Q1%26Q2',
  '/albums/33333333-3333-4333-8333-333333333333?item=44444444-4444-4444-8444-444444444444',
  '/s/55555555-5555-4555-8555-555555555555#' + 'A'.repeat(43) + '.ZmlsZS50eHQ',
])('both sites open the page FKN passed to the launcher at %s', path => {
  history.replaceState(null, '', path)
  drawLauncher()
  expect(links()).toEqual([`https://drive.fkn.app${path}`, `https://photos.fkn.app${path}`])
})

test('the launcher follows a new page in the same FKN tab, including a change of fragment alone', () => {
  drawLauncher()
  history.replaceState(null, '', '/photos?q=mountains#one')
  window.dispatchEvent(new PopStateEvent('popstate'))
  expect(links()[1]).toBe('https://photos.fkn.app/photos?q=mountains#one')
  history.replaceState(null, '', '/photos?q=mountains#two')
  window.dispatchEvent(new HashChangeEvent('hashchange'))
  expect(links()[0]).toBe('https://drive.fkn.app/photos?q=mountains#two')
  history.replaceState(null, '', '/')
  window.dispatchEvent(new PopStateEvent('popstate'))
  expect(links()).toEqual(['https://drive.fkn.app/', 'https://photos.fkn.app/'])
})

test('an address remains a path on the two sites and is never read as HTML', () => {
  history.replaceState(null, '', location.origin + '//other.example/files?q=one&amp;two#three')
  drawLauncher()
  expect(links()).toEqual([
    'https://drive.fkn.app//other.example/files?q=one&amp;two#three',
    'https://photos.fkn.app//other.example/files?q=one&amp;two#three',
  ])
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
  wait()
  button(name).click()
  expect(await answer).toBe(yes)
  expect(document.body.childElementCount).toBe(0)
  expect(shown.listeners.size).toBe(0)
})

// The second press of a double click on the app's own button lands on what has just come up over it.
test('Allow counts only once the question has been on screen for half a second', async () => {
  const answered = vi.fn()
  const shown = frame()
  const answer = askPerson('Ripple', shown.watch)
  void answer.then(answered)
  wait(5_000)
  shown.show(true)
  for (const ms of [0, 499]) {
    wait(ms)
    button('Allow').click()
    await Promise.resolve()
  }
  expect(answered).not.toHaveBeenCalled()
  wait(1)
  button('Allow').click()
  expect(await answer).toBe(true)
})

// FKN's own page around a package fills the frame, and Drive's styles come after its.
test('only the launcher fills the frame: before and after the question the app shows through', async () => {
  document.head.innerHTML = '<style>html, body { color-scheme: light dark; background: #f3f4f6 }</style>'
  const filled = () => [document.documentElement, document.body].some(each => getComputedStyle(each).backgroundColor !== 'none')
  drawLauncher()
  expect(filled()).toBe(true)
  clearPage()
  expect(filled()).toBe(false)
  const answer = askPerson('Ripple', frame(true).watch)
  wait()
  button('Allow').click()
  await answer
  expect(filled()).toBe(false)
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
