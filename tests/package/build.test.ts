// FKN loads one file of the package alone: `main`, or the module of a widget. So each has to be one file that imports
// nothing, and the types other apps build against lie beside the first.
import type { Rollup } from 'vite-plus'

import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { build, parseSync } from 'vite-plus'
import { expect, test, vi } from 'vite-plus/test'

const pass = async (outDir: string, mode: string) => {
  const result = await build({ configFile: resolve(import.meta.dirname, '../../vite.package.config.ts'), mode, logLevel: 'silent', build: { outDir } })
  const { output } = (Array.isArray(result) ? result[0] : result) as Rollup.RollupOutput
  return output.map(({ type, fileName }) => [type, fileName])
}

test('build:package emits two ES modules that import nothing, and the types of the first', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'drive-package-'))
  try {
    // Vitest sets NODE_ENV to test. Even in attach mode that makes Vite include development code in the picker.
    vi.stubEnv('NODE_ENV', 'production')
    expect(await pass(outDir, 'production')).toEqual([['chunk', 'index.js'], ['asset', 'index.d.ts']])
    expect(await pass(outDir, 'attach')).toEqual([['chunk', 'attach.js']])
    expect((await readdir(outDir, { recursive: true })).sort()).toEqual(['attach.js', 'index.d.ts', 'index.js'])

    // Drive's library and one storage, without the page: 200 kB or so. The picker has a page of its own beside them.
    for (const [file, says, most] of [['index.js', 'https://drive.fkn.app/', 260_000], ['attach.js', 'social-attach@1', 340_000]] as const) {
      const code = await readFile(join(outDir, file), 'utf8')
      const { staticImports, dynamicImports, staticExports, importMetas } = parseSync(file, code).module
      expect([staticImports, dynamicImports, staticExports, importMetas]).toEqual([[], [], [], []])
      expect(code).toContain(says)
      expect(code).not.toContain('process.env')
      // Only the standalone sites connect to external storage services.
      expect(code).not.toMatch(/onedrive\.live\.com|drive\.google\.com|clients6\.google\.com/)
      expect(Buffer.byteLength(code)).toBeLessThan(most)
    }

    const types = parseSync('index.d.ts', await readFile(join(outDir, 'index.d.ts'), 'utf8'))
    expect(types.errors).toEqual([])
    expect(types.module.staticExports.flatMap(({ entries }) => entries.map(({ exportName, isType }) => [exportName.name, isType]))).toContainEqual(['DriveFiles', true])
    expect(types.module.staticExports.every(({ entries }) => entries.every(({ isType }) => isType))).toBe(true)
  } finally {
    vi.unstubAllEnvs()
    await rm(outDir, { recursive: true, force: true })
  }
})
