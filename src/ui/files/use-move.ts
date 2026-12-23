import type { Id } from '../../domain/types'
import type { Row } from './listing'

import { isTrashed, parentOf } from '../../domain/tree'
import { useSession } from '../context'
import { useFeedback } from '../shared/feedback'
import { itemsText } from '../shared/format'
import { messageOf } from '../shared/message'
import { listedOf, ownIds, placeOf } from './listed'

/** Dragging and the Move dialog share the same command and undo. A later move of an item wins. */
export const useMove = () => {
  const { actions, library, listed } = useSession()
  const notify = useFeedback()

  return async (rows: readonly Row[], target: Id | null) => {
    const view = library.view()
    const place = placeOf(view, target)
    const previous = new Map<Id | null, Id[]>()
    const moved: Id[] = []
    for (const id of ownIds(rows)) {
      const parent = parentOf(view, id)
      if (parent === target || !view.nodes.has(id) || isTrashed(view, id)) continue
      moved.push(id)
      const group = previous.get(parent)
      if (group) group.push(id)
      else previous.set(parent, [id])
    }
    const others = rows.filter(row => row.crawled)
    if (!moved.length && !others.length) return
    let failure: unknown = null
    const [, back] = await Promise.all([
      moved.length ? actions.move(moved, target) : undefined,
      others.length ? listed.move(listedOf(others), place).catch((error: unknown) => {
        if (!moved.length) throw error
        failure = error
        return undefined
      }) : undefined,
    ])
    const undo = () => {
      const failed = (error: unknown) => notify({ text: messageOf(error), error: true })
      const current = library.view()
      for (const [parent, group] of previous) {
        const back = group.filter(id => current.nodes.has(id) && parentOf(current, id) === target && !isTrashed(current, id))
        if (back.length) void actions.move(back, parent).catch(failed)
      }
      void back?.().catch(failed)
    }
    const name = place.path.slice(place.path.lastIndexOf('/') + 1) || 'Files'
    if (failure) notify({ text: `${messageOf(failure)} ${itemsText(moved.length)} moved to ${name}`, error: true, undo })
    else notify({ text: `${itemsText(moved.length + others.length)} moved to ${name}`, ...(back === null ? {} : { undo }) })
  }
}
