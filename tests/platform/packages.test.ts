import { beforeEach, describe, expect, test, vi } from 'vite-plus/test'

const packages = vi.hoisted(() => ({
  mount: vi.fn(),
  prepareWidget: vi.fn(),
}))

const extension = vi.hoisted(() => ({
  isExtensionExposed: () => false,
  readExtensionHandshake: vi.fn(() => ({ status: 'unavailable' })),
  requestBackgroundRun: vi.fn(),
  getBackgroundRun: vi.fn(),
  stopBackgroundRun: vi.fn(),
}))

vi.mock('@fkn/lib', () => ({}))
vi.mock('@banou/social', () => ({ social: { share: vi.fn() } }))
vi.mock('@fkn/lib/account', () => ({}))
vi.mock('@fkn/lib/cloud/fetch', () => ({ fetch: () => Promise.reject(new Error('unused')) }))
vi.mock('@fkn/lib/cloud/fs', () => ({}))
vi.mock('@fkn/lib/extension', () => extension)
vi.mock('@fkn/lib/storage', () => ({}))
vi.mock('@fkn/lib/packages', () => packages)

import { createFknPlatform } from '../../src/platform/fkn'

const codeError = (code: string, message: string) => Object.assign(new Error(message), { code })

beforeEach(() => {
  packages.prepareWidget.mockReset()
  packages.mount.mockReset()
})

describe('createFknPlatform packages.prepareWidget', () => {
  test('forwards uri and options to @fkn/lib/packages', async () => {
    const controller = new AbortController()
    packages.prepareWidget.mockResolvedValue({ version: '0.10.86' })
    const platform = createFknPlatform()
    const result = await platform.packages.prepareWidget('npm:@banou/media-player', {
      widget: 'player',
      protocol: 'fkn-video-player@1',
      signal: controller.signal,
    })
    expect(result).toEqual({ version: '0.10.86' })
    expect(packages.prepareWidget).toHaveBeenCalledWith('npm:@banou/media-player', {
      widget: 'player',
      protocol: 'fkn-video-player@1',
      signal: controller.signal,
    })
  })

  test.for([
    ['denied', 'denied'],
    ['invalid', 'invalid'],
    ['unavailable', 'unavailable'],
    ['unsupported', 'unavailable'],
  ] as const)('translates %s rejection to platform error code %s', async ([given, expected]) => {
    packages.prepareWidget.mockRejectedValue(codeError(given, `prepare failed: ${given}`))
    const platform = createFknPlatform()
    await expect(
      platform.packages.prepareWidget('npm:@banou/media-player', {
        widget: 'player',
        protocol: 'fkn-video-player@1',
      }),
    ).rejects.toMatchObject({ code: expected })
  })
})
