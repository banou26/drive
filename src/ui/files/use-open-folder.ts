import type { Id } from '../../domain/types'

import { useRoute } from 'wouter'

import { useLibrary } from '../context'
import { isLiveFolder } from './listing'

/** The folder the files list shows, where uploads and new folders go: `null` is the root. */
export const useOpenFolder = (): Id | null => {
  const [match, params] = useRoute('/files/:folderId')
  const { view } = useLibrary()
  const id = match ? params.folderId : undefined
  return id !== undefined && isLiveFolder(view, id) ? id : null
}
