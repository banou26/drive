/** The only content types ever shown inline. Decided from a file's first bytes, never from its name or declared type. */
export const INLINE_TYPES = [
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif',
  'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/webm', 'audio/flac',
] as const

export type InlineType = typeof INLINE_TYPES[number]

export const isInlineType = (value: unknown): value is InlineType =>
  (INLINE_TYPES as readonly unknown[]).includes(value)
