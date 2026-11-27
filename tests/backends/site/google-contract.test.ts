// Google Drive is a RawStore like any other to the external backend, so it keeps every promise the other stores keep:
// here through node frames that behave as a browser's, against the Google mock, with the real agent sent as its source.
// The bytes come through a second page at the reader's origin: empty on FKN's jar, the reader's page on the extension.
import type { FrameJar } from '../../../src/platform/port'

import { afterAll, describe, expect, test } from 'vite-plus/test'

import { rawContract } from '../raw-contract'
import { googleRig } from './google-rig'

for (const jar of ['persistent', 'native'] as FrameJar[]) {
  describe(`a Google Drive store on ${jar}`, () => {
    const rigs: Array<Awaited<ReturnType<typeof googleRig>>> = []
    afterAll(() => {
      for (const rig of rigs) rig.close()
    })
    rawContract(async () => {
      const good = await googleRig({ jar, keep: true })
      const wrong = await googleRig({ jar, keep: true })
      wrong.google.signOut()
      rigs.push(good, wrong)
      return { store: good.store, wrong: wrong.store }
    })
    test('the mock saw the reader path this jar takes', () => {
      const log = rigs[0]?.google.state.log ?? []
      expect(log.some(line => line.startsWith('GET drive.usercontent.google.com/download'))).toBe(true)
      expect(rigs[0]?.fake.counts.blanks).toEqual(jar === 'persistent' ? ['https://drive.google.com/', 'https://drive.usercontent.google.com/'] : [])
    })
  })
}
