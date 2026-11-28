// OneDrive is a RawStore like any other to the external backend, so it keeps every promise the other stores keep:
// here through node frames that behave as a browser's, against the OneDrive mock, with the real agent sent as its source.
// It runs on FKN's jar only, reading file bytes directly from the same origin with no separate reader frame.
import { afterAll, describe, expect, test } from 'vite-plus/test'

import { readAll } from '../../../src/crypto/bytes'
import { rawContract } from '../raw-contract'
import { onedriveRig } from './onedrive-rig'

describe('a OneDrive store on FKN\'s jar', () => {
  const rigs: Array<Awaited<ReturnType<typeof onedriveRig>>> = []
  afterAll(() => {
    for (const rig of rigs) rig.close()
  })
  rawContract(async () => {
    const good = await onedriveRig({ keep: true })
    const wrong = await onedriveRig({ keep: true })
    wrong.onedrive.signOut()
    rigs.push(good, wrong)
    return { store: good.store, wrong: wrong.store }
  })
  test('remove on a folder path leaves files inside that folder intact', async () => {
    const store = rigs[0]?.store
    if (!store) throw new Error('store was not initialized')
    await store.put('dir/x.txt', new Blob(['kept']))
    await store.remove('dir')
    expect(await store.size('dir/x.txt')).toBe(4)
    expect(new TextDecoder().decode(await readAll(store.read('dir/x.txt', 0, 4)))).toBe('kept')
  })
  test('the mock used only one blank frame at onedrive.live.com and no reader frame', () => {
    const log = rigs[0]?.onedrive.state.log ?? []
    expect(log.some(line => line.startsWith('GET onedrive.live.com/personal/') && line.endsWith('/_layouts/15/download.aspx'))).toBe(true)
    expect(rigs[0]?.fake.counts.blanks).toEqual(['https://onedrive.live.com/'])
  })
})
