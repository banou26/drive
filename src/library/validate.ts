import type { Covers, Entity, Op } from '../domain/ops'

type Fields = Record<string, unknown>

const STAMP = /^\d{15}[0-9a-z]{4}[A-Za-z0-9_-]{8,64}$/
const TOKEN = /^[A-Za-z0-9_-]{8,64}$/
const ID = /^[A-Za-z0-9_-]{1,64}$/
const KEY = /^[A-Za-z0-9_-]{43}$/
const SHA256 = /^[0-9a-f]{64}$/
const MAX_SEQ = 99_999_999

const NODES: Entity[] = ['folder', 'file']

export const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Every required key is present and no other key is. */
export const hasExactly = (value: Fields, required: string[], optional: string[] = []) =>
  required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key))

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isText = (max: number) => (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= max
const orNull = (check: (value: unknown) => boolean) => (value: unknown) => value === null || check(value)

export const matches = (pattern: RegExp) => (value: unknown): value is string =>
  typeof value === 'string' && pattern.test(value)

export const isId = matches(ID)
const isToken = matches(TOKEN)

const isBody = (value: unknown) =>
  isFields(value) && hasExactly(value, ['contentId', 'modifiedAt'])
  && isId(value.contentId) && Number.isSafeInteger(value.modifiedAt)

const isBlob = (value: unknown) =>
  isFields(value) && hasExactly(value, ['size', 'mime', 'key'], ['sha256'])
  && isCount(value.size) && typeof value.mime === 'string' && value.mime.length <= 255
  && matches(KEY)(value.key) && (value.sha256 === undefined || matches(SHA256)(value.sha256))

const isRange = (value: unknown) =>
  Array.isArray(value) && value.length === 2 && value.every(isCount)

const isReplica = (value: unknown) =>
  isFields(value) && hasExactly(value, ['locator', 'encrypted', 'storedSize'], ['range'])
  && isText(2048)(value.locator) && typeof value.encrypted === 'boolean' && isCount(value.storedSize)
  && (value.range === undefined || isRange(value.range))

const RULES: Record<Op['g'], { entities: Entity[], value: (value: unknown) => boolean }> = {
  born: { entities: NODES, value: isCount },
  name: { entities: NODES, value: isText(1024) },
  parent: { entities: NODES, value: orNull(isId) },
  star: { entities: NODES, value: value => typeof value === 'boolean' },
  trash: { entities: NODES, value: orNull(isCount) },
  body: { entities: ['file'], value: isBody },
  share: { entities: ['file'], value: orNull(isCount) },
  blob: { entities: ['content'], value: isBlob },
  replica: { entities: ['content'], value: orNull(isReplica) },
  dead: { entities: ['folder', 'file', 'content'], value: value => value === true },
}

export const isOp = (value: unknown): value is Op => {
  if (!isFields(value) || typeof value.g !== 'string' || !Object.hasOwn(RULES, value.g)) return false
  const rule = RULES[value.g as Op['g']]
  const keyed = value.g === 'replica'
  return hasExactly(value, keyed ? ['s', 'e', 'id', 'g', 'k', 'v'] : ['s', 'e', 'id', 'g', 'v'])
    && matches(STAMP)(value.s)
    && rule.entities.includes(value.e as Entity)
    && isId(value.id)
    && (!keyed || isId(value.k))
    && rule.value(value.v)
}

export const isOps = (value: unknown): value is Op[] => Array.isArray(value) && value.every(isOp)

export const isCovers = (value: unknown): value is Covers =>
  isFields(value)
  && Object.entries(value).every(([writer, seq]) => isToken(writer) && isCount(seq) && seq >= 1 && seq <= MAX_SEQ)
