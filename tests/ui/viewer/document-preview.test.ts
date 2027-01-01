// @vitest-environment happy-dom
import type { ByteSource } from '../../../src/backends/port'

import { afterEach, describe, expect, test, vi } from 'vite-plus/test'

import { forwardKey, makeViewedFile, mimeOf, openSafeUrl, viewerFileName } from '../../../src/ui/viewer/document-helpers'

const sourceOf = (content: Uint8Array, onRead?: (start: number, end: number, signal?: AbortSignal) => void): ByteSource => ({
  size: content.byteLength,
  read: (start, end, signal) => {
    onRead?.(start, end, signal)
    return new ReadableStream({
      start(controller) {
        controller.enqueue(content.slice(start, end))
        controller.close()
      },
    })
  },
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('document-preview helpers', () => {
  test('viewerFileName appends .pdf for extensionless PDF bytes only', () => {
    expect(viewerFileName('scan.bin', 'pdf')).toBe('scan.bin.pdf')
    expect(viewerFileName('report.pdf', 'pdf')).toBe('report.pdf')
    expect(viewerFileName('REPORT.PDF', 'pdf')).toBe('REPORT.PDF')
    expect(viewerFileName('club.xlsx', 'office')).toBe('club.xlsx')
  })

  test('mimeOf maps supported extensions and falls back to octet-stream', () => {
    expect(mimeOf('report.pdf')).toBe('application/pdf')
    expect(mimeOf('club.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(mimeOf('river.docx')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document')
    expect(mimeOf('club.pptx')).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation')
    expect(mimeOf('old.xls')).toBe('application/vnd.ms-excel')
    expect(mimeOf('unknown.bin')).toBe('application/octet-stream')
  })

  test('makeViewedFile adapts ranged reads, clamps bounds, skips empty ranges, and passes abort signal', async () => {
    const data = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])
    const seen: Array<[number, number, AbortSignal | undefined]> = []
    const controller = new AbortController()
    const file = makeViewedFile('scan.bin', 'pdf', sourceOf(data, (s, e, sig) => seen.push([s, e, sig])), controller.signal)

    expect(file.name).toBe('scan.bin.pdf')
    expect(file.type).toBe('application/pdf')
    expect(file.size).toBe(8)

    const slice = await file.read(2, 6)
    expect([...new Uint8Array(slice)]).toEqual([2, 3, 4, 5])
    expect(seen).toEqual([[2, 6, controller.signal]])

    const empty = await file.read(4, 4)
    expect(empty.byteLength).toBe(0)
    expect(seen).toHaveLength(1)

    const clamped = await file.read(-3, 20)
    expect([...new Uint8Array(clamped)]).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })

  test('makeViewedFile rejects when a read returns fewer bytes than requested', async () => {
    const short: ByteSource = {
      size: 10,
      read: () => new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3]))
          controller.close()
        },
      }),
    }
    const file = makeViewedFile('report.pdf', 'pdf', short, new AbortController().signal)
    await expect(file.read(0, 6)).rejects.toThrow('Expected 6 bytes, got 3.')
  })

  test('openSafeUrl allows only http and https URLs', () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    openSafeUrl('https://example.com/doc')
    openSafeUrl('http://example.com/doc')
    openSafeUrl('javascript:alert(1)')
    openSafeUrl('data:text/html,hi')
    openSafeUrl('not a url')
    expect(open.mock.calls).toEqual([
      ['https://example.com/doc', '_blank', 'noopener,noreferrer'],
      ['http://example.com/doc', '_blank', 'noopener,noreferrer'],
    ])
  })

  test('forwardKey dispatches a bubbling cancelable keydown on the container element', () => {
    const dialog = document.createElement('div')
    const container = document.createElement('div')
    dialog.append(container)
    document.body.append(dialog)
    let seen: { key: string, target: EventTarget | null, bubbles: boolean, cancelable: boolean } | undefined
    dialog.addEventListener('keydown', event => {
      seen = { key: event.key, target: event.target, bubbles: event.bubbles, cancelable: event.cancelable }
    })
    forwardKey(container, { key: 'Escape', code: 'Escape', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false })
    expect(seen).toEqual({ key: 'Escape', target: container, bubbles: true, cancelable: true })
    dialog.remove()
  })
})
