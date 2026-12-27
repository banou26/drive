import type { PlatformErrorCode } from '../../src/platform/port'

import {
  StorageAccountChangedError,
  StorageAccountPinUnsupportedError,
  StorageLockedError,
  StorageNotFoundError,
} from '@fkn/lib/cloud/fs'
import { STORAGE_REFUSALS } from '@fkn/lib/contract'
import { LOCATOR_DENIED, PERMISSION_DENIED } from '@fkn/lib/extension'
import {
  ACCOUNT_CHANGED_MESSAGE,
  ACCOUNT_PIN_INVALID_MESSAGE,
  E2E_INTEGRITY_MESSAGE,
  E2E_LOCKED_MESSAGE,
  E2E_RETIRED_FORMAT_MESSAGE,
  E2E_STALE_EPOCH_MESSAGE,
} from '@fkn/lib/messages'
import { expect, test } from 'vite-plus/test'

import { classify } from '../../src/platform/errors'

const refusal = (name: keyof typeof STORAGE_REFUSALS) =>
  Object.assign(new Error(STORAGE_REFUSALS[name].message), { code: STORAGE_REFUSALS[name].code })

const rows: [string, unknown, PlatformErrorCode][] = [
  ['StorageLockedError', new StorageLockedError(), 'locked'],
  ['wire locked message', new Error(E2E_LOCKED_MESSAGE), 'locked'],
  ['StorageNotFoundError', new StorageNotFoundError(), 'not-found'],
  ['unlink Not found', new Error('Not found'), 'not-found'],
  ['StorageAccountChangedError', new StorageAccountChangedError(), 'account-changed'],
  ['wire account changed message', new Error(ACCOUNT_CHANGED_MESSAGE), 'account-changed'],
  ['retired format', new Error(E2E_RETIRED_FORMAT_MESSAGE), 'retired'],
  ['stale epoch', new Error(E2E_STALE_EPOCH_MESSAGE), 'retired'],
  ['integrity', new Error(E2E_INTEGRITY_MESSAGE), 'integrity'],
  ['not connected', new Error('storage: not connected'), 'not-connected'],
  ['not signed in', new Error('Not signed in'), 'not-connected'],
  ['files quota', new Error('Storage quota exceeded'), 'quota'],
  ['invalid path', new Error('Invalid path'), 'invalid'],
  ['reserved path', new Error('storage: reserved path'), 'invalid'],
  ['file too large', new Error('Object too large'), 'too-large'],
  ['file cap', new Error('Object limit exceeded'), 'object-cap'],
  ['objects notAFile', refusal('notAFile'), 'invalid'],
  ['objects badSize', refusal('badSize'), 'invalid'],
  ['objects shortStream', refusal('shortStream'), 'invalid'],
  ['objects tooLarge', refusal('tooLarge'), 'too-large'],
  ['objects badKey', refusal('badKey'), 'invalid'],
  ['objects badUrl', refusal('badUrl'), 'invalid'],
  ['objects badLimit', refusal('badLimit'), 'invalid'],
  ['objects badCursor', refusal('badCursor'), 'invalid'],
  ['objects notFound', refusal('notFound'), 'not-found'],
  ['objects integrity', refusal('integrity'), 'integrity'],
  ['objects needsAccount', refusal('needsAccount'), 'denied'],
  ['objects notCreator', refusal('notCreator'), 'denied'],
  ['objects quota', refusal('quota'), 'quota'],
  ['objects tooMany', refusal('tooMany'), 'object-cap'],
  ['objects tooManyThisHour', refusal('tooManyThisHour'), 'rate'],
  ['objects accountChanged', refusal('accountChanged'), 'account-changed'],
  ['objects unavailable', refusal('unavailable'), 'unavailable'],
  ['a frame call the person did not allow', Object.assign(new Error('Permission denied: evaluation'), { name: PERMISSION_DENIED }), 'denied'],
  ['a frame call the cloud gate refused', Object.assign(new Error('frame.evaluate: no Evaluation grant'), { name: LOCATOR_DENIED }), 'denied'],
  ['a site refused when a frame navigates', new TypeError('attachFrame: onedrive.live.com is not allowed for this app'), 'denied'],
  ['a navigation that failed to load', new TypeError('attachFrame: the render proxy never became ready'), 'unavailable'],
  ['pin unsupported', new StorageAccountPinUnsupportedError(), 'unavailable'],
  ['pin invalid', new Error(ACCOUNT_PIN_INVALID_MESSAGE), 'unavailable'],
  ['api unreachable', new Error('storage: api unreachable'), 'unavailable'],
  ['concurrent update', new Error('Concurrent update, retry'), 'unavailable'],
  ['abort', new DOMException('This operation was aborted', 'AbortError'), 'unavailable'],
  ['a string', 'fkn:e2e-locked', 'unavailable'],
  ['null', null, 'unavailable'],
  ['undefined', undefined, 'unavailable'],
]

test.each(rows)('%s', (_, error, code) => {
  expect(classify(error)).toBe(code)
})
