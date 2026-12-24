import type { FrameJar } from '../../../src/platform/port'
import type { SiteSessionOptions } from '../../../src/backends/site/session'
import type { OnedriveOptions } from '../../fake/onedrive-service'

import { afterEach } from 'vite-plus/test'

import { ONEDRIVE } from '../../../src/backends/site/onedrive'
import { createSeen, createSiteSession } from '../../../src/backends/site/session'
import { createSiteStore } from '../../../src/backends/site/store'
import { createFakeFrames } from '../../fake/frames'
import { createOnedriveService, LOGIN_LIVE, ONEDRIVE_ORIGIN } from '../../fake/onedrive-service'
import { manualTimers, mount } from './rig'

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

export const FOLDER = 'FKN Drive'

/**
 * The OneDrive mock behind node frames that behave as a browser's, one jar of cookies and per-origin storage for every
 * frame, and one session and store over them for OneDrive on `jar`, closed after each test unless `keep`.
 */
export const onedriveRig = async (options: {
  jar?: FrameJar
  service?: OnedriveOptions
  signedIn?: boolean
  preloadToken?: boolean
  keep?: boolean
  session?: Partial<SiteSessionOptions>
} = {}) => {
  const jar = options.jar ?? 'persistent'
  const onedrive = createOnedriveService(options.service)
  const fake = createFakeFrames({
    network: onedrive.handle,
    extension: jar === 'native',
    signedIn: () => fake.cookies('onedrive.live.com').ODSID !== undefined,
    // Its page waits for tokens and copies by the clock.
    pace: 50,
  })
  const signIn = async () => {
    await fake.visit(`${LOGIN_LIVE}/signin`, { method: 'POST' })
    if (options.preloadToken !== false) await fake.visit(`${ONEDRIVE_ORIGIN}/`)
  }
  if (options.signedIn !== false) await signIn()
  const timers = manualTimers()
  const open = (overrides: Partial<SiteSessionOptions> = {}) => {
    const session = createSiteSession({
      frames: fake.frames,
      mount,
      provider: ONEDRIVE,
      config: { jar, folder: FOLDER },
      seen: createSeen(true),
      schedule: timers.schedule,
      ...options.session,
      ...overrides,
    })
    return { session, store: createSiteStore(session) }
  }
  const { session, store } = open()
  const close = () => {
    session.close()
    fake.closeAll()
  }
  if (!options.keep) closers.push(close)
  return { onedrive, fake, timers, session, store, signIn, open, close }
}

export type OnedriveRig = Awaited<ReturnType<typeof onedriveRig>>
