const AMBIENT_MODE_KEY = 'drive:ambient-mode'

/** Saved Ambient mode preference for video playback on this device (`false` by default). */
export const getAmbientMode = (): boolean => {
  if (typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(AMBIENT_MODE_KEY) === '1'
  } catch {
    return false
  }
}

export const setAmbientMode = (enabled: boolean): void => {
  if (typeof localStorage === 'undefined') return
  try {
    if (enabled) localStorage.setItem(AMBIENT_MODE_KEY, '1')
    else localStorage.removeItem(AMBIENT_MODE_KEY)
  } catch {}
}
