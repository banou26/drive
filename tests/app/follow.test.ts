// The account decides what is on screen. An answer that never came must not read as somebody who signed out, nor a new
// name as somebody else.
import type { Library } from '../../src/library/library'
import type { AccountInfo, Platform } from '../../src/platform/port'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test'

import { followAccount } from '../../src/app/follow'
import { platformError } from '../../src/platform/port'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const person = (id: string | null, name: string): AccountInfo => ({ id, name, image: null, premium: false, premiumUntil: null })

const AWAY = platformError('unavailable', 'FKN cannot be reached')

/** An app over an account whose answer is set: who is signed in, nobody, or that there is none. */
const setup = async (first: AccountInfo | null | Error) => {
  let answer = first
  let asked = 0
  let change = () => {}
  const platform = {
    account: {
      info: () => {
        asked++
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
      },
      login: () => Promise.resolve(true),
      logout: () => Promise.resolve(),
      onChange: (callback: Parameters<Platform['account']['onChange']>[0]) => {
        change = () => callback({ switched: true })
        return Promise.resolve(() => {})
      },
    },
    files: { list: () => Promise.resolve([]) },
  } as unknown as Platform
  const closed: string[] = []
  const app = followAccount(platform, account => ({
    account,
    library: { sync: () => Promise.resolve() } as unknown as Library,
    close: () => void closed.push(account.name),
  }))
  await vi.advanceTimersByTimeAsync(0)
  const will = (next: AccountInfo | null | Error) => {
    answer = next
  }
  /** FKN says that something about the account changed. */
  const says = async (next: AccountInfo | null | Error) => {
    will(next)
    change()
    await vi.advanceTimersByTimeAsync(0)
  }
  const shown = () => [app.state().phase, app.state().session?.account.name ?? null]
  return { app, closed, will, says, shown, asked: () => asked }
}

describe('without an answer from FKN', () => {
  test('a page that just opened says so, asks again, and opens the files once there is one', async () => {
    const { app, says, shown, asked } = await setup(AWAY)
    expect(shown()).toEqual(['unreachable', null])
    await vi.advanceTimersByTimeAsync(11_000)
    expect([shown(), asked()]).toEqual([['unreachable', null], 3])
    await says(person('a1', 'Ada'))
    expect(shown()).toEqual(['ready', 'Ada'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asked()).toBe(4)
    app.close()
  })

  test('the files on screen stay, and somebody who did sign out is seen by the next answer', async () => {
    const { app, closed, says, shown } = await setup(person('a1', 'Ada'))
    const { session } = app.state()
    await says(AWAY)
    expect(shown()).toEqual(['ready', 'Ada'])
    expect(app.state().session).toBe(session)
    await says(null)
    expect([shown(), closed]).toEqual([['signed-out', null], ['Ada']])
    await says(AWAY)
    expect(shown()).toEqual(['signed-out', null])
    app.close()
  })

  test('it is asked at once when the page is looked at again, or an app wants something', async () => {
    const { app, shown, asked, will } = await setup(AWAY)
    will(person('a1', 'Ada'))
    await app.sync()
    expect([shown(), asked()]).toEqual([['ready', 'Ada'], 2])
    await app.sync()
    expect(asked()).toBe(2)
    app.close()
  })

  test('a page that is closed asks no more', async () => {
    const waiting = await setup(AWAY)
    waiting.app.close()
    const asking = await setup(AWAY)
    void asking.app.sync()
    asking.app.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect([waiting.asked(), asking.asked()]).toEqual([1, 2])
  })
})

test.for([
  ['a new name is the same account', person('a1', 'Ada'), person('a1', 'Ada L.'), []],
  ['the same name can be another account', person('a1', 'Ada'), person('b2', 'Ada'), ['Ada']],
  ['without an id the name tells', person(null, 'Ada'), person('a1', 'Ada'), []],
  ['also that it is another one', person('a1', 'Ada'), person(null, 'Bob'), ['Ada']],
] as const)('%s', async ([, before, after, ended]) => {
  const { app, closed, says } = await setup(before)
  const { session } = app.state()
  await says(after)
  expect(closed).toEqual(ended)
  expect(app.state().session === session).toBe(ended.length === 0)
  app.close()
})
