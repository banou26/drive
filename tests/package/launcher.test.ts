// @vitest-environment happy-dom
// fkn.app/app/npm:@banou/drive runs the package in an empty sandbox page: opened as an app it shows the launcher, and called
// by another app, hidden in that app's page, it answers only the ones Drive knows.
import type { filesFor } from '../../src/package/files'

import { beforeAll, expect, test, vi } from 'vite-plus/test'

import { APPS } from '../../src/domain/apps'

const lib = vi.hoisted(() => ({
  onConnect: vi.fn(),
  onVisibilityChange: vi.fn(),
  info: vi.fn(async () => null),
}))

vi.mock('@fkn/lib/packages', () => ({ onConnect: lib.onConnect, onVisibilityChange: lib.onVisibilityChange }))
vi.mock('@fkn/lib/account', () => ({ info: lib.info, onChange: async () => () => {} }))
vi.mock('@fkn/lib/cloud/fetch', () => ({ fetch: vi.fn() }))
vi.mock('@fkn/lib/cloud/fs', () => ({ list: async () => [] }))
vi.mock('@fkn/lib/storage', () => ({}))

let connect: (info: object) => ReturnType<typeof filesFor>

beforeAll(async () => {
  await import('../../src/package/index')
  connect = lib.onConnect.mock.calls[0]![0]
})

const RIPPLE = { brokered: true, package: `fkn:app:${[...APPS.keys()][0]}`, protocol: 'drive-files@1' }

test('it titles the page and shows the icon and the name', () => {
  expect(document.title).toBe('Drive')
  expect(document.querySelector('main svg')?.getAttribute('aria-hidden')).toBe('true')
  expect(document.querySelector('h1')?.textContent).toBe('Drive')
  expect(document.querySelector('main')?.textContent?.trim()).toBe('DriveOpen DriveOpen Photos')
})

test('it links to Drive and Photos in a new tab, and nothing else', () => {
  const links = [...document.querySelectorAll('a')].map(link => ({
    text: link.textContent,
    href: link.getAttribute('href'),
    target: link.getAttribute('target'),
    rel: link.getAttribute('rel'),
  }))
  expect(links).toEqual([
    { text: 'Open Drive', href: 'https://drive.fkn.app/', target: '_blank', rel: 'noopener noreferrer' },
    { text: 'Open Photos', href: 'https://photos.fkn.app/', target: '_blank', rel: 'noopener noreferrer' },
  ])
})

test.for<[string, object]>([
  ['an app Drive does not know', { ...RIPPLE, package: 'fkn:app:1ify3klog2ns2qp2vk2xmxep3rjsimrwyxrrq33qxzamx4ctxlxja' }],
  ['an app that is not proved', { ...RIPPLE, brokered: false }],
  ['another version of the calls', { ...RIPPLE, protocol: 'drive-files@2' }],
  ['no version at all', { ...RIPPLE, protocol: null }],
])('it refuses %s, and opens nothing for it', ([, info]) => {
  expect(() => connect(info)).toThrow('Drive answers the apps it knows, on drive-files@1.')
  expect(lib.info).not.toHaveBeenCalled()
  expect(document.querySelector('h1')?.textContent).toBe('Drive')
})

test('it answers Ripple with five calls, from an empty page', async () => {
  const drive = connect(RIPPLE)
  expect(Object.keys(drive).sort()).toEqual(['access', 'ask', 'link', 'save', 'saved'])
  expect(document.body.childElementCount).toBe(0)
  expect(await drive.access()).toEqual({ state: 'signed-out' })
})
