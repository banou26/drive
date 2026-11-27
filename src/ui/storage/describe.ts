import type { StorageStatus, TestResult } from '../../app/storage'
import type { BackendEntry, StorageSettings } from '../../domain/types'
import type { BackendProgress } from '../../transfer/reconcile'

import { FKN_BACKEND } from '../../domain/types'

export type RowAction = 'Choose folder' | 'Allow access'

export type RowLines = { name: string, details: string, state: string | null, action: RowAction | null }

const KINDS: Record<BackendEntry['kind'], string> = { s3: 'S3', webdav: 'WebDAV', local: 'Folder on this device', site: 'Another service' }

const ERRORS: Partial<Record<string, string>> = { denied: 'Access was refused.', unavailable: 'Cannot be reached.' }

export const TEST_LINES: Record<Exclude<TestResult, { ok: true }>['reason'] | 'ok', string> = {
  ok: 'Connected.',
  unreachable: 'This storage cannot be reached.',
  denied: 'The credentials were refused.',
  blocked: 'This storage does not allow requests from the browser (CORS).',
  'read-only': 'This storage refuses writes.',
}

export const testLine = (result: TestResult, kind?: BackendEntry['kind']) =>
  !result.ok && kind === 'local' ? 'This folder cannot be used.' : TEST_LINES[result.ok ? 'ok' : result.reason]

/**
 * The two lines of a storage row. `entry` is `null` for FKN storage, and `progress` is set only while the storage is a
 * target of the settings. `working` is whether a pass of the reconciler is still running.
 */
export const describeStorage = (
  entry: BackendEntry | null,
  settings: StorageSettings,
  progress: BackendProgress | undefined,
  status: StorageStatus,
  working = false,
): RowLines => {
  const id = entry?.id ?? FKN_BACKEND
  const primary = settings.primary === id
  const details = [
    entry ? KINDS[entry.kind] : 'FKN',
    ...(primary ? ['Default'] : progress ? ['Keeps a copy'] : []),
    entry && !entry.encrypted ? 'Not encrypted' : 'Encrypted',
  ].join(' · ')
  const lines = { name: entry?.name ?? 'FKN Storage', details }
  if (status === 'needs-folder') return { ...lines, state: 'No folder chosen on this device', action: 'Choose folder' }
  if (status === 'needs-permission') return { ...lines, state: null, action: 'Allow access' }
  const error = progress?.error ? ERRORS[progress.error] : undefined
  if (error) return { ...lines, state: error, action: null }
  if (!progress) return { ...lines, state: null, action: null }
  const placed = progress.present - progress.misplaced
  // A copy counts once it is added here, before the library stored it, so a pass still running is not yet up to date.
  const state = placed < progress.wanted ? `${placed} of ${progress.wanted} files` : working ? 'Saving' : 'Up to date'
  return { ...lines, state, action: null }
}
