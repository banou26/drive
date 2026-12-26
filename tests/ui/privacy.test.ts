// The privacy page names what Drive keeps in the browser and how long things last. Both change in the code, so the page is
// checked against it.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

import { PRESIGN_VALIDITY, PRESIGN_WINDOW_MS } from '../../src/backends/relay-read'
import { TRASH_RETENTION_MS } from '../../src/domain/types'

const SRC = resolve(import.meta.dirname, '../../src')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8')
const page = read('ui/privacy/privacy-page.tsx').replace(/\s+/g, ' ')

// The code in src/backends/site that uses localStorage runs in a service's own page, where it is that service's.
test('everything Drive keeps in localStorage is named on the page', () => {
  const keys = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter(path => /\.tsx?$/.test(path) && !path.startsWith(join('backends', 'site')))
    .map(read)
    .filter(text => text.includes('localStorage'))
    .flatMap(text => [...text.matchAll(/(?<!pageChannel\()['`](drive:[\w:-]+)/g)].map(match => match[1]))
  expect(new Set(keys)).toEqual(new Set(['drive:theme', 'drive:files-view', 'drive:ambient-mode', 'drive:seed', 'drive:site:']))
  expect(page).toContain('Your choice of theme, of list or grid, and of ambient mode for videos is kept in this browser, and so is a random value')
  expect(page).toContain('Drive keeps on it only a one-way hash of the account')
})

test('the times on the page are those of the code', () => {
  expect(page).toContain(`a link that opens one file for ${(PRESIGN_VALIDITY - PRESIGN_WINDOW_MS / 1000) / 60} to ${PRESIGN_VALIDITY / 60} minutes`)
  expect(page).toContain(`in the trash for ${TRASH_RETENTION_MS / 86_400_000} days`)
})
