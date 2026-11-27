import type { BackendConfig, BackendEntry, WebDavAuth } from '../../domain/types'

export type SignIn = 'none' | 'password' | 'token'

/** What the add and edit dialog holds, every field as typed. */
export type StorageForm = {
  kind: BackendConfig['kind']
  name: string
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  prefix: string
  pathStyle: boolean
  url: string
  signIn: SignIn
  username: string
  password: string
  token: string
  provider: string
  folder: string
  native: boolean
  encrypted: boolean
  mirror: boolean
}

export type FormField = Exclude<keyof StorageForm, 'kind' | 'pathStyle' | 'signIn' | 'provider' | 'native' | 'encrypted' | 'mirror'>

export type Checked = { config: BackendConfig } | { field: FormField, message: string }

export const SITE_FOLDER = 'FKN Drive'

export const emptyForm = (kind: StorageForm['kind'], provider = ''): StorageForm => ({
  kind, name: '', endpoint: '', region: '', bucket: '', accessKeyId: '', secretAccessKey: '', prefix: '', pathStyle: false,
  url: '', signIn: 'none', username: '', password: '', token: '', provider, folder: SITE_FOLDER, native: false, encrypted: true,
  mirror: false,
})

export const formOf = (entry: BackendEntry): StorageForm => {
  const form = { ...emptyForm(entry.kind), name: entry.name, encrypted: entry.encrypted, mirror: entry.mirror }
  if (entry.kind === 's3') {
    const { endpoint, region, bucket, accessKeyId, secretAccessKey, prefix, pathStyle } = entry
    return { ...form, endpoint, region, bucket, accessKeyId, secretAccessKey, prefix, pathStyle }
  }
  if (entry.kind === 'local') return form
  if (entry.kind === 'site') return { ...form, provider: entry.provider, folder: entry.folder, native: entry.jar === 'native' }
  const { auth } = entry
  if (auth === null) return { ...form, url: entry.url }
  if ('token' in auth) return { ...form, url: entry.url, signIn: 'token', token: auth.token }
  return { ...form, url: entry.url, signIn: 'password', username: auth.username, password: auth.password }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

type Problem = { field: FormField, message: string }

type Common = { name: string, encrypted: boolean, mirror: boolean }

const tooLong = (field: FormField, value: string, max: number): Problem | null =>
  value.length > max ? { field, message: `Use at most ${max} characters.` } : null

const required = (field: FormField, value: string, max: number, empty: string): Problem | null =>
  value.length === 0 ? { field, message: empty } : tooLong(field, value, max)

const parse = (value: string): URL | null => {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

/** An `https:` address, or `http:` on this machine, with no credentials, query or fragment, and with `bare` no path. */
const badAddress = (field: FormField, value: string, bare = false): Problem | null => {
  const url = parse(value)
  const secure = url?.protocol === 'https:' || (url?.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))
  if (!url || !secure || url.username || url.password || url.search || url.hash) return { field, message: 'Enter an https address.' }
  if (bare && url.pathname !== '/') return { field, message: 'Enter the address without a path.' }
  return tooLong(field, value, 2048)
}

const checkS3 = (form: StorageForm, common: Common): Checked => {
  const endpoint = form.endpoint.trim()
  const region = form.region.trim()
  const bucket = form.bucket.trim()
  const accessKeyId = form.accessKeyId.trim()
  const { secretAccessKey, pathStyle } = form
  const prefix = form.prefix.trim().replace(/^\/+|\/+$/g, '')
  const problem = badAddress('endpoint', endpoint, true)
    ?? required('region', region, 255, 'Enter a region.')
    ?? required('bucket', bucket, 255, 'Enter a bucket.')
    ?? required('accessKeyId', accessKeyId, 255, 'Enter an access key ID.')
    ?? required('secretAccessKey', secretAccessKey, 255, 'Enter a secret access key.')
    ?? tooLong('prefix', prefix, 1024)
  if (problem) return problem
  const origin = new URL(endpoint).origin
  return { config: { kind: 's3', ...common, endpoint: origin, region, bucket, accessKeyId, secretAccessKey, prefix, pathStyle } }
}

const checkWebDav = (form: StorageForm, common: Common): Checked => {
  const url = form.url.trim()
  const username = form.username.trim()
  const token = form.token.trim()
  const problem = badAddress('url', url)
    ?? (form.signIn === 'password' ? required('username', username, 255, 'Enter a username.') ?? tooLong('password', form.password, 1024) : null)
    ?? (form.signIn === 'token' ? required('token', token, 4096, 'Enter a token.') : null)
  if (problem) return problem
  const href = new URL(url).href
  const auth: WebDavAuth = form.signIn === 'none' ? null : form.signIn === 'token' ? { token } : { username, password: form.password }
  return { config: { kind: 'webdav', ...common, url: href.endsWith('/') ? href : `${href}/`, auth } }
}

/** A service a site storage can be in, and whether it works in the browser's own session. */
export type SiteService = { id: string, native: boolean }

const checkSite = (form: StorageForm, common: Common, services: readonly SiteService[], existing: boolean): Checked => {
  const folder = form.folder.split('/').map(segment => segment.trim()).filter(Boolean).join('/')
  const problem = required('folder', folder, 255, 'Enter a folder.')
  if (problem) return problem
  const native = form.native && (existing || services.some(service => service.id === form.provider && service.native))
  return { config: { kind: 'site', ...common, provider: form.provider, jar: native ? 'native' : 'persistent', folder } }
}

/**
 * The config the form describes, or the first field that cannot be used and the line to show under it. A new site
 * storage is on the browser's own session only when its service in `services` works there. An `existing` one keeps the
 * session it was added on, which nothing here changes: saving its name must not move it to another cookie jar.
 */
export const checkForm = (form: StorageForm, services: readonly SiteService[] = [], existing = false): Checked => {
  const common = { name: form.name.trim(), encrypted: form.encrypted, mirror: form.mirror }
  const problem = required('name', common.name, 100, 'Enter a name.')
  if (problem) return problem
  if (form.kind === 'local') return { config: { kind: 'local', ...common } }
  if (form.kind === 'site') return checkSite(form, common, services, existing)
  return form.kind === 'webdav' ? checkWebDav(form, common) : checkS3(form, common)
}
