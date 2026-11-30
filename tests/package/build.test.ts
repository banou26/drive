// The sandbox loads `main` alone, so the launcher build has to be one file that imports and fetches nothing.
import type { Rollup } from 'vite-plus'

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { build } from 'vite-plus'
import { expect, test } from 'vite-plus/test'

test('build:package emits one small ES module that imports nothing', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'drive-package-'))
  try {
    const result = await build({ configFile: resolve(import.meta.dirname, '../../vite.package.config.ts'), logLevel: 'silent', build: { outDir } })
    const [chunk, ...rest] = ((Array.isArray(result) ? result[0] : result) as Rollup.RollupOutput).output
    expect(rest).toEqual([])
    expect(chunk).toMatchObject({ type: 'chunk', fileName: 'index.js', imports: [], dynamicImports: [], exports: [] })
    expect(await readdir(outDir, { recursive: true })).toEqual(['index.js'])

    const code = await readFile(join(outDir, 'index.js'), 'utf8')
    expect(code).not.toMatch(/\bimport\s*[\w${*"'`(]|\bexport\b|\bnew URL\(/)
    expect(code).not.toContain('@fkn/lib')
    expect(code).toContain('https://drive.fkn.app/')
    expect(code.length).toBeLessThan(4096)
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
})
