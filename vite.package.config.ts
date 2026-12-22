import type { Plugin } from 'vite-plus'

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

/** What other apps are answered, for their code: a file of types alone is its own declaration. */
const contract = (): Plugin => ({
  name: 'drive-package-contract',
  generateBundle: async function () {
    this.emitFile({ type: 'asset', fileName: 'index.d.ts', source: await readFile(resolve(import.meta.dirname, 'src/package/contract.ts')) })
  },
})

/** The npm package's `main`: fkn.app runs it in an empty page, so it is one minified module that imports nothing. */
export default defineConfig({
  publicDir: false,
  plugins: [contract()],
  build: {
    outDir: 'dist',
    lib: { entry: resolve(import.meta.dirname, 'src/package/index.ts'), formats: ['es'], fileName: () => 'index.js' },
    rolldownOptions: { output: { minify: true } },
  },
})
