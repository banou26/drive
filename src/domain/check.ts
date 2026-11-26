export type Fields = Record<string, unknown>

export const KEY = /^[A-Za-z0-9_-]{43}$/
export const TINT = /^#[0-9a-f]{6}$/
/** The address FKN storage gives a stored object. */
export const FKN_LOCATOR = /^https:\/\/cdn\.fkn\.app\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_ZONE = 840

export const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Every required key is present and no other key is. */
export const hasExactly = (value: Fields, required: string[], optional: string[] = []) =>
  required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key))

export const matches = (pattern: RegExp) => (value: unknown): value is string =>
  typeof value === 'string' && pattern.test(value)

export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0

export const isText = (max: number) => (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= max

export const isBetween = (min: number, max: number) => (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

const isPlace = (value: unknown) =>
  Array.isArray(value) && value.length === 2 && isBetween(-90, 90)(value[0]) && isBetween(-180, 180)(value[1])

export const isMedia = (value: unknown) =>
  isFields(value) && hasExactly(value, ['kind', 'takenAt', 'width', 'height'], ['zone', 'durationMs', 'camera', 'place'])
  && (value.kind === 'image' || value.kind === 'video') && Number.isSafeInteger(value.takenAt) && isCount(value.width) && isCount(value.height)
  && (value.zone === undefined || (Number.isInteger(value.zone) && isBetween(-MAX_ZONE, MAX_ZONE)(value.zone)))
  && (value.durationMs === undefined || isCount(value.durationMs))
  && (value.camera === undefined || isText(100)(value.camera))
  && (value.place === undefined || isPlace(value.place))

/** A stored FKN object and the key that opens it. */
export const isObjectRef = (value: unknown) =>
  isFields(value) && hasExactly(value, ['locator', 'key']) && matches(FKN_LOCATOR)(value.locator) && matches(KEY)(value.key)
