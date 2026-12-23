import type { RawStore, TestResult } from '../raw'

import { readAll } from '../../crypto/bytes'

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code

const reasonOf = (error: unknown): Exclude<TestResult, { ok: true }>['reason'] => {
  const code = codeOf(error)
  return code === 'blocked' || code === 'denied' ? code : 'unreachable'
}

/** `RawStore.test` for any store: writes, reads back and removes `.drive-probe-<random>`. */
export const probe = async (store: Pick<RawStore, 'put' | 'read' | 'remove' | 'list'>): Promise<TestResult> => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const path = `.drive-probe-${Array.from(bytes.subarray(0, 8), byte => byte.toString(16).padStart(2, '0')).join('')}`
  try {
    await store.put(path, new Blob([bytes]), { createOnly: true })
  } catch (error) {
    if (codeOf(error) !== 'denied') return { ok: false, reason: reasonOf(error) }
    return store.list('').then(() => ({ ok: false, reason: 'read-only' }), () => ({ ok: false, reason: 'denied' }))
  }
  try {
    const back = await readAll(store.read(path, 0, bytes.byteLength))
    return back.every((byte, at) => byte === bytes[at]) && back.byteLength === bytes.byteLength
      ? { ok: true }
      : { ok: false, reason: 'unreachable' }
  } catch (error) {
    return { ok: false, reason: reasonOf(error) }
  } finally {
    await store.remove(path).catch(() => {})
  }
}
