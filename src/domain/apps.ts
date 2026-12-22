import type { Id } from './types'

const RIPPLE = '1c7clnsv53zt7dr7q7rcbt455hxauykaxl4gibkuoao24dfmk2eqq'

/** The FKN apps that may ask to add files, by what follows `fkn:app:` in their app id, with the name each goes by here. */
export const APPS: ReadonlyMap<Id, string> = new Map([[RIPPLE, 'Ripple']])

/** The key of an app id FKN proved, `null` for anything else. */
export const appKey = (appId: string | null): Id | null => /^fkn:app:([a-z0-9]{1,64})$/.exec(appId ?? '')?.[1] ?? null
