// A site store is a RawStore like any other to the external backend, so it keeps every promise the S3, WebDAV and
// memory stores keep, here through fake frames whose page runs the reference agent against the memory service.
import { afterAll, describe } from 'vite-plus/test'

import { rawContract } from '../raw-contract'
import { siteRig } from './rig'

describe('a site store over the memory service', () => {
  const rigs: Array<ReturnType<typeof siteRig>> = []
  afterAll(() => {
    for (const rig of rigs) rig.close()
  })
  rawContract(async () => {
    const good = siteRig({ keep: true })
    const wrong = siteRig({ keep: true })
    wrong.fake.signOut()
    rigs.push(good, wrong)
    return { store: good.store, wrong: wrong.store }
  })
})
