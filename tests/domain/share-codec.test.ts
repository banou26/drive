// A share link carries the key in its fragment, so the codec decides what a recipient can open and what name they see.
import { describe, expect, test } from 'vite-plus/test'

import { parseShare, reportMailto, shareUrl } from '../../src/domain/share-codec'

const KEY = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'
const UUID = '123e4567-e89b-42d3-a456-426614174000'
const LOCATOR = `https://cdn.fkn.app/${UUID}`

describe('share-codec', () => {
  test('round trips the key and a UTF-8 name in the fragment', () => {
    const link = new URL(shareUrl('https://drive.fkn.app/', LOCATOR, KEY, '日本語 folder & report.pdf'))
    expect(link.origin).toBe('https://drive.fkn.app')
    expect(link.pathname).toBe(`/s/${UUID}`)
    expect(link.search).toBe('')
    expect(link.hash.startsWith(`#${KEY}.`)).toBe(true)
    expect(parseShare(link.pathname, link.hash)).toEqual({ locator: LOCATOR, key: KEY, name: '日本語 folder & report.pdf' })
  })

  test('the uuid is lowercased both ways', () => {
    const upper = `https://cdn.fkn.app/${UUID.toUpperCase()}`
    expect(new URL(shareUrl('https://drive.fkn.app', upper, KEY, 'a')).pathname).toBe(`/s/${UUID}`)
    expect(parseShare(`/s/${UUID.toUpperCase()}/`, `#${KEY}`)?.locator).toBe(LOCATOR)
  })

  test('a bare key has no name, and a name that does not decode is dropped', () => {
    expect(parseShare(`/s/${UUID}`, `#${KEY}`)).toEqual({ locator: LOCATOR, key: KEY, name: null })
    expect(parseShare(`/s/${UUID}`, `${KEY}.`)).toEqual({ locator: LOCATOR, key: KEY, name: null })
    expect(parseShare(`/s/${UUID}`, `#${KEY}.!!`)?.name).toBe(null)
    expect(parseShare(`/s/${UUID}`, `#${KEY}._w`)?.name).toBe(null)
    expect(new URL(shareUrl('https://drive.fkn.app', LOCATOR, KEY, '')).hash).toBe(`#${KEY}`)
  })

  test('refuses a bad key, a bad uuid or an address off the CDN', () => {
    expect(parseShare(`/s/${UUID}`, '#short')).toBe(null)
    expect(parseShare('/s/not-a-uuid', `#${KEY}`)).toBe(null)
    expect(parseShare(`/x/${UUID}`, `#${KEY}`)).toBe(null)
    expect(parseShare(`/s/${UUID}/more`, `#${KEY}`)).toBe(null)
    expect(() => shareUrl('https://drive.fkn.app', `https://other.example/${UUID}`, KEY, 'a')).toThrow()
    expect(() => shareUrl('https://drive.fkn.app', LOCATOR, 'bad', 'a')).toThrow()
  })

  test('strips control and bidirectional override characters from the name', () => {
    const named = 'invoice‮fdp.exe⁦⁩‏\u0085  ﻿­\x00\x07'
    const link = new URL(shareUrl('https://drive.fkn.app', LOCATOR, KEY, named))
    expect(parseShare(link.pathname, link.hash)?.name).toBe('invoicefdp.exe')
  })

  test('the report mail carries the object address only, never the key', () => {
    const mailto = reportMailto(LOCATOR)
    expect(mailto.startsWith('mailto:admin@fkn.app?')).toBe(true)
    expect(mailto).toContain(encodeURIComponent(LOCATOR))
    expect(mailto).not.toContain(KEY)
  })
})
