// A folder on this device promises the same as every other store.
import { createMemoryLocalHandles } from '../../src/backends/local-handles'
import { createLocalStore } from '../../src/backends/raw/local'
import { directory } from '../fake/directory'
import { rawContract } from './raw-contract'

rawContract(async () => {
  const handles = createMemoryLocalHandles()
  await handles.set('disk', directory())
  return { store: createLocalStore('disk', handles), wrong: createLocalStore('none', handles) }
})
