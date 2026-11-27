// What the add and edit dialog saves has to pass the library's own bounds, or the commit is refused after the test
// passed. The dialog and these cases share one function, so the line a person sees is the one pinned here.
import type { StorageForm } from '../../../src/ui/storage/form'

import { describe, expect, test } from 'vite-plus/test'

import { isOp } from '../../../src/library/validate'
import { checkForm, emptyForm, formOf } from '../../../src/ui/storage/form'

const s3 = (change: Partial<StorageForm> = {}): StorageForm => ({
  ...emptyForm('s3'), name: 'Bucket', endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'box',
  accessKeyId: 'AKID', secretAccessKey: 'secret', ...change,
})

const dav = (change: Partial<StorageForm> = {}): StorageForm => ({ ...emptyForm('webdav'), name: 'Dav', url: 'https://dav.example.com/files', ...change })

const local = (change: Partial<StorageForm> = {}): StorageForm => ({ ...emptyForm('local'), name: 'Disk', ...change })

const site = (change: Partial<StorageForm> = {}): StorageForm => ({ ...emptyForm('site', 'memory'), name: 'Files', ...change })

const SERVICES = [{ id: 'memory', native: true }, { id: 'google-drive', native: false }]

const stored = (form: StorageForm) => {
  const checked = checkForm(form, SERVICES)
  if (!('config' in checked)) throw new Error(`refused: ${checked.message}`)
  return checked.config
}

describe('checkForm refuses with the first bad field and one line', () => {
  test.for([
    ['an empty name', s3({ name: '   ' }), 'name', 'Enter a name.'],
    ['a name over 100 characters', local({ name: 'n'.repeat(101) }), 'name', 'Use at most 100 characters.'],
    ['an http endpoint', s3({ endpoint: 'http://example.com' }), 'endpoint', 'Enter an https address.'],
    ['an endpoint that is no address', s3({ endpoint: 's3.example.com' }), 'endpoint', 'Enter an https address.'],
    ['an ftp endpoint', s3({ endpoint: 'ftp://s3.example.com' }), 'endpoint', 'Enter an https address.'],
    ['an endpoint with credentials', s3({ endpoint: 'https://me:pw@s3.example.com' }), 'endpoint', 'Enter an https address.'],
    ['an endpoint with a query', s3({ endpoint: 'https://s3.example.com/?a=1' }), 'endpoint', 'Enter an https address.'],
    ['an endpoint with a path', s3({ endpoint: 'https://s3.example.com/box' }), 'endpoint', 'Enter the address without a path.'],
    ['an endpoint over 2048 characters', s3({ endpoint: `https://${'a'.repeat(60)}.${'b'.repeat(2000)}.com` }), 'endpoint', 'Use at most 2048 characters.'],
    ['an empty region', s3({ region: '' }), 'region', 'Enter a region.'],
    ['an empty bucket', s3({ bucket: ' ' }), 'bucket', 'Enter a bucket.'],
    ['a bucket over 255 characters', s3({ bucket: 'b'.repeat(256) }), 'bucket', 'Use at most 255 characters.'],
    ['an empty access key ID', s3({ accessKeyId: '' }), 'accessKeyId', 'Enter an access key ID.'],
    ['an empty secret', s3({ secretAccessKey: '' }), 'secretAccessKey', 'Enter a secret access key.'],
    ['a folder over 1024 characters', s3({ prefix: 'p'.repeat(1025) }), 'prefix', 'Use at most 1024 characters.'],
    ['an http WebDAV address', dav({ url: 'http://dav.example.com/' }), 'url', 'Enter an https address.'],
    ['a WebDAV address with a fragment', dav({ url: 'https://dav.example.com/#x' }), 'url', 'Enter an https address.'],
    ['a password sign-in with no username', dav({ signIn: 'password', password: 'pw' }), 'username', 'Enter a username.'],
    ['a password over 1024 characters', dav({ signIn: 'password', username: 'me', password: 'p'.repeat(1025) }), 'password', 'Use at most 1024 characters.'],
    ['a token sign-in with no token', dav({ signIn: 'token', token: '  ' }), 'token', 'Enter a token.'],
    ['a token over 4096 characters', dav({ signIn: 'token', token: 't'.repeat(4097) }), 'token', 'Use at most 4096 characters.'],
    ['a site with no name', site({ name: ' ' }), 'name', 'Enter a name.'],
    ['a site folder that is empty', site({ folder: '  ' }), 'folder', 'Enter a folder.'],
    ['a site folder of slashes only', site({ folder: ' / // ' }), 'folder', 'Enter a folder.'],
    ['a site folder over 255 characters', site({ folder: 'f'.repeat(256) }), 'folder', 'Use at most 255 characters.'],
  ] as const)('%s', ([, form, field, message]) => {
    expect(checkForm(form)).toEqual({ field, message })
  })
})

describe('checkForm answers a config the library accepts', () => {
  const accepted = (form: StorageForm) => {
    const config = stored(form)
    expect(isOp({ s: `${'0'.repeat(15)}0000abcdefgh`, e: 'backend', id: 'b1', g: 'config', v: config })).toBe(true)
    return config
  }

  test('http is accepted for localhost and 127.0.0.1 only', () => {
    expect(accepted(s3({ endpoint: 'http://127.0.0.1:9000' }))).toMatchObject({ endpoint: 'http://127.0.0.1:9000' })
    expect(accepted(s3({ endpoint: 'http://localhost:9000/' }))).toMatchObject({ endpoint: 'http://localhost:9000' })
    expect(accepted(dav({ url: 'http://localhost:8080/dav' }))).toMatchObject({ url: 'http://localhost:8080/dav/' })
    expect(checkForm(s3({ endpoint: 'http://127.0.0.2:9000' }))).toMatchObject({ field: 'endpoint' })
    expect(checkForm(s3({ endpoint: 'http://localhost.example.com' }))).toMatchObject({ field: 'endpoint' })
  })

  test('an S3 form is trimmed, its endpoint is the origin and its folder loses its slashes', () => {
    const config = accepted(s3({ name: ' Bucket ', endpoint: ' https://S3.example.com:443/ ', bucket: ' box ', prefix: ' /a/b/ ', pathStyle: true }))
    expect(config).toEqual({
      kind: 's3', name: 'Bucket', endpoint: 'https://s3.example.com', region: 'us-east-1', bucket: 'box', accessKeyId: 'AKID',
      secretAccessKey: 'secret', prefix: 'a/b', pathStyle: true, encrypted: true, mirror: false,
    })
    expect(accepted(s3({ prefix: '///' }))).toMatchObject({ prefix: '' })
  })

  test('a WebDAV address gets a trailing slash once, and each sign-in its own auth', () => {
    expect(accepted(dav())).toMatchObject({ url: 'https://dav.example.com/files/', auth: null })
    expect(accepted(dav({ url: 'https://dav.example.com/files/' }))).toMatchObject({ url: 'https://dav.example.com/files/' })
    expect(accepted(dav({ signIn: 'password', username: ' me ', password: ' pw ' }))).toMatchObject({ auth: { username: 'me', password: ' pw ' } })
    expect(accepted(dav({ signIn: 'password', username: 'me', password: '' }))).toMatchObject({ auth: { username: 'me', password: '' } })
    expect(accepted(dav({ signIn: 'token', token: 'abc', username: 'ignored' }))).toMatchObject({ auth: { token: 'abc' } })
  })

  test('a folder on this device keeps only its name and mode', () => {
    expect(accepted(local({ encrypted: false, mirror: true }))).toEqual({ kind: 'local', name: 'Disk', encrypted: false, mirror: true })
  })

  test('a site starts in the folder FKN Drive, loses empty and outer slashes, and is on FKN\'s jar unless the browser\'s own is chosen', () => {
    expect(accepted(site())).toEqual({
      kind: 'site', name: 'Files', provider: 'memory', jar: 'persistent', folder: 'FKN Drive', encrypted: true, mirror: false,
    })
    expect(accepted(site({ folder: ' /Apps//Drive / ', native: true, encrypted: false }))).toMatchObject({ folder: 'Apps/Drive', jar: 'native', encrypted: false })
  })

  test('a site whose service does not work in the browser\'s own session is on FKN\'s jar whatever the form holds', () => {
    expect(accepted(site({ provider: 'google-drive', native: true }))).toMatchObject({ provider: 'google-drive', jar: 'persistent' })
    expect(accepted(site({ provider: 'unknown', native: true }))).toMatchObject({ jar: 'persistent' })
    expect(checkForm(site({ native: true }))).toMatchObject({ config: { jar: 'persistent' } })
    expect(accepted(site({ native: true }))).toMatchObject({ jar: 'native' })
  })

  test('an existing site storage keeps the session it was added on when it is edited, whatever its service allows', () => {
    const entry = { id: 'b1', kind: 'site', name: 'Files', provider: 'google-drive', jar: 'native', folder: 'FKN Drive', encrypted: true, mirror: false } as const
    const edited = checkForm({ ...formOf(entry), name: 'Renamed', mirror: true }, SERVICES, true)
    expect(edited).toMatchObject({ config: { name: 'Renamed', mirror: true, provider: 'google-drive', jar: 'native' } })
    expect(checkForm(formOf({ ...entry, jar: 'persistent' }), SERVICES, true)).toMatchObject({ config: { jar: 'persistent' } })
    expect(checkForm(formOf({ ...entry, provider: 'memory' }), SERVICES, true)).toMatchObject({ config: { provider: 'memory', jar: 'native' } })
    // The same form taken as a new storage is clamped, which is what saved an edit on another jar before.
    expect(checkForm(formOf(entry), SERVICES)).toMatchObject({ config: { jar: 'persistent' } })
  })

  test('formOf reads back what checkForm saved', () => {
    for (const form of [s3({ prefix: 'a/b', pathStyle: true }), dav({ signIn: 'password', username: 'me', password: 'pw' }), dav({ signIn: 'token', token: 't' }), local(), site({ folder: 'A/B', native: true })]) {
      const config = stored(form)
      expect(stored(formOf({ ...config, id: 'b1' }))).toEqual(config)
    }
  })
})
