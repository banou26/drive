import type { Fields } from '../domain/check'
import type { Covers, Entity, Op } from '../domain/ops'

import { FKN_LOCATOR, hasExactly, isCount, isFields, isMedia, isObjectRef, isText, KEY, matches, TINT } from '../domain/check'
import { validName } from '../domain/name'
import { SETTINGS_ID } from '../domain/ops'
import { SHARE_MAX_FILES } from '../domain/types'

export { hasExactly, isFields, matches }

const STAMP = /^\d{15}[0-9a-z]{4}[A-Za-z0-9_-]{8,64}$/
const TOKEN = /^[A-Za-z0-9_-]{8,64}$/
const ID = /^[A-Za-z0-9_-]{1,64}$/
const SHA256 = /^[0-9a-f]{64}$/
const PROVIDER = /^[a-z0-9-]{1,32}$/
const MAX_FRAMES = 500
const MAX_SEQ = 99_999_999

const NODES: Entity[] = ['folder', 'file']

const orNull = (check: (value: unknown) => boolean) => (value: unknown) => value === null || check(value)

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

const isSlice = (value: unknown) =>
  isFields(value) && hasExactly(value, ['pack', 'offset', 'length']) && isId(value.pack) && isCount(value.offset) && isCount(value.length)

const isSeek = (value: unknown) =>
  isFields(value) && hasExactly(value, ['every', 'frames']) && isCount(value.every)
  && Array.isArray(value.frames) && value.frames.length <= MAX_FRAMES && value.frames.every(isSlice)

const isThumbs = (value: unknown) =>
  isFields(value) && hasExactly(value, ['grid', 'tint'], ['seek']) && isSlice(value.grid) && matches(TINT)(value.tint)
  && (value.seek === undefined || isSeek(value.seek))

const isName = (value: unknown) => typeof value === 'string' && validName(value) === value

const isAlbumInfo = (value: unknown) =>
  isFields(value) && hasExactly(value, ['name', 'createdAt']) && isName(value.name) && isCount(value.createdAt)

const isExposed = (value: unknown) =>
  Array.isArray(value) && value.length === 2 && isId(value[0]) && matches(FKN_LOCATOR)(value[1])

const isChosen = (value: unknown) => value === undefined || value === true

const isFileShare = (value: unknown) =>
  isCount(value) || (isFields(value) && hasExactly(value, ['at'], ['copy', 'places']) && isCount(value.at)
    && (value.copy === undefined || isId(value.copy)) && isChosen(value.places))

const isShareInfo = (value: unknown) =>
  isFields(value) && hasExactly(value, ['kind', 'target', 'name', 'madeAt', 'count', 'manifest', 'pack', 'exposed'], ['places'])
  && (value.kind === 'folder' || value.kind === 'album') && isId(value.target) && isName(value.name)
  && isCount(value.madeAt) && isCount(value.count) && isObjectRef(value.manifest) && orNull(isObjectRef)(value.pack)
  && Array.isArray(value.exposed) && value.exposed.length <= SHARE_MAX_FILES && value.exposed.every(isExposed) && isChosen(value.places)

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

const isFolder = (value: unknown) =>
  typeof value === 'string' && value.length >= 1 && value.length <= 255 && !value.startsWith('/') && !value.endsWith('/')
  && !Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)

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
  site: {
    fields: ['provider', 'jar', 'folder'],
    check: value => matches(PROVIDER)(value.provider) && (value.jar === 'persistent' || value.jar === 'native') && isFolder(value.folder),
  },
}

const isConfig = (value: unknown) => {
  if (!isFields(value) || typeof value.kind !== 'string' || !Object.hasOwn(KINDS, value.kind)) return false
  const kind = KINDS[value.kind]
  return !!kind && hasExactly(value, [...COMMON, ...kind.fields]) && isText(100)(value.name)
    && isBoolean(value.encrypted) && isBoolean(value.mirror) && kind.check(value)
}

const isStorage = (value: unknown) =>
  isFields(value) && hasExactly(value, ['primary', 'fknMirror']) && isId(value.primary) && isBoolean(value.fknMirror)

const RULES: Record<Op['g'], { entities: Entity[], value: (value: unknown, e: Entity) => boolean }> = {
  born: { entities: NODES, value: isCount },
  name: { entities: NODES, value: isText(1024) },
  parent: { entities: NODES, value: orNull(isId) },
  star: { entities: NODES, value: isBoolean },
  trash: { entities: NODES, value: orNull(isCount) },
  body: { entities: ['file'], value: isBody },
  share: { entities: ['file'], value: orNull(isFileShare) },
  blob: { entities: ['content'], value: isBlob },
  replica: { entities: ['content'], value: orNull(isReplica) },
  omit: { entities: ['content'], value: isBoolean },
  config: { entities: ['backend'], value: isConfig },
  storage: { entities: ['settings'], value: isStorage },
  media: { entities: ['content'], value: isMedia },
  thumbs: { entities: ['content'], value: orNull(isThumbs) },
  info: { entities: ['album', 'share'], value: (value, e) => (e === 'share' ? isShareInfo(value) : isAlbumInfo(value)) },
  ending: { entities: ['share'], value: isBoolean },
  cover: { entities: ['album'], value: orNull(isId) },
  item: { entities: ['album'], value: orNull(isCount) },
  allow: { entities: ['app'], value: orNull(isCount) },
  folder: { entities: ['app'], value: isId },
  dead: { entities: ['folder', 'file', 'content', 'backend', 'album', 'share'], value: value => value === true },
}

export const isOp = (value: unknown): value is Op => {
  if (!isFields(value) || typeof value.g !== 'string' || !Object.hasOwn(RULES, value.g)) return false
  const rule = RULES[value.g as Op['g']]
  const keyed = value.g === 'replica' || value.g === 'omit' || value.g === 'item'
  return hasExactly(value, keyed ? ['s', 'e', 'id', 'g', 'k', 'v'] : ['s', 'e', 'id', 'g', 'v'])
    && matches(STAMP)(value.s)
    && rule.entities.includes(value.e as Entity)
    && isId(value.id)
    && (value.e !== 'settings' || value.id === SETTINGS_ID)
    && (!keyed || isId(value.k))
    && rule.value(value.v, value.e as Entity)
}

export const isOps = (value: unknown): value is Op[] => Array.isArray(value) && value.every(isOp)

export const isCovers = (value: unknown): value is Covers =>
  isFields(value)
  && Object.entries(value).every(([writer, seq]) => isToken(writer) && isCount(seq) && seq >= 1 && seq <= MAX_SEQ)
