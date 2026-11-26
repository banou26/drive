import type { Covers, Entity, Op } from '../domain/ops'

import { validName } from '../domain/name'
import { SETTINGS_ID } from '../domain/ops'

type Fields = Record<string, unknown>

const STAMP = /^\d{15}[0-9a-z]{4}[A-Za-z0-9_-]{8,64}$/
const TOKEN = /^[A-Za-z0-9_-]{8,64}$/
const ID = /^[A-Za-z0-9_-]{1,64}$/
const KEY = /^[A-Za-z0-9_-]{43}$/
const SHA256 = /^[0-9a-f]{64}$/
const TINT = /^#[0-9a-f]{6}$/
const MAX_ZONE = 840
const MAX_FRAMES = 500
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
  isFields(value) && hasExactly(value, ['locator', 'encrypted', 'storedSize'], ['range', 'key'])
  && isText(2048)(value.locator) && typeof value.encrypted === 'boolean' && isCount(value.storedSize)
  && (value.range === undefined || isRange(value.range))
  && (value.key === undefined || matches(KEY)(value.key))

const isBoolean = (value: unknown) => typeof value === 'boolean'

const isBetween = (min: number, max: number) => (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

const isPlace = (value: unknown) =>
  Array.isArray(value) && value.length === 2 && isBetween(-90, 90)(value[0]) && isBetween(-180, 180)(value[1])

const isMedia = (value: unknown) =>
  isFields(value) && hasExactly(value, ['kind', 'takenAt', 'width', 'height'], ['zone', 'durationMs', 'camera', 'place'])
  && (value.kind === 'image' || value.kind === 'video') && Number.isSafeInteger(value.takenAt) && isCount(value.width) && isCount(value.height)
  && (value.zone === undefined || (Number.isInteger(value.zone) && isBetween(-MAX_ZONE, MAX_ZONE)(value.zone)))
  && (value.durationMs === undefined || isCount(value.durationMs))
  && (value.camera === undefined || isText(100)(value.camera))
  && (value.place === undefined || isPlace(value.place))

const isSlice = (value: unknown) =>
  isFields(value) && hasExactly(value, ['pack', 'offset', 'length']) && isId(value.pack) && isCount(value.offset) && isCount(value.length)

const isSeek = (value: unknown) =>
  isFields(value) && hasExactly(value, ['every', 'frames']) && isCount(value.every)
  && Array.isArray(value.frames) && value.frames.length <= MAX_FRAMES && value.frames.every(isSlice)

const isThumbs = (value: unknown) =>
  isFields(value) && hasExactly(value, ['grid', 'tint'], ['seek']) && isSlice(value.grid) && matches(TINT)(value.tint)
  && (value.seek === undefined || isSeek(value.seek))

const isInfo = (value: unknown) =>
  isFields(value) && hasExactly(value, ['name', 'createdAt']) && typeof value.name === 'string'
  && validName(value.name) === value.name && isCount(value.createdAt)

const isHttpUrl = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length > 2048) return false
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

const isEndpoint = (value: unknown) => isHttpUrl(value) && new URL(value).origin === value
const isCollection = (value: unknown) => isHttpUrl(value) && value.endsWith('/')
const isPrefix = (value: unknown) =>
  typeof value === 'string' && value.length <= 1024 && !value.startsWith('/') && !value.endsWith('/')

const isAuth = (value: unknown) =>
  value === null || (isFields(value) && (
    (hasExactly(value, ['username', 'password']) && isText(255)(value.username) && typeof value.password === 'string' && value.password.length <= 1024)
    || (hasExactly(value, ['token']) && isText(4096)(value.token))
  ))

const COMMON = ['kind', 'name', 'encrypted', 'mirror']

const KINDS: Record<string, { fields: string[], check: (value: Fields) => boolean }> = {
  s3: {
    fields: ['endpoint', 'region', 'bucket', 'accessKeyId', 'secretAccessKey', 'prefix', 'pathStyle'],
    check: value => isEndpoint(value.endpoint) && isText(255)(value.region) && isText(255)(value.bucket)
      && isText(255)(value.accessKeyId) && isText(255)(value.secretAccessKey) && isPrefix(value.prefix)
      && isBoolean(value.pathStyle),
  },
  webdav: { fields: ['url', 'auth'], check: value => isCollection(value.url) && isAuth(value.auth) },
  local: { fields: [], check: () => true },
}

const isConfig = (value: unknown) => {
  if (!isFields(value) || typeof value.kind !== 'string' || !Object.hasOwn(KINDS, value.kind)) return false
  const kind = KINDS[value.kind]
  return !!kind && hasExactly(value, [...COMMON, ...kind.fields]) && isText(100)(value.name)
    && isBoolean(value.encrypted) && isBoolean(value.mirror) && kind.check(value)
}

const isStorage = (value: unknown) =>
  isFields(value) && hasExactly(value, ['primary', 'fknMirror']) && isId(value.primary) && isBoolean(value.fknMirror)

const RULES: Record<Op['g'], { entities: Entity[], value: (value: unknown) => boolean }> = {
  born: { entities: NODES, value: isCount },
  name: { entities: NODES, value: isText(1024) },
  parent: { entities: NODES, value: orNull(isId) },
  star: { entities: NODES, value: isBoolean },
  trash: { entities: NODES, value: orNull(isCount) },
  body: { entities: ['file'], value: isBody },
  share: { entities: ['file'], value: orNull(isCount) },
  blob: { entities: ['content'], value: isBlob },
  replica: { entities: ['content'], value: orNull(isReplica) },
  config: { entities: ['backend'], value: isConfig },
  storage: { entities: ['settings'], value: isStorage },
  media: { entities: ['content'], value: isMedia },
  thumbs: { entities: ['content'], value: orNull(isThumbs) },
  info: { entities: ['album'], value: isInfo },
  cover: { entities: ['album'], value: orNull(isId) },
  item: { entities: ['album'], value: orNull(isCount) },
  dead: { entities: ['folder', 'file', 'content', 'backend', 'album'], value: value => value === true },
}

export const isOp = (value: unknown): value is Op => {
  if (!isFields(value) || typeof value.g !== 'string' || !Object.hasOwn(RULES, value.g)) return false
  const rule = RULES[value.g as Op['g']]
  const keyed = value.g === 'replica' || value.g === 'item'
  return hasExactly(value, keyed ? ['s', 'e', 'id', 'g', 'k', 'v'] : ['s', 'e', 'id', 'g', 'v'])
    && matches(STAMP)(value.s)
    && rule.entities.includes(value.e as Entity)
    && isId(value.id)
    && (value.e !== 'settings' || value.id === SETTINGS_ID)
    && (!keyed || isId(value.k))
    && rule.value(value.v)
}

export const isOps = (value: unknown): value is Op[] => Array.isArray(value) && value.every(isOp)

export const isCovers = (value: unknown): value is Covers =>
  isFields(value)
  && Object.entries(value).every(([writer, seq]) => isToken(writer) && isCount(seq) && seq >= 1 && seq <= MAX_SEQ)
