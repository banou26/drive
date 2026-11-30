import { describe, expect, test } from 'vite-plus/test'

import { decide, fetchPackument } from '../scripts/npm-version-gate.mjs'

describe('npm-version-gate decide', () => {
  test('refuses when the package does not exist on the registry yet', () => {
    const res = decide(null, '0.0.1')
    expect(res.action).toBe('refuse')
    expect(res.reason).toContain('publish the first version by hand')
  })

  test('skips when the target version is already published', () => {
    const res = decide({ versions: { '0.0.1': {} }, time: { '0.0.1': '2026-11-25T00:00:00.000Z' } }, '0.0.1')
    expect(res).toEqual({ action: 'skip', reason: '0.0.1 is already published' })
  })

  test('refuses when the version exists only as an unpublished tombstone in time', () => {
    const res = decide({ versions: { '0.0.1': {} }, time: { '0.0.1': '2026-11-25T00:00:00.000Z', '0.0.2': '2026-11-25T01:00:00.000Z' } }, '0.0.2')
    expect(res.action).toBe('refuse')
    expect(res.reason).toContain('unpublished; npm reserves the number forever')
  })

  test('publishes when the package exists and the version is unused', () => {
    const res = decide({ versions: { '0.0.1': {} }, time: { '0.0.1': '2026-11-25T00:00:00.000Z' } }, '0.0.2')
    expect(res).toEqual({ action: 'publish', reason: '0.0.2 has never been used' })
  })
})

describe('npm-version-gate fetchPackument', () => {
  test('returns null on 404', async () => {
    const fetchMock = async () => new Response(null, { status: 404 })
    await expect(fetchPackument('@banou/drive', fetchMock)).resolves.toBeNull()
  })

  test('returns parsed packument JSON on 200', async () => {
    const payload = { name: '@banou/drive', versions: { '0.0.1': {} } }
    const fetchMock = async (url: string | URL | Request) => {
      expect(url).toBe('https://registry.npmjs.org/%40banou%2Fdrive')
      return new Response(JSON.stringify(payload), { status: 200 })
    }
    await expect(fetchPackument('@banou/drive', fetchMock)).resolves.toEqual(payload)
  })

  test('throws on non-404 error responses', async () => {
    const fetchMock = async () => new Response(null, { status: 503 })
    await expect(fetchPackument('@banou/drive', fetchMock)).rejects.toThrow('the registry answered 503 for @banou/drive')
  })
})
