import type { DriveBackend, QuotaInfo } from './types'

export const isStorageQuotaError = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: unknown }).code === 'quota'

export const isStorageTooManyError = (error: unknown): error is Error =>
  error instanceof Error && (error as { code?: unknown }).code === 'too-many'

export const isHourlyRateLimitError = (
  error: unknown,
  existingObjectCount: number,
  quota?: QuotaInfo | null,
): boolean => {
  if (!isStorageTooManyError(error)) return false
  if (error.message.toLowerCase().includes('this hour')) return true
  if (quota) return quota.objects < quota.maxObjects
  return existingObjectCount < 10_000
}

export const isStorageConflictError = (error: unknown): boolean => {
  if (!(error instanceof Error)) return false
  const code = (error as { code?: unknown }).code
  return code === 'FKN_STORAGE_CONFLICT' || error.message.includes('Concurrent update')
}

export const createDefaultBackend = async (): Promise<DriveBackend> => {
  if (import.meta.env.VITE_DRIVE_MOCK === '1') {
    const { createMockBackend } = await import('./mock-backend')
    return createMockBackend({ persist: true, exposeGlobal: true })
  }
  const { createFknBackend } = await import('./fkn-backend')
  return createFknBackend()
}
