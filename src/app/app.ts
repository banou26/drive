import type { Platform } from '../platform/port'
import type { App as Following, AppState as State } from './follow'
import type { Session, SessionOptions } from './session'

import { followAccount } from './follow'
import { createSession } from './session'

export type AppEnv = Omit<SessionOptions, 'platform' | 'account' | 'tabId'> & { tabId?: string }

export type AppState = State<Session>

export type App = Following<Session>

export const createApp = (platform: Platform, env: AppEnv): App =>
  followAccount(platform, account => createSession({ ...env, platform, account, tabId: env.tabId ?? crypto.randomUUID() }))
