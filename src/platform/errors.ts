import type { PlatformErrorCode } from './port'

const field = (error: unknown, key: 'code' | 'name' | 'message'): string => {
  const value = (error as Record<string, unknown> | null)?.[key]
  return typeof value === 'string' ? value : ''
}

const SAME_CODES: ReadonlySet<string> = new Set(['invalid', 'integrity', 'denied', 'quota', 'account-changed', 'not-found'])

export const classify = (error: unknown): PlatformErrorCode => {
  const code = field(error, 'code')
  const name = field(error, 'name')
  const message = field(error, 'message')
  if (code === 'FKN_E2E_LOCKED' || name === 'StorageLockedError' || message.startsWith('fkn:e2e-locked')) return 'locked'
  if (code === 'FKN_STORAGE_NOT_FOUND' || /^not found$/i.test(message)) return 'not-found'
  if (code === 'FKN_ACCOUNT_CHANGED' || message.startsWith('fkn:account-changed')) return 'account-changed'
  if (message.startsWith('fkn:e2e-retired-format') || message.startsWith('fkn:e2e-stale-epoch')) return 'retired'
  if (message.startsWith('fkn:e2e-integrity')) return 'integrity'
  if (message.startsWith('storage: not connected') || message === 'Not signed in') return 'not-connected'
  if (message === 'Storage quota exceeded') return 'quota'
  if (message === 'Invalid path' || message.startsWith('storage: reserved path')) return 'invalid'
  if (message === 'Object too large' || message === 'storage: the file is too large to store') return 'too-large'
  if (message === 'Object limit exceeded') return 'object-cap'
  if (code === 'too-many') return message.startsWith('storage: too many objects stored this hour') ? 'rate' : 'object-cap'
  if (name === 'PermissionDeniedError' || name === 'LocatorDeniedError') return 'denied'
  if (message.startsWith('attachFrame: ') && message.endsWith(' is not allowed for this app')) return 'denied'
  if (SAME_CODES.has(code)) return code as PlatformErrorCode
  return 'unavailable'
}
