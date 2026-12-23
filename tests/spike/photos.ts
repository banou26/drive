// A page to try the Google Photos agent on a real library. It only reads, and it logs only what is safe to
// paste back: hosts, statuses, counts, sizes, and the shape of each answer. It never logs a name, a title, an address,
// an id, a date or a picture.
import type { PhotoItem } from '../../src/backends/site/protocol'
import type { AttachedPage } from '../../src/platform/port'

import { createBridge } from '../../src/backends/site/bridge'
import { GOOGLE_PHOTOS } from '../../src/backends/site/google-photos'
import { sniffInline } from '../../src/domain/sniff'
import { createFknPlatform } from '../../src/platform/fkn'

const MIB = 1_048_576
const FULL_READ = 25 * MIB
const REASON = 'Check how Google Photos answers'

const { frames } = createFknPlatform()
const output = document.getElementById('log') as HTMLPreElement
const holder = document.getElementById('frames') as HTMLDivElement
const started = performance.now()

const log = (line: string) => {
  output.textContent += `[${((performance.now() - started) / 1000).toFixed(1)}s] ${line}\n`
}

const told = (error: unknown) => {
  const { name, message, code } = error as { name?: string, message?: string, code?: string }
  return `FAILED ${name ?? 'Error'}${code ? ` (${code})` : ''}: ${message ?? String(error)}`
}

const attach = async (origin: string): Promise<AttachedPage> => {
  const iframe = document.createElement('iframe')
  holder.append(iframe)
  const page = await frames.attach({ iframe, domains: GOOGLE_PHOTOS.domains, jar: 'persistent', blank: `${origin}/` })
  if (!await page.allow(REASON)) throw new Error('Running code there was not allowed.')
  return page
}

// Runs in the page at photos.google.com: one RPC, answered as its shape alone. A string is its length, or its host for
// an address; a number is its count of digits.
const SHAPE = `async ({ rpc, input }) => {
  const html = await (await fetch('/', { credentials: 'include' })).text()
  const field = name => JSON.parse(new RegExp('"' + name + '"\\\\s*:\\\\s*("(?:[^"\\\\\\\\]|\\\\\\\\.)*")').exec(html)[1])
  const query = new URLSearchParams({ rpcids: rpc, 'source-path': '/', 'f.sid': field('FdrFJe'), bl: field('cfb2h'), pageId: 'none', rt: 'c' })
  const body = new URLSearchParams({ 'f.req': JSON.stringify([[[rpc, JSON.stringify(input), null, 'generic']]]), at: field('SNlM0e') })
  const response = await fetch(field('eptZe') + 'data/batchexecute?' + query, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: body.toString() })
  const text = await response.text()
  const line = text.split('\\n').find(each => each.includes('"wrb.fr"'))
  if (!line) return 'status ' + response.status + ', no envelope, ' + text.length + ' characters'
  const envelope = JSON.parse(line)[0]
  if (typeof envelope[2] !== 'string') return 'status ' + response.status + ', refused with ' + JSON.stringify(envelope[5])
  const shape = (value, depth) => {
    if (value === null) return '-'
    if (typeof value === 'boolean') return value ? 'T' : 'F'
    if (typeof value === 'number') return 'n' + String(Math.abs(Math.trunc(value))).length
    if (typeof value === 'string') return /^https?:/.test(value) ? 'url(' + new URL(value).host + ')' : 's' + value.length
    if (depth > 5) return Array.isArray(value) ? '[..]' : '{..}'
    if (!Array.isArray(value)) return '{' + Object.entries(value).map(([key, held]) => key + ':' + shape(held, depth + 1)).join(',') + '}'
    const parts = []
    for (const each of value.slice(0, 40).map(held => shape(held, depth + 1))) {
      const last = parts.at(-1)
      if (last && last[0] === each) last[1]++
      else parts.push([each, 1])
    }
    return '[' + parts.map(([each, times]) => (times > 1 ? each + 'x' + times : each)).join(',') + (value.length > 40 ? ',+' + (value.length - 40) : '') + ']'
  }
  return 'status ' + response.status + ', ' + shape(JSON.parse(envelope[2]), 0)
}`

// Runs in either page: how an address answers there, and all its bytes when asked for them.
const READ = `async ({ url, whole, credentials }) => {
  const facts = {}
  const ask = async (name, headers) => {
    try {
      const response = await fetch(url, { credentials, headers })
      facts[name] = [response.status, response.headers.get('content-type'), 'length ' + response.headers.get('content-length'), 'range ' + response.headers.get('content-range'), 'accepts ' + response.headers.get('accept-ranges')].join(' ')
      facts.host = new URL(response.url).host
      return response
    } catch (error) {
      facts[name] = 'blocked'
      return null
    }
  }
  const part = await ask('part', { range: 'bytes=0-1023' })
  await part?.body?.cancel()
  if (!whole) return { facts, bytes: null }
  const all = await ask('all', {})
  return { facts, bytes: all?.ok ? new Uint8Array(await all.arrayBuffer()) : null }
}`

const kindOf = (item: PhotoItem) => (item.live ? 'live photo' : item.durationMs === undefined ? 'photo' : 'video')
const extension = (name: string) => /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1]?.toLowerCase() ?? 'none'

/** Whether a JPEG's or a HEIC's metadata has a GPS directory (tag 0x8825 of its first TIFF directory). */
const hasPlace = (bytes: Uint8Array): string => {
  const text = new TextDecoder('latin1').decode(bytes.subarray(0, 512 * 1024))
  const at = text.indexOf('Exif\0\0')
  if (at < 0) return 'no Exif'
  const view = new DataView(bytes.buffer, bytes.byteOffset + at + 6)
  const little = view.getUint16(0) === 0x4949
  const directory = view.getUint32(4, little)
  for (let entry = 0; entry < view.getUint16(directory, little); entry++) {
    if (view.getUint16(directory + 2 + entry * 12, little) === 0x8825) return 'Exif with a place'
  }
  return 'Exif, no place'
}

document.getElementById('sign-in')?.addEventListener('click', () => {
  log('sign-in window: opening')
  const { id, signInUrl: url, domains, signedIn } = GOOGLE_PHOTOS
  void frames.signIn({ id, url, domains, jar: 'persistent', signedIn, reason: REASON, with: 'google' }).then(outcome => log(`sign-in window: ${outcome}`))
})

document.getElementById('run')?.addEventListener('click', () => {
  void (async () => {
    const step = async <T>(label: string, run: () => Promise<T>, say: (value: T) => string): Promise<T | null> => {
      const at = performance.now()
      try {
        const value = await run()
        log(`${label}: ${say(value)} (${Math.round(performance.now() - at)} ms)`)
        return value
      } catch (error) {
        log(`${label}: ${told(error)} (${Math.round(performance.now() - at)} ms)`)
        return null
      }
    }

    const page = await step('photos page', () => attach(GOOGLE_PHOTOS.origin), held => `attached on ${held.backend}`)
    if (!page) return
    const bridge = createBridge({ page, provider: GOOGLE_PHOTOS, folder: '' })
    const shape = (rpc: string, input: unknown) => page.evaluate<string>(`(${SHAPE})(${JSON.stringify({ rpc, input })})`)
    if (await step('signed in', () => bridge.call('whoami', []), () => 'yes') === null) return

    const first = await step('timeline', () => bridge.call('timeline', [null]), value => {
      const kinds = Map.groupBy(value.items, kindOf)
      return `${value.items.length} items (${[...kinds].map(([kind, held]) => `${held.length} ${kind}`).join(', ')}), next ${value.next !== null}, picture hosts ${[...new Set(value.items.map(item => new URL(item.picture).host))].join(' ')}`
    })
    if (first?.next) await step('timeline, second page', () => bridge.call('timeline', [first.next]), value => `${value.items.length} items, next ${value.next !== null}`)
    const albums = await step('albums', () => bridge.call('albums', [null]), value => `${value.albums.length} albums, next ${value.next !== null}, untitled ${value.albums.filter(album => !album.title).length}`)
    const album = albums?.albums[0]
    if (album) await step('first album', () => bridge.call('album', [album.key, null]), value => `${value.items.length} items of ${album.count}, next ${value.next !== null}`)
    await step('shape of a timeline', () => shape('lcxiM', [null, null, 2, null, 1, 1]), String)
    await step('shape of an album list', () => shape('Z5xsfc', [null, null, null, null, 1, null, null, 1, [2], 5]), String)

    const items = first?.items ?? []
    const samples = [
      ...['photo', 'video', 'live photo'].flatMap(kind => items.find(item => kindOf(item) === kind) ?? []),
      ...items.filter(item => kindOf(item) === 'photo').slice(-1),
    ]
    const details = await step('names and sizes', () => bridge.call('details', [samples.map(item => item.key)]), value =>
      value.map(each => `${extension(each.name)} ${each.size} bytes`).join(', '))
    const reader = GOOGLE_PHOTOS.reader
    const files = reader ? await step('files page', () => attach(reader.origin), held => `attached on ${held.backend}`) : null

    for (const item of samples) {
      const kind = kindOf(item)
      const listed = details?.find(each => each.key === item.key)?.size ?? 0
      await step(`${kind}: picture`, () => bridge.call('picture', [item.picture, 512, 512]), value => `${value.byteLength} bytes, ${sniffInline(value.subarray(0, 64)) ?? 'unknown type'}`)
      await step(`${kind}: shape of the item`, () => shape('VrseUb', [item.key, null, null, null, null]), String)
      const found = await step(`${kind}: address`, () => bridge.call('locate', [item.key]), value => (value ? `on ${new URL((value as { url?: string }).url ?? '').host}, listed ${value.size} bytes` : 'none'))
      const url = (found as { url?: string } | null)?.url
      if (!url) continue
      const read = (from: AttachedPage, address: string, whole: boolean) =>
        from.evaluate<{ facts: Record<string, string>, bytes: Uint8Array | null }>(`(${READ})(${JSON.stringify({ url: address, whole, credentials: 'include' })})`)
      const say = ({ facts, bytes }: { facts: Record<string, string>, bytes: Uint8Array | null }) =>
        `${JSON.stringify(facts)}${bytes ? `, ${bytes.byteLength} bytes, ${bytes.byteLength === listed ? 'as listed' : `NOT the ${listed} listed`}, ${sniffInline(bytes.subarray(0, 64)) ?? 'unknown type'}, ${hasPlace(bytes)}` : ''}`
      await step(`${kind}: file from the photos page`, () => read(page, url, false), say)
      if (files) await step(`${kind}: file from the files page`, () => read(files, url, listed <= FULL_READ), say)
      if (kind === 'photo') await step(`${kind}: picture address with =d`, () => read(page, `${item.picture}=d?authuser=0`, listed <= FULL_READ), say)
    }
    bridge.close()
    page.close()
    files?.close()
    log('done')
  })()
})

document.getElementById('copy')?.addEventListener('click', () => {
  void navigator.clipboard.writeText(output.textContent ?? '')
})

frames.warm()
log(`page ${location.origin}`)
