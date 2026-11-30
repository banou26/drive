import { resolve } from 'node:path'

import { defineConfig } from 'vite-plus'

/** The npm package's `main`: fkn.app runs it in an empty page, so it is one minified module that imports nothing. */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    lib: { entry: resolve(import.meta.dirname, 'src/package/index.ts'), formats: ['es'], fileName: () => 'index.js' },
    rolldownOptions: { output: { minify: true } },
  },
})
