import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { createHttpTransport, isPublicNonFknUrl, TransportCorsError } from '../../src/drive/http-transport'

const origFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = origFetch
  vi.unstubAllGlobals()
})

describe('http-transport', () => {
  test('classifies public non-FKN URLs accurately and rejects local/private/FKN/mapped hosts', () => {
    expect(isPublicNonFknUrl('https://bucket.s3.us-east-1.amazonaws.com/key')).toBe(true)
    expect(isPublicNonFknUrl('https://dav.example.com/files/a.txt')).toBe(true)

    expect(isPublicNonFknUrl('http://localhost:8080/dav')).toBe(false)
    expect(isPublicNonFknUrl('http://127.0.0.1:9000/s3')).toBe(false)
    expect(isPublicNonFknUrl('http://192.168.1.10/dav')).toBe(false)
    expect(isPublicNonFknUrl('http://192.0.0.1/dav')).toBe(false)
    expect(isPublicNonFknUrl('http://198.18.0.1/dav')).toBe(false)
    expect(isPublicNonFknUrl('http://10.0.0.5/s3')).toBe(false)
    expect(isPublicNonFknUrl('http://172.16.0.1/s3')).toBe(false)
    expect(isPublicNonFknUrl('http://169.254.169.254/latest')).toBe(false)
    expect(isPublicNonFknUrl('http://[::1]:8080/dav')).toBe(false)
    expect(isPublicNonFknUrl('http://[::ffff:127.0.0.1]:8080/dav')).toBe(false)
    expect(isPublicNonFknUrl('https://cdn.fkn.app/abc')).toBe(false)
    expect(isPublicNonFknUrl('https://api.fkn.app/graphql')).toBe(false)
    expect(isPublicNonFknUrl('https://docs.fkn.dev/')).toBe(false)
    expect(isPublicNonFknUrl('ftp://files.example.com/a')).toBe(false)

    vi.stubGlobal('location', { protocol: 'https:' })
    expect(isPublicNonFknUrl('http://dav.example.com/files/a.txt')).toBe(false)
    expect(isPublicNonFknUrl('https://dav.example.com/files/a.txt')).toBe(true)
  })

  test('always sends direct fetch first without x-drive-nonce when direct succeeds', async () => {
    const directCalls: Array<{ url: string, headers: Headers }> = []
    globalThis.fetch = vi.fn(async (input, init) => {
      directCalls.push({ url: String(input), headers: new Headers(init?.headers) })
      return new Response('direct-ok', { status: 200 })
    }) as typeof fetch

    const relayFetch = vi.fn(async () => new Response('relay-ok', { status: 200 }))
    const transport = createHttpTransport(relayFetch)

    const res = await transport.request('https://storage.example.com/item.bin', {
      method: 'GET',
      fresh: true,
    })

    expect(res.via).toBe('direct')
    expect(await res.response.text()).toBe('direct-ok')
    expect(relayFetch).not.toHaveBeenCalled()
    expect(directCalls[0]?.headers.has('x-drive-nonce')).toBe(false)
  })

  test('falls back to relay only on CORS/network failure for public GET and varies cache when fresh=true', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    }) as typeof fetch

    const relayCalls: Array<{ url: string, headers: Headers }> = []
    const relayFetch = vi.fn(async (url: string, init?: RequestInit) => {
      relayCalls.push({ url, headers: new Headers(init?.headers) })
      return new Response('from-relay', { status: 200 })
    })
    const transport = createHttpTransport(relayFetch)

    const first = await transport.request('https://bucket.example.com/file.txt', { method: 'GET', fresh: true })
    const second = await transport.request('https://bucket.example.com/file.txt', { method: 'GET', fresh: true })

    expect(first.via).toBe('relay')
    expect(second.via).toBe('relay')
    const nonce1 = relayCalls[0]?.headers.get('x-drive-nonce')
    const nonce2 = relayCalls[1]?.headers.get('x-drive-nonce')
    expect(nonce1).toBeTruthy()
    expect(nonce2).toBeTruthy()
    expect(nonce1).not.toBe(nonce2)

    // Without fresh: true, nonce is omitted so relay can cache repeated reads
    await transport.request('https://bucket.example.com/static.txt', { method: 'GET' })
    expect(relayCalls[2]?.headers.has('x-drive-nonce')).toBe(false)

    // POST / PUT / DELETE / HEAD never fall back to relay and throw TransportCorsError
    await expect(
      transport.request('https://bucket.example.com/file.txt', { method: 'POST', body: 'abc' }),
    ).rejects.toBeInstanceOf(TransportCorsError)
    await expect(
      transport.request('https://bucket.example.com/file.txt', { method: 'PUT', body: 'abc' }),
    ).rejects.toBeInstanceOf(TransportCorsError)
    await expect(
      transport.request('https://bucket.example.com/file.txt', { method: 'DELETE' }),
    ).rejects.toBeInstanceOf(TransportCorsError)
    await expect(
      transport.request('https://bucket.example.com/file.txt', { method: 'HEAD' }),
    ).rejects.toBeInstanceOf(TransportCorsError)
    expect(relayCalls).toHaveLength(3)

    // Private/localhost/FKN URLs never fall back to relay
    await expect(transport.request('http://127.0.0.1:9000/test', { method: 'GET' })).rejects.toBeInstanceOf(TransportCorsError)
    await expect(transport.request('https://cdn.fkn.app/abc', { method: 'GET' })).rejects.toBeInstanceOf(TransportCorsError)
    expect(relayCalls).toHaveLength(3)
  })

  test('does not fall back to relay when signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort(new DOMException('Cancelled', 'AbortError'))

    globalThis.fetch = vi.fn(async () => {
      throw controller.signal.reason
    }) as typeof fetch
    const relayFetch = vi.fn(async () => new Response('ok'))
    const transport = createHttpTransport(relayFetch)

    await expect(
      transport.request('https://bucket.example.com/x', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(relayFetch).not.toHaveBeenCalled()
  })
})
