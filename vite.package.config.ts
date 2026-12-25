import type { Plugin } from 'vite-plus'

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import preact from '@preact/preset-vite'
import { defineConfig } from 'vite-plus'

const at = (path: string) => resolve(import.meta.dirname, path)

const beside = (fileName: string, path: string): Plugin => ({
  name: 'drive-package-file',
  async generateBundle() {
    this.emitFile({ type: 'asset', fileName, source: await readFile(at(path), 'utf8') })
  },
})

/** The modules of the npm package, one per mode since each has to be a single file that imports nothing. */
const MODULES: Record<string, { entry: string, file: string, plugins: Plugin[] }> = {
  // Its `main`, which fkn.app runs in an empty page, and what other apps are answered: a file of types alone is its own declaration.
  production: { entry: 'src/package/index.ts', file: 'index.js', plugins: [beside('index.d.ts', 'src/package/contract.ts')] },
  // The picker that Social shows.
  attach: { entry: 'src/package/attach.ts', file: 'attach.js', plugins: preact({ jsxImportSource: '@emotion/react' }) },
  // The same over the test platform, with a page that runs it.
  'attach-test': { entry: 'tests/e2e/picker-page.ts', file: 'index.js', plugins: [...preact({ jsxImportSource: '@emotion/react' }), beside('index.html', 'tests/e2e/picker.html')] },
}

export default defineConfig(({ mode }) => {
  const module = MODULES[mode]
  if (!module) throw new Error(`The package has no module for --mode ${mode}.`)
  const { entry, file, plugins } = module
  return {
    publicDir: false,
    plugins,
    // The build of a library leaves this to whoever bundles it, and nobody does.
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      outDir: 'dist',
      emptyOutDir: mode === 'production',
      lib: { entry: at(entry), formats: ['es'], fileName: () => file },
      rolldownOptions: { output: { minify: true, codeSplitting: false } },
    },
  }
})
