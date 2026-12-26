import { useSyncExternalStore } from 'react'

import { useSession } from '../../context'

/** The keys of the photos on their way. One whose import failed is none of them, so it can be picked again. */
export const useComing = () => {
  const { uploads } = useSession()
  return useSyncExternalStore(uploads.subscribe, uploads.importing)
}
