import type { Id } from '../../domain/types'

import { isTrashed, parentOf } from '../../domain/tree'
import { useSession } from '../context'
import { useFeedback } from '../shared/feedback'
import { itemsText } from '../shared/format'
import { messageOf } from '../shared/message'

/** Dragging and the Move dialog share the same command and undo. A later move of an item wins. */
export const useMove = () => {
  const { actions, library } = useSession()
  const notify = useFeedback()

  return async (ids: readonly Id[], target: Id | null) => {
    const view = library.view()
    const previous = new Map<Id | null, Id[]>()
    const moved: Id[] = []
    for (const id of ids) {
      const parent = parentOf(view, id)
      if (parent === target || !view.nodes.has(id) || isTrashed(view, id)) continue
      moved.push(id)
      const group = previous.get(parent)
      if (group) group.push(id)
      else previous.set(parent, [id])
    }
    if (!moved.length) return
    await actions.move(moved, target)
    const undo = () => {
      const current = library.view()
      for (const [parent, group] of previous) {
        const back = group.filter(id => current.nodes.has(id) && parentOf(current, id) === target && !isTrashed(current, id))
        if (back.length) void actions.move(back, parent).catch((error: unknown) => notify({ text: messageOf(error), error: true }))
      }
    }
    notify({ text: `${itemsText(moved.length)} moved to ${target ? view.nodes.get(target)?.name : 'Files'}`, undo })
  }
}
