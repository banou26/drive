export type FilesViewMode = 'list' | 'grid'

const VIEW_MODE_KEY = 'drive:files-view'

/** Saved Files layout preference on this device (`'list'` by default). */
export const getFilesViewMode = (): FilesViewMode => {
  if (typeof localStorage === 'undefined') return 'list'
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

export const setFilesViewMode = (mode: FilesViewMode): void => {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode)
  } catch {}
}
