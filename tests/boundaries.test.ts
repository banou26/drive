// The import boundaries between src/ layers, checked from the source text so they hold even where lint is skipped.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

import { expect, test } from 'vite-plus/test'

const ROOT = resolve(import.meta.dirname, '..')
const STATIC = /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/g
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
  expect(show(edges)).toContain('src/platform/fkn.ts -> @fkn/lib/account')
  expect(show(edges)).toContain('src/platform/index.ts -> ../../tests/fake/browser')
  expect(show(edges)).toContain('src/sw/sw.ts -> ./protocol')
  expect(show(edges)).toContain('src/domain/ops.ts -> ./types')
  expect(show(edges)).toContain('src/library/sync.ts -> ../platform/port')
})

test('@fkn/lib is imported only by src/platform/fkn.ts', () => {
  expect(show(edges.filter(edge => /^@fkn\/lib(\/|$)/.test(edge.specifier) && edge.file !== 'src/platform/fkn.ts'))).toEqual([])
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

test('src/ui never imports src/platform/fkn or src/platform/errors', () => {
  const reaching = edges.filter(edge =>
    within(edge.file, 'src/ui') && /^src\/platform\/(fkn|errors)(\.ts)?$/.test(edge.target))
  expect(show(reaching)).toEqual([])
})

test('src/library imports only src/library, src/domain and src/platform/port', () => {
  const outside = edges.filter(edge =>
    within(edge.file, 'src/library')
    && !within(edge.target, 'src/library')
    && !within(edge.target, 'src/domain')
    && !/^src\/platform\/port(\.ts)?$/.test(edge.target))
  expect(show(outside)).toEqual([])
})
