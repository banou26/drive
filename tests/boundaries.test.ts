// The import boundaries between src/ layers, checked from the source text so they hold even where lint is skipped.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

const ROOT = resolve(import.meta.dirname, '..')
// Single quotes only, as every import has: `removed from "${name}"` in a message is none.
const STATIC = /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?'([^'"]+)'/g
const DYNAMIC = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g

type Edge = { file: string, specifier: string, target: string }

const sources = readdirSync(join(ROOT, 'src'), { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.tsx?$/.test(entry.name))
  .map(entry => relative(ROOT, join(entry.parentPath, entry.name)))

const edges: Edge[] = sources.flatMap(file => {
  const text = readFileSync(join(ROOT, file), 'utf8')
  return [...text.matchAll(STATIC), ...text.matchAll(DYNAMIC)].map(match => {
    const specifier = match[1] ?? ''
    const target = specifier.startsWith('.') ? relative(ROOT, resolve(ROOT, dirname(file), specifier)) : specifier
    return { file, specifier, target }
  })
})

const show = (list: Edge[]) => list.map(edge => `${edge.file} -> ${edge.specifier}`)
const within = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)

test('the scan sees the imports it checks', () => {
  expect(show(edges)).toContain('src/platform/fkn-files.ts -> @fkn/lib/account')
  expect(show(edges)).toContain('src/platform/index.ts -> ../../tests/fake/browser')
  expect(show(edges)).toContain('src/sw/sw.ts -> ./protocol')
  expect(show(edges)).toContain('src/domain/ops.ts -> ./types')
  expect(show(edges)).toContain('src/library/sync.ts -> ../platform/port')
  expect(show(edges)).toContain('src/transfer/streams.ts -> ../sw/protocol')
  expect(show(edges)).toContain('src/app/session.ts -> ../transfer/uploads')
  expect(show(edges)).toContain('src/backends/fkn.ts -> ../domain/types')
  expect(show(edges)).toContain('src/backends/raw/s3.ts -> ../relay-read')
  expect(show(edges)).toContain('src/backends/raw/s3.ts -> ../../platform/port')
  expect(show(edges)).toContain('src/backends/site/store.ts -> ../raw/probe')
  expect(show(edges)).toContain('src/backends/site/session.ts -> ../../platform/port')
  expect(show(edges)).toContain('src/transfer/journal.ts -> ../backends/device-db')
  expect(show(edges)).toContain('src/ui/files/files-page.tsx -> ../../domain/types')
  expect(show(edges)).toContain('src/ui/files/pick.ts -> @banou/ponyfill')
  expect(show(edges)).toContain('src/media/describe.ts -> ../domain/sniff')
  expect(show(edges)).toContain('src/media/media-worker.ts -> ./describe')
})

test('@fkn/lib is imported only by src/platform, and by the package for the apps that connect to it', () => {
  const lib = edges.filter(edge => /^@fkn\/lib(\/|$)/.test(edge.specifier) && !within(edge.file, 'src/platform'))
  expect(show(lib)).toEqual(['index', 'serve-picker'].map(name => `src/package/${name}.ts -> @fkn/lib/packages`))
})

test('@banou/fkn-3p-auth is imported only by src/platform/fkn.ts, both its entries', () => {
  const auth = edges.filter(edge => /^@banou\/fkn-3p-auth(\/|$)/.test(edge.specifier))
  expect(show(auth.filter(edge => edge.file !== 'src/platform/fkn.ts'))).toEqual([])
  expect(auth.map(edge => edge.specifier).sort()).toEqual(['@banou/fkn-3p-auth', '@banou/fkn-3p-auth', '@banou/fkn-3p-auth/google'])
})

// It loads @fkn/lib, which connects to fkn.app on import: anywhere else, the test build would talk to the real FKN.
test('@banou/social is imported only by src/platform/fkn.ts', () => {
  const social = edges.filter(edge => /^@banou\/social(\/|$)/.test(edge.specifier))
  expect(show(social.filter(edge => edge.file !== 'src/platform/fkn.ts'))).toEqual([])
  expect(social.length).toBeGreaterThan(0)
})

test('src/domain imports only src/domain, src/crypto only src/crypto', () => {
  const closed = (dir: string) => edges.filter(edge => within(edge.file, dir) && !within(edge.target, dir))
  expect(show([...closed('src/domain'), ...closed('src/crypto')])).toEqual([])
})

test('src/sw imports only src/sw and src/domain', () => {
  const outside = edges.filter(edge =>
    within(edge.file, 'src/sw') && !within(edge.target, 'src/sw') && !within(edge.target, 'src/domain'))
  expect(show(outside)).toEqual([])
})

test('only src/platform/index.ts imports from tests/', () => {
  expect(show(edges.filter(edge => within(edge.target, 'tests') && edge.file !== 'src/platform/index.ts'))).toEqual([])
})

const isFile = (target: string, path: string) => target === path || target === `${path}.ts`

/** The edges out of `dir` that reach neither a listed directory nor a listed file, nor a package when `packages`. */
const leaving = (dir: string, dirs: string[], files: string[], packages = false) =>
  show(edges.filter(edge =>
    within(edge.file, dir)
    && !(packages && !edge.specifier.startsWith('.'))
    && !dirs.some(allowed => within(edge.target, allowed))
    && !files.some(allowed => isFile(edge.target, allowed))))

test('src/library imports only src/library, src/domain and src/platform/port', () => {
  expect(leaving('src/library', ['src/library', 'src/domain'], ['src/platform/port'])).toEqual([])
})

test('src/media imports only src/media, src/domain, src/crypto and @banou/ponyfill', () => {
  expect(leaving('src/media', ['src/media', 'src/domain', 'src/crypto', '@banou/ponyfill'], [])).toEqual([])
})

test('src/site.ts imports nothing', () => {
  expect(show(edges.filter(edge => edge.file === 'src/site.ts'))).toEqual([])
})

test('src/backends imports only src/backends, src/domain, src/crypto, src/platform/port and the fetch ponyfill', () => {
  expect(leaving('src/backends', ['src/backends', 'src/domain', 'src/crypto'], ['src/platform/port', '@banou/ponyfill/fetch'])).toEqual([])
})

test('src/backends/site imports only src/backends, src/domain, src/crypto and src/platform/port', () => {
  expect(leaving('src/backends/site', ['src/backends', 'src/domain', 'src/crypto'], ['src/platform/port'])).toEqual([])
})

// A site agent is sent as its source and runs in the service's page, so its requests are that page's and not Drive's.
test('outside src/platform, only src/backends/relay-read.ts calls the relay, only src/backends/raw/http.ts fetches, and site agents in their page', () => {
  const calls = sources.filter(file => !within(file, 'src/platform')).flatMap(file =>
    [...readFileSync(join(ROOT, file), 'utf8').matchAll(/([\w.]*)\bfetch\(/g)].map(match => `${file}: ${match[1]}fetch(`))
  calls.sort()
  expect(calls).toEqual([
    'src/backends/raw/http.ts: fetch(',
    'src/backends/relay-read.ts: allowed.fetch(',
    ...Array(3).fill('src/backends/site/google.ts: fetch('),
    'src/backends/site/onedrive.ts: fetch(',
    'src/backends/site/reader.ts: fetch(',
  ])
})

test('src/transfer imports only src/transfer, src/backends, src/library, src/domain, src/crypto, src/media, src/platform/port and src/sw/protocol', () => {
  expect(leaving(
    'src/transfer',
    ['src/transfer', 'src/backends', 'src/library', 'src/domain', 'src/crypto', 'src/media'],
    ['src/platform/port', 'src/sw/protocol'],
  )).toEqual([])
})

test('src/app imports only src/app, src/transfer, src/backends, src/library, src/domain, src/media, src/platform/port and src/site', () => {
  expect(leaving(
    'src/app',
    ['src/app', 'src/transfer', 'src/backends', 'src/library', 'src/domain', 'src/media'],
    ['src/platform/port', 'src/site'],
  )).toEqual([])
})

test('src/ui imports only src/ui, src/app, src/transfer, src/backends/port, src/library, src/domain, src/site, src/platform/port and packages', () => {
  expect(leaving(
    'src/ui',
    ['src/ui', 'src/app', 'src/transfer', 'src/library', 'src/domain'],
    ['src/backends/port', 'src/site', 'src/platform/port'],
    true,
  )).toEqual([])
})
