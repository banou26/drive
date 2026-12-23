import type { Id } from '../../domain/types'

export type Selection = { selected: ReadonlySet<Id>, anchor: Id | null, active: Id | null }

export type SelectionAction =
  | { type: 'click', id: Id }
  | { type: 'toggle', id: Id }
  | { type: 'range', id: Id, ids: readonly Id[] }
  | { type: 'move', by: number, extend: boolean, ids: readonly Id[] }
  | { type: 'all', ids: readonly Id[] }
  | { type: 'extend', id: Id, ids: readonly Id[] }
  | { type: 'replace', ids: readonly Id[], anchor?: Id | null, active?: Id | null }
  | { type: 'mark', ids: readonly Id[], on: boolean }
  | { type: 'rename', from: Id, to: Id }
  | { type: 'clear' }
  | { type: 'reset' }

export const emptySelection: Selection = { selected: new Set(), anchor: null, active: null }

const between = (ids: readonly Id[], from: Id, to: Id): Set<Id> => {
  const a = ids.indexOf(from)
  const b = ids.indexOf(to)
  if (a < 0 || b < 0) return new Set([to])
  return new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1))
}

/**
 * `clear` keeps the active row so the keyboard carries on from it; `reset` forgets everything. `rename` follows a file that
 * is only listed, whose id is its path.
 */
export const select = (state: Selection, action: SelectionAction): Selection => {
  switch (action.type) {
    case 'click':
      return { selected: new Set([action.id]), anchor: action.id, active: action.id }
    case 'toggle': {
      const selected = new Set(state.selected)
      if (selected.has(action.id)) selected.delete(action.id)
      else selected.add(action.id)
      return { selected, anchor: action.id, active: action.id }
    }
    case 'range': {
      const anchor = state.anchor ?? action.id
      return { selected: between(action.ids, anchor, action.id), anchor, active: action.id }
    }
    case 'move': {
      const { ids } = action
      if (ids.length === 0) return state
      const at = state.active === null ? -1 : ids.indexOf(state.active)
      const from = at >= 0 ? at : action.by > 0 ? -1 : ids.length
      const target = ids[Math.min(ids.length - 1, Math.max(0, from + action.by))] as Id
      if (!action.extend) return { selected: new Set([target]), anchor: target, active: target }
      const anchor = state.anchor !== null && ids.includes(state.anchor) ? state.anchor : ids[at] ?? target
      return { selected: between(ids, anchor, target), anchor, active: target }
    }
    case 'all':
      return { selected: new Set(action.ids), anchor: state.anchor, active: state.active }
    case 'extend':
      return {
        selected: new Set([...state.selected, ...between(action.ids, state.anchor ?? action.id, action.id)]),
        anchor: action.id,
        active: action.id,
      }
    case 'replace':
      return {
        selected: new Set(action.ids),
        anchor: action.anchor !== undefined ? action.anchor : (action.ids[0] ?? null),
        active: action.active !== undefined ? action.active : (action.ids.at(-1) ?? state.active),
      }
    case 'mark': {
      const selected = new Set(state.selected)
      for (const id of action.ids) {
        if (action.on) selected.add(id)
        else selected.delete(id)
      }
      return { ...state, selected }
    }
    case 'rename': {
      const now = <T extends Id | null>(id: T) => (id === action.from ? action.to : id)
      return { selected: new Set([...state.selected].map(now)), anchor: now(state.anchor), active: now(state.active) }
    }
    case 'clear':
      return { selected: new Set(), anchor: null, active: state.active }
    case 'reset':
      return emptySelection
  }
}
