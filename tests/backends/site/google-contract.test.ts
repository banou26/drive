// Google Drive is a RawStore like any other to the external backend, so it keeps every promise the other stores keep:
// here through node frames that behave as a browser's, against the Google mock, with the real agent sent as its source.
// It runs on FKN's jar only, with the bytes coming through a second, empty page presented at the reader's origin.
import { afterAll, describe, expect, test } from 'vite-plus/test'

import { rawContract } from '../raw-contract'
import { googleRig } from './google-rig'

describe('a Google Drive store on FKN\'s jar', () => {
  const rigs: Array<Awaited<ReturnType<typeof googleRig>>> = []
  afterAll(() => {
    for (const rig of rigs) rig.close()
  })
  rawContract(async () => {
    const good = await googleRig({ keep: true })
    const wrong = await googleRig({ keep: true })
    wrong.google.signOut()
    rigs.push(good, wrong)
    return { store: good.store, wrong: wrong.store }
  })
  test('the mock saw the reader path', () => {
    const log = rigs[0]?.google.state.log ?? []
    expect(log.some(line => line.startsWith('GET drive.usercontent.google.com/download'))).toBe(true)
    expect(rigs[0]?.fake.counts.blanks).toEqual(['https://drive.google.com/', 'https://drive.usercontent.google.com/'])
  })
})
