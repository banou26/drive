import type { Platform } from '../platform/port'
import type { App as Following, AppState as State } from './follow'
import type { Session, SessionOptions } from './session'

import { followAccount } from './follow'
import { createSession } from './session'

export type AppEnv = Omit<SessionOptions, 'platform' | 'account'>

export type AppState = State<Session>

export type App = Following<Session>

export const createApp = (platform: Platform, env: AppEnv): App => {
  env.presence.hold(env.tabId)
  const app = followAccount(platform, account => createSession({ ...env, platform, account }))
  return {
    ...app,
    sync: async () => {
      await app.sync()
      await app.state().session?.takeOver()
    },
  }
}
