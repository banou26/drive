import { onConnect, onVisibilityChange } from '@fkn/lib/packages'

import type { App } from '../app/follow'
import type { Files } from './files'

import { followAccount } from '../app/follow'
import { createFknBackend, roomIn } from '../backends/fkn'
import { browserChannel, browserLocks } from '../library/browser'
import { createLibrary } from '../library/library'
import { createFknFiles } from '../platform/fkn-files'
import { askerOf, DRIVE_FILES, filesFor } from './files'
import { askPerson, clearPage, drawLauncher } from './page'

const platform = createFknFiles()
let app: App<Files> | null = null

/** Drive's files, opened for the first app that connects and not in a tab that shows the launcher. */
const files = () => {
  app ??= followAccount(platform, account => {
    const library = createLibrary({ files: platform.files, channel: browserChannel, locks: browserLocks })
    return { account, library, fkn: createFknBackend(platform.objects), room: async () => roomIn(await platform.files.quota()), close: library.close }
  })
  return app
}

const asking = new Map<string, Promise<boolean>>()

/** An app that asks again while its question is drawn waits for the same answer. */
const question = (name: string) => {
  const answer = asking.get(name) ?? askPerson(name, onVisibilityChange).finally(() => asking.delete(name))
  asking.set(name, answer)
  return answer
}

drawLauncher()
onConnect(info => {
  const asker = askerOf(info)
  if (!asker || info.protocol !== DRIVE_FILES) throw new Error(`Drive answers the apps it knows, on ${DRIVE_FILES}.`)
  if (!app) clearPage()
  return filesFor(files(), asker, { question })
})
