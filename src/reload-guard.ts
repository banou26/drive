const COOLDOWN_MS = 10_000

type Kept = Pick<Storage, 'getItem' | 'setItem'>

/**
 * Whether a page at `path` may reload itself now because a chunk failed to load: at most once per 10 s for one path,
 * so a build whose chunk is broken, not merely replaced, never reloads in a loop. No storage means no reload.
 */
export const mayReload = (kept: Kept | undefined, path: string, now: number): boolean => {
  try {
    if (!kept) return false
    const key = `drive:reloaded:${path}`
    const last = Number(kept.getItem(key))
    if (Number.isFinite(last) && last > 0 && now - last < COOLDOWN_MS) return false
    kept.setItem(key, String(now))
    return true
  } catch {
    return false
  }
}
