// A duplicate is found by its hash alone, so every length around the padding boundaries and every way of feeding it must agree with node's.
import { createHash } from 'node:crypto'

import { describe, expect, test } from 'vite-plus/test'

import { createSha256, hashFile } from '../../src/crypto/sha256'

const patterned = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 31 + (index >> 8)) & 0xff)
const reference = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

describe('createSha256', () => {
  test.for([0, 1, 55, 56, 63, 64, 65, 119, 120, 128])('%i bytes in one piece', length => {
    const bytes = patterned(length)
    const hash = createSha256()
    hash.update(bytes)
    expect(hash.digest()).toBe(reference(bytes))
  })

  test('3 MiB fed in uneven pieces', () => {
    const bytes = patterned(3 * 1_048_576)
    const hash = createSha256()
    const sizes = [1, 63, 64, 65, 7, 4_096, 100_003, 55, 0, 1_000_001]
    let at = 0
    for (let index = 0; at < bytes.length; index++) {
      const size = sizes[index % sizes.length] ?? 1
      hash.update(bytes.subarray(at, at + size))
      at += size
    }
    expect(hash.digest()).toBe(reference(bytes))
  })

  test('the empty input is the known digest', () => {
    expect(createSha256().digest()).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })
})

describe('hashFile', () => {
  test('a file across several 4 MiB slices', async () => {
    const bytes = patterned(9 * 1_048_576 + 13)
    expect(await hashFile(new Blob([bytes]))).toBe(reference(bytes))
  })

  test('a cancelled hash rejects', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(hashFile(new Blob([patterned(10)]), abort.signal)).rejects.toThrow()
  })
})
