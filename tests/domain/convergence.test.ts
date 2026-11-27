// Devices receive ops in any order, in any batches, some twice: every one of them must still draw the same library.
import type { Draft, Op } from '../../src/domain/ops'
import type { LibraryView } from '../../src/domain/types'

import { expect, test } from 'vite-plus/test'

import { createClock } from '../../src/domain/clock'
import { apply, emptyRegisters, surviving } from '../../src/domain/merge'
import { entityKey, SETTINGS_ID } from '../../src/domain/ops'
import { parentOf } from '../../src/domain/tree'
import { emptyView, project } from '../../src/domain/view'

const SEEDS = 200
const REPLICAS = 4
const OPS = 300
const NODE_IDS = ['a', 'b', 'c', 'd', 'e']
const CONTENT_IDS = ['c0', 'c1', 'c2']
const BACKENDS = ['fkn', 's3', 'dav']
const BACKEND_IDS = ['s3', 'dav']
const WRITERS = ['writer0a', 'writer0b', 'writer0c', 'writer0d']
const KEY = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8'

type Random = () => number

const mulberry32 = (seed: number): Random => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

const pick = <T>(random: Random, items: readonly T[]): T => items[Math.floor(random() * items.length)] as T

const nodeDraft = (random: Random): Draft => {
  const e = pick(random, ['folder', 'file'] as const)
  const id = pick(random, NODE_IDS)
  const g = pick(random, e === 'file' ? ['born', 'name', 'parent', 'star', 'trash', 'body', 'share'] : ['born', 'name', 'parent', 'star', 'trash'])
  const small = Math.floor(random() * 4)
  if (g === 'born') return { e, id, g, v: small }
  if (g === 'name') return { e, id, g, v: `n${small}` }
  if (g === 'parent') return { e, id, g, v: random() < 0.2 ? null : pick(random, [...NODE_IDS, 'zz']) }
  if (g === 'star') return { e, id, g, v: random() < 0.5 }
  if (g === 'body') return { e: 'file', id, g, v: { contentId: pick(random, CONTENT_IDS), modifiedAt: small } }
  return { e, id, g: g as 'trash', v: random() < 0.3 ? null : small }
}

const ALBUM_IDS = ['a0', 'a1']

const photoDraft = (random: Random, id: string): Draft => {
  const small = Math.floor(random() * 4)
  if (random() < 0.5) {
    return { e: 'content', id, g: 'media', v: { kind: pick(random, ['image', 'video'] as const), takenAt: small, width: small, height: 1, ...(random() < 0.5 ? { zone: small * 60 } : {}) } }
  }
  const slice = { pack: pick(random, CONTENT_IDS), offset: small, length: 1 }
  return { e: 'content', id, g: 'thumbs', v: random() < 0.3 ? null : { grid: slice, tint: `#00000${small}` } }
}

const albumDraft = (random: Random): Draft => {
  const id = pick(random, ALBUM_IDS)
  const roll = random()
  if (roll < 0.1) return { e: 'album', id, g: 'dead', v: true }
  if (roll < 0.35) return { e: 'album', id, g: 'info', v: { name: `album${Math.floor(random() * 3)}`, createdAt: Math.floor(random() * 4) } }
  if (roll < 0.5) return { e: 'album', id, g: 'cover', v: random() < 0.3 ? null : pick(random, NODE_IDS) }
  return { e: 'album', id, g: 'item', k: pick(random, NODE_IDS), v: random() < 0.3 ? null : Math.floor(random() * 4) }
}

const SHARE_IDS = ['s0', 's1']
const LOCATORS = ['https://cdn.fkn.app/00000000-0000-4000-8000-000000000000', 'https://cdn.fkn.app/00000000-0000-4000-8000-000000000001']

const shareDraft = (random: Random): Draft => {
  const id = pick(random, SHARE_IDS)
  const roll = random()
  if (roll < 0.15) return { e: 'share', id, g: 'dead', v: true }
  if (roll < 0.45) return { e: 'share', id, g: 'ending', v: random() < 0.7 }
  const manifest = { locator: pick(random, LOCATORS), key: KEY }
  const exposed = CONTENT_IDS.filter(() => random() < 0.5).map(content => [content, pick(random, LOCATORS)] as const)
  return {
    e: 'share', id, g: 'info',
    v: { kind: pick(random, ['folder', 'album'] as const), target: pick(random, NODE_IDS), name: `s${Math.floor(random() * 3)}`, madeAt: 1, count: exposed.length, manifest, pack: random() < 0.5 ? null : manifest, exposed },
  }
}

const contentDraft = (random: Random): Draft => {
  const id = pick(random, CONTENT_IDS)
  if (random() < 0.25) return photoDraft(random, id)
  if (random() < 0.4) return { e: 'content', id, g: 'blob', v: { size: Math.floor(random() * 9), mime: 'a/b', key: KEY } }
  const v = random() < 0.3 ? null : { locator: `l${Math.floor(random() * 4)}`, encrypted: random() < 0.5, storedSize: 1, ...(random() < 0.3 ? { key: KEY } : {}) }
  return { e: 'content', id, g: 'replica', k: pick(random, BACKENDS), v }
}

const storageDraft = (random: Random): Draft => {
  if (random() < 0.4) {
    return { e: 'settings', id: SETTINGS_ID, g: 'storage', v: { primary: pick(random, ['fkn', ...BACKEND_IDS, 'zz']), fknMirror: random() < 0.5 } }
  }
  const id = pick(random, BACKEND_IDS)
  if (random() < 0.2) return { e: 'backend', id, g: 'dead', v: true }
  const name = `b${Math.floor(random() * 4)}`
  const common = { name, encrypted: random() < 0.5, mirror: random() < 0.5 }
  if (random() < 0.5) return { e: 'backend', id, g: 'config', v: { kind: 'local', ...common } }
  return { e: 'backend', id, g: 'config', v: { kind: 'site', ...common, provider: pick(random, ['memory', 'files']), jar: pick(random, ['persistent', 'native'] as const), folder: 'Drive' } }
}

const randomDraft = (random: Random): Draft => {
  const roll = random()
  if (roll < 0.06) {
    const e = pick(random, ['folder', 'file', 'content'] as const)
    return { e, id: pick(random, e === 'content' ? CONTENT_IDS : NODE_IDS), g: 'dead', v: true }
  }
  if (roll < 0.14) return storageDraft(random)
  if (roll < 0.2) return albumDraft(random)
  if (roll < 0.24) return shareDraft(random)
  return roll < 0.3 ? contentDraft(random) : nodeDraft(random)
}

const generate = (random: Random): Op[] => {
  const clocks = WRITERS.map(createClock)
  const ops: Op[] = []
  let wall = 1_000
  for (let index = 0; index < OPS; index++) {
    wall += Math.floor(random() * 3) - 1
    const clock = pick(random, clocks)
    const seen = ops.length > 0 && random() < 0.1 ? pick(random, ops) : undefined
    if (seen) clock.observe(seen.s)
    ops.push({ ...randomDraft(random), s: clock.next(wall) } as Op)
  }
  return ops
}

const shuffled = <T>(random: Random, items: readonly T[]): T[] => {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    const swap = copy[index] as T
    copy[index] = copy[other] as T
    copy[other] = swap
  }
  return copy
}

const deliveries = (random: Random, ops: readonly Op[]): Op[][] => {
  const order = shuffled(random, ops)
  const batches: Op[][] = []
  for (let start = 0; start < order.length;) {
    const size = 1 + Math.floor(random() * 20)
    batches.push(order.slice(start, start + size))
    start += size
  }
  const repeats = batches.filter(() => random() < 0.2)
  return shuffled(random, repeats).reduce((all, batch) => {
    all.splice(Math.floor(random() * (all.length + 1)), 0, batch)
    return all
  }, batches)
}

const byKey = <T>(map: ReadonlyMap<string, T>) => [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1))
const plain = (view: LibraryView) =>
  ({ nodes: byKey(view.nodes), contents: byKey(view.contents), backends: byKey(view.backends), albums: byKey(view.albums), shares: byKey(view.shares), storage: view.storage })
const effective = (view: LibraryView) => [...view.nodes.keys()].sort().map(id => [id, parentOf(view, id)])

const reachesRoot = (view: LibraryView) =>
  [...view.nodes.keys()].every(id => {
    let current: string | null = id
    for (let step = 0; step <= view.nodes.size; step++) {
      if (current === null) return true
      current = parentOf(view, current)
    }
    return false
  })

test.for(Array.from({ length: SEEDS }, (_, index) => index + 1))('seed %i converges', seed => {
  const random = mulberry32(seed)
  const ops = generate(random)
  const entities = [...new Set(ops.map(entityKey))]
  const replicas = Array.from({ length: REPLICAS }, () => {
    const registers = emptyRegisters()
    let view = emptyView()
    for (const batch of deliveries(random, ops)) view = project(view, registers, apply(registers, batch))
    return { registers, view }
  })

  const folded = emptyRegisters()
  apply(folded, [...ops].sort((a, b) => (a.s < b.s ? -1 : 1)))
  const reference = project(emptyView(), folded, entities)
  const message = `failing seed ${seed}`
  const stampOrder = (registers: typeof folded) => surviving(registers).map(op => op.s).sort()

  for (const { registers, view } of replicas) {
    expect(plain(view), message).toEqual(plain(reference))
    expect(plain(project(emptyView(), registers, entities)), message).toEqual(plain(view))
    expect([...registers.dead.keys()].sort(), message).toEqual([...folded.dead.keys()].sort())
    expect(stampOrder(registers), message).toEqual(stampOrder(folded))
    expect(effective(view), message).toEqual(effective(reference))
    expect(reachesRoot(view), message).toBe(true)
  }
})
