import type { Id } from '../../domain/types'

import { useSession } from '../context'
import { useFeedback } from '../shared/feedback'
import { itemsText } from '../shared/format'
import { messageOf } from '../shared/message'

/** Restore only the items still in the trash from this operation. */
export const useTrash = () => {
  const { library, actions } = useSession()
  const notify = useFeedback()
  return async (ids: readonly Id[]) => {
    if (!ids.length) return
    const work = actions.trash(ids)
    const changed = library.view()
    const stamps = ids.map(id => changed.nodes.get(id)?.trashedAt)
    await work
    notify({
      text: `${itemsText(ids.length)} moved to trash`,
      undo: () => {
        const view = library.view()
        const restore = ids.filter((id, i) => stamps[i] != null && view.nodes.get(id)?.trashedAt === stamps[i])
        if (restore.length) void actions.restore(restore).catch((error: unknown) => notify({ text: messageOf(error), error: true }))
      },
    })
  }
}
