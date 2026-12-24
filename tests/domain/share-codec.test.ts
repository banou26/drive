// A share link carries the key in its fragment, so the codec decides what a recipient can open and what name they see.
import { describe, expect, test } from 'vite-plus/test'

import { parseShare, reportMailto, shareUrl } from '../../src/domain/share-codec'

const KEY = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'
const UUID = '123e4567-e89b-42d3-a456-426614174000'
const LOCATOR = `https://cdn.fkn.app/${UUID}`

describe('share-codec', () => {
  test('round trips the key and a UTF-8 name in the fragment', () => {
    const link = new URL(shareUrl('https://drive.fkn.app/', LOCATOR, KEY, '日本語 folder & report.pdf', 'file'))
    expect(link.origin).toBe('https://drive.fkn.app')
    expect(link.pathname).toBe(`/s/${UUID}`)
    expect(link.search).toBe('')
    expect(link.hash.startsWith(`#${KEY}.`)).toBe(true)
    expect(parseShare(link.pathname, link.hash)).toEqual({ locator: LOCATOR, key: KEY, name: '日本語 folder & report.pdf', kind: 'file' })
  })

  test('the uuid is lowercased both ways', () => {
    const upper = `https://cdn.fkn.app/${UUID.toUpperCase()}`
    expect(new URL(shareUrl('https://drive.fkn.app', upper, KEY, 'a', 'file')).pathname).toBe(`/s/${UUID}`)
    expect(parseShare(`/s/${UUID.toUpperCase()}/`, `#${KEY}`)?.locator).toBe(LOCATOR)
  })

  test('a bare key has no name, and a name that does not decode is dropped', () => {
    expect(parseShare(`/s/${UUID}`, `#${KEY}`)).toEqual({ locator: LOCATOR, key: KEY, name: null, kind: 'file' })
    expect(parseShare(`/s/${UUID}`, `${KEY}.`)).toEqual({ locator: LOCATOR, key: KEY, name: null, kind: 'file' })
    expect(parseShare(`/s/${UUID}`, `#${KEY}.!!`)?.name).toBe(null)
    expect(parseShare(`/s/${UUID}`, `#${KEY}._w`)?.name).toBe(null)
    expect(new URL(shareUrl('https://drive.fkn.app', LOCATOR, KEY, '', 'file')).hash).toBe(`#${KEY}`)
  })

  test('refuses a bad key, a bad uuid or an address off the CDN', () => {
    expect(parseShare(`/s/${UUID}`, '#short')).toBe(null)
    expect(parseShare('/s/not-a-uuid', `#${KEY}`)).toBe(null)
    expect(parseShare(`/x/${UUID}`, `#${KEY}`)).toBe(null)
    expect(parseShare(`/s/${UUID}/more`, `#${KEY}`)).toBe(null)
    expect(() => shareUrl('https://drive.fkn.app', `https://other.example/${UUID}`, KEY, 'a', 'file')).toThrow()
    expect(() => shareUrl('https://drive.fkn.app', LOCATOR, 'bad', 'a', 'folder')).toThrow()
  })

  test('strips control and bidirectional override characters from the name', () => {
    const named = 'invoice‮fdp.exe⁦⁩‏\u0085  ﻿­\x00\x07'
    const link = new URL(shareUrl('https://drive.fkn.app', LOCATOR, KEY, named, 'file'))
    expect(parseShare(link.pathname, link.hash)?.name).toBe('invoicefdp.exe')
  })

  test('a file link is unchanged, and a folder or album link adds its kind as a third part', () => {
    const name = 'Holidays 2026'
    const encoded = 'SG9saWRheXMgMjAyNg'
    expect(shareUrl('https://drive.fkn.app', LOCATOR, KEY, name, 'file')).toBe(`https://drive.fkn.app/s/${UUID}#${KEY}.${encoded}`)
    for (const [kind, mark] of [['folder', 'd'], ['album', 'a']] as const) {
      const link = new URL(shareUrl('https://drive.fkn.app', LOCATOR, KEY, name, kind))
      expect(link.hash).toBe(`#${KEY}.${encoded}.${mark}`)
      expect(parseShare(link.pathname, link.hash)).toEqual({ locator: LOCATOR, key: KEY, name, kind })
    }
    expect(parseShare(`/s/${UUID}`, `#${KEY}..d`)).toEqual({ locator: LOCATOR, key: KEY, name: null, kind: 'folder' })
  })

  test('a fourth part, an unknown kind or an empty kind is not a link', () => {
    expect(parseShare(`/s/${UUID}`, `#${KEY}.YQ.d.x`)).toBe(null)
    expect(parseShare(`/s/${UUID}`, `#${KEY}.YQ.d.`)).toBe(null)
    expect(parseShare(`/s/${UUID}`, `#${KEY}.YQ.f`)).toBe(null)
    expect(parseShare(`/s/${UUID}`, `#${KEY}.YQ.constructor`)).toBe(null)
    expect(parseShare(`/s/${UUID}`, `#${KEY}.YQ.`)).toBe(null)
  })

  test('the key appears in the fragment and nowhere else', () => {
    for (const kind of ['file', 'folder', 'album'] as const) {
      const link = new URL(shareUrl('https://drive.fkn.app', LOCATOR, KEY, 'a', kind))
      expect(`${link.origin}${link.pathname}${link.search}`).not.toContain(KEY)
      expect(link.hash.startsWith(`#${KEY}`)).toBe(true)
    }
  })

  test('the report mail carries the object address only, never the key', () => {
    const mailto = reportMailto(LOCATOR)
    expect(mailto.startsWith('mailto:admin@horionsoftware.com?')).toBe(true)
    expect(mailto).toContain(encodeURIComponent(LOCATOR))
    expect(mailto).not.toContain(KEY)
  })
})
