// One build serves Drive and Photos, so the host alone decides which, and a preview override never reaches production.
import { describe, expect, test } from 'vite-plus/test'

import { isSiteHost, siteOf } from '../src/site'

describe.for([
  ['drive.fkn.app', true, 'drive'],
  ['photos.fkn.app', true, 'photos'],
  ['drive.localhost', true, 'drive'],
  ['photos.localhost', true, 'photos'],
  ['drive-preview.pages.dev', false, 'drive'],
  ['127.0.0.1', false, 'drive'],
  ['fkn.app', false, 'drive'],
  ['photos.fkn.app.example.com', false, 'drive'],
] as const)('%s', ([host, own, site]) => {
  test('isSiteHost', () => {
    expect(isSiteHost(host)).toBe(own)
  })

  test('siteOf without an override', () => {
    expect(siteOf(host)).toBe(site)
    expect(siteOf(host, null)).toBe(site)
  })
})

describe('the override', () => {
  test.for([
    ['drive.fkn.app', 'photos', 'drive'],
    ['photos.fkn.app', 'drive', 'photos'],
    ['drive.localhost', 'photos', 'drive'],
    ['photos.localhost', 'drive', 'photos'],
  ] as const)('is ignored on %s', ([host, override, site]) => {
    expect(siteOf(host, override)).toBe(site)
  })

  test.for(['drive-preview.pages.dev', '127.0.0.1'])('is honoured on %s', host => {
    expect(siteOf(host, 'photos')).toBe('photos')
    expect(siteOf(host, 'drive')).toBe('drive')
  })

  test.for(['', 'Photos', 'albums', 'photos '])('an unknown value %j reads as drive', value => {
    expect(siteOf('127.0.0.1', value)).toBe('drive')
  })
})
