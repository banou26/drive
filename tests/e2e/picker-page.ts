// The picker over the test platform, in the place of Social: `answer` in the address is what the app says to the links.
import { showPicker } from '../../src/ui/picker/show-picker'
import { createBrowserPlatform } from '../fake/browser'

const params = new URLSearchParams(location.search)
const heard: unknown[] = []
Object.assign(globalThis, { __heard: heard })

showPicker(await createBrowserPlatform(), {
  theme: { mode: params.get('mode') === 'dark' ? 'dark' : 'light' },
  max: Number(params.get('max') ?? 10),
  attach: async links => {
    heard.push(links)
    if (params.get('answer') === 'words') throw new Error('Go to elsewhere.example to attach these.')
    return params.get('answer') !== 'no'
  },
  cancel: () => heard.push('cancel'),
})
