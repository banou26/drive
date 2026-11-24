import { describe, expect, test } from 'vite-plus/test'

import {
  buildReportMailto,
  buildShareUrl,
  decodeShareHash,
  encodeShareHash,
  extractObjectId,
  parseShareLink,
} from '../../src/drive/share-codec'

const KEY = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'
const UUID = '123e4567-e89b-42d3-a456-426614174000'
const URL = `https://cdn.fkn.app/${UUID}`

describe('share-codec', () => {
  test('encodes and decodes key + UTF-8 filename in URL fragment', () => {
    const shareUrl = buildShareUrl('https://drive.fkn.app', URL, KEY, '日本語 folder & report.pdf')
    const parsedUrl = new globalThis.URL(shareUrl)
    expect(parsedUrl.pathname).toBe(`/s/${UUID}`)
    expect(parsedUrl.search).toBe('')

    const parsed = parseShareLink(parsedUrl.pathname, parsedUrl.hash)
    expect(parsed).toEqual({
      id: UUID,
      objectUrl: URL,
      key: KEY,
      name: '日本語 folder & report.pdf',
    })
  })

  test('supports bare key fragment and rejects invalid keys or UUIDs', () => {
    expect(decodeShareHash(`#${KEY}`)).toEqual({ key: KEY, name: null })
    expect(decodeShareHash('#short')).toBeNull()
    expect(parseShareLink('/s/not-a-uuid', `#${KEY}`)).toBeNull()
    expect(extractObjectId('https://evil.example/123e4567-e89b-42d3-a456-426614174000')).toBeNull()
    expect(() => encodeShareHash('bad')).toThrow()
  })

  test('strips Unicode bidi controls and control chars from shared filename', () => {
    const spoofed = 'invoice\u202Efdp.exe\u2066\u2069\u200F\u0085\u2028\u2029\uFEFF\u00AD\x00\x07'
    const url = buildShareUrl('https://drive.fkn.app', URL, KEY, spoofed)
    const parsedUrl = new globalThis.URL(url)
    const decoded = decodeShareHash(parsedUrl.hash)
    expect(decoded?.name).toBe('invoicefdp.exe')
  })

  test('report mailto contains object URL only and never includes key', () => {
    const mailto = buildReportMailto(URL)
    expect(mailto).toContain('admin@fkn.app')
    expect(mailto).toContain(encodeURIComponent(URL))
    expect(mailto).not.toContain(KEY)
  })
})
