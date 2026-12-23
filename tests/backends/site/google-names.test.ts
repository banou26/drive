// What Google answers to a title is every item of that name in any case, and what a move does beside the move.
import { expect, test } from 'vite-plus/test'

import { createExternalBackend } from '../../../src/backends/external'
import { FOLDER, googleRig } from './google-rig'

const setup = async () => {
  const rig = await googleRig()
  const [crawl, elsewhere] = [rig, rig.open()].map(({ store }) => createExternalBackend(
    { id: 'gd1', kind: 'site', name: 'Google', provider: 'google-drive', jar: 'persistent', folder: FOLDER, encrypted: false, mirror: false },
    store,
  ).crawl!)
  const seed = (at: string, text: string) => rig.google.seed(at, { bytes: new TextEncoder().encode(text) })
  return { google: rig.google, crawl: crawl!, elsewhere: elsewhere!, seed }
}

test('a folder is renamed alone, whatever beside it has its name in another case', async () => {
  const { google, crawl, seed } = await setup()
  seed('trip/a.txt', 'a')
  seed('Trip/b.txt', 'b')
  await crawl.moveFolder!('trip', 'holiday')
  expect(google.files()).toEqual(['Trip/b.txt', 'holiday/a.txt'])
})

test.for(['remove', 'move'] as const)('a file is taken for no other of its size whose name has another case: %s', async change => {
  const { google, crawl, seed } = await setup()
  seed('scan.pdf', 'page 1')
  seed('Scan.pdf', 'page 2')
  await (change === 'remove' ? crawl.remove('scan.pdf', 6) : crawl.move('scan.pdf', 'done/scan.pdf', 6))
  expect(google.files()).toEqual(change === 'remove' ? ['Scan.pdf'] : ['Scan.pdf', 'done/scan.pdf'])
})

test('a file that moves or gets another name keeps its date', async () => {
  const { google, crawl, seed } = await setup()
  seed('a.txt', 'a')
  const asked: (string | null)[] = []
  google.state.before = request => {
    if (request.method === 'PATCH') asked.push(new URL(request.url).searchParams.get('modifiedDateBehavior'))
  }
  await crawl.move('a.txt', 'b.txt', 1)
  await crawl.move('b.txt', 'kept/b.txt', 1)
  expect(asked).toEqual(['noChange', 'noChange'])
})

test('a file goes to the folder that has the name now, not to the one that had it before', async () => {
  const { google, crawl, elsewhere, seed } = await setup()
  seed('a.txt', 'a')
  seed('b.txt', 'b')
  seed('taxes/readme.txt', 'r')
  await crawl.move('a.txt', 'taxes/a.txt', 1)
  // In another tab or on the service's own page the folder gets another name, and a new one is made.
  await elsewhere.moveFolder!('taxes', 'taxes 2025')
  seed('taxes/readme.txt', 'r')
  await crawl.move('b.txt', 'taxes/b.txt', 1)
  expect(google.files()).toEqual(['taxes 2025/a.txt', 'taxes 2025/readme.txt', 'taxes/b.txt', 'taxes/readme.txt'])
})

test('a name in another case is that file when there is none in this one, and its folder is not made a second time', async () => {
  const { google, crawl, seed } = await setup()
  seed('Taxes/Scan.pdf', 'page 1')
  seed('note.txt', 'n')
  expect((await crawl.open('taxes/scan.pdf')).size).toBe(6)
  await crawl.move('note.txt', 'taxes/note.txt', 1)
  expect(google.files()).toEqual(['Taxes/Scan.pdf', 'Taxes/note.txt'])
})

test('a move that is asked for again is done when the file is at its new place, but not when another one is', async () => {
  const { google, crawl, seed } = await setup()
  seed('b.txt', 'moved')
  await crawl.move('a.txt', 'b.txt', 5)
  await expect(crawl.move('a.txt', 'b.txt', 4)).rejects.toMatchObject({ code: 'not-found' })
  expect(google.files()).toEqual(['b.txt'])
})
