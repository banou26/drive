// A content is shown inline only as a type its first bytes prove, so active content is never rendered, whatever its name says.
import { describe, expect, test } from 'vite-plus/test'

import { isText, isVideoContainer, kindOf, MAX_TEXT_BYTES, sniffInline } from '../../src/domain/sniff'

const bytes = (...parts: Array<string | number[]>) =>
  Uint8Array.from(parts.flatMap(part => (typeof part === 'string' ? Array.from(part, char => char.charCodeAt(0)) : part)))

const text = (value: string) => new TextEncoder().encode(value)

const box = (brand: string) => bytes([0, 0, 0, 0x1c], 'ftyp', brand, [0, 0, 0, 0], brand, 'mif1')

const transportStream = () => {
  const head = new Uint8Array(189)
  head[0] = 0x47
  head[188] = 0x47
  return head
}

const HTML = text('<!doctype html><html><body><script>alert(1)</script></body></html>')
const SVG = text('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
const XML = text('<?xml version="1.0"?><root/>')

describe('sniffInline', () => {
  test.for([
    ['png', bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d], 'IHDR'), 'image/png'],
    ['jpeg', bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], 'JFIF'), 'image/jpeg'],
    ['gif87a', bytes('GIF87a', [1, 0, 1, 0]), 'image/gif'],
    ['gif89a', bytes('GIF89a', [1, 0, 1, 0]), 'image/gif'],
    ['webp', bytes('RIFF', [0x24, 0, 0, 0], 'WEBPVP8 '), 'image/webp'],
    ['avif', box('avif'), 'image/avif'],
    ['avis', box('avis'), 'image/avif'],
    ['mp3 with ID3', bytes('ID3', [4, 0, 0, 0, 0, 0, 0]), 'audio/mpeg'],
    ['mp3 frame', bytes([0xff, 0xfb, 0x90, 0x64, 0, 0]), 'audio/mpeg'],
    ['flac', bytes('fLaC', [0, 0, 0, 0x22]), 'audio/flac'],
    ['ogg', bytes('OggS', [0, 2, 0, 0]), 'audio/ogg'],
    ['wav', bytes('RIFF', [0x24, 0, 0, 0], 'WAVEfmt '), 'audio/wav'],
    ['m4a', box('M4A '), 'audio/mp4'],
    ['m4b', box('M4B '), 'audio/mp4'],
  ] as const)('%s is %s', ([, head, mime]) => {
    expect(sniffInline(head)).toBe(mime)
  })

  test.for([
    ['html', HTML],
    ['svg', SVG],
    ['xml', XML],
    ['mp4', box('isom')],
    ['heic', box('heic')],
    ['webm', bytes([0x1a, 0x45, 0xdf, 0xa3])],
    ['aac adts', bytes([0xff, 0xf1, 0x50, 0x80])],
    ['avi', bytes('RIFF', [0, 0, 0, 0], 'AVI LIST')],
    ['empty', new Uint8Array()],
    ['a png cut short', bytes([0x89, 0x50, 0x4e])],
  ] as const)('%s is not inline', ([, head]) => {
    expect(sniffInline(head)).toBe(null)
  })
})

describe('isVideoContainer', () => {
  test.for([
    ['mp4', box('isom'), true],
    ['mp42', box('mp42'), true],
    ['quicktime', box('qt  '), true],
    ['webm', bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f]), true],
    ['avi', bytes('RIFF', [0, 0, 0, 0], 'AVI LIST'), true],
    ['mpeg-ts', transportStream(), true],
    ['flv', bytes('FLV', [1, 5]), true],
    ['avif', box('avif'), false],
    ['heic', box('heic'), false],
    ['m4a', box('M4A '), false],
    ['wav', bytes('RIFF', [0, 0, 0, 0], 'WAVE'), false],
    ['mpeg-ts cut at 188 bytes', transportStream().subarray(0, 188), false],
    ['html', HTML, false],
  ] as const)('%s: %s', ([, head, video]) => {
    expect(isVideoContainer(head)).toBe(video)
  })
})

describe('isText', () => {
  test.for([
    ['notes.txt', text('hello'), true],
    ['page.html', HTML, true],
    ['image.svg', SVG, true],
    ['data.XML', XML, true],
    ['cut.md', text('café').subarray(0, 4), true],
    ['nul.txt', bytes('a', [0], 'b'), false],
    ['latin1.txt', bytes([0x63, 0x61, 0x66, 0xe9, 0x20]), false],
    ['photo.png', text('hello'), false],
    ['noextension', text('hello'), false],
    ['.env', text('A=1'), false],
  ] as const)('%s: %s', ([name, head, expected]) => {
    expect(isText(name, head)).toBe(expected)
  })
})

describe('kindOf', () => {
  test('active documents are never shown as an image or audio, whatever their name', () => {
    for (const [name, head] of [['page.html', HTML], ['image.svg', SVG], ['photo.png', HTML], ['song.mp3', SVG]] as const) {
      expect(kindOf(name, head.length, head).kind).not.toMatch(/^(image|audio)$/)
    }
    expect(kindOf('page.html', HTML.length, HTML)).toEqual({ kind: 'text' })
    expect(kindOf('image.svg', SVG.length, SVG)).toEqual({ kind: 'text' })
    expect(kindOf('photo.png', HTML.length, HTML)).toEqual({ kind: 'none' })
  })

  test('the bytes decide: a PNG named page.html is image/png', () => {
    const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(kindOf('page.html', 100, png)).toEqual({ kind: 'image', mime: 'image/png' })
  })

  test('audio, video, and a text file only up to 2 MiB', () => {
    expect(kindOf('a.bin', 10, bytes('fLaC'))).toEqual({ kind: 'audio', mime: 'audio/flac' })
    expect(kindOf('a.bin', 10, box('isom'))).toEqual({ kind: 'video' })
    expect(kindOf('notes.txt', MAX_TEXT_BYTES, text('hello'))).toEqual({ kind: 'text' })
    expect(kindOf('notes.txt', MAX_TEXT_BYTES + 1, text('hello'))).toEqual({ kind: 'none' })
    expect(kindOf('a.bin', 10, text('hello'))).toEqual({ kind: 'none' })
  })
})
