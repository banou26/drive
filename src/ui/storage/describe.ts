import type { FolderCommands, FolderState, FolderStatus, Skipped } from '../../app/folders'
import type { StorageStatus, TestResult } from '../../app/storage'
import type { BackendEntry, StorageSettings } from '../../domain/types'
import type { SignInOutcome } from '../../platform/port'
import type { BackendProgress } from '../../transfer/reconcile'

import { FKN_BACKEND } from '../../domain/types'
import { formatSize, itemsText } from '../shared/format'

export type RowAction = 'Choose folder' | 'Allow access' | 'Sign in' | 'Sign in again'

export type RowLines = { name: string, details: string, state: string | null, action: RowAction | null }

const KINDS: Record<BackendEntry['kind'], string> = { s3: 'S3', webdav: 'WebDAV', local: 'Folder on this device', site: 'Another service' }

const ERRORS: Partial<Record<string, string>> = { denied: 'Access was refused.', unavailable: 'Cannot be reached.' }

export const TEST_LINES: Record<Exclude<TestResult, { ok: true }>['reason'] | 'ok', string> = {
  ok: 'Connected.',
  unreachable: 'This storage cannot be reached.',
  denied: 'The credentials were refused.',
  blocked: 'This storage cannot be reached, or does not allow requests from the browser (CORS).',
  'read-only': 'This storage refuses writes.',
}

const SIGN_IN_LINES: Record<SignInOutcome, string | null> = {
  authed: null,
  closed: 'Sign-in did not finish.',
  blocked: 'The sign-in window was blocked. Allow pop-ups and try again.',
  'not-ready': 'Still loading. Try again.',
  unsupported: 'Sign-in is not available in this browser.',
  failed: 'Sign-in failed. Try again.',
}

/** The line a storage row shows after a sign-in ended `outcome`, `null` when it went through. */
export const signInLine = (outcome: SignInOutcome) => SIGN_IN_LINES[outcome]

export const testLine = (result: TestResult, kind?: BackendEntry['kind']) =>
  !result.ok && kind === 'local' ? 'This folder cannot be used.' : TEST_LINES[result.ok ? 'ok' : result.reason]

const STATUS_LINES: Partial<Record<StorageStatus, { state: string | null, action: RowAction | null }>> = {
  'no-service': { state: 'This service is not available in this version.', action: null },
  'needs-sign-in': { state: 'Not signed in on this device', action: 'Sign in' },
  'signed-out': { state: 'Signed out', action: 'Sign in again' },
  'needs-folder': { state: 'No folder chosen on this device', action: 'Choose folder' },
  'needs-permission': { state: null, action: 'Allow access' },
}

/**
 * The two lines of a storage row. `entry` is `null` for FKN storage, and `progress` is set only while the storage is a
 * target of the settings. `working` is whether a pass of the reconciler is still running. `service` is the name of a
 * site storage's service, when this build knows it.
 */
export const describeStorage = (
  entry: BackendEntry | null,
  settings: StorageSettings,
  progress: BackendProgress | undefined,
  status: StorageStatus,
  working = false,
  service?: string,
): RowLines => {
  const id = entry?.id ?? FKN_BACKEND
  const primary = settings.primary === id
  const details = [
    entry ? (entry.kind === 'site' && service) || KINDS[entry.kind] : 'FKN',
    ...(primary ? ['Default'] : progress ? ['Keeps a copy'] : []),
    entry && !entry.encrypted ? 'Not encrypted' : 'Encrypted',
  ].join(' · ')
  const lines = { name: entry?.name ?? 'FKN Storage', details }
  const waiting = STATUS_LINES[status]
  if (waiting) return { ...lines, ...waiting }
  const error = progress?.error ? ERRORS[progress.error] : undefined
  if (error) return { ...lines, state: error, action: null }
  if (!progress) return { ...lines, state: null, action: null }
  const placed = progress.present - progress.misplaced
  // A copy counts once it is added here, before the library stored it, so a pass still running is not yet up to date.
  const state = placed < progress.wanted ? `${placed} of ${progress.wanted} files` : working ? 'Saving' : 'Up to date'
  return { ...lines, state, action: null }
}

export type FolderAction = 'Allow access' | 'Choose folder' | 'Use this one' | 'Try again' | 'Show'

export const FOLDER_DETAILS = `${KINDS.local} · Syncs both ways`

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`

const FOLDER_LINES: Record<Exclude<FolderStatus, 'working' | 'full' | 'disk-full'>, { state: string | null, actions: FolderAction[] }> = {
  same: { state: 'Up to date', actions: [] },
  denied: { state: null, actions: ['Allow access'] },
  gone: { state: 'This folder cannot be found.', actions: ['Choose folder'] },
  other: { state: 'This is not the folder from before.', actions: ['Choose folder', 'Use this one'] },
  away: { state: 'Drive cannot be reached.', actions: [] },
}

/** How a folder that is kept like Drive stands, and what a person can do about it. */
export const describeFolder = ({ status, left, skipped }: FolderState): { state: string | null, actions: FolderAction[] } => {
  const show: FolderAction[] = skipped.count > 0 ? ['Show'] : []
  if (status === 'working') return { state: left > 0 ? `${files(left)} left` : 'Syncing', actions: show }
  if (status === 'same' && skipped.count > 0) return { state: `Up to date, except ${itemsText(skipped.count)}`, actions: show }
  if (status === 'full') return { state: `Drive is full. ${files(left)} left`, actions: show }
  if (status === 'disk-full') return { state: `This disk is full. ${files(left)} left`, actions: ['Try again', ...show] }
  return FOLDER_LINES[status]
}

/** Why a file or a folder is not the same in Drive and in the folder. */
export const SKIPPED_LINES: Record<Skipped['why'], string> = {
  name: 'The browser does not allow this name.',
  length: 'The path is too long for this computer.',
  closed: 'In use, or cannot be opened.',
  failed: 'Could not be synced yet.',
}

/** What a person is asked before a folder and Drive get each other's files, `null` when neither lacks any. */
export const amountsLine = ({ toDrive, toFolder }: Awaited<ReturnType<FolderCommands['preview']>>): string | null => {
  const parts = [
    ...(toDrive.count > 0 ? [`${files(toDrive.count)} (${formatSize(toDrive.size)}) from this folder to Drive`] : []),
    ...(toFolder.count > 0 ? [`${files(toFolder.count)} (${formatSize(toFolder.size)}) from Drive to this folder`] : []),
  ]
  return parts.length > 0 ? `Add ${parts.join(', and ')}?` : null
}
