import type { FrameJar } from '../../../src/platform/port'
import type { SiteSessionOptions } from '../../../src/backends/site/session'
import type { GoogleOptions } from '../../fake/google-service'

import { afterEach } from 'vite-plus/test'

import { GOOGLE_DRIVE } from '../../../src/backends/site/google'
import { createSeen, createSiteSession } from '../../../src/backends/site/session'
import { createSiteStore } from '../../../src/backends/site/store'
import { createFakeFrames } from '../../fake/frames'
import { ACCOUNTS, createGoogleService } from '../../fake/google-service'
import { manualTimers, mount } from './rig'

const closers: Array<() => void> = []

afterEach(() => {
  for (const close of closers.splice(0)) close()
})

export const FOLDER = 'FKN Drive'

/**
 * The Google mock behind node frames that behave as a browser's, one jar of cookies for every frame, and one session and
 * store over them for Google Drive on `jar`, closed after each test unless `keep`. `fake.visit` of the sign-in host is the
 * person signing in.
 */
export const googleRig = async (options: {
  jar?: FrameJar
  service?: GoogleOptions
  signedIn?: boolean
  keep?: boolean
  session?: Partial<SiteSessionOptions>
} = {}) => {
  const jar = options.jar ?? 'persistent'
  const google = createGoogleService(options.service)
  const fake = createFakeFrames({
    network: google.handle,
    extension: jar === 'native',
    signedIn: () => fake.cookies('drive.google.com').SID !== undefined,
  })
  const signIn = () => fake.visit(`${ACCOUNTS}/signin`, { method: 'POST' })
  if (options.signedIn !== false) await signIn()
  const timers = manualTimers()
  const open = (overrides: Partial<SiteSessionOptions> = {}) => {
    const session = createSiteSession({
      frames: fake.frames,
      mount,
      provider: GOOGLE_DRIVE,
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
  return { google, fake, timers, session, store, signIn, open, close }
}

export type GoogleRig = Awaited<ReturnType<typeof googleRig>>
