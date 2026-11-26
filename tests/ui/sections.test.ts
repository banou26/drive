// One build serves Drive and Photos with different rails, and later milestones register more screens, so the rail and
// the home are derived from what is registered rather than assumed.
import { describe, expect, test } from 'vite-plus/test'

import { homeOf, railOf } from '../../src/ui/section-order'

const BUILT = { files: 1, trash: 1, storage: 1 }

describe('railOf and homeOf', () => {
  test('files, trash and storage, in the order of each site', () => {
    expect(railOf('drive', BUILT)).toEqual(['files', 'trash', 'storage'])
    expect(railOf('photos', BUILT)).toEqual(['files', 'trash', 'storage'])
  })

  test('with no photos screen, both homes are files', () => {
    expect(homeOf('drive', BUILT)).toBe('files')
    expect(homeOf('photos', BUILT)).toBe('files')
  })

  test('a registered photos screen leads the photos rail and becomes its home, but not the Drive one', () => {
    const screens = { files: 1, photos: 1, albums: 1, trash: 1 }
    expect(railOf('photos', screens)).toEqual(['photos', 'albums', 'files', 'trash'])
    expect(homeOf('photos', screens)).toBe('photos')
    expect(railOf('drive', screens)).toEqual(['files', 'photos', 'albums', 'trash'])
    expect(homeOf('drive', screens)).toBe('files')
  })
})
