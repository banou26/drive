// A content is shown inline only as a type its first bytes prove, so active content is never rendered, whatever its name says.
import { viewerEndings } from '@banou/hitch/file'
import { describe, expect, test } from 'vite-plus/test'

import { isHeif, isMediaType, isOffice, isPdf, isText, isVideoContainer, kindOf, MAX_TEXT_BYTES, OFFICE_EXTENSIONS, sniffInline, sniffVideoMime } from '../../src/domain/sniff'

const bytes = (...parts: Array<string | number[]>) =>
  Uint8Array.from(parts.flatMap(part => (typeof part === 'string' ? Array.from(part, char => char.charCodeAt(0)) : part)))

const text = (value: string) => new TextEncoder().encode(value)

const box = (major: string, ...compatible: string[]) => {
  const brands = compatible.length > 0 ? compatible : [major]
  return bytes([0, 0, 0, 16 + brands.length * 4], 'ftyp', major, [0, 0, 0, 0], ...brands)
}

const transportStream = (prefix = 0) => {
  const packet = 188 + prefix
  const head = new Uint8Array(prefix + 2 * packet + 1)
  for (let offset = prefix; offset < head.length; offset += packet) head[offset] = 0x47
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
    ['avif', box('avif', 'avif', 'mif1', 'miaf'), 'image/avif'],
    ['avis', box('avis', 'avis', 'msf1'), 'image/avif'],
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
    ['m2ts', transportStream(4), true],
    ['MPEG-1 program stream', bytes([0, 0, 1, 0xba, 0x21]), true],
    ['MPEG-2 program stream', bytes([0, 0, 1, 0xba, 0x44]), true],
    ['incomplete pack header', bytes([0, 0, 1, 0xba]), false],
    ['not a pack header', bytes([0, 0, 1, 0xba, 0xff]), false],
    ['flv', bytes('FLV', [1, 5]), true],
    ['avif', box('avif'), false],
    ['heic', box('heic'), false],
    ['m4a', box('M4A '), false],
    ['wav', bytes('RIFF', [0, 0, 0, 0], 'WAVE'), false],
    ['mpeg-ts cut at 188 bytes', transportStream().subarray(0, 188), false],
    ['m2ts cut before its third sync byte', transportStream(4).subarray(0, 388), false],
    ['html', HTML, false],
  ] as const)('%s: %s', ([, head, video]) => {
    expect(isVideoContainer(head)).toBe(video)
  })
})

const IPHONE = box('heic', 'mif1', 'MiPr', 'miaf', 'MiHB', 'heic')

describe('isHeif', () => {
  test.for([
    ['an iPhone HEIC', IPHONE, true],
    ...['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1'].map(brand => [`major ${brand}`, box(brand), true] as const),
    ['mif1 with heic compatible', box('mif1', 'mif1', 'heic'), true],
    ['a video that lists mif1 as compatible', box('isom', 'isom', 'mp42', 'mif1'), false],
    ['an unknown major with heic compatible', box('XYZW', 'heic'), false],
    ['an AVIF that also says mif1', box('avif', 'avif', 'mif1', 'miaf'), false],
    ['mif1 with avif compatible', box('mif1', 'mif1', 'avif'), false],
    ['an MP4', box('isom', 'isom', 'iso2', 'avc1', 'mp41'), false],
    ['a brand past the ftyp box', bytes([0, 0, 0, 16], 'ftypisom', [0, 0, 0, 0], 'heic'), false],
    ['a PNG', bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), false],
    ['empty', new Uint8Array(), false],
  ] as const)('%s: %s', ([, head, heif]) => {
    expect(isHeif(head)).toBe(heif)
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

  test('two Gs in TypeScript source do not make it an M2TS recording', () => {
    const sample = text(`let G = "${'x'.repeat(187)}G"${' '.repeat(200)}`)
    expect(kindOf('script.ts', sample.length, sample)).toEqual({ kind: 'text' })
  })

  test.for([
    ['an iPhone HEIC', IPHONE, { kind: 'heif' }],
    ['a mif1 file with heic compatible', box('mif1', 'mif1', 'heic'), { kind: 'heif' }],
    ['an AVIF', box('avif', 'avif', 'mif1', 'miaf'), { kind: 'image', mime: 'image/avif' }],
    ['an MP4', box('isom', 'isom', 'iso2', 'avc1', 'mp41'), { kind: 'video' }],
  ] as const)('%s is %o', ([, head, kind]) => {
    expect(kindOf('photo.heic', head.length, head)).toEqual(kind)
  })

  test('the bytes decide: a file named .heic that is not HEIF is not heif', () => {
    expect(kindOf('photo.heic', 5, text('hello'))).toEqual({ kind: 'none' })
    expect(kindOf('photo.HEIC', 100, bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({ kind: 'image', mime: 'image/png' })
  })

  test('sniffVideoMime distinguishes video containers and matches isMediaType', () => {
    expect(sniffVideoMime(box('isom'))).toBe('video/mp4')
    expect(sniffVideoMime(box('mp42'))).toBe('video/mp4')
    expect(sniffVideoMime(box('qt  '))).toBe('video/quicktime')
    expect(sniffVideoMime(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x84], 'webm'))).toBe('video/webm')
    expect(sniffVideoMime(bytes([0x1a, 0x45, 0xdf, 0xa3, 0x42, 0x82, 0x88], 'matroska'))).toBe('video/x-matroska')
    expect(sniffVideoMime(bytes('RIFF', [0, 0, 0, 0], 'AVI LIST'))).toBe('video/x-msvideo')
    expect(sniffVideoMime(bytes([0, 0, 1, 0xba, 0x44]))).toBe('video/mpeg')
    expect(sniffVideoMime(transportStream())).toBe('video/mp2t')
    expect(sniffVideoMime(transportStream(4))).toBe('video/mp2t')
    expect(sniffVideoMime(bytes('FLV', [1, 5]))).toBe('video/x-flv')
    expect(sniffVideoMime(box('avif'))).toBe(null)
    expect(sniffVideoMime(box('M4A '))).toBe(null)
    expect(sniffVideoMime(HTML)).toBe(null)

    expect(isMediaType('image/png')).toBe(true)
    expect(isMediaType('audio/flac')).toBe(true)
    expect(isMediaType('video/mp4')).toBe(true)
    expect(isMediaType('video/webm')).toBe(true)
    expect(isMediaType('video/x-matroska')).toBe(true)
    expect(isMediaType('text/html')).toBe(false)
    expect(isMediaType('image/svg+xml')).toBe(false)
  })

  test('audio, video, and a text file only up to 2 MiB', () => {
    expect(kindOf('a.bin', 10, bytes('fLaC'))).toEqual({ kind: 'audio', mime: 'audio/flac' })
    expect(kindOf('a.bin', 10, box('isom'))).toEqual({ kind: 'video' })
    expect(kindOf('notes.txt', MAX_TEXT_BYTES, text('hello'))).toEqual({ kind: 'text' })
    expect(kindOf('notes.txt', MAX_TEXT_BYTES + 1, text('hello'))).toEqual({ kind: 'none' })
    expect(kindOf('a.bin', 10, text('hello'))).toEqual({ kind: 'none' })
  })

  test('supported document endings match @banou/hitch/file viewerEndings', () => {
    expect(['pdf', ...OFFICE_EXTENSIONS]).toEqual([...viewerEndings])
  })

  test('PDF bytes win over extension and ignore the text size limit', () => {
    const pdf = bytes('%PDF-1.7\n1 0 obj')
    expect(isPdf(pdf)).toBe(true)
    expect(isPdf(bytes('hello %PDF-1.7'))).toBe(false)
    expect(kindOf('report.pdf', MAX_TEXT_BYTES + 10, pdf)).toEqual({ kind: 'pdf' })
    expect(kindOf('scan.bin', pdf.length, pdf)).toEqual({ kind: 'pdf' })
    expect(kindOf('notes.md', pdf.length, pdf)).toEqual({ kind: 'pdf' })
    expect(kindOf('fake.pdf', HTML.length, HTML)).toEqual({ kind: 'none' })
    const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(kindOf('fake.pdf', png.length, png)).toEqual({ kind: 'image', mime: 'image/png' })
  })

  test('Office files require a ZIP or OLE2 header plus a supported ending', () => {
    const zipHead = bytes([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    const oleHead = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    for (const ext of ['xlsx', 'xlsm', 'docx', 'docm', 'dotx', 'pptx', 'pptm', 'ppsx', 'potx']) {
      expect(isOffice(`file.${ext}`, zipHead)).toBe(true)
      expect(kindOf(`file.${ext}`, MAX_TEXT_BYTES + 10, zipHead)).toEqual({ kind: 'office' })
    }
    expect(isOffice('old.xls', oleHead)).toBe(true)
    expect(kindOf('old.xls', oleHead.length, oleHead)).toEqual({ kind: 'office' })
    expect(isOffice('locked.xlsx', oleHead)).toBe(true)
    expect(kindOf('locked.xlsx', oleHead.length, oleHead)).toEqual({ kind: 'office' })
    expect(kindOf('empty-dir.docx', 22, bytes([0x50, 0x4b, 0x05, 0x06]))).toEqual({ kind: 'office' })
    expect(kindOf('archive.zip', zipHead.length, zipHead)).toEqual({ kind: 'none' })
    expect(kindOf('notes.txt', zipHead.length, zipHead)).toEqual({ kind: 'none' })
    expect(kindOf('fake.docx', HTML.length, HTML)).toEqual({ kind: 'none' })
    expect(kindOf('fake.xlsx', 5, text('hello'))).toEqual({ kind: 'none' })
  })

  test('Markdown files return markdown only for valid UTF-8 within the text size limit', () => {
    const md = text('# Title\n\n- item\n')
    expect(kindOf('notes.md', md.length, md)).toEqual({ kind: 'markdown' })
    expect(kindOf('README.MARKDOWN', MAX_TEXT_BYTES, md)).toEqual({ kind: 'markdown' })
    expect(kindOf('notes.md', MAX_TEXT_BYTES + 1, md)).toEqual({ kind: 'none' })
    expect(kindOf('notes.md', 4, bytes('a', [0], 'b'))).toEqual({ kind: 'none' })
  })
})
