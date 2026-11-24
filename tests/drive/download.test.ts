import { describe, expect, test } from 'vite-plus/test'

import { collectFilesForZip, streamReadableToSink } from '../../src/drive/download'
import type { DriveIndex } from '../../src/drive/types'

describe('download helpers', () => {
  test('excludes trashed files inside a selected live folder when building a ZIP', () => {
    const index: DriveIndex = {
      v: 1,
      entries: {
        folder: {
          id: 'folder',
          kind: 'folder',
          parentId: null,
          name: 'Work',
          createdAt: 1,
          updatedAt: 1,
        },
        liveFile: {
          id: 'liveFile',
          kind: 'file',
          parentId: 'folder',
          name: 'live.txt',
          mime: 'text/plain',
          size: 4,
          url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000010',
          key: 'A'.repeat(43),
          createdAt: 1,
          updatedAt: 1,
        },
        trashedFile: {
          id: 'trashedFile',
          kind: 'file',
          parentId: 'folder',
          name: 'trashed.txt',
          mime: 'text/plain',
          size: 7,
          url: 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000011',
          key: 'B'.repeat(43),
          trashedAt: 50,
          createdAt: 1,
          updatedAt: 50,
        },
      },
    }

    const files = collectFilesForZip(index.entries, ['folder'])
    expect(files.map((f) => f.archivePath)).toEqual(['Work/live.txt'])
  })

  test('reports accurate byte progress even when sink.write transfers the chunk buffer', async () => {
    const chunkA = new Uint8Array([1, 2, 3, 4])
    const chunkB = new Uint8Array([5, 6, 7])
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunkA)
        controller.enqueue(chunkB)
        controller.close()
      },
    })

    const progressUpdates: number[] = []
    await streamReadableToSink(
      stream,
      {
        write: async (chunk) => {
          // Simulate zero-copy postMessage transfer detaching chunk.buffer
          structuredClone(chunk.buffer, { transfer: [chunk.buffer as ArrayBuffer] })
        },
        close: async () => {},
        abort: async () => {},
      },
      (loaded) => progressUpdates.push(loaded),
    )

    expect(progressUpdates).toEqual([4, 7])
  })
})
