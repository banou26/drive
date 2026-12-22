// The sandbox loads `main` alone, so the package's build has to be one file that imports nothing, with the types other
// apps build against beside it.
import type { Rollup } from 'vite-plus'

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { build, parseSync } from 'vite-plus'
import { expect, test } from 'vite-plus/test'

test('build:package emits one ES module that imports nothing, and its types', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'drive-package-'))
  try {
    const result = await build({ configFile: resolve(import.meta.dirname, '../../vite.package.config.ts'), logLevel: 'silent', build: { outDir } })
    const { output } = (Array.isArray(result) ? result[0] : result) as Rollup.RollupOutput
    expect(output.map(({ type, fileName }) => [type, fileName])).toEqual([['chunk', 'index.js'], ['asset', 'index.d.ts']])
    expect((await readdir(outDir, { recursive: true })).sort()).toEqual(['index.d.ts', 'index.js'])

    const code = await readFile(join(outDir, 'index.js'), 'utf8')
    const { staticImports, dynamicImports, staticExports, importMetas } = parseSync('index.js', code).module
    expect([staticImports, dynamicImports, staticExports, importMetas]).toEqual([[], [], [], []])
    expect(code).toContain('https://drive.fkn.app/')
    // It is Drive's library and one storage, without the page: 200 kB or so.
    expect(code.length).toBeLessThan(260_000)

    const types = parseSync('index.d.ts', await readFile(join(outDir, 'index.d.ts'), 'utf8'))
    expect(types.errors).toEqual([])
    expect(types.module.staticExports.flatMap(({ entries }) => entries.map(({ exportName, isType }) => [exportName.name, isType]))).toContainEqual(['DriveFiles', true])
    expect(types.module.staticExports.every(({ entries }) => entries.every(({ isType }) => isType))).toBe(true)
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
})
