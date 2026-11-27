import type { SiteProvider } from '../../../src/backends/site/agent'
import type { Schedule } from '../../../src/backends/site/schedule'
import type { SiteSessionOptions } from '../../../src/backends/site/session'
import type { PageFetch } from '../../fake/frames'

import { afterEach } from 'vite-plus/test'

import { createBridge } from '../../../src/backends/site/bridge'
import { createSeen, createSiteSession } from '../../../src/backends/site/session'
import { createSiteStore } from '../../../src/backends/site/store'
import { createFakeFrames } from '../../fake/frames'
import { MEMORY_PROVIDER } from './memory-provider'
import { createMemoryService, SERVICE_ORIGIN } from '../../fake/memory-service'

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

/** Timers that run only when a test fires them. */
export const manualTimers = () => {
  const timers: Array<{ run: () => void, ms: number, live: boolean }> = []
  const schedule: Schedule = (run, ms) => {
    const timer = { run, ms, live: true }
    timers.push(timer)
    return () => {
      timer.live = false
    }
  }
  return {
    schedule,
    live: () => timers.filter(timer => timer.live),
    /** Runs every live timer of exactly `ms`. */
    fire: (ms: number) => {
      for (const timer of timers.filter(each => each.live && each.ms === ms)) {
        timer.live = false
        timer.run()
      }
    },
  }
}

/** Yields to the event loop until `check` holds, at most `tries` times. */
export const until = async (check: () => boolean, tries = 500) => {
  for (let turn = 0; turn < tries && !check(); turn++) await new Promise(resolve => setImmediate(resolve))
  return check()
}

export type ManualTimers = ReturnType<typeof manualTimers>

/** Watches `promise`, firing each live timer of `ms` as one appears, at most `rounds` times, until it settles. */
export const settle = async <T>(promise: Promise<T>, timers: ManualTimers, ms: number, rounds = 4) => {
  const state: { done: boolean, value?: T, error?: unknown } = { done: false }
  promise.then(value => Object.assign(state, { done: true, value }), (error: unknown) => Object.assign(state, { done: true, error }))
  for (let round = 0; round < rounds && !state.done; round++) {
    await until(() => state.done || timers.live().some(timer => timer.ms === ms), 20_000)
    if (!state.done) timers.fire(ms)
  }
  await until(() => state.done, 20_000)
  return state
}

export const mounted = { removed: 0 }

/** A new element on every call, as `mount` must answer. */
export const mount = () => ({
  remove: () => {
    mounted.removed++
  },
}) as HTMLIFrameElement

/** The memory service behind fake frames, and one session and store over them, closed after each test. */
export const siteRig = (options: { provider?: SiteProvider, session?: Partial<SiteSessionOptions>, keep?: boolean } = {}) => {
  const service = createMemoryService()
  const fake = createFakeFrames({ origin: SERVICE_ORIGIN, fetch: service.fetch })
  const timers = manualTimers()
  const session = createSiteSession({
    frames: fake.frames,
    mount,
    provider: options.provider ?? MEMORY_PROVIDER,
    config: { jar: 'persistent', folder: 'Drive' },
    seen: createSeen(true),
    schedule: timers.schedule,
    ...options.session,
  })
  const close = () => {
    session.close()
    fake.closeAll()
  }
  if (!options.keep) closers.push(close)
  return { service, fake, timers, session, store: createSiteStore(session), close }
}

/** The memory service behind fake frames and one bridge over an attached page; `wrap` stands between the page and it. */
export const bridgeRig = async (options: { provider?: SiteProvider, wrap?: (fetch: PageFetch) => PageFetch } = {}) => {
  const provider = options.provider ?? MEMORY_PROVIDER
  const service = createMemoryService()
  const fake = createFakeFrames({ origin: SERVICE_ORIGIN, fetch: options.wrap?.(service.fetch) ?? service.fetch })
  const timers = manualTimers()
  const page = await fake.frames.attach({ iframe: mount(), domains: provider.domains, jar: 'persistent' })
  await page.goto(provider.appUrl)
  const bridge = createBridge({ page, provider, folder: 'Drive', schedule: timers.schedule })
  closers.push(() => {
    bridge.close()
    fake.closeAll()
  })
  await bridge.call('whoami', [])
  return { service, fake, timers, bridge }
}

export type BridgeRig = Awaited<ReturnType<typeof bridgeRig>>
